import { grantAccess, revokeAccess, restoreAll, GrantStore, GrantRecord, ChannelAccess, AccessState } from '../utils/minibossAccess';

function memoryStore(): GrantStore & { rows: Map<string, GrantRecord> } {
    const rows = new Map<string, GrantRecord>();
    const key = (c: string, u: string) => `${c}:${u}`;
    return {
        rows,
        async get(c, u) { return rows.get(key(c, u)) ?? null; },
        async put(r) { await new Promise(res => setTimeout(res, 1)); rows.set(key(r.channelId, r.userId), { ...r }); },
        async remove(c, u) { rows.delete(key(c, u)); },
        async all() { return [...rows.values()]; },
    };
}

// A channel's per-user overrides: undefined means none.
function fakeChannel(initial: Record<string, AccessState> = {}): ChannelAccess & { overrides: Map<string, AccessState> } {
    const overrides = new Map(Object.entries(initial));
    return {
        overrides,
        read: (u) => overrides.get(u) ?? null,
        async allow(u) { overrides.set(u, { ViewChannel: true, SendMessages: true }); },
        async restore(u, prev) { overrides.set(u, prev); },
        async clear(u) { overrides.delete(u); },
    };
}

const HOST_ACCESS: AccessState = { ViewChannel: true, SendMessages: null };

describe('miniboss channel access', () => {
    it('lets a winner in and takes the override away again', async () => {
        const store = memoryStore(), ch = fakeChannel();
        await grantAccess(store, 'mb', ch, 'u1');
        expect(ch.overrides.get('u1')).toEqual({ ViewChannel: true, SendMessages: true });
        await revokeAccess(store, 'mb', ch, 'u1');
        expect(ch.overrides.has('u1')).toBe(false);
        expect(store.rows.size).toBe(0);
    });

    it("puts back a player's own override instead of a deny", async () => {
        const store = memoryStore(), ch = fakeChannel({ host2: HOST_ACCESS });
        await grantAccess(store, 'mb', ch, 'host2');
        await revokeAccess(store, 'mb', ch, 'host2');
        expect(ch.overrides.get('host2')).toEqual(HOST_ACCESS);
    });

    it('keeps access while a second giveaway still holds the player', async () => {
        const store = memoryStore(), ch = fakeChannel();
        await Promise.all([grantAccess(store, 'mb', ch, 'u1'), grantAccess(store, 'mb', ch, 'u1')]);
        expect(store.rows.get('mb:u1')!.holds).toBe(2);
        await revokeAccess(store, 'mb', ch, 'u1');
        expect(ch.overrides.has('u1')).toBe(true);
        await revokeAccess(store, 'mb', ch, 'u1');
        expect(ch.overrides.has('u1')).toBe(false);
    });

    it("after a restart, puts back the player's real state, never the bot's own allow", async () => {
        const store = memoryStore(), ch = fakeChannel({ host2: HOST_ACCESS });
        await grantAccess(store, 'mb', ch, 'u1');
        await grantAccess(store, 'mb', ch, 'host2');
        // The process dies here: the bot's allows are still on the channel.
        await restoreAll(store, async () => ch);
        expect(ch.overrides.has('u1')).toBe(false);
        expect(ch.overrides.get('host2')).toEqual(HOST_ACCESS);
        expect(store.rows.size).toBe(0);
        // The next giveaway saves the real state again.
        await grantAccess(store, 'mb', ch, 'u1');
        expect(store.rows.get('mb:u1')!.prev).toBeNull();
    });

    it('keeps each channel apart', async () => {
        const store = memoryStore(), a = fakeChannel(), b = fakeChannel({ u1: HOST_ACCESS });
        await grantAccess(store, 'A', a, 'u1');
        await grantAccess(store, 'B', b, 'u1');
        await revokeAccess(store, 'A', a, 'u1');
        await revokeAccess(store, 'B', b, 'u1');
        expect(a.overrides.has('u1')).toBe(false);
        expect(b.overrides.get('u1')).toEqual(HOST_ACCESS);
    });

    it('does nothing for a player it never let in', async () => {
        const store = memoryStore(), ch = fakeChannel({ u9: HOST_ACCESS });
        await revokeAccess(store, 'mb', ch, 'u9');
        expect(ch.overrides.get('u9')).toEqual(HOST_ACCESS);
    });
});

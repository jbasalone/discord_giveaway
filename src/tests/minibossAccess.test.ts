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

    it('keeps a row whose access could not be put back, and tries again next start-up', async () => {
        const store = memoryStore(), ch = fakeChannel();
        await grantAccess(store, 'mb', ch, 'u1');
        const broken = { ...ch, clear: async () => { throw new Error('Missing Permissions'); } };
        await expect(revokeAccess(store, 'mb', broken, 'u1')).rejects.toThrow();
        expect(store.rows.has('mb:u1')).toBe(true);
        await restoreAll(store, async () => null);      // channel unreachable: kept
        expect(store.rows.has('mb:u1')).toBe(true);
        await restoreAll(store, async () => broken);    // restore fails: kept
        expect(store.rows.has('mb:u1')).toBe(true);
        await restoreAll(store, async () => ch);        // works: gone
        expect(store.rows.has('mb:u1')).toBe(false);
        expect(ch.overrides.has('u1')).toBe(false);
    });

    it('holds new grants until the start-up restore is done', async () => {
        const store = memoryStore(), ch = fakeChannel();
        await store.put({ channelId: 'mb', userId: 'u1', prev: null, holds: 1 }); // left by a crash
        ch.overrides.set('u1', { ViewChannel: true, SendMessages: true });
        let open!: () => void;
        const gate = new Promise<void>(res => { open = res; });
        const restoring = restoreAll(store, async () => { await gate; return ch; });
        const granting = grantAccess(store, 'mb', ch, 'u1'); // a giveaway starts meanwhile
        open();
        await Promise.all([restoring, granting]);
        // The restore ran first, so the new grant stands, with the real (empty) prior state.
        expect(ch.overrides.get('u1')).toEqual({ ViewChannel: true, SendMessages: true });
        expect(store.rows.get('mb:u1')).toEqual({ channelId: 'mb', userId: 'u1', prev: null, holds: 1 });
    });

    it('takes over a leftover row with a count of one, keeping its saved prior state', async () => {
        const store = memoryStore(), ch = fakeChannel();
        // Left by an earlier process: two holds, prior state HOST_ACCESS, the bot's allow on the channel.
        await store.put({ channelId: 'mb', userId: 'old', prev: HOST_ACCESS, holds: 2 });
        ch.overrides.set('old', { ViewChannel: true, SendMessages: true });
        await grantAccess(store, 'mb', ch, 'old');
        expect(store.rows.get('mb:old')).toEqual({ channelId: 'mb', userId: 'old', prev: HOST_ACCESS, holds: 1 });
        await revokeAccess(store, 'mb', ch, 'old');
        expect(ch.overrides.get('old')).toEqual(HOST_ACCESS);
        expect(store.rows.has('mb:old')).toBe(false);
    });
});

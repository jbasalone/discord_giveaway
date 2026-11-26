// Per-user access to a miniboss channel, granted to a giveaway's winners and put back
// afterwards. The state each player had BEFORE the first grant is saved, so revoking
// restores it (other miniboss hosts keep their access) instead of writing a deny.
//
// Saved in the database, keyed by channel AND user (security review, 2026-11-26): in
// memory, a restart mid-giveaway lost the record, the bot's own allow stayed, and the next
// giveaway saved that allow as the player's "original" state, so they kept access for good.
// On start-up every saved grant is orphaned (its collectors died with the process), so
// restoreAll() puts each back.

export type AccessState = { ViewChannel: boolean | null; SendMessages: boolean | null };

export interface GrantRecord {
    channelId: string;
    userId: string;
    prev: AccessState | null; // null: the player had no override of their own
    holds: number;            // running giveaways that granted this player access
}

export interface GrantStore {
    get(channelId: string, userId: string): Promise<GrantRecord | null>;
    put(record: GrantRecord): Promise<void>;
    remove(channelId: string, userId: string): Promise<void>;
    all(): Promise<GrantRecord[]>;
}

export interface ChannelAccess {
    read(userId: string): AccessState | null;
    allow(userId: string): Promise<void>;
    restore(userId: string, prev: AccessState): Promise<void>;
    clear(userId: string): Promise<void>;
}

// Two giveaways can grant or revoke the same player at once; run each player's changes
// one at a time so a hold is never lost between a read and a write.
const queues = new Map<string, Promise<unknown>>();
function serial<T>(key: string, work: () => Promise<T>): Promise<T> {
    const run = (queues.get(key) ?? Promise.resolve()).then(work, work);
    const tail = run.catch(() => undefined);
    queues.set(key, tail);
    tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
    return run;
}

// Start-up restore must finish before any giveaway grants or revokes, or a fresh grant
// could be undone by the restore of an older row for the same player.
let restored: Promise<void> = Promise.resolve();

// Rows this process has granted. A row not in here was left by an earlier process whose
// giveaways are all gone (its restore failed), so its hold count means nothing now.
const live = new Set<string>();

export async function grantAccess(store: GrantStore, channelId: string, channel: ChannelAccess, userId: string) {
    await restored;
    return serial(`${channelId}:${userId}`, async () => {
        const key = `${channelId}:${userId}`;
        const rec = await store.get(channelId, userId);
        // A leftover row keeps its saved prior state (the override on the channel now is
        // the bot's own allow) but starts counting again from this one giveaway.
        if (rec) await store.put({ ...rec, holds: live.has(key) ? rec.holds + 1 : 1 });
        else await store.put({ channelId, userId, prev: channel.read(userId), holds: 1 });
        live.add(key);
        await channel.allow(userId);
    });
}

export async function revokeAccess(store: GrantStore, channelId: string, channel: ChannelAccess, userId: string) {
    await restored;
    return serial(`${channelId}:${userId}`, async () => {
        const rec = await store.get(channelId, userId);
        if (!rec) return;
        if (rec.holds > 1) return store.put({ ...rec, holds: rec.holds - 1 });
        // Fails closed: the row goes only once the access is really put back, so a failed
        // restore is retried on the next start-up instead of being forgotten.
        await putBack(channel, rec);
        await store.remove(channelId, userId);
        live.delete(`${channelId}:${userId}`);
    });
}

/** Start-up: no giveaway survives a restart, so every saved grant goes back. */
export function restoreAll(store: GrantStore, channelFor: (channelId: string) => Promise<ChannelAccess | null>) {
    const work = (async () => {
        for (const rec of await store.all()) {
            // A channel that can't be reached, or a restore that fails, keeps its row for
            // the next start-up.
            const channel = await channelFor(rec.channelId).catch(() => null);
            if (!channel) continue;
            try {
                await putBack(channel, rec);
                await store.remove(rec.channelId, rec.userId);
            } catch (err) {
                console.warn('Miniboss access restore failed, kept for next start-up:', rec.channelId, rec.userId, err);
            }
        }
    })();
    restored = work.catch(() => undefined);
    return work;
}

async function putBack(channel: ChannelAccess, rec: GrantRecord) {
    if (rec.prev) await channel.restore(rec.userId, rec.prev);
    else await channel.clear(rec.userId);
}

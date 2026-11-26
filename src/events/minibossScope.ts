// Several miniboss giveaways can run back to back in one channel, and each keeps its
// collectors open for 20 minutes. These helpers tie every button press and every EPIC RPG
// message to the one giveaway it belongs to (bug: 2026-11-26, giveaways 1331/1332, where the
// earlier giveaway answered the new host's buttons with "Only the host can use these.").

export const BUTTON_KINDS = ['desktop-command', 'mobile-command', 'reroll', 'give-1m', 'end-ga'] as const;

/** True when a button's custom id was issued by this giveaway. Exact ids, never prefixes. */
export function ownsButton(customId: string, giveawayId: string): boolean {
    return BUTTON_KINDS.some(kind => customId === `${kind}-${giveawayId}`);
}

/** The player whose miniboss an EPIC RPG embed reports ("<name> — miniboss"), lowercased. */
export function fightHost(authorName: string | null | undefined): string | null {
    const m = (authorName ?? '').match(/^(.+?) — miniboss/i);
    return m ? m[1].toLowerCase() : null;
}

/** Whether a name matches any of a member's aliases, case-insensitively (EPIC's megaphone caps). */
export function nameMatches(name: string, aliases: Array<string | null | undefined>): boolean {
    const wanted = name.toLowerCase();
    return aliases.some(a => Boolean(a) && a!.toLowerCase() === wanted);
}

// The newest giveaway per channel. EPIC RPG's cancel line names nobody, so it can only
// belong to the giveaway whose miniboss is current: the latest one in that channel.
const latest = new Map<string, string>();

export function markLatest(channelId: string, giveawayId: string): void {
    latest.set(channelId, giveawayId);
}

export function isLatest(channelId: string, giveawayId: string): boolean {
    return latest.get(channelId) === giveawayId;
}

/**
 * True when an embed title is a miniboss result, won or lost. EPIC RPG titles a win
 * "**X** HAS BEEN DEFEATED!" and a loss "**X** has not been defeated"; either ends the fight,
 * and until 2026-11-26 a loss left the winners with channel access.
 */
export function isFightResult(title: string | null | undefined): boolean {
    return /has (not )?been defeated/i.test(title ?? '');
}

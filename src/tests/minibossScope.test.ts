import { ownsButton, fightHost, nameMatches, markLatest, isLatest, isFightResult } from '../events/minibossScope';

describe('ownsButton — two giveaways back to back in one channel', () => {
    // 2026-11-26: giveaway 1331 (host .zephyrth.) was still collecting when 1332
    // (host cloudfox24) posted its buttons; 1331 answered them with "Only the host".
    it("leaves the newer giveaway's buttons to the newer giveaway", () => {
        expect(ownsButton('desktop-command-1332', '1331')).toBe(false);
        expect(ownsButton('mobile-command-1332', '1331')).toBe(false);
        expect(ownsButton('desktop-command-1332', '1332')).toBe(true);
        expect(ownsButton('mobile-command-1332', '1332')).toBe(true);
    });

    it('takes every one of its own buttons', () => {
        for (const kind of ['reroll', 'give-1m', 'end-ga']) {
            expect(ownsButton(`${kind}-7`, '7')).toBe(true);
            expect(ownsButton(`${kind}-7`, '17')).toBe(false);
        }
    });

    it('never matches by suffix or by prefix', () => {
        expect(ownsButton('desktop-command-11', '1')).toBe(false);
        expect(ownsButton('desktop-command-1', '11')).toBe(false);
        expect(ownsButton('gwjoin-1332', '1332')).toBe(false);
    });
});

describe('fightHost', () => {
    it('reads the player from a miniboss result', () => {
        expect(fightHost('.zephyrth. — miniboss')).toBe('.zephyrth.');
        expect(fightHost('CLOUDFOX24 — MINIBOSS')).toBe('cloudfox24');
    });

    it('is null for anything else', () => {
        expect(fightHost('abdull6hi — cooldown')).toBeNull();
        expect(fightHost(undefined)).toBeNull();
    });
});

describe('nameMatches', () => {
    it("matches any alias, ignoring case, and a different host's fight does not", () => {
        const cloudfox = ['cloudfox24', 'Cloudfox', null, undefined];
        expect(nameMatches('cloudfox24', cloudfox)).toBe(true);
        expect(nameMatches('CLOUDFOX', cloudfox)).toBe(true);
        expect(nameMatches('.zephyrth.', cloudfox)).toBe(false);
    });
});

describe('latest giveaway per channel', () => {
    it('hands the channel to the newer giveaway', () => {
        markLatest('chan', '1331');
        expect(isLatest('chan', '1331')).toBe(true);
        markLatest('chan', '1332');
        expect(isLatest('chan', '1331')).toBe(false);
        expect(isLatest('chan', '1332')).toBe(true);
        expect(isLatest('other', '1332')).toBe(false);
    });
});

describe('isFightResult', () => {
    it('ends the fight on a win and on a loss', () => {
        expect(isFightResult('**<:THEEVILFAUCET:615061513039904768> THE EVIL FAUCET** HAS BEEN DEFEATED!')).toBe(true);
        expect(isFightResult('**<:THESLEEPYJACKOLANTERN:628478509383417856> THE SLEEPY JACK-O\'-LANTERN** has not been defeated')).toBe(true);
        expect(isFightResult('THE WILD PENCIL SHARPENER has not been defeated')).toBe(true);
    });

    it('ignores anything else', () => {
        expect(isFightResult('Help **cloudfox24** defeat THE EVIL FAUCET')).toBe(false);
        expect(isFightResult(undefined)).toBe(false);
    });
});

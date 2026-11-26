
import {
    Client,
    Message,
    TextChannel,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    Interaction,
    PermissionsBitField
} from 'discord.js';
import { Giveaway } from '../models/Giveaway';
import { GuildSettings } from '../models/GuildSettings';
import { incrementStat } from '../utils/userStats';
import { ownsButton, fightHost, markLatest, isLatest, isFightResult } from './minibossScope';
import { grantAccess, revokeAccess, ChannelAccess } from '../utils/minibossAccess';
import { grantStore } from '../models/MinibossGrant';

// The miniboss channel's per-user overrides, as minibossAccess.ts sees them.
export function channelAccess(channel: TextChannel): ChannelAccess {
    return {
        read(userId) {
            const ow = channel.permissionOverwrites.cache.get(userId);
            if (!ow) return null;
            const state = (flag: 'ViewChannel' | 'SendMessages') =>
                ow.allow.has(flag) ? true : ow.deny.has(flag) ? false : null;
            return { ViewChannel: state('ViewChannel'), SendMessages: state('SendMessages') };
        },
        async allow(userId) {
            await channel.permissionOverwrites.edit(userId, { ViewChannel: true, SendMessages: true });
        },
        async restore(userId, prev) {
            await channel.permissionOverwrites.edit(userId, prev);
        },
        async clear(userId) {
            await channel.permissionOverwrites.delete(userId);
        },
    };
}

const restrictedUsers = new Map<string, Set<string>>();

export async function handleMinibossCommand(
    client: Client,
    giveawayId: string | number,
    participants: string[],
) {
    giveawayId = String(giveawayId);
    let giveawayTerminated = false;

    const giveaway = await Giveaway.findByPk(giveawayId);
    if (!giveaway) return console.error(`❌ Giveaway ${giveawayId} does not exist.`);

    const hostId = giveaway.get("host");
    const guild = await client.guilds.fetch(String(giveaway.get("guildId"))).catch(() => null);
    if (!guild) return console.error(`❌ Guild not found.`);

    const channel = guild.channels.cache.get(String(giveaway.get("channelId"))) as TextChannel;
    const settings = await GuildSettings.findOne({ where: { guildId: guild.id } });
    const minibossChannelId = settings?.get("minibossChannelId");
    if (!minibossChannelId) return console.error(`❌ Miniboss channel ID missing for guild ${guild.id}`);

    const minibossChannel = guild.channels.cache.get(minibossChannelId) as TextChannel;
    if (!minibossChannel) return console.error(`❌ Miniboss channel ${minibossChannelId} does not exist.`);

    const guaranteedWinners: string[] = JSON.parse(giveaway.get("guaranteedWinners") ?? "[]");
    const nonHost = participants.filter(p => p !== hostId);
    let finalWinners = [...new Set([...guaranteedWinners, ...nonHost])];

    // Users this giveaway granted access to, so cleanup only runs once per user.
    const granted = new Set<string>();

    // Revoking restores whatever override the user had before instead of writing a deny,
    // so people who normally see the channel (e.g. other MB hosts) keep their access.
    // The saved state lives in the database; see utils/minibossAccess.ts.
    const access = channelAccess(minibossChannel);
    const updateChannelAccess = async (users: string[], grant: boolean) => {
        for (const id of users) {
            if (grant) {
                if (granted.has(id)) continue;
                granted.add(id);
                await grantAccess(grantStore, minibossChannel.id, access, id).catch(console.warn);
                continue;
            }
            if (!granted.delete(id)) continue;
            await revokeAccess(grantStore, minibossChannel.id, access, id).catch(console.warn);
        }
    };

    const resolveWinnerIds = async (names: string[]) => {
        const wanted = new Set(names.map(n => n.toLowerCase()));
        const ids: string[] = [];
        for (const id of finalWinners) {
            if (id === hostId) continue;
            const member = await guild.members.fetch(id).catch(() => null);
            if (!member) continue;
            // Usernames only: they are unique, while display names and nicknames are
            // chosen by the player and could be set to another winner's name.
            if (wanted.has(member.user.username.toLowerCase())) ids.push(id);
        }
        return ids;
    };

    const sendCommandButtons = async () => {
        if (giveawayTerminated) return;
        const mentions = finalWinners.map(id => `<@${id}>`).join(" ");
        const botCmd = `rpg miniboss ${mentions}`;

        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(`desktop-command-${giveawayId}`).setLabel("🖥️ Desktop Cmd").setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId(`mobile-command-${giveawayId}`).setLabel("📱 Mobile Cmd").setStyle(ButtonStyle.Primary),
        );

        await minibossChannel.send({
            content: `⚔️ **Miniboss Ready!** ⚔️\n<@${hostId}>, use the commands below:`,
            components: [row],
        });

        return botCmd;
    };

    await minibossChannel.send({
        content: `🏆 **Winners:** ${finalWinners.map(id => `<@${id}>`).join(", ")}`,
    });
    await updateChannelAccess(finalWinners, true);
    for (const id of finalWinners) await incrementStat(id, guild.id, 'won');

    let botCmd = await sendCommandButtons();

    markLatest(minibossChannel.id, giveawayId);

    // Only this giveaway's buttons; see minibossScope.ts.
    const buttonCollector = minibossChannel.createMessageComponentCollector({
        time: 20 * 60 * 1000,
        filter: (i) => i.isButton() && ownsButton(i.customId, giveawayId as string),
    });

    // Only this giveaway's host's fight ends it. If the host can't be looked up, fall back
    // to the old behaviour rather than never ending.
    const hostMember = await guild.members.fetch(String(hostId)).catch(() => null);
    // Username only, for the same reason as resolveWinnerIds.
    const isHostsFight = (msg: Message) => {
        const name = fightHost(msg.embeds?.[0]?.author?.name);
        return !name || !hostMember || name === hostMember.user.username.toLowerCase();
    };

    const restrictionCollector = minibossChannel.createMessageCollector({ time: 20 * 60 * 1000 });

    // Safety net: when the 20 minutes run out, nobody keeps access, even if the fight's
    // result was never matched. A no-op for anyone already revoked.
    restrictionCollector.on("end", () => {
        updateChannelAccess(finalWinners, false).catch(console.warn);
    });

    restrictionCollector.on("collect", async (msg: Message) => {
        const isFromBot = msg.author.id === "555955826880413696";
        const isCooldown = msg.embeds?.[0]?.title?.toLowerCase().includes("fight with a boss recently");
        const isOverCap = msg.content.toLowerCase().includes("too many coins");
        // The cancel line names nobody, so it belongs to the newest giveaway in the channel.
        const isCancelled = msg.content.toLowerCase().includes("epic rpg miniboss event cancelled") &&
            isLatest(minibossChannel.id, giveawayId as string);
        const isEnded = msg.content.includes("Miniboss Giveaway Ended!") ||
            (isFightResult(msg.embeds?.[0]?.title) && isHostsFight(msg));

        if (isCancelled) {
            const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
                new ButtonBuilder().setCustomId(`desktop-command-${giveawayId}`).setLabel("🖥️ Desktop Cmd").setStyle(ButtonStyle.Primary),
                new ButtonBuilder().setCustomId(`mobile-command-${giveawayId}`).setLabel("📱 Mobile Cmd").setStyle(ButtonStyle.Primary),
                new ButtonBuilder().setCustomId(`end-ga-${giveawayId}`).setLabel("⛔ End Giveaway").setStyle(ButtonStyle.Danger)
            );
            await minibossChannel.send({
                content: `⚠️ **The Miniboss event was cancelled.** <@${hostId}>, please choose how to proceed.`,
                components: [row]
            });

            setTimeout(async () => {
                if (!giveawayTerminated) {
                    await minibossChannel.send("🕒 **No action taken. Cleaning up access.**");
                    await updateChannelAccess(finalWinners, false);
                    restrictionCollector.stop();
                    buttonCollector.stop();
                }
            }, 20 * 60 * 1000);
        }

        if (isEnded) {
            await updateChannelAccess(finalWinners, false);
            restrictionCollector.stop();
            buttonCollector.stop();
            return;
        }

        if (isFromBot && (isCooldown || isOverCap)) {
            let restrictedUser = null;
            const embedAuthor = msg.embeds?.[0]?.author?.name || "";
            const match = embedAuthor.match(/^(.+?) — cooldown/);
            if (match) restrictedUser = match[1];
            const overCapMatch = msg.content.match(/you can't do this because (.+?) would have too many coins/i);
            if (overCapMatch) restrictedUser = overCapMatch[1];

            if (!restrictedUser) return;
            // A cooldown or coin cap only stalls this giveaway when it's one of its winners.
            if ((await resolveWinnerIds([restrictedUser])).length === 0) return;

            if (!restrictedUsers.has(giveawayId)) restrictedUsers.set(giveawayId, new Set());
            restrictedUsers.get(giveawayId)!.add(restrictedUser);

            const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
                new ButtonBuilder().setCustomId(`reroll-${giveawayId}`).setLabel("🔄 Reroll").setStyle(ButtonStyle.Primary),
                new ButtonBuilder().setCustomId(`give-1m-${giveawayId}`).setLabel("⏲️ Give 1 Minute").setStyle(ButtonStyle.Success),
                new ButtonBuilder().setCustomId(`end-ga-${giveawayId}`).setLabel("⛔ End Giveaway").setStyle(ButtonStyle.Danger)
            );

            await minibossChannel.send({
                content: `⚠️ <@${hostId}>, **${restrictedUser}** is stalling the event. Choose an action:`,
                components: [row],
            });
        }
    });

    buttonCollector.on("collect", async (i: Interaction) => {
        if (!i.isButton()) return;
        await i.deferUpdate();
        const id = i.customId;

        if (id === `desktop-command-${giveawayId}` || id === `mobile-command-${giveawayId}`) {
            if (i.user.id !== hostId) {
                return i.followUp({ content: "⛔ Only the host can use these.", ephemeral: true });
            }
            return i.followUp({ content: id.startsWith("desktop") ? `\`\`\`${botCmd}\`\`\`` : botCmd, ephemeral: true });
        }

        const hostOnly = [`reroll-${giveawayId}`, `give-1m-${giveawayId}`, `end-ga-${giveawayId}`];
        // Staff = Manage Messages, same as resetMiniboss.
        const isStaff = i.memberPermissions?.has(PermissionsBitField.Flags.ManageMessages) ?? false;
        if (hostOnly.includes(id) && i.user.id !== hostId && !isStaff) {
            return i.followUp({ content: "⛔ Only the host or staff can use these.", ephemeral: true });
        }

        if (id === `end-ga-${giveawayId}`) {
            giveawayTerminated = true;
            await minibossChannel.send("❌ **Giveaway canceled by host.**");
            await updateChannelAccess(finalWinners, false);
            buttonCollector.stop();
            restrictionCollector.stop();
        }

        if (id === `give-1m-${giveawayId}`) {
            const restrictedSet = restrictedUsers.get(giveawayId);
            if (!restrictedSet || restrictedSet.size === 0) return;
            const firstUser = Array.from(restrictedSet)[0];

            await minibossChannel.send(`⏳ <@${hostId}>, **${firstUser}** has **1 more minute** to proceed...`);

            setTimeout(async () => {
                const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
                    new ButtonBuilder().setCustomId(`reroll-${giveawayId}`).setLabel("🔄 Reroll").setStyle(ButtonStyle.Primary),
                    new ButtonBuilder().setCustomId(`give-1m-${giveawayId}`).setLabel("⏲️ Give 1 Minute").setStyle(ButtonStyle.Success),
                    new ButtonBuilder().setCustomId(`end-ga-${giveawayId}`).setLabel("⛔ End Giveaway").setStyle(ButtonStyle.Danger)
                );
                await minibossChannel.send({
                    content: `⏳ **Time's up!** <@${hostId}>, choose an action for **${firstUser}**:`,
                    components: [row]
                });
            }, 60000);
        }

        // Every participant is already a winner, so there's nobody to reroll in:
        // drop the stalling players and re-issue the command for everyone left.
        if (id === `reroll-${giveawayId}`) {
            const restrictedSet = restrictedUsers.get(giveawayId);
            if (!restrictedSet || restrictedSet.size === 0) return;

            // restrictedUsers holds names scraped from the EPIC RPG message; map them back to winner IDs.
            const restrictedIds = await resolveWinnerIds(Array.from(restrictedSet));
            if (restrictedIds.length === 0) {
                return minibossChannel.send(`⚠️ Couldn't match **${Array.from(restrictedSet).join(", ")}** to a winner. Remove them manually or end the giveaway.`);
            }

            finalWinners = finalWinners.filter(uid => !restrictedIds.includes(uid));
            await updateChannelAccess(restrictedIds, false);
            for (const uid of restrictedIds) {
                await incrementStat(uid, guild.id, 'rerolled');
            }
            restrictedUsers.delete(giveawayId);

            await minibossChannel.send(
                `🔄 **Removed:** ${restrictedIds.map(uid => `<@${uid}>`).join(", ")}\n` +
                `🏆 **Remaining (${finalWinners.length}):** ${finalWinners.map(uid => `<@${uid}>`).join(", ") || "none"}`
            );
            botCmd = await sendCommandButtons();
        }
    });
}

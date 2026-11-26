import { DataTypes, Model } from "sequelize";
import { sequelize } from "../database";
import type { GrantRecord, GrantStore } from "../utils/minibossAccess";

// One row per player a running miniboss giveaway let into its channel. See utils/minibossAccess.ts.
export class MinibossGrant extends Model {}

MinibossGrant.init(
    {
        channelId: { type: DataTypes.STRING, primaryKey: true },
        userId: { type: DataTypes.STRING, primaryKey: true },
        hadOverride: { type: DataTypes.BOOLEAN, allowNull: false },
        prevView: { type: DataTypes.BOOLEAN, allowNull: true },
        prevSend: { type: DataTypes.BOOLEAN, allowNull: true },
        holds: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    },
    { sequelize, modelName: "MinibossGrant", tableName: "miniboss_grants", timestamps: false },
);

const toRecord = (row: MinibossGrant): GrantRecord => ({
    channelId: row.get("channelId") as string,
    userId: row.get("userId") as string,
    prev: row.get("hadOverride")
        ? { ViewChannel: row.get("prevView") as boolean | null, SendMessages: row.get("prevSend") as boolean | null }
        : null,
    holds: row.get("holds") as number,
});

export const grantStore: GrantStore = {
    async get(channelId, userId) {
        const row = await MinibossGrant.findOne({ where: { channelId, userId } });
        return row ? toRecord(row) : null;
    },
    async put(r) {
        await MinibossGrant.upsert({
            channelId: r.channelId,
            userId: r.userId,
            hadOverride: r.prev !== null,
            prevView: r.prev?.ViewChannel ?? null,
            prevSend: r.prev?.SendMessages ?? null,
            holds: r.holds,
        });
    },
    async remove(channelId, userId) {
        await MinibossGrant.destroy({ where: { channelId, userId } });
    },
    async all() {
        return (await MinibossGrant.findAll()).map(toRecord);
    },
};

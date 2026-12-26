import type { convexBackend } from "./convex-backend.ts"

/** A web check the member passed and the bot claimed, which every grant of the rules role needs. Answers the source it stands for */
export async function passedWebCheck(
    t: ReturnType<typeof convexBackend>,
    serverId: string,
    member: { userId: string; joinedAt: string },
    panelName: string,
    now: number,
) {
    const sourceId = await t.run(async (ctx) => {
        const panel = await ctx.db
            .query("rolePanels")
            .withIndex("by_server_name", (q) => q.eq("serverId", serverId).eq("name", panelName))
            .unique()
        const id = await ctx.db.insert("verificationLinks", {
            serverId,
            userId: member.userId,
            joinedAt: member.joinedAt,
            panelName,
            rulesRevision: panel!.published!.revision,
            publishedMessageId: panel!.published!.messageId,
            linkHash: `synthetic_${member.userId}_${now}_${Math.random()}`,
            sourceId: "",
            createdAt: now,
            linkExpiresAt: now + 600000,
            expiresAt: now + 86400000,
            status: "solved",
            attempts: 1,
            startedAt: now,
            solveExpiresAt: now + 90000,
            solvedAt: now,
            deliveryClaimedAt: now,
        })
        await ctx.db.patch(id, { sourceId: `verify_${id}` })
        return `verify_${id}`
    })
    return { sourceId, createdAt: now }
}

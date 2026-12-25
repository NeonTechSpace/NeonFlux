import assert from "node:assert/strict"
import test from "node:test"
import { LINK_HOST_DEFAULTS } from "@neonflux/contracts/link-previews"
import { Effect } from "effect"
import { createLevelingStore } from "../../bot/src/level-store.ts"
import { createLinkPreviewStore, LinkPreviewStoreError } from "../../bot/src/links-store.ts"
import { createModerationStore } from "../../bot/src/moderation-store.ts"
import { createReportStore, ReportStoreError } from "../../bot/src/report-store.ts"
import { adapterFixture } from "./adapter-fixture.ts"

const modules = {
    "../convex/reports.ts": () => import("../convex/reports.ts"),
    "../convex/linkPreviews.ts": () => import("../convex/linkPreviews.ts"),
    "../convex/leveling.ts": () => import("../convex/leveling.ts"),
    "../convex/moderation.ts": () => import("../convex/moderation.ts"),
}
const owner = {
    originServerId: "1",
    userId: "10",
    roleIds: [],
    isOwner: true,
    isAdministrator: false,
    nativePermissionAuthorized: true,
}

test("report, link preview and voice XP adapters round trip through the real HTTP boundary", async (t) => {
    const f = await adapterFixture(t, modules)
    const reports = createReportStore(f.config),
        links = createLinkPreviewStore(f.config),
        levels = createLevelingStore(f.config),
        moderation = createModerationStore(f.config),
        run = (effect: unknown): Promise<any> => f.run(effect)
    const submit = (reporterId: string) =>
        reports.submit({
            ...f.source(),
            originServerId: "1",
            reporter: { userId: reporterId, timeoutUntil: null },
            reason: "Synthetic reason",
            message: {
                messageId: "900",
                channelId: "30",
                authorId: "20",
                author: "member",
                authorRoleIds: [],
                authorProtected: false,
                content: "Synthetic text",
                attachments: 1,
            },
        })
    assert.deepEqual(await run(submit("21")), { type: "refused", reason: "off" })
    const saved = await run(
        moderation.manage({
            ...f.source(),
            actor: owner,
            operation: { type: "settings", patch: { reportChannelId: "50", reportHourlyLimit: 3 } },
        }),
    )
    assert.deepEqual([saved.settings.reportChannelId, saved.settings.reportHourlyLimit], ["50", 3])
    assert.equal((await run(submit("21"))).report.reportNo, 1)
    assert.equal(
        (await run(reports.query({ serverId: "1", operation: { type: "waiting" } }))).reports[0].reporters[0]
            .reporterId,
        "21",
    )
    assert.equal(
        (
            await run(
                reports.manage({
                    serverId: "1",
                    operation: { type: "card", reportNo: 1, card: { channelId: "50", messageId: "700" } },
                }),
            )
        ).report.cardId,
        "700",
    )
    assert.deepEqual(await run(reports.query({ serverId: "1", operation: { type: "channel" } })), {
        type: "channel",
        channelId: "50",
        waiting: false,
    })
    assert.equal(
        (await run(reports.query({ serverId: "1", operation: { type: "card", cardId: "700" } }))).report.count,
        1,
    )
    const refused = await run(
        Effect.flip(
            reports.manage({
                serverId: "1",
                operation: { type: "block", userId: "21", actor: { ...owner, isOwner: false } },
            }),
        ),
    )
    assert(refused instanceof ReportStoreError && refused.status === 403)

    const manager = { ...f.source(), originServerId: "1", actor: owner, managerAuthorized: true as const }
    const changed = await run(
        links.manage({
            ...manager,
            operation: { type: "settings", patch: { enabled: true, hosts: { x: "preview.example.com" } } },
        }),
    )
    assert.deepEqual(changed.settings.hosts, { ...LINK_HOST_DEFAULTS, x: "preview.example.com" })
    assert.deepEqual(await run(links.get({ serverId: "1" })), changed)
    const denied = await run(
        Effect.flip(
            links.manage({
                ...manager,
                actor: { ...owner, nativePermissionAuthorized: false },
                operation: { type: "settings", patch: { enabled: false } },
            }),
        ),
    )
    assert(denied instanceof LinkPreviewStoreError && denied.status === 403)

    await run(
        levels.manage({
            ...f.source(),
            actor: owner,
            operation: {
                type: "settings",
                expectedRevision: 1,
                patch: { enabled: true, voice: { xp: 10, dailyXp: 480 } },
            },
        }),
    )
    const off = await run(
        levels.manage({
            ...f.source(),
            actor: owner,
            operation: { type: "settings", expectedRevision: 2, patch: { voice: null } },
        }),
    )
    assert.equal("voice" in off.settings, false)
})

import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import { getFunctionName } from "convex/server"
import type { ConvexReactClient } from "convex/react"
import type { DashboardCatalog } from "@neonflux/backend/dashboard-contracts"
import {
    SETTINGS_TEMPLATE_FORMAT,
    SETTINGS_TEMPLATE_VERSION,
    TEMPLATE_MAX_BYTES,
    type SettingsTemplateFile,
    type TemplateApplyResult,
    type TemplateMapping,
    type TemplatePreviewResult,
} from "@neonflux/contracts/templates"
import { navigation, sectionIcons } from "../src/dashboard-sections.tsx"
import { TemplatesSettingsSection } from "../src/templates-settings.tsx"

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000" })
for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    FileReader: dom.window.FileReader,
    File: dom.window.File,
}))
    Object.defineProperty(globalThis, name, { value, configurable: true })

const { render, fireEvent, cleanup, act, within } = await import("@testing-library/react")
afterEach(cleanup)

const STAGING_SERVER_ID = "900"
const PROD_SERVER_ID = "200"

const prodCatalog: DashboardCatalog = {
    serverId: PROD_SERVER_ID,
    roles: [
        { id: PROD_SERVER_ID, name: "@everyone", position: 0 },
        { id: "2001", name: "Moderators", position: 5 },
        { id: "2002", name: "VIP", position: 3 },
        { id: "2003", name: "VIP", position: 2 },
        { id: "2004", name: "Contributors", position: 1 },
    ],
    channels: [
        { id: "2100", name: "Community", type: 4 },
        { id: "2101", name: "Support", type: 4 },
        { id: "2102", name: "mod-logs", type: 0, parentId: "2100" },
        { id: "2103", name: "general", type: 0, parentId: "2100" },
        { id: "2104", name: "general", type: 0, parentId: "2101" },
        { id: "2105", name: "announcements", type: 5, parentId: "2100" },
        { id: "2106", name: "Voice Lounge", type: 2, parentId: "2100" },
        { id: "2107", name: "help-desk", type: 15, parentId: "2101" },
    ],
}

function sampleTemplate(): SettingsTemplateFile {
    return {
        format: SETTINGS_TEMPLATE_FORMAT,
        version: SETTINGS_TEMPLATE_VERSION,
        exportedAt: Date.UTC(2026, 10, 15, 14, 30),
        sourceServerId: STAGING_SERVER_ID,
        sourceServerName: "Staging Guild",
        roles: [
            { id: STAGING_SERVER_ID, name: "@everyone", isEveryone: true },
            { id: "9001", name: "Moderators", isEveryone: false },
            { id: "9002", name: "VIP", isEveryone: false },
            { id: "9003", name: "Legacy Staff", isEveryone: false },
        ],
        channels: [
            { id: "9100", name: "Support", type: 4 },
            { id: "9101", name: "mod-logs", type: 0, parentId: "9100", parentName: "Support" },
            { id: "9102", name: "general", type: 0 },
            { id: "9103", name: "Voice Staging", type: 2 },
            { id: "9104", name: "questions", type: 15 },
        ],
        items: [
            {
                family: "general",
                sourceId: "general",
                value: { prefix: "!", replyStyle: "embed" },
            },
            {
                family: "suggestions",
                sourceId: "suggestions",
                value: { enabled: true, channelId: "9101" },
            },
            {
                family: "access",
                sourceId: "rolepicker",
                value: {
                    feature: "rolepicker",
                    allowRoleIds: ["9001", "9002"],
                    blockRoleIds: ["9003"],
                    allowUserIds: [],
                    blockUserIds: [],
                },
            },
        ],
        stripped: ["roles.reservations", "antinuke.trustedIds"],
    }
}

function makeActionClient(handlers: {
    exportTemplate?: (args: { sessionToken: string; serverId: string }) => Promise<SettingsTemplateFile>
    preview?: (args: {
        sessionToken: string
        serverId: string
        template: SettingsTemplateFile
        mapping: TemplateMapping
    }) => Promise<TemplatePreviewResult>
    apply?: (args: {
        sessionToken: string
        serverId: string
        template: SettingsTemplateFile
        mapping: TemplateMapping
        previewToken: string
    }) => Promise<TemplateApplyResult>
}) {
    const calls: Array<{ name: string; args: unknown }> = []
    const client = {
        action: async (ref: unknown, args: unknown) => {
            const name = getFunctionName(ref as never)
            calls.push({ name, args })
            if (name === "templates:exportTemplate" && handlers.exportTemplate) {
                return handlers.exportTemplate(args as { sessionToken: string; serverId: string })
            }
            if (name === "templates:preview" && handlers.preview) {
                return handlers.preview(
                    args as {
                        sessionToken: string
                        serverId: string
                        template: SettingsTemplateFile
                        mapping: TemplateMapping
                    },
                )
            }
            if (name === "templates:apply" && handlers.apply) {
                return handlers.apply(
                    args as {
                        sessionToken: string
                        serverId: string
                        template: SettingsTemplateFile
                        mapping: TemplateMapping
                        previewToken: string
                    },
                )
            }
            throw new Error(`Unexpected action ${name}`)
        },
    } as unknown as ConvexReactClient
    return { client, calls }
}

function jsonFile(name: string, payload: unknown): File {
    const text = typeof payload === "string" ? payload : JSON.stringify(payload, null, 2)
    return new File([text], name, { type: "application/json" })
}

async function uploadToInput(input: HTMLInputElement, file: File) {
    await act(async () => {
        fireEvent.change(input, { target: { files: [file] } })
    })
}

test("Export flow calls templateExport, downloads JSON, delays blob revocation by 1000ms, and displays exported counts and stripped fields", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] })
    const blobs: Blob[] = []
    const revoked: string[] = []
    const clickedDownloads: Array<{ href: string; download: string }> = []
    const originalClick = dom.window.HTMLAnchorElement.prototype.click
    const originalCreateObjectURL = URL.createObjectURL
    const originalRevokeObjectURL = URL.revokeObjectURL
    Object.assign(URL, {
        createObjectURL: (blob: Blob) => {
            blobs.push(blob)
            return "blob:synthetic-template-export"
        },
        revokeObjectURL: (url: string) => {
            revoked.push(url)
        },
    })
    dom.window.HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) {
        clickedDownloads.push({ href: this.href, download: this.download })
    }
    try {
        const exported = sampleTemplate()
        const { client, calls } = makeActionClient({
            exportTemplate: async () => exported,
        })
        const ui = render(
            createElement(TemplatesSettingsSection, {
                client,
                sessionToken: "synthetic-session",
                serverId: PROD_SERVER_ID,
                catalog: prodCatalog,
            }),
        )

        await act(async () => {
            fireEvent.click(ui.getByRole("button", { name: "Export settings template" }))
        })

        assert.equal(calls.length, 1)
        assert.deepEqual(calls[0], {
            name: "templates:exportTemplate",
            args: { sessionToken: "synthetic-session", serverId: PROD_SERVER_ID },
        })
        assert.deepEqual(clickedDownloads, [
            {
                href: "blob:synthetic-template-export",
                download: `neonflux-settings-template-${PROD_SERVER_ID}.json`,
            },
        ])
        // Blob URL stays alive for 1000ms so browser download startup never races revocation
        assert.deepEqual(revoked, [])
        await act(async () => {
            context.mock.timers.tick(999)
        })
        assert.deepEqual(revoked, [])
        await act(async () => {
            context.mock.timers.tick(1)
        })
        assert.deepEqual(revoked, ["blob:synthetic-template-export"])
        assert.equal(blobs.length, 1)
        const downloaded = JSON.parse(await blobs[0]!.text()) as SettingsTemplateFile
        assert.equal(downloaded.format, SETTINGS_TEMPLATE_FORMAT)
        assert.equal(downloaded.items.length, 3)

        const status = ui.getByRole("status").textContent ?? ""
        assert.match(status, /neonflux-settings-template-200\.json/)
        assert.match(status, /3 settings, 4 roles and 5 channels/)
        assert.match(status, /roles\.reservations, antinuke\.trustedIds/)

        const insights = navigation.find(([group]) => group === "Insights")
        assert.ok(insights)
        const backupIdx = insights[1].findIndex(([id]) => id === "backup")
        const templatesIdx = insights[1].findIndex(([id]) => id === "templates")
        const exportIdx = insights[1].findIndex(([id]) => id === "export")
        assert.equal(templatesIdx, backupIdx + 1)
        assert.equal(exportIdx, templatesIdx + 1)
        assert.equal(insights[1][templatesIdx]![1], "Settings templates")
        assert.ok(sectionIcons.templates.length > 0)

        // Unmounting before 1000ms revokes pending blob URL immediately
        await act(async () => {
            fireEvent.click(ui.getByRole("button", { name: "Export settings template" }))
        })
        assert.equal(revoked.length, 1)
        ui.unmount()
        assert.equal(revoked.length, 2)
    } finally {
        dom.window.HTMLAnchorElement.prototype.click = originalClick
        Object.assign(URL, {
            createObjectURL: originalCreateObjectURL,
            revokeObjectURL: originalRevokeObjectURL,
        })
    }
})

test("Importing a template auto-matches roles and channels, filters compatible target channels and applies an auto-inverted staging ID map", async () => {
    const { client } = makeActionClient({})
    const ui = render(
        createElement(TemplatesSettingsSection, {
            client,
            sessionToken: "synthetic-session",
            serverId: PROD_SERVER_ID,
            catalog: prodCatalog,
        }),
    )

    // Invalid template JSON displays an alert
    const templateInput = ui.getByLabelText("Choose template JSON") as HTMLInputElement
    await uploadToInput(templateInput, jsonFile("bad.json", "{not-json"))
    assert.match(ui.getByRole("alert").textContent ?? "", /not valid JSON/)

    // Oversized file displays an alert
    const oversized = new File(["{}"], "huge.json", { type: "application/json" })
    Object.defineProperty(oversized, "size", { value: TEMPLATE_MAX_BYTES + 1 })
    await uploadToInput(templateInput, oversized)
    assert.match(ui.getByRole("alert").textContent ?? "", /exceeds the 1\.5 MB size limit/)

    // Valid template JSON auto-matches roles and channels
    await uploadToInput(templateInput, jsonFile("staging-template.json", sampleTemplate()))

    const metadata = ui.getByRole("list", { name: "Template metadata" }).textContent ?? ""
    assert.match(metadata, /Staging Guild \(900\)/)
    assert.match(metadata, /3 settings/)

    const everyoneSelect = ui.getByLabelText("Target role for @everyone") as HTMLSelectElement
    const modSelect = ui.getByLabelText("Target role for @Moderators") as HTMLSelectElement
    const vipSelect = ui.getByLabelText("Target role for @VIP") as HTMLSelectElement
    const legacySelect = ui.getByLabelText("Target role for @Legacy Staff") as HTMLSelectElement
    assert.equal(everyoneSelect.value, PROD_SERVER_ID)
    assert.equal(modSelect.value, "2001")
    assert.equal(vipSelect.value, "")
    assert.equal(legacySelect.value, "")

    // Status badges distinguish Matched, Ambiguous and Unmapped
    const vipRow = vipSelect.closest("tr")!
    const legacyRow = legacySelect.closest("tr")!
    assert.ok(within(vipRow).getByText("Ambiguous"))
    assert.ok(within(legacyRow).getByText("Unmapped"))

    // Channel compatibility filtering in target dropdowns
    const categorySelect = ui.getByLabelText("Target channel for Support") as HTMLSelectElement
    const voiceSelect = ui.getByLabelText("Target channel for #Voice Staging") as HTMLSelectElement
    const forumSelect = ui.getByLabelText("Target channel for #questions") as HTMLSelectElement
    const generalSelect = ui.getByLabelText("Target channel for #general") as HTMLSelectElement
    const modLogsSelect = ui.getByLabelText("Target channel for #mod-logs") as HTMLSelectElement

    const ordered = [...ui.getByRole("table", { name: "Role and channel mapping" }).querySelectorAll("select")].map(
        (select) => Boolean(select.value),
    )
    assert.deepEqual(ordered, [...ordered].sort())
    assert.equal(categorySelect.value, "2101")
    assert.equal(modLogsSelect.value, "2102")
    assert.equal(generalSelect.value, "")
    assert.ok(within(generalSelect.closest("tr")!).getByText("Ambiguous"))

    assert.deepEqual(
        [...categorySelect.options].map((option) => option.value),
        ["", "2100", "2101"],
    )
    assert.deepEqual(
        [...voiceSelect.options].map((option) => option.value),
        ["", "2106"],
    )
    assert.deepEqual(
        [...forumSelect.options].map((option) => option.value),
        ["", "2107", "2102", "2103", "2104", "2105"],
    )
    assert.deepEqual(
        [...modLogsSelect.options].map((option) => option.value),
        ["", "2102", "2103", "2104", "2105"],
    )

    // Load a clone staging-id-map.json (prod -> staging) and verify automatic inversion for staging -> prod
    const idMapInput = ui.getByLabelText("Load ID map JSON (optional)") as HTMLInputElement
    await uploadToInput(
        idMapInput,
        jsonFile("staging-id-map.json", {
            sourceGuildId: PROD_SERVER_ID,
            targetGuildId: STAGING_SERVER_ID,
            roleIdMap: {
                [PROD_SERVER_ID]: STAGING_SERVER_ID,
                "2001": "9001",
                "2002": "9002",
                "2004": "9003",
            },
            channelIdMap: {
                "2101": "9100",
                "2102": "9101",
                "2104": "9102",
                "2106": "9103",
                "2107": "9104",
            },
        }),
    )

    assert.equal(ui.getByRole("status").textContent, "Loaded ID map (reversed)")
    assert.equal(vipSelect.value, "2002")
    assert.equal(legacySelect.value, "2004")
    assert.equal(generalSelect.value, "2104")
    assert.equal(voiceSelect.value, "2106")
    assert.equal(forumSelect.value, "2107")
    assert.ok(within(vipSelect.closest("tr")!).getByText("Matched"))
    assert.ok(within(legacySelect.closest("tr")!).getByText("Matched"))
})

test("Preview flow displays disposition counts, warnings and field diffs and disables Apply when viewer is not owner", async () => {
    const previewResponse: TemplatePreviewResult = {
        previewToken: "tok-non-owner",
        sourceServerId: STAGING_SERVER_ID,
        targetServerId: PROD_SERVER_ID,
        canApply: false,
        summary: { create: 1, update: 1, unchanged: 1, blocked: 1, skipped: 1 },
        warnings: ["Suggestions will post into <#2102> once enabled"],
        items: [
            {
                family: "general",
                sourceId: "general",
                targetId: "general",
                disposition: "update",
                changes: [{ path: "prefix", before: "?", after: "!" }],
            },
            {
                family: "suggestions",
                sourceId: "suggestions",
                targetId: "suggestions",
                disposition: "create",
                warning: "Turns on suggestions in <#2102>",
                changes: [{ path: "channelId", after: "2102" }],
            },
            {
                family: "access",
                sourceId: "rolepicker",
                targetId: "rolepicker",
                disposition: "blocked",
                reason: "Unmapped role 9003",
            },
        ],
    }

    const { client, calls } = makeActionClient({
        preview: async () => previewResponse,
    })

    const ui = render(
        createElement(TemplatesSettingsSection, {
            client,
            sessionToken: "synthetic-session",
            serverId: PROD_SERVER_ID,
            catalog: prodCatalog,
        }),
    )

    await uploadToInput(
        ui.getByLabelText("Choose template JSON") as HTMLInputElement,
        jsonFile("t.json", sampleTemplate()),
    )
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Preview changes" }))
    })

    assert.equal(calls.length, 1)
    assert.equal(calls[0]!.name, "templates:preview")

    const summary = ui.getByRole("list", { name: "Preview summary" }).textContent ?? ""
    assert.match(summary, /Create: 1/)
    assert.match(summary, /Update: 1/)
    assert.match(summary, /Unchanged: 1/)
    assert.match(summary, /Blocked: 1/)
    assert.match(summary, /Skipped: 1/)

    const previewSection = within(ui.getByRole("region", { name: "Preview and apply" }))
    assert.ok(previewSection.getByText("Suggestions will post into #mod-logs once enabled"))
    assert.ok(previewSection.getByText("Unmapped role 9003"))
    assert.ok(previewSection.getByText("Turns on suggestions in #mod-logs"))
    assert.ok(previewSection.getByText("~ Changed"))
    assert.ok(previewSection.getByText("+ Added"))
    assert.ok(previewSection.getByText("#mod-logs"))

    assert.ok(
        ui.getByText("Only the server owner can apply a settings template. Managers can export and preview changes"),
    )
    const applyButton = ui.getByRole("button", { name: "Apply template" }) as HTMLButtonElement
    assert.equal(applyButton.disabled, true)
})

test("Owner confirmation checkbox gates Apply template, sends exact previewToken and renders applied summary", async () => {
    const previewResponse: TemplatePreviewResult = {
        previewToken: "tok-owner-verified-42",
        sourceServerId: STAGING_SERVER_ID,
        targetServerId: PROD_SERVER_ID,
        canApply: true,
        summary: { create: 1, update: 1, unchanged: 1, blocked: 0, skipped: 0 },
        warnings: [],
        items: [
            {
                family: "general",
                sourceId: "general",
                targetId: "general",
                disposition: "update",
                changes: [{ path: "prefix", before: "?", after: "!" }],
            },
        ],
    }

    const applyResponse: TemplateApplyResult = {
        applied: 2,
        created: 1,
        updated: 1,
        unchanged: 1,
        skipped: 0,
        blocked: 0,
        reloadedFamilies: ["general", "suggestions"],
        items: [
            { family: "general", sourceId: "general", targetId: "general", status: "updated" },
            { family: "suggestions", sourceId: "suggestions", targetId: "suggestions", status: "created" },
        ],
    }

    const { client, calls } = makeActionClient({
        preview: async () => previewResponse,
        apply: async () => applyResponse,
    })

    const ui = render(
        createElement(TemplatesSettingsSection, {
            client,
            sessionToken: "synthetic-session",
            serverId: PROD_SERVER_ID,
            catalog: prodCatalog,
        }),
    )

    await uploadToInput(
        ui.getByLabelText("Choose template JSON") as HTMLInputElement,
        jsonFile("t.json", sampleTemplate()),
    )
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Preview changes" }))
    })

    const applyButton = ui.getByRole("button", { name: "Apply template" }) as HTMLButtonElement
    assert.equal(applyButton.disabled, true)

    const confirmBox = ui.getByRole("checkbox", {
        name: "I reviewed the changes and warnings above and want to apply them to this server",
    }) as HTMLInputElement
    assert.equal(confirmBox.checked, false)

    fireEvent.click(confirmBox)
    assert.equal(confirmBox.checked, true)
    assert.equal(applyButton.disabled, false)

    await act(async () => {
        fireEvent.click(applyButton)
    })

    assert.equal(calls.length, 2)
    assert.equal(calls[1]!.name, "templates:apply")
    const applyArgs = calls[1]!.args as {
        sessionToken: string
        serverId: string
        previewToken: string
        mapping: TemplateMapping
    }
    assert.equal(applyArgs.sessionToken, "synthetic-session")
    assert.equal(applyArgs.serverId, PROD_SERVER_ID)
    assert.equal(applyArgs.previewToken, "tok-owner-verified-42")
    assert.equal(applyArgs.mapping.roles["9001"], "2001")
    assert.equal(applyArgs.mapping.channels["9101"], "2102")

    const status = ui.getByRole("status").textContent ?? ""
    assert.match(status, /Applied 2 settings: 1 created, 1 updated, 1 unchanged, 0 skipped, 0 blocked/)
    assert.match(status, /Updated features: General settings, Suggestions/)
})

test("Editing a role mapping, channel mapping or family filter invalidates stale preview until preview runs again", async () => {
    const previewMappings: TemplateMapping[] = []
    const { client } = makeActionClient({
        preview: async ({ mapping }) => {
            previewMappings.push(mapping)
            return {
                previewToken: `tok-${previewMappings.length}`,
                sourceServerId: STAGING_SERVER_ID,
                targetServerId: PROD_SERVER_ID,
                canApply: true,
                summary: { create: 0, update: 1, unchanged: 0, blocked: 0, skipped: 0 },
                warnings: [],
                items: [
                    {
                        family: "general",
                        sourceId: "general",
                        targetId: "general",
                        disposition: "update",
                        changes: [{ path: "prefix", before: "?", after: "!" }],
                    },
                ],
            }
        },
    })

    const ui = render(
        createElement(TemplatesSettingsSection, {
            client,
            sessionToken: "synthetic-session",
            serverId: PROD_SERVER_ID,
            catalog: prodCatalog,
        }),
    )

    await uploadToInput(
        ui.getByLabelText("Choose template JSON") as HTMLInputElement,
        jsonFile("t.json", sampleTemplate()),
    )

    // Preview #1
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Preview changes" }))
    })
    assert.ok(ui.queryByRole("button", { name: "Apply template" }))

    // Editing a role dropdown clears preview and disables apply until re-previewed
    fireEvent.change(ui.getByLabelText("Target role for @VIP"), { target: { value: "2002" } })
    assert.equal(ui.queryByRole("button", { name: "Apply template" }), null)
    assert.match(ui.getByRole("status").textContent ?? "", /Run Preview changes again before applying/)

    // Preview #2 sees the updated role mapping
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Preview changes" }))
    })
    assert.equal(previewMappings[1]!.roles["9002"], "2002")
    assert.ok(ui.queryByRole("button", { name: "Apply template" }))

    // Editing a channel dropdown invalidates preview again
    fireEvent.change(ui.getByLabelText("Target channel for #general"), { target: { value: "2103" } })
    assert.equal(ui.queryByRole("button", { name: "Apply template" }), null)

    // Preview #3 sees the updated channel mapping
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Preview changes" }))
    })
    assert.equal(previewMappings[2]!.channels["9102"], "2103")

    // Unchecking a family invalidates preview and sends explicit families filter on next preview
    fireEvent.click(ui.getByRole("checkbox", { name: "Member access lists" }))
    assert.equal(ui.queryByRole("button", { name: "Apply template" }), null)

    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Preview changes" }))
    })
    assert.deepEqual(previewMappings[3]!.families, ["suggestions", "general"])
})

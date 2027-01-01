import type { DashboardConfigurationFamily } from "@neonflux/contracts/dashboard"

export interface McpFamilyGuide<Example = Record<string, unknown>> {
    readonly family: string
    readonly tool: string
    readonly summary: string
    readonly readWith: string
    readonly operations: readonly {
        readonly type: string
        readonly description: string
        readonly example: Example
    }[]
    readonly notes?: readonly string[]
}

type GuideTemplate = McpFamilyGuide<Record<string, unknown> | ((now: number) => Record<string, unknown>)>

function utcMinute(now: number, daysAhead: number, hour: number) {
    const date = new Date(now + daysAhead * 86_400_000)
    date.setUTCHours(hour, 0, 0, 0)
    return date.toISOString().slice(0, 16)
}

const CH1 = "100000000000000001"
const CH2 = "100000000000000002"
const CAT1 = "100000000000000010"
const ROLE1 = "200000000000000001"
const ROLE2 = "200000000000000002"
const USER1 = "300000000000000001"
const MSG1 = "400000000000000001"
const BOT1 = "500000000000000001"
const HOOK1 = "600000000000000001"

const configGuide = (
    family: DashboardConfigurationFamily,
    summary: string,
    operations: GuideTemplate["operations"],
    notes?: readonly string[],
): GuideTemplate => ({
    family,
    tool: "neonflux_apply_config",
    summary,
    readWith: `neonflux_read_config({ family: "${family}" })`,
    operations,
    ...(notes ? { notes } : {}),
})

type SpecialFamily = "general" | "roles" | "messages" | "logs" | "analytics" | "structure" | "recovery"

const SPECIAL_GUIDES: Record<SpecialFamily, GuideTemplate> = {
    general: {
        family: "general",
        tool: "neonflux_update_general",
        summary: "Server command prefix and default bot reply style",
        readWith: 'neonflux_read_config({ family: "general" })',
        operations: [
            {
                type: "update",
                description:
                    "Update the command prefix (1 to 5 chars from !$%&*+,.?~^|:/-) and optional replyStyle (embed or text)",
                example: {
                    expectedRevision: 1,
                    prefix: "!",
                    replyStyle: "embed",
                },
            },
        ],
        notes: [
            'Pass the current revision from neonflux_read_config({ family: "general" }) as expectedRevision',
            "Bot server nickname is managed separately under the nickname family",
        ],
    },
    roles: {
        family: "roles",
        tool: "neonflux_apply_roles",
        summary: "Reaction role panels, rules verification panel, autorole defaults, and member role reservations",
        readWith: 'neonflux_read_config({ family: "roles" })',
        operations: [
            {
                type: "settings (reaction)",
                description: "Enable or disable reaction role panels (section reaction only accepts panelsEnabled)",
                example: {
                    section: "reaction",
                    expectedRevision: 1,
                    operation: { type: "settings", patch: { panelsEnabled: true } },
                },
            },
            {
                type: "settings (autorole)",
                description:
                    "Configure join autorole settings (autoroleEnabled, humansOnly, up to 250 autoroleIds, up to 200 reservations)",
                example: {
                    section: "autorole",
                    expectedRevision: 1,
                    operation: {
                        type: "settings",
                        patch: {
                            autoroleEnabled: true,
                            humansOnly: true,
                            autoroleIds: [ROLE1],
                            reservations: [{ userId: USER1, roleIds: [ROLE2] }],
                        },
                    },
                },
            },
            {
                type: "settings (verification)",
                description:
                    "Toggle rules verification. Members react to the rules message and pass a visual check on the website. turnstileEnabled asks Cloudflare Turnstile too, which is recommended and starts off. It can be true only where neonflux_read_config reports turnstile as ready and turnstileSiteConfigured as true. verificationKickEnabled kicks whoever joins from then on and does not verify within verificationKickHours, 24 unless set, after a direct message that says why. It starts off",
                example: {
                    section: "verification",
                    expectedRevision: 1,
                    operation: {
                        type: "settings",
                        patch: {
                            verificationEnabled: true,
                            turnstileEnabled: true,
                        },
                    },
                },
            },
            {
                type: "panel-create",
                description:
                    "Create a reaction panel (up to 20 mappings) or verification panel (1 mapping) and optionally post it with publication. title is an optional name for people, up to 64 chars",
                example: {
                    section: "reaction",
                    expectedRevision: 1,
                    operation: {
                        type: "panel-create",
                        name: "colors",
                        kind: "reaction",
                        exclusive: false,
                        mappings: [
                            {
                                emoji: "🔵",
                                roleId: ROLE1,
                                prerequisiteRoleIds: [],
                                exclusionRoleIds: [],
                            },
                        ],
                    },
                    publication: {
                        channelId: CH1,
                        content: { content: "React below to choose your color role" },
                    },
                },
            },
            {
                type: "panel-update",
                description:
                    "Update panel settings (non-empty patch) and optionally post a new message or edit an existing reaction panel in place",
                example: {
                    section: "reaction",
                    expectedRevision: 2,
                    operation: {
                        type: "panel-update",
                        name: "colors",
                        expectedRevision: 1,
                        inPlace: true,
                        patch: {
                            enabled: true,
                            exclusive: false,
                            mappings: [
                                {
                                    emoji: "🔵",
                                    roleId: ROLE1,
                                    prerequisiteRoleIds: [],
                                    exclusionRoleIds: [],
                                },
                            ],
                        },
                    },
                    publication: {
                        channelId: CH1,
                        content: { content: "Updated color role panel" },
                        edit: true,
                    },
                },
            },
            {
                type: "panel-retire",
                description:
                    "Remove roles granted by a panel and unpublish it while keeping its config (Owner or Administrator)",
                example: {
                    section: "reaction",
                    expectedRevision: 2,
                    operation: { type: "panel-retire", name: "colors" },
                },
            },
            {
                type: "panel-delete",
                description:
                    "Remove all roles granted by a panel across revisions and delete it (Owner or Administrator)",
                example: {
                    section: "reaction",
                    expectedRevision: 2,
                    operation: { type: "panel-delete", name: "colors" },
                },
            },
            {
                type: "autorole-retire",
                description:
                    "Remove previously granted autoroles after clearing autoroleIds and reservations (Owner or Administrator)",
                example: {
                    section: "autorole",
                    expectedRevision: 2,
                    operation: { type: "autorole-retire" },
                },
            },
        ],
        notes: [
            "Outer expectedRevision is roles.revision and panel-update inner operation.expectedRevision is panel.revision",
            "Roles has no separate panel-post type: pass publication: { channelId, content } on panel-create or panel-update (with at least one key in patch)",
            "publication.edit: true requires inPlace: true on a posted reaction panel in the same channel",
            "Max 50 reaction panels and 1 verification panel per server. Assigned roles must sit below NeonFlux and hold only safe member permissions",
        ],
    },
    messages: {
        family: "messages",
        tool: "neonflux_send_message",
        summary: "Send one-off plain text or rich embed messages through the bot to a Fluxer channel",
        readWith: 'neonflux_read_config({ family: "messages" })',
        operations: [
            {
                type: "send (text)",
                description: "Send a plain text message using PublishingContent",
                example: {
                    channelId: CH1,
                    content: { content: "Welcome to the server!" },
                },
            },
            {
                type: "send (embed)",
                description: "Send a full PublishingContent payload with optional text and rich embed",
                example: (now) => ({
                    channelId: CH1,
                    content: {
                        content: "Server update",
                        embed: {
                            title: "Community Guidelines",
                            description: "Please read the rules before posting",
                            url: "https://example.com/rules",
                            color: 5793266,
                            timestamp: new Date(now).toISOString(),
                            author: {
                                name: "Server Staff",
                                url: "https://example.com",
                                iconUrl: "https://example.com/icon.png",
                            },
                            footer: {
                                text: "Updated monthly",
                                iconUrl: "https://example.com/footer.png",
                            },
                            thumbnail: { url: "https://example.com/thumb.png", description: "Crest" },
                            image: { url: "https://example.com/banner.png", description: "Banner" },
                            fields: [{ name: "Rule 1", value: "Be respectful", inline: true }],
                        },
                    },
                }),
            },
        ],
        notes: [
            'Look up target channel IDs with neonflux_list_channels() and check recent delivery jobs with neonflux_read_config({ family: "messages" })',
            "PublishingContent always requires content (string up to 2000 chars, may be empty string when embed has visible content)",
            "Embed limits: title 256, description 4096, author.name 256, footer.text 2048, up to 25 fields (name 256, value 1024), color 0 to 16777215, http/https URLs up to 2048 chars, total embed text max 6000 chars",
            "At most 4 dashboard messages may be queued or reserved at once. Paused during DEFCON 1",
        ],
    },
    logs: {
        family: "logs",
        tool: "neonflux_apply_logs",
        summary: "Channel logging module switch, category routes, event-level overrides, and message channel filters",
        readWith: 'neonflux_read_config({ family: "logs" })',
        operations: [
            {
                type: "module",
                description: "Turn channel logging on or off (expectedRevision is settings.revision)",
                example: { type: "module", expectedRevision: 1, enabled: true },
            },
            {
                type: "routes-batch",
                description:
                    "Configure multiple grouped category routes and optional module switch together (expectedRevision is settings.configRevision)",
                example: {
                    type: "routes-batch",
                    expectedRevision: 1,
                    enabled: true,
                    preset: "single",
                    syncModerationLogChannel: true,
                    routes: [
                        { category: "messages", enabled: true, channelId: CH1 },
                        { category: "moderation", enabled: true, channelId: CH1 },
                    ],
                },
            },
            {
                type: "route",
                description:
                    "Set one category route destination and toggle (expectedRevision is that route's revision)",
                example: {
                    type: "route",
                    category: "messages",
                    expectedRevision: 1,
                    enabled: true,
                    channelId: CH1,
                },
            },
            {
                type: "clear",
                description: "Clear one category route destination (expectedRevision is that route's revision)",
                example: { type: "clear", category: "messages", expectedRevision: 2 },
            },
            {
                type: "event-route",
                description:
                    "Override one event type or audit-entry:<codeNumber> selector (expectedRevision is settings.configRevision)",
                example: {
                    type: "event-route",
                    eventType: "message-delete",
                    expectedRevision: 2,
                    enabled: true,
                    channelId: CH1,
                },
            },
            {
                type: "event-clear",
                description: "Remove an event-level override (expectedRevision is settings.configRevision)",
                example: { type: "event-clear", eventType: "message-delete", expectedRevision: 3 },
            },
            {
                type: "channels",
                description:
                    "Set message logging channel filter (expectedRevision is settings.revision, allChannels true requires empty messageChannelIds)",
                example: {
                    type: "channels",
                    expectedRevision: 1,
                    allChannels: true,
                    messageChannelIds: [],
                    excludedChannelIds: [CH2],
                },
            },
            {
                type: "webhook-posts",
                description: "Toggle logging of webhook-message-create events (expectedRevision is settings.revision)",
                example: { type: "webhook-posts", expectedRevision: 1, enabled: true },
            },
            {
                type: "join-pings",
                description:
                    "Replace who the post about a new member notifies, up to 10 userIds and 10 roleIds (expectedRevision is settings.revision, two empty lists notify nobody). It notifies at most once a minute and needs Member joined to be logged",
                example: { type: "join-pings", expectedRevision: 1, userIds: ["100000000000000005"], roleIds: [] },
            },
        ],
        notes: [
            "Pass settings.configRevision as outer expectedConfigRevision along with the operation object",
            "Grouped categories: settings, moderation, security, operations, messages, membership, resources, voice (routes-batch presets: single, three-channel, custom)",
            "expectedRevision checks settings.revision for module/channels/webhook-posts/join-pings, route.revision for route/clear, and settings.configRevision for event-route/event-clear/routes-batch",
            "On event-route with enabled: false, omit both channelId and ownerId. Max 500 channels in messageChannelIds and 500 in excludedChannelIds",
        ],
    },
    analytics: {
        family: "analytics",
        tool: "neonflux_update_analytics",
        summary: "Aggregated anonymous server activity counts (messages, joins, leaves, onboarding, top channels)",
        readWith: 'neonflux_read_config({ family: "analytics", range: 7 })',
        operations: [
            {
                type: "toggle",
                description: "Enable or disable aggregated analytics collection using current revision",
                example: { expectedRevision: 0, enabled: true },
            },
        ],
        notes: [
            "Read with neonflux_read_config using range 7 or 30 and optional channelId for hourly activity",
            "Counts are strictly aggregated buckets and never store member identities",
        ],
    },
    structure: {
        family: "structure",
        tool: "neonflux_save_structure",
        summary: "Rename and reorder Fluxer categories and channels with three-way merge validation",
        readWith: "neonflux_read_structure({ refresh: true })",
        operations: [
            {
                type: "preview",
                description:
                    "Preview per-item dispositions without changing Fluxer by passing previewOnly: true with base and draft",
                example: {
                    base: [
                        { id: CAT1, type: "category", name: "Community", parentId: null },
                        { id: CH1, type: "text", name: "general", parentId: CAT1 },
                    ],
                    draft: [
                        { id: CAT1, type: "category", name: "Community Hub", parentId: null },
                        { id: CH1, type: "text", name: "lobby", parentId: CAT1 },
                    ],
                    previewOnly: true,
                },
            },
            {
                type: "save",
                description:
                    "Apply renames and category/channel reorders using base (from neonflux_read_structure) and updated draft",
                example: {
                    base: [
                        { id: CAT1, type: "category", name: "Community", parentId: null },
                        { id: CH1, type: "text", name: "general", parentId: CAT1 },
                    ],
                    draft: [
                        { id: CAT1, type: "category", name: "Community Hub", parentId: null },
                        { id: CH1, type: "text", name: "lobby", parentId: CAT1 },
                    ],
                },
            },
        ],
        notes: [
            "StructureEntry types: category, text, voice, stage, announcement, forum, media, link. Names are 1 to 100 non-empty chars",
            "Keep exact same IDs and types in valid sibling order (each category followed immediately by its child channels). Max 500 entries and 100 changes per save",
            "Always run neonflux_read_structure({ refresh: true }) before previewing or saving",
        ],
    },
    recovery: {
        family: "recovery",
        tool: "read-only",
        summary: "Read-only inbox of failed, blocked, or uncertain bot work, setup warnings, and active DEFCON notices",
        readWith: 'neonflux_read_config({ family: "recovery" })',
        operations: [
            {
                type: "read",
                description:
                    "List current recovery inbox entries via neonflux_read_config, with optional removalsBefore cursor for stopped role removals",
                example: (now) => ({ family: "recovery", removalsBefore: now }),
            },
        ],
        notes: [
            "Recovery is read-only. Each entry includes summary and next instructions naming the command or operation to settle it",
            "Never blindly repeat uncertain sends, deletes, or role changes without reconciling first",
        ],
    },
}

const CONFIG_GUIDES: Record<DashboardConfigurationFamily, GuideTemplate> = {
    responses: configGuide(
        "responses",
        "Custom prefix commands (kind custom) and keyword autoresponders (kind auto)",
        [
            {
                type: "module",
                description: "Enable or disable custom commands or autoresponders",
                example: { kind: "custom", operation: { type: "module", enabled: true } },
            },
            {
                type: "create",
                description: "Quick-create a custom command or autoresponder (auto requires trigger)",
                example: {
                    kind: "custom",
                    operation: {
                        type: "create",
                        name: "faq",
                        reply: { type: "text", text: "Check the pinned docs, {user.mention}!" },
                    },
                },
            },
            {
                type: "definition-create",
                description: "Create a full custom command or autoresponder with scopes, cooldown, and priority",
                example: {
                    kind: "auto",
                    operation: {
                        type: "definition-create",
                        definition: {
                            name: "greet",
                            trigger: { mode: "contains", text: "hello" },
                            reply: {
                                type: "embed",
                                embed: {
                                    title: "Hello!",
                                    description: "Welcome {user.name}",
                                    color: 5793266,
                                },
                            },
                            channelIds: [CH1],
                            roleIds: [],
                            cooldownSeconds: 30,
                            priority: 0,
                            enabled: true,
                        },
                    },
                },
            },
            {
                type: "definition-update",
                description: "Replace all fields of an existing definition (omit trigger for kind custom)",
                example: {
                    kind: "custom",
                    operation: {
                        type: "definition-update",
                        definition: {
                            name: "faq",
                            reply: { type: "text", text: "Updated FAQ link" },
                            channelIds: [],
                            roleIds: [],
                            cooldownSeconds: 10,
                            priority: 0,
                            enabled: true,
                        },
                    },
                },
            },
            {
                type: "update",
                description:
                    "Update one field (response, channels, roles, cooldown, plus trigger or priority on kind auto)",
                example: {
                    kind: "auto",
                    operation: { type: "update", name: "greet", field: "cooldown", cooldownSeconds: 60 },
                },
            },
            {
                type: "enable / disable / delete",
                description: "Toggle or delete a definition by kind and name",
                example: { kind: "custom", operation: { type: "delete", name: "faq" } },
            },
        ],
        [
            'Every responses operation is wrapped as { kind: "custom" | "auto", operation: { type, ... } }',
            "Max 100 definitions per server. Names are 1 to 32 lowercase [a-z0-9_-] and cannot match built-in commands",
            "Placeholders: {user.name}, {user.id}, {user.mention}, {channel.id}, {server.id}, {args}. {args} is what the member types after a custom command, and {args|everyone} says everyone when they type nothing. cooldownSeconds 0 to 3600, priority -100 to 100",
        ],
    ),
    publishing: configGuide(
        "publishing",
        "Reusable message drafts and templates (PublishingContent) plus tracked post management",
        [
            {
                type: "settings",
                description: "Turn sending and editing saved messages on or off",
                example: { type: "settings", patch: { enabled: true } },
            },
            {
                type: "draft-create",
                description: "Create a draft or template (kind draft or template, content optional)",
                example: {
                    type: "draft-create",
                    kind: "template",
                    name: "welcome-msg",
                    content: { content: "Welcome {user.mention} to {server.name}!" },
                },
            },
            {
                type: "draft-set",
                description: "Replace full PublishingContent on an existing draft or template",
                example: {
                    type: "draft-set",
                    kind: "template",
                    name: "welcome-msg",
                    expectedRevision: 1,
                    content: {
                        content: "",
                        embed: {
                            title: "Welcome",
                            description: "Glad to see you, {user.name}!",
                            color: 5793266,
                        },
                    },
                },
            },
            {
                type: "draft-update",
                description:
                    "Change one part of a draft: content { content }, embed { embed }, embed-clear, or embed-property with field title, description, url, color, timestamp, author, footer, image or thumbnail and its value",
                example: {
                    type: "draft-update",
                    kind: "draft",
                    name: "news",
                    expectedRevision: 1,
                    edit: { type: "embed-property", field: "title", value: "Weekly Update" },
                },
            },
            {
                type: "draft-update (fields)",
                description:
                    "Change the embed's fields with field-add { field }, field-set { index, field }, field-remove { index } or fields-clear. index counts from 1",
                example: {
                    type: "draft-update",
                    kind: "draft",
                    name: "news",
                    expectedRevision: 2,
                    edit: { type: "field-add", field: { name: "When", value: "Friday", inline: true } },
                },
            },
            {
                type: "draft-clone",
                description: "Clone a draft or template to a new kind and name",
                example: {
                    type: "draft-clone",
                    kind: "draft",
                    name: "news",
                    expectedRevision: 1,
                    toKind: "template",
                    toName: "news-template",
                },
            },
            {
                type: "draft-delete",
                description: "Delete a draft or template at its current revision",
                example: { type: "draft-delete", kind: "draft", name: "news", expectedRevision: 1 },
            },
            {
                type: "edit",
                description: "Edit a tracked post from a draft or template (Owner or Administrator)",
                example: {
                    type: "edit",
                    kind: "draft",
                    name: "news",
                    expectedRevision: 1,
                    postNo: 1,
                    expectedGeneration: 1,
                },
            },
            {
                type: "forget",
                description: "Remove a tracked post record",
                example: { type: "forget", postNo: 1, expectedGeneration: 1 },
            },
            {
                type: "resolve",
                description:
                    "Settle an uncertain tracked post as sent (with optional messageId) or failed (Owner or Administrator)",
                example: {
                    type: "resolve",
                    postNo: 1,
                    expectedGeneration: 1,
                    outcome: "sent",
                    messageId: MSG1,
                },
            },
        ],
        [
            'draft-set and draft-create (when content is passed) require deliverable non-empty PublishingContent, with content as a string even when only the embed shows. neonflux_describe_family({ family: "messages" }) shows every embed field',
            "Templates created here are referenced by name and revision in greetings, schedules, milestones, tickets, and events",
        ],
    ),
    greetings: configGuide(
        "greetings",
        "Automated welcome channel, welcome DM, and goodbye messages bound to publishing templates",
        [
            {
                type: "set",
                description:
                    "Write a greeting's text directly and turn it on, without a template. Omit channelId for dm, include it for welcome and goodbye",
                example: {
                    type: "set",
                    route: "welcome",
                    text: "Welcome {user.mention} to {server.name}!",
                    channelId: CH1,
                },
            },
            {
                type: "configure",
                description:
                    "Bind a publishing template to route (welcome, dm, or goodbye). Omit channelId for dm, include it for welcome and goodbye",
                example: {
                    type: "configure",
                    route: "welcome",
                    templateName: "welcome-msg",
                    expectedTemplateRevision: 1,
                    channelId: CH1,
                    timing: "join",
                },
            },
            {
                type: "module",
                description: "Enable or disable one greeting route",
                example: { type: "module", route: "welcome", enabled: true },
            },
            {
                type: "mentions",
                description:
                    "Let a welcome or goodbye also notify the members and roles its text mentions, such as <@ID> and <@&ID>. Off by default, when only {user.mention} notifies",
                example: { type: "mentions", route: "welcome", enabled: true },
            },
            {
                type: "clear",
                description: "Clear a route's template and channel binding",
                example: { type: "clear", route: "welcome" },
            },
            {
                type: "settings",
                description: "Set claimsPerMinute (1 to 60) and/or retentionDays (30 to 3650)",
                example: { type: "settings", claimsPerMinute: 15, retentionDays: 60 },
            },
        ],
        [
            "Create a kind template item in publishing first to obtain templateName and expectedTemplateRevision",
            "timing is join or verified (goodbye only allows join or omitted). Placeholders: {user.name}, {user.id}, {user.mention}, {server.name}, {server.id}, plus {channel.id} on welcome/goodbye",
        ],
    ),
    tickets: configGuide(
        "tickets",
        "Support ticket system, categories, intake questions, canned replies, and reaction panels",
        [
            {
                type: "settings",
                description: "Toggle tickets and/or set retentionDays (1 to 365)",
                example: { type: "settings", enabled: true, retentionDays: 90 },
            },
            {
                type: "category-create",
                description:
                    "Create a private or public ticket category (up to 250 supportRoleIds). mentionSupport is whether the first message of a new ticket mentions those roles, on when left out",
                example: {
                    type: "category-create",
                    name: "support",
                    visibility: "private",
                    description: "General member support",
                    parentId: CAT1,
                    supportRoleIds: [ROLE1],
                },
            },
            {
                type: "category-update",
                description:
                    "Patch a category (enabled, visibility, description, parentId, supportRoleIds, mentionSupport, or up to 25 intake questions). A posted panel shows a new description by itself",
                example: {
                    type: "category-update",
                    name: "support",
                    expectedRevision: 1,
                    patch: {
                        enabled: true,
                        questions: ["What do you need help with?", "Any steps to reproduce?"],
                    },
                },
            },
            {
                type: "category-delete",
                description: "Delete a ticket category at its current revision",
                example: { type: "category-delete", name: "support", expectedRevision: 2 },
            },
            {
                type: "canned-set",
                description: "Attach a publishing template as a named canned reply on a category",
                example: {
                    type: "canned-set",
                    name: "support",
                    expectedRevision: 2,
                    cannedName: "thanks",
                    templateName: "ticket-thanks",
                    expectedTemplateRevision: 1,
                },
            },
            {
                type: "canned-remove",
                description: "Remove a canned reply from a category",
                example: {
                    type: "canned-remove",
                    name: "support",
                    expectedRevision: 3,
                    cannedName: "thanks",
                },
            },
            {
                type: "panel-post",
                description:
                    "Post a reaction ticket panel for categoryName in channelId, replacing any prior panel (Owner or Administrator)",
                example: { type: "panel-post", categoryName: "support", channelId: CH1 },
            },
            {
                type: "panel-remove",
                description: "Remove a category's posted ticket panel (Owner or Administrator)",
                example: { type: "panel-remove", categoryName: "support" },
            },
        ],
        [
            "Changing supportRoleIds or running panel-post/panel-remove requires Owner or Administrator",
            "Max 25 intake questions per category (200 chars each) and 256 KiB JSON of canned replies per category",
        ],
    ),
    leveling: configGuide(
        "leveling",
        "Message XP leveling settings, level role rewards, and XP adjustments or resets",
        [
            {
                type: "settings",
                description:
                    "Patch leveling settings using settings.revision (xpPerMessage 1 to 100, cooldownSeconds 15 to 3600, rewardMode stack or replace). voice is the XP for every 5 minutes in a call (xp 1 to 100, dailyXp 1 to 10000), or null to turn it off",
                example: {
                    type: "settings",
                    expectedRevision: 1,
                    patch: {
                        enabled: true,
                        xpPerMessage: 20,
                        cooldownSeconds: 60,
                        rewardMode: "stack",
                        onlyChannelIds: [],
                        excludedChannelIds: [CH2],
                        excludedRoleIds: [],
                        levelUp: { channelId: null, rewardsOnly: false },
                        voice: { xp: 10, dailyXp: 480 },
                    },
                },
            },
            {
                type: "mappings",
                description:
                    "Replace all level-to-role rewards using settings.mappingRevision (up to 250 distinct levels 1 to 1000 and distinct roles)",
                example: {
                    type: "mappings",
                    expectedMappingRevision: 1,
                    mappings: [
                        { level: 5, roleId: ROLE1 },
                        { level: 10, roleId: ROLE2 },
                    ],
                },
            },
            {
                type: "adjust",
                description: "Set one member's XP from 0 to 100000000 (Owner or Administrator)",
                example: { type: "adjust", userId: USER1, xp: 2500, reason: "Community event bonus" },
            },
            {
                type: "reset-member",
                description: "Reset one member's XP to 0 (Owner or Administrator)",
                example: {
                    type: "reset-member",
                    userId: USER1,
                    confirm: "reset-member",
                    reason: "Member requested reset",
                },
            },
            {
                type: "reset-server",
                description: "Reset all server XP and start a new season (Owner or Administrator)",
                example: {
                    type: "reset-server",
                    confirm: "reset-server",
                    reason: "Season 2 reset",
                },
            },
        ],
        [
            "Level N begins at 100 * N^2 XP (max level 1000). Set levelUp to null to turn off level-up messages, and onlyChannelIds to [] to allow all channels",
            "Reward roles must sit below NeonFlux and hold only safe member permissions",
        ],
    ),
    milestones: configGuide(
        "milestones",
        "Opt-in member birthday and server anniversary celebration posts",
        [
            {
                type: "settings",
                description: "Toggle milestones module using settings.revision",
                example: { type: "settings", expectedRevision: 1, enabled: true },
            },
            {
                type: "configure",
                description:
                    "Configure birthday or anniversary route (expectedRevision 0 when unconfigured, or route.revision)",
                example: {
                    type: "configure",
                    kind: "birthday",
                    expectedRevision: 0,
                    channelId: CH1,
                    zone: "UTC",
                    time: "09:00",
                    fold: "earlier",
                    template: { name: "birthday-card", revision: 1 },
                },
            },
            {
                type: "enable / disable / clear",
                description: "Switch or clear a configured route using route.revision",
                example: { type: "enable", kind: "birthday", expectedRevision: 1 },
            },
        ],
        [
            "zone is an IANA timezone such as UTC or Europe/Berlin, time is 24-hour HH:mm, fold is reject, earlier, or later",
            "Template must exist in publishing (kind template). Placeholders: {user}, {user.mention} which notifies only that member, {server}, plus {years} on anniversary only",
        ],
    ),
    suggestions: configGuide(
        "suggestions",
        "Community suggestion channel, voting cards, status decisions, and deletion",
        [
            {
                type: "settings",
                description: "Enable or disable suggestions using settings.revision",
                example: { type: "settings", expectedRevision: 1, enabled: true },
            },
            {
                type: "configure",
                description:
                    "Set destination channelId (requires ownerId of an Administrator/Owner) or pass channelId: null to clear and turn off",
                example: {
                    type: "configure",
                    expectedRevision: 1,
                    channelId: CH1,
                    ownerId: USER1,
                },
            },
            {
                type: "status",
                description:
                    "Set suggestion state (under-review, planned, completed, declined) with reason (Owner or Administrator)",
                example: {
                    type: "status",
                    suggestionNo: 1,
                    expectedRevision: 1,
                    state: "planned",
                    reason: "Scheduled for next release",
                },
            },
            {
                type: "forget",
                description: "Permanently remove a suggestion record (Owner or Administrator)",
                example: { type: "forget", suggestionNo: 1, expectedRevision: 2, confirm: true },
            },
        ],
        [
            "ownerId is required on configure whenever channelId is not null, and clearing channelId to null requires Owner or Administrator",
        ],
    ),
    cleanup: configGuide(
        "cleanup",
        "Automated age-based channel message cleanup policies and author/message exclusions",
        [
            {
                type: "module",
                description: "Turn cleanup module on or off using settings.revision",
                example: { type: "module", expectedRevision: 1, enabled: true },
            },
            {
                type: "configure",
                description:
                    "Create or update a channel policy (expectedRevision 0 if new, ageMs 3600000 to 31536000000, requires ownerId)",
                example: {
                    type: "configure",
                    channelId: CH1,
                    expectedRevision: 0,
                    ageMs: 86400000,
                    ownerId: USER1,
                },
            },
            {
                type: "enable",
                description: "Enable or pause an existing channel policy using policy.revision",
                example: {
                    type: "enable",
                    channelId: CH1,
                    expectedRevision: 1,
                    enabled: true,
                    confirm: true,
                },
            },
            {
                type: "exclude",
                description: "Add or remove excluded author or message IDs (1 to 8192 unique IDs)",
                example: {
                    type: "exclude",
                    channelId: CH1,
                    expectedRevision: 1,
                    kind: "author",
                    ids: [USER1],
                    add: true,
                },
            },
            {
                type: "exclusions",
                description: "Replace both excludedAuthorIds and excludedMessageIds lists at once",
                example: {
                    type: "exclusions",
                    channelId: CH1,
                    expectedRevision: 1,
                    excludedAuthorIds: [USER1],
                    excludedMessageIds: [],
                },
            },
            {
                type: "policy-delete",
                description:
                    "Delete a channel cleanup policy (Owner or Administrator). Turn it off first with enable and enabled: false",
                example: {
                    type: "policy-delete",
                    channelId: CH1,
                    expectedRevision: 2,
                    confirm: true,
                },
            },
        ],
        [
            "Max 500 channel policies per server and 20,000 total exclusions across all policies. ageMs runs from 1 hour (3600000) to 365 days (31536000000)",
            "Pinned, bot, webhook, and system messages are never deleted",
        ],
    ),
    events: configGuide(
        "events",
        "Scheduled community events with RSVPs, waitlists, reminders, recurring calendars, and discussion threads",
        [
            {
                type: "settings",
                description: "Toggle events module using settings.revision",
                example: { type: "settings", expectedRevision: 1, enabled: true },
            },
            {
                type: "threads",
                description: "Toggle automatic discussion threads on event cards using settings.revision",
                example: { type: "threads", expectedRevision: 1, enabled: true },
            },
            {
                type: "mentions",
                description:
                    "Choose whether reminders mention up to 50 members who are going to that date using settings.revision. On until turned off",
                example: { type: "mentions", expectedRevision: 1, enabled: false },
            },
            {
                type: "create",
                description: "Create a draft event (requires ownerId of an Administrator/Owner)",
                example: {
                    type: "create",
                    name: "game-night",
                    title: "Community Game Night",
                    description: "Community matches and voice hangout",
                    channelId: CH1,
                    ownerId: USER1,
                },
            },
            {
                type: "calendar",
                description: "Set event start localMinute, IANA zone, fold policy, recurrence, and durationMinutes",
                example: (now) => ({
                    type: "calendar",
                    eventNo: 1,
                    expectedRevision: 1,
                    calendar: {
                        localMinute: utcMinute(now, 7, 19),
                        zone: "UTC",
                        fold: "earlier",
                        recurrence: { type: "weekly", interval: 1, count: 4 },
                        durationMinutes: 90,
                    },
                }),
            },
            {
                type: "content",
                description: "Update event title (1 to 256) and description (0 to 1000)",
                example: {
                    type: "content",
                    eventNo: 1,
                    expectedRevision: 2,
                    title: "Community Game Night",
                    description: "Bring friends",
                },
            },
            {
                type: "capacity",
                description: "Set max seats (integer >= 1) or null for unlimited",
                example: { type: "capacity", eventNo: 1, expectedRevision: 2, capacity: 20 },
            },
            {
                type: "reminders",
                description: "Set up to 20 unique reminder lead times in minutes",
                example: { type: "reminders", eventNo: 1, expectedRevision: 2, offsets: [60, 15] },
            },
            {
                type: "template",
                description: "Attach a publishing template or clear with templateName: null",
                example: {
                    type: "template",
                    eventNo: 1,
                    expectedRevision: 2,
                    templateName: "event-card",
                    expectedTemplateRevision: 1,
                },
            },
            {
                type: "destination",
                description: "Change a draft event's destination channel",
                example: { type: "destination", eventNo: 1, expectedRevision: 2, channelId: CH2 },
            },
            {
                type: "move",
                description: "Move one unstarted occurrence to a new localMinute (Owner or Administrator)",
                example: (now) => ({
                    type: "move",
                    eventNo: 1,
                    expectedRevision: 3,
                    occurrenceNo: 1,
                    localMinute: utcMinute(now, 8, 20),
                    fold: "earlier",
                }),
            },
            {
                type: "publish / cancel",
                description: "Publish a draft event (posts its RSVP card) or cancel an event",
                example: { type: "publish", eventNo: 1, expectedRevision: 2 },
            },
            {
                type: "forget",
                description: "Remove a finished or cancelled event (Owner or Administrator)",
                example: { type: "forget", eventNo: 1, expectedRevision: 4, confirm: "forget" },
            },
        ],
        [
            'Max 50 events per server. recurrence is { type: "none" } or { type: "daily" | "weekly", interval >= 1, count? or until? } (never both count and until)',
            "Repeating events have max durationMinutes 259200 (180 days)",
        ],
    ),
    schedules: configGuide(
        "schedules",
        "One-time and recurring scheduled posts bound to publishing drafts or templates",
        [
            {
                type: "settings",
                description: "Toggle scheduled publishing using settings.revision",
                example: { type: "settings", expectedRevision: 1, enabled: true },
            },
            {
                type: "create",
                description: "Create a schedule from a publishing draft or template and civil calendar",
                example: (now) => ({
                    type: "create",
                    name: "weekly-digest",
                    source: { kind: "template", name: "digest", revision: 1 },
                    channelId: CH1,
                    calendar: {
                        localMinute: utcMinute(now, 7, 10),
                        zone: "UTC",
                        fold: "earlier",
                        recurrence: { type: "weekly", interval: 1 },
                    },
                }),
            },
            {
                type: "content",
                description: "Rebind a schedule to another publishing draft or template revision",
                example: {
                    type: "content",
                    scheduleNo: 1,
                    expectedRevision: 1,
                    source: { kind: "template", name: "digest", revision: 2 },
                },
            },
            {
                type: "calendar",
                description: "Replace the schedule's civil calendar",
                example: (now) => ({
                    type: "calendar",
                    scheduleNo: 1,
                    expectedRevision: 2,
                    calendar: {
                        localMinute: utcMinute(now, 14, 10),
                        zone: "UTC",
                        fold: "earlier",
                        recurrence: { type: "none" },
                    },
                }),
            },
            {
                type: "destination",
                description: "Change the destination channel of a schedule",
                example: { type: "destination", scheduleNo: 1, expectedRevision: 2, channelId: CH2 },
            },
            {
                type: "enable / disable / cancel",
                description: "Enable, pause, or cancel a schedule",
                example: { type: "enable", scheduleNo: 1, expectedRevision: 2 },
            },
            {
                type: "forget",
                description:
                    "Forget a cancelled/settled schedule or up to 20 specific occurrenceNos (Owner or Administrator)",
                example: { type: "forget", scheduleNo: 1, expectedRevision: 3, confirm: "forget" },
            },
        ],
        [
            'recurrence is { type: "none" } or { type: "daily" | "weekly", interval >= 1, count? or until? } (never both count and until)',
            "Max 50 schedules per server. Create the draft or template in publishing first to obtain its name and revision",
        ],
    ),
    nickname: configGuide("nickname", "NeonFlux's display nickname in this server", [
        {
            type: "set",
            description: "Set a trimmed nickname (1 to 32 UTF-16 code units, no control or bidi chars)",
            example: { type: "set", nickname: "NeonFlux Helper" },
        },
        {
            type: "reset",
            description: "Clear the server nickname so Fluxer shows the bot's default username",
            example: { type: "reset" },
        },
    ]),
    voice: configGuide(
        "voice",
        "Join-to-create temporary voice room generators",
        [
            {
                type: "generator-add",
                description:
                    "Create a join-to-create voice channel (or attach existingChannelId, which needs its channelName too). Omit channelId on dashboard/MCP calls",
                example: {
                    type: "generator-add",
                    channelName: "Join to Create",
                    categoryId: CAT1,
                    template: "{owner}'s Room",
                    userLimit: 6,
                    region: null,
                    panel: true,
                },
            },
            {
                type: "generator-set",
                description:
                    "Patch an existing generator using generator.revision (channelName, categoryId, template, userLimit, region, panel)",
                example: {
                    type: "generator-set",
                    channelId: CH1,
                    expectedRevision: 1,
                    patch: { template: "{owner}'s Lounge", userLimit: 8, panel: true },
                },
            },
            {
                type: "generator-remove",
                description: "Remove a voice generator using generator.revision",
                example: { type: "generator-remove", channelId: CH1, expectedRevision: 2 },
            },
        ],
        [
            "Max 10 generators and 50 active temporary voice rooms per server",
            "template allows 1 to 100 chars with {owner} as the only placeholder. userLimit is null or 1 to 99",
        ],
    ),
    rolepicker: configGuide(
        "rolepicker",
        "Web self-service role picker menus and member access lists",
        [
            {
                type: "module",
                description: "Enable or disable the web role picker",
                example: { type: "module", enabled: true },
            },
            {
                type: "menu-set",
                description:
                    "Create or replace a whole menu (mode single or multi, optional single-line description up to 200 chars). title is what members read, up to 64 chars, and stays when left out. name is only for commands",
                example: {
                    type: "menu-set",
                    name: "regions",
                    title: "Where are you from?",
                    description: "Pick your region",
                    mode: "single",
                    roleIds: [ROLE1, ROLE2],
                },
            },
            {
                type: "menu-remove",
                description: "Remove a role picker menu by name",
                example: { type: "menu-remove", name: "regions" },
            },
            {
                type: "access-set",
                description: "Replace all four member access lists (empty allow lists admit all non-blocked members)",
                example: {
                    type: "access-set",
                    allowRoleIds: [],
                    blockRoleIds: [],
                    allowUserIds: [],
                    blockUserIds: [],
                },
            },
        ],
        [
            "Dashboard/MCP only accepts module, menu-set, menu-remove, and access-set (not chat incremental menu-add or access-add)",
            "Max 100 menus and 1,000 total roles across menus. Each role may appear in at most one menu and must be a safe role below NeonFlux",
        ],
    ),
    temproles: configGuide(
        "temproles",
        "Role duration defaults and active timed member role grants",
        [
            {
                type: "role",
                description:
                    "Set both defaultSeconds and maxSeconds (60 to 3153600000, or null to clear, with two nulls removing the entry)",
                example: {
                    type: "role",
                    roleId: ROLE1,
                    defaultSeconds: 86400,
                    maxSeconds: 604800,
                },
            },
            {
                type: "add",
                description:
                    "Grant a temporary role to a member (durationSeconds optional if role has a default, requires Manage roles)",
                example: {
                    type: "add",
                    userId: USER1,
                    roleId: ROLE1,
                    durationSeconds: 86400,
                },
            },
            {
                type: "set",
                description:
                    "Reset an active temporary role grant's remaining duration from now (requires Manage roles)",
                example: {
                    type: "set",
                    userId: USER1,
                    roleId: ROLE1,
                    durationSeconds: 172800,
                },
            },
            {
                type: "remove",
                description: "End a member's temporary role grant immediately (requires Manage roles)",
                example: { type: "remove", userId: USER1, roleId: ROLE1 },
            },
        ],
        [
            "Both defaultSeconds and maxSeconds must be provided on role operations (60 seconds to 100 years)",
            "Up to 1,000 role default entries per server. Roles must sit below NeonFlux and hold only safe member permissions",
        ],
    ),
    sticky: configGuide(
        "sticky",
        "Pinned-bottom sticky messages reposted in active channels",
        [
            {
                type: "set",
                description:
                    "Create or update a sticky message (at least one of content 1..2000 or intervalSeconds 10..3600, new sticky needs content)",
                example: {
                    type: "set",
                    channelId: CH1,
                    content: "Keep discussion on topic and check pinned links",
                    intervalSeconds: 60,
                },
            },
            {
                type: "remove",
                description: "Remove a channel's sticky message and delete its latest copy",
                example: { type: "remove", channelId: CH1 },
            },
        ],
        ["Max 5 sticky channels per server. Default intervalSeconds is 30"],
    ),
    links: configGuide(
        "links",
        "Answers to X, TikTok, Instagram, Reddit and Bluesky links with a link that shows a preview",
        [
            {
                type: "settings",
                description:
                    "Turn answers on or off, choose each platform's preview host, and list channels to leave alone. hosts changes only the platforms it names (x, tiktok, instagram, reddit, bluesky): a domain, \"default\" for NeonFlux's own choice, or null to leave the platform alone",
                example: {
                    type: "settings",
                    patch: { enabled: true, hosts: { x: "default", tiktok: null }, ignoredChannelIds: [CH1] },
                },
            },
        ],
        ["Up to 500 ignored channels. The preview hosts are run by others and can stop working"],
    ),
    sidebar: configGuide(
        "sidebar",
        "Fluxer link channel in the server sidebar opening this server's dashboard",
        [
            {
                type: "add",
                description: "Create the sidebar link channel (1 to 100 chars) in categoryId or at top level (null)",
                example: { type: "add", name: "Server Dashboard", categoryId: CAT1 },
            },
            {
                type: "set",
                description: "Rename the existing sidebar link channel",
                example: { type: "set", name: "NeonFlux Dashboard" },
            },
            {
                type: "remove",
                description: "Delete the sidebar link channel",
                example: { type: "remove" },
            },
        ],
        ["One sidebar link channel per server"],
    ),
    memberlist: configGuide(
        "memberlist",
        "Custom top-to-bottom display order for hoisted roles in the Fluxer member list",
        [
            {
                type: "set",
                description: "Set hoisted role display order from top to bottom (1 to 250 unique roleIds)",
                example: { type: "set", roleIds: [ROLE1, ROLE2] },
            },
            {
                type: "reset",
                description: "Clear all custom member list display positions (Owner or Administrator)",
                example: { type: "reset" },
            },
        ],
    ),
    helpdesk: configGuide(
        "helpdesk",
        "Forum help desk channels, solved tags, reply nudges, thread budget guard, and saved answers",
        [
            {
                type: "forum-add",
                description: "Enable help desk handling on a forum or media channel (up to 10 channels)",
                example: { type: "forum-add", channelId: CH1 },
            },
            {
                type: "forum-remove",
                description: "Remove a forum or media channel from the help desk",
                example: { type: "forum-remove", channelId: CH1 },
            },
            {
                type: "settings",
                description:
                    "Update at least one of greeting (1..500 or null), solvedTag (1..50), nudgeHours (1..168 or null), guardChannelId (Id or null), autoArchive",
                example: {
                    type: "settings",
                    greeting: "Send !solved once your question is answered",
                    solvedTag: "Solved",
                    nudgeHours: 24,
                    guardChannelId: CH2,
                    autoArchive: true,
                },
            },
            {
                type: "answer-set",
                description: "Create or update a saved !answer entry (title 1..100, content 1..2000)",
                example: {
                    type: "answer-set",
                    name: "logs-guide",
                    title: "Sharing debug logs",
                    content: "Attach your log file after removing any private tokens",
                },
            },
            {
                type: "answer-remove",
                description: "Delete a saved answer by name",
                example: { type: "answer-remove", name: "logs-guide" },
            },
        ],
        [
            "Max 10 forum channels and 50 saved answers per server. Answer names are 1 to 32 lowercase [a-z0-9_-] and cannot be list, set, remove, or help",
        ],
    ),
    onboarding: configGuide(
        "onboarding",
        "Newcomer checklist steps attached to welcome or DM greetings and completion role",
        [
            {
                type: "module",
                description: "Enable or disable the newcomer checklist (Owner or Administrator)",
                example: { type: "module", enabled: true },
            },
            {
                type: "delivery",
                description: "Choose which greeting route carries the checklist: welcome or dm",
                example: { type: "delivery", delivery: "welcome" },
            },
            {
                type: "steps",
                description: "Replace the entire checklist (0 to 5 unique steps of type rules, panel, menu, or link)",
                example: {
                    type: "steps",
                    steps: [
                        { type: "rules" },
                        { type: "panel", name: "colors" },
                        { type: "menu", name: "regions" },
                        { type: "link", channelId: CH1, text: "Say hello in introductions" },
                    ],
                },
            },
            {
                type: "role",
                description: "Set completion role granted when all steps finish, or null to clear",
                example: { type: "role", roleId: ROLE1 },
            },
        ],
        [
            "All onboarding operations require Owner or Administrator. Dashboard/MCP does not support step-add or step-remove (send the full steps array)",
            "Max 5 unique steps. Link step text is 1 to 100 chars. Completion role must be a safe role below NeonFlux",
        ],
    ),
    lfg: configGuide(
        "lfg",
        "Looking-for-group card channel, voice room generator link, expiry, and size limits",
        [
            {
                type: "settings",
                description:
                    "Patch LFG settings (enabled, channelId, generatorChannelId, expiryMinutes 10..1440, maxSize 2..25, memberGroups 1..5, serverGroups 1..50)",
                example: {
                    type: "settings",
                    patch: {
                        enabled: true,
                        channelId: CH1,
                        generatorChannelId: CH2,
                        expiryMinutes: 60,
                        maxSize: 5,
                        memberGroups: 1,
                        serverGroups: 10,
                    },
                },
            },
        ],
        ["Pass null for channelId or generatorChannelId to clear them"],
    ),
    showcase: configGuide(
        "showcase",
        "Member showcase posting channel, per-member limits, cooldown, and access lists",
        [
            {
                type: "settings",
                description:
                    "Update at least one of enabled, channelId (Id or null), maxPerMember (1..50 or null), intervalMinutes (1..10080 or null)",
                example: {
                    type: "settings",
                    enabled: true,
                    channelId: CH1,
                    maxPerMember: 5,
                    intervalMinutes: 1440,
                },
            },
            {
                type: "access-set",
                description: "Replace all four member access lists (empty allow lists admit all non-blocked members)",
                example: {
                    type: "access-set",
                    allowRoleIds: [],
                    blockRoleIds: [],
                    allowUserIds: [],
                    blockUserIds: [],
                },
            },
        ],
        [
            "Max 500 roles per role access list and 5,000 users per user access list. Never include the server @everyone role ID",
        ],
    ),
    profile: configGuide("profile", "Member profile cards, !profile cooldown, and access lists", [
        {
            type: "settings",
            description: "Update enabled and/or cooldownSeconds (1..3600 or null for no cooldown)",
            example: { type: "settings", enabled: true, cooldownSeconds: 30 },
        },
        {
            type: "access-set",
            description: "Replace all four member access lists",
            example: {
                type: "access-set",
                allowRoleIds: [],
                blockRoleIds: [],
                allowUserIds: [],
                blockUserIds: [],
            },
        },
    ]),
    youtube: configGuide(
        "youtube",
        "YouTube upload alerts via WebSub channel subscriptions",
        [
            {
                type: "add",
                description:
                    "Follow a YouTube channel (24-char UC... channel ID) or update its destination channelId and re-enable it",
                example: {
                    type: "add",
                    youtubeChannelId: "UC0000000000000000000001",
                    channelId: CH1,
                },
            },
            {
                type: "add",
                description:
                    "Let every alert mention one role. roleId null stops that, and an add without roleId keeps the role a followed channel has",
                example: {
                    type: "add",
                    youtubeChannelId: "UC0000000000000000000001",
                    channelId: CH1,
                    roleId: ROLE1,
                },
            },
            {
                type: "remove",
                description: "Unfollow a YouTube channel by its 24-char UC... channel ID",
                example: { type: "remove", youtubeChannelId: "UC0000000000000000000001" },
            },
        ],
        [
            "add works only where neonflux_read_config reports configured as true, which whoever runs NeonFlux sets up",
            "Max 10 YouTube channels per server. youtubeChannelId must match ^UC[A-Za-z0-9_-]{22}$ (not a @handle or URL)",
        ],
    ),
    twitch: configGuide(
        "twitch",
        "Twitch stream-online alerts via EventSub subscriptions",
        [
            {
                type: "add",
                description:
                    "Follow a Twitch channel (lowercase login 1..25 chars, broadcaster ID, or pending:<digits>) or change its destination channelId",
                example: { type: "add", twitchChannelId: "example_streamer", channelId: CH1 },
            },
            {
                type: "add",
                description:
                    "Let every alert mention one role. roleId null stops that, and an add without roleId keeps the role a followed channel has",
                example: { type: "add", twitchChannelId: "example_streamer", channelId: CH1, roleId: ROLE1 },
            },
            {
                type: "remove",
                description: "Unfollow a Twitch channel using its stored twitchChannelId from neonflux_read_config",
                example: { type: "remove", twitchChannelId: "example_streamer" },
            },
        ],
        [
            "add works only where neonflux_read_config reports configured as true, which whoever runs NeonFlux sets up",
            "Max 10 Twitch channels per server. Resolved subscriptions store the numeric broadcaster ID, so read twitch config first before removing",
        ],
    ),
    counters: configGuide(
        "counters",
        "Channel name counters displaying total server members or members holding one role",
        [
            {
                type: "module",
                description: "Enable or disable channel counters",
                example: { type: "module", enabled: true },
            },
            {
                type: "add (members)",
                description: "Add or replace a total-members counter (omit roleId, template must contain {count})",
                example: {
                    type: "add",
                    channelId: CH1,
                    kind: "members",
                    template: "Members: {count}",
                },
            },
            {
                type: "add (role)",
                description: "Add or replace a role-member counter (kind role requires roleId)",
                example: {
                    type: "add",
                    channelId: CH2,
                    kind: "role",
                    roleId: ROLE1,
                    template: "VIPs: {count}",
                },
            },
            {
                type: "set",
                description: "Update an existing counter's template and re-enable it",
                example: { type: "set", channelId: CH1, template: "Total Members: {count}" },
            },
            {
                type: "remove",
                description: "Remove a counter from a channel",
                example: { type: "remove", channelId: CH1 },
            },
        ],
        [
            "Max 5 counters per server (one per channel). template is max 100 chars, trimmed with single spaces, and must include {count}",
        ],
    ),
    feeds: configGuide(
        "feeds",
        "Free games on Epic, Steam and GOG, and social feeds on Bluesky and X",
        [
            {
                type: "add",
                description:
                    "Enable Epic or GOG PC offers in a text or announcement channel (provider epic or gog). Use games:de or games:us for every store. Includes currently active free games. also names more stores to follow the same way in one step",
                example: { type: "add", provider: "epic", accountId: "games:de", channelId: CH1, also: ["gog"] },
            },
            {
                type: "add",
                description:
                    "Enable Steam PC games in a text or announcement channel. Only games to keep by default. Trials and DLC are independent opt-ins.",
                example: {
                    type: "add",
                    provider: "steam",
                    accountId: "games:de",
                    channelId: CH1,
                    gameOptions: { trials: false, dlc: false },
                },
            },
            {
                type: "add",
                description:
                    "Follow a bluesky or x account (accountId is pending:<handle>, Bluesky DID, or numeric X user ID)",
                example: {
                    type: "add",
                    provider: "bluesky",
                    accountId: "pending:example.bsky.social",
                    channelId: CH1,
                },
            },
            {
                type: "remove",
                description: "Unfollow an account using its stored provider and accountId from neonflux_read_config",
                example: {
                    type: "remove",
                    provider: "bluesky",
                    accountId: "pending:example.bsky.social",
                },
            },
        ],
        [
            "Every add takes roleId, one role each post mentions. null stops that, and an add without roleId keeps the role a followed source has",
            "X accounts work only where neonflux_read_config reports xConfigured as true. Up to 10 sources per server including one region per game store. Remove before switching regions. Use lowercase pending:<handle> for new handles (e.g. pending:example.bsky.social or pending:example_user)",
        ],
    ),
    boards: configGuide(
        "boards",
        "Starboard and reaction highlight boards",
        [
            {
                type: "module",
                description: "Enable or disable reaction boards",
                example: { type: "module", enabled: true },
            },
            {
                type: "add",
                description:
                    "Create a board (name 1..32 lowercase [a-z0-9_-], Unicode emoji or <:name:id>, channelId, threshold 1..100)",
                example: {
                    type: "add",
                    name: "starboard",
                    emoji: "⭐",
                    channelId: CH1,
                    threshold: 3,
                },
            },
            {
                type: "set",
                description:
                    "Update emoji, channelId, threshold, selfReactions, bots or ignoredChannelIds, the whole list of channels to leave out, and re-enable a stopped board",
                example: {
                    type: "set",
                    name: "starboard",
                    threshold: 5,
                    selfReactions: false,
                    bots: false,
                },
            },
            {
                type: "ignore",
                description:
                    "Add (ignored: true) or remove (ignored: false) an ignored source channel (up to 25 per board)",
                example: {
                    type: "ignore",
                    name: "starboard",
                    channelId: CH2,
                    ignored: true,
                },
            },
            {
                type: "remove",
                description: "Delete a board by name",
                example: { type: "remove", name: "starboard" },
            },
        ],
        ["Max 5 boards per server, max 25 ignored channels per board, threshold 1 to 100"],
    ),
    reminders: configGuide("reminders", "Personal chat reminder module switch and per-member limit", [
        {
            type: "settings",
            description: "Patch enabled and/or memberLimit (1 to 25 reminders per member)",
            example: { type: "settings", patch: { enabled: true, memberLimit: 15 } },
        },
    ]),
    giveaways: configGuide(
        "giveaways",
        "Reaction-entry giveaways, settings, draws, rerolls, and cancellations",
        [
            {
                type: "settings",
                description: "Patch enabled and/or requiredRoleId (role ID or null for open entry)",
                example: { type: "settings", patch: { enabled: true, requiredRoleId: null } },
            },
            {
                type: "start",
                description:
                    "Start a giveaway (lengthSeconds 60..5184000, winners 1..20, channelId, single-line prize 1..256)",
                example: {
                    type: "start",
                    lengthSeconds: 86400,
                    winners: 1,
                    channelId: CH1,
                    prize: "Community Prize Pack",
                },
            },
            {
                type: "end",
                description: "End a running giveaway early and draw winners",
                example: { type: "end", giveawayNo: 1 },
            },
            {
                type: "reroll",
                description: "Draw replacement winners for an ended giveaway (optional count 1..20)",
                example: { type: "reroll", giveawayNo: 1, count: 1 },
            },
            {
                type: "cancel",
                description: "Cancel a running giveaway without drawing winners",
                example: { type: "cancel", giveawayNo: 1 },
            },
        ],
        ["Max 25 running giveaways per server. Entrants react with 🎉 (up to 5,000 entrants read per draw)"],
    ),
    commandrules: configGuide(
        "commandrules",
        "Per-command channel and role allowlist rules for limitable built-in chat commands",
        [
            {
                type: "set",
                description:
                    "Limit a built-in command to channelIds (max 500) and/or roleIds (max 250). Empty list removes that limit",
                example: {
                    type: "set",
                    command: "rank",
                    channelIds: [CH1],
                    roleIds: [],
                },
            },
            {
                type: "clear",
                description: "Remove all channel and role restrictions on a command",
                example: { type: "clear", command: "rank" },
            },
        ],
        [
            "channelIds takes no categories, so name the channels in one. Threads and forum posts count as their channel",
            "Max 25 rules per server. Safety/recovery commands (help, mod, automod, security, defcon, lockdown, antinuke, jail, logs, backup, ticket, verify, cleanup, etc.) cannot be limited",
            "Limitable commands include ping, afk, replies, nickname, stats, sidebar, roles, autorole, rolepicker, temprole, onboarding, memberlist, publish, welcome, goodbye, custom, auto, sticky, youtube, twitch, solved, suggest, helpdesk, answer, escalate, rank, leaderboard, event, showcase, profile, level, voice, lfg, remind, board, giveaway, counter, feed",
        ],
    ),
    moderation: configGuide(
        "moderation",
        "Manual moderation, automod rules, join-burst defense, alt-account screening, probation, watchlist, and DEFCON",
        [
            {
                type: "settings",
                description:
                    "Switch manual moderation, automod and the warning limit (warningPenaltyCount 2 to 20 warnings within warningPenaltyDays 1 to 365 time a member out for warningPenaltySeconds). automodBotMessagesEnabled also checks other bots and webhooks. defcon is 1, 2, or 3",
                example: {
                    type: "settings",
                    patch: {
                        manualModerationEnabled: true,
                        automodEnabled: true,
                        automodMode: "enforce",
                        warningPenaltyEnabled: true,
                        warningPenaltyCount: 3,
                        warningPenaltyDays: 30,
                        warningPenaltySeconds: 3600,
                    },
                },
            },
            {
                type: "settings (team and cases)",
                description:
                    "Set who moderates per area, the staff log channel, member reports (reportChannelId, a channel only staff can read, or null to turn them off, and reportHourlyLimit 1 to 20), appeals, and how many days cases are kept (caseRetentionDays 1 to 3650, or null to keep them). Each named area of staffRoleIds is replaced, the others stay",
                example: {
                    type: "settings",
                    patch: {
                        staffRoleIds: {
                            moderation: [ROLE1],
                            cases: [ROLE1],
                            automod: [],
                            security: [],
                            appeals: [ROLE1],
                        },
                        logChannelId: CH2,
                        reportChannelId: CH2,
                        reportHourlyLimit: 5,
                        appealsEnabled: true,
                        caseRetentionDays: 365,
                    },
                },
            },
            {
                type: "settings (joins and raids)",
                description:
                    "Set what happens to new members and in a raid. securityEnabled and securityMode (dry-run or enforce) run join bursts (joinThreshold 2 to 100 joins within joinWindowSeconds 1 to 300), trap channels (honeypot) and the watchlist. altGuard checks new accounts (altMinAccountAgeHours 0 to 8760, altQuarantineSeconds 60 to 604800), and probation limits members in their first probationMinutes (1 to 10080)",
                example: {
                    type: "settings",
                    patch: {
                        securityEnabled: true,
                        securityMode: "dry-run",
                        joinEnabled: true,
                        joinThreshold: 10,
                        joinWindowSeconds: 10,
                        joinDefcon2: true,
                        joinPauseInvites: false,
                        honeypotEnabled: true,
                        honeypotChannelIds: [CH2],
                        watchlistEnabled: true,
                        altGuardEnabled: true,
                        altMinAccountAgeHours: 24,
                        altRequireAvatar: false,
                        altFlagSpammer: true,
                        altBanEvaderNames: true,
                        altSuspiciousNames: true,
                        altAction: "log",
                        altQuarantineSeconds: 3600,
                        probationEnabled: true,
                        probationMinutes: 30,
                        probationBlockLinks: true,
                        probationBlockInvites: true,
                        probationBlockAttachments: true,
                        probationBlockForwards: true,
                        probationAction: "delete",
                        probationDurationSeconds: 600,
                        probationExemptRoleIds: [ROLE2],
                    },
                },
            },
            {
                type: "rule-create",
                description:
                    "Create an automod rule (all fields required, types: spam, repeat, mentions, words, domains, invites, mention-rate, link-rate, deceptive-links, channel-burst, attachments, raid-wave)",
                example: {
                    type: "rule-create",
                    rule: {
                        name: "anti-spam",
                        type: "spam",
                        enabled: true,
                        priority: 0,
                        action: "delete",
                        threshold: 6,
                        windowSeconds: 10,
                        durationSeconds: 600,
                        patterns: [],
                        domainMode: "block",
                        channelIds: [],
                        exemptChannelIds: [],
                        exemptRoleIds: [],
                    },
                },
            },
            {
                type: "rule-update",
                description: "Patch an automod rule by name (supports addPatterns and removePatterns)",
                example: {
                    type: "rule-update",
                    name: "anti-spam",
                    patch: { enabled: true, threshold: 5, action: "timeout", durationSeconds: 600 },
                },
            },
            {
                type: "rule-delete",
                description: "Delete an automod rule by name",
                example: { type: "rule-delete", name: "anti-spam" },
            },
            {
                type: "watchlist-add",
                description: "Add a user ID to the security watchlist (reason 1 to 512 chars)",
                example: { type: "watchlist-add", userId: USER1, reason: "Prior raid account" },
            },
            {
                type: "watchlist-remove",
                description: "Remove a user ID from the security watchlist",
                example: { type: "watchlist-remove", userId: USER1 },
            },
            {
                type: "private-role",
                description: "Set or clear (null) the single role allowed to view private cases (server Owner only)",
                example: { type: "private-role", roleId: ROLE1 },
            },
        ],
        [
            "Automod actions: log, delete, warn, timeout. timeout, also as probationAction, deletes the message too. Modes: dry-run, which people know as watch only, and enforce. altAction: log, quarantine, jail. probationAction: log, delete, timeout",
            "words, domains, invites, and allow-mode attachments rules require non-empty patterns. channel-burst and raid-wave require threshold >= 2",
            "invites rules never catch Fluxer invites that lead to the server itself, so its own link needs no exception",
            "Changing staffRoleIds or defcon requires Owner or Administrator. private-role requires server Owner",
        ],
    ),
    antinuke: configGuide(
        "antinuke",
        "Automated anti-nuke thresholds, enforcement response, trusted accounts, and incident recovery",
        [
            {
                type: "module",
                description: "Enable or disable anti-nuke (Owner or Administrator)",
                example: { type: "module", enabled: true },
            },
            {
                type: "mode",
                description: "Set dry-run or enforce mode",
                example: { type: "mode", mode: "dry-run" },
            },
            {
                type: "limit",
                description: "Set count (2..100) and window seconds (5..3600) for bans, kicks, channels, or roles",
                example: { type: "limit", limit: "bans", value: { count: 10, seconds: 30 } },
            },
            {
                type: "response",
                description: "Set enforcement response: strip, kick, or ban",
                example: { type: "response", response: "strip" },
            },
            {
                type: "lockdown",
                description: "Toggle automatic server lockdown when anti-nuke triggers",
                example: { type: "lockdown", enabled: true },
            },
            {
                type: "trust",
                description: "Add or remove one trusted user ID (up to 100 trusted accounts)",
                example: { type: "trust", userId: USER1, trusted: true },
            },
            {
                type: "trust-set",
                description: "Replace the entire trusted account ID list (0 to 100 IDs)",
                example: { type: "trust-set", userIds: [USER1] },
            },
            {
                type: "restore",
                description: "Restore roles stripped by an incident",
                example: { type: "restore", incidentNo: 1 },
            },
            {
                type: "settle",
                description: "Re-read Fluxer state to settle an uncertain incident",
                example: { type: "settle", incidentNo: 1 },
            },
        ],
        ["All anti-nuke operations require Owner or Administrator"],
    ),
    rights: configGuide(
        "rights",
        "Bot-only moderation rights granted per role with sliding rate limits",
        [
            {
                type: "module",
                description: "Turn bot-only rights on (Owner only) or off (Owner or Administrator)",
                example: { type: "module", enabled: true },
            },
            {
                type: "grant",
                description:
                    "Grant 1 to 8 unique rights (kick, ban, timeout, purge, slowmode, lock, quarantine, jail) to a role (Owner only)",
                example: { type: "grant", roleId: ROLE1, rights: ["timeout", "purge"] },
            },
            {
                type: "revoke",
                description:
                    "Revoke specific rights from a role, or omit rights to revoke all (Owner or Administrator)",
                example: { type: "revoke", roleId: ROLE1, rights: ["purge"] },
            },
            {
                type: "limit",
                description: "Set per-member count (1..50) and minutes (1..1440) for one right (Owner only)",
                example: { type: "limit", right: "timeout", count: 10, minutes: 10 },
            },
            {
                type: "clear",
                description: "Lift a member's bot-only rights suspension (Owner only)",
                example: { type: "clear", userId: USER1 },
            },
        ],
        [
            "Up to 50 roles may hold grants. Turning rights off and revoking rights remain available to Administrators at DEFCON 1",
        ],
    ),
    lockdown: configGuide(
        "lockdown",
        "Emergency server-wide channel lockdown, exempt channels, native pauses, and settlement",
        [
            {
                type: "on",
                description: "Start a server-wide lockdown (optional reason 1..512)",
                example: { type: "on", reason: "Active raid" },
            },
            {
                type: "off",
                description: "Lift an active lockdown and restore channels (optional reason 1..512)",
                example: { type: "off", reason: "Raid resolved" },
            },
            {
                type: "exempt",
                description: "Mark or unmark one channel as exempt from lockdowns",
                example: { type: "exempt", channelId: CH1, exempt: true },
            },
            {
                type: "exempt-set",
                description: "Replace the entire exempt channel ID list (up to 500 IDs)",
                example: { type: "exempt-set", channelIds: [CH1] },
            },
            {
                type: "stages",
                description: "Toggle ending live stage instances when lockdown starts",
                example: { type: "stages", enabled: true },
            },
            {
                type: "toggles",
                description: "Configure pauseInvites and/or pauseMemberDms during lockdown (at least one required)",
                example: { type: "toggles", pauseInvites: true, pauseMemberDms: true },
            },
            {
                type: "settle",
                description: "Re-read uncertain channels from Fluxer and settle their state",
                example: { type: "settle" },
            },
        ],
        ["Requires Owner, Administrator, or security staff permission. off and settle stay reachable at DEFCON 1"],
    ),
    jail: configGuide(
        "jail",
        "Member jail isolation role, jail channel, and automated overwrite setup",
        [
            {
                type: "module",
                description: "Enable or disable jail (Owner or Administrator)",
                example: { type: "module", enabled: true },
            },
            {
                type: "role",
                description: "Set the jail role ID",
                example: { type: "role", roleId: ROLE1 },
            },
            {
                type: "channel",
                description: "Set the jail channel ID",
                example: { type: "channel", channelId: CH1 },
            },
            {
                type: "setup",
                description:
                    "Run native setup to create any missing jail role/channel and apply channel overwrites (optional channelId to reuse)",
                example: { type: "setup", channelId: CH1 },
            },
        ],
        ["All jail configuration operations require Owner or Administrator"],
    ),
    alerts: configGuide(
        "alerts",
        "Security alerts, automated alert actions, expected bots/webhooks, and live invite management",
        [
            {
                type: "set",
                description: "Toggle a security alert: invites, bots, webhooks, privileges, or impersonation",
                example: { type: "set", alert: "bots", enabled: true },
            },
            {
                type: "action",
                description:
                    "Toggle an automated response (kickBots, deleteWebhooks, removePermissions, enabling requires Owner or Administrator)",
                example: { type: "action", action: "kickBots", enabled: true },
            },
            {
                type: "expect",
                description: "Add or remove expected bot or webhook IDs (kind bot or webhook, 1..8192 IDs)",
                example: { type: "expect", kind: "bot", ids: [BOT1], expected: true },
            },
            {
                type: "expected-set",
                description: "Replace the entire expected bot or webhook ID list (0..8192 IDs)",
                example: { type: "expected-set", kind: "webhook", ids: [HOOK1] },
            },
            {
                type: "invites-refresh",
                description: "Ask the bot to read a page of up to 100 active invites (optional offset >= 0)",
                example: { type: "invites-refresh", offset: 0 },
            },
            {
                type: "invite-revoke",
                description: "Revoke one invite by its 16-hex-char ref from the latest invite snapshot",
                example: { type: "invite-revoke", ref: "0123456789abcdef", offset: 0 },
            },
        ],
        [
            "Alert events deliver through the security category route in logs",
            "Automated actions only fire while their matching alert is enabled (kickBots -> bots, deleteWebhooks -> webhooks, removePermissions -> privileges)",
        ],
    ),
    presets: configGuide(
        "presets",
        "Curated multi-family community and security setup presets confirmed by preview token",
        [
            {
                type: "apply",
                description:
                    "Apply a preset (gaming, support, creator, relaxed, balanced, or strict) using its live 8-hex-char preview token",
                example: { type: "apply", name: "gaming", token: "a1b2c3d4" },
            },
        ],
        [
            'Always read neonflux_read_config({ family: "presets" }) first to inspect exact changes and copy the live token',
            "Community presets (gaming, support, creator) configure engagement/support features. Security presets (relaxed, balanced, strict) configure moderation, preset-* automod rules, and lockdown prep",
            "Any setting change invalidates the preview token. Requires Owner or Administrator",
        ],
    ),
}

const ALL_GUIDES: Readonly<Record<string, GuideTemplate>> = {
    ...SPECIAL_GUIDES,
    ...CONFIG_GUIDES,
}

export const MCP_DESCRIBABLE_FAMILIES: readonly string[] = Object.keys(ALL_GUIDES)

export function describeMcpFamily(family: string, now = Date.now()): McpFamilyGuide | null {
    const key = family.trim().toLowerCase()
    const guide = Object.hasOwn(ALL_GUIDES, key) ? ALL_GUIDES[key] : undefined
    if (!guide) return null
    return {
        ...guide,
        operations: guide.operations.map(({ example, ...operation }) => ({
            ...operation,
            example: typeof example === "function" ? example(now) : example,
        })),
    }
}

import type { GreetingsRoute } from "@neonflux/contracts/greetings"
import { ConfigForm } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { ChoiceField, NumberField, TemplatePicker } from "./configuration-fields"
import { idValue, numberValue, templateValue } from "./configuration-values"
import { FluxerMessagePreview } from "./fluxer-preview"
import { SearchPicker } from "./search-picker"
import { publicationChannels } from "./catalog-options"
import type { FormValues } from "./settings-form"
import { FeaturePresetsBar, applyPresetToEdit } from "./feature-presets"
import type { FeaturePreset } from "./feature-presets"

interface ParsedTemplateSource {
    kind: string
    name: string
    revision: number
}

function parseTemplateSource(value: string | boolean | undefined): ParsedTemplateSource | undefined {
    if (typeof value !== "string" || !value) return undefined
    try {
        const parsed = JSON.parse(value) as Partial<ParsedTemplateSource>
        if (typeof parsed.name === "string" && typeof parsed.revision === "number") {
            return {
                kind: typeof parsed.kind === "string" ? parsed.kind : "template",
                name: parsed.name,
                revision: parsed.revision,
            }
        }
        return undefined
    } catch {
        return undefined
    }
}

const GREETING_LIMIT_PRESETS: readonly FeaturePreset<FormValues>[] = [
    {
        id: "quiet",
        label: "Quiet server",
        summary: "10 per minute · 90d history",
        values: { claimsPerMinute: "10", retentionDays: "90" },
    },
    {
        id: "active",
        label: "Active community",
        summary: "30 per minute · 180d history",
        values: { claimsPerMinute: "30", retentionDays: "180" },
    },
    {
        id: "high-traffic",
        label: "High-traffic",
        summary: "60 per minute · 365d history",
        values: { claimsPerMinute: "60", retentionDays: "365" },
    },
]
const routeLabels = { welcome: "Channel welcome", dm: "Direct-message welcome", goodbye: "Goodbye" }

export function GreetingSettings(props: ConfigSectionProps<"greetings">) {
    const { data, configRevision: revision, jobs } = props.remote,
        { settings } = data,
        common = { queue: props.queue, connected: props.connected, jobs }
    const templates = {
        templates: props.templates,
        loading: props.templatesLoading,
        error: props.templatesError,
        loadMore: props.loadTemplatesPage,
        hasMore: props.templatesHasMore,
    }
    const channelLabelOf = (route: GreetingsRoute, channelId: string | boolean | undefined) => {
        if (route === "dm") return "Direct message"
        if (typeof channelId === "string" && channelId) {
            const match = props.catalog?.channels.find((channel) => channel.id === channelId)
            return match ? `#${match.name}` : `#channel-${channelId}`
        }
        return route === "welcome" ? "#welcome" : "#goodbye"
    }
    const timingLabelOf = (route: GreetingsRoute, timing: string | boolean | undefined) => {
        if (route === "goodbye") return "On leave"
        return timing === "verified" ? "After verification" : "On join"
    }
    return (
        <div className="role-section">
            <ConfigForm<"greetings">
                {...common}
                title="Greeting limits"
                description="Limit how fast greetings send and how long history is kept"
                snapshot={{
                    revision,
                    values: {
                        claimsPerMinute: String(settings.claimsPerMinute),
                        retentionDays: String(settings.retentionDays),
                    },
                }}
                operation={(values) => ({
                    type: "settings",
                    claimsPerMinute: numberValue(values.claimsPerMinute, 1, 60, "max greetings per minute"),
                    retentionDays: numberValue(values.retentionDays, 30, 3650, "greeting retention days"),
                })}
                fields={(values, edit, disabled) => (
                    <>
                        <FeaturePresetsBar
                            presets={GREETING_LIMIT_PRESETS}
                            values={values}
                            apply={applyPresetToEdit(edit)}
                            disabled={disabled}
                        />
                        <NumberField
                            label="Max greetings per minute"
                            value={String(values.claimsPerMinute)}
                            onChange={(value) => edit("claimsPerMinute", value)}
                            disabled={disabled}
                            min={1}
                            max={60}
                        />
                        <NumberField
                            label="Greeting history retention (days)"
                            value={String(values.retentionDays)}
                            onChange={(value) => edit("retentionDays", value)}
                            disabled={disabled}
                            min={30}
                            max={3650}
                        />
                    </>
                )}
            />
            {(["welcome", "dm", "goodbye"] as GreetingsRoute[]).map((route) => {
                const current = settings.routes[route],
                    title = routeLabels[route],
                    routeReady =
                        Boolean(current.templateName && current.templateRevision) &&
                        (route === "dm" || Boolean(current.channelId)),
                    canToggle = routeReady || current.enabled
                return (
                    <details key={route}>
                        <summary>
                            {title}: {current.enabled ? "Enabled" : "Disabled"}
                        </summary>
                        <div className="role-section">
                            <ConfigForm<"greetings">
                                {...common}
                                connected={common.connected && canToggle}
                                title={`${title} enabled`}
                                description="Turn this greeting on or off for future members"
                                snapshot={{ revision, values: { enabled: current.enabled } }}
                                operation={(values) => ({ type: "module", route, enabled: Boolean(values.enabled) })}
                                fields={(values, edit, disabled) => (
                                    <>
                                        <label>
                                            <input
                                                type="checkbox"
                                                checked={Boolean(values.enabled)}
                                                disabled={disabled || !canToggle}
                                                onChange={(event) => edit("enabled", event.target.checked)}
                                            />
                                            {title} enabled
                                        </label>
                                        {!routeReady && (
                                            <p className="field-help">
                                                Save the route settings below before turning this on
                                            </p>
                                        )}
                                    </>
                                )}
                            />
                            <ConfigForm<"greetings">
                                {...common}
                                title={`${title} route`}
                                description="Choose the template this route uses"
                                snapshot={{
                                    revision,
                                    values: {
                                        source:
                                            current.templateName && current.templateRevision
                                                ? JSON.stringify({
                                                      kind: "template",
                                                      name: current.templateName,
                                                      revision: current.templateRevision,
                                                  })
                                                : "",
                                        channelId: current.channelId ?? "",
                                        timing: current.timing,
                                    },
                                }}
                                operation={(values) => {
                                    const source = templateValue(values.source)
                                    return {
                                        type: "configure",
                                        route,
                                        templateName: source.name,
                                        expectedTemplateRevision: source.revision,
                                        ...(route === "dm"
                                            ? {}
                                            : { channelId: idValue(values.channelId, "greeting channel") }),
                                        ...(route === "goodbye"
                                            ? {}
                                            : { timing: values.timing as "join" | "verified" }),
                                    }
                                }}
                                fields={(values, edit, disabled) => {
                                    const selectedTemplate = parseTemplateSource(values.source)
                                    const channelLabel = channelLabelOf(route, values.channelId)
                                    const timingLabel = timingLabelOf(route, values.timing)
                                    const isDifferentTemplate = Boolean(
                                        selectedTemplate && selectedTemplate.name !== current.templateName,
                                    )
                                    const isDifferentRevision = Boolean(
                                        selectedTemplate &&
                                        selectedTemplate.name === current.templateName &&
                                        selectedTemplate.revision !== current.templateRevision,
                                    )
                                    const matchingContent =
                                        selectedTemplate &&
                                        !isDifferentTemplate &&
                                        !isDifferentRevision &&
                                        current.content
                                            ? current.content
                                            : undefined
                                    const emptyPreviewText = selectedTemplate
                                        ? isDifferentTemplate
                                            ? `Template "${selectedTemplate.name}" (version ${selectedTemplate.revision}) is selected. Save this route to preview its message here`
                                            : isDifferentRevision
                                              ? current.templateRevision !== undefined
                                                  ? `Template "${selectedTemplate.name}" version ${selectedTemplate.revision} is selected (saved: version ${current.templateRevision}). Save this route to preview the updated message here`
                                                  : `Template "${selectedTemplate.name}" (version ${selectedTemplate.revision}) is selected. Save this route to preview its message here`
                                              : `Template "${selectedTemplate.name}" (version ${selectedTemplate.revision}) is linked to this route`
                                        : undefined
                                    return (
                                        <>
                                            <TemplatePicker
                                                {...templates}
                                                follows
                                                label={`${title} template`}
                                                value={String(values.source)}
                                                onChange={(value) => edit("source", value)}
                                                disabled={disabled}
                                            />
                                            {route !== "dm" && (
                                                <SearchPicker
                                                    catalog
                                                    label={`${title} channel`}
                                                    options={publicationChannels(props.catalog)}
                                                    loading={props.catalogLoading}
                                                    allowManual={props.catalogError}
                                                    value={values.channelId ? [String(values.channelId)] : []}
                                                    onChange={(ids) => edit("channelId", ids[0] ?? "")}
                                                    disabled={disabled}
                                                />
                                            )}
                                            {route !== "goodbye" && (
                                                <ChoiceField
                                                    label={`${title} timing`}
                                                    value={String(values.timing)}
                                                    onChange={(value) => edit("timing", value)}
                                                    disabled={disabled}
                                                    options={[
                                                        { value: "join", label: "On join" },
                                                        { value: "verified", label: "After verification" },
                                                    ]}
                                                />
                                            )}
                                            <p className="field-help">
                                                Greeting text placeholders:{" "}
                                                {"{user.name}, {user.mention}, {user.id}, {server.name}, {server.id}"}
                                                {route !== "dm" && ", {channel.id}"}
                                            </p>
                                            {selectedTemplate && (
                                                <div className="fx-greeting-preview">
                                                    <div className="fx-greeting-preview-meta">
                                                        <span className="fx-greeting-preview-route">
                                                            {channelLabel} · {timingLabel}
                                                        </span>
                                                        <span className="fx-greeting-preview-note">
                                                            Template: {selectedTemplate.name} v
                                                            {selectedTemplate.revision}
                                                            {isDifferentRevision &&
                                                            current.templateRevision !== undefined
                                                                ? ` (saved v${current.templateRevision})`
                                                                : ""}
                                                        </span>
                                                    </div>
                                                    <FluxerMessagePreview
                                                        message={matchingContent ?? { content: "" }}
                                                        heading={`${title} preview`}
                                                        authorName="NeonFlux"
                                                        authorBadge="BOT"
                                                        channelLabel={channelLabel}
                                                        channelPrefix={route === "dm" ? "" : undefined}
                                                        timestampLabel={timingLabel}
                                                        showDisclaimer={false}
                                                        emptyText={emptyPreviewText}
                                                    />
                                                </div>
                                            )}
                                        </>
                                    )
                                }}
                            />
                            <ConfigForm<"greetings">
                                {...common}
                                title={`Clear ${title.toLowerCase()}`}
                                description="Turn off this greeting and clear its template"
                                submitUnchanged
                                snapshot={{ revision, values: {}, context: current }}
                                submitLabel="Clear greeting route"
                                operation={() => ({ type: "clear", route })}
                                fields={() => null}
                            />
                        </div>
                    </details>
                )
            })}
        </div>
    )
}

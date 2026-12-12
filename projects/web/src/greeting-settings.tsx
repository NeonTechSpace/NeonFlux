import { useEffect, useState } from "react"
import type { PublishingContent } from "@neonflux/contracts/publishing-base"
import { dashboardApi } from "./dashboard-api"
import { useDraftScope } from "./drafts"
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

// Fetch saved content only for a selection whose message isn't already on the route.
function GreetingPreview({
    connection,
    serverId,
    selected,
    title,
    channelLabel,
    timingLabel,
    route,
    channelId,
    saved,
}: {
    connection?: ConfigSectionProps<"greetings">["previewConnection"]
    serverId: string
    selected: ParsedTemplateSource
    title: string
    channelLabel: string
    timingLabel: string
    route: GreetingsRoute
    channelId: string
    saved?: PublishingContent | undefined
}) {
    const serverName = useDraftScope()?.serverName
    const preview = (message: PublishingContent) => {
        const sample: Record<string, string> = {
            "user.name": "Alex",
            "user.mention": "@Alex",
            "user.id": "123456789",
            "server.name": serverName || "Example server",
            "server.id": serverId,
            "channel.id": channelId,
        }
        const fill = (text: string) =>
            text.replace(/\{([^{}]+)\}/g, (token, key: string) =>
                Object.hasOwn(sample, key) && sample[key] ? sample[key]! : token,
            )
        const embed = message.embed
        const example = {
            content: fill(message.content),
            ...(embed
                ? {
                      embed: {
                          ...embed,
                          ...(embed.title ? { title: fill(embed.title) } : {}),
                          ...(embed.description ? { description: fill(embed.description) } : {}),
                          ...(embed.author ? { author: { ...embed.author, name: fill(embed.author.name) } } : {}),
                          ...(embed.footer ? { footer: { ...embed.footer, text: fill(embed.footer.text) } } : {}),
                          ...(embed.fields
                              ? {
                                    fields: embed.fields.map((field) => ({
                                        ...field,
                                        name: fill(field.name),
                                        value: fill(field.value),
                                    })),
                                }
                              : {}),
                      },
                  }
                : {}),
        }
        return (
            <FluxerMessagePreview
                message={example}
                heading={title + " preview"}
                channelLabel={channelLabel}
                channelPrefix={route === "dm" ? "" : undefined}
                timestampLabel={timingLabel}
                showDisclaimer={false}
            />
        )
    }
    if (saved) return preview(saved)
    if (!connection) return <p role="status">No saved preview for this version</p>
    return (
        <SelectedTemplate
            key={JSON.stringify([serverId, selected.name, selected.revision])}
            connection={connection}
            serverId={serverId}
            selected={selected}
            preview={preview}
        />
    )
}

function SelectedTemplate({
    connection,
    serverId,
    selected,
    preview,
}: {
    connection: NonNullable<ConfigSectionProps<"greetings">["previewConnection"]>
    serverId: string
    selected: ParsedTemplateSource
    preview: (message: PublishingContent) => React.ReactNode
}) {
    const [result, setResult] = useState<PublishingContent | null | "error">()
    const { client, sessionToken } = connection
    useEffect(() => {
        let disposed = false
        setResult(undefined)
        void client
            .query(dashboardApi.greetingPreview, {
                sessionToken,
                serverId,
                name: selected.name,
                revision: selected.revision,
            })
            .then(
                (message) => {
                    if (!disposed) setResult(message)
                },
                () => {
                    if (!disposed) setResult("error")
                },
            )
        return () => {
            disposed = true
        }
    }, [client, sessionToken, serverId, selected.name, selected.revision])
    if (result === undefined) return <p role="status">Loading preview…</p>
    if (result === "error") return <p role="status">Template preview unavailable. Check your connection</p>
    if (result) return preview(result)
    return <p role="status">Template removed or changed. Choose a current version</p>
}

export function GreetingSettings(props: ConfigSectionProps<"greetings">) {
    const { data, configRevision: revision, jobs } = props.remote,
        { settings } = data,
        common = { queue: props.queue, connected: props.connected, jobs }
    const [editing, setEditing] = useState<Partial<Record<GreetingsRoute, boolean>>>({})
    const task = props.greetingTask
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
        return "Choose a channel"
    }
    const timingLabelOf = (route: GreetingsRoute, timing: string | boolean | undefined) => {
        if (route === "goodbye") return "On leave"
        return timing === "verified" ? "After verification" : "On join"
    }
    return (
        <div className="role-section">
            {(["welcome", "dm", "goodbye"] as GreetingsRoute[])
                .sort((a, b) => Number(b === task?.route) - Number(a === task?.route))
                .map((route) => {
                    const current = settings.routes[route],
                        title = routeLabels[route],
                        routeReady =
                            Boolean(current.templateName && current.templateRevision) &&
                            (route === "dm" || Boolean(current.channelId)),
                        canToggle = current.enabled || (routeReady && !editing[route])
                    return (
                        <details key={route} open={route === (task?.route ?? "welcome")}>
                            <summary>
                                {title}: {current.enabled ? "Enabled" : routeReady ? "Saved · off" : "Needs setup"}
                            </summary>
                            <div className="role-section">
                                <ConfigForm<"greetings">
                                    {...common}
                                    title={`${title} route`}
                                    description={
                                        route === "dm"
                                            ? "Choose a template, preview it and save the route"
                                            : "Choose a channel and template, preview the message and save the route"
                                    }
                                    onActivityChange={({ dirty }) =>
                                        setEditing((current) =>
                                            current[route] === dirty ? current : { ...current, [route]: dirty },
                                        )
                                    }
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
                                        const followed = props.templates?.find(
                                            (row) => row.kind === "template" && row.name === selectedTemplate?.name,
                                        )
                                        const previewSource = followed ?? selectedTemplate
                                        const matchingContent =
                                            previewSource?.name === current.templateName &&
                                            previewSource?.revision === current.templateRevision
                                                ? current.content
                                                : undefined
                                        return (
                                            <>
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
                                                <TemplatePicker
                                                    {...templates}
                                                    follows
                                                    initialSelection={task?.route === route ? task.source : undefined}
                                                    createTemplate={
                                                        props.openGreetingTask
                                                            ? () => props.openGreetingTask?.("publishing", { route })
                                                            : props.openSection
                                                              ? () => props.openSection?.("publishing")
                                                              : undefined
                                                    }
                                                    label={`${title} template`}
                                                    value={String(values.source)}
                                                    onChange={(value) => edit("source", value)}
                                                    disabled={disabled}
                                                />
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
                                                    {
                                                        "{user.name}, {user.mention}, {user.id}, {server.name}, {server.id}"
                                                    }
                                                    {route !== "dm" && ", {channel.id}"}
                                                </p>
                                                {previewSource && (
                                                    <div className="fx-greeting-preview">
                                                        <div className="fx-greeting-preview-meta">
                                                            <span className="fx-greeting-preview-route">
                                                                {channelLabel} · {timingLabel}
                                                            </span>
                                                            <span className="fx-greeting-preview-note">
                                                                Member example · {previewSource.name} v
                                                                {previewSource.revision}
                                                                {previewSource.name === current.templateName &&
                                                                current.templateRevision &&
                                                                previewSource.revision !== current.templateRevision
                                                                    ? " (saved v" + current.templateRevision + ")"
                                                                    : ""}
                                                            </span>
                                                        </div>
                                                        <GreetingPreview
                                                            connection={props.previewConnection}
                                                            serverId={props.remote.serverId}
                                                            selected={previewSource}
                                                            title={title}
                                                            channelLabel={channelLabel}
                                                            timingLabel={timingLabel}
                                                            route={route}
                                                            channelId={String(values.channelId ?? "")}
                                                            saved={matchingContent}
                                                        />
                                                    </div>
                                                )}
                                            </>
                                        )
                                    }}
                                />
                                <ConfigForm<"greetings">
                                    {...common}
                                    connected={common.connected && canToggle}
                                    title={`${title} enabled`}
                                    description="Changes apply to future greetings. Saving does not send a test message"
                                    snapshot={{ revision, values: { enabled: current.enabled } }}
                                    operation={(values) => ({
                                        type: "module",
                                        route,
                                        enabled: Boolean(values.enabled),
                                    })}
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
                                            {current.enabled && routeReady && (
                                                <p className="success" role="status">
                                                    Enabled for {channelLabelOf(route, current.channelId)} ·{" "}
                                                    {timingLabelOf(route, current.timing)} · {current.templateName}
                                                </p>
                                            )}
                                            {!canToggle && (
                                                <p className="field-help">
                                                    Save the route above before turning this on
                                                </p>
                                            )}
                                        </>
                                    )}
                                />
                                {(current.templateName || current.enabled || current.channelId) && (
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
                                )}
                            </div>
                        </details>
                    )
                })}
            <details>
                <summary>
                    Limits · {settings.claimsPerMinute} per minute · {settings.retentionDays} days of history
                </summary>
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
            </details>
        </div>
    )
}

import { useEffect, useRef, useState } from "react"
import type { ReactNode } from "react"
import type { DashboardConfigurationOperationMap } from "@neonflux/backend/dashboard-contracts"
import type { GreetingsRoute, GreetingsSettings } from "@neonflux/contracts/greetings"
import type { PublishingContent } from "@neonflux/contracts/publishing-base"
import { publicationChannels } from "./catalog-options"
import { ConfigForm } from "./configuration-form"
import type { ConfigSectionProps, TemplateOption } from "./configuration-form"
import { TemplatePicker } from "./configuration-fields"
import { numberValue } from "./configuration-values"
import { dashboardApi } from "./dashboard-api"
import { useDraftScope } from "./drafts"
import { MessageBuilder } from "./message-builder"
import { validateMessage } from "./message-content"
import { Choices, Fold, NumberAmount, useSteps } from "./form-parts"
import { requestError } from "./request-error"
import { SearchPicker } from "./search-picker"
import { FormInputError, SettingsForm } from "./settings-form"
import type { FormSaveMeta, FormSaveResult, FormValues } from "./settings-form"
import { mapMessage } from "./welcome-parts"

type Props = ConfigSectionProps<"greetings">
type Operation = DashboardConfigurationOperationMap["greetings"]
type Saved = Pick<TemplateOption, "kind" | "name" | "revision">

const routes: readonly GreetingsRoute[] = ["welcome", "dm", "goodbye"]
const words: Record<GreetingsRoute, { title: string; starter: string; channels: RegExp }> = {
    welcome: {
        title: "Welcome in a channel",
        starter: "Welcome {user.mention} to **{server.name}**! Say hi and make yourself at home",
        channels: /welcome|arrival|entrance|lobby/i,
    },
    dm: {
        title: "Welcome by direct message",
        starter: "Hi {user.name}, welcome to **{server.name}**! Read the rules first, then come and say hello",
        channels: /^$/,
    },
    goodbye: {
        title: "Goodbye",
        starter: "**{user.name}** has left the server. Take care!",
        channels: /goodbye|farewell|departure|leave|welcome/i,
    },
}
/** What NeonFlux fills in, with what the preview shows for a new member called Alex */
const placeholders = (route: GreetingsRoute, serverName: string, serverId: string, channelId: string) => [
    { token: "user.mention", label: "Mention", sample: "@Alex" },
    { token: "user.name", label: "Name", sample: "Alex" },
    { token: "server.name", label: "Server name", sample: serverName },
    { token: "user.id", label: "Member ID", sample: "1000000000000000001" },
    { token: "server.id", label: "Server ID", sample: serverId },
    ...(route === "dm" ? [] : [{ token: "channel.id", label: "Channel ID", sample: channelId || "Channel ID" }]),
]
/** The name a greeting's own text is saved under, with a number behind it when that name is taken. The backend uses the same names */
const ownNames: Record<GreetingsRoute, string> = { welcome: "welcome", dm: "welcome-dm", goodbye: "goodbye" }
const OWN_NAME_TRIES = 20
const empty = JSON.stringify({ content: "" })

const keyOf = (row: Saved) => JSON.stringify({ kind: row.kind, name: row.name, revision: row.revision })
const savedOf = (value: FormValues[string] | undefined) => (value ? (JSON.parse(String(value)) as Saved) : undefined)
const messageOf = (value: FormValues[string] | undefined) => JSON.parse(String(value || empty)) as PublishingContent
/** Whether a greeting's text belongs to it alone, so it can change in place. Any other saved message is copied first */
function ownsText(route: GreetingsRoute, all: GreetingsSettings["routes"]) {
    const name = all[route].templateName
    return (
        name !== undefined &&
        new RegExp(`^${ownNames[route]}(?:-\\d+)?$`).test(name) &&
        !routes.some((other) => other !== route && all[other].templateName === name)
    )
}

/** The latest text of a saved message. undefined while it loads, and null once the message is gone or changed again */
function useSavedText(
    connection: Props["previewConnection"],
    serverId: string,
    saved: Saved | undefined,
    known: PublishingContent | undefined,
): PublishingContent | null | undefined | "error" {
    const [result, setResult] = useState<{ key: string; content: PublishingContent | null | "error" }>()
    const key = saved && !known ? keyOf(saved) : undefined
    const { client, sessionToken } = connection ?? {}
    useEffect(() => {
        if (!key || !client || !sessionToken) return
        const { name, revision } = JSON.parse(key) as Saved
        let disposed = false
        void client.query(dashboardApi.greetingPreview, { sessionToken, serverId, name, revision }).then(
            (content) => !disposed && setResult({ key, content }),
            () => !disposed && setResult({ key, content: "error" }),
        )
        return () => {
            disposed = true
        }
    }, [client, sessionToken, serverId, key])
    if (known) return known
    if (!key) return null
    if (!client) return "error"
    return result?.key === key ? result.content : undefined
}

function useGreetingSave(props: Props) {
    const { settings } = props.remote.data,
        requests = useRef(new Map<string, string>()),
        run = useSteps(props)
    /** Saves a text under the greeting's own name and returns where it is. Nobody else's saved message ever changes */
    async function saveText(route: GreetingsRoute, content: PublishingContent): Promise<Saved> {
        const connection = props.previewConnection
        if (!connection) throw new FormInputError("The text could not be saved. Reload the page and try again")
        const { client, sessionToken } = connection,
            scope = { sessionToken, serverId: props.remote.serverId, family: "publishing" as const }
        const view = await client.query(dashboardApi.configurationSnapshot, scope)
        const stored = view.family === "publishing" ? view.data.drafts.filter((row) => row.kind === "template") : []
        const publish = async (operation: DashboardConfigurationOperationMap["publishing"], saved: Saved) => {
            const change = { ...scope, operation, expectedConfigRevision: view.configRevision },
                key = JSON.stringify(change),
                requestId = requests.current.get(key) ?? crypto.randomUUID()
            // The same change keeps its request ID when it is tried again, so it never runs twice
            requests.current.set(key, requestId)
            const result = await client.action(dashboardApi.queueConfiguration, { ...change, requestId })
            requests.current.delete(key)
            if (result.conflict) throw new FormInputError("Saved messages changed at the same moment. Save again")
            if (!result.applied) throw new FormInputError("The text could not be saved. Try again")
            return saved
        }
        const text = { kind: "template" as const, content },
            name = settings.routes[route].templateName
        const followed = ownsText(route, settings.routes)
            ? (props.templates?.find((row) => row.kind === "template" && row.name === name) ??
              stored.find((row) => row.name === name))
            : undefined
        if (followed)
            return publish(
                { ...text, type: "draft-set", name: followed.name, expectedRevision: followed.revision },
                { kind: "template", name: followed.name, revision: followed.revision + 1 },
            )
        const used = new Set(routes.map((other) => settings.routes[other].templateName)),
            taken = new Set([...(props.templates ?? []), ...stored].map((row) => row.kind === "template" && row.name))
        for (let at = 1; at <= OWN_NAME_TRIES; at++) {
            const candidate = at === 1 ? ownNames[route] : `${ownNames[route]}-${at}`
            // An earlier try may have saved this very text before it failed
            const same = stored.find((row) => row.name === candidate && !used.has(candidate))
            if (same && JSON.stringify(same.content) === JSON.stringify(content))
                return { kind: "template", name: same.name, revision: same.revision }
            if (taken.has(candidate)) continue
            try {
                return await publish(
                    { ...text, type: "draft-create", name: candidate },
                    { kind: "template", name: candidate, revision: 1 },
                )
            } catch (error) {
                // Only the first pages of names are loaded, so a name can still turn out to be taken
                if (!/already exists/.test(requestError(error, ""))) throw error
            }
        }
        throw new FormInputError(`Too many saved messages are named ${ownNames[route]}. Delete one, then save again`)
    }
    return async (
        route: GreetingsRoute,
        values: FormValues,
        expectedRevision: number,
        { baseValues: base }: FormSaveMeta,
    ): Promise<FormSaveResult> => {
        const current = settings.routes[route],
            enabled = Boolean(values.enabled),
            message = messageOf(values.content),
            channelId = route === "dm" ? undefined : String(values.channelId)
        const place = { ...(channelId ? { channelId } : {}) },
            timing = route === "goodbye" ? {} : { timing: values.timing as "join" | "verified" }
        const rewritten =
            !values.template && (values.content !== base.content || Boolean(base.template) || !current.templateName)
        const moved =
            values.template !== base.template || values.channelId !== base.channelId || values.timing !== base.timing
        if (rewritten || moved || enabled) {
            if (rewritten) {
                if (!message.content.trim() && !message.embed) throw new FormInputError("Write a text first")
                validateMessage(message)
                const known = placeholders(route, "", "", "").map(({ token }) => `{${token}}`)
                mapMessage(message, (text) => {
                    const unknown = text.match(/\{[^{}]+\}/g)?.find((part) => !known.includes(part))
                    if (unknown)
                        throw new FormInputError(`${unknown} cannot be filled in here. These can: ${known.join(", ")}`)
                    return text
                })
            }
            if (route !== "dm" && !channelId) throw new FormInputError("Choose a channel")
        }
        const configure = (saved: Saved): Operation => ({
            type: "configure",
            route,
            templateName: saved.name,
            expectedTemplateRevision: saved.revision,
            ...place,
            ...timing,
        })
        // Off comes first and on comes last, so nothing is sent while the text and the channel change
        const off = current.enabled && !enabled && (() => ({ type: "module" as const, route, enabled: false })),
            on = enabled && !current.enabled && (() => ({ type: "module" as const, route, enabled: true }))
        if (rewritten && enabled && !message.embed)
            return run([() => ({ type: "set", route, text: message.content, ...place, ...timing })], expectedRevision)
        if (rewritten) {
            if (off) {
                const stopped = await run([off], expectedRevision)
                if (!("saved" in stopped) || !stopped.saved) return stopped
            }
            const saved = await saveText(route, message)
            return run([() => configure(saved), ...(on ? [on] : [])], off ? undefined : expectedRevision)
        }
        const steps: Array<() => Operation> = off ? [off] : []
        if (moved)
            steps.push(() =>
                configure(
                    savedOf(values.template) ?? {
                        kind: "template",
                        name: current.templateName!,
                        revision: current.templateRevision!,
                    },
                ),
            )
        if (on) steps.push(on)
        if (!steps.length) throw new FormInputError("These values match the current settings")
        return run(steps, expectedRevision)
    }
}

function GreetingFields({
    route,
    values,
    edit,
    disabled,
    props,
    base,
    textState,
}: {
    route: GreetingsRoute
    values: FormValues
    edit: (key: string, value: string | boolean) => void
    disabled: boolean
    props: Props
    base: FormValues
    /** Whether the greeting's own text is still loading or could not be loaded */
    textState: "ready" | "loading" | "error"
}) {
    const { title, starter, channels: guess } = words[route],
        current = props.remote.data.settings.routes[route],
        channels = publicationChannels(props.catalog),
        serverName = useDraftScope()?.serverName || "Your server"
    const picked = savedOf(values.template),
        latest =
            picked && (props.templates?.find((row) => row.kind === "template" && row.name === picked.name) ?? picked)
    const pickedText = useSavedText(
        props.previewConnection,
        props.remote.serverId,
        latest,
        latest?.name === current.templateName && latest?.revision === current.templateRevision
            ? current.content
            : undefined,
    )
    // A deleted message is still sent from the copy the greeting kept
    const kept = picked && pickedText === null && picked.name === current.templateName ? current.content : undefined
    const message: PublishingContent | undefined = !picked
        ? messageOf(values.content)
        : pickedText && pickedText !== "error"
          ? pickedText
          : kept
    const loading = picked ? pickedText === undefined : textState === "loading",
        failed = picked ? pickedText === "error" : textState === "error"
    // A message made for this greeting in Saved messages is chosen on the way back, once the stored draft is in place
    const task = props.greetingTask?.route === route ? props.greetingTask.source : undefined,
        taken = useRef(false)
    useEffect(() => {
        if (!task || disabled || taken.current) return
        // Restoring the draft can replace the choice in the same moment, so it is made again until it holds
        if (values.template === keyOf(task)) taken.current = true
        else edit("template", keyOf(task))
    })
    const on = Boolean(values.enabled),
        ready = Boolean(current.templateName),
        channelId = String(values.channelId),
        channelName = channels.find((channel) => channel.id === channelId)?.name
    const unsent = useRef<FormValues>(undefined)
    const flip = (enabled: boolean) => {
        edit("enabled", enabled)
        if (ready) return
        // A greeting that was never set up opens with a text to start from, and closes again without leaving anything to save
        if (enabled) {
            const before = unsent.current
            edit("content", String(before?.content ?? JSON.stringify({ content: starter })))
            edit(
                "channelId",
                String(before?.channelId ?? channels.find((channel) => guess.test(channel.name))?.id ?? ""),
            )
            if (before) edit("timing", before.timing!)
            if (before?.template) edit("template", before.template)
        } else {
            unsent.current = values
            for (const key of ["content", "channelId", "timing", "template"]) edit(key, base[key]!)
        }
    }
    const open = on || ready || values.content !== empty || Boolean(values.template)
    return (
        <>
            <div className="switch-head">
                <h2>{title}</h2>
                <label>
                    <span aria-hidden="true">{on ? "On" : "Off"}</span>
                    <input
                        type="checkbox"
                        aria-label={title}
                        checked={on}
                        disabled={disabled}
                        onChange={(event) => flip(event.target.checked)}
                    />
                </label>
            </div>
            {open && (
                <>
                    {route !== "dm" && (
                        <SearchPicker
                            catalog
                            label="Channel"
                            options={channels}
                            loading={props.catalogLoading}
                            allowManual={props.catalogError}
                            value={channelId ? [channelId] : []}
                            onChange={(ids) => edit("channelId", ids[0] ?? "")}
                            disabled={disabled}
                        />
                    )}
                    {loading && (
                        <p className="muted" role="status">
                            Loading the text…
                        </p>
                    )}
                    {failed && (
                        <p className="notice error" role="alert">
                            The text could not be loaded. Check your connection and reload the page
                        </p>
                    )}
                    {message && !loading && !failed && (
                        <MessageBuilder
                            value={JSON.stringify(message)}
                            onChange={(next) => {
                                edit("content", next)
                                if (values.template) edit("template", "")
                            }}
                            disabled={disabled}
                            // IDs are rarely wanted, so they are offered only once the text uses one
                            placeholders={placeholders(route, serverName, props.remote.serverId, channelId).filter(
                                ({ token }) => !token.endsWith(".id") || JSON.stringify(message).includes(`{${token}}`),
                            )}
                            names={props.catalog}
                            channelLabel={route === "dm" ? "Direct message" : (channelName ?? "Choose a channel")}
                            preview={route === "dm" ? { channelPrefix: "" } : undefined}
                        />
                    )}
                    {base.template && !picked && (
                        <p className="field-help" role="status">
                            {savedOf(base.template)!.name} stays as it is, this greeting gets its own text
                        </p>
                    )}
                    {route !== "goodbye" && (
                        <Choices
                            label="When"
                            value={String(values.timing)}
                            onChange={(value) => edit("timing", value)}
                            disabled={disabled}
                            options={[
                                { value: "join", label: "On joining" },
                                { value: "verified", label: "After verification" },
                            ]}
                        />
                    )}
                    <Fold
                        summary={picked ? `Saved message: ${picked.name}` : "Use a saved message"}
                        open={Boolean(task)}
                    >
                        <TemplatePicker
                            templates={props.templates}
                            loading={props.templatesLoading}
                            error={props.templatesError}
                            loadMore={props.loadTemplatesPage}
                            hasMore={props.templatesHasMore}
                            follows
                            createTemplate={
                                props.openGreetingTask
                                    ? () => props.openGreetingTask?.("publishing", { route })
                                    : undefined
                            }
                            label="Saved message"
                            value={String(values.template)}
                            onChange={(value) => edit("template", value)}
                            disabled={disabled}
                        />
                    </Fold>
                </>
            )}
        </>
    )
}

function Greeting({
    route,
    props,
    save,
}: {
    route: GreetingsRoute
    props: Props
    save: ReturnType<typeof useGreetingSave>
}) {
    const { data, configRevision: revision, jobs, serverId } = props.remote,
        current = data.settings.routes[route],
        own = ownsText(route, data.settings.routes)
    const saved: Saved | undefined =
        current.templateName && current.templateRevision
            ? { kind: "template", name: current.templateName, revision: current.templateRevision }
            : undefined
    const latest = props.templates?.find((row) => row.kind === "template" && row.name === saved?.name) ?? saved
    const text = useSavedText(
        props.previewConnection,
        serverId,
        own ? latest : undefined,
        latest?.revision === saved?.revision ? current.content : undefined,
    )
    const values: FormValues = {
        enabled: current.enabled,
        content: own ? JSON.stringify((text !== "error" && text) || (current.content ?? { content: "" })) : empty,
        template: own || !saved ? "" : keyOf(saved),
        channelId: current.channelId ?? "",
        timing: current.timing,
    }
    return (
        <SettingsForm
            title={words[route].title}
            description=""
            connected={props.connected}
            jobs={jobs}
            resetAfterApplied
            fieldLabels={{
                enabled: "On",
                content: "Text",
                template: "Saved message",
                channelId: "Channel",
                timing: "When",
            }}
            snapshot={{ revision, values }}
            save={(draft, expectedRevision, meta) => save(route, draft, expectedRevision, meta)}
            fields={(draft, edit, disabled) => (
                <GreetingFields
                    route={route}
                    values={draft}
                    edit={edit}
                    disabled={disabled}
                    props={props}
                    base={values}
                    textState={own && text === undefined ? "loading" : own && text === "error" ? "error" : "ready"}
                />
            )}
        />
    )
}

const paces = [
    { value: "10", label: "10 a minute" },
    { value: "30", label: "30 a minute" },
    { value: "60", label: "60 a minute" },
]
const histories = [
    { value: "90", label: "3 months" },
    { value: "180", label: "6 months" },
    { value: "365", label: "1 year" },
]
export function GreetingSettings(props: Props) {
    const { data, configRevision: revision, jobs } = props.remote,
        { settings } = data,
        common = { queue: props.queue, connected: props.connected, jobs },
        save = useGreetingSave(props)
    const cleared = (route: GreetingsRoute): ReactNode => {
        const current = settings.routes[route]
        if (!current.templateName && !current.enabled && !current.channelId) return null
        const what = words[route].title.toLowerCase()
        return (
            <ConfigForm<"greetings">
                key={route}
                {...common}
                title={`Clear: ${words[route].title}`}
                description=""
                submitUnchanged
                snapshot={{ revision, values: {}, context: current }}
                submitLabel={`Clear the ${what}`}
                operation={() => ({ type: "clear", route })}
                fields={() => null}
            />
        )
    }
    return (
        <div className="role-section own-heads">
            {routes.map((route) => (
                <Greeting key={route} route={route} props={props} save={save} />
            ))}
            <details>
                <summary>More options</summary>
                <div className="role-section">
                    <ConfigForm<"greetings">
                        {...common}
                        title="Pace and history"
                        description=""
                        fieldLabels={{ claimsPerMinute: "Greetings", retentionDays: "History" }}
                        snapshot={{
                            revision,
                            values: {
                                claimsPerMinute: String(settings.claimsPerMinute),
                                retentionDays: String(settings.retentionDays),
                            },
                        }}
                        operation={(values) => ({
                            type: "settings",
                            claimsPerMinute: numberValue(values.claimsPerMinute, 1, 60, "greetings a minute"),
                            retentionDays: numberValue(values.retentionDays, 30, 3650, "days of history"),
                        })}
                        fields={(values, edit, disabled) => (
                            <>
                                <NumberAmount
                                    label="Greetings at most"
                                    field="Greetings a minute"
                                    value={String(values.claimsPerMinute)}
                                    onChange={(value) => edit("claimsPerMinute", value)}
                                    disabled={disabled}
                                    options={paces}
                                    min={1}
                                    max={60}
                                />
                                <NumberAmount
                                    label="Keep the list of sent greetings for"
                                    field="Days"
                                    value={String(values.retentionDays)}
                                    onChange={(value) => edit("retentionDays", value)}
                                    disabled={disabled}
                                    options={histories}
                                    min={30}
                                    max={3650}
                                />
                            </>
                        )}
                    />
                    <div className="own-heads clear-actions">{routes.map(cleared)}</div>
                </div>
            </details>
        </div>
    )
}

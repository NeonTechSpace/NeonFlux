import { FluxerMessagePreview } from "./fluxer-preview"
import { validNickname } from "@neonflux/contracts/general"
import { useContext, useEffect, useRef, useState } from "react"
import type { ConvexReactClient } from "convex/react"
import type {
    DashboardConfigurationOperationMap,
    DashboardConfigurationRequest,
} from "@neonflux/backend/dashboard-contracts"
import { ConfigForm, ConfigurationFreshContext } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { useConfigurationState } from "./configuration-live"
import { dashboardApi } from "./dashboard-api"
import type { SectionProps } from "./dashboard-sections"
import { useLiveQuery } from "./live-query"
import { requestError } from "./request-error"
import { SectionSkeleton } from "./section-skeleton"
import { FormInputError, SettingsForm } from "./settings-form"

/** The General section: The command prefix, the reply style and the bot nickname */
export function GeneralSection({ client, sessionToken, serverId, connected }: SectionProps) {
    const { data: remote, error, fresh } = useLiveQuery(client, dashboardApi.general, { sessionToken, serverId })
    return (
        <>
            {error && (
                <p className="notice error" role="alert">
                    The settings could not be loaded. Refresh your sign-in or check your server permission. Your draft
                    has been kept
                </p>
            )}
            {!remote ? (
                !error && <SectionSkeleton label="Loading live settings…" />
            ) : (
                <SettingsForm
                    title="General"
                    description=""
                    snapshot={{
                        revision: remote.revision,
                        values: { prefix: remote.prefix, replyStyle: remote.replyStyle },
                        ...(remote.fieldMeta ? { fieldMeta: remote.fieldMeta } : {}),
                    }}
                    fieldLabels={{ prefix: "Prefix", replyStyle: "Reply style" }}
                    connected={connected && !error}
                    fresh={fresh}
                    save={(values, expectedRevision, meta) => {
                        const expectedBase: Record<string, unknown> = {}
                        const expectedFieldRevs: Record<string, number> = {}
                        if (meta.dirtyKeys.has("prefix")) {
                            expectedBase.prefix = String(meta.baseValues.prefix)
                            if (remote.fieldMeta?.prefix !== undefined && meta.baseFieldRevs.prefix !== undefined)
                                expectedFieldRevs.prefix = meta.baseFieldRevs.prefix
                        }
                        if (meta.dirtyKeys.has("replyStyle")) {
                            expectedBase.replyStyle = meta.baseValues.replyStyle === "text" ? "text" : "embed"
                            if (
                                remote.fieldMeta?.replyStyle !== undefined &&
                                meta.baseFieldRevs.replyStyle !== undefined
                            )
                                expectedFieldRevs.replyStyle = meta.baseFieldRevs.replyStyle
                        }
                        return client.action(dashboardApi.save, {
                            sessionToken,
                            serverId,
                            section: "general",
                            expectedRevision,
                            prefix: String(values.prefix),
                            replyStyle: values.replyStyle === "text" ? "text" : "embed",
                            ...(Object.keys(expectedBase).length ? { expectedBase } : {}),
                            ...(Object.keys(expectedFieldRevs).length ? { expectedFieldRevs } : {}),
                        })
                    }}
                    fields={(values, edit, disabled) => (
                        <div className="with-preview">
                            <div>
                                <label>
                                    Prefix
                                    <input
                                        className="short-input"
                                        required
                                        minLength={1}
                                        maxLength={5}
                                        autoCapitalize="off"
                                        autoComplete="off"
                                        spellCheck={false}
                                        value={String(values.prefix)}
                                        disabled={disabled}
                                        onChange={(event) => edit("prefix", event.target.value)}
                                    />
                                </label>
                                <label>
                                    Reply style
                                    <select
                                        value={String(values.replyStyle)}
                                        disabled={disabled}
                                        onChange={(event) => edit("replyStyle", event.target.value)}
                                    >
                                        <option value="embed">In a box</option>
                                        <option value="text">Plain text</option>
                                    </select>
                                </label>
                            </div>
                            <div className="command-preview">
                                <FluxerMessagePreview
                                    hideChrome
                                    showDisclaimer={false}
                                    authorName="You"
                                    authorBadge=""
                                    message={{ content: String(values.prefix) + "help" }}
                                />
                                <FluxerMessagePreview
                                    hideChrome
                                    showDisclaimer={false}
                                    message={
                                        values.replyStyle === "text"
                                            ? {
                                                  content:
                                                      "**Commands you can use**\nTry " +
                                                      String(values.prefix) +
                                                      "help basics",
                                              }
                                            : {
                                                  content: "",
                                                  embed: {
                                                      title: "Commands you can use",
                                                      description: "Try " + String(values.prefix) + "help basics",
                                                  },
                                              }
                                    }
                                />
                            </div>
                        </div>
                    )}
                />
            )}
            <NicknameSection client={client} sessionToken={sessionToken} serverId={serverId} connected={connected} />
        </>
    )
}

function NicknameSection({
    client,
    sessionToken,
    serverId,
    connected,
}: {
    client: ConvexReactClient
    sessionToken: string
    serverId: string
    connected: boolean
}) {
    const state = useConfigurationState(client, sessionToken, serverId, "nickname")
    const remote = state.remote?.family === "nickname" && state.remote.serverId === serverId ? state.remote : undefined
    return (
        <>
            {state.error && (
                <p className="notice error" role="alert">
                    The bot's nickname could not be loaded. Refresh your sign-in or check your server permission
                </p>
            )}
            {!remote ? (
                !state.error && <SectionSkeleton label="Loading bot nickname…" />
            ) : (
                <ConfigurationFreshContext.Provider value={state.fresh}>
                    <NicknameSettings
                        remote={remote}
                        connected={connected && !state.error}
                        queue={(operation, expectedConfigRevision, requestId) =>
                            client.action(dashboardApi.queueConfiguration, {
                                sessionToken,
                                serverId,
                                family: "nickname",
                                operation,
                                expectedConfigRevision,
                                requestId,
                            } as DashboardConfigurationRequest)
                        }
                    />
                </ConfigurationFreshContext.Provider>
            )}
        </>
    )
}

const NICKNAME_SAFETY_MS = 10_000

/** Explicit set and reset only. A nickname changed directly in Fluxer is left alone until the next explicit change */
export function NicknameSettings({
    remote,
    queue,
    connected,
}: Pick<ConfigSectionProps<"nickname">, "remote" | "queue" | "connected">) {
    const settings = remote.data.settings,
        result = settings.result
    const [saving, setSaving] = useState(false),
        [applying, setApplying] = useState(false),
        [error, setError] = useState(""),
        [jobId, setJobId] = useState<string>(),
        [pendingJobId, setPendingJobId] = useState<string>()
    const request = useRef<{ key: string; id: string } | undefined>(undefined)
    const inFlightRef = useRef(false)
    const mountedRef = useRef(true)
    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
        }
    }, [])
    const pendingObserved = Boolean(pendingJobId && remote.jobs.some((row) => row.id === pendingJobId))
    useEffect(() => {
        if (pendingObserved) setPendingJobId(undefined)
    }, [pendingObserved])
    useEffect(() => {
        if (!pendingJobId) return
        const timer = setTimeout(() => {
            if (mountedRef.current) setPendingJobId(undefined)
        }, NICKNAME_SAFETY_MS)
        return () => clearTimeout(timer)
    }, [pendingJobId])
    const fresh = useContext(ConfigurationFreshContext)
    const job = remote.jobs.find((row) => row.id === jobId)
    const remoteWaiting = remote.jobs.some((row) => row.state === "queued" || (row.state as string) === "configured")
    const pendingLatch = Boolean(pendingJobId && !pendingObserved)
    const waiting = remoteWaiting || pendingLatch
    const disabled = !connected || !fresh || saving || applying || waiting
    const queueForApply: ConfigSectionProps<"nickname">["queue"] = async (
        operation,
        expectedConfigRevision,
        requestId,
        expectedBase,
        expectedFieldRevs,
    ) => {
        if (inFlightRef.current || waiting) {
            throw new FormInputError("Another nickname change is already in progress")
        }
        inFlightRef.current = true
        if (mountedRef.current) {
            setApplying(true)
            setError("")
        }
        try {
            const queued = await queue(operation, expectedConfigRevision, requestId, expectedBase, expectedFieldRevs)
            if (mountedRef.current && queued.queued && queued.jobId) setPendingJobId(queued.jobId)
            return queued
        } finally {
            inFlightRef.current = false
            if (mountedRef.current) setApplying(false)
        }
    }
    async function reset() {
        if (!connected || !fresh || inFlightRef.current || waiting) return
        const operation: DashboardConfigurationOperationMap["nickname"] = { type: "reset" },
            key = JSON.stringify({ operation, revision: remote.configRevision })
        if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() }
        inFlightRef.current = true
        setSaving(true)
        setError("")
        try {
            const queued = await queue(operation, remote.configRevision, request.current.id)
            request.current = undefined
            if (!mountedRef.current) return
            if (queued.conflict) setError("The nickname changed elsewhere. Review the current nickname, then try again")
            else if (queued.jobId) {
                setJobId(queued.jobId)
                setPendingJobId(queued.jobId)
            }
        } catch (cause) {
            if (mountedRef.current)
                setError(requestError(cause, "Save failed. Check your connection and permission, then try again"))
        } finally {
            inFlightRef.current = false
            if (mountedRef.current) setSaving(false)
        }
    }
    const refused = !waiting && (result?.state === "failed" || job?.state === "failed" || job?.state === "conflict")
    const status = waiting
        ? "Waiting for the bot to change its name"
        : job && (job.state === "failed" || job.state === "conflict")
          ? `Not applied: ${job.error ?? "The bot could not apply this change"}`
          : !result
            ? undefined
            : result.state === "pending"
              ? "The bot has not confirmed the last change"
              : result.state === "applied"
                ? undefined
                : `Not applied: ${result.error ?? "Fluxer did not confirm the new name"}`
    return (
        <>
            <ConfigForm<"nickname">
                queue={queueForApply}
                connected={connected && !saving && !pendingLatch}
                jobs={remote.jobs}
                title="Bot nickname"
                description=""
                submitLabel="Apply nickname"
                // A nickname Fluxer refused is stored as the wanted one, so applying it again needs no change. A failed reset leaves the field empty
                submitUnchanged={result?.state === "failed" && Boolean(settings.nickname)}
                snapshot={{ revision: remote.configRevision, values: { nickname: settings.nickname ?? "" } }}
                operation={(values) => {
                    const nickname = String(values.nickname)
                    if (!validNickname(nickname))
                        throw new FormInputError(
                            "Use 1 to 32 characters, without control characters or spaces at the start or end",
                        )
                    return { type: "set", nickname }
                }}
                fields={(values, edit, formDisabled) => (
                    <>
                        <label>
                            Nickname
                            <input
                                aria-label="Nickname"
                                maxLength={32}
                                placeholder="The bot's username"
                                value={String(values.nickname)}
                                disabled={formDisabled || saving || pendingLatch}
                                onChange={(event) => edit("nickname", event.target.value)}
                            />
                        </label>
                        {status && (
                            <p role="status" className={refused ? "error-text" : "field-help"}>
                                {status}
                            </p>
                        )}
                        <button
                            type="button"
                            className="secondary"
                            disabled={disabled || formDisabled}
                            onClick={() => void reset()}
                        >
                            Use the bot's username
                        </button>
                        {error && (
                            <p className="notice error" role="alert">
                                {error}
                            </p>
                        )}
                    </>
                )}
            />
        </>
    )
}

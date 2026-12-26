import type { ConvexReactClient } from "convex/react"
import { useEffect, useRef, useState } from "react"
import type { Profile, ProfileMemberOperation } from "@neonflux/contracts/profiles"
import type { DashboardProfileMember } from "@neonflux/backend/dashboard-contracts"
import { colors } from "@neontechspace/fluxerly/core"
import { dashboardApi } from "./dashboard-api"
import { useLiveQuery } from "./live-query"
import { requestError } from "./request-error"
import { MemberRequests } from "./member-requests"
import { SectionSkeleton } from "./section-skeleton"
import { linkLines } from "./showcase-member"
import { AskFirst, Mine, Posted, Split } from "./form-parts"
import { useStoredDraft } from "./drafts"

const REQUEST_SAFETY_MS = 10_000
const hex = (color: number | null) => (color === null ? "" : colors.toHex(color))
function ProfileForm({
    profile,
    disabled,
    onSubmit,
}: {
    profile: Profile | null
    disabled: boolean
    /** Resolves to whether the bot has it now, so the written text need not be kept anymore */
    onSubmit: (operation: ProfileMemberOperation) => Promise<boolean>
}) {
    const [start] = useState({
        bio: profile?.bio ?? "",
        links: profile?.links.join("\n") ?? "",
        accent: profile ? profile.color !== null : false,
        color: hex(profile?.color ?? 0x3d66b8),
    })
    const draft = useStoredDraft("profile", start, "Profile"),
        { bio, links, accent, color } = draft.value
    const change = (patch: Partial<typeof start>) => {
        const next = { ...draft.value, ...patch }
        if (JSON.stringify(next) === JSON.stringify(start)) draft.clear()
        else draft.set(next)
    }
    const parsedLinks = linkLines(links)
    const nextColor = accent ? colors.parse(color) : null
    const unchanged =
        profile !== null &&
        bio.trim() === profile.bio &&
        nextColor === profile.color &&
        parsedLinks.length === profile.links.length &&
        parsedLinks.every((link, index) => link === profile.links[index])
    return (
        <form
            className="role-section"
            onSubmit={(event) => {
                event.preventDefault()
                if (disabled || unchanged) return
                void onSubmit({ type: "save", bio: bio.trim(), links: parsedLinks, color: nextColor }).then((sent) => {
                    if (sent) draft.forget()
                })
            }}
        >
            <Split
                preview={
                    <Posted
                        message={{
                            content: "",
                            embed: {
                                title: "You",
                                description: [bio.trim(), ...parsedLinks].filter(Boolean).join("\n\n") || "No bio yet",
                                ...(nextColor !== null ? { color: nextColor } : {}),
                            },
                        }}
                    />
                }
            >
                <label>
                    Bio
                    <textarea
                        maxLength={300}
                        rows={4}
                        value={bio}
                        disabled={disabled}
                        onChange={(event) => change({ bio: event.target.value })}
                    />
                </label>
                <label>
                    Links, one per line
                    <textarea
                        rows={3}
                        value={links}
                        disabled={disabled}
                        onChange={(event) => change({ links: event.target.value })}
                    />
                    {parsedLinks.length > 3 && <span className="field-help error-text">Three links fit</span>}
                </label>
                <label>
                    <input
                        type="checkbox"
                        checked={accent}
                        disabled={disabled}
                        onChange={(event) => change({ accent: event.target.checked })}
                    />
                    Use an accent color
                </label>
                {accent && (
                    <label>
                        Accent color
                        <input
                            type="color"
                            value={color}
                            disabled={disabled}
                            onChange={(event) => change({ color: event.target.value })}
                        />
                    </label>
                )}
            </Split>
            <div className="actions">
                <button type="submit" disabled={disabled || unchanged || parsedLinks.length > 3}>
                    Save profile
                </button>
                {profile !== null && <span className="muted">{unchanged ? "Up to date" : "Unsaved changes"}</span>}
            </div>
        </form>
    )
}

// The choice belongs to the birthday sign-up, so the box shows only while one exists and always shows its saved state
function BirthdayChoice({
    birthday,
    saved,
    disabled,
    onChange,
}: {
    birthday: DashboardProfileMember["birthday"]
    /** A birthday shows only on a profile that exists */
    saved: boolean
    disabled: boolean
    onChange: (show: boolean) => void
}) {
    if (!birthday)
        return (
            <p className="field-help">To show your birthday, save it with !milestone in a direct message to NeonFlux</p>
        )
    return (
        <label>
            <input
                type="checkbox"
                checked={birthday.show}
                disabled={disabled}
                onChange={(event) => onChange(event.target.checked)}
            />
            Show my birthday (month and day) on my profile{saved ? "" : " once it is saved"}
        </label>
    )
}

// The member view. The bot reads the member and checks the server's access lists and automod rules before a save is stored
type ProfileProps = {
    client: ConvexReactClient
    sessionToken: string
    serverId: string
    connected: boolean
}
export function ProfileMember(props: ProfileProps) {
    return <Mine summary="My own profile">{() => <ProfilePage {...props} />}</Mine>
}
function ProfilePage({ client, sessionToken, serverId, connected }: ProfileProps) {
    const view = useLiveQuery(client, dashboardApi.profileMember, { sessionToken, serverId })
    const [sending, setSending] = useState(false),
        [notice, setNotice] = useState(""),
        [pendingJobId, setPendingJobId] = useState<string | null>(null),
        [optimisticBirthday, setOptimisticBirthday] = useState<boolean | null>(null)
    const sendingRef = useRef(false)
    const mountedRef = useRef(true)
    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
        }
    }, [])
    const remote = view.data
    const remotePending = remote?.requests.some((row) => row.state === "queued") ?? false
    const pendingObserved = Boolean(pendingJobId && remote?.requests.some((row) => row.id === pendingJobId))
    const pendingLatch = Boolean(pendingJobId && !pendingObserved)
    const pending = remotePending || pendingLatch
    useEffect(() => {
        if (pendingObserved) setPendingJobId(null)
    }, [pendingObserved])
    useEffect(() => {
        if (!pendingJobId) return
        const timer = setTimeout(() => {
            if (mountedRef.current) setPendingJobId(null)
        }, REQUEST_SAFETY_MS)
        return () => clearTimeout(timer)
    }, [pendingJobId])
    useEffect(() => {
        if (optimisticBirthday === null) return
        if (!remote?.birthday || remote.birthday.show === optimisticBirthday) {
            setOptimisticBirthday(null)
            return
        }
        const timer = setTimeout(() => {
            if (mountedRef.current) setOptimisticBirthday(null)
        }, REQUEST_SAFETY_MS)
        return () => clearTimeout(timer)
    }, [optimisticBirthday, remote?.birthday])
    async function run<T>(work: () => Promise<T>): Promise<{ ok: true; result: T } | { ok: false }> {
        if (!connected || sendingRef.current) return { ok: false }
        sendingRef.current = true
        setSending(true)
        setNotice("")
        try {
            const result = await work()
            return { ok: true, result }
        } catch (cause) {
            if (mountedRef.current) setNotice(requestError(cause))
            return { ok: false }
        } finally {
            sendingRef.current = false
            if (mountedRef.current) setSending(false)
        }
    }
    if (view.error)
        return (
            <section className="panel">
                <p role="alert" className="notice error">
                    Profiles are not available in this server right now. They may have been turned off, or your sign-in
                    needs a refresh
                </p>
            </section>
        )
    if (!remote) return <SectionSkeleton label="Loading your profile…" />
    const disabled = !connected || sending || pending
    const displayedBirthday = remote.birthday
        ? { ...remote.birthday, show: optimisticBirthday ?? remote.birthday.show }
        : null
    return (
        <>
            <section className="panel play-stack" aria-label="Your profile">
                <h2 className="visually-hidden">Your profile</h2>

                <ProfileForm
                    key={remote.profile?.updatedAt ?? 0}
                    profile={remote.profile}
                    disabled={disabled}
                    onSubmit={(operation) => {
                        if (disabled) return Promise.resolve(false)
                        return run(() =>
                            client.mutation(dashboardApi.profileRequest, {
                                sessionToken,
                                serverId,
                                requestId: crypto.randomUUID(),
                                operation,
                            }),
                        ).then((outcome) => {
                            if (!mountedRef.current || !outcome.ok) return outcome.ok
                            const jobId =
                                outcome.result && typeof outcome.result === "object" && "jobId" in outcome.result
                                    ? (outcome.result as { jobId?: unknown }).jobId
                                    : undefined
                            if (typeof jobId === "string" && jobId) setPendingJobId(jobId)
                            return true
                        })
                    }}
                />
                <BirthdayChoice
                    saved={remote.profile !== null}
                    birthday={displayedBirthday}
                    disabled={disabled}
                    onChange={(show) => {
                        if (disabled) return
                        setOptimisticBirthday(show)
                        void run(() =>
                            client.mutation(dashboardApi.profileBirthday, { sessionToken, serverId, show }),
                        ).then((outcome) => {
                            if (mountedRef.current && !outcome.ok) setOptimisticBirthday(null)
                        })
                    }}
                />
                {remote.profile && (
                    <div className="actions">
                        <AskFirst
                            className="danger-secondary"
                            disabled={disabled}
                            question="Your bio, links and color for this server go away for good"
                            confirm="Delete it"
                            onConfirm={() => {
                                if (disabled) return
                                void run(() => client.mutation(dashboardApi.profileRemove, { sessionToken, serverId }))
                            }}
                        >
                            Delete profile
                        </AskFirst>
                    </div>
                )}
                {notice && (
                    <p role="alert" className="notice error">
                        {notice}
                    </p>
                )}
            </section>
            <MemberRequests requests={remote.requests} label={() => "Save profile"} />
        </>
    )
}

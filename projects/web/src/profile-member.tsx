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

const REQUEST_SAFETY_MS = 10_000
const hex = (color: number | null) => (color === null ? "" : colors.toHex(color))
function ProfileForm({
    profile,
    disabled,
    onSubmit,
}: {
    profile: Profile | null
    disabled: boolean
    onSubmit: (operation: ProfileMemberOperation) => void
}) {
    const [bio, setBio] = useState(profile?.bio ?? ""),
        [links, setLinks] = useState(profile?.links.join("\n") ?? ""),
        [accent, setAccent] = useState(profile ? profile.color !== null : false),
        [color, setColor] = useState(hex(profile?.color ?? 0x3d66b8))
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
                onSubmit({
                    type: "save",
                    bio: bio.trim(),
                    links: parsedLinks,
                    color: nextColor,
                })
            }}
        >
            <label>
                Bio
                <textarea
                    maxLength={300}
                    rows={4}
                    value={bio}
                    disabled={disabled}
                    onChange={(event) => setBio(event.target.value)}
                />
            </label>
            <label>
                Links, one per line
                <textarea
                    rows={3}
                    value={links}
                    disabled={disabled}
                    onChange={(event) => setLinks(event.target.value)}
                />
            </label>
            <p className="field-help">Up to three web addresses</p>
            <label>
                <input
                    type="checkbox"
                    checked={accent}
                    disabled={disabled}
                    onChange={(event) => setAccent(event.target.checked)}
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
                        onChange={(event) => setColor(event.target.value)}
                    />
                </label>
            )}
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
    disabled,
    onChange,
}: {
    birthday: DashboardProfileMember["birthday"]
    disabled: boolean
    onChange: (show: boolean) => void
}) {
    if (!birthday)
        return (
            <p className="field-help">
                You have no birthday saved in this server. Save one with !milestone in a DM with NeonFlux to choose
                whether your profile shows it
            </p>
        )
    return (
        <>
            <label>
                <input
                    type="checkbox"
                    checked={birthday.show}
                    disabled={disabled}
                    onChange={(event) => onChange(event.target.checked)}
                />
                Show my birthday (month and day) on my profile
            </label>
            <p className="field-help">
                Anyone who can see your profile sees the month and day, once you have saved a profile. It turns off when
                you change or remove your birthday or leave the server
            </p>
        </>
    )
}

// The member view. The bot reads the member and checks the server's access lists and automod rules before a save is stored
export function ProfileMember({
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
    if (!remote) return <SectionSkeleton variant="form" label="Loading your profile…" />
    const disabled = !connected || sending || pending
    const displayedBirthday = remote.birthday
        ? { ...remote.birthday, show: optimisticBirthday ?? remote.birthday.show }
        : null
    return (
        <>
            <section className="panel" aria-label="Your profile">
                <h2>Your profile</h2>
                <p className="muted">
                    Members see your profile when someone sends !profile with your name in the server. The server's
                    automod rules check it, and mentions never notify anyone
                </p>
                <ProfileForm
                    key={remote.profile?.updatedAt ?? 0}
                    profile={remote.profile}
                    disabled={disabled}
                    onSubmit={(operation) => {
                        if (disabled) return
                        void run(() =>
                            client.mutation(dashboardApi.profileRequest, {
                                sessionToken,
                                serverId,
                                requestId: crypto.randomUUID(),
                                operation,
                            }),
                        ).then((outcome) => {
                            if (!mountedRef.current || !outcome.ok) return
                            const jobId =
                                outcome.result && typeof outcome.result === "object" && "jobId" in outcome.result
                                    ? (outcome.result as { jobId?: unknown }).jobId
                                    : undefined
                            if (typeof jobId === "string" && jobId) setPendingJobId(jobId)
                        })
                    }}
                />
                <BirthdayChoice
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
                        <button
                            type="button"
                            className="secondary"
                            disabled={disabled}
                            onClick={() => {
                                if (disabled) return
                                void run(() => client.mutation(dashboardApi.profileRemove, { sessionToken, serverId }))
                            }}
                        >
                            Delete profile
                        </button>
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

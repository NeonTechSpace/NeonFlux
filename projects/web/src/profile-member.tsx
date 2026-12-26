import type { ConvexReactClient } from "convex/react"
import { useEffect, useRef, useState } from "react"
import type { Profile, ProfileMemberOperation } from "@neonflux/contracts/profiles"
import type { DashboardProfileMember } from "@neonflux/backend/dashboard-contracts"
import { colors } from "@neontechspace/fluxerly/core"
import { dashboardApi } from "./dashboard-api"
import { useLiveQuery } from "./live-query"
import { LoadProblem } from "./load-problem"
import { requestError } from "./request-error"
import { Refused, useRequests, waits } from "./member-requests"
import { SectionSkeleton } from "./section-skeleton"
import { linkLines } from "./showcase-member"
import { AskFirst, Mine, Posted, Split } from "./form-parts"
import { useStoredDraft } from "./drafts"

const REQUEST_SAFETY_MS = 10_000
/** A link as the backend stores it, so one it wrote out in full still counts as the same */
function stored(link: string) {
    try {
        return new URL(link).href
    } catch {
        return link
    }
}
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
        parsedLinks.every((link, index) => stored(link) === profile.links[index])
    // What was written is kept until the saved profile holds it, since the bot can still refuse it
    useEffect(() => {
        if (unchanged) draft.forget()
    }, [unchanged])
    return (
        <form
            className="role-section"
            onSubmit={(event) => {
                event.preventDefault()
                if (disabled || unchanged) return
                onSubmit({ type: "save", bio: bio.trim(), links: parsedLinks, color: nextColor })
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
    const { open, send, close } = useRequests<ProfileMemberOperation>({
            rows: remote?.requests,
            kind: () => "save",
            ask: (operation, requestId) =>
                client.mutation(dashboardApi.profileRequest, { sessionToken, serverId, requestId, operation }),
        }),
        saving = waits(open.get("save"))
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
    /** Resolves to whether it worked */
    async function run(work: () => Promise<unknown>) {
        if (!connected || sendingRef.current) return false
        sendingRef.current = true
        setSending(true)
        setNotice("")
        try {
            await work()
            return true
        } catch (cause) {
            if (mountedRef.current) setNotice(requestError(cause))
            return false
        } finally {
            sendingRef.current = false
            if (mountedRef.current) setSending(false)
        }
    }
    const problem = view.error && (
        <LoadProblem>
            Profiles are not available in this server right now. They may have been turned off, or your sign-in needs a
            refresh
        </LoadProblem>
    )
    if (!remote) return problem || <SectionSkeleton label="Loading your profile…" />
    const disabled = !connected || view.error || sending || saving
    const displayedBirthday = remote.birthday
        ? { ...remote.birthday, show: optimisticBirthday ?? remote.birthday.show }
        : null
    return (
        <>
            {problem}
            <section className="panel play-stack" aria-label="Your profile">
                <h2 className="visually-hidden">Your profile</h2>

                <ProfileForm
                    key={remote.profile?.updatedAt ?? 0}
                    profile={remote.profile}
                    disabled={disabled}
                    onSubmit={(operation) => void send(operation)}
                />
                {saving && (
                    <p className="muted" role="status">
                        Waiting for the bot
                    </p>
                )}
                <Refused request={open.get("save")} close={close} />
                <BirthdayChoice
                    saved={remote.profile !== null}
                    birthday={displayedBirthday}
                    disabled={disabled}
                    onChange={(show) => {
                        if (disabled) return
                        setOptimisticBirthday(show)
                        void run(() =>
                            client.mutation(dashboardApi.profileBirthday, { sessionToken, serverId, show }),
                        ).then((worked) => {
                            if (mountedRef.current && !worked) setOptimisticBirthday(null)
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
        </>
    )
}

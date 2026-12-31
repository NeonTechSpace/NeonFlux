import { useEffect, useRef, useState } from "react"
import type { PresetChange, PresetFamily, PresetName, PresetPlan } from "@neonflux/contracts/presets"
import { ConfigForm } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import type { AreaId } from "./dashboard-location"
import { useDraftScope } from "./drafts"
import { ArtEmblem, type EmblemMotion } from "./neonflux-art"
import { OwnerNote } from "./form-parts"
import { FormInputError } from "./settings-form"

const presets: Record<PresetName, { name: string; art: string; motion: EmblemMotion }> = {
    gaming: {
        name: "Gaming community",
        art: "/art/b-46-levels-trophy.webp",
        motion: "swing",
    },
    support: {
        name: "Support server",
        art: "/art/b-39-support-lifebuoy.webp",
        motion: "spin",
    },
    creator: {
        name: "Creator community",
        art: "/art/b-13-events-bell.webp",
        motion: "swing",
    },
    relaxed: {
        name: "Relaxed",
        art: "/art/b-15-guard-shield.webp",
        motion: "lift",
    },
    balanced: {
        name: "Balanced",
        art: "/art/b-38-moderation-gavel.webp",
        motion: "strike",
    },
    strict: {
        name: "Strict",
        art: "/art/b-25-errors-beacon.webp",
        motion: "swing",
    },
}
const families: Record<PresetFamily, { name: string; area: AreaId }> = {
    moderation: { name: "Moderation", area: "protect" },
    lockdown: { name: "Lockdown", area: "protect" },
    leveling: { name: "Levels", area: "play" },
    events: { name: "Events", area: "play" },
    giveaways: { name: "Giveaways", area: "play" },
    profile: { name: "Profiles", area: "play" },
    reminders: { name: "Reminders", area: "play" },
    tickets: { name: "Tickets", area: "talk" },
    helpdesk: { name: "Help desk", area: "talk" },
    analytics: { name: "Statistics", area: "run" },
}
/** What a safety level protects from, by the settings that bring it */
const protections: Record<string, string> = {
    "rule preset-spam": "Spam",
    "rule preset-repeat": "Repeated messages",
    "rule preset-mentions-single": "Mass mentions",
    "rule preset-mentions": "Mass mentions",
    "rule preset-links": "Floods of links",
    "rule preset-lookalikes": "Fake links",
    "rule preset-attachments": "Dangerous files",
    "rule preset-channel-burst": "Posting everywhere at once",
    "rule preset-raid-wave": "Raids",
    "join-burst detection": "Floods of new members",
    "alt-account screening": "Fake accounts",
    "new-member probation": "Trouble from brand-new members",
}

function groupChangesByFamily(
    changes: readonly PresetChange[],
): Array<{ family: PresetFamily; changes: PresetChange[] }> {
    const groups = new Map<PresetFamily, PresetChange[]>()
    for (const change of changes) {
        let bucket = groups.get(change.family)
        if (!bucket) {
            bucket = []
            groups.set(change.family, bucket)
        }
        bucket.push(change)
    }
    return [...groups.entries()].map(([family, items]) => ({ family, changes: items }))
}

/** What a preset brings, in a few words each. A family of settings without such words brings itself */
function gains(plan: PresetPlan) {
    const named = Object.entries(protections).flatMap(([setting, name]) => {
        const change = plan.changes.find((item) => item.setting === setting)
        return change ? [{ name, area: families[change.family].area }] : []
    })
    const covered = new Set(plan.changes.filter((change) => protections[change.setting]).map((change) => change.family))
    if (covered.size) covered.add("lockdown")
    const rest = [...new Set(plan.changes.map((change) => change.family))].flatMap((family) =>
        covered.has(family) ? [] : [families[family]],
    )
    return [...new Map([...named, ...rest].map((gain) => [gain.name, gain])).values()]
}

const presetGroups: ReadonlyArray<{ kind: PresetPlan["kind"]; title: string; gives: string }> = [
    { kind: "community", title: "What kind of server is it?", gives: "Sets up" },
    { kind: "security", title: "How strict should it be?", gives: "Protects from" },
]

/** Clears a preset confirmation checkbox when the preview token rotates without unmounting an in-flight ConfigForm */
function PresetConfirmField({
    token,
    changeCount,
    confirmed,
    disabled,
    onConfirm,
}: {
    token: string
    changeCount: number
    confirmed: boolean
    disabled: boolean
    onConfirm: (checked: boolean) => void
}) {
    const tokenRef = useRef(token)
    const onConfirmRef = useRef(onConfirm)
    onConfirmRef.current = onConfirm
    useEffect(() => {
        if (disabled) return
        if (tokenRef.current === token) return
        tokenRef.current = token
        if (confirmed) onConfirmRef.current(false)
    }, [token, confirmed, disabled])
    return (
        <label>
            <input
                type="checkbox"
                checked={confirmed}
                disabled={disabled}
                onChange={(event) => onConfirm(event.target.checked)}
            />
            {changeCount === 1 ? "Make this 1 change" : `Make these ${changeCount} changes`}
        </label>
    )
}

export function PresetSettings(props: ConfigSectionProps<"presets">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs }
    const confirmedTokenRef = useRef<Partial<Record<PresetName, string>>>({})
    const cards = useRef<HTMLDivElement>(null)
    // Keep an open receipt at the size the owner reviewed. Other plans still use their live tokens and changes
    const [submission, setSubmission] = useState<{ plan: PresetPlan; heights: Map<string, string>; body: string }>()
    const target = useDraftScope()?.target ?? (typeof window === "undefined" ? "" : window.location.hash.slice(1))
    useEffect(() => {
        if (!target?.startsWith("preset-")) return
        const card = document.getElementById(target)
        if (!card?.classList.contains("preset-card")) return
        const changes = card.querySelector("details")
        if (changes) changes.open = true
        card.focus({ preventScroll: true })
        card.scrollIntoView?.({ block: "start" })
    }, [target])
    const changeText = (change: PresetChange) => (
        <li key={`${change.family}:${change.setting}`}>
            <span>{change.setting.replace(/^rule preset-/, "rule ")}</span>{" "}
            <span>
                {change.from} → <strong>{change.to}</strong>
            </span>
        </li>
    )
    const renderCard = (live: PresetPlan, gives: string) => {
        const receipt = submission?.plan.name === live.name && !live.changes.length
        const plan = receipt ? submission.plan : live
        const meta = presets[plan.name],
            count = plan.changes.length
        return (
            <article
                className="preset-card living"
                id={"preset-" + plan.name}
                style={{ minHeight: submission?.heights.get("preset-" + plan.name) }}
                tabIndex={-1}
                aria-labelledby={`preset-${plan.name}-name`}
                key={plan.name}
            >
                <ArtEmblem src={meta.art} motion={meta.motion} size={84} />
                <h3 id={`preset-${plan.name}-name`}>{meta.name}</h3>
                {count === 0 ? (
                    <p className="preset-matched">Already set up</p>
                ) : (
                    <>
                        <div className="preset-gains">
                            <span className="muted">{gives}</span>
                            <ul>
                                {gains(plan).map((gain) => (
                                    <li key={gain.name} data-group={gain.area}>
                                        {gain.name}
                                    </li>
                                ))}
                            </ul>
                        </div>
                        <details
                            className="preset-changes"
                            onSubmitCapture={(event) => {
                                const heights = new Map<string, string>()
                                cards.current?.querySelectorAll<HTMLElement>(".preset-card").forEach((card) => {
                                    heights.set(card.id, window.getComputedStyle(card).height)
                                })
                                const body = window.getComputedStyle(event.currentTarget.lastElementChild!).height
                                setSubmission({ plan, heights, body })
                            }}
                            onToggle={(event) => {
                                if (!event.currentTarget.open && submission?.plan.name === plan.name)
                                    setSubmission(undefined)
                            }}
                        >
                            <summary>{count === 1 ? "See the 1 change" : `See all ${count} changes`}</summary>
                            <div
                                className={submission?.plan.name === plan.name ? "preset-receipt" : undefined}
                                style={{ height: submission?.plan.name === plan.name ? submission.body : undefined }}
                            >
                                <div
                                    className="preset-list"
                                    role="group"
                                    aria-label={`Changes of ${meta.name}`}
                                    tabIndex={0}
                                >
                                    {groupChangesByFamily(plan.changes).map((group) => (
                                        <div key={group.family}>
                                            <h4>{families[group.family].name}</h4>
                                            <ul aria-label={`${families[group.family].name} changes of ${meta.name}`}>
                                                {group.changes.map(changeText)}
                                            </ul>
                                        </div>
                                    ))}
                                </div>
                                {receipt ? (
                                    <p role="status" className="preset-matched">
                                        Already set up
                                    </p>
                                ) : (
                                    <ConfigForm<"presets">
                                        key={plan.name}
                                        {...common}
                                        embedded
                                        draftKey={`preset:${plan.name}`}
                                        title={`Apply ${plan.name}`}
                                        description=""
                                        submitLabel="Apply preset"
                                        snapshot={{ revision, values: { confirm: false } }}
                                        operation={(values) => {
                                            if (!values.confirm || confirmedTokenRef.current[plan.name] !== plan.token)
                                                throw new FormInputError(
                                                    "A setting changed in the meantime. Look at the list again and confirm it once more",
                                                )
                                            return { type: "apply", name: plan.name, token: plan.token }
                                        }}
                                        fields={(values, edit, disabled) => (
                                            <PresetConfirmField
                                                token={plan.token}
                                                changeCount={count}
                                                confirmed={Boolean(values.confirm)}
                                                disabled={disabled}
                                                onConfirm={(checked) => {
                                                    if (checked) confirmedTokenRef.current[plan.name] = plan.token
                                                    else delete confirmedTokenRef.current[plan.name]
                                                    edit("confirm", checked)
                                                }}
                                            />
                                        )}
                                    />
                                )}
                            </div>
                        </details>
                    </>
                )}
            </article>
        )
    }
    return (
        <div className="role-section" ref={cards}>
            <OwnerNote section={props}>Only the server owner and Administrators can apply a preset</OwnerNote>
            {presetGroups.map((group) => {
                const plans = data.presets.filter((plan) => plan.kind === group.kind)
                if (!plans.length) return null
                return (
                    <section className="preset-group" aria-labelledby={`presets-${group.kind}`} key={group.kind}>
                        <h2 id={`presets-${group.kind}`}>{group.title}</h2>
                        <div className="preset-grid">{plans.map((plan) => renderCard(plan, group.gives))}</div>
                    </section>
                )
            })}
        </div>
    )
}

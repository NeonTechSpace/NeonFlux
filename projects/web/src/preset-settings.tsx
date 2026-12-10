import { useEffect, useRef, useState } from "react"
import type { CSSProperties } from "react"
import type { PresetChange, PresetFamily, PresetName, PresetPlan } from "@neonflux/contracts/presets"
import { ConfigForm } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { ArtEmblem, canAnimateUi, type EmblemMotion } from "./neonflux-art"
import { FormInputError } from "./settings-form"

const presetMeta: Record<
    PresetName,
    {
        art: string
        motion: EmblemMotion
        tone: "blue" | "violet" | "pink" | "rose"
        tier?: 1 | 2 | 3
        tierLabel?: string
    }
> = {
    gaming: { art: "/art/b-46-levels-trophy.webp", motion: "swing", tone: "violet" },
    support: { art: "/art/b-39-support-lifebuoy.webp", motion: "spin", tone: "blue" },
    creator: { art: "/art/b-13-events-bell.webp", motion: "swing", tone: "pink" },
    relaxed: { art: "/art/b-15-guard-shield.webp", motion: "lift", tone: "blue", tier: 1, tierLabel: "Light guard" },
    balanced: {
        art: "/art/b-38-moderation-gavel.webp",
        motion: "strike",
        tone: "violet",
        tier: 2,
        tierLabel: "Standard",
    },
    strict: { art: "/art/b-25-errors-beacon.webp", motion: "swing", tone: "rose", tier: 3, tierLabel: "High alert" },
}

const presetTitles: Record<PresetName, string> = {
    gaming: "Gaming community",
    support: "Support server",
    creator: "Creator community",
    relaxed: "Relaxed safety",
    balanced: "Balanced safety",
    strict: "Strict safety",
}

const familyLabels: Record<PresetFamily, string> = {
    moderation: "Moderation",
    leveling: "Leveling",
    tickets: "Tickets",
    events: "Events",
    profile: "Profiles",
    giveaways: "Giveaways",
    reminders: "Reminders",
    publishing: "Publishing",
    analytics: "Analytics",
    lockdown: "Lockdown",
    helpdesk: "Help desk",
}

const familyGroups: Record<PresetFamily, string> = {
    moderation: "moderation",
    lockdown: "moderation",
    leveling: "community",
    tickets: "community",
    events: "community",
    profile: "community",
    giveaways: "community",
    reminders: "community",
    helpdesk: "community",
    publishing: "messaging",
    analytics: "insights",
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

const presetGroups: ReadonlyArray<{
    kind: PresetPlan["kind"]
    id: string
    title: string
    description: string
}> = [
    {
        kind: "community",
        id: "presets-community-title",
        title: "Community kits",
        description: "Turn on starter engagement or support features tuned for common server styles",
    },
    {
        kind: "security",
        id: "presets-security-title",
        title: "Security baselines",
        description: "Apply layered spam, link, and raid protection rules without changing channels or roles",
    },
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
                className="confirm-check"
                checked={confirmed}
                disabled={disabled}
                onChange={(event) => onConfirm(event.target.checked)}
            />
            {changeCount === 1 ? "Confirm the 1 change" : `Confirm the ${changeCount} changes`}
        </label>
    )
}

export function PresetSettings(props: ConfigSectionProps<"presets">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs }
    const [focusedGroup, setFocusedGroup] = useState<PresetPlan["kind"] | null>(null)
    const consumedFocusRef = useRef<PresetPlan["kind"] | null | undefined>(undefined)
    const confirmedTokenRef = useRef<Partial<Record<PresetName, string>>>({})
    useEffect(() => {
        if (consumedFocusRef.current === undefined) {
            let target: string | null = null
            try {
                target = window.sessionStorage.getItem("neonflux:preset-focus")
                if (target !== null) window.sessionStorage.removeItem("neonflux:preset-focus")
            } catch {}
            consumedFocusRef.current = target === "security" ? "security" : null
        }
        if (consumedFocusRef.current !== "security") return
        setFocusedGroup("security")
        const heading = document.getElementById("presets-security-title")
        if (typeof heading?.scrollIntoView === "function") {
            heading.scrollIntoView({ behavior: canAnimateUi() ? "smooth" : "auto", block: "start" })
        }
        const timer = window.setTimeout(() => setFocusedGroup(null), 1600)
        return () => window.clearTimeout(timer)
    }, [])
    const renderCard = (plan: PresetPlan, index: number) => {
        const changeCount = plan.changes.length
        const changeGroups = groupChangesByFamily(plan.changes)
        const kindLabel = plan.kind === "security" ? "security level" : "community"
        const meta = presetMeta[plan.name]
        const tier = meta.tier
        return (
            <article
                className={`preset-card${changeCount === 0 ? " is-matched" : ""}`}
                data-tone={meta.tone}
                style={{ "--i": index } as CSSProperties}
                key={plan.name}
            >
                <div className="preset-card-head">
                    <ArtEmblem src={meta.art} motion={meta.motion} size={58} />
                    <div className="preset-card-badges">
                        {plan.name === "balanced" && <span className="preset-rec-tag">Recommended</span>}
                        {changeCount === 0 ? (
                            <>
                                <span className="state-tag on" aria-hidden="true">
                                    Already matches
                                </span>
                                <span className="visually-hidden">{`${plan.name} (${kindLabel}): Already matches`}</span>
                            </>
                        ) : (
                            <span className="preset-count-tag">
                                {changeCount === 1 ? "1 change" : `${changeCount} changes`}
                            </span>
                        )}
                    </div>
                </div>
                <h4 className="preset-card-title">{presetTitles[plan.name] ?? plan.name}</h4>
                {tier && (
                    <div className="security-meter" aria-hidden="true">
                        {[1, 2, 3].map((step) => (
                            <span key={step} className={`security-notch${step <= tier ? " is-lit" : ""}`} />
                        ))}
                        <span className="security-meter-label">{meta.tierLabel}</span>
                    </div>
                )}
                <p className="preset-card-desc">{plan.description}</p>
                {changeCount > 0 ? (
                    <>
                        <div className="preset-families" aria-label={`Areas changed by ${plan.name}`}>
                            {changeGroups.map((group) => (
                                <span
                                    className="preset-family-chip"
                                    data-group={familyGroups[group.family]}
                                    key={group.family}
                                >
                                    {familyLabels[group.family]}
                                </span>
                            ))}
                        </div>
                        <details className="preset-diff">
                            <summary>{changeCount === 1 ? "Review 1 change" : `Review ${changeCount} changes`}</summary>
                            <div className="preset-diff-scroll">
                                {changeGroups.length > 1 ? (
                                    <div
                                        className="preset-diff-groups"
                                        role="group"
                                        aria-label={`Changes of ${plan.name}`}
                                    >
                                        {changeGroups.map((group) => (
                                            <div className="preset-diff-group" key={group.family}>
                                                <div className="preset-diff-group-label">
                                                    {familyLabels[group.family]}
                                                </div>
                                                <ul
                                                    className="preset-diff-list"
                                                    aria-label={`${familyLabels[group.family]} changes of ${plan.name}`}
                                                >
                                                    {group.changes.map((change) => (
                                                        <li
                                                            key={`${change.family}:${change.setting}`}
                                                        >{`${change.setting}: ${change.from} → ${change.to}`}</li>
                                                    ))}
                                                </ul>
                                            </div>
                                        ))}
                                    </div>
                                ) : (
                                    <ul className="preset-diff-list" aria-label={`Changes of ${plan.name}`}>
                                        {plan.changes.map((change) => (
                                            <li
                                                key={`${change.family}:${change.setting}`}
                                            >{`${change.setting}: ${change.from} → ${change.to}`}</li>
                                        ))}
                                    </ul>
                                )}
                            </div>
                        </details>
                        <div className="preset-actions">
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
                                            "These preset changes updated. Review and confirm again before applying",
                                        )
                                    return { type: "apply", name: plan.name, token: plan.token }
                                }}
                                fields={(values, edit, disabled) => (
                                    <PresetConfirmField
                                        token={plan.token}
                                        changeCount={changeCount}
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
                        </div>
                    </>
                ) : (
                    <p className="muted">This server already matches this preset</p>
                )}
            </article>
        )
    }
    return (
        <div className="role-section">
            <p className="muted">
                Owner or Admin only. Each preset applies only the listed changes without changing channels or roles, and
                asks for fresh confirmation if settings move first
            </p>
            {presetGroups.map((group) => {
                const plans = data.presets.filter((plan) => plan.kind === group.kind)
                if (!plans.length) return null
                return (
                    <section
                        className="preset-group"
                        data-focused={focusedGroup === group.kind ? "true" : undefined}
                        aria-labelledby={group.id}
                        key={group.kind}
                    >
                        <div className="overview-section-head">
                            <div>
                                <h3 id={group.id}>{group.title}</h3>
                                <p className="overview-section-sub">{group.description}</p>
                            </div>
                        </div>
                        <div className="preset-grid">{plans.map((plan, index) => renderCard(plan, index))}</div>
                    </section>
                )
            })}
        </div>
    )
}

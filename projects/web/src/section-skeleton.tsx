import type { ReactNode } from "react"
import type { SectionId } from "./dashboard-location"
import { LiveObject, NeonFluxMascot } from "./neonflux-art"

export type SectionSkeletonVariant =
    "form" | "table" | "cards" | "presets" | "analytics" | "structure" | "compact" | "list" | "messages"

const TABLE_SECTIONS = new Set<SectionId>(["audit", "private"])
const CARD_SECTIONS = new Set<SectionId>(["backup"])

/** Maps each dashboard section to the skeleton layout that matches its rendered structure */
export function sectionSkeletonVariant(section: SectionId): SectionSkeletonVariant {
    if (section === "presets") return "presets"
    if (section === "analytics") return "analytics"
    if (section === "structure") return "structure"
    if (section === "messages") return "messages"
    if (section === "recovery") return "list"
    if (section === "export") return "compact"
    if (TABLE_SECTIONS.has(section)) return "table"
    if (CARD_SECTIONS.has(section)) return "cards"
    return "form"
}

const FORM_FIELDS: ReadonlyArray<{ label: string; placeholder: string }> = [
    { label: "92px", placeholder: "58%" },
    { label: "116px", placeholder: "46%" },
    { label: "86px", placeholder: "68%" },
    { label: "124px", placeholder: "52%" },
]

const PRESET_GROUPS: ReadonlyArray<{
    title: string
    subtitle: string
    meter: boolean
    cards: ReadonlyArray<{ title: string; line1: string; line2: string; chips: readonly [string, string, string] }>
}> = [
    {
        title: "152px",
        subtitle: "min(370px, 78%)",
        meter: false,
        cards: [
            { title: "62%", line1: "94%", line2: "74%", chips: ["66px", "78px", "60px"] },
            { title: "56%", line1: "90%", line2: "68%", chips: ["58px", "84px", "68px"] },
            { title: "66%", line1: "92%", line2: "76%", chips: ["72px", "64px", "74px"] },
        ],
    },
    {
        title: "172px",
        subtitle: "min(400px, 82%)",
        meter: true,
        cards: [
            { title: "58%", line1: "92%", line2: "72%", chips: ["74px", "62px", "68px"] },
            { title: "64%", line1: "95%", line2: "70%", chips: ["80px", "66px", "58px"] },
            { title: "54%", line1: "88%", line2: "74%", chips: ["68px", "76px", "64px"] },
        ],
    },
]

const JOINS_BAR_HEIGHTS: readonly number[] = [36, 52, 28, 64, 48, 74, 42, 86, 58, 44, 68, 50, 78, 62]
const MESSAGES_BAR_HEIGHTS: readonly number[] = [42, 68, 54, 32, 76, 84, 60, 46, 72, 82, 50, 38, 66, 74]

const TOP_CHANNEL_ROWS: ReadonlyArray<{ name: string; fill: string; count: string }> = [
    { name: "108px", fill: "88%", count: "44px" },
    { name: "90px", fill: "66%", count: "40px" },
    { name: "124px", fill: "48%", count: "36px" },
    { name: "96px", fill: "31%", count: "34px" },
]

const TABLE_ROWS: ReadonlyArray<{
    time: string
    actor: string
    feature: string
    action: string
    detail: string
}> = [
    { time: "76px", actor: "84px", feature: "88px", action: "106px", detail: "86%" },
    { time: "72px", actor: "70px", feature: "76px", action: "118px", detail: "74%" },
    { time: "80px", actor: "92px", feature: "96px", action: "94px", detail: "90%" },
    { time: "74px", actor: "78px", feature: "82px", action: "112px", detail: "66%" },
    { time: "78px", actor: "66px", feature: "90px", action: "98px", detail: "82%" },
    { time: "70px", actor: "88px", feature: "74px", action: "122px", detail: "70%" },
]

const STRUCTURE_CATEGORIES: ReadonlyArray<{
    title: string
    channels: ReadonlyArray<{
        name: string
        selected?: boolean
        tag?: string
        thread?: string
    }>
}> = [
    {
        title: "96px",
        channels: [
            { name: "58%", selected: true },
            { name: "72%", thread: "54%" },
            { name: "48%", tag: "42px" },
            { name: "64%" },
        ],
    },
    {
        title: "112px",
        channels: [{ name: "66%" }, { name: "52%" }, { name: "74%", tag: "38px" }],
    },
]

const CARD_ITEMS: ReadonlyArray<{ title: string; line1: string; line2: string; status: string }> = [
    { title: "64%", line1: "92%", line2: "70%", status: "58px" },
    { title: "56%", line1: "88%", line2: "64%", status: "64px" },
    { title: "68%", line1: "94%", line2: "72%", status: "52px" },
]

const COMPACT_ROWS: ReadonlyArray<{ primary: string; secondary: string; pill: string }> = [
    { primary: "62%", secondary: "42%", pill: "64px" },
    { primary: "54%", secondary: "36%", pill: "56px" },
]

const LIST_ROWS: ReadonlyArray<{ primary: string; secondary: string; pill: string }> = [
    { primary: "68%", secondary: "48%", pill: "74px" },
    { primary: "58%", secondary: "40%", pill: "64px" },
    { primary: "74%", secondary: "52%", pill: "70px" },
    { primary: "52%", secondary: "36%", pill: "60px" },
]

const OVERVIEW_SKELETON_CARDS: ReadonlyArray<{ title: string; line1: string; line2: string; meta: string }> = [
    { title: "62%", line1: "92%", line2: "68%", meta: "76px" },
    { title: "70%", line1: "88%", line2: "62%", meta: "84px" },
    { title: "56%", line1: "94%", line2: "70%", meta: "70px" },
    { title: "66%", line1: "86%", line2: "64%", meta: "80px" },
    { title: "58%", line1: "90%", line2: "66%", meta: "74px" },
    { title: "68%", line1: "84%", line2: "58%", meta: "82px" },
]

function FormSkeletonBody() {
    return (
        <div className="skeleton-form">
            <div className="skeleton-panel-head">
                <span className="skeleton-bar skeleton-heading-bar" />
                <span className="skeleton-bar skeleton-subtitle-bar" />
            </div>
            <div className="skeleton-toggle-strip">
                <div className="skeleton-toggle-copy">
                    <span className="skeleton-bar" style={{ width: "148px", height: "13px" }} />
                    <span className="skeleton-bar" style={{ width: "min(260px, 74%)", height: "10px" }} />
                </div>
                <span className="skeleton-switch">
                    <span className="skeleton-switch-knob" />
                </span>
            </div>
            <div className="skeleton-form-grid">
                {FORM_FIELDS.map((field, index) => (
                    <div className="skeleton-field" key={index}>
                        <span className="skeleton-bar skeleton-field-label" style={{ width: field.label }} />
                        <div className="skeleton-well">
                            <span
                                className="skeleton-bar skeleton-well-placeholder"
                                style={{ width: field.placeholder }}
                            />
                        </div>
                    </div>
                ))}
            </div>
            <div className="skeleton-picker-field">
                <span className="skeleton-bar skeleton-field-label" style={{ width: "136px" }} />
                <div className="skeleton-well is-picker">
                    <span className="skeleton-pill skeleton-chip" style={{ width: "92px" }} />
                    <span className="skeleton-pill skeleton-chip" style={{ width: "108px" }} />
                    <span className="skeleton-bar skeleton-well-placeholder" style={{ width: "76px" }} />
                </div>
            </div>
            <div className="skeleton-form-footer">
                <span className="skeleton-bar skeleton-button" />
            </div>
        </div>
    )
}

function PresetsSkeletonBody() {
    return (
        <div className="skeleton-presets">
            <span className="skeleton-bar skeleton-presets-intro" />
            {PRESET_GROUPS.map((group, groupIndex) => (
                <section className="preset-group" key={groupIndex}>
                    <div className="overview-section-head">
                        <div>
                            <span className="skeleton-bar skeleton-group-title" style={{ width: group.title }} />
                            <span className="skeleton-bar skeleton-group-sub" style={{ width: group.subtitle }} />
                        </div>
                    </div>
                    <div className="preset-grid">
                        {group.cards.map((card, cardIndex) => (
                            <article className="preset-card is-skeleton" key={cardIndex}>
                                <div className="preset-card-head">
                                    <span className="skeleton-block skeleton-preset-emblem" />
                                    <div className="preset-card-badges">
                                        <span className="skeleton-pill" style={{ width: "76px" }} />
                                    </div>
                                </div>
                                <span className="skeleton-bar skeleton-preset-title" style={{ width: card.title }} />
                                {group.meter && (
                                    <div className="skeleton-security-meter">
                                        <span className="skeleton-bar skeleton-security-notch" />
                                        <span className="skeleton-bar skeleton-security-notch" />
                                        <span className="skeleton-bar skeleton-security-notch" />
                                        <span className="skeleton-bar" style={{ width: "62px", height: "10px" }} />
                                    </div>
                                )}
                                <div className="skeleton-text-lines">
                                    <span className="skeleton-bar" style={{ width: card.line1, height: "12px" }} />
                                    <span className="skeleton-bar" style={{ width: card.line2, height: "12px" }} />
                                </div>
                                <div className="preset-families">
                                    {card.chips.map((width, chipIndex) => (
                                        <span
                                            className="skeleton-pill skeleton-family-pill"
                                            style={{ width }}
                                            key={chipIndex}
                                        />
                                    ))}
                                </div>
                                <div className="preset-actions">
                                    <span className="skeleton-bar skeleton-preset-cta" />
                                </div>
                            </article>
                        ))}
                    </div>
                </section>
            ))}
        </div>
    )
}

function AnalyticsChartCard({
    titleWidth,
    subtitleWidth,
    heights,
    showLegend = false,
}: {
    titleWidth: string
    subtitleWidth: string
    heights: readonly number[]
    showLegend?: boolean
}) {
    return (
        <section className="panel skeleton-analytics-card">
            <div className="skeleton-panel-head">
                <span className="skeleton-bar skeleton-heading-bar" style={{ width: titleWidth }} />
                <span className="skeleton-bar skeleton-subtitle-bar" style={{ width: subtitleWidth }} />
            </div>
            {showLegend && (
                <div className="skeleton-chart-legend">
                    <span className="skeleton-chart-legend-item">
                        <span className="skeleton-block skeleton-swatch" />
                        <span className="skeleton-bar" style={{ width: "54px", height: "11px" }} />
                    </span>
                    <span className="skeleton-chart-legend-item">
                        <span className="skeleton-block skeleton-swatch" />
                        <span className="skeleton-bar" style={{ width: "58px", height: "11px" }} />
                    </span>
                </div>
            )}
            <div className="skeleton-chart">
                <div className="skeleton-chart-bars">
                    {heights.map((pct, index) => (
                        <span className="skeleton-bar skeleton-chart-col" style={{ height: `${pct}%` }} key={index} />
                    ))}
                </div>
            </div>
        </section>
    )
}

function AnalyticsSkeletonBody() {
    return (
        <div className="skeleton-analytics">
            <section className="panel skeleton-analytics-toggle">
                <div className="skeleton-panel-head">
                    <span className="skeleton-bar skeleton-heading-bar" style={{ width: "118px" }} />
                    <span className="skeleton-bar skeleton-subtitle-bar" style={{ width: "min(440px, 84%)" }} />
                </div>
                <div className="skeleton-checkbox-row">
                    <span className="skeleton-block skeleton-checkbox" />
                    <span className="skeleton-bar" style={{ width: "162px", height: "13px" }} />
                </div>
                <span className="skeleton-bar" style={{ width: "min(390px, 76%)", height: "11px" }} />
            </section>
            <AnalyticsChartCard
                titleWidth="152px"
                subtitleWidth="min(310px, 72%)"
                heights={JOINS_BAR_HEIGHTS}
                showLegend
            />
            <AnalyticsChartCard titleWidth="112px" subtitleWidth="min(350px, 78%)" heights={MESSAGES_BAR_HEIGHTS} />
            <section className="panel skeleton-analytics-top">
                <div className="panel-heading">
                    <span className="skeleton-bar skeleton-heading-bar" style={{ width: "132px" }} />
                    <div className="skeleton-segmented">
                        <span className="skeleton-pill skeleton-seg-pill" style={{ width: "56px" }} />
                        <span className="skeleton-pill skeleton-seg-pill" style={{ width: "64px" }} />
                        <span className="skeleton-pill skeleton-seg-pill" style={{ width: "60px" }} />
                    </div>
                </div>
                <div className="skeleton-ranked-list">
                    {TOP_CHANNEL_ROWS.map((row, index) => (
                        <div className="skeleton-ranked-row" key={index}>
                            <span className="skeleton-bar" style={{ width: row.name, height: "12px" }} />
                            <span className="skeleton-ranked-track">
                                <span className="skeleton-bar skeleton-ranked-fill" style={{ width: row.fill }} />
                            </span>
                            <span className="skeleton-pill skeleton-ranked-count" style={{ width: row.count }} />
                        </div>
                    ))}
                </div>
            </section>
        </div>
    )
}

function TableSkeletonBody({ inline }: { inline: boolean }) {
    return (
        <div className="skeleton-table-wrap">
            {!inline && (
                <div className="skeleton-table-toolbar">
                    <div className="skeleton-well skeleton-table-search">
                        <span className="skeleton-bar skeleton-well-placeholder" style={{ width: "58%" }} />
                    </div>
                    <div className="skeleton-table-chips">
                        <span className="skeleton-pill skeleton-filter-pill" style={{ width: "74px" }} />
                        <span className="skeleton-pill skeleton-filter-pill" style={{ width: "86px" }} />
                        <span className="skeleton-pill skeleton-filter-pill" style={{ width: "68px" }} />
                    </div>
                    <span className="skeleton-pill skeleton-table-action" />
                </div>
            )}
            <div className="skeleton-table">
                <div className="skeleton-table-head">
                    <span className="skeleton-bar" style={{ width: "64px", height: "10px" }} />
                    <span className="skeleton-bar" style={{ width: "82px", height: "10px" }} />
                    <span className="skeleton-bar" style={{ width: "74px", height: "10px" }} />
                    <span className="skeleton-bar" style={{ width: "88px", height: "10px" }} />
                    <span className="skeleton-bar" style={{ width: "120px", height: "10px" }} />
                </div>
                {TABLE_ROWS.map((row, index) => (
                    <div className="skeleton-table-row" key={index}>
                        <span className="skeleton-pill skeleton-table-time" style={{ width: row.time }} />
                        <span className="skeleton-table-actor">
                            <span className="skeleton-circle skeleton-table-avatar" />
                            <span className="skeleton-bar" style={{ width: row.actor, height: "12px" }} />
                        </span>
                        <span className="skeleton-pill skeleton-table-badge" style={{ width: row.feature }} />
                        <span className="skeleton-bar skeleton-table-title" style={{ width: row.action }} />
                        <span className="skeleton-bar skeleton-table-detail" style={{ width: row.detail }} />
                    </div>
                ))}
            </div>
        </div>
    )
}

function StructureSkeletonBody({ inline }: { inline: boolean }) {
    return (
        <div className="skeleton-structure">
            {!inline && (
                <div className="skeleton-structure-toolbar">
                    <div className="skeleton-structure-meta">
                        <span className="skeleton-bar" style={{ width: "176px", height: "13px" }} />
                        <span className="skeleton-pill" style={{ width: "72px", height: "20px" }} />
                    </div>
                    <div className="skeleton-structure-actions">
                        <span className="skeleton-pill skeleton-structure-btn" style={{ width: "96px" }} />
                        <span className="skeleton-pill skeleton-structure-btn" style={{ width: "112px" }} />
                    </div>
                </div>
            )}
            <div className="skeleton-structure-workbench">
                <div className="skeleton-structure-sidebar">
                    <div className="skeleton-well is-compact">
                        <span className="skeleton-block skeleton-structure-glyph" />
                        <span className="skeleton-bar skeleton-well-placeholder" style={{ width: "56%" }} />
                    </div>
                    {STRUCTURE_CATEGORIES.map((category, categoryIndex) => (
                        <div className="skeleton-structure-category" key={categoryIndex}>
                            <div className="skeleton-structure-cat-head">
                                <span className="skeleton-block skeleton-structure-chevron" />
                                <span className="skeleton-bar" style={{ width: category.title, height: "10px" }} />
                                <span className="skeleton-pill skeleton-structure-count" />
                            </div>
                            <div className="skeleton-structure-channels">
                                {category.channels.map((channel, channelIndex) => (
                                    <div className="skeleton-structure-branch" key={channelIndex}>
                                        <div
                                            className={`skeleton-structure-channel${channel.selected ? " is-selected" : ""}`}
                                        >
                                            <span className="skeleton-block skeleton-structure-glyph" />
                                            <span
                                                className="skeleton-bar skeleton-structure-channel-name"
                                                style={{ width: channel.name }}
                                            />
                                            {channel.tag && (
                                                <span
                                                    className="skeleton-pill skeleton-structure-tag"
                                                    style={{ width: channel.tag }}
                                                />
                                            )}
                                        </div>
                                        {channel.thread && (
                                            <div className="skeleton-structure-thread">
                                                <span className="skeleton-structure-thread-elbow" />
                                                <span className="skeleton-block skeleton-structure-thread-glyph" />
                                                <span
                                                    className="skeleton-bar"
                                                    style={{ width: channel.thread, height: "10px" }}
                                                />
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>
                    ))}
                </div>
                <section className="panel skeleton-structure-inspector">
                    <div className="skeleton-structure-inspector-head">
                        <span className="skeleton-block skeleton-inspector-icon" />
                        <div className="skeleton-structure-inspector-title">
                            <span className="skeleton-bar" style={{ width: "148px", height: "16px" }} />
                            <span className="skeleton-bar" style={{ width: "104px", height: "11px" }} />
                        </div>
                        <span className="skeleton-pill" style={{ width: "64px" }} />
                    </div>
                    <div className="skeleton-field">
                        <span className="skeleton-bar skeleton-field-label" style={{ width: "96px" }} />
                        <div className="skeleton-well">
                            <span className="skeleton-bar skeleton-well-placeholder" style={{ width: "58%" }} />
                        </div>
                    </div>
                    <div className="skeleton-field">
                        <span className="skeleton-bar skeleton-field-label" style={{ width: "78px" }} />
                        <div className="skeleton-well is-select">
                            <span className="skeleton-bar skeleton-well-placeholder" style={{ width: "48%" }} />
                            <span className="skeleton-block skeleton-structure-chevron" />
                        </div>
                    </div>
                    <div className="skeleton-structure-order">
                        <span className="skeleton-pill skeleton-structure-btn" style={{ width: "78px" }} />
                        <span className="skeleton-pill skeleton-structure-btn" style={{ width: "86px" }} />
                        <span className="skeleton-bar" style={{ width: "112px", height: "11px" }} />
                    </div>
                    <div className="skeleton-structure-footer">
                        <span className="skeleton-pill" style={{ width: "108px" }} />
                        <span className="skeleton-bar skeleton-button" style={{ marginTop: 0 }} />
                    </div>
                </section>
            </div>
        </div>
    )
}

function CardsSkeletonBody() {
    return (
        <div className="skeleton-cards-grid">
            {CARD_ITEMS.map((card, index) => (
                <div className="skeleton-card-item" key={index}>
                    <div className="skeleton-card-head">
                        <span className="skeleton-block skeleton-card-icon" />
                        <span className="skeleton-card-title-wrap">
                            <span className="skeleton-bar" style={{ width: card.title, height: "15px" }} />
                        </span>
                        <span className="skeleton-pill" style={{ width: card.status }} />
                    </div>
                    <div className="skeleton-text-lines">
                        <span className="skeleton-bar" style={{ width: card.line1, height: "12px" }} />
                        <span className="skeleton-bar" style={{ width: card.line2, height: "12px" }} />
                    </div>
                    <div className="skeleton-card-foot">
                        <span className="skeleton-bar skeleton-card-btn" />
                    </div>
                </div>
            ))}
        </div>
    )
}

function CompactSkeletonBody() {
    return (
        <div className="skeleton-compact-list">
            {COMPACT_ROWS.map((row, index) => (
                <div className="skeleton-compact-row" key={index}>
                    <span className="skeleton-circle skeleton-compact-icon" />
                    <div className="skeleton-compact-copy">
                        <span className="skeleton-bar" style={{ width: row.primary, height: "12px" }} />
                        <span className="skeleton-bar" style={{ width: row.secondary, height: "10px" }} />
                    </div>
                    <span className="skeleton-pill" style={{ width: row.pill }} />
                </div>
            ))}
        </div>
    )
}

function ListSkeletonBody({ inline }: { inline: boolean }) {
    return (
        <div className="skeleton-form">
            {!inline && (
                <div className="skeleton-panel-head">
                    <span className="skeleton-bar skeleton-heading-bar" />
                    <span className="skeleton-bar skeleton-subtitle-bar" />
                </div>
            )}
            <div className="skeleton-compact-list">
                {LIST_ROWS.map((row, index) => (
                    <div className="skeleton-compact-row" key={index}>
                        <span className="skeleton-circle skeleton-compact-icon" />
                        <div className="skeleton-compact-copy">
                            <span className="skeleton-bar" style={{ width: row.primary, height: "12px" }} />
                            <span className="skeleton-bar" style={{ width: row.secondary, height: "10px" }} />
                        </div>
                        <span className="skeleton-pill" style={{ width: row.pill }} />
                    </div>
                ))}
            </div>
        </div>
    )
}

function MessagesSkeletonBody() {
    return (
        <div className="role-section">
            <section className="panel">
                <div className="skeleton-form">
                    <div className="skeleton-panel-head">
                        <span className="skeleton-bar skeleton-heading-bar" style={{ width: "152px" }} />
                        <span className="skeleton-bar skeleton-subtitle-bar" style={{ width: "min(280px, 76%)" }} />
                    </div>
                    <div className="skeleton-picker-field">
                        <span className="skeleton-bar skeleton-field-label" style={{ width: "126px" }} />
                        <div className="skeleton-well">
                            <span className="skeleton-bar skeleton-well-placeholder" style={{ width: "48%" }} />
                        </div>
                    </div>
                    <div className="skeleton-field">
                        <span className="skeleton-bar skeleton-field-label" style={{ width: "96px" }} />
                        <div className="skeleton-well" style={{ minHeight: "108px", alignItems: "flex-start" }}>
                            <span className="skeleton-bar skeleton-well-placeholder" style={{ width: "62%" }} />
                        </div>
                    </div>
                    <div className="skeleton-form-footer">
                        <span className="skeleton-bar skeleton-button" />
                    </div>
                </div>
            </section>
            <section className="panel">
                <div className="skeleton-form">
                    <div className="skeleton-panel-head">
                        <span className="skeleton-bar skeleton-heading-bar" style={{ width: "144px" }} />
                    </div>
                    <CompactSkeletonBody />
                </div>
            </section>
        </div>
    )
}

/** Accessible, layout-accurate loading skeleton matching each dashboard section's real geometry */
export function SectionSkeleton({
    label = "Loading…",
    variant = "form",
    inline = false,
}: {
    label?: string | undefined
    variant?: SectionSkeletonVariant | undefined
    /** Renders inside an existing panel without adding a nested .panel wrapper */
    inline?: boolean | undefined
}) {
    const content = (
        <>
            <p role="status" aria-live="polite" className="visually-hidden">
                {label}
            </p>
            <div className={`loading-skeleton section-skeleton-body is-${variant}`} aria-hidden="true">
                {variant === "form" && <FormSkeletonBody />}
                {variant === "presets" && <PresetsSkeletonBody />}
                {variant === "analytics" && <AnalyticsSkeletonBody />}
                {variant === "table" && <TableSkeletonBody inline={inline} />}
                {variant === "structure" && <StructureSkeletonBody inline={inline} />}
                {variant === "cards" && <CardsSkeletonBody />}
                {variant === "compact" && <CompactSkeletonBody />}
                {variant === "list" && <ListSkeletonBody inline={inline} />}
                {variant === "messages" && <MessagesSkeletonBody />}
            </div>
        </>
    )
    if (inline) {
        return (
            <div className={`section-skeleton is-${variant} is-inline`} aria-busy="true">
                {content}
            </div>
        )
    }
    if (variant === "presets" || variant === "analytics" || variant === "structure" || variant === "messages") {
        return (
            <div className={`section-skeleton is-${variant}`} aria-busy="true">
                {content}
            </div>
        )
    }
    return (
        <section className={`panel loading-panel section-skeleton is-${variant}`} aria-busy="true">
            {content}
        </section>
    )
}

/** Shimmering 6-card feature grid shown below the Overview command stage while overview data loads */
export function OverviewGridSkeleton() {
    return (
        <section className="overview-section overview-skeleton-section" aria-hidden="true">
            <div className="overview-section-head">
                <div>
                    <span className="skeleton-bar overview-skeleton-heading" />
                    <span className="skeleton-bar overview-skeleton-sub" />
                </div>
                <span className="skeleton-bar overview-skeleton-link" />
            </div>
            <ul className="feature-grid active-switchboard-grid">
                {OVERVIEW_SKELETON_CARDS.map((card, index) => (
                    <li key={index}>
                        <div className="feature-card is-skeleton">
                            <div className="feature-card-top">
                                <span className="skeleton-block overview-skeleton-icon" />
                                <span className="overview-skeleton-title-wrap">
                                    <span
                                        className="skeleton-bar overview-skeleton-title"
                                        style={{ width: card.title }}
                                    />
                                </span>
                                <span className="skeleton-pill overview-skeleton-tag" />
                            </div>
                            <div className="overview-skeleton-desc">
                                <span className="skeleton-bar" style={{ width: card.line1, height: "12px" }} />
                                <span className="skeleton-bar" style={{ width: card.line2, height: "12px" }} />
                            </div>
                            <div className="feature-card-foot">
                                <span className="skeleton-bar overview-skeleton-meta" style={{ width: card.meta }} />
                                <span className="skeleton-bar overview-skeleton-action" />
                            </div>
                        </div>
                    </li>
                ))}
            </ul>
        </section>
    )
}

/** Deterministic permission check dock skeleton matching the live PermissionCheck strip */
export function PermissionCheckSkeleton({
    statusText = "Loading permission status…",
}: {
    statusText?: string | undefined
} = {}) {
    return (
        <section className="health-strip" aria-labelledby="permission-check-title">
            <div className="health-strip-row">
                <div className="health-strip-main">
                    <LiveObject name="testing-flask" size={32} className="health-art" />
                    <h3 id="permission-check-title">Permission check</h3>
                    <p className="health-summary is-skeleton" role="status">
                        <span className="skeleton-bar health-summary-bar" aria-hidden="true" />
                        <span className="visually-hidden">{statusText}</span>
                    </p>
                </div>
                <div className="health-strip-actions">
                    <button type="button" className="ghost-action health-check-btn" data-connecting="true" disabled>
                        <svg
                            className="inline-refresh-icon"
                            viewBox="0 0 16 16"
                            width="13"
                            height="13"
                            fill="none"
                            aria-hidden="true"
                        >
                            <path
                                d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5V6H10"
                                stroke="currentColor"
                                strokeWidth="1.7"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                            />
                        </svg>
                        <span>Check again</span>
                    </button>
                </div>
            </div>
        </section>
    )
}

/** Deterministic SSR + client Overview loading shell combining command stage, permission dock, and feature grid */
export function OverviewLoadingShell({
    dock,
    subtitleText = "Loading setup progress…",
}: {
    dock?: ReactNode
    subtitleText?: string | undefined
} = {}) {
    return (
        <>
            <section className="command-stage" aria-labelledby="overview-title" aria-busy="true">
                <div className="command-stage-main">
                    <div className="command-stage-copy">
                        <div className="command-stage-kicker">
                            <span className="skeleton-bar stage-eyebrow-skeleton" aria-hidden="true" />
                        </div>
                        <h2 id="overview-title" className="overview-title">
                            Overview
                        </h2>
                        <p className="overview-subtitle is-skeleton" role="status">
                            <span className="skeleton-bar overview-subtitle-bar" aria-hidden="true" />
                            <span className="visually-hidden">{subtitleText}</span>
                        </p>
                        <div className="command-stage-actions">
                            <div className="command-stage-actions-skeleton" aria-hidden="true">
                                <span className="skeleton-bar command-cta-skeleton" />
                                <span className="skeleton-bar command-cta-skeleton is-secondary" />
                            </div>
                        </div>
                    </div>
                    <div className="bench-stage-right">
                        <div className="bench-telemetry is-loading" aria-hidden="true">
                            <div className="bench-metrics">
                                <div className="bench-metric">
                                    <span className="skeleton-bar bench-metric-skeleton" />
                                    <span className="bench-metric-label">Running</span>
                                </div>
                                <div className="bench-metric">
                                    <span className="skeleton-bar bench-metric-skeleton" />
                                    <span className="bench-metric-label">Need setup</span>
                                </div>
                                <div className="bench-metric">
                                    <span className="skeleton-bar bench-metric-skeleton" />
                                    <span className="bench-metric-label">Available</span>
                                </div>
                            </div>
                            <div className="bench-rail">
                                <span className="skeleton-bar bench-rail-skeleton" />
                            </div>
                        </div>
                        <NeonFluxMascot size="compact" />
                    </div>
                </div>
                <progress className="visually-hidden" max={1} value={0} aria-label="Features on">
                    Loading
                </progress>
                <div className="command-stage-dock">{dock ?? <PermissionCheckSkeleton />}</div>
            </section>
            <OverviewGridSkeleton />
        </>
    )
}

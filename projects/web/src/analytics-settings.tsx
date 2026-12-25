import type { ConvexReactClient } from "convex/react"
import {
    useEffect,
    useImperativeHandle,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type CSSProperties,
    type PointerEvent as ReactPointerEvent,
    type ReactNode,
    type Ref,
    type RefObject,
} from "react"
import type { DashboardAnalyticsSnapshot, DashboardCatalog } from "@neonflux/backend/dashboard-contracts"
import { dashboardApi, sessionIdentity } from "./dashboard-api"
import { useLiveQuery } from "./live-query"
import { useAnimatedMount } from "./neonflux-art"
import { Empty } from "./page-parts"
import { SearchPicker } from "./search-picker"
import { SectionSkeleton } from "./section-skeleton"
import { SettingsForm } from "./settings-form"

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect

function clampTipX(rawX: number, containerWidth: number, tipWidth: number): number {
    const halfW = tipWidth > 0 ? tipWidth / 2 : 10
    const minX = halfW + 6
    const maxX = containerWidth - halfW - 6
    if (minX >= maxX) return containerWidth / 2
    return Math.max(minX, Math.min(maxX, rawX))
}

interface ChartTooltipHandle {
    show: (label: string, rawX: number, y: number, containerWidth: number) => void
    hide: () => void
}

function ChartTooltip({ ref }: { ref: Ref<ChartTooltipHandle> }) {
    const [open, setOpen] = useState(false)
    const presence = useAnimatedMount(open, 140)
    const nodeRef = useRef<HTMLDivElement>(null)
    const stateRef = useRef({ label: "", rawX: 0, x: 0, y: 0, containerWidth: 0 })
    const widthCacheRef = useRef<{ label: string; width: number }>({ label: "", width: 0 })

    useImperativeHandle(
        ref,
        () => ({
            show(label: string, rawX: number, y: number, containerWidth: number) {
                const node = nodeRef.current
                let tipWidth = widthCacheRef.current.label === label ? widthCacheRef.current.width : 0
                if (node) {
                    if (node.textContent !== label) {
                        node.textContent = label
                        tipWidth = 0
                    }
                    if (tipWidth === 0) {
                        tipWidth = node.offsetWidth || node.getBoundingClientRect().width
                        widthCacheRef.current = { label, width: tipWidth }
                    }
                }
                const x = clampTipX(rawX, containerWidth, tipWidth)
                stateRef.current = { label, rawX, x, y, containerWidth }
                if (node) {
                    node.style.setProperty("--tip-x", `${x}px`)
                    node.style.setProperty("--tip-y", `${y}px`)
                }
                setOpen(true)
            },
            hide() {
                setOpen(false)
            },
        }),
        [],
    )

    useIsomorphicLayoutEffect(() => {
        if (!presence.mounted) return
        const node = nodeRef.current
        if (!node) return
        const { label, rawX, containerWidth } = stateRef.current
        const tipWidth = node.offsetWidth || node.getBoundingClientRect().width
        if (tipWidth <= 0) return
        widthCacheRef.current = { label, width: tipWidth }
        const clampedX = clampTipX(rawX, containerWidth, tipWidth)
        if (clampedX !== stateRef.current.x) {
            stateRef.current.x = clampedX
            node.style.setProperty("--tip-x", `${clampedX}px`)
        }
    }, [presence.mounted])

    if (!presence.mounted) return null
    const { label, x, y } = stateRef.current
    return (
        <div
            ref={nodeRef}
            className="chart-tooltip"
            data-state={presence.state}
            aria-hidden="true"
            style={{ "--tip-x": `${x}px`, "--tip-y": `${y}px` } as CSSProperties}
            onTransitionEnd={presence.onTransitionEnd}
        >
            {label}
        </div>
    )
}

function useChartTooltip() {
    const wrapRef = useRef<HTMLDivElement>(null)
    const tipRef = useRef<ChartTooltipHandle>(null)
    const rectRef = useRef<DOMRect | null>(null)
    const position = (label: string, event: ReactPointerEvent<SVGGElement | SVGRectElement>, rect: DOMRect | null) => {
        if (!rect || rect.width <= 0 || rect.height <= 0) return
        const rawX = event.clientX - rect.left
        const y = Math.max(8, event.clientY - rect.top)
        tipRef.current?.show(label, rawX, y, rect.width)
    }
    const enter = (label: string, event: ReactPointerEvent<SVGGElement | SVGRectElement>) => {
        const wrap = wrapRef.current
        if (!wrap) return
        const rect = wrap.getBoundingClientRect()
        rectRef.current = rect
        position(label, event, rect)
    }
    const move = (label: string, event: ReactPointerEvent<SVGGElement | SVGRectElement>) => {
        position(label, event, rectRef.current)
    }
    const hide = () => {
        rectRef.current = null
        tipRef.current?.hide()
    }
    return { wrapRef, tipRef, enter, move, hide }
}

const DAY_MS = 86_400_000,
    HOUR_MS = 3_600_000
const formatDay = (day: number) =>
    new Date(day).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })
const formatCount = (value: number) => value.toLocaleString("en-US")
const formatAverage = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 1 })
const counted = (value: number, word: string) => `${formatCount(value)} ${value === 1 ? word : `${word}s`}`
const signed = (value: number) => (value > 0 ? "+" : value < 0 ? "−" : "") + formatCount(Math.abs(value))
// Rounds an axis top up to a clean number just above the highest value
function niceMax(value: number) {
    if (value <= 1) return 1
    const power = 10 ** Math.floor(Math.log10(value)),
        step = [1, 2, 3, 4, 5, 6, 8, 10].find((step) => step * power >= value)!
    return step * power
}
// A bar square at its baseline with a 4px rounded data end, growing up or down
function barPath(x: number, base: number, length: number, width: number, up: boolean) {
    const r = Math.min(4, length, width / 2),
        end = up ? base - length : base + length,
        inward = up ? r : -r
    return `M${x},${base}V${end + inward}Q${x},${end} ${x + r},${end}H${x + width - r}Q${x + width},${end} ${x + width},${end + inward}V${base}Z`
}

const PLOT_LEFT = 44,
    AXIS_HEIGHT = 28
/** A chart is drawn as wide as its place, so its words keep their size on a phone */
function usePlotWidth(ref: RefObject<HTMLElement | null>) {
    const [width, setWidth] = useState(600)
    useIsomorphicLayoutEffect(() => {
        const node = ref.current
        if (!node) return
        const measure = () => {
            if (node.clientWidth > 0) setWidth(node.clientWidth)
        }
        measure()
        if (typeof ResizeObserver === "undefined") return
        const observer = new ResizeObserver(measure)
        observer.observe(node)
        return () => observer.disconnect()
    }, [ref])
    return width
}
const stagger = (index: number) => ({ "--i": index }) as CSSProperties

function MemberChart({ days }: { days: DashboardAnalyticsSnapshot["members"] }) {
    const { wrapRef, tipRef, enter, move, hide } = useChartTooltip()
    const width = usePlotWidth(wrapRef)
    // Joins and leaves share one scale, and each side is only as tall as it needs
    const height = 250,
        top = niceMax(Math.max(...days.map((day) => day.joins))),
        bottom = niceMax(Math.max(...days.map((day) => day.leaves))),
        unit = (height - 20) / (top + bottom),
        middle = 10 + top * unit
    const band = (width - PLOT_LEFT) / days.length,
        bar = Math.min(18, Math.max(3, band - 4))
    const joins = days.reduce((sum, day) => sum + day.joins, 0),
        leaves = days.reduce((sum, day) => sum + day.leaves, 0)
    return (
        <figure className="chart-figure">
            <figcaption className="chart-legend">
                <strong>The last 30 days</strong>
                <span>
                    <i className="swatch joins" />
                    {formatCount(joins)} joined
                </span>
                <span>
                    <i className="swatch leaves" />
                    {formatCount(leaves)} left
                </span>
            </figcaption>
            <div className="chart-wrap" ref={wrapRef}>
                <svg
                    className="chart"
                    viewBox={`0 0 ${width} ${height + AXIS_HEIGHT}`}
                    role="img"
                    aria-label={`Members who joined or left on each of the last 30 days. ${joins} joined and ${leaves} left`}
                    onPointerLeave={hide}
                >
                    {(
                        [
                            [10, top],
                            // A thin side has no room for its number next to the zero
                            ...(bottom * unit > 24 ? [[height - 10, bottom] as const] : []),
                        ] as const
                    ).map(([y, value]) => (
                        <g key={y}>
                            <line className="chart-grid" x1={PLOT_LEFT} x2={width} y1={y} y2={y} />
                            <text className="chart-axis" x={PLOT_LEFT - 10} y={y + 5} textAnchor="end">
                                {formatCount(value)}
                            </text>
                        </g>
                    ))}
                    <text className="chart-axis" x={PLOT_LEFT - 10} y={middle + 5} textAnchor="end">
                        0
                    </text>
                    {days.map((day, index) => {
                        const x = PLOT_LEFT + index * band + (band - bar) / 2
                        const label = `${formatDay(day.day)}: ${formatCount(day.joins)} joined, ${formatCount(day.leaves)} left`
                        return (
                            <g
                                key={day.day}
                                className="chart-col"
                                style={stagger(index)}
                                onPointerEnter={(event) => enter(label, event)}
                                onPointerMove={(event) => move(label, event)}
                                onPointerLeave={hide}
                            >
                                {day.joins > 0 && (
                                    <path
                                        className="bar joins"
                                        style={stagger(index)}
                                        d={barPath(x, middle - 1, day.joins * unit - 1, bar, true)}
                                    />
                                )}
                                {day.leaves > 0 && (
                                    <path
                                        className="bar leaves"
                                        style={stagger(index)}
                                        d={barPath(x, middle + 1, day.leaves * unit - 1, bar, false)}
                                    />
                                )}
                                <rect
                                    className="chart-hit"
                                    x={PLOT_LEFT + index * band}
                                    y={0}
                                    width={band}
                                    height={height}
                                    aria-label={label}
                                />
                            </g>
                        )
                    })}
                    <line className="chart-baseline" x1={PLOT_LEFT} x2={width} y1={middle} y2={middle} />
                    <DayTicks days={days.map((day) => day.day)} width={width} y={height + 22} />
                </svg>
                <ChartTooltip ref={tipRef} />
            </div>
        </figure>
    )
}

/** The first day, the last, and one between them */
function DayTicks({ days, width, y }: { days: number[]; width: number; y: number }) {
    const between = Math.floor(days.length / 2),
        band = (width - PLOT_LEFT) / days.length
    return (
        <>
            <text className="chart-axis" x={PLOT_LEFT} y={y}>
                {formatDay(days[0]!)}
            </text>
            <text className="chart-axis" x={PLOT_LEFT + (between + 0.5) * band} y={y} textAnchor="middle">
                {formatDay(days[between]!)}
            </text>
            <text className="chart-axis" x={width} y={y} textAnchor="end">
                {days.at(-1)! + DAY_MS > Date.now() ? "Today" : formatDay(days.at(-1)!)}
            </text>
        </>
    )
}

/** Messages as one row of bars, such as one for each day or for each hour */
function MessageBars({
    name,
    height,
    bars,
    ticks,
}: {
    name: string
    height: number
    bars: ReadonlyArray<{ key: number; label: string; count: number }>
    ticks: (width: number, y: number) => ReactNode
}) {
    const { wrapRef, tipRef, enter, move, hide } = useChartTooltip()
    const width = usePlotWidth(wrapRef)
    const base = height - 2,
        reach = base - 10,
        top = niceMax(Math.max(...bars.map((bar) => bar.count)))
    const band = (width - PLOT_LEFT) / bars.length,
        thick = Math.min(22, Math.max(3, band - 4))
    const lines = [top, ...(Number.isInteger(top / 2) ? [top / 2] : [])]
    return (
        <div className="chart-wrap" ref={wrapRef}>
            <svg
                className="chart"
                viewBox={`0 0 ${width} ${height + AXIS_HEIGHT}`}
                role="img"
                aria-label={name}
                onPointerLeave={hide}
            >
                {[...lines, 0].map((value) => {
                    const y = base - (value / top) * reach
                    return (
                        <g key={value}>
                            {value > 0 && <line className="chart-grid" x1={PLOT_LEFT} x2={width} y1={y} y2={y} />}
                            <text className="chart-axis" x={PLOT_LEFT - 10} y={y + 5} textAnchor="end">
                                {formatCount(value)}
                            </text>
                        </g>
                    )
                })}
                {bars.map((bar, index) => (
                    <g
                        key={bar.key}
                        className="chart-col"
                        style={stagger(index)}
                        onPointerEnter={(event) => enter(bar.label, event)}
                        onPointerMove={(event) => move(bar.label, event)}
                        onPointerLeave={hide}
                    >
                        {bar.count > 0 && (
                            <path
                                className="bar messages"
                                style={stagger(index)}
                                d={barPath(
                                    PLOT_LEFT + index * band + (band - thick) / 2,
                                    base,
                                    (bar.count / top) * reach,
                                    thick,
                                    true,
                                )}
                            />
                        )}
                        <rect
                            className="chart-hit"
                            x={PLOT_LEFT + index * band}
                            y={0}
                            width={band}
                            height={height}
                            aria-label={bar.label}
                        />
                    </g>
                ))}
                <line className="chart-baseline" x1={PLOT_LEFT} x2={width} y1={base} y2={base} />
                {ticks(width, height + 22)}
            </svg>
            <ChartTooltip ref={tipRef} />
        </div>
    )
}

const HOURS = Array.from({ length: 24 }, (_, hour) => hour)
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
// One amber hue in five steps from dim to bright, checked against the sheet. Hours without messages use the empty cell color
const HEAT = ["#7a5522", "#9c6d2a", "#c28a38", "#e4ab55", "#ffdca0"]
type HourDays = DashboardAnalyticsSnapshot["hours"]

/** The counted hours sorted into the weekdays and hours of the viewer's own time zone. The counts come as UTC hours */
function localWeek(days: HourDays) {
    const sums = WEEKDAYS.map(() => HOURS.map(() => 0)),
        times = WEEKDAYS.map(() => HOURS.map(() => 0))
    for (const { day, counts } of days)
        counts.forEach((count, hour) => {
            const at = new Date(day + hour * HOUR_MS),
                weekday = (at.getDay() + 6) % 7
            sums[weekday]![at.getHours()]! += count
            times[weekday]![at.getHours()]!++
        })
    // Each cell is the average of its weekday and hour, so a weekday that occurs five times is not counted heavier
    const grid = sums.map((row, weekday) => row.map((sum, hour) => (sum ? sum / times[weekday]![hour]! : 0)))
    // Some time zones sit half an hour off the UTC hours
    const minutes = days.length ? new Date(days[0]!.day).getMinutes() : 0
    return {
        times,
        grid,
        totals: HOURS.map((hour) => sums.reduce((sum, row) => sum + row[hour]!, 0)),
        clock: (hour: number, short = false) =>
            new Date(2026, 0, 1, hour, minutes).toLocaleTimeString(
                undefined,
                short && !minutes ? { hour: "numeric" } : { hour: "numeric", minute: "2-digit" },
            ),
        busiest: grid
            .flatMap((row, weekday) => row.map((value, hour) => ({ weekday, hour, value })))
            .reduce((best, cell) => (cell.value > best.value ? cell : best)),
    }
}
type LocalWeek = ReturnType<typeof localWeek>
function HourTicks({ week, width, y }: { week: LocalWeek; width: number; y: number }) {
    const band = (width - PLOT_LEFT) / 24
    return [0, 6, 12, 18].map((hour) => (
        <text key={hour} className="chart-axis" x={PLOT_LEFT + hour * band} y={y}>
            {week.clock(hour, true)}
        </text>
    ))
}

function WeekChart({ week }: { week: LocalWeek }) {
    const { wrapRef, tipRef, enter, move, hide } = useChartTooltip()
    const width = usePlotWidth(wrapRef)
    const { grid, times, busiest, clock } = week
    const step = (value: number) =>
        value > 0
            ? HEAT[Math.min(HEAT.length - 1, Math.ceil((value / busiest.value) * HEAT.length) - 1)]!
            : "var(--sheet-3)"
    const describe = (weekday: number, hour: number) => {
        const value = grid[weekday]![hour]!,
            often = times[weekday]![hour]!
        return `${WEEKDAYS[weekday]} ${clock(hour)}: ${often > 1 ? `${formatAverage(value)} messages on average` : counted(value, "message")}`
    }
    const row = 26,
        height = row * WEEKDAYS.length,
        band = (width - PLOT_LEFT) / 24
    return (
        <div className="chart-wrap" ref={wrapRef}>
            <svg
                className="chart"
                viewBox={`0 0 ${width} ${height + AXIS_HEIGHT}`}
                role="img"
                aria-label={`Messages for each hour of the week. The busiest is ${describe(busiest.weekday, busiest.hour)}`}
                onPointerLeave={hide}
            >
                {WEEKDAYS.map((name, weekday) => (
                    <g key={name}>
                        <text className="chart-axis" x={0} y={weekday * row + row / 2 + 5}>
                            {name.slice(0, 3)}
                        </text>
                        {HOURS.map((hour) => {
                            const label = describe(weekday, hour)
                            return (
                                <g
                                    key={hour}
                                    className="heat-cell-group"
                                    style={stagger(weekday + hour)}
                                    onPointerEnter={(event) => enter(label, event)}
                                    onPointerMove={(event) => move(label, event)}
                                    onPointerLeave={hide}
                                >
                                    <rect
                                        className="heat-cell"
                                        x={PLOT_LEFT + hour * band + 1}
                                        y={weekday * row + 1}
                                        width={Math.max(1, band - 2)}
                                        height={row - 2}
                                        rx={4}
                                        style={{ ...stagger(weekday + hour), fill: step(grid[weekday]![hour]!) }}
                                    />
                                    <rect
                                        className="chart-hit"
                                        x={PLOT_LEFT + hour * band}
                                        y={weekday * row}
                                        width={band}
                                        height={row}
                                        aria-label={label}
                                    />
                                </g>
                            )
                        })}
                    </g>
                ))}
                <HourTicks week={week} width={width} y={height + 22} />
            </svg>
            <ChartTooltip ref={tipRef} />
        </div>
    )
}

function ActiveHours({
    days,
    range,
    channelId,
    dim,
    picker,
}: {
    days: HourDays
    range: 7 | 30
    channelId?: string | undefined
    dim: boolean
    picker: ReactNode
}) {
    const week = useMemo(() => localWeek(days), [days])
    const { busiest, totals, clock } = week
    const head = (
        <div className="stats-head">
            <h2>
                {busiest.value
                    ? `Busiest on ${WEEKDAYS[busiest.weekday]}s around ${clock(busiest.hour)}`
                    : `Nobody wrote here in the last ${range} days`}
            </h2>
            {picker}
        </div>
    )
    if (!busiest.value) return head
    const topHour = totals.indexOf(Math.max(...totals)),
        chartKey = `${range}:${channelId ?? "all"}`
    return (
        <>
            {head}
            <div className="stats-when" data-stale={dim ? "true" : undefined}>
                <WeekChart key={`week:${chartKey}`} week={week} />
                <figure className="chart-figure">
                    <figcaption className="chart-legend">
                        <strong>All days together</strong>
                    </figcaption>
                    <MessageBars
                        key={`hour:${chartKey}`}
                        name={`Messages by hour of the day over the last ${range} days. The busiest hour is ${clock(topHour)} with ${counted(totals[topHour]!, "message")}`}
                        height={120}
                        bars={totals.map((count, hour) => ({
                            key: hour,
                            count,
                            label: `${clock(hour)}: ${counted(count, "message")}`,
                        }))}
                        ticks={(width, y) => <HourTicks week={week} width={width} y={y} />}
                    />
                </figure>
            </div>
        </>
    )
}

const sumOf = <T,>(rows: readonly T[], value: (row: T) => number) => rows.reduce((sum, row) => sum + value(row), 0)
/** The last seven days beside the days before them. Today is left out while it lasts, or every morning would look like a decline,
 *  unless nothing was counted before it. Messages come for 14 days only, so they compare by day */
function weeks<T extends { day: number }>(rows: readonly T[], value: (row: T) => number, daily = false) {
    const unfinished = rows.length > 0 && rows.at(-1)!.day + DAY_MS > Date.now()
    const days = unfinished && sumOf(rows.slice(0, -1), (row) => Math.abs(value(row))) > 0 ? rows.slice(0, -1) : rows
    const now = days.slice(-7),
        before = days.slice(-14, -7)
    return daily
        ? { now: Math.round(sumOf(now, value) / now.length), before: Math.round(sumOf(before, value) / before.length) }
        : { now: sumOf(now, value), before: sumOf(before, value) }
}
/** One number with how it moved. A rise of members who leave is no good news, so better says which way is */
function Stat({
    label,
    week,
    show = formatCount,
    better = "up",
    lead = false,
}: {
    label: string
    week: { now: number; before: number }
    show?: (value: number) => string
    better?: "up" | "down"
    lead?: boolean
}) {
    const move = Math.sign(week.now - week.before),
        good = move !== 0 && move > 0 === (better === "up")
    return (
        <div className={lead ? "stat stat-lead" : "stat"}>
            <dt>{label}</dt>
            <dd className="stat-value">{show(week.now)}</dd>
            <dd className="stat-change" data-tone={move ? (good ? "good" : "bad") : undefined}>
                {move !== 0 && (
                    <svg viewBox="0 0 12 12" aria-hidden="true">
                        <path d={move > 0 ? "M6 1.5 11 10H1z" : "M6 10.5 1 2h10z"} />
                    </svg>
                )}
                {move
                    ? `${move > 0 ? "Up" : "Down"} from ${show(week.before)}${lead ? " the week before" : ""}`
                    : lead
                      ? "Same as the week before"
                      : "No change"}
            </dd>
        </div>
    )
}

function NumberTables({ data }: { data: DashboardAnalyticsSnapshot }) {
    const week = useMemo(() => localWeek(data.hours), [data.hours])
    const messages = new Map(data.messages.map((day) => [day.day, day.count]))
    const checklist = data.members.some((day) => day.onboarded)
    return (
        <details>
            <summary>All numbers as tables</summary>
            <div className="chart-tables">
                <div className="chart-table-wrap" tabIndex={0} role="group" aria-label="Members and messages by day">
                    <table className="chart-table">
                        <thead>
                            <tr>
                                <th>Day (UTC)</th>
                                <th>Joined</th>
                                <th>Left</th>
                                {checklist && <th>Finished the newcomer checklist</th>}
                                <th>Messages</th>
                            </tr>
                        </thead>
                        <tbody>
                            {data.members.toReversed().map((day) => (
                                <tr key={day.day}>
                                    <td>{formatDay(day.day)}</td>
                                    <td>{formatCount(day.joins)}</td>
                                    <td>{formatCount(day.leaves)}</td>
                                    {checklist && <td>{formatCount(day.onboarded)}</td>}
                                    <td>{messages.has(day.day) ? formatCount(messages.get(day.day)!) : ""}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                <div className="chart-table-wrap" tabIndex={0} role="group" aria-label="Messages by hour">
                    <table className="chart-table">
                        <thead>
                            <tr>
                                <th>Hour</th>
                                <th>All days</th>
                                {WEEKDAYS.map((name) => (
                                    <th key={name}>
                                        <abbr title={`${name}, on average`}>{name.slice(0, 3)}</abbr>
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {HOURS.map((hour) => (
                                <tr key={hour}>
                                    <td>{week.clock(hour)}</td>
                                    <td>{formatCount(week.totals[hour]!)}</td>
                                    {WEEKDAYS.map((name, weekday) => (
                                        <td key={name}>{formatAverage(week.grid[weekday]![hour]!)}</td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </details>
    )
}

interface AnalyticsSectionProps {
    client: ConvexReactClient
    sessionToken: string
    serverId: string
    connected: boolean
    catalog?: DashboardCatalog | undefined
    catalogLoading?: boolean | undefined
    catalogError?: boolean | undefined
}
export function AnalyticsSection({
    client,
    sessionToken,
    serverId,
    connected,
    catalog,
    catalogLoading,
    catalogError,
}: AnalyticsSectionProps) {
    const [range, setRange] = useState<7 | 30>(7),
        [channelId, setChannelId] = useState<string>()
    // A range or channel change keeps the shown data until the new snapshot arrives
    const {
        data: remote,
        error,
        fresh,
    } = useLiveQuery(client, dashboardApi.analytics, {
        sessionToken,
        serverId,
        range,
        ...(channelId ? { channelId } : {}),
    })
    const settingsScope = `${serverId}:${sessionIdentity(sessionToken)}`
    const [freshEntry, setFreshEntry] = useState<{ client: ConvexReactClient; scope: string } | null>(() =>
        fresh ? { client, scope: settingsScope } : null,
    )
    useEffect(() => {
        if (fresh) {
            setFreshEntry((current) =>
                current?.client === client && current.scope === settingsScope
                    ? current
                    : { client, scope: settingsScope },
            )
        }
    }, [fresh, client, settingsScope])
    useEffect(() => {
        if (error) setFreshEntry(null)
    }, [error])
    const settingsFresh =
        fresh || (remote !== undefined && !error && freshEntry?.client === client && freshEntry.scope === settingsScope)
    const channelName = (id: string) => {
        const name = catalog?.channels.find((channel) => channel.id === id)?.name
        return name ? `#${name}` : id
    }
    // Every channel except categories, plus counted channels the catalog no longer lists
    const channelOptions = [
        ...(catalog?.channels
            .filter((channel) => channel.type !== 4)
            .map((channel) => ({ id: channel.id, name: `#${channel.name}` })) ?? []),
        ...(remote?.topChannels
            .filter((row) => !catalog?.channels.some((channel) => channel.id === row.channelId))
            .map((row) => ({ id: row.channelId, name: row.channelId })) ?? []),
    ]
    // A snapshot covers only the requested windows. Keep the 30-day lookup reachable even on a quiet week.
    const hasCounts =
        remote &&
        (remote.members.some((day) => day.joins || day.leaves || day.onboarded) ||
            remote.messages.some((day) => day.count) ||
            remote.topChannels.some((row) => row.count) ||
            remote.hours.some((day) => day.counts.some(Boolean)))
    const [inspectHistory, setInspectHistory] = useState(false)
    const nothingYet = remote && !hasCounts && !inspectHistory && range === 7 && !channelId
    const topTotal = remote?.topChannels[0]?.count ?? 0
    const rangeStale = remote !== undefined && remote.range !== range
    const channelStale = remote !== undefined && (remote.channelId ?? undefined) !== channelId
    const hoursStale = remote !== undefined && (rangeStale || channelStale)
    const [rangeDim, setRangeDim] = useState(false)
    const [hoursDim, setHoursDim] = useState(false)
    useEffect(() => {
        setRangeDim(false)
        if (!rangeStale) return
        const timer = window.setTimeout(() => setRangeDim(true), 150)
        return () => window.clearTimeout(timer)
    }, [rangeStale, range])
    useEffect(() => {
        setHoursDim(false)
        if (!hoursStale) return
        const timer = window.setTimeout(() => setHoursDim(true), 150)
        return () => window.clearTimeout(timer)
    }, [hoursStale, range, channelId])
    return (
        <>
            {error && (
                <p role="alert" className="notice error">
                    The statistics could not be loaded. Refresh your sign-in or check your server permission
                </p>
            )}
            {!remote && !error && <SectionSkeleton label="Loading statistics…" />}
            {remote && (
                <>
                    <SettingsForm
                        power
                        title="Count server activity"
                        description=""
                        snapshot={{
                            revision: remote.revision,
                            values: { enabled: remote.enabled },
                            ...(remote.fieldMeta ? { fieldMeta: remote.fieldMeta } : {}),
                        }}
                        fieldLabels={{ enabled: "Count server activity" }}
                        connected={connected && !error}
                        fresh={settingsFresh}
                        save={(values, expectedRevision, meta) => {
                            const expectedFieldRevs =
                                remote.fieldMeta?.enabled !== undefined && meta.baseFieldRevs.enabled !== undefined
                                    ? { enabled: meta.baseFieldRevs.enabled }
                                    : undefined
                            return client.action(dashboardApi.saveAnalytics, {
                                sessionToken,
                                serverId,
                                expectedRevision,
                                enabled: Boolean(values.enabled),
                                expectedBase: { enabled: Boolean(meta.baseValues.enabled) },
                                ...(expectedFieldRevs ? { expectedFieldRevs } : {}),
                            })
                        }}
                        fields={() => null}
                    />
                    {nothingYet ? (
                        <Empty
                            title={
                                remote.enabled
                                    ? "The first numbers show up in about five minutes"
                                    : "Nothing counted yet"
                            }
                        >
                            <button
                                type="button"
                                className="secondary"
                                onClick={() => {
                                    setInspectHistory(true)
                                    setRange(30)
                                }}
                            >
                                Look at the last 30 days
                            </button>
                        </Empty>
                    ) : (
                        <>
                            {!remote.enabled && (
                                <p className="notice" role="status">
                                    Counting is off. These numbers are from before
                                </p>
                            )}
                            <section className="panel sheet-stack" aria-labelledby="stats-growth">
                                <h2 id="stats-growth">Is the server growing?</h2>
                                <dl className="stat-row" aria-label="The last 7 days">
                                    <Stat
                                        lead
                                        label="Members in 7 days"
                                        show={signed}
                                        week={weeks(remote.members, (day) => day.joins - day.leaves)}
                                    />
                                    <Stat label="Joined" week={weeks(remote.members, (day) => day.joins)} />
                                    <Stat
                                        label="Left"
                                        better="down"
                                        week={weeks(remote.members, (day) => day.leaves)}
                                    />
                                    <Stat
                                        label="Messages a day"
                                        week={weeks(remote.messages, (day) => day.count, true)}
                                    />
                                </dl>
                                <MemberChart days={remote.members} />
                                <figure className="chart-figure">
                                    <figcaption className="chart-legend">
                                        <strong>Messages in 14 days</strong>
                                    </figcaption>
                                    <MessageBars
                                        name={`Messages on each of the last 14 days. ${counted(
                                            sumOf(remote.messages, (day) => day.count),
                                            "message",
                                        )}`}
                                        height={130}
                                        bars={remote.messages.map((day) => ({
                                            key: day.day,
                                            count: day.count,
                                            label: `${formatDay(day.day)}: ${counted(day.count, "message")}`,
                                        }))}
                                        ticks={(width, y) => (
                                            <DayTicks
                                                days={remote.messages.map((day) => day.day)}
                                                width={width}
                                                y={y}
                                            />
                                        )}
                                    />
                                </figure>
                            </section>
                            <div className="stats-range">
                                <div className="segmented-bar" role="group" aria-label="Days shown below">
                                    {([7, 30] as const).map((days) => (
                                        <button
                                            key={days}
                                            type="button"
                                            className={range === days ? "seg-btn is-active" : "seg-btn"}
                                            aria-pressed={range === days}
                                            onClick={() => setRange(days)}
                                        >
                                            {days} days
                                        </button>
                                    ))}
                                </div>
                                {(rangeDim || hoursDim) && (
                                    <span className="muted" role="status">
                                        Loading…
                                    </span>
                                )}
                            </div>
                            <div className="stats-pair">
                                <section className="panel sheet-stack" aria-label="Active hours">
                                    <ActiveHours
                                        days={remote.hours}
                                        range={remote.range}
                                        channelId={remote.channelId ?? undefined}
                                        dim={hoursDim}
                                        picker={
                                            <SearchPicker
                                                label="Only in this channel"
                                                options={channelOptions}
                                                value={channelId ? [channelId] : []}
                                                loading={catalogLoading ?? !catalog}
                                                allowManual={catalogError}
                                                onChange={(ids) => setChannelId(ids[0])}
                                            />
                                        }
                                    />
                                </section>
                                <section className="panel sheet-stack" aria-labelledby="stats-where">
                                    <h2 id="stats-where">Where do they talk?</h2>
                                    {remote.topChannels.length ? (
                                        <ol
                                            key={remote.range}
                                            className="top-channels"
                                            data-stale={rangeDim ? "true" : undefined}
                                        >
                                            {remote.topChannels.map((row, index) => (
                                                <li key={row.channelId}>
                                                    <span className="top-channel-name">
                                                        {channelName(row.channelId)}
                                                    </span>
                                                    <span className="top-channel-count">{formatCount(row.count)}</span>
                                                    <span className="top-channel-meter" aria-hidden="true">
                                                        <span
                                                            style={{
                                                                ...stagger(index),
                                                                width: `${Math.max(2, (row.count / topTotal) * 100)}%`,
                                                            }}
                                                        />
                                                    </span>
                                                </li>
                                            ))}
                                        </ol>
                                    ) : (
                                        <p className="muted">Nobody wrote anything in the last {remote.range} days</p>
                                    )}
                                </section>
                            </div>
                            <NumberTables data={remote} />
                        </>
                    )}
                </>
            )}
        </>
    )
}

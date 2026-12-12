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
    type Ref,
} from "react"
import type { DashboardAnalyticsSnapshot, DashboardCatalog } from "@neonflux/backend/dashboard-contracts"
import { dashboardApi, sessionIdentity } from "./dashboard-api"
import { useLiveQuery } from "./live-query"
import { useAnimatedMount } from "./neonflux-art"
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

const formatDay = (day: number) =>
    new Date(day).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })
const formatCount = (value: number) => value.toLocaleString("en-US")
// Rounds an axis top up to 1, 2 or 5 times a power of ten
function niceMax(value: number) {
    if (value <= 1) return 1
    const power = 10 ** Math.floor(Math.log10(value)),
        step = [1, 2, 5, 10].find((step) => step * power >= value)!
    return step * power
}
// A bar square at its baseline with a 4px rounded data end, growing up or down
function barPath(x: number, base: number, length: number, width: number, up: boolean) {
    const r = Math.min(4, length, width / 2),
        end = up ? base - length : base + length,
        inward = up ? r : -r
    return `M${x},${base}V${end + inward}Q${x},${end} ${x + r},${end}H${x + width - r}Q${x + width},${end} ${x + width},${end + inward}V${base}Z`
}

const WIDTH = 600,
    PLOT_LEFT = 56
function MemberChart({ days }: { days: DashboardAnalyticsSnapshot["members"] }) {
    const { wrapRef, tipRef, enter, move, hide } = useChartTooltip()
    const height = 180,
        middle = height / 2,
        reach = middle - 12,
        top = niceMax(Math.max(...days.flatMap((day) => [day.joins, day.leaves])))
    const band = (WIDTH - PLOT_LEFT) / days.length,
        bar = Math.min(12, band - 2)
    const joins = days.reduce((sum, day) => sum + day.joins, 0),
        leaves = days.reduce((sum, day) => sum + day.leaves, 0),
        onboarded = days.reduce((sum, day) => sum + day.onboarded, 0)
    return (
        <>
            <div className="chart-legend">
                <span>
                    <i className="swatch joins" />
                    Joins {formatCount(joins)}
                </span>
                <span>
                    <i className="swatch leaves" />
                    Leaves {formatCount(leaves)}
                </span>
                {onboarded > 0 && <span>Finished the newcomer checklist {formatCount(onboarded)}</span>}
            </div>
            <div className="chart-wrap" ref={wrapRef}>
                <svg
                    className="chart"
                    viewBox={`0 0 ${WIDTH} ${height + 20}`}
                    role="img"
                    aria-label={`Member joins and leaves per day for the last 30 days. ${joins} joins and ${leaves} leaves`}
                    onPointerLeave={hide}
                >
                    <line className="chart-grid" x1={PLOT_LEFT} x2={WIDTH} y1={middle - reach} y2={middle - reach} />
                    <line className="chart-grid" x1={PLOT_LEFT} x2={WIDTH} y1={middle + reach} y2={middle + reach} />
                    <text className="chart-axis" x={PLOT_LEFT - 8} y={middle - reach + 4} textAnchor="end">
                        {formatCount(top)}
                    </text>
                    <text className="chart-axis" x={PLOT_LEFT - 8} y={middle + 4} textAnchor="end">
                        0
                    </text>
                    <text className="chart-axis" x={PLOT_LEFT - 8} y={middle + reach + 4} textAnchor="end">
                        {formatCount(top)}
                    </text>
                    {days.map((day, index) => {
                        const x = PLOT_LEFT + index * band + (band - bar) / 2
                        const label = `${formatDay(day.day)}: ${day.joins} joins, ${day.leaves} leaves`
                        const stagger = { "--i": index } as CSSProperties
                        return (
                            <g
                                key={day.day}
                                className="chart-col"
                                style={stagger}
                                onPointerEnter={(event) => enter(label, event)}
                                onPointerMove={(event) => move(label, event)}
                                onPointerLeave={hide}
                            >
                                {day.joins > 0 && (
                                    <path
                                        className="bar joins"
                                        style={stagger}
                                        d={barPath(x, middle - 1, (day.joins / top) * reach, bar, true)}
                                    />
                                )}
                                {day.leaves > 0 && (
                                    <path
                                        className="bar leaves"
                                        style={stagger}
                                        d={barPath(x, middle + 1, (day.leaves / top) * reach, bar, false)}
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
                    <line className="chart-baseline" x1={PLOT_LEFT} x2={WIDTH} y1={middle} y2={middle} />
                    <text className="chart-axis" x={PLOT_LEFT} y={height + 16}>
                        {formatDay(days[0]!.day)}
                    </text>
                    <text className="chart-axis" x={WIDTH} y={height + 16} textAnchor="end">
                        {formatDay(days.at(-1)!.day)}
                    </text>
                </svg>
                <ChartTooltip ref={tipRef} />
            </div>
            <details>
                <summary>Show joins and leaves as a table</summary>
                <div className="chart-table-wrap">
                    <table className="chart-table">
                        <thead>
                            <tr>
                                <th>Day</th>
                                <th>Joins</th>
                                <th>Leaves</th>
                            </tr>
                        </thead>
                        <tbody>
                            {days.map((day) => (
                                <tr key={day.day}>
                                    <td>{formatDay(day.day)}</td>
                                    <td>{formatCount(day.joins)}</td>
                                    <td>{formatCount(day.leaves)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </details>
        </>
    )
}

function MessageChart({ days }: { days: DashboardAnalyticsSnapshot["messages"] }) {
    const { wrapRef, tipRef, enter, move, hide } = useChartTooltip()
    const height = 160,
        base = height - 8,
        reach = base - 12,
        top = niceMax(Math.max(...days.map((day) => day.count)))
    const band = (WIDTH - PLOT_LEFT) / days.length,
        bar = Math.min(24, band - 2),
        total = days.reduce((sum, day) => sum + day.count, 0)
    return (
        <>
            <div className="chart-wrap" ref={wrapRef}>
                <svg
                    className="chart"
                    viewBox={`0 0 ${WIDTH} ${height + 20}`}
                    role="img"
                    aria-label={`Messages per day for the last 14 days. ${total} messages`}
                    onPointerLeave={hide}
                >
                    <line className="chart-grid" x1={PLOT_LEFT} x2={WIDTH} y1={base - reach} y2={base - reach} />
                    <line
                        className="chart-grid"
                        x1={PLOT_LEFT}
                        x2={WIDTH}
                        y1={base - reach / 2}
                        y2={base - reach / 2}
                    />
                    <text className="chart-axis" x={PLOT_LEFT - 8} y={base - reach + 4} textAnchor="end">
                        {formatCount(top)}
                    </text>
                    {Number.isInteger(top / 2) && (
                        <text className="chart-axis" x={PLOT_LEFT - 8} y={base - reach / 2 + 4} textAnchor="end">
                            {formatCount(top / 2)}
                        </text>
                    )}
                    <text className="chart-axis" x={PLOT_LEFT - 8} y={base + 4} textAnchor="end">
                        0
                    </text>
                    {days.map((day, index) => {
                        const label = `${formatDay(day.day)}: ${day.count} messages`
                        const stagger = { "--i": index } as CSSProperties
                        return (
                            <g
                                key={day.day}
                                className="chart-col"
                                style={stagger}
                                onPointerEnter={(event) => enter(label, event)}
                                onPointerMove={(event) => move(label, event)}
                                onPointerLeave={hide}
                            >
                                {day.count > 0 && (
                                    <path
                                        className="bar messages"
                                        style={stagger}
                                        d={barPath(
                                            PLOT_LEFT + index * band + (band - bar) / 2,
                                            base,
                                            (day.count / top) * reach,
                                            bar,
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
                                    aria-label={label}
                                />
                            </g>
                        )
                    })}
                    <line className="chart-baseline" x1={PLOT_LEFT} x2={WIDTH} y1={base} y2={base} />
                    <text className="chart-axis" x={PLOT_LEFT} y={height + 16}>
                        {formatDay(days[0]!.day)}
                    </text>
                    <text className="chart-axis" x={WIDTH} y={height + 16} textAnchor="end">
                        {formatDay(days.at(-1)!.day)}
                    </text>
                </svg>
                <ChartTooltip ref={tipRef} />
            </div>
            <details>
                <summary>Show messages as a table</summary>
                <div className="chart-table-wrap">
                    <table className="chart-table">
                        <thead>
                            <tr>
                                <th>Day</th>
                                <th>Messages</th>
                            </tr>
                        </thead>
                        <tbody>
                            {days.map((day) => (
                                <tr key={day.day}>
                                    <td>{formatDay(day.day)}</td>
                                    <td>{formatCount(day.count)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </details>
        </>
    )
}

const HOURS = Array.from({ length: 24 }, (_, hour) => hour)
const formatHour = (hour: number) => `${String(hour).padStart(2, "0")}:00`
const formatAverage = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 1 })
// Monday first. Days are UTC
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
const weekday = (day: number) => (new Date(day).getUTCDay() + 6) % 7
// One blue hue in five steps from dim to bright, each at least 3:1 against the panel. Hours without messages use the empty cell color
const HEAT = ["#2466ba", "#256abf", "#3987e5", "#6da7ec", "#b7d3f6"]
type HourDays = DashboardAnalyticsSnapshot["hours"]

function HourChart({ totals, range }: { totals: number[]; range: 7 | 30 }) {
    const { wrapRef, tipRef, enter, move, hide } = useChartTooltip()
    const height = 160,
        base = height - 8,
        reach = base - 12,
        top = niceMax(Math.max(...totals))
    const band = (WIDTH - PLOT_LEFT) / 24,
        bar = Math.min(16, band - 2),
        busiest = totals.indexOf(Math.max(...totals))
    return (
        <div className="chart-wrap" ref={wrapRef}>
            <svg
                className="chart"
                viewBox={`0 0 ${WIDTH} ${height + 20}`}
                role="img"
                aria-label={`Messages per UTC hour of the day over the last ${range} days. The busiest hour is ${formatHour(busiest)} with ${totals[busiest]} messages`}
                onPointerLeave={hide}
            >
                <line className="chart-grid" x1={PLOT_LEFT} x2={WIDTH} y1={base - reach} y2={base - reach} />
                <line className="chart-grid" x1={PLOT_LEFT} x2={WIDTH} y1={base - reach / 2} y2={base - reach / 2} />
                <text className="chart-axis" x={PLOT_LEFT - 8} y={base - reach + 4} textAnchor="end">
                    {formatCount(top)}
                </text>
                {Number.isInteger(top / 2) && (
                    <text className="chart-axis" x={PLOT_LEFT - 8} y={base - reach / 2 + 4} textAnchor="end">
                        {formatCount(top / 2)}
                    </text>
                )}
                <text className="chart-axis" x={PLOT_LEFT - 8} y={base + 4} textAnchor="end">
                    0
                </text>
                {HOURS.map((hour) => {
                    const label = `${formatHour(hour)} UTC: ${formatCount(totals[hour]!)} messages`
                    const stagger = { "--i": hour } as CSSProperties
                    return (
                        <g
                            key={hour}
                            className="chart-col"
                            style={stagger}
                            onPointerEnter={(event) => enter(label, event)}
                            onPointerMove={(event) => move(label, event)}
                            onPointerLeave={hide}
                        >
                            {totals[hour]! > 0 && (
                                <path
                                    className="bar messages"
                                    style={stagger}
                                    d={barPath(
                                        PLOT_LEFT + hour * band + (band - bar) / 2,
                                        base,
                                        (totals[hour]! / top) * reach,
                                        bar,
                                        true,
                                    )}
                                />
                            )}
                            <rect
                                className="chart-hit"
                                x={PLOT_LEFT + hour * band}
                                y={0}
                                width={band}
                                height={height}
                                aria-label={label}
                            />
                        </g>
                    )
                })}
                <line className="chart-baseline" x1={PLOT_LEFT} x2={WIDTH} y1={base} y2={base} />
                {[0, 6, 12, 18].map((hour) => (
                    <text key={hour} className="chart-axis" x={PLOT_LEFT + hour * band} y={height + 16}>
                        {formatHour(hour)}
                    </text>
                ))}
            </svg>
            <ChartTooltip ref={tipRef} />
        </div>
    )
}

// Each cell is the average for that weekday and hour over the days of the range, so a weekday that occurs five times is not counted heavier
function WeekChart({ days }: { days: HourDays }) {
    const { wrapRef, tipRef, enter, move, hide } = useChartTooltip()
    const { sums, occurrences, grid, top, busiest } = useMemo(() => {
        const nextSums = WEEKDAYS.map(() => HOURS.map(() => 0)),
            nextOccurrences = WEEKDAYS.map(() => 0)
        for (const row of days) {
            const index = weekday(row.day)
            nextOccurrences[index]!++
            row.counts.forEach((count, hour) => {
                nextSums[index]![hour]! += count
            })
        }
        const nextGrid = nextSums.map((row, index) =>
                row.map((sum) => (nextOccurrences[index] ? sum / nextOccurrences[index]! : 0)),
            ),
            nextTop = Math.max(...nextGrid.flat()),
            nextBusiest = nextGrid
                .flatMap((row, index) => row.map((value, hour) => ({ index, hour, value })))
                .reduce((best, cell) => (cell.value > best.value ? cell : best))
        return {
            sums: nextSums,
            occurrences: nextOccurrences,
            grid: nextGrid,
            top: nextTop,
            busiest: nextBusiest,
        }
    }, [days])
    const step = (value: number) =>
        value > 0 ? HEAT[Math.min(HEAT.length - 1, Math.ceil((value / top) * HEAT.length) - 1)]! : "var(--surface-3)"
    const describe = (index: number, hour: number) => {
        const value = grid[index]![hour]!,
            times = occurrences[index]!
        return `${WEEKDAYS[index]} ${formatHour(hour)} UTC: ${times === 1 ? `${formatCount(value)} messages` : `${formatAverage(value)} messages on average over ${times} days`}`
    }
    const row = 18,
        height = row * WEEKDAYS.length,
        band = (WIDTH - PLOT_LEFT) / 24
    return (
        <>
            <div className="chart-legend">
                <span>
                    <i className="swatch" style={{ background: "var(--surface-3)" }} />
                    None
                </span>
                <span>
                    Fewer
                    {HEAT.map((color) => (
                        <i key={color} className="swatch" style={{ background: color }} />
                    ))}
                    More
                </span>
            </div>
            <div className="chart-wrap" ref={wrapRef}>
                <svg
                    className="chart"
                    viewBox={`0 0 ${WIDTH} ${height + 20}`}
                    role="img"
                    aria-label={`Messages per UTC hour and weekday over the range. The busiest is ${describe(busiest.index, busiest.hour)}`}
                    onPointerLeave={hide}
                >
                    {WEEKDAYS.map((name, index) => (
                        <g key={name}>
                            <text
                                className="chart-axis"
                                x={PLOT_LEFT - 8}
                                y={index * row + row / 2 + 4}
                                textAnchor="end"
                            >
                                {name}
                            </text>
                            {HOURS.map((hour) => {
                                const label = describe(index, hour)
                                const staggerIndex = index + hour
                                return (
                                    <g
                                        key={hour}
                                        className="heat-cell-group"
                                        style={{ "--i": staggerIndex } as CSSProperties}
                                        onPointerEnter={(event) => enter(label, event)}
                                        onPointerMove={(event) => move(label, event)}
                                        onPointerLeave={hide}
                                    >
                                        <rect
                                            className="heat-cell"
                                            x={PLOT_LEFT + hour * band + 1}
                                            y={index * row + 1}
                                            width={band - 2}
                                            height={row - 2}
                                            rx={3}
                                            style={
                                                {
                                                    fill: step(grid[index]![hour]!),
                                                    "--i": staggerIndex,
                                                } as CSSProperties
                                            }
                                        />
                                        <rect
                                            className="chart-hit"
                                            x={PLOT_LEFT + hour * band}
                                            y={index * row}
                                            width={band}
                                            height={row}
                                            aria-label={label}
                                        />
                                    </g>
                                )
                            })}
                        </g>
                    ))}
                    {[0, 6, 12, 18].map((hour) => (
                        <text key={hour} className="chart-axis" x={PLOT_LEFT + hour * band} y={height + 16}>
                            {formatHour(hour)}
                        </text>
                    ))}
                </svg>
                <ChartTooltip ref={tipRef} />
            </div>
            <details>
                <summary>Show messages by hour as a table</summary>
                <div className="chart-table-wrap">
                    <table className="chart-table">
                        <thead>
                            <tr>
                                <th>Hour, UTC</th>
                                <th>Messages</th>
                                {WEEKDAYS.map((name) => (
                                    <th key={name}>{name}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {HOURS.map((hour) => (
                                <tr key={hour}>
                                    <td>{formatHour(hour)}</td>
                                    <td>{formatCount(sums.reduce((sum, row) => sum + row[hour]!, 0))}</td>
                                    {WEEKDAYS.map((name, index) => (
                                        <td key={name}>{formatAverage(grid[index]![hour]!)}</td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                <p className="muted">Weekday columns are averages per day</p>
            </details>
        </>
    )
}

function BusiestHours({ days, range, channelId }: { days: HourDays; range: 7 | 30; channelId?: string | undefined }) {
    const totals = HOURS.map((hour) => days.reduce((sum, day) => sum + (day.counts[hour] ?? 0), 0))
    const top = Math.max(...totals),
        busiest = totals.indexOf(top)
    if (top === 0) return <p className="muted">No messages counted in this range yet</p>
    const chartKey = `${range}:${channelId ?? "all"}`
    return (
        <>
            <p>
                Busiest hour: <strong>{formatHour(busiest)} UTC</strong>, {formatCount(top)} messages
            </p>
            <HourChart key={`hour:${chartKey}`} totals={totals} range={range} />
            <h3>By weekday</h3>
            <WeekChart key={`week:${chartKey}`} days={days} />
        </>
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
    const setupOnly = remote && !remote.enabled && !hasCounts && !inspectHistory && range === 7 && !channelId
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
                    Live analytics are unavailable. Refresh your sign-in or check your server permission
                </p>
            )}
            {!remote && !error && <SectionSkeleton variant="analytics" label="Loading analytics…" />}
            {remote && (
                <>
                    <SettingsForm
                        title="Analytics"
                        description="Counts of member joins, member leaves and messages per channel for this server. Counts only, never per-member data. Days are UTC"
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
                        fields={(values, edit, disabled) => (
                            <>
                                <label>
                                    <input
                                        type="checkbox"
                                        checked={Boolean(values.enabled)}
                                        disabled={disabled}
                                        onChange={(event) => edit("enabled", event.target.checked)}
                                    />
                                    Count server activity
                                </label>
                                {setupOnly ? (
                                    <div className="notice">
                                        <p>
                                            Collection is off. No activity counts are available in these ranges. Enable
                                            counting and save to start collecting new activity
                                        </p>
                                        <button
                                            type="button"
                                            className="secondary"
                                            onClick={() => {
                                                setInspectHistory(true)
                                                setRange(30)
                                            }}
                                        >
                                            Check 30 days of channel history
                                        </button>
                                    </div>
                                ) : remote.enabled ? (
                                    <span className="field-help">
                                        The bot saves new counts about every five minutes. Channel counts are kept for
                                        35 days and daily member counts for 400 days
                                    </span>
                                ) : (
                                    <p className="notice" role="status">
                                        Analytics is off. The bot is not counting activity for this server. Existing
                                        counts stay until they age out
                                    </p>
                                )}
                            </>
                        )}
                    />
                    {!setupOnly && (
                        <>
                            <p className="muted">
                                {!remote.enabled && "Retained counts only. "}UTC ranges · Members 30 days · Messages 14
                                days · Channels and hours {remote.range} days
                            </p>
                            <section className="panel" aria-label="Joins and leaves">
                                <h2>Joins and leaves</h2>
                                <p className="muted">Members who joined or left, per day for the last 30 days</p>
                                <MemberChart days={remote.members} />
                            </section>
                            <section className="panel" aria-label="Messages">
                                <h2>Messages</h2>
                                <p className="muted">
                                    Member messages per day for the last 14 days. Bot, webhook and system messages are
                                    not counted
                                </p>
                                <MessageChart days={remote.messages} />
                            </section>
                            <section className="panel" aria-label="Top channels">
                                <div className="panel-heading">
                                    <div className="panel-heading-title">
                                        <h2>Top channels</h2>
                                        {rangeDim && (
                                            <span className="muted panel-heading-status" role="status">
                                                Loading the selected range…
                                            </span>
                                        )}
                                    </div>
                                    <label className="inline-field">
                                        Range
                                        <select
                                            value={range}
                                            onChange={(event) => setRange(Number(event.target.value) === 30 ? 30 : 7)}
                                        >
                                            <option value={7}>Last 7 days</option>
                                            <option value={30}>Last 30 days</option>
                                        </select>
                                    </label>
                                </div>
                                {remote.topChannels.length ? (
                                    <ol
                                        key={remote.range}
                                        className="top-channels"
                                        data-stale={rangeDim ? "true" : undefined}
                                    >
                                        {remote.topChannels.map((row, index) => (
                                            <li key={row.channelId}>
                                                <span className="top-channel-name">{channelName(row.channelId)}</span>
                                                <span className="top-channel-meter" aria-hidden="true">
                                                    <span
                                                        style={
                                                            {
                                                                width: `${Math.max(2, (row.count / topTotal) * 100)}%`,
                                                                "--i": index,
                                                            } as CSSProperties
                                                        }
                                                    />
                                                </span>
                                                <span className="top-channel-count">{formatCount(row.count)}</span>
                                            </li>
                                        ))}
                                    </ol>
                                ) : (
                                    <p className="muted">No messages counted in this range yet</p>
                                )}
                            </section>
                            <section className="panel" aria-label="Busiest hours">
                                <div className="panel-heading">
                                    <div className="panel-heading-title">
                                        <h2>Busiest hours</h2>
                                        {hoursDim && channelStale && (
                                            <span className="muted panel-heading-status" role="status">
                                                Loading the selected channel…
                                            </span>
                                        )}
                                    </div>
                                </div>
                                <p className="muted">
                                    Messages per UTC hour over the last {remote.range} days, the range chosen for top
                                    channels. Leave the channel empty for every channel
                                </p>
                                <SearchPicker
                                    label="Channel"
                                    options={channelOptions}
                                    value={channelId ? [channelId] : []}
                                    loading={catalogLoading ?? !catalog}
                                    allowManual={catalogError}
                                    onChange={(ids) => setChannelId(ids[0])}
                                />
                                <div data-stale={hoursDim ? "true" : undefined}>
                                    <BusiestHours
                                        days={remote.hours}
                                        range={remote.range}
                                        channelId={remote.channelId ?? undefined}
                                    />
                                </div>
                            </section>
                        </>
                    )}
                </>
            )}
        </>
    )
}

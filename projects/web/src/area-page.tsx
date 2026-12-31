import type { ConvexReactClient } from "convex/react"
import type { DashboardOverviewState } from "@neonflux/backend/dashboard-contracts"
import { dashboardApi } from "./dashboard-api"
import type { Area, DashboardLocation, Feature, SectionId } from "./dashboard-location"
import { useLiveQuery } from "./live-query"
import { LoadProblem } from "./load-problem"
import { ArtEmblem } from "./neonflux-art"
import { areaArt, FeatureArt, placeLink } from "./shell"

export type SectionStates = ReadonlyMap<string, DashboardOverviewState>
export const stateNames: Record<DashboardOverviewState, string> = { on: "On", setup: "Needs setup", off: "Off" }

/** One state for a feature with several parts. A part that waits for setup counts most, then one that runs */
export function featureState(feature: Feature, states: SectionStates): DashboardOverviewState | undefined {
    const known = feature.tabs.map(([id]) => states.get(id)).filter((state) => state !== undefined)
    if (!known.length) return undefined
    return known.includes("setup") ? "setup" : known.includes("on") ? "on" : "off"
}
/** The part a feature opens at: the only one that runs or waits for setup, so its page shows what its mark says. Otherwise the first */
export function openingPart(feature: Feature, states: SectionStates): SectionId {
    const active = feature.tabs.filter(([id]) => ["on", "setup"].includes(states.get(id) ?? "off"))
    return (active.length === 1 ? active[0]! : feature.tabs[0]!)[0] as SectionId
}
export function StateMark({ state }: { state: DashboardOverviewState | undefined }) {
    if (!state) return null
    return (
        <span className="state-mark" data-state={state}>
            {stateNames[state]}
        </span>
    )
}

/** An area's own page: Its features with what each does and whether it runs */
export function AreaPage({
    area,
    client,
    sessionToken,
    serverId,
    server,
    go,
}: {
    area: Area
    client: ConvexReactClient
    sessionToken: string
    serverId: string
    server: string | undefined
    go: (location: DashboardLocation) => void
}) {
    const { data, error } = useLiveQuery(client, dashboardApi.overview, { sessionToken, serverId })
    const states: SectionStates = new Map(data?.sections.map((row) => [row.id, row.state]))
    const picture = areaArt[area.id as keyof typeof areaArt]
    const missing = (["youtube", "twitch"] as const).filter((id) => data?.integrations?.[id] === false)
    return (
        <div className="area-page">
            <header className="area-head">
                <h1>{area.name}</h1>
                <ArtEmblem src={picture.src} motion={picture.motion} size={148} />
            </header>
            {error && <LoadProblem>What is on could not be loaded</LoadProblem>}
            <ul className="feature-list">
                {area.features.map((feature) => {
                    const first = openingPart(feature, states)
                    const status = featureState(feature, states)
                    return (
                        <li key={feature.name} className="feature-row">
                            <FeatureArt name={feature.name} size={64} />
                            <h2>
                                <a {...placeLink({ server, section: first }, go, first)}>{feature.name}</a>
                            </h2>
                            {feature.tabs.length > 1 && (
                                <ul className="feature-parts" aria-label={`Parts of ${feature.name}`}>
                                    {feature.tabs.map(([id, name]) => {
                                        const state = states.get(id)
                                        return (
                                            <li key={id}>
                                                <a
                                                    data-state={state}
                                                    {...placeLink(
                                                        { server, section: id as SectionId },
                                                        go,
                                                        id as SectionId,
                                                    )}
                                                >
                                                    {name}
                                                    {state && (
                                                        <span className="visually-hidden">, {stateNames[state]}</span>
                                                    )}
                                                </a>
                                            </li>
                                        )
                                    })}
                                </ul>
                            )}
                            {feature.name === "Feeds" && (
                                <p className="feature-row-note" aria-hidden={!missing.length || undefined}>
                                    {missing.length > 0 && (
                                        <>
                                            {missing
                                                .map((id) => (id === "youtube" ? "YouTube" : "Twitch"))
                                                .join(" and ")}{" "}
                                            {missing.length === 1 ? "needs" : "need"} a key from whoever hosts this bot
                                        </>
                                    )}
                                </p>
                            )}
                            {status ? <StateMark state={status} /> : <span className="state-mark" aria-hidden="true" />}
                        </li>
                    )
                })}
            </ul>
        </div>
    )
}

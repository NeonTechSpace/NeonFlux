import type { ReactNode } from "react"
import type { DashboardCatalog, DashboardOverviewState } from "@neonflux/backend/dashboard-contracts"
import type { PublishingContent } from "@neonflux/contracts/publishing-base"
import { FluxerMessagePreview } from "./fluxer-preview"
import { Empty } from "./page-parts"
import { selectableRoles } from "./catalog-options"
import { channelName, Mark, roleName, shortTime, DraftFold } from "./form-parts"
import { SearchPicker } from "./search-picker"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"

// The parts every feed page shares: Where posts go, how one looks, what is wrong with a source and how to stop it

type Edit = (key: string, value: string | boolean) => void
/** Text, announcement and forum channels. In a forum each post becomes its own forum post */
const feedChannels = (catalog: DashboardCatalog | undefined, forums: boolean) =>
    catalog?.channels.filter((channel) => (forums ? [0, 5, 15] : [0, 5]).includes(channel.type)) ?? []

export function channelValue(values: FormValues) {
    if (typeof values.channelId !== "string" || !values.channelId) throw new FormInputError("Choose a channel")
    return values.channelId
}
export function PostChannel({
    section,
    values,
    edit,
    disabled,
    forums = true,
}: {
    section: {
        catalog?: DashboardCatalog | undefined
        catalogLoading?: boolean | undefined
        catalogError?: boolean | undefined
    }
    values: FormValues
    edit: Edit
    disabled: boolean
    forums?: boolean | undefined
}) {
    return (
        <SearchPicker
            catalog
            label="Post in"
            options={feedChannels(section.catalog, forums)}
            loading={section.catalogLoading}
            allowManual={section.catalogError}
            value={values.channelId ? [String(values.channelId)] : []}
            disabled={disabled}
            onChange={(ids) => edit("channelId", ids[0] ?? "")}
        />
    )
}

/** The role a form names for its posts, where it changes the one a follow has. Null takes it away */
export const mentionValue = (values: FormValues, current = ""): { roleId?: string | null } =>
    typeof values.roleId !== "string" || values.roleId === current ? {} : { roleId: values.roleId || null }
/** The one role every post mentions, if any */
export function MentionRole({
    section,
    values,
    edit,
    disabled,
}: {
    section: {
        catalog?: DashboardCatalog | undefined
        catalogLoading?: boolean | undefined
        catalogError?: boolean | undefined
    }
    values: FormValues
    edit: Edit
    disabled: boolean
}) {
    return (
        <SearchPicker
            catalog
            label="Role to mention"
            options={selectableRoles(section.catalog)}
            loading={section.catalogLoading}
            allowManual={section.catalogError}
            value={values.roleId ? [String(values.roleId)] : []}
            disabled={disabled}
            onChange={(ids) => edit("roleId", ids[0] ?? "")}
        />
    )
}

/** How a post of a source looks in the chosen channel */
export function FeedPost({
    catalog,
    channelId,
    roleId,
    embed,
    picture,
}: {
    catalog: DashboardCatalog | undefined
    channelId: FormValues[string] | undefined
    roleId?: FormValues[string] | undefined
    embed: NonNullable<PublishingContent["embed"]>
    picture?: string | undefined
}) {
    return (
        <FluxerMessagePreview
            message={{ content: roleId ? `@${roleName(catalog, String(roleId))}` : "", embed }}
            channelLabel={channelId ? channelName(catalog, String(channelId)) : undefined}
            timestampLabel="When it happens"
            picture={picture}
            warning=""
        />
    )
}

export type FeedProblem = "channel" | "permission"
/** Why NeonFlux stopped posting a source, and what brings it back */
export function FeedTrouble({
    problem,
    error,
    retrying,
}: {
    problem?: FeedProblem | undefined
    error?: string | undefined
    retrying?: boolean | undefined
}) {
    if (!problem && !error) return null
    return (
        <p className="notice" role="status">
            {problem === "channel"
                ? "Its channel is deleted or hidden from NeonFlux. If it still exists, allow NeonFlux to view it and start again. Otherwise choose another one below"
                : problem === "permission"
                  ? "NeonFlux may not post in this channel. Allow it to view the channel, send messages and embed links there, then start again"
                  : `${error}${retrying ? ". NeonFlux tries again by itself" : ""}`}
        </p>
    )
}
export const feedState = (row: { enabled: boolean; problem?: FeedProblem | undefined }): DashboardOverviewState =>
    row.problem ? "setup" : row.enabled ? "on" : "off"

/** Replaces "On" while the service cannot be reached, because nothing is posted until it answers again */
export const feedMark = (row: { enabled: boolean; problem?: FeedProblem | undefined }, unreached: boolean) =>
    unreached && row.enabled && !row.problem ? <Mark tone="setup">Not reached</Mark> : undefined

/** Where a source is posted, said beside its name */
export const feedPlace = (catalog: DashboardCatalog | undefined, row: { channelId: string }) =>
    `in #${channelName(catalog, row.channelId)}`
/** What keeps a source from being posted, said below its name because nothing comes until someone looks at it */
export const feedStop = (row: { problem?: FeedProblem | undefined }) =>
    row.problem === "channel"
        ? "The channel is gone or hidden"
        : row.problem === "permission"
          ? "NeonFlux may not post there"
          : undefined

/** What NeonFlux last heard from a source, for when posts seem to be missing */
export function FeedFacts({ facts }: { facts: ReadonlyArray<readonly [string, ReactNode]> }) {
    return (
        <DraftFold summary="Is something missing?">
            {() => (
                <dl className="feed-facts">
                    {facts.map(([name, value]) => (
                        <div key={name}>
                            <dt>{name}</dt>
                            <dd>{value}</dd>
                        </div>
                    ))}
                </dl>
            )}
        </DraftFold>
    )
}
export const momentOf = (at: number | undefined) => (at === undefined ? "Nothing yet" : shortTime(at))

const connections = {
    YouTube: {
        needs: "It takes one command, no account and no key. Whoever runs this bot does it once",
        steps: "youtube-alerts",
    },
    Twitch: {
        needs: "NeonFlux sees who is live through a free Twitch app. Whoever runs this bot sets it up once",
        steps: "twitch-alerts",
    },
}
/** Shown in place of the + button until the service is connected: What is missing, who can add it, and the steps */
export function NotConnected({ service }: { service: keyof typeof connections }) {
    const { needs, steps } = connections[service]
    return (
        <Empty title={`Connect ${service} first`}>
            <p>{needs}</p>
            <a
                className="button button-primary"
                href={`https://neonflux.neontechspace.com/docs/self-hosting/optional-services/#${steps}`}
                target="_blank"
                rel="noreferrer"
            >
                Show me how
            </a>
        </Empty>
    )
}
export function FeedFull({ limit, unit }: { limit: number; unit: string }) {
    return (
        <p className="muted">
            This server follows the maximum of {limit} {unit}. Remove one to follow another
        </p>
    )
}

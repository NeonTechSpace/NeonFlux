import {
    YOUTUBE_LIMIT,
    isYoutubeChannelId,
    youtubeLink,
    type YoutubeSubscription,
    YOUTUBE_FIND_CHANNEL_ID,
} from "@neonflux/contracts/youtube"
import { ConfigForm, rowCard, savedRows } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import {
    channelValue,
    FeedFacts,
    FeedFull,
    feedPlace,
    FeedPost,
    feedMark,
    feedState,
    feedStop,
    FeedTrouble,
    momentOf,
    NotConnected,
    MentionRole,
    mentionValue,
    PostChannel,
} from "./feed-parts"
import { Item, Items } from "./page-parts"
import { Adder, shortTime, Split, DraftFold, Gone, Named } from "./form-parts"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"

/** A channel ID, or a link with /channel/ that holds one. Handles need YouTube's API, which NeonFlux does not use */
function youtubeChannelValue(value: string | boolean | undefined) {
    const text = typeof value === "string" ? value.trim() : ""
    const id = isYoutubeChannelId(text) ? text : youtubeLink(text)?.youtubeChannelId
    if (!id)
        throw new FormInputError(
            `Enter a YouTube channel ID, which starts with UC and has 24 characters. ${YOUTUBE_FIND_CHANNEL_ID}. An @handle does not work`,
        )
    return id
}
/** Something is typed that is no channel yet, such as an @handle */
function typed(value: FormValues[string] | undefined) {
    if (!value) return false
    try {
        youtubeChannelValue(value)
        return false
    } catch {
        return true
    }
}
const nameOf = (row: YoutubeSubscription) => row.status.title ?? row.youtubeChannelId

export function YoutubeSettings(props: ConfigSectionProps<"youtube">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs }
    const saved = savedRows(data.subscriptions, props.removedDefinitions, (row) => `youtube:${row.youtubeChannelId}`),
        used = new Set(saved.map((row) => row.youtubeChannelId))
    const post = (values: FormValues, row?: YoutubeSubscription) => (
        <FeedPost
            catalog={props.catalog}
            channelId={values.channelId}
            roleId={values.roleId}
            embed={{
                title: row?.status.latestVideo?.title ?? "The title of the new video",
                url: row?.status.latestVideo
                    ? `https://www.youtube.com/watch?v=${row.status.latestVideo.videoId}`
                    : "https://www.youtube.com",
                color: 0xff0000,
                author: { name: row?.status.title ?? "The channel" },
                footer: { text: "YouTube" },
            }}
            picture="The video's picture"
        />
    )
    return (
        <div className="role-section">
            {data.subscriptions.length > 0 && (
                <Items label="YouTube channels">
                    {data.subscriptions.map((row) => {
                        const key = `youtube:${row.youtubeChannelId}`,
                            { missing, card } = rowCard(common, props.removedDefinitions, key)
                        return (
                            <Item
                                key={row.youtubeChannelId}
                                row={key}
                                name={<Named fact={feedPlace(props.catalog, row)}>{nameOf(row)}</Named>}
                                about={feedStop(row)}
                                mark={feedMark(row, Boolean(row.status.hubError))}
                                state={feedState(row)}
                            >
                                {() => (
                                    <>
                                        <Gone missing={missing} />
                                        <FeedTrouble
                                            problem={row.problem}
                                            error={row.status.hubError}
                                            retrying={row.status.retrying !== false}
                                        />
                                        <ConfigForm<"youtube">
                                            {...card}
                                            embedded
                                            draftKey={key}
                                            title={`Alert channel for ${nameOf(row)}`}
                                            description=""
                                            submitLabel={row.enabled ? "Save channel" : "Start again"}
                                            submitUnchanged={!row.enabled}
                                            snapshot={{
                                                revision,
                                                values: { channelId: row.channelId, roleId: row.roleId ?? "" },
                                            }}
                                            operation={(values) => ({
                                                type: "add",
                                                youtubeChannelId: row.youtubeChannelId,
                                                channelId: channelValue(values),
                                                ...mentionValue(values, row.roleId),
                                            })}
                                            fields={(values, edit, disabled) => (
                                                <Split preview={post(values, row)}>
                                                    <PostChannel
                                                        section={props}
                                                        values={values}
                                                        edit={edit}
                                                        disabled={disabled}
                                                    />
                                                    <MentionRole
                                                        section={props}
                                                        values={values}
                                                        edit={edit}
                                                        disabled={disabled}
                                                    />
                                                </Split>
                                            )}
                                        />
                                        <FeedFacts
                                            facts={[
                                                [
                                                    "YouTube tells NeonFlux about new videos",
                                                    row.status.subscribedUntil !== undefined
                                                        ? `Yes, renewed before ${shortTime(row.status.subscribedUntil)}`
                                                        : "Waiting for YouTube to confirm",
                                                ],
                                                ["Last heard from YouTube", momentOf(row.status.lastNotificationAt)],
                                                [
                                                    "Newest video",
                                                    row.status.latestVideo ? (
                                                        <a
                                                            href={`https://www.youtube.com/watch?v=${row.status.latestVideo.videoId}`}
                                                            target="_blank"
                                                            rel="noopener noreferrer"
                                                        >
                                                            {row.status.latestVideo.title}
                                                        </a>
                                                    ) : (
                                                        "Nothing yet"
                                                    ),
                                                ],
                                                ["Channel ID", <code key="id">{row.youtubeChannelId}</code>],
                                            ]}
                                        />
                                        <DraftFold summary="Stop following">
                                            {() => (
                                                <ConfigForm<"youtube">
                                                    {...card}
                                                    embedded
                                                    draftKey={`youtube-remove:${row.youtubeChannelId}`}
                                                    title={`Stop alerts for ${nameOf(row)}`}
                                                    description=""
                                                    submitLabel="Remove channel"
                                                    submitUnchanged
                                                    snapshot={{
                                                        revision,
                                                        values: {},
                                                        context: { channelId: row.channelId, enabled: row.enabled },
                                                    }}
                                                    operation={() => ({
                                                        type: "remove",
                                                        youtubeChannelId: row.youtubeChannelId,
                                                    })}
                                                    fields={() => null}
                                                />
                                            )}
                                        </DraftFold>
                                    </>
                                )}
                            </Item>
                        )
                    })}
                </Items>
            )}
            {!data.configured ? (
                <NotConnected service="YouTube" serverId={props.remote.serverId} />
            ) : saved.length < YOUTUBE_LIMIT ? (
                <Adder
                    label="Follow a YouTube channel"
                    draftKey="Follow a YouTube channel"
                    made={saved.length}
                    open={!data.subscriptions.length}
                >
                    <ConfigForm<"youtube">
                        {...common}
                        embedded
                        title="Follow a YouTube channel"
                        description=""
                        submitLabel="Follow channel"
                        snapshot={{ revision, values: { youtubeChannelId: "", channelId: "", roleId: "" } }}
                        operation={(values) => {
                            const youtubeChannelId = youtubeChannelValue(values.youtubeChannelId)
                            if (used.has(youtubeChannelId))
                                throw new FormInputError("This server already follows that YouTube channel")
                            return {
                                type: "add",
                                youtubeChannelId,
                                channelId: channelValue(values),
                                ...mentionValue(values),
                            }
                        }}
                        fields={(values, edit, disabled) => (
                            <Split preview={post(values)}>
                                <label>
                                    YouTube channel ID
                                    <input
                                        value={String(values.youtubeChannelId)}
                                        placeholder="UC…"
                                        maxLength={200}
                                        disabled={disabled}
                                        onChange={(event) => edit("youtubeChannelId", event.target.value)}
                                    />
                                </label>
                                {typed(values.youtubeChannelId) && (
                                    <p className="field-help">
                                        On the channel's page: more, Share channel, Copy channel ID
                                    </p>
                                )}
                                <PostChannel section={props} values={values} edit={edit} disabled={disabled} />
                                <MentionRole section={props} values={values} edit={edit} disabled={disabled} />
                            </Split>
                        )}
                    />
                </Adder>
            ) : (
                <FeedFull limit={YOUTUBE_LIMIT} unit="YouTube channels" />
            )}
            {data.configured && (
                <p className="field-help">
                    <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer">
                        YouTube's Terms of Service
                    </a>{" "}
                    and{" "}
                    <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">
                        Google's Privacy Policy
                    </a>
                </p>
            )}
        </div>
    )
}

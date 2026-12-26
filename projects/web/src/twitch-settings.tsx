import {
    TWITCH_LIMIT,
    twitchLoginKey,
    isTwitchChannelId,
    twitchLink,
    type TwitchSubscription,
    TWITCH_CHANNEL_ID_HINT,
} from "@neonflux/contracts/twitch"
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
import { Adder, Split, DraftFold, Gone, Named } from "./form-parts"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"

/** Parse a login, @login or Twitch link, with the same numeric-login distinction as chat */
function twitchChannelValue(value: string | boolean | undefined) {
    const text = typeof value === "string" ? value.trim() : "",
        lower = text.toLowerCase(),
        login = /^@[a-z0-9_]{1,25}$/.test(lower) ? lower.slice(1) : lower
    const id = isTwitchChannelId(login) ? login : twitchLink(text)?.twitchChannelId
    if (!id) throw new FormInputError(TWITCH_CHANNEL_ID_HINT)
    return twitchLoginKey(id)
}
const loginOf = (row: TwitchSubscription) => row.status.login ?? row.twitchChannelId.replace(/^pending:/, "")
const nameOf = (row: TwitchSubscription) => row.status.title ?? loginOf(row)
const stopped = (row: TwitchSubscription) => row.status.retrying === false && Boolean(row.status.hubError)

export function TwitchSettings(props: ConfigSectionProps<"twitch">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs }
    const saved = savedRows(data.subscriptions, props.removedDefinitions, (row) => `twitch:${row.twitchChannelId}`),
        used = new Set(
            saved.flatMap((row) => [
                row.twitchChannelId,
                ...(row.status.login ? [twitchLoginKey(row.status.login)] : []),
            ]),
        )
    const post = (values: FormValues, row?: TwitchSubscription) => {
        let login = row ? loginOf(row) : ""
        if (!row)
            try {
                login = twitchChannelValue(values.twitchChannelId).replace(/^pending:/, "")
            } catch {
                // Not a Twitch channel yet
            }
        const name = row ? nameOf(row) : login || "The streamer"
        return (
            <FeedPost
                catalog={props.catalog}
                channelId={values.channelId}
                roleId={values.roleId}
                embed={{
                    title: row?.status.latestStream?.title ?? `${name} is live`,
                    url: `https://www.twitch.tv/${login}`,
                    color: 0x9146ff,
                    author: { name },
                    description: row?.status.latestStream?.game ?? "The game they play",
                    footer: { text: "Twitch" },
                }}
                picture="A picture of the stream"
            />
        )
    }
    return (
        <div className="role-section">
            {data.subscriptions.length > 0 && (
                <Items label="Twitch channels">
                    {data.subscriptions.map((row) => {
                        const key = `twitch:${row.twitchChannelId}`,
                            { missing, card } = rowCard(common, props.removedDefinitions, key),
                            restart = !row.enabled || row.status.retrying === false
                        return (
                            <Item
                                key={row.twitchChannelId}
                                row={key}
                                name={<Named fact={feedPlace(props.catalog, row)}>{nameOf(row)}</Named>}
                                about={
                                    feedStop(row) ??
                                    (stopped(row) ? "Twitch stopped sending news about this channel" : undefined)
                                }
                                mark={feedMark(row, Boolean(row.status.hubError) && !stopped(row))}
                                state={stopped(row) ? "setup" : feedState(row)}
                            >
                                {() => (
                                    <>
                                        <Gone missing={missing} />
                                        <FeedTrouble
                                            problem={row.problem}
                                            error={row.status.hubError}
                                            retrying={row.status.retrying}
                                        />
                                        <ConfigForm<"twitch">
                                            {...card}
                                            embedded
                                            draftKey={key}
                                            title={`Alert channel for ${nameOf(row)}`}
                                            description=""
                                            submitLabel={restart ? "Start again" : "Save channel"}
                                            submitUnchanged={restart}
                                            snapshot={{
                                                revision,
                                                values: { channelId: row.channelId, roleId: row.roleId ?? "" },
                                            }}
                                            operation={(values) => ({
                                                type: "add",
                                                twitchChannelId: row.twitchChannelId,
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
                                                    "Twitch tells NeonFlux about new streams",
                                                    row.status.connected ? "Yes" : "Waiting for Twitch to confirm",
                                                ],
                                                ["Last heard from Twitch", momentOf(row.status.lastNotificationAt)],
                                                [
                                                    "Latest stream",
                                                    row.status.latestStream ? (
                                                        <>
                                                            <a
                                                                href={`https://www.twitch.tv/${loginOf(row)}`}
                                                                target="_blank"
                                                                rel="noopener noreferrer"
                                                            >
                                                                {row.status.latestStream.title}
                                                            </a>
                                                            , {momentOf(row.status.latestStream.publishedAt)}
                                                        </>
                                                    ) : (
                                                        "Nothing yet"
                                                    ),
                                                ],
                                                ["Login", loginOf(row)],
                                            ]}
                                        />
                                        <DraftFold summary="Stop following">
                                            {() => (
                                                <ConfigForm<"twitch">
                                                    {...card}
                                                    embedded
                                                    draftKey={`twitch-remove:${row.twitchChannelId}`}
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
                                                        twitchChannelId: row.twitchChannelId,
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
                <NotConnected service="Twitch" serverId={props.remote.serverId} />
            ) : saved.length < TWITCH_LIMIT ? (
                <Adder
                    label="Follow a Twitch channel"
                    draftKey="Follow a Twitch channel"
                    made={saved.length}
                    open={!data.subscriptions.length}
                >
                    <ConfigForm<"twitch">
                        {...common}
                        embedded
                        title="Follow a Twitch channel"
                        description=""
                        submitLabel="Follow channel"
                        snapshot={{ revision, values: { twitchChannelId: "", channelId: "", roleId: "" } }}
                        operation={(values) => {
                            const twitchChannelId = twitchChannelValue(values.twitchChannelId)
                            if (used.has(twitchChannelId))
                                throw new FormInputError("This server already follows that Twitch channel")
                            return {
                                type: "add",
                                twitchChannelId,
                                channelId: channelValue(values),
                                ...mentionValue(values),
                            }
                        }}
                        fields={(values, edit, disabled) => (
                            <Split preview={post(values)}>
                                <label>
                                    Twitch name or link
                                    <input
                                        value={String(values.twitchChannelId)}
                                        placeholder="twitch.tv/name"
                                        maxLength={200}
                                        disabled={disabled}
                                        onChange={(event) => edit("twitchChannelId", event.target.value)}
                                    />
                                </label>
                                <PostChannel section={props} values={values} edit={edit} disabled={disabled} />
                                <MentionRole section={props} values={values} edit={edit} disabled={disabled} />
                            </Split>
                        )}
                    />
                </Adder>
            ) : (
                <FeedFull limit={TWITCH_LIMIT} unit="Twitch channels" />
            )}
            {data.configured && (
                <p className="field-help">
                    <a
                        href="https://www.twitch.tv/p/en/legal/terms-of-service/"
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        Twitch's Terms of Service
                    </a>{" "}
                    and{" "}
                    <a
                        href="https://www.twitch.tv/p/en/legal/privacy-notice/"
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        Twitch's Privacy Notice
                    </a>
                </p>
            )}
        </div>
    )
}

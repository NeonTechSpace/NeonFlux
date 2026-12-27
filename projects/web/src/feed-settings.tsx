import {
    FEED_ACCOUNT_HINTS,
    FEED_LIMIT,
    GAME_STORES,
    isGameStore,
    feedAccountKey,
    feedPendingHandle,
    feedProviderNames,
    type FeedProvider,
    type FeedSubscription,
    type GameStore,
} from "@neonflux/contracts/feeds"
import { ConfigForm, rowCard, savedRows } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import {
    channelValue,
    FeedFacts,
    FeedFull,
    feedPlace,
    FeedPost,
    feedState,
    feedStop,
    FeedTrouble,
    momentOf,
    MentionRole,
    mentionValue,
    PostChannel,
} from "./feed-parts"
import { Item, Items } from "./page-parts"
import { Adder, Choices, Picks, Split, DraftFold, Gone, Named } from "./form-parts"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"

const feedColors: Record<FeedProvider, number> = {
    bluesky: 0x1185fe,
    x: 0x000000,
    steam: 0x249ee4,
    epic: 0x9675ff,
    gog: 0x86328a,
}
function accountValue(provider: FeedProvider, value: string | boolean | undefined) {
    const key = feedAccountKey(provider, typeof value === "string" ? value : "")
    if (!key) throw new FormInputError(FEED_ACCOUNT_HINTS[provider])
    return key
}
const handleOf = (row: FeedSubscription) => row.status.handle ?? feedPendingHandle(row.accountId) ?? row.accountId
const keyOf = (row: FeedSubscription) => `feed:${row.provider}:${row.accountId}`
type Edit = (key: string, value: string | boolean) => void

export function FeedSettings(props: ConfigSectionProps<"feeds"> & { gameAlerts?: boolean }) {
    return props.gameAlerts ? <GameAlerts {...props} /> : <SocialFeeds {...props} />
}

function SocialFeeds(props: ConfigSectionProps<"feeds">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs }
    const saved = savedRows(data.subscriptions, props.removedDefinitions, keyOf),
        rows = data.subscriptions.filter((row) => !isGameStore(row.provider)),
        used = new Set(
            saved.flatMap((row) => [
                `${row.provider}:${row.accountId}`,
                ...(row.status.handle ? [`${row.provider}:pending:${row.status.handle}`] : []),
            ]),
        )
    const post = (values: FormValues, provider: FeedProvider, name: string) => (
        <FeedPost
            catalog={props.catalog}
            channelId={values.channelId}
            roleId={values.roleId}
            embed={{
                title: "New post",
                color: feedColors[provider],
                author: { name },
                description: "What they wrote. Replies, reposts and sensitive posts are left out",
                footer: { text: feedProviderNames[provider] },
            }}
            picture="Their picture, if there is one"
        />
    )
    return (
        <div className="role-section">
            {data.xPaused && (
                <p className="notice" role="status">
                    NeonFlux used its X reads for this month, so X accounts go on next month
                </p>
            )}
            {rows.length > 0 && (
                <Items label="Accounts">
                    {rows.map((row) => {
                        const key = keyOf(row),
                            { missing, card } = rowCard(common, props.removedDefinitions, key),
                            service = feedProviderNames[row.provider],
                            label = `${service}: ${row.status.name ? `${row.status.name} (${handleOf(row)})` : handleOf(row)}`,
                            unavailable = row.provider === "x" && !data.xConfigured
                        return (
                            <Item
                                key={key}
                                row={key}
                                name={
                                    <Named fact={`on ${service} ${feedPlace(props.catalog, row)}`}>
                                        {row.status.name ?? handleOf(row)}
                                    </Named>
                                }
                                about={unavailable ? "X is not connected" : feedStop(row)}
                                state={
                                    unavailable ? "off" : row.status.stopped && row.enabled ? "setup" : feedState(row)
                                }
                            >
                                {() => (
                                    <>
                                        <Gone missing={missing} />
                                        <FeedTrouble
                                            problem={row.problem}
                                            error={row.status.error}
                                            retrying={!row.status.stopped}
                                        />
                                        <ConfigForm<"feeds">
                                            {...card}
                                            embedded
                                            draftKey={key}
                                            title={`Post channel for ${label}`}
                                            description=""
                                            submitLabel={row.enabled ? "Save channel" : "Start again"}
                                            submitUnchanged={!row.enabled}
                                            snapshot={{
                                                revision,
                                                values: { channelId: row.channelId, roleId: row.roleId ?? "" },
                                            }}
                                            operation={(values) => ({
                                                type: "add",
                                                provider: row.provider,
                                                accountId: row.accountId,
                                                channelId: channelValue(values),
                                                ...mentionValue(values, row.roleId),
                                            })}
                                            fields={(values, edit, disabled) => (
                                                <Split
                                                    preview={post(
                                                        values,
                                                        row.provider,
                                                        row.status.name
                                                            ? `${row.status.name} (@${handleOf(row)})`
                                                            : `@${handleOf(row)}`,
                                                    )}
                                                >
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
                                                [`Last look at ${service}`, momentOf(row.status.lastReadAt)],
                                                ["Their latest post", momentOf(row.status.lastItemAt)],
                                                ["Last sent here", momentOf(row.status.lastPostAt)],
                                            ]}
                                        />
                                        <DraftFold summary="Stop following">
                                            {() => (
                                                <ConfigForm<"feeds">
                                                    {...card}
                                                    embedded
                                                    draftKey={`feed-remove:${row.provider}:${row.accountId}`}
                                                    title={`Stop posts of ${label}`}
                                                    description=""
                                                    submitLabel="Remove account"
                                                    submitUnchanged
                                                    snapshot={{
                                                        revision,
                                                        values: {},
                                                        context: { channelId: row.channelId, enabled: row.enabled },
                                                    }}
                                                    operation={() => ({
                                                        type: "remove",
                                                        provider: row.provider,
                                                        accountId: row.accountId,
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
            {saved.length < FEED_LIMIT ? (
                <Adder label="Follow an account" draftKey="Follow an account" made={saved.length} open={!rows.length}>
                    <ConfigForm<"feeds">
                        {...common}
                        embedded
                        title="Follow an account"
                        description=""
                        submitLabel="Follow account"
                        snapshot={{ revision, values: { provider: "bluesky", account: "", channelId: "", roleId: "" } }}
                        operation={(values) => {
                            const provider: FeedProvider = values.provider === "x" ? "x" : "bluesky"
                            if (provider === "x" && !data.xConfigured)
                                throw new FormInputError(
                                    "X is not connected. The person who hosts this bot has to add a key",
                                )
                            const accountId = accountValue(provider, values.account)
                            if (used.has(`${provider}:${accountId}`))
                                throw new FormInputError("This server already follows that account")
                            return {
                                type: "add",
                                provider,
                                accountId,
                                channelId: channelValue(values),
                                ...mentionValue(values),
                            }
                        }}
                        fields={(values, edit, disabled) => {
                            const provider = values.provider === "x" ? "x" : "bluesky",
                                typed = String(values.account).trim()
                            return (
                                <Split
                                    preview={post(
                                        values,
                                        provider,
                                        typed ? `@${typed.split("/").at(-1)!.replace(/^@/, "")}` : "The account",
                                    )}
                                >
                                    {data.xConfigured ? (
                                        <Choices
                                            label="Service"
                                            value={provider}
                                            options={[
                                                { value: "bluesky", label: "Bluesky" },
                                                { value: "x", label: "X" },
                                            ]}
                                            disabled={disabled}
                                            onChange={(value) => edit("provider", value)}
                                        />
                                    ) : null}
                                    <label>
                                        {provider === "x" ? "X name or link" : "Bluesky handle or link"}
                                        <input
                                            value={String(values.account)}
                                            placeholder={provider === "x" ? "x.com/name" : "name.bsky.social"}
                                            maxLength={200}
                                            disabled={disabled}
                                            onChange={(event) => edit("account", event.target.value)}
                                        />
                                    </label>
                                    {!data.xConfigured && (
                                        <p className="field-help">X needs a key from whoever hosts this bot</p>
                                    )}
                                    <PostChannel section={props} values={values} edit={edit} disabled={disabled} />
                                    <MentionRole section={props} values={values} edit={edit} disabled={disabled} />
                                </Split>
                            )
                        }}
                    />
                </Adder>
            ) : (
                <FeedFull limit={FEED_LIMIT} unit="accounts and game stores together" />
            )}
        </div>
    )
}

const regions = [
    { value: "DE", label: "Germany" },
    { value: "US", label: "United States" },
]
function GameAlerts(props: ConfigSectionProps<"feeds">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs }
    const rows = data.subscriptions.filter((row): row is FeedSubscription & { provider: GameStore } =>
            isGameStore(row.provider),
        ),
        // As many as the server has room for
        left = GAME_STORES.filter((store) => !rows.some((row) => row.provider === store)).slice(
            0,
            Math.max(FEED_LIMIT - data.subscriptions.length, 0),
        ),
        chosen = (values: FormValues) => left.filter((store) => values[store])
    const options = (values: FormValues) => ({
        gameOptions: { trials: Boolean(values.trials), dlc: Boolean(values.dlc) },
    })
    const operation = (provider: GameStore, region: string, values: FormValues, current?: string) => ({
        type: "add" as const,
        provider,
        accountId: `games:${region.toLowerCase()}`,
        channelId: channelValue(values),
        ...mentionValue(values, current),
        ...(provider === "steam" ? options(values) : {}),
    })
    const post = (values: FormValues, store: GameStore, region: string) => (
        <FeedPost
            catalog={props.catalog}
            channelId={values.channelId}
            roleId={values.roleId}
            embed={{
                title: "The name of the game",
                color: feedColors[store],
                author: { name: `Free to keep · ${feedProviderNames[store]}` },
                description: `~~19.99~~ → **Free**\nKeep it in your library after claiming\nClaim by Thursday, 17:00\n[Open ${feedProviderNames[store]}](https://store.example)`,
                footer: {
                    text: `${feedProviderNames[store]} · ${region}${store === "steam" ? " · Discovery by FreeSteamGames.now" : ""}`,
                },
            }}
            picture="The game's picture"
        />
    )
    const extras = (values: FormValues, edit: Edit, disabled: boolean, of = "") => (
        <>
            <label>
                <input
                    type="checkbox"
                    checked={Boolean(values.trials)}
                    disabled={disabled}
                    onChange={(event) => edit("trials", event.target.checked)}
                />
                Free weekends{of} too
            </label>
            <label>
                <input
                    type="checkbox"
                    checked={Boolean(values.dlc)}
                    disabled={disabled}
                    onChange={(event) => edit("dlc", event.target.checked)}
                />
                Add-ons for games you own{of} too
            </label>
        </>
    )
    return (
        <div className="role-section">
            {rows.length > 0 && (
                <Items label="Game stores">
                    {rows.map((row) => {
                        const store = feedProviderNames[row.provider],
                            region = row.accountId.slice(-2).toUpperCase(),
                            key = keyOf(row),
                            { missing, card } = rowCard(common, props.removedDefinitions, key)
                        return (
                            <Item
                                key={key}
                                row={key}
                                name={<Named fact={feedPlace(props.catalog, row)}>{store}</Named>}
                                about={feedStop(row)}
                                state={feedState(row)}
                            >
                                {() => (
                                    <>
                                        <Gone missing={missing} />
                                        <FeedTrouble
                                            problem={row.problem}
                                            error={row.status.error}
                                            retrying={!row.status.stopped}
                                        />
                                        <ConfigForm<"feeds">
                                            {...card}
                                            embedded
                                            title={store}
                                            draftKey={"freegames:" + row.provider}
                                            description=""
                                            snapshot={{
                                                revision,
                                                values: {
                                                    channelId: row.channelId,
                                                    roleId: row.roleId ?? "",
                                                    trials: row.gameOptions?.trials ?? false,
                                                    dlc: row.gameOptions?.dlc ?? false,
                                                },
                                            }}
                                            submitLabel={row.enabled ? "Save alerts" : "Start again"}
                                            submitUnchanged={!row.enabled}
                                            operation={(values) => operation(row.provider, region, values, row.roleId)}
                                            fields={(values, edit, disabled) => (
                                                <Split preview={post(values, row.provider, region)}>
                                                    <PostChannel
                                                        section={props}
                                                        values={values}
                                                        edit={edit}
                                                        disabled={disabled}
                                                        forums={false}
                                                    />
                                                    <MentionRole
                                                        section={props}
                                                        values={values}
                                                        edit={edit}
                                                        disabled={disabled}
                                                    />
                                                    {row.provider === "steam" && extras(values, edit, disabled)}
                                                </Split>
                                            )}
                                        />
                                        <FeedFacts
                                            facts={[
                                                [`Last look at ${store}`, momentOf(row.status.lastReadAt)],
                                                ["Free games right now", row.status.activeFullGames ?? "Not known yet"],
                                                ["Last sent here", momentOf(row.status.lastPostAt)],
                                                [
                                                    "Store of",
                                                    regions.find((item) => item.value === region)?.label ?? region,
                                                ],
                                            ]}
                                        />
                                        <DraftFold summary="Stop or change the country">
                                            {() => (
                                                <ConfigForm<"feeds">
                                                    {...card}
                                                    embedded
                                                    draftKey={"freegames-stop:" + row.provider}
                                                    title={"Stop " + store}
                                                    submitLabel="Remove store"
                                                    submitUnchanged
                                                    description="For another country, remove the store and follow it again"
                                                    snapshot={{
                                                        revision,
                                                        values: {},
                                                        context: { region, channelId: row.channelId },
                                                    }}
                                                    operation={() => ({
                                                        type: "remove",
                                                        provider: row.provider,
                                                        accountId: row.accountId,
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
            {rows.length === GAME_STORES.length ? null : !left.length ? (
                <FeedFull limit={FEED_LIMIT} unit="accounts and game stores together" />
            ) : (
                <Adder
                    label={left.length > 1 ? "Follow game stores" : `Follow ${feedProviderNames[left[0]!]}`}
                    draftKey="Follow a store"
                    made={rows.length}
                    open={!rows.length}
                >
                    <ConfigForm<"feeds">
                        {...common}
                        embedded
                        title="Follow a store"
                        description=""
                        submitLabel="Follow"
                        snapshot={{
                            revision,
                            values: {
                                ...Object.fromEntries(left.map((store) => [store, true])),
                                // Another store most often goes where the first one does
                                region: rows[0]?.accountId.slice(-2).toUpperCase() ?? "DE",
                                channelId: rows[0]?.channelId ?? "",
                                roleId: rows[0]?.roleId ?? "",
                                trials: false,
                                dlc: false,
                            },
                        }}
                        operation={(values) => {
                            const [store, ...also] = chosen(values)
                            if (!store) throw new FormInputError("Choose at least one store")
                            return {
                                ...operation(store, String(values.region), values),
                                ...(also.length ? { also } : {}),
                                ...(also.includes("steam") ? options(values) : {}),
                            }
                        }}
                        fields={(values, edit, disabled) => (
                            <Split preview={post(values, chosen(values)[0] ?? left[0]!, String(values.region))}>
                                {left.length > 1 && (
                                    <Picks
                                        label="Stores"
                                        values={chosen(values)}
                                        options={left.map((name) => ({ value: name, label: feedProviderNames[name] }))}
                                        disabled={disabled}
                                        onChange={edit}
                                    />
                                )}
                                <PostChannel
                                    section={props}
                                    values={values}
                                    edit={edit}
                                    disabled={disabled}
                                    forums={false}
                                />
                                <MentionRole section={props} values={values} edit={edit} disabled={disabled} />
                                <Choices
                                    label="Country of the store"
                                    value={String(values.region)}
                                    options={regions}
                                    disabled={disabled}
                                    onChange={(value) => edit("region", value)}
                                />
                                {chosen(values).includes("steam") &&
                                    extras(values, edit, disabled, left.length > 1 ? " on Steam" : "")}
                            </Split>
                        )}
                    />
                </Adder>
            )}
        </div>
    )
}

import type { DashboardCatalog } from "@neonflux/backend/dashboard-contracts"
import { ChannelType } from "@neontechspace/fluxerly/core"
import {
    BOARD_IGNORE_LIMIT,
    BOARD_LIMIT,
    BOARD_THRESHOLD_DEFAULT,
    BOARD_THRESHOLD_MAX,
    isBoardEmoji,
    type Board,
} from "@neonflux/contracts/boards"
import { isName } from "@neonflux/contracts/common"
import { publicationChannels } from "./catalog-options"
import { ConfigForm, rowCard, savedRows } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { idsValue } from "./configuration-values"
import { Item, Items } from "./page-parts"
import {
    Adder,
    Amount,
    channelName,
    Fold,
    Mark,
    NumberAmount,
    plural,
    Posted,
    PowerForm,
    snapshotOf,
    Split,
    useSteps,
} from "./form-parts"
import { SearchPicker } from "./search-picker"
import { FormInputError, SettingsForm } from "./settings-form"
import type { FormSaveMeta, FormValues } from "./settings-form"

const emojis = [
    { value: "⭐", label: "⭐", name: "stars" },
    { value: "😂", label: "😂", name: "funny" },
    { value: "🔥", label: "🔥", name: "hot" },
    { value: "💜", label: "💜", name: "loved" },
]
const thresholds = ["3", "5", "10"].map((value) => ({ value, label: value }))

function emojiValue(values: FormValues) {
    const value = String(values.emoji ?? "").trim()
    if (!isBoardEmoji(value))
        throw new FormInputError("Enter one emoji, such as ⭐, or a custom emoji's markup, such as <:party:123>")
    return value
}
function thresholdValue(values: FormValues) {
    const value = Number(values.threshold)
    if (!Number.isInteger(value) || value < 1 || value > BOARD_THRESHOLD_MAX)
        throw new FormInputError(`Enter a number of reactions from 1 to ${BOARD_THRESHOLD_MAX}`)
    return value
}
function channelValue(values: FormValues) {
    if (typeof values.channelId !== "string" || !values.channelId)
        throw new FormInputError("Choose a channel for the posts")
    return values.channelId
}
/** A name for commands, made from the emoji */
function boardName(emoji: string, taken: readonly string[]) {
    const base = emojis.find((option) => option.value === emoji)?.name ?? "board"
    let name = base
    for (let no = 2; taken.includes(name); no++) name = `${base}-${no}`
    return name
}
const problems = {
    channel: "Its channel is gone or is not a text or announcement channel. Choose another one and save",
    permission:
        "NeonFlux cannot post in its channel. Give NeonFlux View channel, Send messages and Embed links there, then save to turn it back on",
}

function BoardFields({
    values,
    edit,
    disabled,
    section,
}: {
    values: FormValues
    edit: (key: string, value: string) => void
    disabled: boolean
    section: ConfigSectionProps<"boards">
}) {
    return (
        <>
            <Amount
                label="Emoji"
                value={String(values.emoji)}
                options={emojis}
                disabled={disabled}
                onChange={(value) => edit("emoji", value)}
            >
                <label>
                    Any other emoji, also custom ones as &lt;:party:123&gt;
                    <input
                        value={String(values.emoji)}
                        maxLength={64}
                        disabled={disabled}
                        onChange={(event) => edit("emoji", event.target.value)}
                    />
                </label>
            </Amount>
            <NumberAmount
                label="Reactions a message needs"
                field="Number of reactions"
                value={String(values.threshold)}
                options={thresholds}
                min={1}
                max={BOARD_THRESHOLD_MAX}
                disabled={disabled}
                onChange={(value) => edit("threshold", value)}
            />
            <SearchPicker
                catalog
                label="Channel for the posts"
                options={publicationChannels(section.catalog)}
                loading={section.catalogLoading}
                allowManual={section.catalogError}
                value={values.channelId ? [String(values.channelId)] : []}
                disabled={disabled}
                onChange={(ids) => edit("channelId", ids[0] ?? "")}
            />
        </>
    )
}
function BoardPost({ values, catalog }: { values: FormValues; catalog: DashboardCatalog | undefined }) {
    const emoji = String(values.emoji || "⭐")
    return (
        <Posted
            channel={values.channelId ? channelName(catalog, String(values.channelId)) : undefined}
            message={{
                content: "",
                embed: {
                    author: { name: "Rin" },
                    description: "The new map is ready! Three weekends of work, all by hand",
                    fields: [
                        { name: "Reactions", value: `${emoji} ${values.threshold || "?"}`, inline: true },
                        { name: "Original", value: "Jump to the message", inline: true },
                    ],
                },
            }}
        />
    )
}

export function BoardSettings(props: ConfigSectionProps<"boards">) {
    const { data, jobs } = props.remote,
        snapshot = snapshotOf(props.remote),
        common = { queue: props.queue, connected: props.connected, jobs },
        run = useSteps(props)
    const saved = savedRows(data.boards, props.removedDefinitions, (row: Board) => `board:${row.name}`),
        names = saved.map((row) => row.name)
    /** Sends what changed about a board, then each channel left out or taken back in */
    const save = (row: Board, values: FormValues, expectedRevision: number, meta: FormSaveMeta) => {
        const changed = (key: string) => values[key] !== meta.baseValues[key],
            left = idsValue(values.ignored, BOARD_IGNORE_LIMIT, "channels to leave out"),
            before = JSON.parse(String(meta.baseValues.ignored)) as string[]
        const patch = {
            ...(changed("emoji") ? { emoji: emojiValue(values) } : {}),
            ...(changed("threshold") ? { threshold: thresholdValue(values) } : {}),
            ...(changed("channelId") || row.problem ? { channelId: channelValue(values) } : {}),
            ...(changed("selfReactions") ? { selfReactions: Boolean(values.selfReactions) } : {}),
            ...(changed("bots") ? { bots: Boolean(values.bots) } : {}),
        }
        const ignore = (ids: string[], ignored: boolean) =>
            ids.map((channelId) => () => ({ type: "ignore" as const, name: row.name, channelId, ignored }))
        return run(
            [
                ...(Object.keys(patch).length ? [() => ({ type: "set" as const, name: row.name, ...patch })] : []),
                ...ignore(
                    before.filter((id) => !left.includes(id)),
                    false,
                ),
                ...ignore(
                    left.filter((id) => !before.includes(id)),
                    true,
                ),
            ],
            expectedRevision,
        )
    }
    return (
        <div className="role-section">
            <PowerForm<"boards">
                section={props}
                title="Boards"
                on={data.enabled}
                operation={(enabled) => ({ type: "module", enabled })}
            />
            {data.boards.length > 0 && (
                <Items label="Boards">
                    {data.boards.map((row) => {
                        const key = `board:${row.name}`,
                            { card } = rowCard(common, props.removedDefinitions, key)
                        return (
                            <Item
                                key={row.name}
                                row={key}
                                name={`${row.emoji.startsWith("<") ? "" : `${row.emoji} `}${row.name}`}
                                about={`From ${plural(row.threshold, "reaction")} into #${channelName(props.catalog, row.channelId)}${row.posted ? ` · ${plural(row.posted, "post")} so far` : ""}`}
                                {...(row.problem
                                    ? { mark: <Mark tone="setup">Stopped</Mark> }
                                    : { state: data.enabled ? ("on" as const) : ("off" as const) })}
                            >
                                {() => (
                                    <>
                                        {row.problem && <p className="notice">{problems[row.problem]}</p>}
                                        <SettingsForm
                                            {...card}
                                            embedded
                                            draftKey={key}
                                            title={`Settings of ${row.name}`}
                                            description=""
                                            submitLabel={row.problem ? "Save and turn on" : "Save changes"}
                                            submitUnchanged={Boolean(row.problem)}
                                            fieldLabels={{
                                                threshold: "Reactions a message needs",
                                                channelId: "Channel for the posts",
                                                selfReactions: "An author's own reaction counts",
                                                bots: "Messages of bots and webhooks can make it too",
                                                ignored: "Channels to leave out",
                                            }}
                                            snapshot={{
                                                ...snapshot,
                                                values: {
                                                    emoji: row.emoji,
                                                    threshold: String(row.threshold),
                                                    channelId: row.channelId,
                                                    selfReactions: row.selfReactions,
                                                    bots: row.bots,
                                                    ignored: JSON.stringify(row.ignoredChannelIds),
                                                },
                                            }}
                                            save={async (values, expectedRevision, meta) =>
                                                save(row, values, expectedRevision, meta)
                                            }
                                            fields={(values, edit, disabled) => (
                                                <Split preview={<BoardPost values={values} catalog={props.catalog} />}>
                                                    <BoardFields
                                                        values={values}
                                                        edit={edit}
                                                        disabled={disabled}
                                                        section={props}
                                                    />
                                                    <Fold summary="More options">
                                                        <SearchPicker
                                                            catalog
                                                            multiple
                                                            label="Channels to leave out"
                                                            options={
                                                                props.catalog?.channels.filter(
                                                                    (channel) => channel.type !== ChannelType.Category,
                                                                ) ?? []
                                                            }
                                                            loading={props.catalogLoading}
                                                            allowManual={props.catalogError}
                                                            value={JSON.parse(String(values.ignored)) as string[]}
                                                            disabled={disabled}
                                                            onChange={(ids) => edit("ignored", JSON.stringify(ids))}
                                                        />
                                                        <label>
                                                            <input
                                                                type="checkbox"
                                                                checked={Boolean(values.selfReactions)}
                                                                disabled={disabled}
                                                                onChange={(event) =>
                                                                    edit("selfReactions", event.target.checked)
                                                                }
                                                            />
                                                            An author's own reaction counts
                                                        </label>
                                                        <label>
                                                            <input
                                                                type="checkbox"
                                                                checked={Boolean(values.bots)}
                                                                disabled={disabled}
                                                                onChange={(event) => edit("bots", event.target.checked)}
                                                            />
                                                            Messages of bots and webhooks can make it too
                                                        </label>
                                                    </Fold>
                                                </Split>
                                            )}
                                        />
                                        <div className="play-acts">
                                            <ConfigForm<"boards">
                                                {...card}
                                                embedded
                                                draftKey={`board-remove:${row.name}`}
                                                title={`Remove ${row.name}`}
                                                description=""
                                                submitLabel="Remove board"
                                                submitUnchanged
                                                snapshot={{ ...snapshot, values: {}, context: { emoji: row.emoji } }}
                                                operation={() => ({ type: "remove", name: row.name })}
                                                fields={() => null}
                                            />
                                        </div>
                                    </>
                                )}
                            </Item>
                        )
                    })}
                </Items>
            )}
            {saved.length < BOARD_LIMIT ? (
                <Adder label="New board" open={!data.boards.length} draftKey="Add a board" made={saved.length}>
                    <ConfigForm<"boards">
                        {...common}
                        embedded
                        title="Add a board"
                        description=""
                        submitLabel="Create board"
                        fieldLabels={{ channelId: "Channel for the posts", threshold: "Reactions a message needs" }}
                        snapshot={{
                            ...snapshot,
                            values: {
                                emoji: "⭐",
                                threshold: String(BOARD_THRESHOLD_DEFAULT),
                                channelId: "",
                                name: "",
                            },
                        }}
                        operation={(values) => {
                            const emoji = emojiValue(values),
                                name =
                                    String(values.name ?? "")
                                        .trim()
                                        .toLowerCase() || boardName(emoji, names)
                            if (!isName(name))
                                throw new FormInputError(
                                    "Name the board with up to 32 letters, digits, _ or -, such as stars",
                                )
                            return {
                                type: "add",
                                name,
                                emoji,
                                channelId: channelValue(values),
                                threshold: thresholdValue(values),
                            }
                        }}
                        fields={(values, edit, disabled) => (
                            <Split preview={<BoardPost values={values} catalog={props.catalog} />}>
                                <BoardFields values={values} edit={edit} disabled={disabled} section={props} />
                                <label>
                                    Name
                                    <input
                                        value={String(values.name)}
                                        maxLength={32}
                                        placeholder={boardName(String(values.emoji).trim(), names)}
                                        disabled={disabled}
                                        onChange={(event) => edit("name", event.target.value)}
                                    />
                                </label>
                            </Split>
                        )}
                    />
                </Adder>
            ) : (
                <p className="notice">A server can have {BOARD_LIMIT} boards. Remove one to add another</p>
            )}
        </div>
    )
}

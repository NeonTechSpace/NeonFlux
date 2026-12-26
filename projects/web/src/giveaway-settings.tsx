import {
    GIVEAWAY_EMOJI,
    GIVEAWAY_ENTRANTS_TEXT,
    GIVEAWAY_LENGTH_SECONDS,
    GIVEAWAY_PRIZE_LENGTH,
    GIVEAWAY_RUNNING,
    GIVEAWAY_WINNERS,
    giveawayCard,
    isGiveawayPrize,
    noWinnersText,
    type Giveaway,
    type GiveawayProblem,
} from "@neonflux/contracts/giveaways"
import type { ReactNode } from "react"
import { publicationChannels, selectableRoles } from "./catalog-options"
import { ConfigForm, ConfigurationPages, rowCard } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { NumberField } from "./configuration-fields"
import { confirmValue, durationValue, numberValue } from "./configuration-values"
import { Item, Items } from "./page-parts"
import {
    Adder,
    Amount,
    channelName,
    Mark,
    NumberAmount,
    Plain,
    plural,
    Posted,
    PowerForm,
    readable,
    shortTime,
    snapshotOf,
    Split,
} from "./form-parts"
import { SearchPicker } from "./search-picker"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"

const problems = (prefix: string): Record<GiveawayProblem, string> => ({
    channel: "Its channel is gone or cannot hold it, so it ended",
    card: "Its post was deleted, so it ended",
    permission: "NeonFlux needs View channel, Add reactions and Read message history there. It tries again on its own",
    role: "The role needed to win was deleted, so nobody can win. End it to draw without the role, or cancel it",
    "post-failed": "Fluxer refused its post, so it never started",
    "post-late": "Its end passed before it could be posted, so it ended with no entries. Start it again",
    "post-uncertain":
        "NeonFlux does not know whether it was posted. Check it under Problems, and it is never posted twice",
    "result-failed": "Fluxer refused the update of its post, so the post does not show this",
    "result-uncertain": `NeonFlux does not know whether its post was updated, and never updates it twice. ${prefix}giveaway show reads the post`,
    reaction: "NeonFlux could not add the entry emoji. Members can add it themselves, or give NeonFlux Add reactions",
})
const lengths = [
    { value: "1h", label: "1 hour" },
    { value: "24h", label: "1 day" },
    { value: "3d", label: "3 days" },
    { value: "7d", label: "1 week" },
]
const winnerCounts = ["1", "2", "3", "5"].map((value) => ({ value, label: value }))
const person = (id: string) => `Member ${id}`

function stateMark(row: Giveaway) {
    if (row.state === "cancelled") return <Mark tone="off">Cancelled</Mark>
    if (row.state === "ended") return <Mark tone="off">{row.phase === "done" ? "Ended" : "Drawing winners"}</Mark>
    if (row.phase === "post" || row.phase === "sending") return <Mark tone="setup">Being posted</Mark>
    return row.phase === "blocked" ? <Mark tone="setup">Needs a look</Mark> : <Mark tone="on">Running</Mark>
}
function Winners({ row, prefix }: { row: Giveaway; prefix: string }) {
    const missed = row.winners.filter((winner) => winner.dm === "failed" || winner.dm === "uncertain")
    return (
        <section aria-label={`Status of giveaway ${row.giveawayNo}`} className="play-facts">
            {row.problem && <p className="notice">{problems(prefix)[row.problem]}</p>}
            <dl>
                <div>
                    <dt>{row.state === "running" ? "Winners" : "Won by"}</dt>
                    <dd>
                        {row.winners.length
                            ? row.winners.map((winner) => person(winner.userId)).join(", ")
                            : noWinnersText(row)}
                    </dd>
                </div>
                {row.entrants !== undefined && (
                    <div>
                        <dt>Entries</dt>
                        <dd>
                            {row.entrants.toLocaleString("en")}
                            {row.capped
                                ? `. Only the first ${GIVEAWAY_ENTRANTS_TEXT} entries by account age were read`
                                : ""}
                        </dd>
                    </div>
                )}
                {missed.length > 0 && (
                    <div>
                        <dt>Not reached by DM</dt>
                        <dd>{missed.map((winner) => person(winner.userId)).join(", ")}</dd>
                    </div>
                )}
            </dl>
        </section>
    )
}
/** The post members would see, or a plain one while the length is not readable yet */
function draftCard(values: FormValues, giveawayNo: number, requiredRoleId: string | null) {
    let seconds = 86400
    try {
        seconds = durationValue(values.duration, ...GIVEAWAY_LENGTH_SECONDS, "length")
    } catch {
        // The form names what is wrong with the length once it is sent
    }
    return giveawayCard({
        giveawayNo,
        hostId: "1",
        channelId: "1",
        prize: String(values.prize).trim() || "Your prize",
        winnerCount: Number(values.winners) || 1,
        ...(requiredRoleId ? { requiredRoleId } : {}),
        endsAt: Date.now() + seconds * 1000,
        createdAt: Date.now(),
        state: "running",
        phase: "wait",
        winners: [],
    })
}

/** The card with names and times in place of the mentions and timestamps only Fluxer shows */
const shownCard = ({ embed }: ReturnType<typeof draftCard>, catalog: ConfigSectionProps<"giveaways">["catalog"]) => ({
    content: "",
    embed: {
        ...embed,
        fields: (embed?.fields ?? []).map((field) => ({
            ...field,
            value: readable(field.value, catalog, { "1": "you" }),
        })),
    },
})

/** The tick without which nothing that members notice and nobody can take back happens */
function Confirm({
    values,
    edit,
    disabled,
    children,
}: {
    values: FormValues
    edit: (key: string, value: boolean) => void
    disabled: boolean
    children: ReactNode
}) {
    return (
        <label className="confirm-check">
            <input
                type="checkbox"
                checked={Boolean(values.confirm)}
                disabled={disabled}
                onChange={(event) => edit("confirm", event.target.checked)}
            />
            {children}
        </label>
    )
}
export function GiveawaySettingsSection(props: ConfigSectionProps<"giveaways">) {
    const { data, jobs } = props.remote,
        snapshot = snapshotOf(props.remote),
        common = { queue: props.queue, connected: props.connected, jobs },
        picks = { catalog: true, loading: props.catalogLoading, allowManual: props.catalogError },
        { enabled, requiredRoleId } = data.settings
    const running = data.running ?? data.giveaways.filter((row) => row.state === "running").length,
        open = data.giveaways.filter((row) => row.state === "running"),
        finished = data.giveaways.filter((row) => row.state !== "running"),
        nextNo = Math.max(0, ...data.giveaways.map((row) => row.giveawayNo)) + 1
    const item = (row: Giveaway) => {
        const key = `giveaway:${row.giveawayNo}`,
            { card } = rowCard(common, props.removedDefinitions, key),
            place = `#${channelName(props.catalog, row.channelId)}`
        return (
            <Item
                key={row.giveawayNo}
                row={key}
                name={row.prize}
                mark={stateMark(row)}
                about={
                    row.state === "running"
                        ? `Ends ${shortTime(row.endsAt)} · ${plural(row.winnerCount, "winner")} · ${place}`
                        : row.state === "cancelled"
                          ? place
                          : `${row.winners.length ? plural(row.winners.length, "winner") : "No winner"} · ${place}`
                }
            >
                {() => (
                    <>
                        <Winners row={row} prefix={props.prefix ?? "!"} />
                        {row.state === "ended" && row.phase === "done" && row.messageId && (
                            <ConfigForm<"giveaways">
                                {...card}
                                embedded
                                draftKey={`giveaway-reroll:${row.giveawayNo}`}
                                title="Draw again"
                                description=""
                                submitLabel="Draw new winners"
                                submitUnchanged
                                snapshot={{
                                    ...snapshot,
                                    values: { count: String(row.winnerCount), confirm: false },
                                }}
                                operation={(values) => {
                                    confirmValue(values.confirm, "drawing again")
                                    return {
                                        type: "reroll",
                                        giveawayNo: row.giveawayNo,
                                        count: numberValue(
                                            values.count,
                                            ...GIVEAWAY_WINNERS,
                                            "the number of new winners",
                                        ),
                                    }
                                }}
                                fields={(values, edit, disabled) => (
                                    <>
                                        <NumberField
                                            label="New winners"
                                            value={String(values.count)}
                                            min={GIVEAWAY_WINNERS[0]}
                                            max={GIVEAWAY_WINNERS[1]}
                                            disabled={disabled}
                                            required={false}
                                            onChange={(value) => edit("count", value)}
                                        />
                                        <Confirm values={values} edit={edit} disabled={disabled}>
                                            Others win in place of the ones above. This cannot be undone
                                        </Confirm>
                                    </>
                                )}
                            />
                        )}
                        {row.state === "running" && (
                            <div className="play-acts">
                                {row.phase === "wait" && (
                                    <ConfigForm<"giveaways">
                                        {...card}
                                        embedded
                                        draftKey={`giveaway-end:${row.giveawayNo}`}
                                        title="End now"
                                        description=""
                                        submitLabel="Draw winners now"
                                        submitUnchanged
                                        snapshot={{ ...snapshot, values: { confirm: false } }}
                                        operation={(values) => {
                                            confirmValue(values.confirm, "ending it now")
                                            return { type: "end", giveawayNo: row.giveawayNo }
                                        }}
                                        fields={(values, edit, disabled) => (
                                            <Confirm values={values} edit={edit} disabled={disabled}>
                                                It ends now for everyone, and nobody can enter anymore
                                            </Confirm>
                                        )}
                                    />
                                )}
                                <ConfigForm<"giveaways">
                                    {...card}
                                    embedded
                                    draftKey={`giveaway-cancel:${row.giveawayNo}`}
                                    title="Cancel"
                                    description=""
                                    submitLabel="Cancel giveaway"
                                    submitUnchanged
                                    snapshot={{ ...snapshot, values: { confirm: false } }}
                                    operation={(values) => {
                                        confirmValue(values.confirm, "cancelling it")
                                        return { type: "cancel", giveawayNo: row.giveawayNo }
                                    }}
                                    fields={(values, edit, disabled) => (
                                        <Confirm values={values} edit={edit} disabled={disabled}>
                                            Nobody wins, and all entries are lost
                                        </Confirm>
                                    )}
                                />
                            </div>
                        )}
                    </>
                )}
            </Item>
        )
    }
    return (
        <div className="role-section">
            <PowerForm<"giveaways">
                section={props}
                title="Giveaways"
                on={enabled}
                operation={(on) => ({ type: "settings", patch: { enabled: on } })}
            />
            {!enabled && running > 0 && <p className="notice">Winners are drawn once giveaways are on again</p>}
            {open.length > 0 && <Items label="Running giveaways">{open.map(item)}</Items>}
            {running < GIVEAWAY_RUNNING ? (
                <Adder label="New giveaway" open={!data.giveaways.length} draftKey="Start a giveaway" made={nextNo}>
                    <ConfigForm<"giveaways">
                        {...common}
                        embedded
                        connected={common.connected && enabled}
                        title="Start a giveaway"
                        description=""
                        submitLabel="Start giveaway"
                        fieldLabels={{ channelId: "Channel", duration: "How long" }}
                        snapshot={{ ...snapshot, values: { channelId: "", prize: "", duration: "24h", winners: "1" } }}
                        operation={(values) => {
                            if (typeof values.channelId !== "string" || !values.channelId)
                                throw new FormInputError("Choose a channel for the giveaway")
                            const prize = String(values.prize ?? "").trim()
                            if (!isGiveawayPrize(prize))
                                throw new FormInputError(
                                    `Write the prize on one line, in at most ${GIVEAWAY_PRIZE_LENGTH} characters`,
                                )
                            return {
                                type: "start",
                                channelId: values.channelId,
                                prize,
                                winners: numberValue(values.winners, ...GIVEAWAY_WINNERS, "the number of winners"),
                                lengthSeconds: durationValue(
                                    values.duration,
                                    GIVEAWAY_LENGTH_SECONDS[0],
                                    GIVEAWAY_LENGTH_SECONDS[1],
                                    "length",
                                    { rangeText: "from 60s to 60d" },
                                ),
                            }
                        }}
                        fields={(values, edit, disabled) => (
                            <Split
                                preview={
                                    <Posted
                                        channel={
                                            values.channelId
                                                ? channelName(props.catalog, String(values.channelId))
                                                : undefined
                                        }
                                        message={shownCard(draftCard(values, nextNo, requiredRoleId), props.catalog)}
                                        reactions={[GIVEAWAY_EMOJI]}
                                    />
                                }
                            >
                                {!enabled && <p className="notice">Giveaways are off</p>}
                                <label>
                                    Prize
                                    <input
                                        value={String(values.prize)}
                                        maxLength={GIVEAWAY_PRIZE_LENGTH}
                                        placeholder="Game key"
                                        disabled={disabled}
                                        onChange={(event) => edit("prize", event.target.value)}
                                    />
                                </label>
                                <Amount
                                    label="How long"
                                    value={String(values.duration)}
                                    options={lengths}
                                    disabled={disabled}
                                    onChange={(value) => edit("duration", value)}
                                >
                                    <label>
                                        Length, such as 1d12h
                                        <input
                                            maxLength={16}
                                            value={String(values.duration)}
                                            disabled={disabled}
                                            onChange={(event) => edit("duration", event.target.value)}
                                        />
                                    </label>
                                </Amount>
                                <NumberAmount
                                    label="Winners"
                                    field="Number of winners"
                                    value={String(values.winners)}
                                    options={winnerCounts}
                                    min={GIVEAWAY_WINNERS[0]}
                                    max={GIVEAWAY_WINNERS[1]}
                                    disabled={disabled}
                                    onChange={(value) => edit("winners", value)}
                                />
                                <SearchPicker
                                    {...picks}
                                    label="Channel"
                                    options={publicationChannels(props.catalog)}
                                    value={values.channelId ? [String(values.channelId)] : []}
                                    disabled={disabled}
                                    onChange={(ids) => edit("channelId", ids[0] ?? "")}
                                />
                            </Split>
                        )}
                    />
                </Adder>
            ) : (
                <p className="notice">
                    This server runs the maximum of {GIVEAWAY_RUNNING} giveaways. End or cancel one to start another
                </p>
            )}
            {finished.length > 0 && (
                <>
                    <h2 className="play-group-title">Finished</h2>
                    <Items label="Finished giveaways">{finished.map(item)}</Items>
                </>
            )}
            <ConfigurationPages
                nextCursors={props.remote.nextCursors}
                loadPage={props.loadPage}
                loading={props.loadingPage}
            />
            <Plain>
                <ConfigForm<"giveaways">
                    {...common}
                    embedded
                    title="Who can win"
                    description=""
                    fieldLabels={{ requiredRoleId: "Role needed to win" }}
                    snapshot={{ ...snapshot, values: { requiredRoleId: requiredRoleId ?? "" } }}
                    operation={(values) => ({
                        type: "settings",
                        patch: { requiredRoleId: values.requiredRoleId ? String(values.requiredRoleId) : null },
                    })}
                    expectedBase={(meta) => ({ requiredRoleId: meta.baseValues.requiredRoleId || null })}
                    fields={(values, edit, disabled) => (
                        <>
                            <SearchPicker
                                {...picks}
                                label="Role needed to win"
                                options={selectableRoles(props.catalog)}
                                value={values.requiredRoleId ? [String(values.requiredRoleId)] : []}
                                disabled={disabled}
                                onChange={(ids) => edit("requiredRoleId", ids[0] ?? "")}
                            />
                        </>
                    )}
                />
            </Plain>
        </div>
    )
}

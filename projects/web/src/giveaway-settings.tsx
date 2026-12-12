import {
    GIVEAWAY_ENTRANTS_TEXT,
    GIVEAWAY_LENGTH_SECONDS,
    GIVEAWAY_PRIZE_LENGTH,
    GIVEAWAY_RUNNING,
    GIVEAWAY_WINNERS,
    isGiveawayPrize,
    noWinnersText,
    type Giveaway,
    type GiveawayProblem,
} from "@neonflux/contracts/giveaways"
import { localTime } from "./time"
import { publicationChannels, selectableRoles } from "./catalog-options"
import { ConfigForm, ConfigurationPages, rowCard } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { NumberField } from "./configuration-fields"
import { durationValue, numberValue } from "./configuration-values"
import { SearchPicker } from "./search-picker"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"
import { FeaturePresetsBar, applyPresetToEdit } from "./feature-presets"
import type { FeaturePreset } from "./feature-presets"

const GIVEAWAY_PRESETS: readonly FeaturePreset<FormValues>[] = [
    {
        id: "flash",
        label: "Flash drop",
        summary: "1h · 1 winner",
        values: { duration: "1h", winners: "1" },
    },
    {
        id: "daily",
        label: "Daily giveaway",
        summary: "24h · 1 winner",
        values: { duration: "24h", winners: "1" },
    },
    {
        id: "weekend",
        label: "Weekend bundle",
        summary: "3d · 3 winners",
        values: { duration: "3d", winners: "3" },
    },
]

const problems: Record<GiveawayProblem, string> = {
    channel: "Its channel is gone or cannot hold it, so it ended",
    card: "Its card was deleted, so it ended",
    permission: "NeonFlux needs View channel, Add reactions and Read message history there. It tries again on its own",
    "post-failed": "Fluxer refused its card, so it never started",
    "post-late": "Its end passed before its card could go out, so it ended with no entries. Start it again",
    "post-uncertain":
        "NeonFlux does not know whether its card was posted. Check it under Recovery, and it is never posted twice",
    "result-failed": "Fluxer refused the update of its card, so the card does not show this",
    "result-uncertain":
        "NeonFlux does not know whether its card was updated, and never updates it twice. !giveaway show reads the card",
    reaction: "NeonFlux could not add the entry emoji. Members can add it themselves, or give NeonFlux Add reactions",
}
function drawTime(duration: FormValues[string] | undefined) {
    try {
        const seconds = durationValue(duration, ...GIVEAWAY_LENGTH_SECONDS, "duration")
        return localTime(Date.now() + seconds * 1000)
    } catch {
        return null
    }
}
const when = (ms: number) => new Date(ms).toLocaleString()
const stateText = (row: Giveaway) =>
    row.state === "cancelled"
        ? "Cancelled"
        : row.state === "ended"
          ? row.phase === "done"
              ? "Ended"
              : "Drawing"
          : row.phase === "post" || row.phase === "sending"
            ? "Being posted"
            : row.phase === "blocked"
              ? "Waiting for its card to be confirmed"
              : `Ends ${when(row.endsAt)}`

export function GiveawaySettingsSection(props: ConfigSectionProps<"giveaways">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs }
    const picks = { catalog: true, loading: props.catalogLoading, allowManual: props.catalogError }
    const channelName = (id: string) =>
        props.catalog?.channels.find((channel) => channel.id === id)?.name ?? `Channel ${id}`
    const userName = (id: string) => `Member ${id}`
    const role = data.settings.requiredRoleId
    const eligibility = role
        ? "Members with " + (props.catalog?.roles.find((item) => item.id === role)?.name ?? "role " + role)
        : "All current members"
    const running = data.running ?? data.giveaways.filter((row) => row.state === "running").length
    return (
        <div className="role-section">
            <ConfigForm<"giveaways">
                {...common}
                title="Giveaways"
                description="The chat commands !giveaway module and !giveaway role change the same settings"
                submitLabel="Save giveaways"
                snapshot={{
                    revision,
                    values: { enabled: data.settings.enabled, requiredRoleId: data.settings.requiredRoleId ?? "" },
                }}
                operation={(values) => ({
                    type: "settings",
                    patch: {
                        enabled: Boolean(values.enabled),
                        requiredRoleId: values.requiredRoleId ? String(values.requiredRoleId) : null,
                    },
                })}
                fields={(values, edit, disabled) => (
                    <>
                        <label>
                            <input
                                type="checkbox"
                                checked={Boolean(values.enabled)}
                                disabled={disabled}
                                onChange={(event) => edit("enabled", event.target.checked)}
                            />
                            Giveaways are on
                        </label>
                        <SearchPicker
                            {...picks}
                            label="Role a member needs to win, for new giveaways"
                            options={selectableRoles(props.catalog)}
                            value={values.requiredRoleId ? [String(values.requiredRoleId)] : []}
                            disabled={disabled}
                            onChange={(ids) => edit("requiredRoleId", ids[0] ?? "")}
                        />
                        <p className="field-help">
                            While giveaways are off or DEFCON is below 3, draws wait and run once that ends
                        </p>
                    </>
                )}
            />
            {running < GIVEAWAY_RUNNING ? (
                <ConfigForm<"giveaways">
                    {...common}
                    connected={common.connected && data.settings.enabled}
                    title="Start a giveaway"
                    description="NeonFlux posts a card and members enter by reacting. It needs View channel, Send messages, Add reactions and Read message history there"
                    submitLabel="Start giveaway"
                    snapshot={{ revision, values: { channelId: "", prize: "", duration: "24h", winners: "1" } }}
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
                                "duration",
                                { rangeText: "from 60s to 60d" },
                            ),
                        }
                    }}
                    fields={(values, edit, disabled) => (
                        <>
                            {!data.settings.enabled && (
                                <p className="field-help">Turn on giveaways above before starting one</p>
                            )}
                            <FeaturePresetsBar
                                presets={GIVEAWAY_PRESETS}
                                values={values}
                                apply={applyPresetToEdit(edit)}
                                disabled={disabled}
                            />
                            <SearchPicker
                                {...picks}
                                label="Channel"
                                options={publicationChannels(props.catalog)}
                                value={values.channelId ? [String(values.channelId)] : []}
                                disabled={disabled}
                                onChange={(ids) => edit("channelId", ids[0] ?? "")}
                            />
                            <label>
                                Prize
                                <input
                                    value={String(values.prize)}
                                    maxLength={GIVEAWAY_PRIZE_LENGTH}
                                    disabled={disabled}
                                    onChange={(event) => edit("prize", event.target.value)}
                                />
                            </label>
                            <label>
                                Duration
                                <input
                                    maxLength={16}
                                    value={String(values.duration)}
                                    disabled={disabled}
                                    onChange={(event) => edit("duration", event.target.value)}
                                />
                                <span className="field-help">
                                    Use s, m, h, d or w, such as 90s, 30m, 12h, 7d or 1d12h, from 60s to 60d
                                </span>
                            </label>
                            <NumberField
                                label="Winners"
                                value={String(values.winners)}
                                min={GIVEAWAY_WINNERS[0]}
                                max={GIVEAWAY_WINNERS[1]}
                                disabled={disabled}
                                required={false}
                                onChange={(value) => edit("winners", value)}
                            />
                            <div className="message-preview" aria-label="Draw preview">
                                <strong>
                                    {values.channelId ? channelName(String(values.channelId)) : "Choose a channel"} ·{" "}
                                    {values.winners || "?"} {values.winners === "1" ? "winner" : "winners"}
                                </strong>
                                <p>{eligibility} at draw time, excluding bots. Uses the saved role setting</p>
                                <p>
                                    Estimated local end if started now ·{" "}
                                    {drawTime(values.duration) ?? "Check the duration"}
                                </p>
                                <span className="field-help">
                                    Starting requires giveaways and publishing to be on and DEFCON 3 or higher. Existing
                                    draws wait while giveaways are off or DEFCON is below 3
                                </span>
                            </div>
                        </>
                    )}
                />
            ) : (
                <section className="panel">
                    <h2>Start a giveaway</h2>
                    <p className="muted">
                        This server runs the maximum of {GIVEAWAY_RUNNING} giveaways. End or cancel one first
                    </p>
                </section>
            )}
            {data.giveaways.map((row) => {
                const key = `giveaway:${row.giveawayNo}`,
                    { card } = rowCard(common, props.removedDefinitions, key),
                    title = `#${row.giveawayNo} ${row.prize}`,
                    notTold = row.winners.filter((winner) => winner.dm === "failed" || winner.dm === "uncertain")
                return (
                    <details key={row.giveawayNo}>
                        <summary>
                            {title}: {stateText(row)}
                        </summary>
                        <div className="role-section">
                            <section className="panel" aria-label={`Status of giveaway ${row.giveawayNo}`}>
                                <p>In {channelName(row.channelId)}</p>
                                <p>
                                    Winners:{" "}
                                    {row.winners.length
                                        ? row.winners.map((winner) => userName(winner.userId)).join(", ")
                                        : noWinnersText(row)}
                                </p>
                                {row.entrants !== undefined && (
                                    <p>
                                        Valid entries read: {row.entrants}
                                        {row.capped
                                            ? `. Only the first ${GIVEAWAY_ENTRANTS_TEXT} entries by account age were read`
                                            : ""}
                                    </p>
                                )}
                                {notTold.length > 0 && (
                                    <p>Not told by DM: {notTold.map((winner) => userName(winner.userId)).join(", ")}</p>
                                )}
                                {row.problem && <p>Problem: {problems[row.problem]}</p>}
                            </section>
                            {row.state === "running" && row.phase === "wait" && (
                                <ConfigForm<"giveaways">
                                    {...card}
                                    draftKey={`giveaway-end:${row.giveawayNo}`}
                                    title="End now"
                                    description="Draws the winners now"
                                    submitLabel="End giveaway"
                                    submitUnchanged
                                    snapshot={{ revision, values: {} }}
                                    operation={() => ({ type: "end", giveawayNo: row.giveawayNo })}
                                    fields={() => null}
                                />
                            )}
                            {row.state === "running" && (
                                <ConfigForm<"giveaways">
                                    {...card}
                                    draftKey={`giveaway-cancel:${row.giveawayNo}`}
                                    title="Cancel"
                                    description="Draws no winners. The card says it was cancelled"
                                    submitLabel="Cancel giveaway"
                                    submitUnchanged
                                    snapshot={{ revision, values: {} }}
                                    operation={() => ({ type: "cancel", giveawayNo: row.giveawayNo })}
                                    fields={() => null}
                                />
                            )}
                            {row.state === "ended" && row.phase === "done" && row.messageId && (
                                <ConfigForm<"giveaways">
                                    {...card}
                                    draftKey={`giveaway-reroll:${row.giveawayNo}`}
                                    title="Draw again"
                                    description="Draws new winners from the reactions now on the card, leaving out earlier winners"
                                    submitLabel="Reroll"
                                    submitUnchanged
                                    snapshot={{ revision, values: { count: String(row.winnerCount) } }}
                                    operation={(values) => ({
                                        type: "reroll",
                                        giveawayNo: row.giveawayNo,
                                        count: numberValue(
                                            values.count,
                                            ...GIVEAWAY_WINNERS,
                                            "the number of new winners",
                                        ),
                                    })}
                                    fields={(values, edit, disabled) => (
                                        <NumberField
                                            label="New winners"
                                            value={String(values.count)}
                                            min={GIVEAWAY_WINNERS[0]}
                                            max={GIVEAWAY_WINNERS[1]}
                                            disabled={disabled}
                                            required={false}
                                            onChange={(value) => edit("count", value)}
                                        />
                                    )}
                                />
                            )}
                        </div>
                    </details>
                )
            })}
            <ConfigurationPages
                nextCursors={props.remote.nextCursors}
                loadPage={props.loadPage}
                loading={props.loadingPage}
            />
        </div>
    )
}

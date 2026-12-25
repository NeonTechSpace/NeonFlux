import type { SuggestionsDefinition, SuggestionsState } from "@neonflux/contracts/suggestions"
import { ConfigForm, ConfigurationPages, rowCard } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { idValue } from "./configuration-values"
import { FluxerMessagePreview } from "./fluxer-preview"
import { excerpt } from "./message-content"
import { Item, Items } from "./page-parts"
import {
    channelName,
    Choices,
    Mark,
    PowerForm,
    shortTime,
    snapshotOf,
    Split,
    useSteps,
    DraftFold,
    Gone,
    Named,
} from "./form-parts"
import { FormInputError, SettingsForm } from "./settings-form"
import { SearchPicker } from "./search-picker"
import { postChannels } from "./catalog-options"

type Props = ConfigSectionProps<"suggestions">
type StaffState = "under-review" | "planned" | "completed" | "declined"
const stateNames: Record<SuggestionsState, string> = {
    "under-review": "Under review",
    planned: "Planned",
    completed: "Completed",
    declined: "Declined",
    withdrawn: "Withdrawn",
}
const closed = (state: SuggestionsState) => state === "completed" || state === "declined" || state === "withdrawn"

/** The card NeonFlux posts for a suggestion, as the bot writes it */
function Card({
    props,
    channelId,
    row,
    prefix = "!",
}: {
    props: Props
    channelId: string
    row?: SuggestionsDefinition
    prefix?: string | undefined
}) {
    const no = row?.suggestionNo ?? 1,
        state = row?.state ?? "under-review"
    return (
        <FluxerMessagePreview
            channelLabel={channelId ? channelName(props.catalog, channelId) : undefined}
            reactions={["👍", "👎"]}
            timestampLabel={row ? shortTime(row.createdAt) : undefined}
            names={props.catalog}
            warning=""
            message={{
                content: "",
                embed: {
                    title: `Suggestion #${no}`,
                    description: row?.text ?? "Can we have a book club?",
                    fields: [
                        { name: "Author", value: row ? `<@${row.authorId}>` : "@Alex" },
                        { name: "Status", value: stateNames[state] },
                        { name: "Votes", value: `${row?.up ?? 0} up, ${row?.down ?? 0} down` },
                        ...(row?.reason ? [{ name: "Reason", value: row.reason }] : []),
                        ...(closed(state)
                            ? []
                            : [
                                  {
                                      name: "Vote",
                                      value: `React 👍 or 👎, or send \`${prefix}suggest vote ${no} up\` or \`down\` here`,
                                  },
                              ]),
                    ],
                },
            }}
        />
    )
}

export function SuggestionSettings(props: Props) {
    const { data } = props.remote,
        { settings } = data,
        rows = data.suggestions ?? [],
        run = useSteps<"suggestions">(props)
    return (
        <div className="role-section">
            <PowerForm<"suggestions">
                section={props}
                title="Suggestions"
                on={settings.enabled}
                operation={(enabled) => ({ type: "settings", expectedRevision: settings.revision, enabled })}
            />
            <section className="panel" aria-label="Channel for suggestions">
                <SettingsForm
                    connected={props.connected}
                    jobs={props.remote.jobs}
                    title="Suggestion destination"
                    embedded
                    description=""
                    fieldLabels={{ channelId: "Channel", ownerId: "ID of an admin who can post there" }}
                    snapshot={{
                        ...snapshotOf(props.remote),
                        values: { channelId: settings.channelId ?? "", ownerId: "" },
                        context: settings.channelId ?? "",
                    }}
                    save={async (values, expectedRevision) => {
                        const channelId = values.channelId ? idValue(values.channelId, "channel") : null
                        if (!channelId && !settings.channelId) throw new FormInputError("Choose a channel")
                        const ownerId = channelId
                            ? idValue(String(values.ownerId).trim() || props.defaultOwnerId, "ID of the server owner")
                            : undefined
                        // The first channel turns suggestions on, since choosing one is all they need
                        const first = !settings.channelId
                        return run(
                            [
                                ({ settings: now }) => ({
                                    type: "configure",
                                    expectedRevision: now.revision,
                                    ...(channelId ? { channelId, ownerId: ownerId! } : { channelId: null }),
                                }),
                                ({ settings: now }) =>
                                    first && channelId && !now.enabled
                                        ? { type: "settings", expectedRevision: now.revision, enabled: true }
                                        : undefined,
                            ],
                            expectedRevision,
                        )
                    }}
                    fields={(values, edit, disabled) => (
                        <Split
                            preview={<Card props={props} channelId={String(values.channelId)} prefix={props.prefix} />}
                        >
                            <SearchPicker
                                catalog
                                label="Channel"
                                options={postChannels(props.catalog)}
                                loading={props.catalogLoading}
                                allowManual={props.catalogError}
                                value={values.channelId ? [String(values.channelId)] : []}
                                onChange={(ids) => edit("channelId", ids[0] ?? "")}
                                disabled={disabled}
                            />
                            {settings.channelId && !values.channelId && (
                                <p className="notice" role="status">
                                    Without a channel, suggestions turn off
                                </p>
                            )}
                            <details>
                                <summary>More options</summary>
                                <div className="talk-fields">
                                    <label>
                                        ID of an admin who can post there
                                        <input
                                            required={!props.defaultOwnerId && Boolean(values.channelId)}
                                            inputMode="numeric"
                                            maxLength={19}
                                            placeholder={
                                                props.defaultOwnerId ? "The server owner" : "ID of the server owner"
                                            }
                                            value={String(values.ownerId)}
                                            disabled={disabled}
                                            onChange={(event) => edit("ownerId", event.target.value)}
                                        />
                                    </label>
                                </div>
                            </details>
                        </Split>
                    )}
                />
            </section>
            {rows.length > 0 && (
                <section className="talk-more" aria-labelledby="member-suggestions">
                    <h2 id="member-suggestions">What members suggested</h2>
                    <Items label="What members suggested">
                        {rows.map((row) => (
                            <Suggestion key={row.suggestionNo} props={props} row={row} />
                        ))}
                    </Items>
                </section>
            )}
            <ConfigurationPages
                nextCursors={props.remote.nextCursors}
                loadPage={props.loadPage}
                loading={props.loadingPage}
            />
        </div>
    )
}

function Suggestion({ props, row }: { props: Props; row: SuggestionsDefinition }) {
    const { missing, card } = rowCard(
            { queue: props.queue, connected: props.connected, jobs: props.remote.jobs },
            props.removedDefinitions,
            `suggestion:${row.suggestionNo}`,
        ),
        snapshot = snapshotOf(props.remote)
    return (
        <Item
            row={`suggestion:${row.suggestionNo}`}
            name={<Named fact={`${row.up} up, ${row.down} down`}>{excerpt({ content: row.text })}</Named>}
            mark={
                <Mark tone={closed(row.state) || row.forgetting ? "off" : "on"}>
                    {row.forgetting ? "Being deleted" : stateNames[row.state]}
                </Mark>
            }
        >
            {() => (
                <>
                    <Gone missing={missing} />
                    <div className="talk-split">
                        <Card props={props} channelId={row.channelId} row={row} prefix={props.prefix} />
                        {row.state !== "withdrawn" && !row.forgetting && (
                            <ConfigForm<"suggestions">
                                {...card}
                                embedded
                                draftKey={`suggestion-status:${row.suggestionNo}`}
                                title={`Update status for suggestion #${row.suggestionNo}`}
                                description=""
                                submitLabel="Update suggestion"
                                submitUnchanged
                                snapshot={{
                                    ...snapshot,
                                    values: { state: row.state, reason: row.reason ?? "" },
                                    context: row.revision,
                                }}
                                operation={(values) => {
                                    const reason = String(values.reason ?? "").trim()
                                    if (!reason || reason.length > 500)
                                        throw new FormInputError("Say why in 1 to 500 characters")
                                    return {
                                        type: "status",
                                        suggestionNo: row.suggestionNo,
                                        expectedRevision: row.revision,
                                        state: values.state as StaffState,
                                        reason,
                                    }
                                }}
                                fields={(values, edit, disabled) => (
                                    <>
                                        <Choices
                                            label="What happens with it"
                                            value={String(values.state)}
                                            onChange={(value) => edit("state", value)}
                                            disabled={disabled}
                                            options={(
                                                ["under-review", "planned", "completed", "declined"] as const
                                            ).map((state) => ({ value: state, label: stateNames[state] }))}
                                        />
                                        <label>
                                            Why, shown to everyone
                                            <textarea
                                                required
                                                rows={2}
                                                maxLength={500}
                                                value={String(values.reason)}
                                                disabled={disabled}
                                                onChange={(event) => edit("reason", event.target.value)}
                                            />
                                        </label>
                                    </>
                                )}
                            />
                        )}
                    </div>
                    {!row.forgetting && closed(row.state) && (
                        <DraftFold summary="Delete">
                            {() => (
                                <ConfigForm<"suggestions">
                                    {...card}
                                    embedded
                                    draftKey={`suggestion-forget:${row.suggestionNo}`}
                                    title={`Forget suggestion #${row.suggestionNo}`}
                                    description=""
                                    submitLabel="Delete suggestion"
                                    snapshot={{ ...snapshot, values: { confirm: false }, context: row.revision }}
                                    operation={(values) => {
                                        if (!values.confirm) throw new FormInputError("Confirm first")
                                        return {
                                            type: "forget",
                                            suggestionNo: row.suggestionNo,
                                            expectedRevision: row.revision,
                                            confirm: true as const,
                                        }
                                    }}
                                    fields={(values, edit, disabled) => (
                                        <label className="confirm-check">
                                            <input
                                                type="checkbox"
                                                checked={Boolean(values.confirm)}
                                                disabled={disabled}
                                                onChange={(event) => edit("confirm", event.target.checked)}
                                            />
                                            Its votes go too. The card stays in the channel
                                        </label>
                                    )}
                                />
                            )}
                        </DraftFold>
                    )}
                </>
            )}
        </Item>
    )
}

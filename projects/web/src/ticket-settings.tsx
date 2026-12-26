import {
    TICKET_QUESTIONS,
    TICKET_SUPPORT_ROLES,
    type TicketCategory,
    type TicketPanel,
    type TicketVisibility,
} from "@neonflux/contracts/tickets"
import { ConfigForm, ConfigurationPages, rowCard, savedRows } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { NameField, StringList } from "./configuration-fields"
import {
    idValue,
    idsValue,
    nameFrom,
    nameValue,
    numberValue,
    stringsValue,
    templateValue,
} from "./configuration-values"
import { FluxerMessagePreview } from "./fluxer-preview"
import { Item, Items } from "./page-parts"
import {
    Adder,
    channelName,
    Choices,
    Mark,
    NumberAmount,
    PowerForm,
    snapshotOf,
    Split,
    useMade,
    useSteps,
    DraftFold,
    Gone,
    Named,
    OwnerNote,
    SavedPicker,
    wordsOf,
} from "./form-parts"
import { SearchPicker } from "./search-picker"
import { publicationChannels, selectableRoles } from "./catalog-options"
import { FormInputError, SettingsForm } from "./settings-form"
import type { FormSaveMeta, FormValues } from "./settings-form"

type Props = ConfigSectionProps<"tickets">
type Edit = (key: string, value: string | boolean) => void
type Common = Pick<Props, "queue" | "connected"> & { jobs: Props["remote"]["jobs"] }
/** The colour of the bot's own cards */
const CARD_COLOR = 0x5560e6
const categoryKeys = ["description", "visibility", "supportRoleIds", "mentionSupport", "questions", "parentId"] as const

function categoryValues(category?: TicketCategory, panel?: TicketPanel): FormValues {
    return {
        description: category?.description ?? "",
        visibility: category?.visibility ?? "private",
        supportRoleIds: JSON.stringify(category?.supportRoleIds ?? []),
        // On for a new category, and off for one from before this setting
        mentionSupport: category ? category.mentionSupport === true : true,
        questions: JSON.stringify(category?.questions ?? []),
        parentId: category?.parentId ?? "",
        panelChannelId: panel?.channelId ?? "",
    }
}
const labels = {
    name: "Name",
    description: "What it is for",
    visibility: "Who can read a ticket",
    supportRoleIds: "Team roles",
    mentionSupport: "Mention the team in a new ticket",
    questions: "Questions",
    parentId: "Where new tickets open",
    panelChannelId: "Channel with the ticket message",
}
const readers = [
        { value: "private", label: "The member and the team" },
        { value: "public", label: "Everyone" },
    ],
    words = { visibility: wordsOf(readers) }
const categoryPatch = (values: FormValues) => ({
    description: String(values.description),
    visibility: values.visibility as TicketVisibility,
    supportRoleIds: idsValue(values.supportRoleIds, TICKET_SUPPORT_ROLES, "team roles"),
    mentionSupport: Boolean(values.mentionSupport),
    questions: stringsValue(values.questions, TICKET_QUESTIONS, 200, "questions"),
    parentId: values.parentId ? idValue(values.parentId, "channel category") : null,
})
const findCategory = (rows: readonly TicketCategory[], name: string) => rows.find((row) => row.name === name)

export function TicketSettings(props: Props) {
    const { data } = props.remote,
        { settings, categories } = data,
        common: Common = { queue: props.queue, connected: props.connected, jobs: props.remote.jobs },
        saved = savedRows(categories, props.removedDefinitions, (row) => row.name)
    return (
        <div className="role-section">
            <PowerForm<"tickets">
                section={props}
                title="Tickets"
                on={settings.enabled}
                carries
                operation={(enabled, now) => ({
                    type: "settings",
                    enabled,
                    retentionDays: now.settings.retentionDays,
                })}
                expectedBase={(enabled, now) => ({ enabled, retentionDays: now.settings.retentionDays })}
                waiting={saved.length > 0 && "Tickets are off, so nobody can open one"}
            />
            {categories.length > 0 && (
                <Items label="Ticket categories">
                    {categories.map((category) => (
                        <Category
                            key={category.name}
                            props={props}
                            common={common}
                            category={category}
                            panel={data.panels?.find((row) => row.categoryName === category.name)}
                        />
                    ))}
                </Items>
            )}
            <Adder label="New category" draftKey="Create ticket category" made={saved.length} open={!categories.length}>
                <NewCategory props={props} />
            </Adder>
            <ConfigurationPages
                nextCursors={props.remote.nextCursors}
                loadPage={props.loadPage}
                loading={props.loadingPage}
            />
            <DraftFold summary="More options" forms={["Closed tickets"]}>
                {() => (
                    <ConfigForm<"tickets">
                        {...common}
                        embedded
                        title="Closed tickets"
                        description=""
                        fieldLabels={{ retentionDays: "Keep for" }}
                        fieldWords={{ retentionDays: (value) => `${value} days` }}
                        snapshot={{
                            ...snapshotOf(props.remote),
                            values: { retentionDays: String(settings.retentionDays) },
                        }}
                        data={data}
                        operation={(values, _, now) => ({
                            type: "settings",
                            enabled: now.settings.enabled,
                            retentionDays: numberValue(values.retentionDays, 1, 365, "a number of days"),
                        })}
                        fields={(values, edit, disabled) => (
                            <NumberAmount
                                label="Keep what was written in a closed ticket for"
                                field="Days"
                                value={String(values.retentionDays)}
                                options={[
                                    { value: "30", label: "30 days" },
                                    { value: "90", label: "90 days" },
                                    { value: "365", label: "A year" },
                                ]}
                                min={1}
                                max={365}
                                disabled={disabled}
                                onChange={(value) => edit("retentionDays", value)}
                            />
                        )}
                    />
                )}
            </DraftFold>
        </div>
    )
}

/** The message members react to, and the questions they get in private once they do, in the bot's own words */
function TicketPreview({ props, name, values }: { props: Props; name: string; values: FormValues }) {
    const questions = JSON.parse(String(values.questions)) as string[],
        audience =
            values.visibility === "public"
                ? "Everyone in the server can read this ticket, but only the support team sees your answers here"
                : "Only you and the support team can read this ticket",
        channel = values.panelChannelId ? channelName(props.catalog, String(values.panelChannelId)) : undefined,
        title = name ? name[0]!.toUpperCase() + name.slice(1) : "Support",
        description = String(values.description).trim()
    return (
        <div className="ticket-preview">
            <div>
                <FluxerMessagePreview
                    message={{
                        content: "",
                        embed: {
                            color: CARD_COLOR,
                            title: `${title} tickets`,
                            description: `${description ? `${description}\n\n` : ""}React with 🎫 to open a ticket\nThe questions come as a direct message, so allow those from this server`,
                        },
                    }}
                    channelLabel={channel}
                    reactions={["🎫"]}
                    warning=""
                />
            </div>
            <div>
                <FluxerMessagePreview
                    message={{
                        content: "",
                        embed: questions.length
                            ? {
                                  color: CARD_COLOR,
                                  title: questions[0]!,
                                  description: `${audience}\n\nReply here with your answer or \`cancel\` to stop`,
                                  footer: { text: `${title} ticket · Question 1 of ${questions.length}` },
                              }
                            : {
                                  color: CARD_COLOR,
                                  title: "Ready to send",
                                  description: `${audience}\n\nReply \`send\` to open your ticket or \`cancel\` to stop`,
                                  footer: { text: `${title} ticket` },
                              },
                    }}
                    heading="Direct message"
                    warning=""
                />
            </div>
        </div>
    )
}

function CategoryFields({
    props,
    values,
    edit,
    disabled,
}: {
    props: Props
    values: FormValues
    edit: Edit
    disabled: boolean
}) {
    const picks = { loading: props.catalogLoading, allowManual: props.catalogError, catalog: true }
    return (
        <>
            <label>
                What it is for
                <textarea
                    rows={2}
                    maxLength={1000}
                    placeholder="Something is broken, or you need a hand"
                    value={String(values.description)}
                    disabled={disabled}
                    onChange={(event) => edit("description", event.target.value)}
                />
            </label>
            <SearchPicker
                {...picks}
                label="Channel with the ticket message"
                options={publicationChannels(props.catalog)}
                value={values.panelChannelId ? [String(values.panelChannelId)] : []}
                disabled={disabled}
                onChange={(ids) => edit("panelChannelId", ids[0] ?? "")}
            />
            <OwnerNote section={props}>Only the server owner and Administrators can change the team roles</OwnerNote>
            <SearchPicker
                {...picks}
                label="Team roles"
                options={selectableRoles(props.catalog)}
                multiple
                value={JSON.parse(String(values.supportRoleIds)) as string[]}
                disabled={disabled}
                onChange={(ids) => edit("supportRoleIds", JSON.stringify(ids))}
            />
            <label>
                <input
                    type="checkbox"
                    checked={Boolean(values.mentionSupport)}
                    disabled={disabled}
                    onChange={(event) => edit("mentionSupport", event.target.checked)}
                />
                Mention the team in a new ticket
            </label>
            <StringList
                label="Questions to ask first"
                placeholder="One question per line"
                value={String(values.questions)}
                onChange={(value) => edit("questions", value)}
                disabled={disabled}
                max={TICKET_QUESTIONS}
                maxLength={200}
            />
            <Choices
                label="Who can read a ticket"
                value={String(values.visibility)}
                onChange={(value) => edit("visibility", value)}
                disabled={disabled}
                options={readers}
            />
            <SearchPicker
                {...picks}
                label="Where new tickets open"
                options={props.catalog?.channels.filter((channel) => channel.type === 4) ?? []}
                value={values.parentId ? [String(values.parentId)] : []}
                disabled={disabled}
                onChange={(ids) => edit("parentId", ids[0] ?? "")}
            />
        </>
    )
}

/** Creates a category, adds its questions and posts its message. The first category also turns tickets on */
function NewCategory({ props }: { props: Props }) {
    const run = useSteps<"tickets">(props),
        made = useMade("Create ticket category")
    return (
        <SettingsForm
            connected={props.connected}
            jobs={props.remote.jobs}
            embedded
            title="Create ticket category"
            description=""
            submitLabel="Create category"
            fieldLabels={labels}
            snapshot={{ ...snapshotOf(props.remote), values: { name: "", ...categoryValues() } }}
            save={async (values, expectedRevision) => {
                const name = nameValue(values.name, "category name"),
                    { questions, ...category } = categoryPatch(values),
                    channelId = values.panelChannelId ? idValue(values.panelChannelId, "channel") : undefined
                let first = false
                const result = await run(
                    [
                        (current) => {
                            // One made by an earlier try is still the first
                            first = current.categories.every((row) => row.name === name)
                            // A second try after a refused step finds the category the first one made
                            return made.name() === name && findCategory(current.categories, name)
                                ? undefined
                                : { type: "category-create", name, ...category }
                        },
                        (current) => {
                            made.keep(name)
                            const row = findCategory(current.categories, name)
                            return row && JSON.stringify(row.questions) !== JSON.stringify(questions)
                                ? {
                                      type: "category-update",
                                      name,
                                      expectedRevision: row.revision,
                                      patch: { questions },
                                  }
                                : undefined
                        },
                        () => (channelId ? { type: "panel-post", categoryName: name, channelId } : undefined),
                        (current) =>
                            first && !current.settings.enabled
                                ? { type: "settings", enabled: true, retentionDays: current.settings.retentionDays }
                                : undefined,
                    ],
                    expectedRevision,
                )
                if (!("conflict" in result) || !result.conflict) made.done()
                return result
            }}
            fields={(values, edit, disabled) => (
                <Split preview={<TicketPreview props={props} name={nameFrom(values.name)} values={values} />}>
                    <NameField
                        label="Name"
                        required
                        placeholder="support"
                        value={String(values.name)}
                        disabled={disabled}
                        onChange={(value) => edit("name", value)}
                    />
                    <CategoryFields props={props} values={values} edit={edit} disabled={disabled} />
                </Split>
            )}
        />
    )
}

function Category({
    props,
    common,
    category,
    panel,
}: {
    props: Props
    common: Common
    category: TicketCategory
    panel: TicketPanel | undefined
}) {
    const { name } = category,
        { missing, card } = rowCard(common, props.removedDefinitions, name),
        snapshot = snapshotOf(props.remote),
        run = useSteps<"tickets">(props)
    const save = (values: FormValues, expectedRevision: number, meta: FormSaveMeta) => {
        const changed = categoryKeys.filter((key) => values[key] !== meta.baseValues[key]),
            all = categoryPatch(values),
            patch = Object.fromEntries(changed.map((key) => [key, all[key]])),
            channelId = values.panelChannelId ? idValue(values.panelChannelId, "channel") : undefined,
            moved = values.panelChannelId !== meta.baseValues.panelChannelId
        const steps: Parameters<typeof run>[0][number][] = []
        if (changed.length)
            steps.push(({ categories }) => {
                const row = findCategory(categories, name),
                    now = row && categoryValues(row)
                if (!row || changed.some((key) => now![key] !== meta.baseValues[key]))
                    throw new FormInputError(
                        "Someone changed this category in the meantime. Review it, then save again",
                    )
                return { type: "category-update", name, expectedRevision: row.revision, patch }
            })
        // NeonFlux writes a new description into the posted message by itself
        if (channelId && moved) steps.push(() => ({ type: "panel-post", categoryName: name, channelId }))
        else if (moved && !channelId) steps.push(() => ({ type: "panel-remove", categoryName: name }))
        return run(steps, expectedRevision)
    }
    return (
        <Item
            row={name}
            name={<Named fact={panel && `in #${channelName(props.catalog, panel.channelId)}`}>{name}</Named>}
            mark={
                props.remote.data.settings.enabled && category.enabled && !panel ? (
                    <Mark tone="setup">Not posted yet</Mark>
                ) : undefined
            }
            state={props.remote.data.settings.enabled && category.enabled ? "on" : "off"}
        >
            {() => (
                <>
                    <Gone missing={missing} />
                    <ConfigForm<"tickets">
                        {...card}
                        embedded
                        title={`Ticket category on: ${name}`}
                        description=""
                        snapshot={{ ...snapshot, values: { enabled: category.enabled } }}
                        operation={(values) => ({
                            type: "category-update",
                            name,
                            expectedRevision: category.revision,
                            patch: { enabled: Boolean(values.enabled) },
                        })}
                        fields={(values, edit, disabled) => (
                            <label>
                                <input
                                    type="checkbox"
                                    checked={Boolean(values.enabled)}
                                    disabled={disabled}
                                    onChange={(event) => edit("enabled", event.target.checked)}
                                />
                                Members can open tickets here
                            </label>
                        )}
                    />
                    <SettingsForm
                        {...card}
                        embedded
                        title={`Ticket category: ${name}`}
                        description=""
                        fieldLabels={labels}
                        fieldWords={words}
                        snapshot={{ ...snapshot, values: categoryValues(category, panel) }}
                        save={async (values, expectedRevision, meta) => save(values, expectedRevision, meta)}
                        fields={(values, edit, disabled) => (
                            <Split preview={<TicketPreview props={props} name={name} values={values} />}>
                                <CategoryFields props={props} values={values} edit={edit} disabled={disabled} />
                            </Split>
                        )}
                    />
                    <DraftFold
                        summary={`Ready answers for the team${category.cannedReplies.length ? ` (${category.cannedReplies.length})` : ""}`}
                        row={name}
                        forms={[
                            `Add canned reply: ${name}`,
                            ...category.cannedReplies.map((reply) => `Canned reply: ${name}/${reply.name}`),
                        ]}
                    >
                        {() => <ReadyAnswers props={props} card={card} category={category} />}
                    </DraftFold>
                    {panel && (
                        <DraftFold summary="Post the message again">
                            {() => (
                                <ConfigForm<"tickets">
                                    {...card}
                                    embedded
                                    draftKey={`ticket-panel-post:${name}`}
                                    title={`Reaction panel: ${name}`}
                                    description=""
                                    submitLabel="Replace the old message"
                                    submitUnchanged
                                    snapshot={{ ...snapshot, values: {}, context: panel.messageId }}
                                    operation={() => ({
                                        type: "panel-post",
                                        categoryName: name,
                                        channelId: panel.channelId,
                                    })}
                                    fields={() => null}
                                />
                            )}
                        </DraftFold>
                    )}
                    <DraftFold summary="Delete">
                        {() => (
                            <ConfigForm<"tickets">
                                {...card}
                                embedded
                                title={`Delete ticket category: ${name}`}
                                description=""
                                submitUnchanged
                                snapshot={{ ...snapshot, values: {}, context: category.revision }}
                                submitLabel="Delete category"
                                operation={() => ({
                                    type: "category-delete",
                                    name,
                                    expectedRevision: category.revision,
                                })}
                                fields={() => null}
                            />
                        )}
                    </DraftFold>
                </>
            )}
        </Item>
    )
}

/** Saved messages the team can post in a ticket with one command */
function ReadyAnswers({
    props,
    card,
    category,
}: {
    props: Props
    card: ReturnType<typeof rowCard<Common>>["card"]
    category: TicketCategory
}) {
    const snapshot = snapshotOf(props.remote),
        base = { name: category.name, expectedRevision: category.revision }
    return (
        <>
            {category.cannedReplies.length > 0 && (
                <ul className="panel-list">
                    {category.cannedReplies.map((reply) => {
                        const title = `Canned reply: ${category.name}/${reply.name}`
                        return (
                            <li key={reply.name}>
                                <DraftFold
                                    summary={
                                        <Named
                                            fact={reply.templateName !== reply.name && `posts ${reply.templateName}`}
                                        >
                                            {reply.name}
                                        </Named>
                                    }
                                    row={category.name}
                                    forms={[title]}
                                >
                                    {() => (
                                        <>
                                            <ConfigForm<"tickets">
                                                {...card}
                                                embedded
                                                title={title}
                                                description=""
                                                snapshot={{
                                                    ...snapshot,
                                                    values: {
                                                        source: JSON.stringify({
                                                            kind: "template",
                                                            name: reply.templateName,
                                                            revision: reply.templateRevision,
                                                        }),
                                                    },
                                                }}
                                                operation={(values) => {
                                                    const source = templateValue(values.source)
                                                    return {
                                                        type: "canned-set",
                                                        ...base,
                                                        cannedName: reply.name,
                                                        templateName: source.name,
                                                        expectedTemplateRevision: source.revision,
                                                    }
                                                }}
                                                fields={(values, edit, disabled) => (
                                                    <SavedPicker
                                                        section={props}
                                                        follows
                                                        label="Saved message"
                                                        value={String(values.source)}
                                                        onChange={(value) => edit("source", value)}
                                                        disabled={disabled}
                                                    />
                                                )}
                                            />
                                            <ConfigForm<"tickets">
                                                {...card}
                                                embedded
                                                title={`Remove canned reply: ${category.name}/${reply.name}`}
                                                description=""
                                                submitUnchanged
                                                submitLabel="Remove answer"
                                                snapshot={{ ...snapshot, values: {}, context: category.revision }}
                                                operation={() => ({
                                                    type: "canned-remove",
                                                    ...base,
                                                    cannedName: reply.name,
                                                })}
                                                fields={() => null}
                                            />
                                        </>
                                    )}
                                </DraftFold>
                            </li>
                        )
                    })}
                </ul>
            )}
            <ConfigForm<"tickets">
                {...card}
                embedded
                title={`Add canned reply: ${category.name}`}
                description=""
                snapshot={{ ...snapshot, values: { name: "", source: "" } }}
                submitLabel="Add answer"
                operation={(values) => {
                    if (!values.source) throw new FormInputError("Choose a saved message")
                    const source = templateValue(values.source)
                    return {
                        type: "canned-set",
                        ...base,
                        cannedName: nameValue(values.name || source.name, "name"),
                        templateName: source.name,
                        expectedTemplateRevision: source.revision,
                    }
                }}
                fields={(values, edit, disabled) => (
                    <>
                        <SavedPicker
                            section={props}
                            follows
                            label="Saved message to add"
                            value={String(values.source)}
                            onChange={(value) => edit("source", value)}
                            disabled={disabled}
                        />
                        <NameField
                            label="Command"
                            command={`${props.prefix ?? "!"}ticket reply canned`}
                            placeholder={
                                values.source ? (JSON.parse(String(values.source)) as { name: string }).name : "refund"
                            }
                            value={String(values.name)}
                            disabled={disabled}
                            onChange={(value) => edit("name", value)}
                        />
                    </>
                )}
            />
        </>
    )
}

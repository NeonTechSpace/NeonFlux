import {
    TICKET_QUESTIONS,
    TICKET_SUPPORT_ROLES,
    type TicketCategory,
    type TicketVisibility,
} from "@neonflux/contracts/tickets"
import { ConfigForm, ConfigurationPages, rowCard } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { ChoiceField, NumberField, StringList, TemplatePicker } from "./configuration-fields"
import { idValue, idsValue, nameValue, numberValue, stringsValue, templateValue } from "./configuration-values"
import { SearchPicker } from "./search-picker"
import { publicationChannels, selectableRoles } from "./catalog-options"
import type { FormValues } from "./settings-form"
import { FeaturePresetsBar, applyPresetToEdit } from "./feature-presets"
import type { FeaturePreset } from "./feature-presets"

const TICKET_PRESETS: readonly FeaturePreset<FormValues>[] = [
    {
        id: "standard",
        label: "Standard desk",
        summary: "Enabled · 90d retention",
        values: { enabled: true, retentionDays: "90" },
    },
    {
        id: "high-volume",
        label: "High-volume",
        summary: "Enabled · 30d retention",
        values: { enabled: true, retentionDays: "30" },
    },
    {
        id: "archive",
        label: "Long archive",
        summary: "Enabled · 365d retention",
        values: { enabled: true, retentionDays: "365" },
    },
]
function categoryValues(category?: TicketCategory): FormValues {
    return {
        name: category?.name ?? "",
        enabled: category?.enabled ?? true,
        visibility: category?.visibility ?? "private",
        description: category?.description ?? "",
        parentId: category?.parentId ?? "",
        supportRoleIds: JSON.stringify(category?.supportRoleIds ?? []),
        questions: JSON.stringify(category?.questions ?? []),
    }
}
export function TicketSettings(props: ConfigSectionProps<"tickets">) {
    const { data, configRevision: revision, jobs } = props.remote,
        { settings, categories } = data,
        common = { queue: props.queue, connected: props.connected, jobs }
    const templates = {
        templates: props.templates,
        loading: props.templatesLoading,
        error: props.templatesError,
        loadMore: props.loadTemplatesPage,
        hasMore: props.templatesHasMore,
    }
    return (
        <div className="role-section">
            <ConfigForm<"tickets">
                {...common}
                title="Tickets"
                description="Create a category, choose who can read new tickets, then open the category to post a reaction panel"
                snapshot={{
                    revision,
                    values: { enabled: settings.enabled, retentionDays: String(settings.retentionDays) },
                }}
                operation={(values) => ({
                    type: "settings",
                    enabled: Boolean(values.enabled),
                    retentionDays: numberValue(values.retentionDays, 1, 365, "ticket retention days"),
                })}
                fields={(values, edit, disabled) => (
                    <>
                        <FeaturePresetsBar
                            presets={TICKET_PRESETS}
                            values={values}
                            apply={applyPresetToEdit(edit)}
                            disabled={disabled}
                        />
                        <label>
                            <input
                                type="checkbox"
                                checked={Boolean(values.enabled)}
                                disabled={disabled}
                                onChange={(event) => edit("enabled", event.target.checked)}
                            />
                            Tickets enabled
                        </label>
                        <details>
                            <summary>Retention policy · {values.retentionDays || "?"} days after closing</summary>
                            <NumberField
                                label="Ticket body retention (days)"
                                value={String(values.retentionDays)}
                                onChange={(value) => edit("retentionDays", value)}
                                disabled={disabled}
                                min={1}
                                max={365}
                            />
                        </details>
                    </>
                )}
            />
            {categories.map((category) => {
                const { missing, card } = rowCard(common, props.removedDefinitions, category.name)
                const panel = data.panels?.find((row) => row.categoryName === category.name)
                const panelChannel = panel
                    ? (props.catalog?.channels.find((channel) => channel.id === panel.channelId)?.name ??
                      `channel ${panel.channelId}`)
                    : undefined
                return (
                    <details key={category.name}>
                        <summary>
                            {category.name}: {category.visibility === "private" ? "Private" : "Public"},{" "}
                            {category.enabled ? "Enabled" : "Disabled"}
                            {panelChannel ? `, panel in ${panelChannel}` : ""}
                        </summary>
                        <div className="role-section">
                            {missing && (
                                <p className="notice" role="status">
                                    Not in loaded pages. This draft is kept for copying. Load remaining pages to check
                                    whether it moved
                                </p>
                            )}
                            <ConfigForm<"tickets">
                                {...card}
                                title={`Ticket category: ${category.name}`}
                                description="Applies to new tickets only. Open tickets keep their current access"
                                snapshot={{ revision, values: categoryValues(category) }}
                                operation={(values) => ({
                                    type: "category-update",
                                    name: category.name,
                                    expectedRevision: category.revision,
                                    patch: {
                                        enabled: Boolean(values.enabled),
                                        visibility: values.visibility as TicketVisibility,
                                        description: String(values.description),
                                        parentId: values.parentId ? idValue(values.parentId, "parent category") : null,
                                        supportRoleIds: idsValue(
                                            values.supportRoleIds,
                                            TICKET_SUPPORT_ROLES,
                                            "support roles",
                                        ),
                                        questions: stringsValue(
                                            values.questions,
                                            TICKET_QUESTIONS,
                                            200,
                                            "intake questions",
                                        ),
                                    },
                                })}
                                fields={(values, edit, disabled) => (
                                    <CategoryFields
                                        props={props}
                                        values={values}
                                        edit={edit}
                                        disabled={disabled}
                                        existing
                                    />
                                )}
                            />
                            <ConfigForm<"tickets">
                                {...card}
                                draftKey={`ticket-panel-post:${category.name}`}
                                title={`Reaction panel: ${category.name}`}
                                description={
                                    panel
                                        ? `Active panel in ${panelChannel}. Posting again replaces the old panel message. Needs Owner or Administrator`
                                        : "Post a reaction message so members can open a ticket by reacting. NeonFlux needs View channel, Send messages, Add reactions and Read message history there"
                                }
                                submitLabel={panel ? "Repost reaction panel" : "Post reaction panel"}
                                submitUnchanged={Boolean(panel)}
                                resetAfterApplied
                                snapshot={{
                                    revision,
                                    values: { channelId: panel?.channelId ?? "" },
                                    context: panel?.messageId ?? "",
                                }}
                                operation={(values) => ({
                                    type: "panel-post",
                                    categoryName: category.name,
                                    channelId: idValue(values.channelId, "reaction panel channel"),
                                })}
                                fields={(values, edit, disabled) => (
                                    <>
                                        <SearchPicker
                                            catalog
                                            label={`Reaction panel channel for ${category.name}`}
                                            options={publicationChannels(props.catalog)}
                                            loading={props.catalogLoading}
                                            allowManual={props.catalogError}
                                            value={values.channelId ? [String(values.channelId)] : []}
                                            disabled={disabled}
                                            onChange={(ids) => edit("channelId", ids[0] ?? "")}
                                        />
                                        <div className="message-preview">
                                            <strong>🎫 {category.name} · Saved category</strong>
                                            <p>Reacting starts private intake. Opening answers stay private</p>
                                            <TicketAudience
                                                props={props}
                                                visibility={category.visibility}
                                                roles={category.supportRoleIds}
                                            />
                                            {(!settings.enabled || !category.enabled) && (
                                                <p>Tickets and this category must both be enabled to open tickets</p>
                                            )}
                                        </div>
                                    </>
                                )}
                            />
                            {panel && (
                                <ConfigForm<"tickets">
                                    {...card}
                                    draftKey={`ticket-panel-remove:${category.name}`}
                                    title={`Remove reaction panel: ${category.name}`}
                                    description="Delete the active reaction panel message for this category. Needs Owner or Administrator"
                                    submitUnchanged
                                    snapshot={{ revision, values: {}, context: panel.messageId }}
                                    submitLabel="Remove reaction panel"
                                    operation={() => ({ type: "panel-remove", categoryName: category.name })}
                                    fields={() => null}
                                />
                            )}
                            <details>
                                <summary>Canned replies ({category.cannedReplies.length})</summary>
                                <div className="role-section">
                                    {category.cannedReplies.map((reply) => (
                                        <ConfigForm<"tickets">
                                            {...card}
                                            key={reply.name}
                                            title={`Canned reply: ${category.name}/${reply.name}`}
                                            description="Choose the template this canned reply uses, or remove it"
                                            snapshot={{
                                                revision,
                                                values: {
                                                    source: JSON.stringify({
                                                        kind: "template",
                                                        name: reply.templateName,
                                                        revision: reply.templateRevision,
                                                    }),
                                                    remove: false,
                                                },
                                            }}
                                            operation={(values) => {
                                                if (values.remove)
                                                    return {
                                                        type: "canned-remove",
                                                        name: category.name,
                                                        expectedRevision: category.revision,
                                                        cannedName: reply.name,
                                                    }
                                                const source = templateValue(values.source)
                                                return {
                                                    type: "canned-set",
                                                    name: category.name,
                                                    expectedRevision: category.revision,
                                                    cannedName: reply.name,
                                                    templateName: source.name,
                                                    expectedTemplateRevision: source.revision,
                                                }
                                            }}
                                            fields={(values, edit, disabled) => (
                                                <>
                                                    <label>
                                                        <input
                                                            type="checkbox"
                                                            checked={Boolean(values.remove)}
                                                            disabled={disabled}
                                                            onChange={(event) => edit("remove", event.target.checked)}
                                                        />
                                                        Remove this canned reply
                                                    </label>
                                                    {!values.remove && (
                                                        <TemplatePicker
                                                            {...templates}
                                                            follows
                                                            label="Canned reply template"
                                                            value={String(values.source)}
                                                            onChange={(value) => edit("source", value)}
                                                            disabled={disabled}
                                                        />
                                                    )}
                                                </>
                                            )}
                                        />
                                    ))}
                                    <ConfigForm<"tickets">
                                        {...card}
                                        title={`Add canned reply: ${category.name}`}
                                        description="Choose the template this canned reply uses"
                                        snapshot={{ revision, values: { name: "", source: "" } }}
                                        submitLabel="Add canned reply"
                                        operation={(values) => {
                                            const source = templateValue(values.source)
                                            return {
                                                type: "canned-set",
                                                name: category.name,
                                                expectedRevision: category.revision,
                                                cannedName: nameValue(values.name, "canned reply name"),
                                                templateName: source.name,
                                                expectedTemplateRevision: source.revision,
                                            }
                                        }}
                                        fields={(values, edit, disabled) => (
                                            <>
                                                <label>
                                                    Canned reply name
                                                    <input
                                                        required
                                                        maxLength={32}
                                                        value={String(values.name)}
                                                        disabled={disabled}
                                                        onChange={(event) => edit("name", event.target.value)}
                                                    />
                                                </label>
                                                <TemplatePicker
                                                    {...templates}
                                                    follows
                                                    label="Canned reply template"
                                                    value={String(values.source)}
                                                    onChange={(value) => edit("source", value)}
                                                    disabled={disabled}
                                                />
                                            </>
                                        )}
                                    />
                                </div>
                            </details>
                            <ConfigForm<"tickets">
                                {...card}
                                title={`Delete ticket category: ${category.name}`}
                                description="Delete this category. Open tickets stay accessible"
                                submitUnchanged
                                snapshot={{ revision, values: {}, context: category.revision }}
                                submitLabel="Delete ticket category"
                                operation={() => ({
                                    type: "category-delete",
                                    name: category.name,
                                    expectedRevision: category.revision,
                                })}
                                fields={() => null}
                            />
                        </div>
                    </details>
                )
            })}
            <ConfigForm<"tickets">
                {...common}
                title="Create ticket category"
                description="Choose visibility, parent category, and support roles. Add questions and saved replies after creating"
                snapshot={{ revision, values: categoryValues() }}
                submitLabel="Create ticket category"
                operation={(values) => ({
                    type: "category-create",
                    name: nameValue(values.name, "ticket category name"),
                    visibility: values.visibility as TicketVisibility,
                    description: String(values.description),
                    parentId: values.parentId ? idValue(values.parentId, "parent category") : null,
                    supportRoleIds: idsValue(values.supportRoleIds, TICKET_SUPPORT_ROLES, "support roles"),
                })}
                fields={(values, edit, disabled) => (
                    <CategoryFields props={props} values={values} edit={edit} disabled={disabled} />
                )}
            />
            <ConfigurationPages
                nextCursors={props.remote.nextCursors}
                loadPage={props.loadPage}
                loading={props.loadingPage}
            />
        </div>
    )
}
function TicketAudience({
    props,
    visibility,
    roles,
}: {
    props: ConfigSectionProps<"tickets">
    visibility: FormValues[string] | undefined
    roles: readonly string[]
}) {
    const names = roles.map((id) => props.catalog?.roles.find((role) => role.id === id)?.name ?? "role " + id)
    return (
        <p>
            {visibility === "public"
                ? "Public ticket · Every server member can read the conversation"
                : "Private ticket · The requester, owner and administrators can read the conversation" +
                  (names.length ? ", along with " + names.join(", ") : "")}
        </p>
    )
}
function CategoryFields({
    props,
    values,
    edit,
    disabled,
    existing,
}: {
    props: ConfigSectionProps<"tickets">
    values: FormValues
    edit: (key: string, value: string | boolean) => void
    disabled: boolean
    existing?: boolean
}) {
    const roles = JSON.parse(String(values.supportRoleIds)) as string[]
    const picks = { loading: props.catalogLoading, allowManual: props.catalogError, catalog: true }
    return (
        <>
            {!existing && (
                <label>
                    Ticket category name
                    <input
                        required
                        maxLength={32}
                        value={String(values.name)}
                        disabled={disabled}
                        onChange={(event) => edit("name", event.target.value)}
                    />
                </label>
            )}
            {existing && (
                <label>
                    <input
                        type="checkbox"
                        checked={Boolean(values.enabled)}
                        disabled={disabled}
                        onChange={(event) => edit("enabled", event.target.checked)}
                    />
                    Ticket category enabled
                </label>
            )}
            <ChoiceField
                label="Ticket visibility"
                value={String(values.visibility)}
                onChange={(value) => edit("visibility", value)}
                disabled={disabled}
                options={[
                    { value: "private", label: "Private: Requester and support roles" },
                    { value: "public", label: "Public: Server members" },
                ]}
            />
            <label>
                Ticket category description
                <textarea
                    maxLength={1000}
                    value={String(values.description)}
                    disabled={disabled}
                    onChange={(event) => edit("description", event.target.value)}
                />
            </label>
            <SearchPicker
                {...picks}
                label="Ticket parent category"
                options={props.catalog?.channels.filter((channel) => channel.type === 4) ?? []}
                value={values.parentId ? [String(values.parentId)] : []}
                disabled={disabled}
                onChange={(ids) => edit("parentId", ids[0] ?? "")}
            />
            <SearchPicker
                {...picks}
                label="Ticket support roles"
                options={selectableRoles(props.catalog)}
                multiple
                value={roles}
                disabled={disabled}
                onChange={(ids) => edit("supportRoleIds", JSON.stringify(ids))}
            />
            <span className="field-help">Changing support roles needs a current Owner or Administrator</span>
            <div className="message-preview">
                <strong>Sample ticket after saving</strong>
                <TicketAudience props={props} visibility={values.visibility} roles={roles} />
            </div>
            {existing && (
                <StringList
                    label="Intake questions"
                    value={String(values.questions)}
                    onChange={(value) => edit("questions", value)}
                    disabled={disabled}
                    max={TICKET_QUESTIONS}
                    maxLength={200}
                />
            )}
        </>
    )
}

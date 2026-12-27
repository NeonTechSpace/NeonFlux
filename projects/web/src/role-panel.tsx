import { isId, TITLE_LENGTH } from "@neonflux/contracts/common"
import type { PublishingContent } from "@neonflux/contracts/publishing-base"
import {
    ROLES_MAPPING_SCOPE,
    ROLES_PANEL_MAPPINGS,
    type RolesMapping,
    type RolesPanel,
} from "@neonflux/contracts/roles"
import type { DashboardCatalog } from "@neonflux/backend/dashboard-contracts"
import { useEffect, useRef, useState } from "react"
import { useCatalogRefresh } from "./catalog"
import { publicationChannels, selectableRoles } from "./catalog-options"
import { MessageBuilder } from "./message-builder"
import { Choices } from "./form-parts"
import { validateMessage } from "./message-content"
import { SearchPicker } from "./search-picker"
import { FormInputError } from "./settings-form"
import type { FieldWords, FormSaveMeta, FormValues } from "./settings-form"

export type PanelKind = "reaction" | "verification"
const emojis = "✅ ⭐ 🎮 🎨 🎵 📣 📚 💬 🎬 🏆 🔔 💡 🌙 ☀️ 🔥 💜 💙 💚 💛 🧡 ❤️ 🐱 🐶 🍕".split(" ")
const starters: Record<PanelKind, string> = {
    reaction: "React to pick your roles",
    verification: "Read the rules, then react below to get in",
}
const likelyChannels: Record<PanelKind, RegExp> = { reaction: /role/i, verification: /rule|verif/i }

/** Keeps a row's own identity while rows are added and removed, so its open parts and focus stay with it */
export function useRowKeys(length: number) {
    const nextIdRef = useRef(0)
    const keysRef = useRef<string[]>([])
    const mint = () => `row-${++nextIdRef.current}`
    while (keysRef.current.length < length) keysRef.current.push(mint())
    if (keysRef.current.length > length) keysRef.current = keysRef.current.slice(0, length)
    const addKey = () => {
        keysRef.current = [...keysRef.current, mint()]
    }
    const removeKey = (index: number) => {
        keysRef.current = keysRef.current.filter((_, i) => i !== index)
    }
    return { keys: keysRef.current, addKey, removeKey }
}
export function parseIds(text: string, max = 20): string[] {
    const ids = JSON.parse(text) as unknown
    if (!Array.isArray(ids) || ids.length > max || ids.some((id) => !isId(id)) || new Set(ids).size !== ids.length)
        throw new FormInputError(`Choose up to ${max} distinct roles`)
    return ids as string[]
}
export function parseMappings(text: string, kind: PanelKind): RolesMapping[] {
    const rows = JSON.parse(text) as RolesMapping[]
    if (rows.length < 1 || rows.length > (kind === "verification" ? 1 : ROLES_PANEL_MAPPINGS))
        throw new FormInputError(
            kind === "verification"
                ? "Verification gives exactly one role"
                : `Choose one to ${ROLES_PANEL_MAPPINGS} roles`,
        )
    for (const row of rows) {
        if (!row.emoji.trim() || !isId(row.roleId)) throw new FormInputError("Each reaction needs an emoji and a role")
        parseIds(JSON.stringify(row.prerequisiteRoleIds), ROLES_MAPPING_SCOPE)
        parseIds(JSON.stringify(row.exclusionRoleIds), ROLES_MAPPING_SCOPE)
    }
    if (new Set(rows.map((row) => row.emoji)).size !== rows.length)
        throw new FormInputError("Each emoji can appear once in a message")
    if (new Set(rows.map((row) => row.roleId)).size !== rows.length)
        throw new FormInputError("Each role can come from one emoji in a message")
    return rows
}
/** What the form's stored values say, for the list of unsaved changes */
export const panelWords: FieldWords = {
    mappings: (value, name) =>
        (JSON.parse(value) as RolesMapping[]).map(({ emoji, roleId }) => `${emoji} ${name(roleId)}`).join(", "),
    message: { keep: "Change the posted one", new: "Post a new one" },
}
/** A panel posted at its current revision changes under its posted message */
export const postedInPlace = (panel: RolesPanel) => panel.published?.revision === panel.revision
/** The form values of a panel, or of a new one that is posted as soon as it is created */
export function panelValues(kind: PanelKind, panel?: RolesPanel, catalog?: DashboardCatalog, name = ""): FormValues {
    const mapping: RolesMapping = { emoji: "✅", roleId: "", prerequisiteRoleIds: [], exclusionRoleIds: [] }
    return {
        name: panel?.name ?? name,
        mappings: JSON.stringify(panel?.mappings ?? [mapping]),
        enabled: panel?.enabled ?? true,
        exclusive: panel?.exclusive ?? false,
        publish: !panel,
        message: "keep",
        channelId:
            panel?.published?.channelId ??
            publicationChannels(catalog).find((channel) => likelyChannels[kind].test(channel.name))?.id ??
            "",
        content: JSON.stringify(panel?.published?.content ?? { content: starters[kind] }),
    }
}
/** The message a save posts, or changes in place, if it does either */
export function panelPublication(
    draft: FormValues,
    base: FormValues,
    panel?: RolesPanel,
): { channelId: string; content: PublishingContent; edit?: true } | undefined {
    const content = () => validateMessage(JSON.parse(String(draft.content)))
    if (panel && postedInPlace(panel) && draft.message !== "new")
        return draft.content === base.content
            ? undefined
            : { channelId: panel.published!.channelId, content: content(), edit: true }
    if (!draft.publish && draft.message !== "new") return
    const channelId = String(draft.channelId).trim()
    if (!isId(channelId)) throw new FormInputError("Choose a channel to post in")
    return { channelId, content: content() }
}
export function panelPatch(draft: FormValues, panel: RolesPanel, kind: PanelKind, meta: FormSaveMeta) {
    const mappings = parseMappings(String(draft.mappings), kind)
    const baseMappings = JSON.parse(String(meta.baseValues.mappings)) as RolesMapping[]
    const patch: { enabled?: boolean; exclusive?: boolean; mappings?: RolesMapping[] } = {}
    const expectedBase: Record<string, unknown> = {}
    if (meta.dirtyKeys.has("enabled") && Boolean(draft.enabled) !== Boolean(meta.baseValues.enabled)) {
        patch.enabled = Boolean(draft.enabled)
        expectedBase.enabled = Boolean(meta.baseValues.enabled)
    }
    if (meta.dirtyKeys.has("exclusive") && Boolean(draft.exclusive) !== Boolean(meta.baseValues.exclusive)) {
        patch.exclusive = Boolean(draft.exclusive)
        expectedBase.exclusive = Boolean(meta.baseValues.exclusive)
    }
    if (meta.dirtyKeys.has("mappings") && JSON.stringify(mappings) !== JSON.stringify(baseMappings)) {
        patch.mappings = mappings
        expectedBase.mappings = baseMappings
    }
    if (!Object.keys(patch).length) {
        patch.enabled = panel.enabled
        expectedBase.enabled = Boolean(meta.baseValues.enabled)
    }
    return { patch, expectedBase }
}

/** The emoji of one reaction, shown as Fluxer shows it under a message. It takes any emoji and offers common ones */
function EmojiField({
    label,
    value,
    onChange,
    disabled,
}: {
    label: string
    value: string
    onChange: (emoji: string) => void
    disabled: boolean
}) {
    const [open, setOpen] = useState(false),
        input = useRef<HTMLInputElement>(null),
        picked = useRef(false)
    return (
        <div
            className="emoji-field"
            onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
            }}
            onKeyDown={(event) => {
                if (event.key !== "Escape" || !open) return
                event.stopPropagation()
                setOpen(false)
            }}
        >
            <input
                ref={input}
                aria-label={label}
                required
                maxLength={128}
                disabled={disabled}
                value={value}
                onFocus={() => {
                    // The focus that comes back after a choice does not open the choices again
                    if (!picked.current) setOpen(true)
                    picked.current = false
                }}
                onClick={() => setOpen(true)}
                onChange={(event) => {
                    setOpen(false)
                    onChange(event.target.value)
                }}
            />
            {open && !disabled && (
                <div className="emoji-choices" role="group" aria-label="Common emojis">
                    {emojis.map((emoji) => (
                        <button
                            key={emoji}
                            type="button"
                            aria-pressed={value === emoji}
                            onClick={() => {
                                onChange(emoji)
                                setOpen(false)
                                picked.current = true
                                input.current?.focus({ preventScroll: true })
                            }}
                        >
                            {emoji}
                        </button>
                    ))}
                    <p className="field-help">Type any other emoji, also custom ones as &lt;:party:123&gt;</p>
                </div>
            )}
        </div>
    )
}

/**
 * A message people react to for a role: What each emoji gives, the message as it will look, and where it goes. A saved panel's form says
 * what saving does to the posted message, since a change shows on it at once or needs a new one
 */
export function PanelFields({
    values,
    edit,
    disabled,
    kind,
    panel,
    onPostChange,
    catalog,
    catalogLoading,
    catalogError,
}: {
    values: FormValues
    edit: (key: string, value: string | boolean) => void
    disabled: boolean
    kind: PanelKind
    /** The saved panel, when this is not a new one */
    panel?: RolesPanel | undefined
    onPostChange?: ((publish: boolean) => void) | undefined
    catalog?: DashboardCatalog | undefined
    catalogLoading?: boolean | undefined
    catalogError?: boolean | undefined
}) {
    const mappings = JSON.parse(String(values.mappings)) as RolesMapping[],
        channels = publicationChannels(catalog),
        roles = selectableRoles(catalog),
        refresh = useCatalogRefresh()
    const inPlace = Boolean(panel && postedInPlace(panel)),
        wasPosted = Boolean(panel?.published),
        outdated = wasPosted && panel!.published!.revision !== panel!.revision,
        publishing = inPlace ? values.message === "new" : Boolean(values.publish)
    useEffect(() => onPostChange?.(publishing), [onPostChange, publishing])
    const { keys, addKey, removeKey } = useRowKeys(mappings.length)
    const roleName = (id: string) => roles.find((role) => role.id === id)?.name ?? `Role ${id}`,
        channelName = (id: string) => channels.find((channel) => channel.id === id)?.name ?? `channel ${id}`
    // The posted message of a panel that fell behind does not follow a change, so the change posts a new one
    const change = (key: string, value: string | boolean) => {
        edit(key, value)
        if (wasPosted && !inPlace && !values.publish) edit("publish", true)
    }
    const changeMappings = (rows: RolesMapping[]) => {
        change("mappings", JSON.stringify(rows))
        // Accepted rules stand for the role they gave, so another emoji or role asks everyone again on a new message
        if (inPlace && kind === "verification")
            edit("message", JSON.stringify(rows) === JSON.stringify(panel!.mappings) ? "keep" : "new")
    }
    const patch = (index: number, row: Partial<RolesMapping>) =>
        changeMappings(mappings.map((mapping, i) => (i === index ? { ...mapping, ...row } : mapping)))
    const message = JSON.parse(String(values.content)) as PublishingContent
    const unlisted = mappings.filter(
        ({ emoji, roleId }) =>
            emoji && roleId && !`${message.content}\n${message.embed?.description ?? ""}`.includes(emoji),
    )
    const scope = (label: string, ids: string[], onChange: (ids: string[]) => void) => (
        <SearchPicker
            catalog
            label={label}
            options={roles}
            loading={catalogLoading}
            allowManual={catalogError}
            disabled={disabled}
            multiple
            value={ids}
            onChange={onChange}
        />
    )
    const target = String(values.channelId)
    return (
        <>
            <div className="reactions-field" role="group" aria-label="Reactions and their roles">
                <div className="reactions-head">
                    <h3>{kind === "verification" ? "Reaction" : "Reactions"}</h3>
                    {refresh && (
                        <button
                            type="button"
                            className="picker-refresh secondary"
                            title="Load the server's current roles and channels"
                            disabled={refresh.busy}
                            onClick={refresh.refresh}
                        >
                            {refresh.refreshing ? "Loading…" : "Reload roles"}
                        </button>
                    )}
                </div>
                <ul>
                    {mappings.map((mapping, index) => {
                        const limits = mapping.prerequisiteRoleIds.length + mapping.exclusionRoleIds.length
                        return (
                            <li key={keys[index]}>
                                <div className="reaction-row">
                                    <EmojiField
                                        label={`Emoji ${index + 1}`}
                                        value={mapping.emoji}
                                        disabled={disabled}
                                        onChange={(emoji) => patch(index, { emoji })}
                                    />
                                    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                                        <path d="M5 12h14M13 6l6 6-6 6" />
                                    </svg>
                                    <SearchPicker
                                        label={`Role ${index + 1}`}
                                        hideLabel
                                        options={roles}
                                        loading={catalogLoading}
                                        allowManual={catalogError}
                                        value={mapping.roleId ? [mapping.roleId] : []}
                                        disabled={disabled}
                                        onChange={(ids) => patch(index, { roleId: ids[0] ?? "" })}
                                    />
                                    {mappings.length > 1 && (
                                        <button
                                            type="button"
                                            className="quiet row-remove"
                                            aria-label={`Remove ${mapping.emoji || `reaction ${index + 1}`}`}
                                            disabled={disabled}
                                            onClick={() => {
                                                removeKey(index)
                                                changeMappings(mappings.filter((_, i) => i !== index))
                                            }}
                                        >
                                            ×
                                        </button>
                                    )}
                                </div>
                                <details>
                                    <summary>{limits ? "Only for some members" : "Limit who can take it"}</summary>
                                    <div className="field-pair">
                                        {scope(`Needs all of these roles`, mapping.prerequisiteRoleIds, (ids) =>
                                            patch(index, { prerequisiteRoleIds: ids }),
                                        )}
                                        {scope(`Not with any of these roles`, mapping.exclusionRoleIds, (ids) =>
                                            patch(index, { exclusionRoleIds: ids }),
                                        )}
                                    </div>
                                </details>
                            </li>
                        )
                    })}
                </ul>
                {kind === "reaction" && (
                    <button
                        type="button"
                        className="secondary"
                        disabled={disabled || mappings.length >= ROLES_PANEL_MAPPINGS}
                        onClick={() => {
                            addKey()
                            const free = emojis.find((emoji) => !mappings.some((row) => row.emoji === emoji)) ?? ""
                            changeMappings([
                                ...mappings,
                                { emoji: free, roleId: "", prerequisiteRoleIds: [], exclusionRoleIds: [] },
                            ])
                        }}
                    >
                        Add another role
                    </button>
                )}
                {mappings.length >= ROLES_PANEL_MAPPINGS && (
                    <p className="field-help">{`${ROLES_PANEL_MAPPINGS} roles is the most a message can have`}</p>
                )}
            </div>
            {kind === "reaction" && (mappings.length > 1 || Boolean(values.exclusive)) && (
                <Choices
                    label="Members may take"
                    value={values.exclusive ? "one" : "any"}
                    disabled={disabled}
                    onChange={(value) => {
                        change("exclusive", value === "one")
                        // A posted message cannot start to allow one role only, because people may already hold several
                        if (inPlace) edit("message", value === "one" && !panel!.exclusive ? "new" : "keep")
                    }}
                    options={[
                        { value: "any", label: "Any of them" },
                        { value: "one", label: "Only one" },
                    ]}
                />
            )}
            <div className="panel-message">
                <h3>The message</h3>
                {(publishing || !panel) && (
                    <SearchPicker
                        catalog
                        label={publishing ? "Post it in" : "Channel"}
                        options={channels}
                        loading={catalogLoading}
                        allowManual={catalogError}
                        value={target ? [target] : []}
                        disabled={disabled}
                        onChange={(ids) => edit("channelId", ids[0] ?? "")}
                    />
                )}
                <MessageBuilder
                    value={String(values.content)}
                    disabled={disabled}
                    onChange={(content) => change("content", content)}
                    channelLabel={target ? channelName(target) : undefined}
                    names={catalog}
                    preview={{ reactions: mappings.map((mapping) => mapping.emoji).filter(Boolean) }}
                />
                {kind === "reaction" && unlisted.length > 0 && (
                    <button
                        type="button"
                        className="secondary"
                        disabled={disabled}
                        onClick={() => {
                            const list = unlisted.map(({ emoji, roleId }) => `${emoji} ${roleName(roleId)}`).join("\n")
                            change(
                                "content",
                                JSON.stringify({ ...message, content: [message.content.trimEnd(), list].join("\n") }),
                            )
                        }}
                    >
                        Write the roles into the message
                    </button>
                )}
            </div>
            {!panel && kind === "reaction" && (
                <label>
                    Name
                    <input
                        required
                        maxLength={TITLE_LENGTH}
                        value={String(values.name)}
                        disabled={disabled}
                        onChange={(event) => edit("name", event.target.value)}
                    />
                </label>
            )}
            {panel && kind === "reaction" && (
                <label>
                    <input
                        type="checkbox"
                        checked={Boolean(values.enabled)}
                        disabled={disabled}
                        onChange={(event) => edit("enabled", event.target.checked)}
                    />
                    Reactions give roles
                </label>
            )}
            <label>
                <input
                    type="checkbox"
                    checked={publishing}
                    disabled={disabled}
                    onChange={(event) =>
                        inPlace
                            ? edit("message", event.target.checked ? "new" : "keep")
                            : edit("publish", event.target.checked)
                    }
                />
                {!panel ? "Post it right away" : wasPosted ? "Post it again as a new message" : "Post it"}
            </label>
            {wasPosted && publishing && (
                <p className="field-help" role="status">
                    {kind === "verification"
                        ? "Everyone NeonFlux let in accepts the rules again"
                        : "The old message stops giving roles"}
                </p>
            )}
            {outdated && !publishing && (
                <p className="notice" role="status">
                    The posted message is older than the last change and gives no roles
                </p>
            )}
            {Boolean(panel?.published?.pendingClear?.length) && (
                <p className="field-help">{`Still being updated: ${panel!.published!.pendingClear!.join(" ")}`}</p>
            )}
        </>
    )
}

import {
    ROLE_PICKER_MENU_ROLES,
    ROLE_PICKER_MENUS,
    ROLE_PICKER_ROLES,
    type RolePickerMode,
} from "@neonflux/contracts/role-picker"
import { ConfigForm, rowCard, savedRows } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { AccessForm, ChoiceField } from "./configuration-fields"
import { idsValue, nameValue } from "./configuration-values"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"
import { SearchPicker } from "./search-picker"
import { selectableRoles } from "./catalog-options"

const modes = [
    { value: "single", label: "Single choice, one role at a time" },
    { value: "multi", label: "Multiple choice" },
]
function description(values: FormValues) {
    const text = String(values.description).trim()
    if (text.length > 200 || /[\r\n]/.test(text))
        throw new FormInputError("Keep the description to one line of up to 200 characters")
    return text ? { description: text } : {}
}
const ids = (value: string | boolean | undefined) => JSON.parse(String(value)) as string[]

export function RolePickerSettings(props: ConfigSectionProps<"rolepicker">) {
    const { data, configRevision: revision, jobs } = props.remote,
        { settings, access } = data,
        saved = savedRows(settings.menus, props.removedDefinitions, (menu) => `menu:${menu.name}`),
        common = { queue: props.queue, connected: props.connected, jobs }
    const roles = selectableRoles(props.catalog),
        picks = { loading: props.catalogLoading, allowManual: props.catalogError, catalog: true }
    const menuPreview = (values: FormValues) => {
        const labels = ids(values.roleIds).map((id) => roles.find((role) => role.id === id)?.name ?? `Role ${id}`)
        return (
            <div className="mapping-row">
                <h3>Member preview · {values.mode === "single" ? "Choose one" : "Choose any number"}</h3>
                {values.description && <p>{values.description}</p>}
                {labels.length ? (
                    <ul className="panel-list">
                        {labels.map((label, index) => (
                            <li key={index}>{label}</li>
                        ))}
                    </ul>
                ) : (
                    <p>Choose roles to preview the menu</p>
                )}
                {labels.length > 1 && (
                    <span className="field-help">
                        Example ·{" "}
                        {values.mode === "single"
                            ? `Claiming ${labels[1]} replaces ${labels[0]} if the bot can remove it`
                            : `Members can keep both ${labels[0]} and ${labels[1]}`}
                    </span>
                )}
                {!settings.enabled && (
                    <p className="field-help">Role picker is off. Enable it separately to make menus available</p>
                )}
            </div>
        )
    }
    const menuFields = (
        values: FormValues,
        edit: (key: string, value: string | boolean) => void,
        disabled: boolean,
        label: string,
    ) => (
        <>
            <label>
                {label} description
                <input
                    maxLength={200}
                    value={String(values.description)}
                    disabled={disabled}
                    onChange={(event) => edit("description", event.target.value)}
                />
            </label>
            <span className="field-help">Optional, shown to members above the roles</span>
            <ChoiceField
                label={`${label} choice`}
                value={String(values.mode)}
                onChange={(value) => edit("mode", value)}
                disabled={disabled}
                options={modes}
            />
            <SearchPicker
                {...picks}
                label={`${label} roles`}
                options={roles}
                multiple
                value={ids(values.roleIds)}
                disabled={disabled}
                onChange={(next) => edit("roleIds", JSON.stringify(next))}
            />
            {menuPreview(values)}
            <p className="field-help">
                {`The menus hold up to ${ROLE_PICKER_ROLES} roles together. Each role must sit below the bot's top role and yours, carry no moderation or management permissions and belong to one menu only`}
            </p>
        </>
    )
    const menuOperation = (name: string) => (values: FormValues) => ({
        type: "menu-set" as const,
        name,
        mode: values.mode as RolePickerMode,
        roleIds: idsValue(values.roleIds, ROLE_PICKER_MENU_ROLES, "menu roles"),
        ...description(values),
    })
    return (
        <div className="role-section">
            <ConfigForm<"rolepicker">
                {...common}
                title="Role picker"
                description="Members who sign in to this website choose roles from these menus. The bot checks each member's current roles and permissions before it changes a role"
                snapshot={{ revision, values: { enabled: settings.enabled } }}
                operation={(values) => ({ type: "module", enabled: Boolean(values.enabled) })}
                fields={(values, edit, disabled) => (
                    <label>
                        <input
                            type="checkbox"
                            checked={Boolean(values.enabled)}
                            disabled={disabled}
                            onChange={(event) => edit("enabled", event.target.checked)}
                        />
                        Role picker enabled
                    </label>
                )}
            />
            {settings.menus.map((menu) => {
                const { card } = rowCard(common, props.removedDefinitions, `menu:${menu.name}`)
                return (
                    <details key={menu.name}>
                        <summary>
                            Menu {menu.name}: {menu.mode === "single" ? "Single choice" : "Multiple choice"},{" "}
                            {menu.roleIds.length} roles
                        </summary>
                        <div className="role-section">
                            <ConfigForm<"rolepicker">
                                {...card}
                                title={`Menu ${menu.name}`}
                                description="Saving replaces this menu. Roles members already chose stay with them"
                                snapshot={{
                                    revision,
                                    values: {
                                        description: menu.description ?? "",
                                        mode: menu.mode,
                                        roleIds: JSON.stringify(menu.roleIds),
                                    },
                                }}
                                operation={menuOperation(menu.name)}
                                fields={(values, edit, disabled) =>
                                    menuFields(values, edit, disabled, `Menu ${menu.name}`)
                                }
                            />
                            <ConfigForm<"rolepicker">
                                {...card}
                                title={`Remove menu ${menu.name}`}
                                description="Members can no longer choose these roles here. Roles they already chose stay"
                                submitLabel="Remove menu"
                                submitUnchanged
                                snapshot={{ revision, values: {}, context: menu }}
                                operation={() => ({ type: "menu-remove", name: menu.name })}
                                fields={() => null}
                            />
                        </div>
                    </details>
                )
            })}
            {saved.length < ROLE_PICKER_MENUS ? (
                <ConfigForm<"rolepicker">
                    {...common}
                    title="Add menu"
                    description={`A server can have ${ROLE_PICKER_MENUS} menus. ${saved.length} are in use`}
                    snapshot={{ revision, values: { name: "", description: "", mode: "multi", roleIds: "[]" } }}
                    operation={(values) => {
                        const name = nameValue(values.name, "menu name")
                        if (saved.some((menu) => menu.name === name))
                            throw new FormInputError("A menu with this name already exists")
                        return menuOperation(name)(values)
                    }}
                    fields={(values, edit, disabled) => (
                        <>
                            <label>
                                Menu name
                                <input
                                    required
                                    maxLength={32}
                                    value={String(values.name)}
                                    disabled={disabled}
                                    onChange={(event) => edit("name", event.target.value)}
                                />
                            </label>
                            <span className="field-help">
                                Up to 32 lowercase letters, digits, underscores or hyphens
                            </span>
                            {menuFields(values, edit, disabled, "New menu")}
                        </>
                    )}
                />
            ) : (
                <section className="panel">
                    <h2>Add menu</h2>
                    <p className="muted">{`This server has the maximum of ${ROLE_PICKER_MENUS} menus. Remove one to add another`}</p>
                </section>
            )}
            <AccessForm<"rolepicker"> {...props} access={access} what="use the role picker" />
        </div>
    )
}

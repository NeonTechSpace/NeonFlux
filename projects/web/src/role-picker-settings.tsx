import {
    ROLE_PICKER_MENU_ROLES,
    ROLE_PICKER_MENUS,
    ROLE_PICKER_ROLES,
    type RolePickerMode,
} from "@neonflux/contracts/role-picker"
import { selectableRoles } from "./catalog-options"
import { ConfigForm, rowCard, savedRows } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { AccessForm } from "./configuration-fields"
import { idsValue } from "./configuration-values"
import { Item, Items } from "./page-parts"
import { Adder, Choices, PowerForm, plainName } from "./form-parts"
import { SearchPicker } from "./search-picker"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"
import { nameFrom, RoleTag } from "./welcome-parts"

const ids = (value: string | boolean | undefined) => JSON.parse(String(value)) as string[]
function description(values: FormValues) {
    const text = String(values.description).trim()
    if (text.length > 200 || /[\r\n]/.test(text))
        throw new FormInputError("Keep the line for members to one line of up to 200 characters")
    return text ? { description: text } : {}
}

export function RolePickerSettings(props: ConfigSectionProps<"rolepicker">) {
    const { data, configRevision: revision, jobs } = props.remote,
        { settings, access } = data,
        saved = savedRows(settings.menus, props.removedDefinitions, (menu) => `menu:${menu.name}`),
        common = { queue: props.queue, connected: props.connected, jobs }
    const roles = selectableRoles(props.catalog),
        roleOf = (id: string) => roles.find((role) => role.id === id) ?? { id, name: `Role ${id}` }
    const menuFields = (
        name: string,
        values: FormValues,
        edit: (key: string, value: string | boolean) => void,
        disabled: boolean,
    ) => (
        <div className="with-preview">
            <div>
                {name === "" && (
                    <label>
                        Name
                        <input
                            required
                            maxLength={32}
                            placeholder="colors"
                            value={String(values.name)}
                            disabled={disabled}
                            onChange={(event) => edit("name", event.target.value)}
                        />
                    </label>
                )}
                <SearchPicker
                    catalog
                    label="Roles"
                    options={roles}
                    loading={props.catalogLoading}
                    allowManual={props.catalogError}
                    multiple
                    value={ids(values.roleIds)}
                    disabled={disabled}
                    onChange={(next) => edit("roleIds", JSON.stringify(next))}
                />
                <Choices
                    label="Members may take"
                    value={String(values.mode)}
                    onChange={(value) => edit("mode", value)}
                    disabled={disabled}
                    options={[
                        { value: "multi", label: "Any of them" },
                        { value: "single", label: "Only one" },
                    ]}
                />
                <label>
                    Description, optional
                    <input
                        maxLength={200}
                        value={String(values.description)}
                        disabled={disabled}
                        onChange={(event) => edit("description", event.target.value)}
                    />
                </label>
            </div>
            <div className="menu-preview" role="group" aria-label="What members see">
                <h3>{plainName(name || nameFrom(values.name)) || "New menu"}</h3>
                {values.description && <p>{String(values.description)}</p>}
                {ids(values.roleIds).length > 0 && (
                    <ul>
                        {ids(values.roleIds).map((id, index) => (
                            <li key={id} data-held={index === 0 ? "true" : undefined}>
                                <RoleTag role={roleOf(id)} />
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </div>
    )
    const menuOperation = (name: string) => (values: FormValues) => {
        const roleIds = idsValue(values.roleIds, ROLE_PICKER_MENU_ROLES, "roles")
        const elsewhere = saved.find((menu) => menu.name !== name && menu.roleIds.some((id) => roleIds.includes(id)))
        if (elsewhere) {
            const id = elsewhere.roleIds.find((roleId) => roleIds.includes(roleId))!
            throw new FormInputError(`${roleOf(id).name} is already in ${elsewhere.name}. A role belongs to one menu`)
        }
        if (
            saved.reduce((sum, menu) => sum + (menu.name === name ? 0 : menu.roleIds.length), roleIds.length) >
            ROLE_PICKER_ROLES
        )
            throw new FormInputError(`The menus hold up to ${ROLE_PICKER_ROLES} roles together`)
        return { type: "menu-set" as const, name, mode: values.mode as RolePickerMode, roleIds, ...description(values) }
    }
    const fieldLabels = { name: "Name", description: "Line for members", mode: "Members may take", roleIds: "Roles" }
    return (
        <div className="role-section">
            <PowerForm
                section={props}
                title="Role picker"
                on={settings.enabled}
                operation={(enabled) => ({ type: "module", enabled })}
            />
            {settings.menus.length > 0 && (
                <Items label="Menus">
                    {settings.menus.map((menu) => {
                        const row = `menu:${menu.name}`,
                            { card } = rowCard(common, props.removedDefinitions, row)
                        return (
                            <Item
                                key={menu.name}
                                row={row}
                                name={plainName(menu.name)}
                                state={!settings.enabled ? "off" : menu.roleIds.length ? "on" : "setup"}
                            >
                                {() => (
                                    <>
                                        <div className="own-heads">
                                            <ConfigForm<"rolepicker">
                                                {...card}
                                                title={`Menu ${menu.name}`}
                                                description=""
                                                fieldLabels={fieldLabels}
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
                                                    menuFields(menu.name, values, edit, disabled)
                                                }
                                            />
                                        </div>
                                        <div className="own-heads">
                                            <ConfigForm<"rolepicker">
                                                {...card}
                                                title={`Remove ${menu.name}`}
                                                description=""
                                                submitLabel="Remove menu"
                                                submitUnchanged
                                                snapshot={{ revision, values: {}, context: menu }}
                                                operation={() => ({ type: "menu-remove", name: menu.name })}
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
            {saved.length < ROLE_PICKER_MENUS ? (
                <Adder label="New menu" open={!settings.menus.length} draftKey="Add menu" made={saved.length}>
                    <ConfigForm<"rolepicker">
                        {...common}
                        title="Add menu"
                        description=""
                        submitLabel="Create menu"
                        fieldLabels={fieldLabels}
                        snapshot={{ revision, values: { name: "", description: "", mode: "multi", roleIds: "[]" } }}
                        operation={(values) => {
                            const name = nameFrom(values.name)
                            if (!name) throw new FormInputError("Give the menu a name with letters or numbers")
                            if (saved.some((menu) => menu.name === name))
                                throw new FormInputError(`There is already a menu named ${name}`)
                            return menuOperation(name)(values)
                        }}
                        fields={(values, edit, disabled) => menuFields("", values, edit, disabled)}
                    />
                </Adder>
            ) : (
                <p className="field-help">{`${ROLE_PICKER_MENUS} menus is the most a server can have. Remove one to make another`}</p>
            )}
            <details>
                <summary>Who may use it</summary>
                <div className="own-heads">
                    <AccessForm<"rolepicker"> {...props} access={access} what="use the role picker" />
                </div>
            </details>
        </div>
    )
}

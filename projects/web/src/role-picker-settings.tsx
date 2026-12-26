import { TITLE_LENGTH } from "@neonflux/contracts/common"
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
import { freeName, idsValue, nameFrom } from "./configuration-values"
import { Item, Items } from "./page-parts"
import { Adder, Choices, Gone, PowerForm, titleOf, wordsOf } from "./form-parts"
import { SearchPicker } from "./search-picker"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"
import { RoleTag } from "./welcome-parts"

const ids = (value: string | boolean | undefined) => JSON.parse(String(value)) as string[]
const modes = [
    { value: "multi", label: "Any of them" },
    { value: "single", label: "Only one" },
]
const fieldLabels = { title: "Name", description: "Line for members", mode: "Members may take", roleIds: "Roles" },
    fieldWords = { mode: wordsOf(modes) }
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
        values: FormValues,
        edit: (key: string, value: string | boolean) => void,
        disabled: boolean,
    ) => (
        <div className="with-preview">
            <div>
                <label>
                    Name
                    <input
                        required
                        maxLength={TITLE_LENGTH}
                        placeholder="Colors"
                        value={String(values.title)}
                        disabled={disabled}
                        onChange={(event) => edit("title", event.target.value)}
                    />
                </label>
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
                    options={modes}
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
                <h3>{String(values.title).trim() || "New menu"}</h3>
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
    const menuOperation = (name: string, values: FormValues, before?: string) => {
        const title = String(values.title).trim()
        if (!title) throw new FormInputError("Give the menu a name")
        if (saved.some((menu) => menu.name !== name && titleOf(menu).toLowerCase() === title.toLowerCase()))
            throw new FormInputError(`There is already a menu named ${title}`)
        const roleIds = idsValue(values.roleIds, ROLE_PICKER_MENU_ROLES, "roles")
        const elsewhere = saved.find((menu) => menu.name !== name && menu.roleIds.some((id) => roleIds.includes(id)))
        if (elsewhere) {
            const id = elsewhere.roleIds.find((roleId) => roleIds.includes(roleId))!
            throw new FormInputError(
                `${roleOf(id).name} is already in ${titleOf(elsewhere)}. A role belongs to one menu`,
            )
        }
        if (
            saved.reduce((sum, menu) => sum + (menu.name === name ? 0 : menu.roleIds.length), roleIds.length) >
            ROLE_PICKER_ROLES
        )
            throw new FormInputError(`The menus hold up to ${ROLE_PICKER_ROLES} roles together`)
        return {
            type: "menu-set" as const,
            name,
            ...(title === before ? {} : { title }),
            mode: values.mode as RolePickerMode,
            roleIds,
            ...description(values),
        }
    }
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
                            { missing, card } = rowCard(common, props.removedDefinitions, row),
                            title = titleOf(menu)
                        return (
                            <Item
                                key={menu.name}
                                row={row}
                                name={title}
                                state={!settings.enabled ? "off" : menu.roleIds.length ? "on" : "setup"}
                            >
                                {() => (
                                    <>
                                        <Gone missing={missing} />
                                        <div className="own-heads">
                                            <ConfigForm<"rolepicker">
                                                {...card}
                                                title={`Menu ${title}`}
                                                draftKey={`Menu ${menu.name}`}
                                                description=""
                                                fieldLabels={fieldLabels}
                                                fieldWords={fieldWords}
                                                snapshot={{
                                                    revision,
                                                    values: {
                                                        title,
                                                        description: menu.description ?? "",
                                                        mode: menu.mode,
                                                        roleIds: JSON.stringify(menu.roleIds),
                                                    },
                                                }}
                                                operation={(values) => menuOperation(menu.name, values, title)}
                                                fields={menuFields}
                                            />
                                        </div>
                                        <div className="own-heads">
                                            <ConfigForm<"rolepicker">
                                                {...card}
                                                title={`Remove ${title}`}
                                                draftKey={`Remove ${menu.name}`}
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
                        snapshot={{ revision, values: { title: "", description: "", mode: "multi", roleIds: "[]" } }}
                        operation={(values) => {
                            // Commands need a name of their own, which a title in another script cannot give
                            const taken = saved.map((menu) => menu.name)
                            return menuOperation(freeName(nameFrom(values.title) || "menu", taken), values)
                        }}
                        fields={menuFields}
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

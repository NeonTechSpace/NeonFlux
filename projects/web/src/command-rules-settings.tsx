import {
    COMMAND_RULE_LIMIT,
    LIMITABLE_COMMANDS,
    isLimitableCommand,
    type CommandRule,
    type CommandRuleName,
} from "@neonflux/contracts/command-rules"
import { ConfigForm, rowCard, savedRows } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { Item, Items } from "./page-parts"
import { Adder, DraftFold, Gone, Named } from "./form-parts"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"
import { SearchPicker } from "./search-picker"
import { messageChannels, selectableRoles } from "./catalog-options"

const list = (value: string | boolean | undefined) => (typeof value === "string" && value ? value.split(",") : [])
const save = (command: CommandRuleName, values: FormValues) => ({
    type: "set" as const,
    command,
    channelIds: list(values.channelIds),
    roleIds: list(values.roleIds),
})

export function CommandRulesSettings(props: ConfigSectionProps<"commandrules">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs },
        saved = savedRows(data.rules, props.removedDefinitions, (rule) => `rule:${rule.command}`),
        ruled = new Set<string>(saved.map((rule) => rule.command))
    const prefix = props.prefix ?? "!"
    const channels = messageChannels(props.catalog),
        roles = selectableRoles(props.catalog)
    const names = (ids: readonly string[], options: readonly { id: string; name: string }[], mark: string) =>
        ids.map((id) => mark + (options.find((option) => option.id === id)?.name ?? id)).join(", ")
    const summary = (rule: Pick<CommandRule, "channelIds" | "roleIds">) =>
        `for ${names(rule.roleIds, roles, "") || "everyone"} ${rule.channelIds.length ? `in ${names(rule.channelIds, channels, "#")}` : "everywhere"}`
    const fields = (values: FormValues, edit: (key: string, value: string | boolean) => void, disabled: boolean) => (
        <>
            <SearchPicker
                catalog
                multiple
                label="Only these roles"
                options={roles}
                loading={props.catalogLoading}
                allowManual={props.catalogError}
                value={list(values.roleIds)}
                disabled={disabled}
                onChange={(ids) => edit("roleIds", ids.join(","))}
            />
            <SearchPicker
                catalog
                multiple
                label="Only these channels"
                options={channels}
                loading={props.catalogLoading}
                allowManual={props.catalogError}
                value={list(values.channelIds)}
                disabled={disabled}
                onChange={(ids) => edit("channelIds", ids.join(","))}
            />
        </>
    )
    return (
        <div className="role-section">
            {data.rules.length > 0 && (
                <Items label="Command rules">
                    {data.rules.map((rule) => {
                        const row = `rule:${rule.command}`,
                            { missing, card } = rowCard(common, props.removedDefinitions, row)
                        return (
                            <Item
                                key={rule.command}
                                row={row}
                                name={<Named fact={summary(rule)}>{prefix + rule.command}</Named>}
                            >
                                {() => (
                                    <>
                                        <Gone missing={missing} />
                                        <ConfigForm<"commandrules">
                                            {...card}
                                            embedded
                                            draftKey={row}
                                            title={`Rule for ${prefix}${rule.command}`}
                                            description=""
                                            snapshot={{
                                                revision,
                                                values: {
                                                    channelIds: rule.channelIds.join(","),
                                                    roleIds: rule.roleIds.join(","),
                                                },
                                            }}
                                            fieldLabels={{
                                                channelIds: "Only in these channels",
                                                roleIds: "Only these roles",
                                            }}
                                            fieldWords={{
                                                channelIds: (value, name) =>
                                                    value ? value.split(",").map(name).join(", ") : "Everywhere",
                                                roleIds: (value, name) =>
                                                    value ? value.split(",").map(name).join(", ") : "Everyone",
                                            }}
                                            operation={(values) => save(rule.command, values)}
                                            fields={(values, edit, disabled) => (
                                                <>
                                                    {fields(values, edit, disabled)}
                                                    {!values.channelIds && !values.roleIds && (
                                                        <p className="notice" role="status">
                                                            Without a channel and a role, saving removes this rule, and
                                                            everyone can use the command everywhere
                                                        </p>
                                                    )}
                                                </>
                                            )}
                                        />
                                        <DraftFold summary="Remove">
                                            {() => (
                                                <ConfigForm<"commandrules">
                                                    {...card}
                                                    embedded
                                                    draftKey={`rule-remove:${rule.command}`}
                                                    title={`Remove the rule for ${prefix}${rule.command}`}
                                                    description=""
                                                    submitLabel="Remove rule"
                                                    submitUnchanged
                                                    snapshot={{ revision, values: {}, context: rule.updatedAt }}
                                                    operation={() => ({ type: "clear", command: rule.command })}
                                                    fields={() => null}
                                                />
                                            )}
                                        </DraftFold>
                                    </>
                                )}
                            </Item>
                        )
                    })}
                </Items>
            )}
            {saved.length < COMMAND_RULE_LIMIT ? (
                <Adder
                    label="Limit a command"
                    draftKey="Add or change a rule"
                    made={saved.length}
                    open={!data.rules.length}
                >
                    <ConfigForm<"commandrules">
                        {...common}
                        embedded
                        title="Add or change a rule"
                        description=""
                        resetAfterApplied
                        submitLabel="Add rule"
                        snapshot={{ revision, values: { command: "", channelIds: "", roleIds: "" } }}
                        operation={(values) => {
                            const command = String(values.command)
                            if (!isLimitableCommand(command)) throw new FormInputError("Choose a command")
                            if (ruled.has(command))
                                throw new FormInputError(`${prefix}${command} is limited already. Change it above`)
                            const operation = save(command, values)
                            if (!operation.channelIds.length && !operation.roleIds.length)
                                throw new FormInputError("Choose a role or a channel")
                            return operation
                        }}
                        fields={(values, edit, disabled) => (
                            <>
                                <SearchPicker
                                    label="Command"
                                    options={LIMITABLE_COMMANDS.filter((command) => !ruled.has(command)).map(
                                        (command) => ({ id: command, name: prefix + command }),
                                    )}
                                    value={values.command ? [String(values.command)] : []}
                                    disabled={disabled}
                                    onChange={(ids) => edit("command", ids[0] ?? "")}
                                />
                                {fields(values, edit, disabled)}
                            </>
                        )}
                    />
                </Adder>
            ) : (
                <p className="muted">
                    That is the maximum of {COMMAND_RULE_LIMIT} limited commands. Remove one to add another
                </p>
            )}
        </div>
    )
}

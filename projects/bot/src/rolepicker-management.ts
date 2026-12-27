import { ownPath } from "@neonflux/contracts/own-pages"
import {
    MEMBER_ACCESS_ROLES,
    MEMBER_ACCESS_USERS,
    type MemberAccessLists,
    type MemberAccessOperation,
    type RolesRoleSnapshot,
} from "@neonflux/contracts/shared"
import {
    ROLE_PICKER_MENU_ROLES,
    ROLE_PICKER_MENUS,
    type RolePickerMode,
    type RolePickerOperation,
    type RolePickerSettings,
    type RolePickerState,
} from "@neonflux/contracts/role-picker"
import { format, type BotEventContext } from "@neontechspace/fluxerly/effect"
import { Effect } from "effect"
import type { BotConfig } from "./config.ts"
import { replyPrefix, withPrefix } from "./general-settings.ts"
import { dashboardUrl } from "./install-note.ts"
import { moderationActor } from "./moderation.ts"
import { nextPosition, noNextPage, pageKey, rememberPosition } from "./paging.ts"
import { sourceTimestamp } from "./responses.ts"
import { code, commandHelp, notSetUp, replyCard, replyText, usage, type Card } from "./reply-style.ts"
import { readRoleAuthority, rolePermissionFix } from "./role-permissions.ts"
import { reconcileRoleChange, roleSnapshots } from "./roles.ts"
import { RolesStoreError, rolesErrorMessage, type RolesStore } from "./roles-store.ts"
import { readSafetyAuthority } from "./safety-permissions.ts"
import { rolePickerHelp, type MemberAccessListCommand, type RolePickerCommand } from "./rolepicker-command.ts"
import {
    RolePickerStoreError,
    rolePickerDisplay,
    rolePickerErrorMessage,
    type RolePickerStore,
} from "./rolepicker-store.ts"

/** A member feature's command word and its name in titles, such as rolepicker and Role picker */
export type MemberFeature = { readonly command: string; readonly title: string }
/** Access list entries on one page of an access allowed or blocked list */
const ACCESS_PAGE = 10
/** The server's roles as the bot just read them, which tell the deleted ones on a list apart */
type ServerRoles = readonly { readonly id: string }[]
/** Mentions of roles. A mention of a deleted role shows no name, so its ID stands there for the command that takes it off the list */
const roleNames = (ids: readonly string[], serverRoles: ServerRoles) =>
    ids
        .map((id) => (serverRoles.some((role) => role.id === id) ? format.roleMention(id) : `${code(id)} (deleted)`))
        .join(", ")
/** Whether an allow list holds nothing but deleted roles, so nobody can use the feature */
const onlyDeleted = (access: MemberAccessLists, serverRoles: ServerRoles) =>
    access.allowRoleIds.length > 0 &&
    !access.allowUserIds.length &&
    !access.allowRoleIds.some((id) => serverRoles.some((role) => role.id === id))
/** Who may use a member feature, by its allow and block lists */
export const memberAccessWho = (access: MemberAccessLists, serverRoles: ServerRoles) =>
    !access.allowRoleIds.length && !access.allowUserIds.length
        ? "Every member who is not blocked"
        : onlyDeleted(access, serverRoles)
          ? "Nobody, because every role on the allow list was deleted"
          : "Only allowed members who are not blocked"
/** One list's size, such as 3 roles, 12 members or None */
const accessCount = (roleIds: readonly string[], userIds: readonly string[]) =>
    (
        [
            [roleIds.length, "role"],
            [userIds.length, "member"],
        ] as const
    )
        .filter(([count]) => count > 0)
        .map(
            ([count, noun]) =>
                `${usage(count, noun === "role" ? MEMBER_ACCESS_ROLES : MEMBER_ACCESS_USERS)} ${noun}${count === 1 ? "" : "s"}`,
        )
        .join(", ") || "None"
/** The access lists of a member feature, such as the role picker, as counts. The lists themselves page with access allowed and access blocked */
export function memberAccessCard(
    access: MemberAccessLists,
    feature: MemberFeature,
    prefix: string,
    serverRoles: ServerRoles,
): Card {
    const listed =
        access.allowRoleIds.length +
            access.allowUserIds.length +
            access.blockRoleIds.length +
            access.blockUserIds.length >
        0
    return {
        title: `${feature.title} access`,
        fields: [
            ["Who can use it", memberAccessWho(access, serverRoles)],
            ["Allowed", accessCount(access.allowRoleIds, access.allowUserIds)],
            ["Blocked", accessCount(access.blockRoleIds, access.blockUserIds)],
        ],
        footer: "A block always wins over an allow",
        ...(listed
            ? {
                  note: `List them with ${code(`${prefix}${feature.command} access allowed`)} or ${code(`${prefix}${feature.command} access blocked`)}`,
              }
            : {}),
    }
}
/** Reply with one page of the allow or block list, its roles and then its members, 10 entries at a time */
export function replyMemberAccessList(
    context: BotEventContext<"messageCreate">,
    serverId: string,
    access: MemberAccessLists,
    command: MemberAccessListCommand,
    feature: MemberFeature,
    serverRoles: ServerRoles,
) {
    const { message } = context,
        prefix = replyPrefix(serverId, message.guildId),
        word = command.list === "allow" ? "allowed" : "blocked"
    const key = pageKey(serverId, message, feature.command, "access", command.list),
        next = command.next ? nextPosition<number>(key) : 1
    if (next === undefined)
        return replyText(context, withPrefix(noNextPage(`!${feature.command} access ${word}`), prefix))
    const roleIds = command.list === "allow" ? access.allowRoleIds : access.blockRoleIds,
        userIds = command.list === "allow" ? access.allowUserIds : access.blockUserIds
    // Entries removed since the last page can shorten the list, so next shows its last page at most
    const pages = Math.max(1, Math.ceil((roleIds.length + userIds.length) / ACCESS_PAGE)),
        page = Math.min(next, pages)
    rememberPosition(key, page < pages ? page + 1 : undefined)
    const start = (page - 1) * ACCESS_PAGE,
        end = page * ACCESS_PAGE,
        title = `${feature.title} ${command.list} list`
    const roles = roleIds.slice(start, end),
        members = userIds.slice(Math.max(0, start - roleIds.length), Math.max(0, end - roleIds.length))
    return replyCard(
        context,
        serverId,
        !roles.length && !members.length
            ? {
                  title,
                  description:
                      command.list === "allow"
                          ? "Nobody is on the allow list, so every member who is not blocked can use it"
                          : "Nobody is on the block list",
              }
            : {
                  title,
                  fields: [
                      ...(roles.length ? [["Roles", roleNames(roles, serverRoles)] as const] : []),
                      ...(members.length ? [["Members", members.map(format.userMention).join(", ")] as const] : []),
                      ...(page < pages
                          ? [["Next", code(`${prefix}${feature.command} access ${word} next`)] as const]
                          : []),
                  ],
                  footer: accessCount(roleIds, userIds),
              },
    )
}
/** One access list change in one line, such as Added @Role to the block list for the role picker. An allow list change also says who can use the feature now */
export function memberAccessChange(
    operation: MemberAccessOperation,
    access: MemberAccessLists,
    feature: string,
    serverRoles: ServerRoles,
) {
    const who = onlyDeleted(access, serverRoles)
        ? `Nobody can use ${feature} now, because every role on the allow list was deleted`
        : `${memberAccessWho(access, serverRoles)} can use ${feature}`
    if (operation.type === "access-set") return who
    const names = operation.ids.map(operation.kind === "role" ? format.roleMention : format.userMention).join(", ")
    const line = `${operation.type === "access-add" ? `Added ${names} to` : `Removed ${names} from`} the ${operation.list} list for ${feature}`
    return operation.list === "allow" ? `${line}. ${who}` : line
}
type Menu = RolePickerSettings["menus"][number]
const rolePickerFeature: MemberFeature = { command: "rolepicker", title: "Role picker" }
/** Menu roles on one page of !rolepicker menu show */
const ROLE_PAGE = 10
const roles = (ids: readonly string[]) => ids.map(format.roleMention).join(", ") || "None"
/** Menus on one page of !rolepicker menu list */
const MENU_PAGE = 20
/** A menu's role count, which names the limit once it is nearly reached */
const roleCount = (count: number) => `${usage(count, ROLE_PICKER_MENU_ROLES)} role${count === 1 ? "" : "s"}`
const modeLabel = (mode: RolePickerMode) => (mode === "single" ? "Single choice" : "Multiple choice")
const modeName = (mode: RolePickerMode) => modeLabel(mode).toLowerCase()
/** One menu on one line, such as colors Single choice, 12 roles */
const menuLine = (menu: Menu) => `**${menu.name}** ${modeLabel(menu.mode)}, ${roleCount(menu.roleIds.length)}`
/** One menu with its mode, description and one page of its roles */
function menuCard(menu: Menu, page: number, pages: number, prefix: string, serverRoles: ServerRoles): Card {
    const roleIds = menu.roleIds.slice((page - 1) * ROLE_PAGE, page * ROLE_PAGE)
    return {
        title: `Menu ${menu.name}`,
        ...(menu.description ? { description: menu.description } : {}),
        fields: [
            ...(menu.title ? [["Name for members", menu.title] as const] : []),
            ["Mode", modeLabel(menu.mode)],
            [
                "Roles",
                roleIds.length
                    ? roleNames(roleIds, serverRoles)
                    : `None yet. Add some with ${code(`${prefix}rolepicker menu role add ${menu.name} @roles`)}`,
            ],
            ...(page < pages ? [["Next", code(`${prefix}rolepicker menu show ${menu.name} next`)] as const] : []),
        ],
        ...(menu.roleIds.length ? { footer: roleCount(menu.roleIds.length) } : {}),
    }
}
const statusCard = (
    state: RolePickerState,
    prefix: string,
    page: string | undefined,
    serverRoles: ServerRoles,
): Card => ({
    title: "Role picker",
    fields: [
        [
            "Status",
            state.settings.enabled
                ? page
                    ? `On. Members choose roles from these menus on the website: ${page}`
                    : "On. Members choose roles from these menus on the website"
                : `Off. Turn it on with ${code(`${prefix}rolepicker on`)}`,
        ],
        ["Who can use it", memberAccessWho(state.access, serverRoles)],
        ["Menus", usage(state.settings.menus.length, ROLE_PICKER_MENUS)],
    ],
})
/** One line that names what a change did */
function savedReply(
    operation: RolePickerOperation,
    state: RolePickerState,
    prefix: string,
    page: string | undefined,
    serverRoles: ServerRoles,
) {
    if (operation.type === "module")
        return operation.enabled
            ? page
                ? `Role picker on. Members choose roles on the website: ${page}`
                : "Role picker on. Members choose roles on the website"
            : "Role picker off"
    if (!("name" in operation)) return memberAccessChange(operation, state.access, "the role picker", serverRoles)
    if (operation.type === "menu-remove")
        return `Menu ${operation.name} removed. Roles members already chose stay with them`
    const menu = state.settings.menus.find((row) => row.name === operation.name)
    if (!menu || operation.type === "menu-set") return `Menu ${operation.name} saved`
    if (operation.type === "menu-add")
        return `Menu ${menu.name} added with ${modeName(menu.mode)}. Add its roles with ${code(`${prefix}rolepicker menu role add ${menu.name} @roles`)}`
    if (operation.type === "menu-update")
        return operation.mode
            ? `Menu ${menu.name} is ${modeName(menu.mode)} now`
            : menu.description
              ? `Menu ${menu.name} now has the description: ${menu.description}`
              : `Menu ${menu.name} has no description now`
    return operation.type === "menu-role-add"
        ? `Added ${roles(operation.roleIds)} to menu ${menu.name}, which has ${roleCount(menu.roleIds.length)} now`
        : `Removed ${roles(operation.roleIds)} from menu ${menu.name}. Members who chose them keep them`
}

export function handleRolePickerCommand(
    store: RolePickerStore | undefined,
    config: BotConfig,
    command: RolePickerCommand | { error: string },
    context: BotEventContext<"messageCreate">,
    roleStore?: RolesStore,
) {
    const reply = (content: string) => replyText(context, content),
        card = (value: Card) => replyCard(context, config.serverId, value)
    const prefix = replyPrefix(config.serverId, context.message.guildId)
    const page = dashboardUrl(config.websiteUrl, config.serverId, config.scope?.mode === "multi", ownPath("rolepicker"))
    return Effect.gen(function* () {
        if (context.message.guildId !== config.serverId) return
        if (!store) {
            yield* reply(notSetUp("Role picker"))
            return
        }
        if ("error" in command) {
            yield* reply(withPrefix(command.error, prefix))
            return
        }
        if (command.type === "help") {
            yield* card(
                commandHelp(
                    prefix,
                    "rolepicker",
                    page ? `${rolePickerHelp}\nMembers choose roles on the website: ${page}` : rolePickerHelp,
                ),
            )
            return
        }
        const { client, message } = context,
            serverId = config.serverId
        // The same rule as other role settings: The server owner or an Administrator
        const authority = yield* readSafetyAuthority(client, serverId, message.author.id)
        if (!authority.isOwner && !authority.isAdmin) {
            // Members come here to choose roles, so they get the way to the website
            yield* reply(
                command.type !== "status" || !page
                    ? "Only the server owner or an administrator can manage the role picker"
                    : (yield* store.offer({ serverId })).open
                      ? `Choose your roles here: ${page}`
                      : "This server has no roles to choose on the website",
            )
            return
        }
        const actor = moderationActor(authority)
        if (command.type === "reconcile") {
            if (!roleStore) {
                yield* reply(notSetUp("Role picker"))
                return
            }
            // An unconfirmed role change blocks the member's next choice until a moderator records what Fluxer shows
            yield* reply(
                yield* reconcileRoleChange(
                    roleStore,
                    serverId,
                    client,
                    actor,
                    { messageId: message.id, createdAt: yield* sourceTimestamp(message) },
                    command.userId,
                    (consumerKey) => consumerKey.startsWith("picker:"),
                ),
            )
            return
        }
        if (command.type !== "change") {
            const current = yield* store.settings({ serverId, actor }),
                menus = current.settings.menus
            if (command.type === "access-list") {
                yield* replyMemberAccessList(
                    context,
                    serverId,
                    current.access,
                    command,
                    rolePickerFeature,
                    authority.roles,
                )
                return
            }
            if (command.type === "menu") {
                const menu = menus.find((row) => row.name === command.name),
                    key = pageKey(serverId, message, "rolepicker", "menu", command.name),
                    next = command.next ? nextPosition<number>(key) : 1
                if (!menu || next === undefined) {
                    yield* reply(
                        withPrefix(
                            menu
                                ? noNextPage(`!rolepicker menu show ${command.name}`)
                                : `No menu is named ${command.name}. Check !rolepicker menu list`,
                            prefix,
                        ),
                    )
                    return
                }
                // Roles removed since the last page can shorten the list, so next shows its last page at most
                const pages = Math.max(1, Math.ceil(menu.roleIds.length / ROLE_PAGE)),
                    page = Math.min(next, pages)
                rememberPosition(key, page < pages ? page + 1 : undefined)
                yield* card(menuCard(menu, page, pages, prefix, authority.roles))
                return
            }
            if (command.type === "list") {
                const key = pageKey(serverId, message, "rolepicker", "list"),
                    next = command.next ? nextPosition<number>(key) : 1
                if (next === undefined) {
                    yield* reply(withPrefix(noNextPage("!rolepicker menu list"), prefix))
                    return
                }
                const pages = Math.max(1, Math.ceil(menus.length / MENU_PAGE)),
                    page = Math.min(next, pages)
                rememberPosition(key, page < pages ? page + 1 : undefined)
                yield* card({
                    title: "Role picker menus",
                    ...(menus.length
                        ? {
                              description: menus
                                  .slice((page - 1) * MENU_PAGE, page * MENU_PAGE)
                                  .map(menuLine)
                                  .join("\n"),
                              ...(page < pages
                                  ? { fields: [["Next", code(`${prefix}rolepicker menu list next`)] as const] }
                                  : {}),
                              note: `Show one with ${code(`${prefix}rolepicker menu show <name>`)}`,
                          }
                        : {
                              description: `No menus yet. Add one with ${code(`${prefix}rolepicker menu add <name> single|multi`)}`,
                          }),
                })
                return
            }
            yield* card(
                command.type === "access"
                    ? memberAccessCard(current.access, rolePickerFeature, prefix, authority.roles)
                    : statusCard(current, prefix, page, authority.roles),
            )
            return
        }
        const operation = command.operation
        let snapshots: RolesRoleSnapshot[] | undefined
        if (operation.type === "menu-role-add") {
            // Menu roles pass the shared self-service rules on a fresh native read: Below the bot and you, and no staff permissions
            const fresh = yield* readRoleAuthority(client, serverId, message.author.id, {
                configuration: true,
                roleIds: operation.roleIds,
            }).pipe(
                Effect.map((value) => ({ value })),
                Effect.catchTag("RolePermissionError", (error) => Effect.succeed({ error })),
            )
            if (!("value" in fresh)) {
                yield* reply(
                    rolePermissionFix(fresh.error) ??
                        "Current role permissions could not be confirmed. Try again shortly",
                )
                return
            }
            // The backend checks only the added roles, so the request carries only theirs and stays small with many roles
            snapshots = roleSnapshots(fresh.value).filter((role) => operation.roleIds.includes(role.roleId))
        }
        if (
            operation.type === "access-add" &&
            operation.kind === "role" &&
            operation.ids.some((id) => id === serverId || !authority.roles.some((role) => role.id === id))
        ) {
            yield* reply(
                "Name existing roles of this server. Leave the allow list empty for everyone instead of using the everyone role",
            )
            return
        }
        // Every save refreshes the role names stored with the menus from this fresh read
        const saved = yield* store.manage({
            serverId,
            messageId: message.id,
            createdAt: yield* sourceTimestamp(message),
            actor,
            ...(snapshots ? { roles: snapshots } : {}),
            display: rolePickerDisplay(serverId, authority.roles),
            operation,
        })
        yield* reply(savedReply(operation, saved, prefix, page, authority.roles))
    }).pipe(
        Effect.catch((error) =>
            reply(
                error instanceof RolePickerStoreError
                    ? withPrefix(rolePickerErrorMessage(error), prefix)
                    : error instanceof RolesStoreError
                      ? withPrefix(rolesErrorMessage(error), prefix)
                      : "The role picker change could not be confirmed. Try again shortly",
            ),
        ),
        Effect.asVoid,
    )
}

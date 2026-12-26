import { commands, format, Permissions, type Client } from "@neontechspace/fluxerly/effect"
import { argument } from "./command-arguments.ts"
import { channelPermissionInput, type SafetyAuthority } from "./safety-permissions.ts"

/**
 * The end of a command that follows an account: #channel, then optionally the role its alerts mention, or none. count is how many words
 * that takes. Without a role word a follow keeps the role it has
 */
export function followDestination(args: readonly string[]):
    | {
          count: number
          channelId: string
          roleId?: string | null
      }
    | undefined {
    const plain = commands.parseArgument(args.at(-1), argument.channel)
    // An ID could be either, so a role is a mention
    const last = args.at(-1) ?? "",
        roleId =
            last.toLowerCase() === "none"
                ? null
                : last.startsWith("<@&")
                  ? commands.parseArgument(last, argument.role)
                  : undefined
    if (roleId === undefined) return plain ? { count: 1, channelId: plain } : undefined
    const channelId = commands.parseArgument(args.at(-2), argument.channel)
    return channelId ? { count: 2, channelId, roleId } : undefined
}
/** Why a role cannot be mentioned by alerts, or what the reply adds about it. Fluxer notifies a role only when it may be mentioned */
export function followRole(client: Client, authority: SafetyAuthority, roleId: string | null | undefined) {
    if (!roleId) return { note: "" }
    const role = authority.roles.find((x) => x.id === roleId)
    if (!role || roleId === authority.guild.id) return { refused: "Name a role of this server other than everyone" }
    const bits = client.permissions.calculate({
        guild: authority.guild,
        member: authority.bot,
        roles: authority.roles,
        ...channelPermissionInput(authority),
    })
    return {
        note: `. Each one mentions ${format.roleMention(roleId)}${
            role.mentionable || bits & Permissions.MentionEveryone
                ? ""
                : ", but Fluxer notifies nobody until the role may be mentioned by anyone or NeonFlux has Mention everyone there"
        }`,
    }
}

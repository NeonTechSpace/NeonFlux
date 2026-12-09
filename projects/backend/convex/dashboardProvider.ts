import { ConvexError, v } from "convex/values"
import { configuredServerScope } from "./serverScope.ts"
import { isId } from "./validation.ts"
import type { DashboardCatalog } from "../dashboard-contracts.js"

type ObjectValue = Record<string, unknown>
const row = (value: unknown): ObjectValue =>
    value && typeof value === "object" && !Array.isArray(value) ? (value as ObjectValue) : {}
const denied = () => new ConvexError({ status: 403, error: "Fluxer permission could not be verified" })
const unauthorized = () => new ConvexError({ status: 401, error: "Sign in again" })
const unavailable = () => new ConvexError({ status: 503, error: "Fluxer unavailable" })
const HOSTED_DISCOVERY_URL = "https://fluxer.com/.well-known/fluxer"
const FLUXER_API_TTL_MS = 15 * 60 * 1000
const ALLOWED_DISCOVERY_REDIRECTS = new Set([
    "https://fluxer.com/api/.well-known/fluxer",
    "https://api.fluxer.app/.well-known/fluxer",
])

let fluxerApiCache = new WeakMap<typeof fetch, { api: string; cachedAt: number; expiresAt: number }>()
/** Clears cached Fluxer API discovery entries, mainly for deterministic tests */
export function clearFluxerApiCache(): void {
    fluxerApiCache = new WeakMap<typeof fetch, { api: string; cachedAt: number; expiresAt: number }>()
}

function validatedFluxerApi(raw: string): string | undefined {
    if (raw === "https://fluxer.com/api" || raw === "https://fluxer.com/api/") return "https://fluxer.com/api"
    if (raw === "https://api.fluxer.app" || raw === "https://api.fluxer.app/") return "https://api.fluxer.app"
    return undefined
}

async function providerJson(url: string, accessToken?: string, discovery = false): Promise<unknown> {
    try {
        const response = await fetch(url, {
            headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
            redirect: discovery ? "manual" : "error",
            signal: AbortSignal.timeout(5000),
        })
        if (
            discovery &&
            !accessToken &&
            url === HOSTED_DISCOVERY_URL &&
            [301, 302, 307, 308].includes(response.status)
        ) {
            const location = new URL(response.headers.get("Location") ?? "", HOSTED_DISCOVERY_URL).href
            if (ALLOWED_DISCOVERY_REDIRECTS.has(location)) return providerJson(location)
        }
        if (!response.ok) {
            if (!accessToken) throw unavailable()
            if (response.status === 401) throw unauthorized()
            if (response.status === 403) throw denied()
            throw unavailable()
        }
        const body = await response.text()
        if (body.length > 2097152) throw accessToken ? denied() : unavailable()
        return JSON.parse(body) as unknown
    } catch (error) {
        if (error instanceof ConvexError) throw error
        throw unavailable()
    }
}
async function fluxerApi(): Promise<string> {
    const fetcher = globalThis.fetch
    const now = Date.now()
    const cached = fluxerApiCache.get(fetcher)
    if (cached && now >= cached.cachedAt && now < cached.expiresAt) return cached.api
    const cache = fluxerApiCache
    const discovery = row(await providerJson(HOSTED_DISCOVERY_URL, undefined, true)),
        endpoints = row(discovery.endpoints)
    if (typeof endpoints.api_public !== "string") throw unavailable()
    const api = validatedFluxerApi(endpoints.api_public)
    if (!api) throw unavailable()
    const resolvedAt = Date.now()
    if (cache === fluxerApiCache) {
        cache.set(fetcher, { api, cachedAt: resolvedAt, expiresAt: resolvedAt + FLUXER_API_TTL_MS })
    }
    return api
}
/** The part of a verified identity that a website save hands its enqueue mutation, which renews the session with it */
export const renewalIdentity = v.object({
    user: v.object({
        id: v.string(),
        name: v.string(),
        avatar: v.optional(v.union(v.string(), v.null())),
    }),
    servers: v.array(v.object({ id: v.string(), name: v.string(), icon: v.union(v.string(), v.null()) })),
})
/** Servers are the ones the user manages. Member servers are the user's other servers, for member features */
export interface ProviderIdentity {
    user: { id: string; name: string; avatar?: string | null }
    servers: Array<{ id: string; name: string; icon: string | null }>
    memberServers: Array<{ id: string; name: string; icon: string | null }>
    ownedServerIds: string[]
    api: string
}
// Same guild icon path as the Fluxer SDK asset helper, static WebP at dashboard tile size
const iconUrl = (serverId: string, hash: unknown) =>
    typeof hash === "string" && hash !== "a_" && hash.length <= 128 && /^[A-Za-z0-9_]+$/.test(hash)
        ? `https://fluxerusercontent.com/icons/${serverId}/${hash}.webp?size=128&animated=false`
        : null
// Same user avatar path as the Fluxer SDK asset helper, static WebP at dashboard size, or Fluxer's default avatar when null
const avatarUrl = (userId: string, hash: unknown): string | null | undefined => {
    if (hash === undefined) return undefined
    if (typeof hash === "string" && hash !== "a_" && hash.length <= 128 && /^[A-Za-z0-9_]+$/.test(hash))
        return `https://fluxerusercontent.com/avatars/${userId}/${hash}.webp?size=128&animated=false`
    if (hash === null) return `https://fluxerstatic.com/avatars/${BigInt(userId) % 6n}.png`
    return null
}
const MAX_PERMISSION_BITS = 18446744073709551615n
const parseRolePermissions = (value: unknown): string => {
    if (typeof value === "string" && /^(0|[1-9]\d{0,19})$/.test(value) && BigInt(value) <= MAX_PERMISSION_BITS)
        return value
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value)
    return "0"
}
export interface ProviderGuildTemplateSnapshot {
    serverId: string
    serverName?: string
    ownerId?: string
    channels: Array<{ id: string; name: string; type: number; parentId?: string }>
    roles: Array<{
        id: string
        name: string
        position: number
        hoist?: boolean
        hoistPosition?: number | null
        permissions: string
        managed: boolean
    }>
}
async function readProviderGuild(api: string, accessToken: string, serverId: string) {
    const guild = row(await providerJson(`${api}/v1/guilds/${serverId}`, accessToken))
    if (
        guild.id !== serverId ||
        !Array.isArray(guild.channels) ||
        guild.channels.length > 500 ||
        !Array.isArray(guild.roles) ||
        guild.roles.length > 250
    )
        throw denied()
    const channels = guild.channels.map((value) => {
        const channel = row(value)
        if (
            !isId(channel.id) ||
            channel.guild_id !== serverId ||
            typeof channel.name !== "string" ||
            channel.name.length > 100 ||
            !Number.isSafeInteger(channel.type) ||
            (channel.parent_id !== undefined && channel.parent_id !== null && !isId(channel.parent_id))
        )
            throw denied()
        return {
            id: channel.id,
            name: channel.name,
            type: channel.type as number,
            ...(isId(channel.parent_id) ? { parentId: channel.parent_id } : {}),
        }
    })
    const roles = guild.roles.map((value) => {
        const role = row(value)
        if (
            !isId(role.id) ||
            typeof role.name !== "string" ||
            role.name.length > 100 ||
            !Number.isSafeInteger(role.position) ||
            Number(role.position) < 0
        )
            throw denied()
        // Member-list order: hoisted roles show as groups, by hoist_position or, while it is null, by position
        const hoistPosition = Number.isSafeInteger(role.hoist_position) ? (role.hoist_position as number) : null
        return {
            id: role.id,
            name: role.name,
            position: role.position as number,
            hoist: role.hoist === true,
            hoistPosition,
            permissions: parseRolePermissions(role.permissions),
            managed: role.managed === true,
        }
    })
    if (
        new Set(channels.map((channel) => channel.id)).size !== channels.length ||
        new Set(roles.map((role) => role.id)).size !== roles.length
    )
        throw denied()
    const serverName = typeof guild.name === "string" && guild.name.length <= 100 ? guild.name : undefined
    const ownerId = isId(guild.owner_id) ? guild.owner_id : undefined
    return { serverId, serverName, ownerId, channels, roles }
}
export async function providerCatalog(api: string, accessToken: string, serverId: string): Promise<DashboardCatalog> {
    const guild = await readProviderGuild(api, accessToken, serverId)
    return {
        serverId: guild.serverId,
        channels: guild.channels,
        roles: guild.roles.map(({ id, name, position, hoist, hoistPosition }) => ({
            id,
            name,
            position,
            hoist,
            hoistPosition,
        })),
        ...(guild.ownerId !== undefined ? { ownerId: guild.ownerId } : {}),
    }
}
export async function providerGuildTemplateSnapshot(
    api: string,
    accessToken: string,
    serverId: string,
): Promise<ProviderGuildTemplateSnapshot> {
    const guild = await readProviderGuild(api, accessToken, serverId)
    return {
        serverId: guild.serverId,
        ...(guild.serverName !== undefined ? { serverName: guild.serverName } : {}),
        ...(guild.ownerId !== undefined ? { ownerId: guild.ownerId } : {}),
        channels: guild.channels,
        roles: guild.roles.map(({ id, name, position, permissions, managed }) => ({
            id,
            name,
            position,
            permissions,
            managed,
        })),
    }
}
/** The Fluxer OAuth application the deployment owns. The web server fetches it, so only its client secret stays there */
export function configuredClientId(): string {
    const clientId = process.env.FLUXER_CLIENT_ID?.trim()
    if (!isId(clientId)) {
        console.error("Set FLUXER_CLIENT_ID to the Fluxer OAuth application ID")
        throw new ConvexError({ status: 503, error: "Dashboard not configured" })
    }
    return clientId
}
export interface ProviderUser {
    user: { id: string; name: string; avatar?: string | null }
    api: string
}
async function prepareProviderRequest(accessToken: string): Promise<{ clientId: string; api: string }> {
    if (!accessToken.length || accessToken.length > 4096 || /\s/.test(accessToken)) throw denied()
    const clientId = configuredClientId()
    const api = await fluxerApi()
    return { clientId, api }
}
function parseAuthorizedUser(
    authorizationPayload: unknown,
    clientId: string,
    requiredScopes: readonly string[],
): ProviderUser["user"] {
    const authorization = row(authorizationPayload),
        user = row(authorization.user)
    // A token of another application means the web server's client secret belongs to a different application than FLUXER_CLIENT_ID
    if (row(authorization.application).id !== clientId)
        throw new ConvexError({
            status: 403,
            error: "Sign-in token belongs to another Fluxer application",
            code: "OAUTH_CLIENT_MISMATCH",
        })
    const scopes = authorization.scopes
    if (
        !isId(user.id) ||
        typeof user.username !== "string" ||
        user.username.length > 256 ||
        user.bot === true ||
        user.system === true ||
        !Array.isArray(scopes) ||
        !requiredScopes.every((scope) => scopes.includes(scope))
    )
        throw denied()
    const avatar = avatarUrl(user.id, user.avatar)
    return {
        id: user.id,
        name: typeof user.global_name === "string" ? user.global_name.slice(0, 256) : user.username,
        ...(avatar !== undefined ? { avatar } : {}),
    }
}
/** Verifies only the Fluxer OAuth user identity via GET /v1/oauth2/@me without listing guilds */
export async function verifyProviderUser(accessToken: string): Promise<ProviderUser> {
    const { clientId, api } = await prepareProviderRequest(accessToken)
    const authorization = await providerJson(`${api}/v1/oauth2/@me`, accessToken)
    return { user: parseAuthorizedUser(authorization, clientId, ["identify"]), api }
}
export async function verifyProvider(accessToken: string): Promise<ProviderIdentity> {
    const { clientId, api } = await prepareProviderRequest(accessToken)
    // Start OAuth identity verification and the first guild page in parallel while preserving @me error precedence
    const [authResult, firstPageResult] = await Promise.allSettled([
        providerJson(`${api}/v1/oauth2/@me`, accessToken),
        providerJson(`${api}/v1/users/@me/guilds?limit=100`, accessToken),
    ])
    if (authResult.status === "rejected") throw authResult.reason instanceof Error ? authResult.reason : unavailable()
    const user = parseAuthorizedUser(authResult.value, clientId, ["identify", "guilds"])
    if (firstPageResult.status === "rejected")
        throw firstPageResult.reason instanceof Error ? firstPageResult.reason : unavailable()
    const guilds: unknown[] = []
    let after = ""
    for (let page = 0; page < 10; page++) {
        const next =
            page === 0
                ? firstPageResult.value
                : await providerJson(
                      `${api}/v1/users/@me/guilds?limit=100${after ? `&after=${after}` : ""}`,
                      accessToken,
                  )
        if (!Array.isArray(next) || next.length > 100 || next.some((value) => !isId(row(value).id))) throw denied()
        if (next.length && after && BigInt(String(row(next[0]).id)) <= BigInt(after)) throw denied()
        guilds.push(...next)
        if (next.length < 100) break
        after = String(row(next.at(-1)).id)
        if (page === 9) throw denied()
    }
    const scope = configuredServerScope()
    const servers: ProviderIdentity["servers"] = [],
        memberServers: ProviderIdentity["servers"] = [],
        ownedServerIds: string[] = []
    for (const value of guilds) {
        const guild = row(value)
        // Multi mode keeps every listed server here. Session storage then keeps only active installations
        if (
            !isId(guild.id) ||
            (scope.mode === "single" && guild.id !== scope.serverIds[0]) ||
            typeof guild.name !== "string" ||
            guild.name.length > 100
        )
            continue
        const permissions =
            typeof guild.permissions === "string" && /^(0|[1-9]\d{0,19})$/.test(guild.permissions)
                ? BigInt(guild.permissions)
                : 0n
        const server = { id: guild.id, name: guild.name, icon: iconUrl(guild.id, guild.icon) }
        if (guild.owner_id === user.id) ownedServerIds.push(guild.id)
        if (guild.owner_id === user.id || (permissions & 40n) !== 0n) servers.push(server)
        else memberServers.push(server)
    }
    return {
        user,
        servers,
        memberServers,
        ownedServerIds,
        api,
    }
}

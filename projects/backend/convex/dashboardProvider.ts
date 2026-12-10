import { assets, permissionBits } from "@neontechspace/fluxerly/core"
import {
    createEdgeOAuthClient,
    createEdgeRestClient,
    discoverEdgeInstance,
    type EdgeErrorResult,
    type EdgeFetch,
    type EdgeGuildSummary,
    type OAuthAuthorization,
} from "@neontechspace/fluxerly/edge"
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
const HOSTED_DISCOVERY_ORIGIN = "https://fluxer.com"
const ALLOWED_DISCOVERY_ORIGINS = ["https://fluxer.com", "https://api.fluxer.app"] as const
const FLUXER_API_TTL_MS = 15 * 60 * 1000
const PROVIDER_TIMEOUT_MS = 5000
const MAX_PROVIDER_RESPONSE_BYTES = 2097152
const MAX_ASSET_HASH_LENGTH = 128
const DASHBOARD_ASSET_OPTIONS = { size: 128, animated: false } as const
const MAX_PERMISSION_BITS = (1n << 64n) - 1n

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

function mapEdgeError(error: EdgeErrorResult): never {
    if (error.code === "http_error") {
        if (error.status === 401) throw unauthorized()
        if (error.status === 403) throw denied()
        throw unavailable()
    }
    if (error.code === "response_too_large" || error.code === "invalid_input") throw denied()
    throw unavailable()
}

async function fluxerApi(): Promise<string> {
    const fetcher = globalThis.fetch
    const now = Date.now()
    const cached = fluxerApiCache.get(fetcher)
    if (cached && now >= cached.cachedAt && now < cached.expiresAt) return cached.api
    const cache = fluxerApiCache
    let rawDiscoveryResponse: Response | undefined
    const observedFetch: EdgeFetch = async (url, init) => {
        const response = await fetcher(url, init)
        if (response.ok) {
            if (rawDiscoveryResponse) {
                void rawDiscoveryResponse.body?.cancel().catch(() => undefined)
            }
            rawDiscoveryResponse = response.clone()
        }
        return response
    }
    try {
        const discovered = await discoverEdgeInstance(HOSTED_DISCOVERY_ORIGIN, {
            timeoutMs: PROVIDER_TIMEOUT_MS,
            maxRedirects: 1,
            allowedRedirectOrigins: ALLOWED_DISCOVERY_ORIGINS,
            fetch: observedFetch,
        })
        if (!discovered.ok) throw unavailable()
        const api = validatedFluxerApi(discovered.data.endpoints.apiPublic)
        if (!api) throw unavailable()
        // Reject unnormalized path-traversal forms before URL resolution collapses dot segments
        if (rawDiscoveryResponse) {
            const rawPayload = row(await rawDiscoveryResponse.json().catch(() => undefined))
            const rawEndpoints = row(rawPayload.endpoints)
            rawDiscoveryResponse = undefined
            if (typeof rawEndpoints.api_public !== "string" || validatedFluxerApi(rawEndpoints.api_public) !== api)
                throw unavailable()
        }
        const resolvedAt = Date.now()
        if (cache === fluxerApiCache) {
            cache.set(fetcher, { api, cachedAt: resolvedAt, expiresAt: resolvedAt + FLUXER_API_TTL_MS })
        }
        return api
    } finally {
        if (rawDiscoveryResponse) {
            void rawDiscoveryResponse.body?.cancel().catch(() => undefined)
        }
    }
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
// Static WebP guild icon at dashboard tile size via the SDK asset helper
const iconUrl = (serverId: string, hash: unknown): string | null => {
    if (typeof hash !== "string" || hash.length > MAX_ASSET_HASH_LENGTH) return null
    try {
        return assets.guildIcon({ id: serverId, icon: hash }, DASHBOARD_ASSET_OPTIONS) ?? null
    } catch {
        return null
    }
}
// Static WebP user avatar at dashboard size, or Fluxer's static default avatar when null, via the SDK asset helper
const avatarUrl = (userId: string, hash: unknown): string | null | undefined => {
    if (hash === undefined) return undefined
    if (hash !== null && (typeof hash !== "string" || hash.length > MAX_ASSET_HASH_LENGTH)) return null
    try {
        return assets.displayAvatar({ id: userId, avatar: hash }, DASHBOARD_ASSET_OPTIONS)
    } catch {
        return null
    }
}
const parseRolePermissions = (value: unknown): string => {
    if (typeof value === "string" && /^(0|[1-9]\d{0,19})$/.test(value)) {
        const bits = BigInt(value)
        if (bits <= MAX_PERMISSION_BITS) return permissionBits.toDecimal(bits)
    }
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
        return permissionBits.toDecimal(BigInt(value))
    }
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
    if (!accessToken.length || accessToken.length > 4096 || /\s/.test(accessToken) || !isId(serverId)) throw denied()
    const rest = createEdgeRestClient({
        apiBaseUrl: `${api}/v1`,
        token: accessToken,
        authScheme: "Bearer",
        timeoutMs: PROVIDER_TIMEOUT_MS,
        maxResponseBytes: MAX_PROVIDER_RESPONSE_BYTES,
        fetch: globalThis.fetch,
    })
    const result = await rest.request<unknown>("GET", `/guilds/${serverId}`)
    if (!result.ok) mapEdgeError(result)
    const guild = row(result.data)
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
function edgeOAuth(clientId: string, api: string) {
    return createEdgeOAuthClient({
        clientId,
        apiBaseUrl: `${api}/v1`,
        timeoutMs: PROVIDER_TIMEOUT_MS,
        fetch: globalThis.fetch,
    })
}
function parseAuthorizedUser(
    authorization: OAuthAuthorization,
    clientId: string,
    requiredScopes: readonly string[],
): ProviderUser["user"] {
    // A token of another application means the web server's client secret belongs to a different application than FLUXER_CLIENT_ID
    if (authorization.application.id !== clientId)
        throw new ConvexError({
            status: 403,
            error: "Sign-in token belongs to another Fluxer application",
            code: "OAUTH_CLIENT_MISMATCH",
        })
    const user = authorization.user
    if (
        !user ||
        !isId(user.id) ||
        user.username.length > 256 ||
        user.isBot ||
        user.isSystem ||
        !requiredScopes.every((scope) => authorization.scopes.includes(scope))
    )
        throw denied()
    const avatar = avatarUrl(user.id, user.avatar)
    return {
        id: user.id,
        name: user.displayName !== null ? user.displayName.slice(0, 256) : user.username,
        ...(avatar !== undefined ? { avatar } : {}),
    }
}
/** Verifies only the Fluxer OAuth user identity via GET /v1/oauth2/@me without listing guilds */
export async function verifyProviderUser(accessToken: string): Promise<ProviderUser> {
    const { clientId, api } = await prepareProviderRequest(accessToken)
    const authResult = await edgeOAuth(clientId, api).fetchTokenInfo(accessToken)
    if (!authResult.ok) mapEdgeError(authResult)
    return { user: parseAuthorizedUser(authResult.data, clientId, ["identify"]), api }
}
export async function verifyProvider(accessToken: string): Promise<ProviderIdentity> {
    const { clientId, api } = await prepareProviderRequest(accessToken)
    const oauth = edgeOAuth(clientId, api)
    // Start OAuth identity verification and the first guild page in parallel while preserving @me error precedence
    const [authResult, firstPageResult] = await Promise.all([
        oauth.fetchTokenInfo(accessToken),
        oauth.fetchCurrentUserGuilds(accessToken, { limit: 100 }),
    ])
    if (!authResult.ok) mapEdgeError(authResult)
    const user = parseAuthorizedUser(authResult.data, clientId, ["identify", "guilds"])
    if (!firstPageResult.ok) mapEdgeError(firstPageResult)
    const guilds: EdgeGuildSummary[] = []
    let after: string | undefined
    for (let page = 0; page < 10; page++) {
        const nextResult =
            page === 0
                ? firstPageResult
                : await oauth.fetchCurrentUserGuilds(accessToken, { limit: 100, ...(after ? { after } : {}) })
        if (!nextResult.ok) mapEdgeError(nextResult)
        const next = nextResult.data
        if (next.length > 100 || next.some((guild) => !isId(guild.id))) throw denied()
        if (next.length && after && BigInt(next[0]!.id) <= BigInt(after)) throw denied()
        guilds.push(...next)
        if (next.length < 100) break
        after = next.at(-1)!.id
        if (page === 9) throw denied()
    }
    const scope = configuredServerScope()
    const servers: ProviderIdentity["servers"] = [],
        memberServers: ProviderIdentity["servers"] = [],
        ownedServerIds: string[] = []
    for (const guild of guilds) {
        // Multi mode keeps every listed server here. Session storage then keeps only active installations
        if ((scope.mode === "single" && guild.id !== scope.serverIds[0]) || guild.name.length > 100) continue
        const permissions = guild.permissions <= MAX_PERMISSION_BITS ? guild.permissions : 0n
        const server = { id: guild.id, name: guild.name, icon: iconUrl(guild.id, guild.icon) }
        const isOwner = guild.ownerId === user.id
        if (isOwner) ownedServerIds.push(guild.id)
        if (isOwner || permissionBits.hasAny(permissions, ["Administrator", "ManageGuild"])) servers.push(server)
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

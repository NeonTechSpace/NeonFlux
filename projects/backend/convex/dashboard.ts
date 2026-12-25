import { ConvexError, v } from "convex/values"
import { action, mutation, query, internalMutation, internalQuery } from "./_generated/server.js"
import type { QueryCtx, MutationCtx, ActionCtx } from "./_generated/server.js"
import { internal } from "./_generated/api.js"
import type {
    DashboardSession,
    DashboardSessionPeek,
    DashboardSaveResult,
    DashboardCatalog,
    DashboardMemberFeature,
    DashboardWebConfig,
} from "../dashboard-contracts.js"
import {
    verifyProvider,
    verifyProviderUser,
    providerCatalog,
    renewalIdentity,
    configuredClientId,
    type ProviderIdentity,
} from "./dashboardProvider.ts"
import { configuredServerScope, configuredWebsiteUrl } from "./serverScope.ts"
import { isServed } from "./serviceGuard.ts"
import type { Doc } from "./_generated/dataModel.js"
import { memberFeatureEnabled, memberFeatures, privateDataRole } from "./memberAccess.ts"
import { writeGeneral } from "./generalSettings.ts"
import { clearSessionPresence } from "./dashboardPresence.ts"
import { fail, failedWith, isId } from "./validation.ts"
import { constantTimeEqual } from "./serviceKey.ts"

const ADMISSION_MS = 300000
// SSR bootstrap refuses a read lease about to expire in flight so hydrated live queries do not open on a dead lease
const PEEK_LEASE_BUFFER_MS = 15_000
// Every dashboard query reads its session row, so each write to it reruns all of that session's live queries.
// Renewals therefore extend read access only once it has run down by at least this much
const RENEW_STEP_MS = 60000
// Short-lived browser capabilities rotate every 15 minutes (valid across the current and previous window = at most 30 minutes)
// without writing to dashboardSessions, and can never renew, rotate, log out or call verification actions
const CLIENT_TOKEN_WINDOW_MS = 15 * 60 * 1000
const VERIFICATION_RATE_WINDOW_MS = 60 * 1000
const VERIFICATION_RATE_LIMIT = 30
// A session ends once it goes this long without a renewal, and at the latest this long after sign-in
const IDLE_MS = 30 * 86400000
const LIFETIME_MS = 90 * 86400000
const SESSIONS_PER_USER = 5
// Rows stored before idle expiry existed end with their read access, as they did then
const idleAt = (row: Doc<"dashboardSessions">) => row.idleAt ?? row.expiresAt
const usable = (row: Doc<"dashboardSessions">, now: number) => idleAt(row) > now && row.lifetimeAt > now
const ENCRYPTED_TOKEN = "aes-gcm:v1:"
const TOKEN_KEY_ENV = "NEONFLUX_SESSION_ENCRYPTION_KEY"
const encoder = new TextEncoder()

function sessionEncryptionKeyBytes(): Uint8Array<ArrayBuffer> {
    const encoded = process.env[TOKEN_KEY_ENV]
    if (!encoded || !/^[0-9a-fA-F]{64}$/.test(encoded)) fail(503, "Dashboard session encryption is misconfigured")
    const bytes = new Uint8Array(new ArrayBuffer(32))
    for (let index = 0; index < 32; index++) bytes[index] = parseInt(encoded.slice(index * 2, index * 2 + 2), 16)
    return bytes
}

const hkdfSalt = new Uint8Array(new ArrayBuffer(32))

async function deriveSessionMasterKey() {
    return crypto.subtle.importKey("raw", sessionEncryptionKeyBytes(), "HKDF", false, ["deriveKey"])
}

async function sessionEncryptionKey() {
    const master = await deriveSessionMasterKey()
    return crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt: hkdfSalt, info: encoder.encode("neonflux-session-access-token-v1") },
        master,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
    )
}

async function clientTokenSigningKey() {
    const master = await deriveSessionMasterKey()
    return crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt: hkdfSalt, info: encoder.encode("neonflux-session-client-token-v1") },
        master,
        { name: "HMAC", hash: "SHA-256", length: 256 },
        false,
        ["sign"],
    )
}

async function clientTokenMac(sessionId: string, hash: string, windowIndex: number): Promise<string> {
    const key = await clientTokenSigningKey()
    const payload = encoder.encode(`client-token:v1:${sessionId}:${hash}:${windowIndex}`)
    const signed = new Uint8Array(await crypto.subtle.sign("HMAC", key, payload))
    return Array.from(signed, (byte) => byte.toString(16).padStart(2, "0")).join("")
}

async function mintClientToken(sessionId: string, hash: string, now: number): Promise<string> {
    const windowIndex = Math.floor(now / CLIENT_TOKEN_WINDOW_MS)
    return `${sessionId}.${windowIndex}.${await clientTokenMac(sessionId, hash, windowIndex)}`
}

const tokenBinding = (hash: string) => encoder.encode(ENCRYPTED_TOKEN + hash)
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (character) => character.charCodeAt(0))
function toBase64(bytes: Uint8Array) {
    let binary = ""
    for (let index = 0; index < bytes.length; index++) binary += String.fromCharCode(bytes[index]!)
    return btoa(binary)
}

// Actions generate the IV before the database mutation, so a retry writes the same ciphertext
async function sealAccessToken(accessToken: string, hash: string, key: CryptoKey) {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = encoder.encode(accessToken)
    const encrypted = new Uint8Array(
        await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: tokenBinding(hash) }, key, data),
    )
    const payload = new Uint8Array(iv.length + encrypted.length)
    payload.set(iv, 0)
    payload.set(encrypted, iv.length)
    return ENCRYPTED_TOKEN + toBase64(payload)
}

async function unsealProviderSession(
    ctx: ActionCtx,
    session: Doc<"dashboardSessions">,
    storedAccessToken: string,
    legacy: boolean,
): Promise<Doc<"dashboardSessions"> & { accessToken: string }> {
    const key = await sessionEncryptionKey()
    if (!storedAccessToken.startsWith(ENCRYPTED_TOKEN)) {
        const sealed = await sealAccessToken(storedAccessToken, session.tokenHash, key)
        await ctx.runMutation(internal.dashboard.migrateAccessToken, {
            sessionId: session._id,
            previous: storedAccessToken,
            sealed,
        })
        return { ...session, accessToken: storedAccessToken }
    }
    if (legacy) {
        await ctx.runMutation(internal.dashboard.migrateAccessToken, {
            sessionId: session._id,
            previous: storedAccessToken,
            sealed: storedAccessToken,
        })
    }
    try {
        const bytes = fromBase64(storedAccessToken.slice(ENCRYPTED_TOKEN.length))
        if (bytes.length <= 28) fail(401, "Sign in again")
        const plaintext = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: tokenBinding(session.tokenHash) },
            key,
            bytes.slice(12),
        )
        return { ...session, accessToken: new TextDecoder().decode(plaintext) }
    } catch (error) {
        if (error instanceof ConvexError) throw error
        fail(401, "Sign in again")
    }
}

async function readProviderSession(
    ctx: ActionCtx,
    sessionToken: string,
    cookieOnly = false,
): Promise<Doc<"dashboardSessions"> & { accessToken: string }> {
    const { session, accessToken, legacy } = await ctx.runQuery(
        cookieOnly ? internal.dashboard.secretCookie : internal.dashboard.secret,
        { sessionToken },
    )
    return unsealProviderSession(ctx, session, accessToken, legacy)
}

export async function verifiedDashboardIdentity(
    ctx: ActionCtx,
    sessionToken: string,
): Promise<{ userId: string; sessionId: string }> {
    const { session, accessToken, legacy } = await ctx.runMutation(internal.dashboard.consumeVerificationQuota, {
        sessionToken,
    })
    const stored = await unsealProviderSession(ctx, session, accessToken, legacy)
    const identity = await verifyProviderUser(stored.accessToken)
    if (identity.user.id !== stored.userId) fail(403, "The signed-in Fluxer account changed. Sign in again")
    return { userId: stored.userId, sessionId: stored._id }
}
// The stored session and what the provider says about its user now. A user whose identity changed loses the session,
// while losing Manage community on one server updates the session's server list without revoking other servers
export async function verifiedManager(
    ctx: ActionCtx,
    sessionToken: string,
    serverId: string,
): Promise<{ stored: Doc<"dashboardSessions"> & { accessToken: string }; identity: ProviderIdentity }> {
    const stored = await readProviderSession(ctx, sessionToken)
    const scope = configuredServerScope()
    if (!isId(serverId) || (scope.mode === "single" && serverId !== scope.serverIds[0]))
        fail(403, "Manage community permission required")
    const identity = await verifyProvider(stored.accessToken)
    if (identity.user.id !== stored.userId) {
        await ctx.runMutation(internal.dashboard.revoke, { sessionToken })
        fail(403, "Manage community permission required")
    }
    if (!identity.servers.some((server) => server.id === serverId)) {
        await ctx.runMutation(internal.dashboard.renew, {
            sessionToken,
            user: identity.user,
            servers: identity.servers,
        })
        fail(403, "Manage community permission required")
    }
    return { stored, identity }
}
export async function tokenHash(token: string) {
    if (!/^[a-f0-9]{64}$/.test(token)) fail(401, "Sign in again")
    const hash = await crypto.subtle.digest("SHA-256", encoder.encode(token))
    return Array.from(new Uint8Array(hash), (value) => value.toString(16).padStart(2, "0")).join("")
}
// Server-only cookie session token lookup without throwing on malformed tokens. Rejects short-lived browser client tokens
async function lookupCookieSession(
    ctx: QueryCtx | MutationCtx,
    token: string,
): Promise<Doc<"dashboardSessions"> | null> {
    if (!/^[a-f0-9]{64}$/.test(token)) return null
    const hash = await tokenHash(token)
    return ctx.db
        .query("dashboardSessions")
        .withIndex("by_token", (q) => q.eq("tokenHash", hash))
        .unique()
}
// Server-only cookie session token lookup. Rejects short-lived browser client tokens
export async function storedCookieSession(ctx: QueryCtx | MutationCtx, token: string) {
    const found = await lookupCookieSession(ctx, token)
    if (!found || !usable(found, Date.now())) fail(401, "Sign in again")
    return found
}
// Short-lived browser capability lookup: "<sessionId>.<window>.<hmac>". Valid across current and previous window only
async function verifyClientToken(ctx: QueryCtx | MutationCtx, token: string) {
    const parts = token.split(".")
    if (parts.length !== 3) fail(401, "Sign in again")
    const [rawId, windowText, mac] = parts as [string, string, string]
    if (!rawId || !/^\d+$/.test(windowText) || !/^[a-f0-9]{64}$/.test(mac)) fail(401, "Sign in again")
    const windowIndex = Number(windowText),
        now = Date.now(),
        currentWindow = Math.floor(now / CLIENT_TOKEN_WINDOW_MS)
    if (!Number.isSafeInteger(windowIndex) || windowIndex > currentWindow || currentWindow - windowIndex > 1)
        fail(401, "Sign in again")
    const id = ctx.db.normalizeId("dashboardSessions", rawId)
    const found = id ? await ctx.db.get(id) : null
    if (!found || !usable(found, now)) fail(401, "Sign in again")
    const expected = await clientTokenMac(found._id, found.tokenHash, windowIndex)
    if (!constantTimeEqual(encoder.encode(expected), encoder.encode(mac))) fail(401, "Sign in again")
    return found
}
// The signed-in session, whether or not its read access ran out. Accepts browser client tokens and cookie tokens
async function storedSession(ctx: QueryCtx | MutationCtx, token: string) {
    return token.includes(".") ? verifyClientToken(ctx, token) : storedCookieSession(ctx, token)
}
async function readStoredAccessToken(ctx: QueryCtx | MutationCtx, session: Doc<"dashboardSessions">) {
    const secret = await ctx.db
        .query("dashboardSessionSecrets")
        .withIndex("by_session", (q) => q.eq("sessionId", session._id))
        .unique()
    if (secret) return { session, accessToken: secret.accessToken, legacy: false }
    if (session.accessToken !== undefined) return { session, accessToken: session.accessToken, legacy: true }
    fail(401, "Sign in again")
}
async function deleteSessionRow(ctx: MutationCtx, sessionId: Doc<"dashboardSessions">["_id"]) {
    await clearSessionPresence(ctx, sessionId)
    const secret = await ctx.db
        .query("dashboardSessionSecrets")
        .withIndex("by_session", (q) => q.eq("sessionId", sessionId))
        .unique()
    if (secret) await ctx.db.delete(secret._id)
    await ctx.db.delete(sessionId)
}
export async function dashboardSession(ctx: QueryCtx | MutationCtx, token: string, serverId?: string) {
    const found = await storedSession(ctx, token)
    if (found.expiresAt <= Date.now()) fail(401, "Sign in again")
    // The session snapshot proves management, and the installation is rechecked on every request
    if (serverId !== undefined) {
        if (!found.servers.some((server) => server.id === serverId)) fail(403, "Manage community permission required")
        if (!(await isServed(ctx, serverId))) fail(403, "NeonFlux is no longer installed on this server")
    }
    return found
}
/** Renews the session from a verified Fluxer identity and distinguishes missing management permission from uninstalled servers */
export async function renewedDashboardSession(
    ctx: MutationCtx,
    token: string,
    serverId: string,
    identity: { user: SessionUser; servers: Server[] },
) {
    const { servers } = await renewSession(ctx, { sessionToken: token, ...identity })
    if (!identity.servers.some((server) => server.id === serverId)) fail(403, "Manage community permission required")
    if (!servers.some((server) => server.id === serverId)) fail(403, "NeonFlux is no longer installed on this server")
    return dashboardSession(ctx, token, serverId)
}
const sessionServer = (found: Doc<"dashboardSessions">, serverId: string) =>
    found.servers.some((server) => server.id === serverId) ||
    found.memberServers.some((server) => server.id === serverId)
/** A queued job's session or scoped MCP token while its permission grant holds */
export async function liveGrant(
    ctx: QueryCtx | MutationCtx,
    job: {
        sessionId?: Doc<"dashboardSessions">["_id"] | undefined
        mcpTokenId?: Doc<"dashboardMcpTokens">["_id"] | undefined
        actorId: string
        serverId: string
        expiresAt: number
    },
): Promise<{ userName: string } | null> {
    const now = Date.now()
    if (job.expiresAt <= now) return null
    if (job.mcpTokenId) {
        const token = await ctx.db.get(job.mcpTokenId)
        return token &&
            token.revokedAt === undefined &&
            token.expiresAt > now &&
            token.scope === "read-write" &&
            token.serverId === job.serverId &&
            token.createdByUserId === job.actorId &&
            (await isServed(ctx, job.serverId))
            ? { userName: `${token.createdByUserName} (MCP: ${token.name})` }
            : null
    }
    if (!job.sessionId) return null
    const found = await ctx.db.get(job.sessionId)
    return found &&
        found.expiresAt > now &&
        found.lifetimeAt > now &&
        found.userId === job.actorId &&
        found.servers.some((server) => server.id === job.serverId)
        ? found
        : null
}
/**
 * Keeps the bot's answer on whether an MCP key's creator still manages the server. Reads ask for a new one only once it is old, so a
 * change or a live read that just checked the creator saves that request. The same answer is written at most once a minute
 */
export async function recordCreatorCheck(
    ctx: MutationCtx,
    tokenId: Doc<"dashboardMcpTokens">["_id"] | undefined,
    manages: boolean,
) {
    const token = tokenId ? await ctx.db.get(tokenId) : null,
        now = Date.now()
    if (token && (token.creatorManages !== manages || now - (token.creatorCheckAt ?? 0) >= 60000))
        await ctx.db.patch(token._id, { creatorManages: manages, creatorCheckAt: now })
}
/** A queued private-action job's interactive session across managed and member servers (never accepts MCP tokens) */
export async function livePrivateGrant(
    ctx: QueryCtx | MutationCtx,
    job: {
        sessionId?: Doc<"dashboardSessions">["_id"] | undefined
        mcpTokenId?: Doc<"dashboardMcpTokens">["_id"] | undefined
        actorId: string
        serverId: string
        expiresAt: number
    },
): Promise<Doc<"dashboardSessions"> | null> {
    const now = Date.now()
    if (job.expiresAt <= now || job.mcpTokenId || !job.sessionId) return null
    const found = await ctx.db.get(job.sessionId)
    return found &&
        found.expiresAt > now &&
        found.lifetimeAt > now &&
        found.userId === job.actorId &&
        sessionServer(found, job.serverId) &&
        (await isServed(ctx, job.serverId))
        ? found
        : null
}
type SessionUser = { id: string; name: string; avatar?: string | null | undefined }
const userValidator = v.object({
    id: v.string(),
    name: v.string(),
    avatar: v.optional(v.union(v.string(), v.null())),
})
const serverValidator = v.object({ id: v.string(), name: v.string(), icon: v.union(v.string(), v.null()) })
const storedServers = (servers: Array<{ id: string; name: string; icon?: string | null | undefined }>) =>
    servers.map(({ id, name, icon }) => ({ id, name, icon: icon ?? null }))
type Server = { id: string; name: string; icon: string | null }
type MemberServer = Server & { features: DashboardMemberFeature[] }
// Servers the user manages that NeonFlux currently serves. Removed servers disappear from the dashboard
async function installedServers(ctx: Pick<QueryCtx, "db">, servers: Server[]) {
    const flags = await Promise.all(servers.map((server) => isServed(ctx, server.id)))
    return servers.filter((_, index) => flags[index])
}
// Servers the user joined without managing them, where NeonFlux is installed and offers a member feature
async function memberFeatureServers(ctx: Pick<QueryCtx, "db">, servers: Server[]) {
    const installed = await installedServers(ctx, servers)
    const features = await Promise.all(installed.map((server) => memberFeatures(ctx, server.id)))
    const offered: MemberServer[] = []
    for (let i = 0; i < installed.length; i++)
        if (features[i]!.length) offered.push({ ...installed[i]!, features: features[i]! })
    return offered
}
// Member requests accept a managed or member server of the session, rechecking the installation and the member feature on every request
export async function memberSession(
    ctx: QueryCtx | MutationCtx,
    token: string,
    serverId: string,
    feature: Exclude<DashboardMemberFeature, "private"> = "rolepicker",
) {
    const found = await dashboardSession(ctx, token)
    const [served, offered] = sessionServer(found, serverId)
        ? await Promise.all([isServed(ctx, serverId), memberFeatureEnabled(ctx, serverId, feature)])
        : [false, false]
    if (!served || !offered)
        fail(
            403,
            feature === "rolepicker"
                ? "Role picker unavailable"
                : feature === "showcase"
                  ? "Showcases unavailable"
                  : feature === "voice"
                    ? "Voice rooms unavailable"
                    : "Profiles unavailable",
        )
    return found
}
// Private cases accept a managed server, or a member server while it names a private data role. Each view still needs a passed live check
export async function privateSession(ctx: QueryCtx | MutationCtx, token: string, serverId: string) {
    const found = await dashboardSession(ctx, token)
    if (
        !sessionServer(found, serverId) ||
        !(await isServed(ctx, serverId)) ||
        (!found.servers.some((server) => server.id === serverId) && (await privateDataRole(ctx, serverId)) === null)
    )
        fail(403, "Private cases unavailable")
    return found
}
// Every caller checks the stored token with Fluxer before it uses the session, so a returning tab regains read access
export const secret = internalQuery({
    args: { sessionToken: v.string() },
    handler: async (ctx, args) => readStoredAccessToken(ctx, await storedSession(ctx, args.sessionToken)),
})
export const secretCookie = internalQuery({
    args: { sessionToken: v.string() },
    handler: async (ctx, args) => readStoredAccessToken(ctx, await storedCookieSession(ctx, args.sessionToken)),
})
// Atomically checks the server-only cookie session and per-session verification rate limit before any external Fluxer or Turnstile call
export const consumeVerificationQuota = internalMutation({
    args: { sessionToken: v.string() },
    handler: async (ctx, args) => {
        const session = await storedCookieSession(ctx, args.sessionToken)
        const now = Date.now()
        const existing = await ctx.db
            .query("dashboardSessionSecrets")
            .withIndex("by_session", (q) => q.eq("sessionId", session._id))
            .unique()
        const accessToken = existing?.accessToken ?? session.accessToken
        if (accessToken === undefined) fail(401, "Sign in again")
        const inWindow =
            existing?.verificationWindowStart !== undefined &&
            now - existing.verificationWindowStart < VERIFICATION_RATE_WINDOW_MS
        const nextCount = inWindow ? (existing.verificationCount ?? 0) + 1 : 1
        if (nextCount > VERIFICATION_RATE_LIMIT) fail(429, "Too many verification requests")
        const windowStart = inWindow ? existing.verificationWindowStart! : now
        if (existing) {
            await ctx.db.patch(existing._id, {
                verificationWindowStart: windowStart,
                verificationCount: nextCount,
            })
            return { session, accessToken, legacy: false }
        }
        await ctx.db.insert("dashboardSessionSecrets", {
            sessionId: session._id,
            accessToken,
            verificationWindowStart: windowStart,
            verificationCount: nextCount,
        })
        return { session, accessToken, legacy: true }
    },
})
export const store = internalMutation({
    args: {
        tokenHash: v.string(),
        accessToken: v.string(),
        user: userValidator,
        servers: v.array(serverValidator),
        memberServers: v.optional(v.array(serverValidator)),
    },
    handler: async (ctx, args) => {
        const previous = await ctx.db
            .query("dashboardSessions")
            .withIndex("by_user", (q) => q.eq("userId", args.user.id))
            .take(64)
        const now = Date.now()
        // A new sign-in signs out the least recently used sessions past the limit instead of locking the user out
        const live = previous.filter((old) => usable(old, now)).sort((a, b) => a.expiresAt - b.expiresAt)
        for (const old of [
            ...previous.filter((old) => !usable(old, now)),
            ...live.slice(0, Math.max(0, live.length - SESSIONS_PER_USER + 1)),
        ])
            await deleteSessionRow(ctx, old._id)
        const expiresAt = now + ADMISSION_MS,
            idle = now + IDLE_MS,
            servers = await installedServers(ctx, args.servers),
            memberServers = await memberFeatureServers(ctx, args.memberServers ?? [])
        const sessionId = await ctx.db.insert("dashboardSessions", {
            tokenHash: args.tokenHash,
            userId: args.user.id,
            userName: args.user.name,
            ...(args.user.avatar !== undefined ? { userAvatar: args.user.avatar } : {}),
            servers: storedServers(servers),
            memberServers: storedServers(memberServers),
            expiresAt,
            idleAt: idle,
            lifetimeAt: now + LIFETIME_MS,
        })
        await ctx.db.insert("dashboardSessionSecrets", {
            sessionId,
            accessToken: args.accessToken,
        })
        return { sessionId, expiresAt, servers, memberServers }
    },
})
// The retention chain deletes sessions past their idle end, which never lies past the absolute end, in batches
export async function cleanupDashboardSessions(ctx: MutationCtx, now: number) {
    const rows = await ctx.db
        .query("dashboardSessions")
        .withIndex("by_idle", (q) => q.lte("idleAt", now))
        .take(256)
    for (const row of rows) await deleteSessionRow(ctx, row._id)
    return { more: rows.length === 256 }
}
// The public settings the web server adopts once at startup, so the deployment owns the website origin and the OAuth application
export const webConfig = query({
    args: {},
    handler: (): DashboardWebConfig => ({ websiteUrl: configuredWebsiteUrl(), clientId: configuredClientId() }),
})
// Read-only cookie session lookup for SSR bootstrap. Never accepts client tokens, calls Fluxer, or mutates/revokes sessions
export const peekSession = query({
    args: { sessionToken: v.string() },
    handler: async (ctx, { sessionToken }): Promise<DashboardSessionPeek> => {
        const row = await lookupCookieSession(ctx, sessionToken)
        const now = Date.now()
        if (!row || !usable(row, now)) return { status: "invalid" }
        if (row.expiresAt - now <= PEEK_LEASE_BUFFER_MS) return { status: "stale" }
        const leaseRemainingMs = Math.max(0, row.expiresAt - now)
        const scope = configuredServerScope()
        const normalize = (list: typeof row.servers): Server[] =>
            list
                .filter((server) => scope.mode !== "single" || server.id === scope.serverIds[0])
                .map(({ id, name, icon }) => ({ id, name, icon: icon ?? null }))
        const [servers, memberServers] = await Promise.all([
            installedServers(ctx, normalize(row.servers)),
            memberFeatureServers(ctx, normalize(row.memberServers)),
        ])
        const clientToken = await mintClientToken(row._id, row.tokenHash, now)
        return {
            status: "active",
            leaseRemainingMs,
            session: {
                sessionToken: clientToken,
                clientToken,
                user: {
                    id: row.userId,
                    name: row.userName,
                    ...(row.userAvatar !== undefined ? { avatar: row.userAvatar } : {}),
                },
                mode: scope.mode,
                servers,
                memberServers,
                expiresAt: row.expiresAt,
                leaseRemainingMs,
            },
        }
    },
})
export const admit = action({
    args: { accessToken: v.string() },
    handler: async (ctx, { accessToken }): Promise<DashboardSession> => {
        const key = await sessionEncryptionKey()
        const identity = await verifyProvider(accessToken)
        const sessionToken = Array.from(crypto.getRandomValues(new Uint8Array(32)), (value) =>
            value.toString(16).padStart(2, "0"),
        ).join("")
        const hash = await tokenHash(sessionToken)
        const {
            sessionId,
            expiresAt,
            servers,
            memberServers,
        }: {
            sessionId: Doc<"dashboardSessions">["_id"]
            expiresAt: number
            servers: Server[]
            memberServers: MemberServer[]
        } = await ctx.runMutation(internal.dashboard.store, {
            tokenHash: hash,
            accessToken: await sealAccessToken(accessToken, hash, key),
            user: identity.user,
            servers: identity.servers,
            memberServers: identity.memberServers,
        })
        const now = Date.now()
        const clientToken = await mintClientToken(sessionId, hash, now)
        return {
            sessionToken,
            clientToken,
            user: identity.user,
            mode: configuredServerScope().mode,
            servers,
            memberServers,
            expiresAt,
            leaseRemainingMs: Math.max(0, expiresAt - now),
        }
    },
})
type Renewal = {
    sessionToken: string
    user: SessionUser
    servers: Server[]
    memberServers?: Server[] | undefined
}
// Callers that omit member servers keep the stored member list, so manager writes never change member access.
// Saves renew inside their own enqueue mutation, so a save costs one mutation after the provider check
// Every caller checked the user with Fluxer first, so a session whose read access ran out is renewed too
export async function renewSession(ctx: MutationCtx, args: Renewal) {
    const row = await storedSession(ctx, args.sessionToken)
    if (row.userId !== args.user.id) fail(403, "The signed-in Fluxer account changed. Sign in again")
    const now = Date.now(),
        lease = Math.min(now + ADMISSION_MS, row.lifetimeAt),
        servers = await installedServers(ctx, args.servers)
    const memberServers = args.memberServers ? await memberFeatureServers(ctx, args.memberServers) : undefined
    // Only changed fields are written, so routine saves and refreshes leave the live queries alone
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b),
        extend = lease - row.expiresAt >= RENEW_STEP_MS
    const patch = {
        ...(same(row.servers, storedServers(servers)) ? {} : { servers: storedServers(servers) }),
        ...(memberServers && !same(row.memberServers, storedServers(memberServers))
            ? { memberServers: storedServers(memberServers) }
            : {}),
        ...(row.userName === args.user.name ? {} : { userName: args.user.name }),
        ...(args.user.avatar !== undefined && row.userAvatar !== args.user.avatar
            ? { userAvatar: args.user.avatar }
            : {}),
        ...(extend ? { expiresAt: lease, idleAt: Math.min(now + IDLE_MS, row.lifetimeAt) } : {}),
    }
    if (Object.keys(patch).length) await ctx.db.patch(row._id, patch)
    return { expiresAt: extend ? lease : row.expiresAt, servers, ...(memberServers ? { memberServers } : {}) }
}
export const renew = internalMutation({
    args: {
        sessionToken: v.string(),
        user: userValidator,
        servers: v.array(serverValidator),
        memberServers: v.optional(v.array(serverValidator)),
    },
    handler: renewSession,
})
export const refresh = action({
    args: { sessionToken: v.string() },
    handler: async (ctx, { sessionToken }): Promise<DashboardSession> => {
        const stored = await readProviderSession(ctx, sessionToken, true)
        try {
            const identity = await verifyProvider(stored.accessToken)
            const {
                expiresAt,
                servers,
                memberServers,
            }: { expiresAt: number; servers: Server[]; memberServers?: MemberServer[] } = await ctx.runMutation(
                internal.dashboard.renew,
                { sessionToken, user: identity.user, servers: identity.servers, memberServers: identity.memberServers },
            )
            const now = Date.now()
            const clientToken = await mintClientToken(stored._id, stored.tokenHash, now)
            return {
                sessionToken: clientToken,
                clientToken,
                user: identity.user,
                mode: configuredServerScope().mode,
                servers,
                memberServers: memberServers ?? [],
                expiresAt,
                leaseRemainingMs: Math.max(0, expiresAt - now),
            }
        } catch (error) {
            if (failedWith(error, 401) || failedWith(error, 403))
                await ctx.runMutation(internal.dashboard.revoke, { sessionToken })
            throw error
        }
    },
})
// The web server refreshes the Fluxer access token before it runs out and stores the new one here. It must belong to the same user and application
export const rotate = action({
    args: { sessionToken: v.string(), accessToken: v.string() },
    handler: async (ctx, { sessionToken, accessToken }): Promise<null> => {
        const key = await sessionEncryptionKey()
        const { session: stored } = await ctx.runQuery(internal.dashboard.secretCookie, { sessionToken })
        const identity = await verifyProvider(accessToken)
        if (identity.user.id !== stored.userId) fail(403, "The signed-in Fluxer account changed. Sign in again")
        await ctx.runMutation(internal.dashboard.replaceToken, {
            sessionToken,
            userId: stored.userId,
            accessToken: await sealAccessToken(accessToken, stored.tokenHash, key),
        })
        return null
    },
})
export const replaceToken = internalMutation({
    args: { sessionToken: v.string(), userId: v.string(), accessToken: v.string() },
    handler: async (ctx, { sessionToken, userId, accessToken }) => {
        const row = await storedCookieSession(ctx, sessionToken)
        if (row.userId !== userId) fail(403, "The signed-in Fluxer account changed. Sign in again")
        const existing = await ctx.db
            .query("dashboardSessionSecrets")
            .withIndex("by_session", (q) => q.eq("sessionId", row._id))
            .unique()
        if (existing) await ctx.db.patch(existing._id, { accessToken })
        else await ctx.db.insert("dashboardSessionSecrets", { sessionId: row._id, accessToken })
        if (row.accessToken !== undefined) await ctx.db.patch(row._id, { accessToken: undefined })
        return null
    },
})
// A concurrent rotation or sign-out wins over migration of an older read
export const migrateAccessToken = internalMutation({
    args: { sessionId: v.id("dashboardSessions"), previous: v.string(), sealed: v.string() },
    handler: async (ctx, { sessionId, previous, sealed }) => {
        const row = await ctx.db.get(sessionId)
        if (!row) return null
        const existing = await ctx.db
            .query("dashboardSessionSecrets")
            .withIndex("by_session", (q) => q.eq("sessionId", sessionId))
            .unique()
        if (existing) {
            if (existing.accessToken === previous) await ctx.db.patch(existing._id, { accessToken: sealed })
            if (row.accessToken !== undefined) await ctx.db.patch(sessionId, { accessToken: undefined })
            return null
        }
        if (row.accessToken === previous) {
            await ctx.db.insert("dashboardSessionSecrets", { sessionId, accessToken: sealed })
            await ctx.db.patch(sessionId, { accessToken: undefined })
        }
        return null
    },
})
async function deleteCookieSession(ctx: MutationCtx, sessionToken: string) {
    const hash = await tokenHash(sessionToken),
        row = await ctx.db
            .query("dashboardSessions")
            .withIndex("by_token", (q) => q.eq("tokenHash", hash))
            .unique()
    if (row) await deleteSessionRow(ctx, row._id)
    return null
}
export const revoke = internalMutation({
    args: { sessionToken: v.string() },
    handler: async (ctx, { sessionToken }) => {
        if (sessionToken.includes(".")) {
            try {
                const row = await verifyClientToken(ctx, sessionToken)
                await deleteSessionRow(ctx, row._id)
            } catch {
                // Already expired or revoked
            }
            return null
        }
        return deleteCookieSession(ctx, sessionToken)
    },
})
export const logout = mutation({
    args: { sessionToken: v.string() },
    handler: (ctx, { sessionToken }) => deleteCookieSession(ctx, sessionToken),
})
export const catalog = action({
    args: { sessionToken: v.string(), serverId: v.string() },
    handler: async (ctx, input): Promise<DashboardCatalog> => {
        const { stored, identity } = await verifiedManager(ctx, input.sessionToken, input.serverId)
        const { servers }: { servers: Server[] } = await ctx.runMutation(internal.dashboard.renew, {
            sessionToken: input.sessionToken,
            user: identity.user,
            servers: identity.servers,
        })
        if (!servers.some((server) => server.id === input.serverId))
            fail(403, "NeonFlux is no longer installed on this server")
        const botSnapshot = await ctx.runQuery(internal.dashboardCatalog.readSnapshot, {
            serverId: input.serverId,
            userId: identity.user.id,
            maxAgeMs: 2 * 60 * 1000,
        })
        if (botSnapshot) {
            return {
                serverId: botSnapshot.serverId,
                channels: botSnapshot.channels,
                roles: botSnapshot.roles.map(({ id, name, position, hoist, hoistPosition }) => ({
                    id,
                    name,
                    position,
                    ...(hoist !== undefined ? { hoist } : {}),
                    ...(hoistPosition !== undefined ? { hoistPosition } : {}),
                })),
                ...(botSnapshot.ownerId !== undefined ? { ownerId: botSnapshot.ownerId } : {}),
            }
        }
        return providerCatalog(identity.api, stored.accessToken, input.serverId)
    },
})
const saveArgs = {
    sessionToken: v.string(),
    serverId: v.string(),
    section: v.literal("general"),
    expectedRevision: v.number(),
    prefix: v.string(),
    replyStyle: v.optional(v.union(v.literal("embed"), v.literal("text"))),
    expectedBase: v.optional(v.any()),
    expectedFieldRevs: v.optional(v.any()),
}
export const apply = internalMutation({
    args: { ...saveArgs, identity: renewalIdentity },
    handler: async (ctx, { identity, ...args }): Promise<DashboardSaveResult> => {
        const stored = await renewedDashboardSession(ctx, args.sessionToken, args.serverId, identity)
        if (!Number.isSafeInteger(args.expectedRevision) || args.expectedRevision < 0)
            fail(400, "Settings state is out of date. Refresh the page and try again")
        const result = await writeGeneral(
            ctx,
            args.serverId,
            { userId: stored.userId, name: stored.userName, source: "dashboard" },
            { prefix: args.prefix, replyStyle: args.replyStyle },
            args.expectedRevision,
            args.expectedBase,
            args.expectedFieldRevs,
            "dashboard",
        )
        return result
    },
})
export const save = action({
    args: saveArgs,
    handler: async (ctx, args): Promise<DashboardSaveResult> => {
        const { identity } = await verifiedManager(ctx, args.sessionToken, args.serverId)
        return ctx.runMutation(internal.dashboard.apply, {
            ...args,
            identity: { user: identity.user, servers: identity.servers },
        })
    },
})

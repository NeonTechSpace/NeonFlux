import {
    MEMBER_SEARCH_RESULTS,
    MemberSearchAnswerResult,
    MemberSearchReadyResult,
    type FoundMember,
    type MemberSearchAnswer,
} from "@neonflux/contracts/dashboard"
import { isId } from "@neonflux/contracts/common"
import { errors, Permissions, type Client } from "@neontechspace/fluxerly/effect"
import { Effect, Schema } from "effect"
import { createBackendRequest } from "./backend-http.ts"
import type { BackendConfig } from "./config.ts"
import { clip } from "./reply-style.ts"
import { readSafetyAuthority } from "./safety-permissions.ts"
import { dashboardPage } from "./signalled-worker.ts"

/** Backend client for the members people look for on the website */
export function createMemberSearchStore(backend: BackendConfig) {
    const request = createBackendRequest(backend)
    return {
        ready: (serverId: string) =>
            request("/member-search/ready", { serverId }).pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(MemberSearchReadyResult)),
            ),
        answer: (serverId: string, userId: string, requestedAt: number, answer: MemberSearchAnswer) =>
            request("/member-search/answer", {
                originServerId: serverId,
                serverId,
                userId,
                requestedAt,
                answer,
            }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(MemberSearchAnswerResult))),
    }
}
export type MemberSearchStore = ReturnType<typeof createMemberSearchStore>

type Named = {
    readonly userId: string
    readonly username: string
    readonly isBot: boolean
    readonly nickname?: string | null | undefined
    readonly displayName?: string | null | undefined
}
const found = ({ userId, username, nickname, displayName, isBot }: Named): FoundMember => {
    const name = [nickname, displayName, username, userId].find((value) => value?.trim())!
    return {
        id: userId,
        name: clip(name, 100, ""),
        username: clip(username.trim() ? username : userId, 100, ""),
        ...(isBot ? { bot: true as const } : {}),
    }
}

/** The members of a name, or those of these IDs who are in the server. Fluxer's search knows no IDs */
function search(client: Client, serverId: string, text: string): Effect.Effect<MemberSearchAnswer, unknown> {
    const ids = text.split(" ")
    if (ids.every(isId))
        return Effect.forEach(ids.slice(0, MEMBER_SEARCH_RESULTS), (userId) =>
            client.members
                .getOrFetch({ guildId: serverId, userId })
                .pipe(
                    Effect.catch((error) =>
                        errors.isNotFound(error) ? Effect.succeed(undefined) : Effect.fail(error),
                    ),
                ),
        ).pipe(
            Effect.map((members) => ({
                ok: true as const,
                members: members.flatMap((member) =>
                    member ? [found({ ...member, displayName: member.user?.displayName, isBot: member.isBot })] : [],
                ),
            })),
        )
    return client.members.search(serverId, { query: text, limit: MEMBER_SEARCH_RESULTS }, { timeoutMs: 5000 }).pipe(
        Effect.map((page): MemberSearchAnswer =>
            // Fluxer builds its member list when it is first asked, and answers an empty page until then
            page.indexing ? { ok: false, failure: "indexing" } : { ok: true, members: page.members.map(found) },
        ),
    )
}

/** Answers what people who manage the server look for on the website */
export function processMemberSearchPass(store: MemberSearchStore, serverId: string, client: Client) {
    return Effect.gen(function* () {
        const { jobs } = yield* store.ready(serverId)
        for (const job of jobs) {
            const answer = yield* Effect.gen(function* () {
                const { nativePermissionAuthorized } = yield* readSafetyAuthority(client, serverId, job.userId, {
                    permission: Permissions.ManageGuild,
                    cached: true,
                })
                if (!nativePermissionAuthorized) return { ok: false as const, failure: "access" as const }
                return yield* search(client, serverId, job.text)
            }).pipe(
                Effect.timeout("8 seconds"),
                Effect.catch(() => Effect.succeed({ ok: false as const, failure: "error" as const })),
            )
            yield* store.answer(serverId, job.userId, job.requestedAt, answer)
        }
        return dashboardPage(jobs, 10)
    })
}

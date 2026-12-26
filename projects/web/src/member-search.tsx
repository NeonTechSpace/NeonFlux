import { isId } from "@neonflux/contracts/common"
import { MEMBER_SEARCH_LETTERS, MEMBER_SEARCH_RESULTS } from "@neonflux/contracts/dashboard"
import type { DashboardMemberSearch } from "@neonflux/backend/dashboard-contracts"
import type { ConvexReactClient } from "convex/react"
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { dashboardApi } from "./dashboard-api"
import { pickerQuery } from "./fuzzy"
import { SearchPicker } from "./search-picker"

export interface MemberSearch {
    client: ConvexReactClient
    sessionToken: string
    serverId: string
}
const MemberSearchContext = createContext<MemberSearch | undefined>(undefined)
/** Lets the fields below find members by name. Only people who manage the server can, so member pages have none and take an ID */
export const MemberSearchProvider = MemberSearchContext.Provider
export const useMemberSearch = () => useContext(MemberSearchContext)

/** The pause after the last key before Fluxer is asked */
const TYPING_MS = 350
/** How long an answer may take before the field says that none came */
const ANSWER_MS = 20000

type Problem = "slow" | "unanswered" | "superseded" | NonNullable<DashboardMemberSearch["failure"]>
const problems: Record<Problem, string> = {
    slow: "That was a lot of searches. Wait a minute, or enter an ID",
    unanswered: "NeonFlux did not answer. Try again later, or enter an ID",
    superseded: "A search in another tab took over. Type again",
    access: "NeonFlux could not confirm that you manage this server",
    indexing: "Fluxer is putting its member list together. Try again in a minute",
    error: "Fluxer could not search right now. Try again later, or enter an ID",
}

/** Asks for members once and waits for the bot's answer. The backend keeps only the last search of a person, so a newer one ends this one */
function ask({ client, sessionToken, serverId }: MemberSearch, text: string) {
    let stop: (() => void) | undefined
    const answer = new Promise<DashboardMemberSearch["members"] | Problem>((resolve) => {
        const late = setTimeout(() => stop?.(), ANSWER_MS)
        let unsubscribe: (() => void) | undefined
        const finish = (result: DashboardMemberSearch["members"] | Problem) => {
            clearTimeout(late)
            unsubscribe?.()
            stop = undefined
            resolve(result)
        }
        stop = () => finish("unanswered")
        client.mutation(dashboardApi.searchMembers, { sessionToken, serverId, text }).then(
            (asked) => {
                if (!stop) return
                if (asked.status === "cooldown") return finish("slow")
                const watch = client.watchQuery(dashboardApi.memberSearch, { sessionToken, serverId })
                const look = () => {
                    let row: DashboardMemberSearch | null | undefined
                    try {
                        row = watch.localQueryResult()
                    } catch {
                        return finish("error")
                    }
                    if (!row || row.requestedAt < asked.requestedAt) return
                    if (row.text !== text || row.requestedAt > asked.requestedAt) finish("superseded")
                    else if (row.state === "done") finish(row.members)
                    else if (row.state === "failed") finish(row.failure ?? "error")
                }
                unsubscribe = watch.onUpdate(look)
                look()
            },
            () => stop && finish("error"),
        )
    })
    return { answer, stop: () => stop?.() }
}

// Names found since the page was opened, by server and member. A member who is not in the server any more has none
const names = new Map<string, string | undefined>(),
    readers = new Set<() => void>(),
    key = (serverId: string, id: string) => `${serverId}:${id}`
let version = 0,
    typing = 0
function learn(serverId: string, members: readonly { id: string; name: string }[]) {
    for (const { id, name } of members) names.set(key(serverId, id), name)
    version++
    for (const reader of readers) reader()
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** The members whose names a connection still has to find, by server and member. It is there while a search for them runs */
const missing = new WeakMap<ConvexReactClient, Map<string, { search: MemberSearch; id: string }>>()
/** Finds the names of people that fields already hold, ten at a time and never while someone types, whose search would end this one */
async function readNames(search: MemberSearch, ids: readonly string[]) {
    const { client } = search,
        running = missing.get(client),
        waiting = running ?? new Map<string, { search: MemberSearch; id: string }>()
    for (const id of ids) waiting.set(key(search.serverId, id), { search, id })
    if (running) return
    missing.set(client, waiting)
    // Every field of a page asks at the same moment, so one search finds them all
    await sleep(50)
    for (let tries = 0; waiting.size && tries < 20; tries++) {
        if (typing) {
            await sleep(1000)
            continue
        }
        const [first] = waiting.values(),
            { serverId } = first!.search,
            page = [...waiting.values()]
                .filter((entry) => entry.search.serverId === serverId)
                .slice(0, MEMBER_SEARCH_RESULTS)
                .map((entry) => entry.id)
        const result = await ask(first!.search, page.join(" ")).answer
        if (result === "superseded") continue
        for (const id of page) {
            waiting.delete(key(serverId, id))
            names.set(key(serverId, id), undefined)
        }
        learn(serverId, typeof result === "string" ? [] : result)
    }
    missing.delete(client)
}
/** The names of these members, which arrive a moment later when they were not found before. Until then, or without one, the ID stands there */
export function useMemberNames(search: MemberSearch | undefined, ids: readonly string[]) {
    useSyncExternalStore(
        (reader) => {
            readers.add(reader)
            return () => readers.delete(reader)
        },
        () => version,
        () => version,
    )
    const unknown = search ? ids.filter((id) => isId(id) && !names.has(key(search.serverId, id))).join(" ") : ""
    useEffect(() => {
        if (search && unknown) void readNames(search, unknown.split(" "))
    }, [search, unknown])
    return (id: string) => (search && names.get(key(search.serverId, id))) ?? id
}

/** Asks for the members of a typed name, a moment after the last key */
function useMembers(search: MemberSearch, text: string) {
    const latest = useRef(search)
    latest.current = search
    const { client, serverId } = search,
        [found, setFound] = useState<{ text: string; result: DashboardMemberSearch["members"] | Problem } | undefined>()
    useEffect(() => {
        if (text.length < MEMBER_SEARCH_LETTERS) return
        let running: ReturnType<typeof ask> | undefined,
            current = true
        typing++
        const start = (tries: number) => {
            running = ask(latest.current, text)
            void running.answer.then((result) => {
                if (!current) return
                // Another tab of the same person asked in between, so this one asks again
                if (result === "superseded" && tries > 1) {
                    timer = setTimeout(() => start(tries - 1), TYPING_MS * 2)
                    return
                }
                if (typeof result !== "string") learn(serverId, result)
                setFound({ text, result })
            })
        }
        let timer = setTimeout(() => start(3), TYPING_MS)
        return () => {
            current = false
            typing--
            clearTimeout(timer)
            running?.stop()
        }
    }, [client, serverId, text])
    const result = found?.text === text ? found.result : undefined
    return typeof result === "object"
        ? { members: result, message: "Nobody has that name" }
        : {
              members: [],
              message:
                  text.length < MEMBER_SEARCH_LETTERS
                      ? "Type part of a name, or an ID"
                      : result
                        ? problems[result]
                        : "Searching…",
          }
}

/** Members of the server, found by name or taken from an ID or a mention. One of them, or as many as max says */
export function MemberPicker({
    search,
    label,
    value,
    onChange,
    max,
    disabled,
    placeholder = "Name or ID",
    required,
    hideLabel,
}: {
    search: MemberSearch
    label: string
    value: readonly string[]
    onChange: (ids: string[]) => void
    max?: number | undefined
    disabled?: boolean | undefined
    placeholder?: string | undefined
    required?: boolean | undefined
    hideLabel?: boolean | undefined
}) {
    const [query, setQuery] = useState(""),
        { members, message } = useMembers(search, pickerQuery(query).trim()),
        nameOf = useMemberNames(search, value),
        full = max !== undefined && value.length >= max
    const options = full
        ? []
        : members.map(({ id, name, username, bot }) => ({
              id,
              name,
              detail: [
                  ...(name.toLowerCase() === username.toLowerCase() ? [] : [username]),
                  ...(bot ? ["Bot"] : []),
              ].join(", "),
          }))
    return (
        <SearchPicker
            label={label}
            hideLabel={hideLabel}
            multiple={max !== undefined}
            allowManual={!full}
            options={[...options, ...value.map((id) => ({ id, name: nameOf(id) }))]}
            value={[...value]}
            disabled={disabled}
            required={required}
            placeholder={placeholder}
            lookup={{ message: full ? `${max} fit here` : message, onQuery: setQuery }}
            onChange={(ids) => onChange(ids.slice(0, max ?? 1))}
        />
    )
}

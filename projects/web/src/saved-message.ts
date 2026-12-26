import { useEffect, useRef, useState } from "react"
import type { DashboardConfigurationOperationMap } from "@neonflux/backend/dashboard-contracts"
import type { PublishingContent } from "@neonflux/contracts/publishing-base"
import type { ConfigSectionProps, TemplateOption } from "./configuration-form"
import { dashboardApi } from "./dashboard-api"
import { requestError } from "./request-error"
import { FormInputError } from "./settings-form"

type Connection = ConfigSectionProps<"schedules">["previewConnection"]
type Saved = Pick<TemplateOption, "kind" | "name" | "revision">
const NAME_TRIES = 20
/** Saves texts as saved messages from the page of a feature that uses them */
export function useSaveMessage(connection: Connection, serverId: string) {
    const requests = useRef(new Map<string, string>())
    /** The saved messages there are now, with the ways to change one and to add one */
    return async function open() {
        if (!connection) throw new FormInputError("The text could not be saved. Reload the page and try again")
        const { client, sessionToken } = connection,
            scope = { sessionToken, serverId, family: "publishing" as const }
        const view = await client.query(dashboardApi.configurationSnapshot, scope)
        const stored = view.family === "publishing" ? view.data.drafts.filter((row) => row.kind === "template") : []
        const publish = async (operation: DashboardConfigurationOperationMap["publishing"], saved: Saved) => {
            const change = { ...scope, operation, expectedConfigRevision: view.configRevision },
                key = JSON.stringify(change),
                requestId = requests.current.get(key) ?? crypto.randomUUID()
            // The same change keeps its request ID when it is tried again, so it never runs twice
            requests.current.set(key, requestId)
            const result = await client.action(dashboardApi.queueConfiguration, { ...change, requestId })
            requests.current.delete(key)
            if (result.conflict) throw new FormInputError("Saved messages changed at the same moment. Save again")
            if (!result.applied) throw new FormInputError("The text could not be saved. Try again")
            return saved
        }
        /** Adds a text under the first free name of base, base-2 and so on. used names messages that belong to something else already */
        const add = async (
            base: string,
            content: PublishingContent,
            known: readonly Pick<Saved, "kind" | "name">[] = [],
            used: ReadonlySet<string | undefined> = new Set(),
        ): Promise<Saved> => {
            const taken = new Set([...known, ...stored].map((row) => row.kind === "template" && row.name))
            for (let at = 1; at <= NAME_TRIES; at++) {
                const candidate = at === 1 ? base : `${base}-${at}`
                // An earlier try may have saved this very text before it failed
                const same = stored.find((row) => row.name === candidate && !used.has(candidate))
                if (same && JSON.stringify(same.content) === JSON.stringify(content))
                    return { kind: "template", name: same.name, revision: same.revision }
                if (taken.has(candidate)) continue
                try {
                    return await publish(
                        { kind: "template", content, type: "draft-create", name: candidate },
                        { kind: "template", name: candidate, revision: 1 },
                    )
                } catch (error) {
                    // Only the first pages of names are loaded, so a name can still turn out to be taken
                    if (!/already exists/.test(requestError(error, ""))) throw error
                }
            }
            throw new FormInputError(`Too many saved messages are named ${base}. Delete one, then save again`)
        }
        return { stored, publish, add }
    }
}

/** The text of a chosen saved message, read once each time another one is chosen. source is its kind, name and version as pickers hold
 *  them, and an empty one reads nothing */
export function useSavedContent(
    { previewConnection: connection, serverId }: { previewConnection: Connection; serverId: string },
    source: string,
): PublishingContent | undefined {
    const [read, setRead] = useState<{ source: string; content: PublishingContent | undefined }>()
    useEffect(() => {
        if (!connection || !source) return
        const { kind, name, revision } = JSON.parse(source) as { kind: string; name: string; revision: number }
        if (kind !== "template") return
        let left = false
        connection.client
            .query(dashboardApi.greetingPreview, { sessionToken: connection.sessionToken, serverId, name, revision })
            .then((content) => {
                if (!left) setRead({ source, content: content ?? undefined })
            })
            // The preview stays empty, and the form can be saved all the same
            .catch(() => {})
        return () => {
            left = true
        }
    }, [connection?.client, connection?.sessionToken, serverId, source])
    return read?.source === source ? read.content : undefined
}

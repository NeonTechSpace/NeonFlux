import { useContext } from "react"
import type { DashboardRequestSubject } from "@neonflux/backend/dashboard-contracts"
import { useClosedNotices } from "./closed-notices"
import { NamesContext, useNamed } from "./mentions"

/** Every state a change the bot applies can be in. Pending states wait for the bot, and the others are final */
type JobState = "queued" | "configured" | "reserved" | "applied" | "sent" | "failed" | "conflict" | "uncertain"
type Wording = { label: string; next?: string; tone: "pending" | "done" | "problem" }
const changes: Record<JobState, Wording> = {
    queued: {
        label: "Waiting for the bot",
        tone: "pending",
        next: "The bot checks permissions and applies it within seconds while it is online. If the bot does not pick it up within a minute or two, it fails and nothing changes",
    },
    configured: {
        label: "Saved, publishing the panel",
        tone: "pending",
        next: "The settings are saved and the bot is sending the panel message",
    },
    reserved: { label: "Sending", tone: "pending" },
    applied: { label: "Applied", tone: "done" },
    sent: { label: "Sent", tone: "done" },
    failed: {
        label: "Failed",
        tone: "problem",
        next: "Fix the cause shown, then try again. If the bot was offline, try again once it is back",
    },
    conflict: {
        label: "Not applied, changed elsewhere",
        tone: "problem",
        next: "Review the current settings, then save again",
    },
    uncertain: {
        label: "Outcome unknown",
        tone: "problem",
        next: "The bot could not confirm whether it was sent. Check the channel before you send it again. NeonFlux never resends it on its own",
    },
}
const messages: Partial<Record<JobState, Wording>> = {
    queued: {
        label: "Waiting for the bot",
        tone: "pending",
        next: "The bot checks the channel and its permissions, then sends it within seconds while it is online. If the bot does not pick it up within two minutes, nothing is sent",
    },
    failed: { label: "Failed", tone: "problem", next: "It was not sent. Fix the cause shown, then send it again" },
}
export const jobWording = (state: JobState, kind: "change" | "message" = "change") =>
    (kind === "message" ? messages[state] : undefined) ?? changes[state]

const stateClass = { pending: "", done: "success", problem: "error" }
/** One request's state in plain words, its error and what to do next */
export function JobStatus({
    state,
    error,
    kind = "change",
}: {
    state: JobState
    error?: string | undefined
    kind?: "change" | "message"
}) {
    const wording = jobWording(state, kind),
        named = useNamed()
    return (
        <>
            <span className={`job-state ${stateClass[wording.tone]}`}>{wording.label}</span>
            {error && <span className="error-text job-error">{named(error)}</span>}
            {wording.next && <span className="field-help">{wording.next}</span>}
        </>
    )
}

interface ListedRequest {
    id: string
    state: JobState
    error?: string | undefined
    subject?: DashboardRequestSubject | undefined
    retried?: true | undefined
}
const words = (text: string) =>
    text
        .replace(/([a-z\d])([A-Z])/g, "$1 $2")
        .replaceAll("-", " ")
        .toLowerCase()
        .replace(/ ids?$/, "")
        .replace(/\b(?:xp|dm)\b/g, (word) => word.toUpperCase())
/** What a request was about, such as Rule spam for a changed spam rule, or the settings it changes */
export function requestTitle({ type, item, fields = [] }: DashboardRequestSubject, names: ReadonlyMap<string, string>) {
    const doing = new Set([
            "add",
            "create",
            "update",
            "set",
            "remove",
            "delete",
            "toggle",
            "settings",
            "module",
            "enable",
            "disable",
        ]),
        thing = type.split("-").filter((word) => !doing.has(word))
    const text =
        item !== undefined
            ? [...(typeof item === "number" ? [...thing, "number"] : thing), names.get(String(item)) ?? item].join(" ")
            : fields.length
              ? fields.slice(0, 3).map(words).join(", ")
              : type === "module"
                ? "turning it on or off"
                : words(type)
    return text.replace(/^./, (letter) => letter.toUpperCase())
}
/**
 * The requests of a page that wait for the bot or failed. An applied one shows in the settings themselves, and so does a failed one that
 * worked later. Anyone can close a failed one for themselves
 */
export function RequestNotices<T extends ListedRequest>({
    jobs,
    title,
}: {
    jobs: readonly T[]
    title?: (job: T) => string
}) {
    const [closed, close] = useClosedNotices(),
        names = useContext(NamesContext)
    const open = jobs.filter((job) => job.state !== "applied" && !job.retried && !closed.has(job.id)).slice(0, 3)
    if (!open.length) return null
    return (
        <section className="notice" aria-label="Changes on their way">
            <ul className="request-list">
                {open.map((job) => {
                    const name = title ? title(job) : job.subject && requestTitle(job.subject, names)
                    return (
                        <li key={job.id} className="list-action-row">
                            <span>
                                {name && (
                                    <>
                                        <strong>{name}</strong>:{" "}
                                    </>
                                )}
                                <JobStatus state={job.state} error={job.error} />
                            </span>
                            {jobWording(job.state).tone === "problem" && (
                                <button
                                    type="button"
                                    className="secondary"
                                    aria-label={name ? `Close ${name}` : undefined}
                                    onClick={() => close(job.id)}
                                >
                                    Close
                                </button>
                            )}
                        </li>
                    )
                })}
            </ul>
        </section>
    )
}

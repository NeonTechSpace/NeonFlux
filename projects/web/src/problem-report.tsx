import { useEffect, useRef, useState } from "react"
import type { BotReport } from "@neonflux/contracts/setup"
import type { DashboardOverview, DashboardSetupCheck, SetupProblem } from "@neonflux/backend/dashboard-contracts"
import type { ConnectionStatus } from "./live-client"

const BUG_FORM = "https://github.com/NeonTechSpace/NeonFlux/issues/new?template=bug_report.yml"

/** A problem without the roles and channels it names, which are the server's own */
const plain = (problem: SetupProblem) => ({
    kind: problem.kind,
    ...("feature" in problem && problem.feature ? { feature: problem.feature } : {}),
    ...("features" in problem ? { features: problem.features } : {}),
    ...("permissions" in problem ? { permissions: problem.permissions } : {}),
    ...("staffClass" in problem ? { staffClass: problem.staffClass } : {}),
    ...("rights" in problem ? { rights: problem.rights } : {}),
    ...("roles" in problem ? { roles: problem.roles.length } : {}),
})
const families: readonly (readonly [string, RegExp])[] = [
    ["Edge", /Edg\w*\/(\d{1,4})/],
    ["Opera", /OPR\/(\d{1,4})/],
    ["Firefox", /(?:Firefox|FxiOS)\/(\d{1,4})/],
    ["Chrome", /(?:Chrome|CriOS)\/(\d{1,4})/],
    ["Safari", /Version\/(\d{1,4})[.\d]* (?:Mobile\/\w+ )?Safari/],
]
/** The browser's family, version and system. The rest of what a browser says about itself can be anything, even a name */
function browser(agent: string) {
    const family = families.find(([, pattern]) => pattern.test(agent)),
        system = ["Android", "iPhone", "iPad", "Windows", "Mac", "Linux"].find((name) => agent.includes(name))
    return `${family ? `${family[0]} ${family[1].exec(agent)![1]}` : "Another browser"} on ${system ?? "another system"}`
}
const time = (at: number) => new Date(at).toISOString()
const seen = <T extends { lastAt: number }>(rows: readonly T[]) =>
    rows.map((row) => ({ ...row, lastAt: time(row.lastAt) }))

export interface ProblemReportInput {
    readonly now: number
    readonly connection: ConnectionStatus | undefined
    readonly overview: DashboardOverview | undefined
    readonly check: DashboardSetupCheck | null | undefined
}

/**
 * The file for a bug report: What NeonFlux runs on, which features are on and what failed, each part with its age, and which parts
 * are missing. It holds fixed names, numbers and times, and nothing a person wrote or a server calls its own
 */
export function problemReport({ now, connection, overview, check }: ProblemReportInput) {
    const bot = check?.report,
        features = (state: string) => overview?.sections.filter((row) => row.state === state).map((row) => row.id)
    return {
        report: "neonflux-problem-report",
        format: 1,
        madeAt: time(now),
        missing: [
            ...(overview ? [] : ["features: The database did not answer"]),
            ...(check?.checkedAt === undefined ? ["check: The bot has not answered a permission check"] : []),
            ...(check?.state === "failed" && check.checkedAt !== undefined
                ? ["check: The bot did not answer the latest one, so what it said is from before"]
                : []),
            ...(bot ? [] : ["bot: The bot has not described itself"]),
        ],
        dashboard: {
            connection: connection ?? "unknown",
            browser: browser(navigator.userAgent),
            window: `${window.innerWidth}x${window.innerHeight}`,
        },
        ...(overview ? { features: { on: features("on"), waiting: features("setup") } } : {}),
        ...(check
            ? {
                  check: {
                      latest: check.state,
                      requestedAt: time(check.requestedAt),
                      ...(check.checkedAt !== undefined
                          ? { answeredAt: time(check.checkedAt), problems: check.problems.map(plain) }
                          : {}),
                  },
              }
            : {}),
        ...(bot
            ? {
                  bot: {
                      ...bot,
                      startedAt: time(bot.startedAt),
                      failures: seen(bot.failures),
                      fluxer: seen(bot.fluxer),
                  },
              }
            : {}),
    }
}

function save(name: string, text: string) {
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" })),
        anchor = document.createElement("a")
    anchor.href = url
    anchor.download = name
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" })
function ago(at: number, now: number) {
    const minutes = Math.round((at - now) / 60000)
    if (minutes >= 0) return "just now"
    if (minutes > -60) return relative.format(minutes, "minute")
    return minutes > -48 * 60
        ? relative.format(Math.round(minutes / 60), "hour")
        : relative.format(Math.round(minutes / 1440), "day")
}

/** What the bot itself says, in a few lines */
function BotLines({ bot, checkedAt, now }: { bot: BotReport; checkedAt: number | undefined; now: number }) {
    const last = Math.max(0, ...bot.failures.map((row) => row.lastAt))
    return (
        <dl>
            <dt>Version</dt>
            <dd>
                <span>NeonFlux {bot.commit},</span> <span>Fluxerly {bot.fluxerly}</span>
            </dd>
            <dt>Running since</dt>
            <dd>{ago(bot.startedAt, now)}</dd>
            <dt>Failures here</dt>
            <dd>
                {last ? `${bot.failures.reduce((sum, row) => sum + row.count, 0)}, the last ${ago(last, now)}` : "None"}
            </dd>
            <dt>Reconnects</dt>
            <dd>{bot.totals.reconnects || "None"}</dd>
            {checkedAt !== undefined && (
                <>
                    <dt>Last heard</dt>
                    <dd>{ago(checkedAt, now)}</dd>
                </>
            )}
        </dl>
    )
}

/** The button beside the permission check, with the dialog that shows and saves the report. It works while the bot is offline */
export function ProblemReport(input: Omit<ProblemReportInput, "now">) {
    const [openedAt, setOpenedAt] = useState<number>(),
        dialog = useRef<HTMLDialogElement>(null),
        opener = useRef<HTMLButtonElement>(null)
    useEffect(() => {
        if (openedAt !== undefined) dialog.current?.showModal?.()
    }, [openedAt])
    const close = () => {
        setOpenedAt(undefined)
        opener.current?.focus()
    }
    return (
        <>
            <button ref={opener} type="button" className="quiet" onClick={() => setOpenedAt(Date.now())}>
                Problem report
            </button>
            {openedAt !== undefined && (
                <dialog ref={dialog} className="problem-report" aria-labelledby="problem-report-title" onClose={close}>
                    <header>
                        <h2 id="problem-report-title">Problem report</h2>
                        <button type="button" className="quiet" onClick={close}>
                            Close
                        </button>
                    </header>
                    {input.check?.report ? (
                        <BotLines bot={input.check.report} checkedAt={input.check.checkedAt} now={openedAt} />
                    ) : (
                        <p>
                            {input.check?.checkedAt === undefined
                                ? "The bot has not answered yet, so the file only holds what this page knows"
                                : "This bot is older than the report, so its versions and failures are missing"}
                        </p>
                    )}
                    {input.check?.state === "failed" && input.check.report && (
                        <p>It did not answer just now, so this is from before</p>
                    )}
                    <p>
                        The file also names the features that are on, missing permissions and this browser. Names,
                        messages and IDs stay out
                    </p>
                    <div className="actions">
                        <button
                            type="button"
                            className="button"
                            onClick={() =>
                                save(
                                    "neonflux-problem-report.json",
                                    JSON.stringify(problemReport({ ...input, now: Date.now() }), null, 2),
                                )
                            }
                        >
                            Save file
                        </button>
                        <a className="button secondary" href={BUG_FORM} target="_blank" rel="noreferrer">
                            Report a bug
                        </a>
                    </div>
                </dialog>
            )}
        </>
    )
}

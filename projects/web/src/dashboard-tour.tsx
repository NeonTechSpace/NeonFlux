import { useEffect, useRef, useState } from "react"

// A short guided tour opened on demand from the dashboard toolbar
export const tourSteps: ReadonlyArray<{ title: string; text: string }> = [
    {
        title: "Setup progress",
        text: "Overview highlights active features, items needing setup, starter setup presets, and a live permission check",
    },
    {
        title: "Sections",
        text: "Search the sidebar by section or task, like welcome, XP or automod. Use the section outline to jump to a form",
    },
    {
        title: "Drafts and saving",
        text: "This tab can keep up to 50 drafts. Large edits or blocked storage may prevent recovery. Signing out clears drafts",
    },
    {
        title: "The audit log",
        text: "Audit log under Insights tracks every setting change from the dashboard or chat",
    },
    {
        title: "Chat commands",
        text: "With the default prefix, !setup checks progress, !health checks permissions and !help lists commands",
    },
]
const storageKey = (userId: string) => `neonflux:dashboard-tour:${userId}`

/** Whether the tour is open. Starts closed on every visit and opens when requested from the toolbar */
export function useDashboardTour(userId?: string) {
    const [open, setOpen] = useState(false)
    return {
        open,
        start: () => setOpen(true),
        close: () => {
            setOpen(false)
            if (!userId) return
            // Private browsing can refuse storage. The tour then stays closed for this visit
            try {
                window.localStorage.setItem(storageKey(userId), "done")
            } catch {}
        },
    }
}

/** The tour itself, a non-modal dialog above the open section. Escape or Skip tour closes it, and opening moves focus to its heading */
export function DashboardTour({ onClose }: { onClose: () => void }) {
    const [index, setIndex] = useState(0),
        [direction, setDirection] = useState<"next" | "prev">("next"),
        heading = useRef<HTMLHeadingElement>(null)
    useEffect(() => {
        heading.current?.focus({ preventScroll: true })
    }, [])
    const goTo = (nextIndex: number) => {
        const clamped = Math.max(0, Math.min(tourSteps.length - 1, nextIndex))
        if (clamped === index) return
        setDirection(clamped < index ? "prev" : "next")
        setIndex(clamped)
    }
    const step = tourSteps[index]!,
        last = index === tourSteps.length - 1
    return (
        <section
            className="panel tour"
            role="dialog"
            aria-modal="false"
            aria-labelledby="tour-title"
            aria-describedby="tour-text"
            onKeyDown={(event) => {
                if (event.key === "Escape") {
                    event.preventDefault()
                    onClose()
                } else if (event.key === "ArrowRight" && !last) {
                    event.preventDefault()
                    goTo(index + 1)
                } else if (event.key === "ArrowLeft" && index > 0) {
                    event.preventDefault()
                    goTo(index - 1)
                }
            }}
        >
            <div className="tour-head">
                <h2 id="tour-title" tabIndex={-1} ref={heading} aria-live="polite">
                    <span
                        className="tour-step-body"
                        data-dir={direction}
                        key={step.title}
                        style={{ display: "inline-block" }}
                    >
                        {step.title}
                    </span>
                </h2>
                <div className="tour-head-meta">
                    <p className="tour-step">
                        Dashboard tour, step {index + 1} of {tourSteps.length}
                    </p>
                    <button
                        type="button"
                        className="ghost-action tour-close"
                        aria-label="Close dashboard tour"
                        onClick={onClose}
                    >
                        ×
                    </button>
                </div>
            </div>
            <div className="tour-progress" role="group" aria-label="Tour steps">
                {tourSteps.map((entry, stepIndex) => (
                    <button
                        key={entry.title}
                        type="button"
                        className={`tour-step-seg${stepIndex === index ? " is-active" : stepIndex < index ? " is-done" : ""}`}
                        aria-label={`Step ${stepIndex + 1} of ${tourSteps.length}: ${entry.title}`}
                        aria-current={stepIndex === index ? "step" : undefined}
                        onClick={() => goTo(stepIndex)}
                    />
                ))}
            </div>
            <div aria-live="polite">
                <div className="tour-step-body" data-dir={direction} key={step.title}>
                    <p id="tour-text">{step.text}</p>
                </div>
            </div>
            <div className="actions tour-actions">
                <button type="button" className="secondary" disabled={!index} onClick={() => goTo(index - 1)}>
                    Previous step
                </button>
                <button type="button" onClick={() => (last ? onClose() : goTo(index + 1))}>
                    {last ? "Finish tour" : "Next step"}
                </button>
                {!last && (
                    <button type="button" className="ghost-action tour-skip" onClick={onClose}>
                        Skip tour
                    </button>
                )}
            </div>
        </section>
    )
}

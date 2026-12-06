import { useEffect, useRef, useState } from "react"

// A short guided tour for a manager's first visit. Whether it was finished or dismissed is kept in this browser per account: The tour
// guards nothing and losing the mark only shows a dismissible tour again, so it needs no backend record
export const tourSteps: ReadonlyArray<{ title: string; text: string }> = [
    {
        title: "Setup progress",
        text: "Overview shows which features are active, need setup, or are off, plus a live permission check",
    },
    {
        title: "Sections",
        text: "Use the sidebar to jump between features, or open Server structure to rename and reorder channels",
    },
    {
        title: "Drafts and saving",
        text: "Unsaved edits stay as drafts in this tab until you save or discard them",
    },
    {
        title: "The audit log",
        text: "Audit log under Insights tracks every setting change from the dashboard or chat",
    },
    {
        title: "Chat commands",
        text: "In chat, run !setup to check progress, !health to check permissions, or !help for commands",
    },
]
const storageKey = (userId: string) => `neonflux:dashboard-tour:${userId}`
function seen(userId: string) {
    try {
        return window.localStorage.getItem(storageKey(userId)) === "done"
    } catch {
        return false
    }
}

/** Whether the tour is open. It opens on its own until the account finishes or dismisses it once in this browser */
export function useDashboardTour(userId: string) {
    const [open, setOpen] = useState(() => !seen(userId))
    return {
        open,
        start: () => setOpen(true),
        close: () => {
            setOpen(false)
            // Private browsing can refuse storage. The tour then stays closed for this visit
            try {
                window.localStorage.setItem(storageKey(userId), "done")
            } catch {}
        },
    }
}

/** The tour itself, a non-modal dialog above the open section. Escape or Skip tour closes it, and each step moves focus to its heading */
export function DashboardTour({ onClose }: { onClose: () => void }) {
    const [index, setIndex] = useState(0),
        heading = useRef<HTMLHeadingElement>(null)
    useEffect(() => {
        heading.current?.focus({ preventScroll: true })
    }, [index])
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
                    setIndex((current) => Math.min(tourSteps.length - 1, current + 1))
                } else if (event.key === "ArrowLeft" && index > 0) {
                    event.preventDefault()
                    setIndex((current) => Math.max(0, current - 1))
                }
            }}
        >
            <div className="tour-head">
                <h2 id="tour-title" tabIndex={-1} ref={heading}>
                    {step.title}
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
                        className={`tour-dot${stepIndex === index ? " is-active" : stepIndex < index ? " is-done" : ""}`}
                        aria-label={`Step ${stepIndex + 1} of ${tourSteps.length}: ${entry.title}`}
                        aria-current={stepIndex === index ? "step" : undefined}
                        onClick={() => setIndex(stepIndex)}
                    />
                ))}
            </div>
            <p id="tour-text">{step.text}</p>
            <div className="actions tour-actions">
                <button type="button" className="secondary" disabled={!index} onClick={() => setIndex(index - 1)}>
                    Previous step
                </button>
                <button type="button" onClick={() => (last ? onClose() : setIndex(index + 1))}>
                    {last ? "Finish tour" : "Next step"}
                </button>
                <button type="button" className="ghost-action tour-skip" onClick={onClose}>
                    Skip tour
                </button>
            </div>
        </section>
    )
}

import { useEffect, useRef, useState, type ReactNode } from "react"

interface PolicyForm {
    element: HTMLElement
    title: string
    notice: string
}

// Keep the forms mounted so folded policies still receive server updates and preset edits.
// Use the form's own markers, including restored drafts and late bot errors. Never copy input values.
function usePolicyForms() {
    const ref = useRef<HTMLDivElement>(null)
    const [forms, setForms] = useState<PolicyForm[]>([])
    useEffect(() => {
        const root = ref.current!
        const update = () => {
            const next = Array.from(root.querySelectorAll<HTMLElement>("section[data-draft-key]"), (element) => ({
                element,
                title: element.getAttribute("aria-label") ?? "",
                notice: element.querySelector('[role="alert"]')
                    ? "Needs review"
                    : element.hasAttribute("data-dirty")
                      ? "Unsaved"
                      : "",
            }))
            setForms((current) =>
                current.length === next.length &&
                current.every(
                    (form, i) =>
                        form.element === next[i]?.element &&
                        form.title === next[i]?.title &&
                        form.notice === next[i]?.notice,
                )
                    ? current
                    : next,
            )
        }
        update()
        const observer = new window.MutationObserver((records) => {
            if (
                records.some(
                    (record) =>
                        record.type === "attributes" ||
                        [...record.addedNodes, ...record.removedNodes].some(
                            (node) =>
                                node instanceof HTMLElement &&
                                (node.matches('[data-draft-key], [role="alert"]') ||
                                    node.querySelector('[data-draft-key], [role="alert"]')),
                        ),
                )
            )
                update()
        })
        observer.observe(root, {
            subtree: true,
            childList: true,
            attributeFilter: ["data-dirty", "aria-label", "role"],
        })
        return () => observer.disconnect()
    }, [])
    return { ref, forms }
}

export function PolicyGroup({ title, children }: { title: ReactNode; children: ReactNode }) {
    const { ref, forms } = usePolicyForms()
    return (
        <details>
            <summary>
                <span style={{ flex: 1, minWidth: 0 }}>
                    {title}
                    {forms
                        .filter((form) => form.notice)
                        .map(({ notice, title }) => (
                            <strong key={title} style={{ display: "block", color: "var(--link)" }}>
                                {notice} · {title}
                            </strong>
                        ))}
                </span>
            </summary>
            <div ref={ref} className="role-section">
                {children}
            </div>
        </details>
    )
}

export function PolicyForms({
    children,
    summary,
    searchable = false,
}: {
    children: ReactNode
    summary: ReactNode
    searchable?: boolean
}) {
    const { ref, forms } = usePolicyForms()
    const [query, setQuery] = useState("")
    const term = query.trim().toLowerCase()
    const matches = term
        ? forms.filter((form) => form.title.toLowerCase().includes(term))
        : forms.filter((form) => form.notice)
    return (
        <div className="role-section">
            <section className="panel">
                {summary}
                {searchable && (
                    <label>
                        Find a form
                        <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
                    </label>
                )}
                {matches.length ? (
                    <div className="actions" role="group" aria-label={term ? "Matching forms" : "Forms to review"}>
                        {matches.map(({ element, title, notice }) => (
                            <button
                                key={element.dataset.draftKey}
                                type="button"
                                className="secondary"
                                onClick={() => {
                                    for (
                                        let parent = element.closest("details");
                                        parent;
                                        parent = parent.parentElement?.closest("details") ?? null
                                    )
                                        parent.open = true
                                    element.focus({ preventScroll: true })
                                    element.scrollIntoView?.({ block: "start" })
                                }}
                            >
                                {notice && `${notice} · `}
                                {title}
                            </button>
                        ))}
                    </div>
                ) : (
                    term && <p role="status">No matching form</p>
                )}
            </section>
            <div ref={ref} className="role-section">
                {children}
            </div>
        </div>
    )
}

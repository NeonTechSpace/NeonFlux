export type SectionSkeletonVariant = "form" | "table" | "cards" | "compact"

/** Accessible loading placeholder with shimmer bars approximating real section height */
export function SectionSkeleton({
    label = "Loading…",
    variant = "form",
    inline = false,
}: {
    label?: string
    variant?: SectionSkeletonVariant
    /** Renders inside an existing panel without adding a nested .panel wrapper */
    inline?: boolean
}) {
    const content = (
        <>
            <p role="status" aria-live="polite" className="loading-label">
                {label}
            </p>
            <div className={`loading-skeleton section-skeleton-body is-${variant}`} aria-hidden="true">
                {variant === "form" && (
                    <>
                        <span className="skeleton-bar short" />
                        <span className="skeleton-bar skeleton-input wide" />
                        <span className="skeleton-bar medium" />
                        <span className="skeleton-bar skeleton-input wide" />
                        <span className="skeleton-bar skeleton-button" />
                    </>
                )}
                {variant === "table" && (
                    <>
                        <span className="skeleton-bar skeleton-row wide" />
                        <span className="skeleton-bar skeleton-row wide" />
                        <span className="skeleton-bar skeleton-row wide" />
                        <span className="skeleton-bar skeleton-row medium" />
                    </>
                )}
                {variant === "cards" && (
                    <div className="skeleton-cards">
                        <div className="skeleton-card">
                            <span className="skeleton-bar short" />
                            <span className="skeleton-bar wide" />
                            <span className="skeleton-bar medium" />
                        </div>
                        <div className="skeleton-card">
                            <span className="skeleton-bar short" />
                            <span className="skeleton-bar wide" />
                            <span className="skeleton-bar medium" />
                        </div>
                    </div>
                )}
                {variant === "compact" && (
                    <>
                        <span className="skeleton-bar wide" />
                        <span className="skeleton-bar medium" />
                    </>
                )}
            </div>
        </>
    )
    if (inline) {
        return (
            <div className={`section-skeleton is-${variant} is-inline`} aria-busy="true">
                {content}
            </div>
        )
    }
    return (
        <section className={`panel loading-panel section-skeleton is-${variant}`} aria-busy="true">
            {content}
        </section>
    )
}

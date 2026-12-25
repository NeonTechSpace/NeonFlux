/** Calm placeholders while a section's code or first data is on its way. The label is what screen readers hear */
export function SectionSkeleton({ label, inline = false }: { label: string; inline?: boolean }) {
    return (
        <div className="loading" data-inline={inline ? "true" : undefined} aria-busy="true">
            <p role="status" className="visually-hidden">
                {label}
            </p>
            <span aria-hidden="true" />
            <span aria-hidden="true" />
            <span aria-hidden="true" />
        </div>
    )
}

/** Painted NeonFlux mascot emblem, shared by the topbar, sign-in, access and verification views */
export function BrandMark({ size = "md" }: { size?: "sm" | "md" | "lg" }) {
    if (size === "lg") {
        return (
            <span className="brand-mark brand-mark-lg" aria-hidden="true">
                <img
                    className="brand-mark-img brand-mark-full"
                    src="/art/neonflux-bot-big.webp"
                    alt=""
                    width={88}
                    height={96}
                    decoding="async"
                />
            </span>
        )
    }
    const px = size === "sm" ? 28 : 44
    return (
        <span className={`brand-mark brand-mark-${size}`} aria-hidden="true">
            <img className="brand-mark-img" src="/favicon-48.png" alt="" width={px} height={px} decoding="async" />
        </span>
    )
}

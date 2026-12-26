import { useEffect, useState } from "react"

/** A command to copy. It stays selectable, so it can be used even when the clipboard is unavailable */
export function CopyInstruction({ text, label }: { text: string; label: string }) {
    const [result, setResult] = useState<{ text: string; message: string }>()
    const current = result?.text === text ? result.message : ""
    // The word changes back, so a second copy is answered too
    useEffect(() => {
        if (current !== "Copied") return
        const timer = setTimeout(() => setResult(undefined), 2000)
        return () => clearTimeout(timer)
    }, [current, result])
    async function copy() {
        try {
            await navigator.clipboard.writeText(text)
            setResult({ text, message: "Copied" })
        } catch {
            setResult({ text, message: "Select the command to copy it manually" })
        }
    }
    return (
        <div className="command">
            <code>{text}</code>
            <button type="button" className="secondary" aria-label={label} onClick={copy}>
                {current === "Copied" ? "Copied" : "Copy"}
            </button>
            <span
                className={current === "Copied" ? "visually-hidden" : current ? "field-help" : undefined}
                aria-live="polite"
            >
                {current}
            </span>
        </div>
    )
}

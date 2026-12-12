import { useState } from "react"

/** Keep the selectable instructions visible even when the clipboard is unavailable */
export function CopyInstruction({ text, label }: { text: string; label: string }) {
    const [result, setResult] = useState<{ text: string; message: string }>()
    async function copy() {
        try {
            await navigator.clipboard.writeText(text)
            setResult({ text, message: "Copied" })
        } catch {
            setResult({ text, message: "Select the text above to copy it manually" })
        }
    }
    return (
        <div>
            <code>{text}</code>
            <div className="actions">
                <button type="button" className="secondary" onClick={copy}>
                    {label}
                </button>
                <span aria-live="polite">{result?.text === text && result.message}</span>
            </div>
        </div>
    )
}

// Copies a command or a code block, and tells everyone what came of it, also people who only hear the page
const heard = document.createElement("p")
heard.className = "sr-only"
heard.setAttribute("role", "status")
document.body.append(heard)

const announce = (words) => {
    // The same words a second time are only read when they were gone in between
    heard.textContent = ""
    setTimeout(() => (heard.textContent = words), 60)
}

/** Copies `text`, or selects it in `shown` where the browser refuses, and answers with the word to show for it */
async function copy(text, shown) {
    try {
        await navigator.clipboard.writeText(text)
        announce("Copied")
        return "Copied"
    } catch {
        getSelection().selectAllChildren(shown)
        announce("The browser did not allow copying, so the text is selected")
        return "Selected"
    }
}

/** Makes `button` copy `text`. `say` shows the word for what came of it, and gets nothing once it has stood long enough */
export function copyOnClick(button, text, shown, say) {
    let timer = 0
    button.addEventListener("click", () => {
        void copy(text, shown).then((word) => {
            say(word)
            clearTimeout(timer)
            timer = setTimeout(() => say(), 1500)
        })
    })
}

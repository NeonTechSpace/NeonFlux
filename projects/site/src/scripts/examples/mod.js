const reasons = ["spam in #general", "arguing in #events", "posting invite links"]

export default function start(root) {
    const $ = (name) => root.querySelector(`[data-${name}]`)
    const slots = [...root.querySelectorAll(".slots i")],
        warn = $("warn"),
        undo = $("void"),
        cases = $("cases")
    let count = 0,
        number = 41,
        out = false,
        last = 0
    /** Posts a case the way the staff log does and answers its number */
    const add = (title, text, kind = "") => {
        const row = document.createElement("li"),
            head = document.createElement("b"),
            body = document.createElement("span")
        head.textContent = `Case #${number}: ${title}`
        body.textContent = text
        row.className = `new ${kind}`
        row.append(head, body)
        cases.prepend(row)
        while (cases.children.length > 5) cases.lastElementChild.remove()
        cases.scrollTop = 0
        return number++
    }
    const paint = () => {
        slots.forEach((slot, i) => slot.classList.toggle("on", i < count))
        $("state").textContent = out
            ? "Timed out for 1 hour"
            : count
              ? `${count} of 3 warnings, each one sent by DM`
              : "No warnings"
        root.classList.toggle("out", out)
        warn.firstElementChild.textContent = out ? "Start over" : "Warn Sam"
        undo.disabled = !last || out
    }
    warn.addEventListener("click", () => {
        if (out) {
            count = 0
            out = false
            last = 0
            return paint()
        }
        last = add("Warning", `@Sam, ${reasons[count++]}`)
        if (count === 3) {
            out = true
            add("Timeout", "@Sam for 1 hour. Automatic: 3 warnings in 30 days", "strong")
        }
        paint()
    })
    undo.addEventListener("click", () => {
        // Voiding opens a case of its own, and the warning stops counting
        add("Log only", `@Sam, Case ${last} voided`)
        last = 0
        count--
        paint()
    })
    paint()
}

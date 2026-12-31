import { startSite } from "./site.js"

startSite()

const replies = ["Nobody home", "Still empty", "It was empty last time too", "The homepage has more in it"]
const knock = document.getElementById("knock")
const reply = document.getElementById("reply")
let knocks = 0
// One knock is heard to its end. Knocks during it and right after it start nothing, so quick ones neither cut it off nor rush through the answers
let busy = false
knock.addEventListener("click", () => {
    if (busy) return
    busy = true
    reply.textContent = replies[knocks++ % replies.length]
    knock.classList.add("hit")
    reply.classList.add("pop")
    setTimeout(() => {
        knock.classList.remove("hit")
        reply.classList.remove("pop")
    }, 520)
    setTimeout(() => (busy = false), 760)
})

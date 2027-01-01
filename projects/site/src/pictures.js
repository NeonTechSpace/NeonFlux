// The painted objects and how large each may be shown. Sizes come from the files, so a redrawn picture needs no change here
import { closeSync, openSync, readSync } from "node:fs"
import { join } from "node:path"

/** A picture is never drawn larger than its own pixels divided by this, so it stays sharp */
export const SHARPNESS = 1.5
/** The object of each feature, by the file's name in public/art/big/, small/ and things/ */
export const OBJECTS = {
    mod: "gavel",
    auto: "shield",
    guard: "beacon",
    roles: "tags",
    ver: "lock",
    wel: "door",
    tic: "lifebuoy",
    help: "book",
    lev: "trophy",
    eve: "bell",
    pro: "badge",
    msg: "megaphone",
    voi: "headphones",
}
/** The object at the head of each guide, by its address in the docs. No two guides of one area share one */
export const GUIDE_ART = {
    "features/first-steps": "guides/compass.avif",
    commands: "guides/keycap.avif",
    questions: "guides/globe.avif",
    "features/moderation": "things/gavel.avif",
    "features/reports": "guides/mailbox.avif",
    "features/automod": "things/shield.avif",
    "features/anti-nuke": "things/beacon.avif",
    "features/lockdown": "guides/switch.avif",
    "features/jail": "guides/key.avif",
    "features/security-alerts": "guides/lighthouse.avif",
    "features/staff-rights": "guides/crown.avif",
    "features/logs": "guides/scroll.avif",
    "features/cleanup": "guides/hourglass.avif",
    "features/welcome": "things/door.avif",
    "features/verification": "things/lock.avif",
    "features/roles": "things/tags.avif",
    "features/tickets": "guides/ticket.avif",
    "features/help-desk": "things/book.avif",
    "features/suggestions": "guides/ballot.avif",
    "features/messages": "things/megaphone.avif",
    "features/sticky-messages": "guides/stamp.avif",
    "features/custom-responses": "guides/gears.avif",
    "features/link-previews": "guides/postcard.avif",
    "features/command-rules": "guides/signal.avif",
    "features/stream-alerts": "guides/radio.avif",
    "features/free-games": "guides/dice.avif",
    "features/feeds": "guides/plane.avif",
    "features/leveling": "things/trophy.avif",
    "features/events": "guides/calendar.avif",
    "features/voice": "guides/microphone.avif",
    "features/looking-for-group": "guides/campfire.avif",
    "features/giveaways": "guides/gift.avif",
    "features/profiles": "things/badge.avif",
    "features/birthdays": "guides/balloon.avif",
    "features/boards": "guides/star.avif",
    "features/counters": "guides/hash.avif",
    "features/reminders": "guides/clock.avif",
    "features/structure-editor": "guides/map.avif",
    "features/analytics": "guides/tubes.avif",
    "features/backup": "guides/drawer.avif",
    "features/your-data": "guides/backpack.avif",
    "features/mcp": "guides/keycard.avif",
    "self-hosting/overview": "guides/server.avif",
    "self-hosting/docker-compose": "guides/package.avif",
    "self-hosting/portainer": "guides/chain.avif",
    "self-hosting/managed-cloud": "guides/rocket.avif",
    "self-hosting/backend": "guides/database.avif",
    "self-hosting/bot": "bot.webp",
    "self-hosting/dashboard": "guides/palette.avif",
    "self-hosting/server-modes": "guides/crystals.avif",
    "self-hosting/optional-services": "guides/plug.avif",
    "self-hosting/keeping-it-running": "guides/gauge.avif",
}

/** The objects that have a lamp, a flame or a screen, by their file's name, and how it comes on, see
 * styles/lamp.css. The light in public/art/lights/ starts at the painted lamp itself and is baked with scripts/icon-lights.mjs of Fluxerly.js, where the paintings come from */
const LAMPS = {
    beacon: "warns",
    bell: "calls",
    bot: "starts",
    campfire: "flickers",
    crystals: "swells",
    door: "swells",
    gauge: "starts",
    gift: "swells",
    globe: "starts",
    headphones: "calls",
    keycap: "starts",
    keycard: "starts",
    lighthouse: "swells",
    megaphone: "calls",
    radio: "calls",
    rocket: "flickers",
    server: "starts",
    signal: "warns",
    sliders: "starts",
    star: "swells",
}
/** The light of a picture's object, with how it burns and its size on the picture in percent. It reaches past the object on every side */
export function lampOf(src) {
    const name = src.match(/([\w-]+)\.\w+$/)[1]
    if (!LAMPS[name]) return undefined
    const [width, height] = sizeOf(src)
    // A light is drawn for an object 624 pixels long in the middle of 960
    const across = (Math.max(width, height) * 960) / 624
    return {
        src: `/art/lights/${name}.avif`,
        burns: LAMPS[name],
        style: `width:${((across / width) * 100).toFixed(2)}%;height:${((across / height) * 100).toFixed(2)}%`,
    }
}

const folder = join(process.cwd(), "public")
const known = new Map()

/** Width and height of a WebP or AVIF file under public/, read from its first bytes */
export function sizeOf(src) {
    if (known.has(src)) return known.get(src)
    const head = Buffer.alloc(1024),
        file = openSync(join(folder, src), "r")
    readSync(file, head, 0, head.length, 0)
    closeSync(file)
    const size = readSize(head)
    if (!size) throw new Error(`${src} is neither a WebP nor an AVIF picture`)
    known.set(src, size)
    return size
}

export function readSize(head) {
    if (head.toString("latin1", 8, 12) === "WEBP") {
        const kind = head.toString("latin1", 12, 16)
        if (kind === "VP8X") return [head.readUIntLE(24, 3) + 1, head.readUIntLE(27, 3) + 1]
        if (kind === "VP8 ") return [head.readUInt16LE(26) & 0x3fff, head.readUInt16LE(28) & 0x3fff]
        if (kind === "VP8L") {
            const bits = head.readUInt32LE(21)
            return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1]
        }
    }
    const box = head.indexOf("ispe", 0, "latin1")
    return box > 0 && head.toString("latin1", 4, 8) === "ftyp"
        ? [head.readUInt32BE(box + 8), head.readUInt32BE(box + 12)]
        : undefined
}

/** The largest width and height a picture may get on the page */
export const limitOf = (src) => sizeOf(src).map((side) => Math.floor(side / SHARPNESS))

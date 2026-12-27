import { cutText } from "@neonflux/contracts/common"
import { isGameRegion, type GameStore } from "@neonflux/contracts/feeds"
import { feedRequest, feedRefusal, record, type FeedConnection, type FeedItem, type FeedRead } from "./feedRead.ts"

// The community catalog supplies candidate Steam app IDs only. All user-facing content,
// license decisions and deadlines come from the requested regional storefront.
const MAX_OFFERS = 50
const country = (key: string) => key.slice(-2).toUpperCase()
const objects = (value: unknown) => (Array.isArray(value) ? value.map(record).filter((x) => x !== undefined) : [])
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "")
const date = (v: unknown) => (typeof v === "string" && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(v) ? Date.parse(v) : NaN)
const positive = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0
const validEnd = (end: number, now: number) => Number.isSafeInteger(end) && end > now && end <= now + 366 * 86400000
function price(value: unknown) {
    const formatted = text(value)
    return formatted.length <= 32 && /[1-9]/.test(formatted) && !/[<>@\n]/.test(formatted) ? { price: formatted } : {}
}

export function epicPromotions(body: unknown, now: number): FeedRead {
    const rows = record(record(record(record(body)?.data)?.Catalog)?.searchStore)?.elements
    if (!Array.isArray(rows) || !rows.every((x) => typeof record(x)?.title === "string"))
        return { kind: "shape-change" }
    if (!rows.length) return { kind: "items", items: [], blank: true }
    const items: FeedItem[] = []
    for (const entry of objects(rows)) {
        const labels = objects(entry.categories).map((row) => row.path)
        const total = record(record(entry.price)?.totalPrice)
        const title = text(entry.title)
        const gameId = text(entry.id)
        if (
            !title ||
            !gameId ||
            entry.status !== "ACTIVE" ||
            !labels.includes("games") ||
            !labels.includes("freegames") ||
            labels.some((v) => typeof v === "string" && /add.?ons?|dlc|demo|trial/i.test(v)) ||
            /^(?:mystery game|coming soon)/i.test(title) ||
            total?.discountPrice !== 0
        )
            continue
        const maps = [...objects(entry.offerMappings), ...objects(record(entry.catalogNs)?.mappings)]
        const slug = [
            ...maps.filter((row) => row.pageType === "productHome").map((row) => text(row.pageSlug)),
            text(entry.productSlug).replace(/\/home$/, ""),
        ].find((x) => /^[a-z0-9][a-z0-9_-]{0,180}$/i.test(x))
        if (!slug) continue
        const window = objects(record(entry.promotions)?.promotionalOffers)
            .flatMap((group) => objects(group.promotionalOffers))
            .find(
                (p) =>
                    record(p.discountSetting)?.discountPercentage === 0 &&
                    date(p.startDate) <= now &&
                    validEnd(date(p.endDate), now),
            )
        if (!window) continue
        const start = date(window.startDate)
        // A new start identifies a repeat giveaway even if the title or deadline changes
        const hash = slugKey(slug)
        const id = "e" + hash + start.toString(36)
        if (items.some((i) => i.id === id)) continue
        const image = objects(entry.keyImages).find(
            (i) => i.type === "OfferImageWide" || i.type === "DieselStoreFrontWide",
        )?.url
        items.push({
            id,
            publishedAt: start,
            posted: true,
            text: cutText(title, 200),
            url: "https://store.epicgames.com/p/" + slug,
            ...(typeof image === "string" && /^https:\/\/cdn[0-9]*\.epicgames\.com\//.test(image) && image.length < 1800
                ? { image }
                : {}),
            game: {
                kind: "keep",
                end: date(window.endDate),
                ...(Number(total.originalPrice) > 0 ? price(record(total.fmtPrice)?.originalPrice) : {}),
            },
        })
        if (items.length >= MAX_OFFERS) break
    }
    return { kind: "items", items }
}

// A bounded, deterministic identifier for store paths in the publisher's 30-character item field
function slugKey(slug: string) {
    let h = 14695981039346656037n
    for (const char of slug) h = BigInt.asUintN(64, (h ^ BigInt(char.charCodeAt(0))) * 1099511628211n)
    return h.toString(36)
}

export function steamCandidates(body: unknown, now: number): number[] | null {
    const source = record(body)
    if (!Array.isArray(source?.offers) || !Array.isArray(source.trials)) return null
    const updated = date(source.updatedAt)
    if (!Number.isFinite(updated) || updated < now - 86400000 || updated > now + 5 * 60000) return null
    const ids = new Set<number>()
    for (const row of objects([...source.offers, ...source.trials])) {
        if (row.store !== "steam") continue
        const match = /^https:\/\/store\.steampowered\.com\/app\/([1-9]\d{0,9})(?:[/?#]|$)/.exec(text(row.claimUrl))
        if (match) ids.add(Number(match[1]))
        if (ids.size >= MAX_OFFERS) break
    }
    return [...ids]
}

export function steamPromotions(body: unknown, requested: readonly number[], now: number): FeedRead {
    const rows = record(record(body)?.response)?.store_items
    if (!Array.isArray(rows) || !rows.length) return { kind: "shape-change" }
    const items: FeedItem[] = []
    for (const app of objects(rows)) {
        const id = app.appid
        if (
            !positive(id) ||
            !requested.includes(id) ||
            app.visible !== true ||
            app.success !== 1 ||
            app.item_type !== 0 ||
            (app.type !== 0 && app.type !== 4) ||
            !text(app.name)
        )
            continue
        const offers = objects([app.best_purchase_option, ...objects(app.purchase_options)])
        const keep = offers.find(
            (o) =>
                o.is_free_to_keep === true &&
                o.final_price_in_cents === "0" &&
                positive(o.packageid) &&
                positive(o.free_to_keep_ends) &&
                validEnd(o.free_to_keep_ends * 1000, now),
        )
        const weekend = record(app.free_weekend)
        const start = weekend?.start_time
        const until = weekend?.end_time
        if (
            !keep &&
            (app.type !== 0 ||
                !positive(start) ||
                start * 1000 > now ||
                !positive(until) ||
                !validEnd(until * 1000, now))
        )
            continue
        const kind = keep ? (app.type === 4 ? "dlc" : "keep") : "trial"
        const key = keep ? "s" + id + "p" + String(keep.packageid) : "s" + id + "t" + String(start)
        if (items.some((i) => i.id === key) || key.length > 30) continue
        const header = text(record(app.assets)?.header)
        const image =
            "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/" +
            id +
            "/" +
            (/^(?:[a-f0-9]{40}\/)?header\.jpg$/.test(header) ? header : "header.jpg")
        items.push({
            id: key,
            publishedAt: keep ? now : Number(start) * 1000,
            posted: true,
            text: cutText(text(app.name), 200),
            url: "https://store.steampowered.com/app/" + id + "/",
            image,
            game: {
                kind,
                end: Number(keep?.free_to_keep_ends ?? until) * 1000,
                ...price(keep?.formatted_original_price),
            },
        })
    }
    return { kind: "items", items }
}

/** The sections of GOG's home page that give a game away. Null when the answer is not that page */
export function gogGiveaways(body: unknown): string[] | null {
    const sections = record(body)?.sections
    if (!Array.isArray(sections) || !sections.length) return null
    return objects(sections)
        .filter((row) => row.sectionType === "GIVEAWAY_SECTION")
        .map((row) => text(row.sectionId))
        .filter((id) => /^[0-9a-f-]{36}$/.test(id))
        .slice(0, 3)
}
export function gogPromotion(body: unknown, sectionId: string, now: number): FeedItem | "ended" | undefined {
    const properties = record(record(body)?.properties),
        product = record(properties?.product),
        end = date(properties?.endDate),
        id = text(product?.id),
        title = text(product?.title)
    if (!product || !Number.isFinite(end) || !/^[1-9]\d{0,14}$/.test(id) || !title) return undefined
    if (!validEnd(end, now)) return "ended"
    const image = product.coverHorizontal
    return {
        // GOG names no start, so its section tells a repeat giveaway of the same game apart
        id: "g" + id + "x" + slugKey(sectionId),
        publishedAt: now,
        posted: true,
        text: cutText(title, 200),
        // The game's own page shows its price. Only the home page gives it away
        url: "https://www.gog.com/#giveaway",
        ...(typeof image === "string" && /^https:\/\/images\.gog(?:-statics)?\.com\//.test(image) && image.length < 1800
            ? { image }
            : {}),
        game: { kind: product.productType === "dlc" ? "dlc" : "keep", end, ...price(record(product.price)?.base) },
    }
}

export function gameStoreConnection(store: GameStore): FeedConnection {
    return {
        async resolve() {
            return { kind: "missing" }
        },
        async read({ accountId, activeGameIds = [] }) {
            if (!isGameRegion(accountId)) return { kind: "shape-change" }
            const region = country(accountId)
            if (store === "epic") {
                const answer = await feedRequest(
                    "https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=en-US&country=" +
                        region +
                        "&allowCountries=" +
                        region,
                )
                return answer?.status === 200 ? epicPromotions(answer.body, Date.now()) : feedRefusal(answer)
            }
            if (store === "gog") {
                const page = "https://sections.gog.com/v1/pages/2f",
                    query = `?countryCode=${region}&locale=en-US&currencyCode=${region === "DE" ? "EUR" : "USD"}`
                const home = await feedRequest(page + query)
                if (home?.status !== 200) return feedRefusal(home)
                const sections = gogGiveaways(home.body)
                if (!sections) return { kind: "shape-change" }
                const items: FeedItem[] = []
                for (const id of sections) {
                    const answer = await feedRequest(`${page}/sections/${id}${query}`)
                    if (answer?.status !== 200) return feedRefusal(answer)
                    const offer = gogPromotion(answer.body, id, Date.now())
                    if (!offer) return { kind: "shape-change" }
                    if (offer !== "ended") items.push(offer)
                }
                return { kind: "items", items }
            }
            const candidates = await feedRequest("https://www.freesteamgames.now/api/offers")
            if (candidates?.status !== 200) return feedRefusal(candidates)
            const discovered = steamCandidates(candidates.body, Date.now())
            if (!discovered) return { kind: "shape-change" }
            // Recheck previously announced apps even if discovery temporarily drops them.
            const active = activeGameIds.map((key) => Number(/^s([0-9]+)[pt]/.exec(key)?.[1])).filter(positive)
            const ids = [...new Set([...active, ...discovered])].slice(0, MAX_OFFERS)
            if (!ids.length) return { kind: "items", items: [] }
            const input = {
                ids: ids.map((appid) => ({ appid })),
                context: { language: "english", country_code: region },
                data_request: { include_assets: true, include_all_purchase_options: true },
            }
            const answer = await feedRequest(
                "https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=" +
                    encodeURIComponent(JSON.stringify(input)),
            )
            return answer?.status === 200 ? steamPromotions(answer.body, ids, Date.now()) : feedRefusal(answer)
        },
    }
}

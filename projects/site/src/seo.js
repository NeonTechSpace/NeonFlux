import { homeDescription } from "./features.js"

// The facts shared by every page's head, and the structured data search engines read
export const siteName = "NeonFlux"
export const siteUrl = "https://neonflux.neontechspace.com"

export const shareImage = {
    path: "/og-image.png",
    width: 1280,
    height: 640,
    alt: "NeonFlux, an open-source Fluxer bot for moderation, automod, roles, tickets, levels and voice",
}

const absolute = (path) => new URL(path, siteUrl).href

export const organization = {
    "@type": "Organization",
    "@id": `${siteUrl}/#organization`,
    name: "NeonTechSpace",
    url: `${siteUrl}/`,
    logo: {
        "@type": "ImageObject",
        url: absolute("/icon-512.png"),
        width: 512,
        height: 512,
    },
    sameAs: [
        "https://github.com/NeonTechSpace",
        "https://www.npmjs.com/org/neontechspace",
        "https://fluxerly.neontechspace.com/",
    ],
}

const website = {
    "@type": "WebSite",
    "@id": `${siteUrl}/#website`,
    url: `${siteUrl}/`,
    name: siteName,
    alternateName: ["NeonFlux Bot", "NeonFlux Fluxer Bot"],
    description: homeDescription,
    image: absolute(shareImage.path),
    inLanguage: "en",
    publisher: { "@id": organization["@id"] },
}

const software = {
    "@type": ["SoftwareApplication", "SoftwareSourceCode"],
    "@id": `${siteUrl}/#software`,
    name: siteName,
    alternateName: ["NeonFlux Bot", "NeonFlux Fluxer Bot"],
    description: homeDescription,
    url: `${siteUrl}/`,
    image: absolute(shareImage.path),
    applicationCategory: "CommunicationApplication",
    operatingSystem: "Cross-platform",
    runtimePlatform: "Node.js",
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    codeRepository: "https://github.com/NeonTechSpace/NeonFlux",
    sameAs: ["https://github.com/NeonTechSpace/NeonFlux"],
    programmingLanguage: "TypeScript",
    keywords: [
        "Fluxer",
        "Fluxer bot",
        "NeonFlux",
        "open-source Fluxer bot",
        "moderation bot",
        "self-hosted bot",
        "TypeScript",
        "Convex",
    ],
    license: "https://www.apache.org/licenses/LICENSE-2.0",
    author: { "@id": organization["@id"] },
    publisher: { "@id": organization["@id"] },
}

const sharedNodes = [website, software, organization]
const sharedById = new Map(sharedNodes.map((node) => [node["@id"], node]))

function collectIdRefs(value, refs) {
    if (Array.isArray(value)) {
        for (const item of value) collectIdRefs(item, refs)
        return
    }
    if (!value || typeof value !== "object") return
    const keys = Object.keys(value)
    if (keys.length === 1 && keys[0] === "@id" && typeof value["@id"] === "string") {
        refs.add(value["@id"])
        return
    }
    for (const nested of Object.values(value)) collectIdRefs(nested, refs)
}

/** Flattens nested graph arrays, deduplicates nodes by @id and appends any referenced shared site entities */
export function normalizeGraph(graph) {
    const flat = (Array.isArray(graph) ? graph : [graph]).flat(Infinity).filter(Boolean)
    const seenIds = new Set()
    const nodes = []
    for (const node of flat) {
        const id = typeof node === "object" && typeof node["@id"] === "string" ? node["@id"] : undefined
        if (id) {
            if (seenIds.has(id)) continue
            seenIds.add(id)
        }
        nodes.push(node)
    }
    let added = true
    while (added) {
        added = false
        const refs = new Set()
        for (const node of nodes) collectIdRefs(node, refs)
        for (const ref of refs) {
            if (seenIds.has(ref)) continue
            const shared = sharedById.get(ref)
            if (!shared) continue
            seenIds.add(ref)
            nodes.push(shared)
            added = true
        }
    }
    return nodes
}

/** Structured FAQPage node for pages that present direct question-and-answer lists */
export function faqGraph(items) {
    const clean = items
        .map((item) => ({ question: item.question.trim(), answer: item.answer.trim() }))
        .filter((item) => item.question && item.answer)
    if (!clean.length) return undefined
    return {
        "@type": "FAQPage",
        mainEntity: clean.map((item) => ({
            "@type": "Question",
            name: item.question,
            acceptedAnswer: {
                "@type": "Answer",
                text: item.answer,
            },
        })),
    }
}

export const homeGraph = [...sharedNodes]

/** The trail above a page, as a list of its name and address from the homepage down */
export const pageGraph = (trail) => [
    {
        "@type": "BreadcrumbList",
        itemListElement: trail.map((step, index) => ({
            "@type": "ListItem",
            position: index + 1,
            name: step.name,
            item: absolute(step.path),
        })),
    },
]

/** Structured CollectionPage node and shared site entities for the docs overview page */
export function docsIndexGraph({ title, description, path = "/docs/" }) {
    const url = absolute(path)
    return [
        {
            "@type": "CollectionPage",
            "@id": `${url}#collection`,
            name: title,
            description,
            url,
            inLanguage: "en",
            isPartOf: { "@id": website["@id"] },
            about: { "@id": software["@id"] },
        },
        ...sharedNodes,
    ]
}

/** Structured TechArticle node and shared site entities for docs pages */
export function techArticleGraph({ title, description, path, datePublished, dateModified }) {
    const url = absolute(path)
    return [
        {
            "@type": "TechArticle",
            headline: title,
            description,
            url,
            mainEntityOfPage: { "@type": "WebPage", "@id": url },
            image: absolute(shareImage.path),
            inLanguage: "en",
            ...(datePublished ? { datePublished } : {}),
            ...(dateModified ? { dateModified } : {}),
            isPartOf: { "@id": website["@id"] },
            about: { "@id": software["@id"] },
            author: { "@id": organization["@id"] },
            publisher: { "@id": organization["@id"] },
        },
        ...sharedNodes,
    ]
}

/** Structured WebPage, BreadcrumbList and shared site entities for a feature page */
export function featurePageGraph({ name, title, description, path }) {
    const webPage = {
        "@type": "WebPage",
        name: title,
        description,
        url: absolute(path),
        image: absolute(shareImage.path),
        inLanguage: "en",
        isPartOf: { "@id": website["@id"] },
        about: { "@id": software["@id"] },
    }
    return [
        webPage,
        ...pageGraph([
            { name: "Home", path: "/" },
            { name: name ?? title, path },
        ]),
        ...sharedNodes,
    ]
}

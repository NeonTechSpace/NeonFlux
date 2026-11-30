import { homeDescription, homeFaqs } from "./features.js"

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
    url: "https://github.com/NeonTechSpace",
    logo: absolute("/icon-512.png"),
    sameAs: ["https://github.com/NeonTechSpace", "https://www.npmjs.com/org/neontechspace"],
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

const homeFaqNode = faqGraph(homeFaqs)

export const homeGraph = [website, software, organization, ...(homeFaqNode ? [homeFaqNode] : [])]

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

/** Structured CollectionPage node for the docs overview page */
export function docsIndexGraph({ title, description, path = "/docs/" }) {
    return [
        {
            "@type": "CollectionPage",
            "@id": `${siteUrl}/docs/#collection`,
            name: title,
            description,
            url: absolute(path),
            inLanguage: "en",
            isPartOf: { "@id": website["@id"] },
            about: { "@id": software["@id"] },
        },
    ]
}

/** Structured TechArticle node for docs pages */
export function techArticleGraph({ title, description, path }) {
    return {
        "@type": "TechArticle",
        headline: title,
        description,
        url: absolute(path),
        mainEntityOfPage: absolute(path),
        image: absolute(shareImage.path),
        inLanguage: "en",
        isPartOf: { "@id": website["@id"] },
        about: { "@id": software["@id"] },
        author: { "@id": organization["@id"] },
        publisher: { "@id": organization["@id"] },
    }
}

/** Structured WebPage and BreadcrumbList nodes for a feature page */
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
            { name: siteName, path: "/" },
            { name: name ?? title, path },
        ]),
    ]
}

// Every docs version the site serves, each with its own folder under content/docs/.
// A Stable release joins with an entry such as { folder: "1000.0.0", channel: "stable" } and a copy of the docs in that folder
export const versions = [
    { folder: "1000.3.0", channel: "stable" },
    { folder: "1000.2.0", channel: "stable" },
    { folder: "1000.1.0", channel: "stable" },
    { folder: "1000.0.0", channel: "stable" },
    { folder: "nightly", channel: "nightly" },
]

const stableVersionPattern = /^([1-9]\d{3,})\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

/** Parses a strict Epoch SemVer stable folder such as "1000.0.0", rejecting pre-1000 or v-prefixed folders */
export function parseStableVersion(folder) {
    if (typeof folder !== "string") {
        throw new Error(`Invalid stable docs version folder: ${String(folder)}`)
    }
    const match = stableVersionPattern.exec(folder)
    if (!match) {
        throw new Error(
            `Invalid stable docs version folder "${folder}". Expected an Epoch SemVer version such as "1000.0.0"`,
        )
    }
    return [Number(match[1]), Number(match[2]), Number(match[3])]
}

/**
 * Where each version lives. The newest Stable has /docs/, and with no Stable yet Nightly has it. Nightly otherwise stays
 * at /docs/nightly/, and older Stable versions at their own number. Each keeps its own address working as `alias`
 */
export function docsTargets(list = versions) {
    const stable = list
        .filter((entry) => entry.channel === "stable")
        .map((entry) => ({ entry, parts: parseStableVersion(entry.folder) }))
        .toSorted((a, b) => b.parts[0] - a.parts[0] || b.parts[1] - a.parts[1] || b.parts[2] - a.parts[2])
        .map(({ entry }) => entry)
    const nightly = list.filter((entry) => entry.channel === "nightly")
    return [...stable, ...nightly].map((entry, index) => {
        const isDefault = index === 0
        const own = `/docs/${entry.folder}/`
        const newest = entry.channel === "stable" && entry === stable[0]
        const label = entry.channel === "nightly" ? "Nightly" : newest ? `Stable (${entry.folder})` : entry.folder
        return { ...entry, label, isDefault, base: isDefault ? "/docs/" : own, alias: isDefault ? own : undefined }
    })
}

/** Whether a version's installation overview has the planner. An older version's has not, since the planner installs the newest one */
export const hasInstallPlan = (target) => target.isDefault || target.channel === "nightly"

/** A page's address in a version, from its path inside the version's folder such as "features/moderation" or "index" */
export const pageHref = (target, slug) => (slug === "index" ? target.base : `${target.base}${slug}/`)

/** The same page in another version, or that version's first page when the other version lacks it */
export function versionLinks(targets, slugsByFolder, current, slug) {
    return targets.map((target) => ({
        label: target.label,
        current: target.folder === current.folder,
        isDefault: target.isDefault,
        href: pageHref(target, slugsByFolder.get(target.folder)?.has(slug) ? slug : "index"),
    }))
}

/** The sidebar of a version, from its meta.json and page titles. A page missing from either side fails the build */
export function buildNav(meta, pages, folder) {
    const listed = new Set()
    const sections = meta.sections.map((section) => ({
        ...section,
        groups: section.groups.map((group) => ({
            ...group,
            pages: group.pages.map((slug) => {
                const page = pages.get(slug)
                if (!page) throw new Error(`${folder}/meta.json lists ${slug}, which has no page`)
                if (listed.has(slug)) throw new Error(`${folder}/meta.json lists ${slug} twice`)
                listed.add(slug)
                return { slug, title: page.navTitle ?? page.title }
            }),
        })),
    }))
    for (const slug of pages.keys())
        if (slug !== "index" && !listed.has(slug)) throw new Error(`${folder}/${slug}.md is missing from meta.json`)
    return sections
}

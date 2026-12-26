// Reads what GitHub's container registry holds of the two NeonFlux images
import { createHash } from "node:crypto"

export const packages = ["neonflux-bot", "neonflux-dashboard"]
export const imageOf = (name) => `ghcr.io/neontechspace/${name}`

const manifestTypes = [
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.docker.distribution.manifest.v2+json",
].join(", ")

/** Reads manifests by tag or digest. Both images are public, so it works without a token too */
export function createRegistry({ actor = "x-access-token", token, request = fetch } = {}) {
    const access = new Map()
    const login = async (name) => {
        const response = await request(
            `https://ghcr.io/token?service=ghcr.io&scope=repository:neontechspace/${name}:pull`,
            {
                headers: token ? { Authorization: `Basic ${Buffer.from(`${actor}:${token}`).toString("base64")}` } : {},
                signal: AbortSignal.timeout(20_000),
            },
        )
        if (!response.ok) throw new Error(`The container registry refused to open ${name}: HTTP ${response.status}`)
        return (await response.json()).token
    }
    return {
        /** The digest and content behind a tag or digest, or undefined when the registry has none */
        async manifest(name, reference) {
            if (!access.has(name)) access.set(name, login(name))
            const response = await request(`https://ghcr.io/v2/neontechspace/${name}/manifests/${reference}`, {
                headers: { Authorization: `Bearer ${await access.get(name)}`, Accept: manifestTypes },
                signal: AbortSignal.timeout(20_000),
            })
            if (response.status === 404) return undefined
            if (!response.ok)
                throw new Error(`The container registry did not return ${name} ${reference}: HTTP ${response.status}`)
            const text = await response.text()
            return { digest: `sha256:${createHash("sha256").update(text).digest("hex")}`, content: JSON.parse(text) }
        },
    }
}

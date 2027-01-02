// The docs search is the only code by others that the website sends to browsers. Its license stands beside its scripts, where no
// page links to it. A script with another library in it stops the build, since that library's license belongs there too
import { copyFile, mkdir } from "node:fs/promises"

const searchLicense = new URL("../node_modules/pagefind/LICENSE/LICENSE", import.meta.url)

export function refuseLibraries(bundle) {
    for (const { type, modules = {} } of Object.values(bundle)) {
        if (type !== "chunk") continue
        for (const [id, { renderedLength }] of Object.entries(modules)) {
            const [, name] =
                /[\\/]node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)[\\/](?!.*[\\/]node_modules[\\/])/.exec(id) ?? []
            if (name && renderedLength > 0)
                throw new Error(`${name} reaches browsers without its license, add that in src/licenses.mjs`)
        }
    }
}

export default function licenses() {
    return {
        name: "neonflux-licenses",
        hooks: {
            "astro:config:setup": ({ updateConfig }) =>
                updateConfig({
                    vite: {
                        plugins: [
                            {
                                name: "neonflux-licenses",
                                applyToEnvironment: ({ name }) => name === "client",
                                generateBundle: (_, bundle) => refuseLibraries(bundle),
                            },
                        ],
                    },
                }),
            "astro:build:done": async ({ dir }) => {
                await mkdir(new URL("pagefind/", dir), { recursive: true })
                await copyFile(searchLicense, new URL("pagefind/LICENSE.txt", dir))
            },
        },
    }
}

import { unified } from "@astrojs/markdown-remark"
import { defineConfig } from "astro/config"
import licenses from "./src/licenses.mjs"
import searchFiles from "./src/search-files.mjs"
import remarkChat from "./src/docs/remark-chat.mjs"
import remarkCommands from "./src/docs/remark-commands.mjs"
import remarkEntries from "./src/docs/remark-entries.mjs"
import remarkLinks from "./src/docs/remark-links.mjs"
import remarkWays from "./src/docs/remark-ways.mjs"
import rehypeTables from "./src/docs/rehype-tables.mjs"
import rehypeBreaks from "./src/docs/breaks.mjs"
import { codeLineIndent, collapseLongCode, remarkLongCode } from "./src/docs/long-code.mjs"
import theme from "./src/docs/theme.json" with { type: "json" }

export default defineConfig({
    site: "https://neonflux.neontechspace.com",
    output: "static",
    trailingSlash: "always",
    integrations: [searchFiles(), licenses()],
    compressHTML: true,
    markdown: {
        processor: unified({
            remarkPlugins: [remarkLinks, remarkChat, remarkLongCode, remarkCommands, remarkEntries, remarkWays],
            rehypePlugins: [rehypeTables, rehypeBreaks],
            smartypants: false,
        }),
        shikiConfig: { theme, transformers: [codeLineIndent, collapseLongCode] },
    },
    // The docs route's name would otherwise put "..." into its stylesheet's file name, which some hosts refuse
    vite: { build: { rollupOptions: { output: { assetFileNames: "_astro/[hash][extname]" } } } },
})

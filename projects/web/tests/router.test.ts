import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { test } from "node:test"

// The route tree imports the stylesheet's address, which only Vite can resolve, so the test reads an empty one
registerHooks({
    load: (url, context, next) =>
        new URL(url).pathname.endsWith(".css")
            ? { format: "module", source: 'export default ""', shortCircuit: true }
            : next(url, context),
})
const { createMemoryHistory, isNotFound } = await import("@tanstack/react-router")
const { getRouter } = await import("../src/router.tsx")
const { Route: RootRoute } = await import("../src/routes/__root.tsx")

interface ServerLoadOutcome {
    type: "redirect" | "render"
    status?: number
    redirect?: Response & { options?: { href?: string } }
}

async function loadPath(path: string) {
    const router = getRouter()
    router.update({
        ...router.options,
        history: createMemoryHistory({ initialEntries: [path] }),
    })
    await router.load()
    return {
        router,
        serverResult: (router as unknown as { _serverResult?: ServerLoadOutcome })._serverResult,
    }
}

test("The router uses clean server and section paths, keeps 64-bit server IDs exact and avoids query strings", async () => {
    const id = "1546006414139338753"
    const { router, serverResult } = await loadPath(`/servers/${id}/general`)
    assert.equal(serverResult?.type, "render")
    assert.equal(serverResult?.status, 200)
    assert.equal(router.state.location.pathname, `/servers/${id}/general`)
    assert.equal(router.state.location.searchStr, "")
    const leaf = router.state.matches.at(-1)
    assert.equal(leaf?.routeId, "/_dashboard/servers/$serverId/$section")
    assert.deepEqual({ ...leaf?.params }, { serverId: id, section: "general" })
    const sectionLink = router.buildLocation({
        to: "/servers/$serverId/$section",
        params: { serverId: id, section: "logs" },
    })
    assert.equal(sectionLink.href, `/servers/${id}/logs`)
    const serverLink = router.buildLocation({ to: "/servers/$serverId", params: { serverId: id } })
    assert.equal(serverLink.href, `/servers/${id}`)
    const singleSection = await loadPath("/logs")
    assert.equal(singleSection.serverResult?.type, "render")
    assert.equal(singleSection.serverResult?.status, 200)
    assert.equal(singleSection.router.state.location.pathname, "/logs")
    assert.equal(singleSection.router.state.matches.at(-1)?.routeId, "/_dashboard/$section")
})

test("Legacy query-parameter dashboard links and overview aliases redirect cleanly to path routes", async () => {
    const id = "1546006414139338753"
    for (const [input, expected] of [
        [`/?server=${id}&section=general`, `/servers/${id}/general`],
        [`/?server=${id}`, `/servers/${id}`],
        ["/?section=voice", "/voice"],
        ["/?section=overview", "/"],
        ["/?section=overview&authError=denied", "/?authError=denied"],
        [`/?server=${id}&authError=unavailable`, `/servers/${id}?authError=unavailable`],
        [`/servers/${id}/overview`, `/servers/${id}`],
        [`/servers/${id}/overview?authError=configuration`, `/servers/${id}?authError=configuration`],
        ["/overview", "/"],
        ["/overview?authError=unavailable", "/?authError=unavailable"],
        ["/servers", "/"],
    ] as const) {
        const { serverResult } = await loadPath(input)
        assert.equal(serverResult?.type, "redirect", `Expected redirect for ${input}`)
        assert.equal(serverResult?.redirect?.headers.get("location") ?? serverResult?.redirect?.options?.href, expected)
    }
    const authError = await loadPath("/?authError=configuration")
    assert.equal(authError.serverResult?.type, "render")
    assert.equal(authError.serverResult?.status, 200)
    assert.equal(authError.router.state.location.pathname, "/")
    assert.equal(authError.router.state.location.searchStr, "?authError=configuration")
    assert.equal(authError.router.state.matches.at(-1)?.routeId, "/_dashboard/")
})

test("Dashboard and verification routes keep valid authError values and drop invalid or empty ones", async () => {
    const id = "1546006414139338753"
    const token = "a".repeat(32)
    for (const [path, expectedError] of [
        ["/logs?authError=unavailable", "unavailable"],
        [`/servers/${id}?authError=denied`, "denied"],
        [`/servers/${id}/general?authError=configuration`, "configuration"],
        [`/verify?token=${token}&authError=unavailable`, "unavailable"],
    ] as const) {
        const { router, serverResult } = await loadPath(path)
        assert.equal(serverResult?.type, "render", path)
        assert.equal(serverResult?.status, 200, path)
        const leaf = router.state.matches.at(-1)
        assert.equal((leaf?.search as { authError?: unknown }).authError, expectedError, path)
    }
    for (const [path, expected] of [
        ["/?authError=", "/"],
        ["/?authError=garbage", "/"],
        ["/logs?authError=garbage", "/logs"],
        [`/servers/${id}?authError=`, `/servers/${id}`],
        [`/servers/${id}/general?authError=bogus`, `/servers/${id}/general`],
        [`/verify?token=${token}&authError=bogus`, `/verify?token=${token}`],
    ] as const) {
        const { serverResult } = await loadPath(path)
        assert.equal(serverResult?.type, "redirect", path)
        assert.equal(
            serverResult?.redirect?.headers.get("location") ?? serverResult?.redirect?.options?.href,
            expected,
            path,
        )
    }
})

test("Unknown dashboard paths trigger root not-found instead of mounting a broken route", async () => {
    for (const path of ["/not-a-section", "/servers/not-an-id", "/servers/0123", "/servers/123/not-a-section"]) {
        const { router, serverResult } = await loadPath(path)
        assert.equal(serverResult?.type, "render")
        assert.equal(serverResult?.status, 404, `Expected 404 for ${path}`)
        assert.equal(
            router.state.matches.some((match) => isNotFound(match.error)),
            true,
            `Expected not-found match error for ${path}`,
        )
    }
})

test("Root route head links avoid unsolicited Cloudflare preconnects and emit meta robots noindex, nofollow", () => {
    const head = RootRoute.options.head?.({} as never) as
        | {
              links?: Array<{ rel?: string; href?: string }>
              meta?: Array<{ name?: string; content?: string }>
          }
        | undefined
    const links = head?.links ?? []
    assert.equal(
        links.some((link) => typeof link.href === "string" && link.href.includes("challenges.cloudflare.com")),
        false,
    )
    assert.equal(
        links.some((link) => link.rel === "preconnect" && link.href === "https://fluxerusercontent.com"),
        true,
    )
    assert.equal(
        (head?.meta ?? []).some((entry) => entry.name === "robots" && entry.content === "noindex, nofollow"),
        true,
        "Root dashboard route head must emit meta robots noindex, nofollow",
    )
})

test("Dashboard layout and verify route loaders degrade cleanly to unknown outside a Start HTTP request and avoid client reloads", async () => {
    const id = "1546006414139338753"
    const { router, serverResult } = await loadPath(`/servers/${id}/general`)
    assert.equal(serverResult?.type, "render")
    assert.equal(serverResult?.status, 200)
    const layout = router.state.matches.find((match) => match.routeId === "/_dashboard")
    assert.ok(layout)
    assert.deepEqual(layout.loaderData, { status: "unknown" })

    const token = "a".repeat(32)
    const verify = await loadPath(`/verify?token=${token}`)
    assert.equal(verify.serverResult?.type, "render")
    assert.equal(verify.serverResult?.status, 200)
    const verifyMatch = verify.router.state.matches.find((match) => match.routeId === "/verify")
    assert.ok(verifyMatch)
    assert.deepEqual(verifyMatch.loaderData, { status: "unknown" })
})

test("Only scripts that the page wrote itself get the secret that lets them run", async () => {
    const { startInstance } = await import("../src/start.ts")
    const options = (await startInstance.getOptions()) as unknown as {
        requestMiddleware: Array<{ options: { server: (input: unknown) => Promise<{ response: Response }> } }>
    }
    const answer = async () => {
        let secret: string | undefined
        const { response } = await options.requestMiddleware.at(-1)!.options.server({
            request: new Request("http://localhost:3000/"),
            next: async ({ context }: { context: { scriptNonce: string } }) => {
                secret = context.scriptNonce
                return {
                    response: new Response(`<script nonce="${secret}">own()</script><script>slippedIn()</script>`, {
                        headers: { "content-type": "text/html" },
                    }),
                }
            },
        })
        assert.ok(secret)
        assert.ok(response.headers.get("content-security-policy")!.includes(`'nonce-${secret}'`))
        assert.match(await response.text(), /<script>slippedIn/)
        return secret
    }
    assert.notEqual(await answer(), await answer())
})

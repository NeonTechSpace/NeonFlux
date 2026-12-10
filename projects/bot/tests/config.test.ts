import assert from "node:assert/strict"
import { inspect } from "node:util"
import test from "node:test"
import { Effect, Redacted } from "effect"
import { readConfig } from "../src/config.ts"

const token = "synthetic-neonflux-test-token"
const serverId = "123456789012345678"

test("optional normal presence status validates bounded text without exposing supplied values", async () => {
    const config = await Effect.runPromise(
        readConfig({
            FLUXER_BOT_TOKEN: token,
            NEONFLUX_SERVER_ID: serverId,
            NEONFLUX_CUSTOM_STATUS: "  Ready for commands  ",
        }),
    )
    assert.equal(config.customStatus, "Ready for commands")
    for (const value of ["x".repeat(129), "private\u202evalue", "private\u000cvalue"]) {
        await assert.rejects(
            Effect.runPromise(
                readConfig({ FLUXER_BOT_TOKEN: token, NEONFLUX_SERVER_ID: serverId, NEONFLUX_CUSTOM_STATUS: value }),
            ),
            (error: unknown) => {
                assert.match(String(error), /NEONFLUX_CUSTOM_STATUS/)
                assert.equal(String(error).includes(value), false)
                return true
            },
        )
    }
})

test("configuration keeps the token redacted and the server ID as a string", async () => {
    const config = await Effect.runPromise(
        readConfig({
            FLUXER_BOT_TOKEN: ` ${token} `,
            NEONFLUX_SERVER_ID: ` ${serverId} `,
        }),
    )

    assert.equal(config.serverId, serverId)
    assert.equal(config.backend, undefined)
    assert.equal(Redacted.value(config.token), token)
    assert.ok(!inspect(config).includes(token))
    assert.ok(!JSON.stringify(config).includes(token))
})

test("backend configuration reads the deployment URL and redacts the backend secret", async () => {
    const secret = "synthetic-neonflux-backend-secret-for-tests"
    for (const [environment, url] of [
        [{ CONVEX_URL: "https://synthetic-test.convex.cloud" }, "https://synthetic-test.convex.cloud"],
        [{ CONVEX_URL: "https://backend.synthetic.example" }, "https://backend.synthetic.example"],
        [{ CONVEX_URL: "http://127.0.0.1:3210" }, "http://127.0.0.1:3210"],
        [{ CONVEX_URL: "http://localhost:3210" }, "http://localhost:3210"],
        [{ CONVEX_URL: "http://[::1]:3210" }, "http://[::1]:3210"],
    ] as const) {
        const config = await Effect.runPromise(
            readConfig({
                FLUXER_BOT_TOKEN: token,
                ...environment,
                NEONFLUX_BOT_API_SECRET: secret,
            }),
        )
        assert.equal(config.backend?.url, url)
        assert.equal(Redacted.value(config.backend!.secret), secret)
        assert.ok(!inspect(config).includes(secret))
        assert.ok(!JSON.stringify(config).includes(secret))
    }
})

test("partial or invalid backend configuration fails without exposing supplied credentials", async () => {
    const secret = "synthetic-neonflux-backend-secret-for-tests"
    for (const [environment, backendSecret] of [
        [{}, secret],
        [{ CONVEX_URL: "https://synthetic-test.convex.cloud" }, undefined],
        [{ CONVEX_URL: "https://synthetic-test.convex.cloud" }, "short"],
        [{ CONVEX_URL: "not a URL" }, secret],
        [{ CONVEX_URL: "http://synthetic-test.convex.cloud" }, secret],
        [{ CONVEX_URL: "https://user:password@synthetic-test.convex.cloud" }, secret],
        [{ CONVEX_URL: "https://synthetic-test.convex.cloud/path" }, secret],
        [{ CONVEX_URL: "https://synthetic-test.convex.cloud?key=secret" }, secret],
        [{ CONVEX_URL: "https://synthetic-test.convex.cloud#fragment" }, secret],
        // The HTTP Actions URL is not a deployment URL
        [{ CONVEX_URL: "https://synthetic-test.convex.site" }, secret],
    ] as const) {
        await assert.rejects(
            Effect.runPromise(
                readConfig({
                    FLUXER_BOT_TOKEN: token,
                    NEONFLUX_SERVER_ID: serverId,
                    ...environment,
                    NEONFLUX_BOT_API_SECRET: backendSecret,
                }),
            ),
            (error: unknown) => {
                assert.match(String(error), /Set (CONVEX_URL|NEONFLUX_BOT_API_SECRET)/)
                assert.ok(!String(error).includes(secret))
                assert.ok(!String(error).includes("password"))
                return true
            },
        )
    }
})

test("missing or blank tokens fail with an actionable configuration error", async () => {
    for (const value of [undefined, "", "   "]) {
        await assert.rejects(
            Effect.runPromise(readConfig({ FLUXER_BOT_TOKEN: value, NEONFLUX_SERVER_ID: serverId })),
            /Set FLUXER_BOT_TOKEN/,
        )
    }
})

test("invalid server IDs fail without including supplied values", async () => {
    for (const value of ["0", "-1", "01", "1.5", "9223372036854775808", token]) {
        await assert.rejects(
            Effect.runPromise(readConfig({ FLUXER_BOT_TOKEN: token, NEONFLUX_SERVER_ID: value })),
            (error: unknown) => {
                assert.match(String(error), /Set NEONFLUX_SERVER_ID/)
                assert.ok(!String(error).includes(token))
                return true
            },
        )
    }
})

test("multi mode requires the backend that registers its servers and refuses a server ID", async () => {
    await assert.rejects(
        Effect.runPromise(readConfig({ FLUXER_BOT_TOKEN: token, NEONFLUX_SERVER_MODE: "multi" })),
        /Multi mode registers servers through the backend/,
    )
    await assert.rejects(
        Effect.runPromise(
            readConfig({ FLUXER_BOT_TOKEN: token, NEONFLUX_SERVER_MODE: "multi", NEONFLUX_SERVER_ID: serverId }),
        ),
        /Remove NEONFLUX_SERVER_ID in multi mode/,
    )
})

test("with a backend, scope variables in the bot environment are refused unread and their values never printed", async () => {
    const backend = {
        CONVEX_URL: "https://synthetic-test.convex.cloud",
        NEONFLUX_BOT_API_SECRET: "synthetic-neonflux-backend-secret-for-tests",
    }
    const rule =
        "from the bot environment. With a backend, the server mode and server ID are set only in the Convex deployment"
    for (const [environment, names] of [
        [{ NEONFLUX_SERVER_ID: serverId }, "NEONFLUX_SERVER_ID"],
        [{ NEONFLUX_SERVER_MODE: "multi" }, "NEONFLUX_SERVER_MODE"],
        [
            { NEONFLUX_SERVER_MODE: "single", NEONFLUX_SERVER_ID: serverId },
            "NEONFLUX_SERVER_MODE and NEONFLUX_SERVER_ID",
        ],
        // An invalid value gets the same refusal, not a hint to fix it
        [{ NEONFLUX_SERVER_ID: "01" }, "NEONFLUX_SERVER_ID"],
        [{ NEONFLUX_SERVER_MODE: "synthetic-mode" }, "NEONFLUX_SERVER_MODE"],
    ] as const) {
        await assert.rejects(
            Effect.runPromise(readConfig({ FLUXER_BOT_TOKEN: token, ...environment, ...backend })),
            (error: unknown) => {
                assert.equal((error as { message?: unknown }).message, `Remove ${names} ${rule}`)
                for (const value of [...Object.values(environment), backend.NEONFLUX_BOT_API_SECRET, token])
                    assert.equal(String(error).includes(value), false)
                return true
            },
        )
    }
})

test("the server scope comes from the backend unless the bot runs without one, and blank scope lines count as unset", async () => {
    const backend = {
        CONVEX_URL: "https://synthetic-test.convex.cloud",
        NEONFLUX_BOT_API_SECRET: "synthetic-neonflux-backend-secret-for-tests",
    }
    const config = await Effect.runPromise(
        readConfig({ FLUXER_BOT_TOKEN: token, NEONFLUX_SERVER_ID: "", NEONFLUX_SERVER_MODE: " ", ...backend }),
    )
    assert.equal(config.scope, undefined)
    assert.equal(config.serverId, undefined)
    for (const value of [undefined, ""]) {
        await assert.rejects(
            Effect.runPromise(readConfig({ FLUXER_BOT_TOKEN: token, NEONFLUX_SERVER_ID: value })),
            /Set CONVEX_URL and NEONFLUX_BOT_API_SECRET.*Without a backend, set NEONFLUX_SERVER_ID/,
        )
    }
})

test("a backend secret with surrounding space is refused, because the backend derives its key from the exact text", async () => {
    const secret = "synthetic-neonflux-backend-secret-for-tests"
    for (const padded of [` ${secret}`, `${secret} `]) {
        await assert.rejects(
            Effect.runPromise(
                readConfig({
                    FLUXER_BOT_TOKEN: token,
                    CONVEX_URL: "https://synthetic-test.convex.cloud",
                    NEONFLUX_BOT_API_SECRET: padded,
                }),
            ),
            (error: unknown) => {
                assert.match(String(error), /NEONFLUX_BOT_API_SECRET.*without surrounding spaces/)
                assert.ok(!String(error).includes(secret))
                return true
            },
        )
    }
})

test("optional cache snapshot directory trims normal paths, treats blanks as unset and refuses control characters", async () => {
    const trimmed = await Effect.runPromise(
        readConfig({
            FLUXER_BOT_TOKEN: token,
            NEONFLUX_SERVER_ID: serverId,
            NEONFLUX_CACHE_SNAPSHOT_DIR: "  /var/cache/neonflux-snapshots  ",
        }),
    )
    assert.equal(trimmed.cacheSnapshotDir, "/var/cache/neonflux-snapshots")

    for (const blank of [undefined, "", "   "]) {
        const config = await Effect.runPromise(
            readConfig({
                FLUXER_BOT_TOKEN: token,
                NEONFLUX_SERVER_ID: serverId,
                NEONFLUX_CACHE_SNAPSHOT_DIR: blank,
            }),
        )
        assert.equal(config.cacheSnapshotDir, undefined)
        assert.equal("cacheSnapshotDir" in config, false)
    }

    for (const bad of [
        "/tmp/private\0dir",
        "/tmp/private\ndir",
        "/tmp/private\rdir",
        "/tmp/private\tdir",
        "/tmp/private\x1fdir",
        "/tmp/private\x7fdir",
        "/tmp/private\u202edir",
        "\n",
    ]) {
        await assert.rejects(
            Effect.runPromise(
                readConfig({
                    FLUXER_BOT_TOKEN: token,
                    NEONFLUX_SERVER_ID: serverId,
                    NEONFLUX_CACHE_SNAPSHOT_DIR: bad,
                }),
            ),
            (error: unknown) => {
                assert.match(String(error), /NEONFLUX_CACHE_SNAPSHOT_DIR/)
                assert.equal(String(error).includes("private"), false)
                return true
            },
        )
    }
})

test("optional health probe port accepts 0 through 65535, treats blanks as unset and refuses invalid values without leaking them", async () => {
    for (const [raw, expected] of [
        ["0", 0],
        ["  8080  ", 8080],
        ["65535", 65535],
    ] as const) {
        const config = await Effect.runPromise(
            readConfig({ FLUXER_BOT_TOKEN: token, NEONFLUX_SERVER_ID: serverId, NEONFLUX_HEALTH_PORT: raw }),
        )
        assert.equal(config.healthPort, expected)
    }
    for (const blank of [undefined, "", "   "]) {
        const config = await Effect.runPromise(
            readConfig({ FLUXER_BOT_TOKEN: token, NEONFLUX_SERVER_ID: serverId, NEONFLUX_HEALTH_PORT: blank }),
        )
        assert.equal(config.healthPort, undefined)
        assert.equal("healthPort" in config, false)
    }
    for (const bad of ["-1", "65536", "99999", "80.5", "secret-port"]) {
        await assert.rejects(
            Effect.runPromise(
                readConfig({ FLUXER_BOT_TOKEN: token, NEONFLUX_SERVER_ID: serverId, NEONFLUX_HEALTH_PORT: bad }),
            ),
            (error: unknown) => {
                assert.match(String(error), /NEONFLUX_HEALTH_PORT/)
                assert.equal(String(error).includes("secret-port"), false)
                return true
            },
        )
    }
})

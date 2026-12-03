import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const botDir = fileURLToPath(new URL("..", import.meta.url))
const cli = fileURLToPath(new URL("../node_modules/@neontechspace/fluxerly/dist/cli.js", import.meta.url))

// Strips bot credentials and backend settings so the test proves the simulator needs none of them
const offlineEnv = Object.fromEntries(
    Object.entries(process.env).filter(
        ([name]) => name !== "FLUXER_BOT_TOKEN" && name !== "CONVEX_URL" && !name.startsWith("NEONFLUX_"),
    ),
)

test("importing simulate-bot exports a bot definition without registering process listeners", async () => {
    const before = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")]
    const loaded = await import("../scripts/simulate-bot.ts")

    assert.equal(typeof loaded.bot, "object")
    assert.notEqual(loaded.bot, null)
    assert.equal(typeof loaded.bot.setup, "function")
    assert.equal(typeof loaded.bot.events?.messageCreate, "object")
    assert.deepEqual([process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")], before)
})

test("fluxerly simulate runs simulate-bot offline from a script, resets cleanly and exports a node:test regression", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "neonflux-simulate-"))
    const scriptFile = join(tempDir, "session.txt")
    const exportFile = join(tempDir, "session.test.ts")
    try {
        writeFileSync(
            scriptFile,
            [
                "!ping",
                "!help basics",
                "!setup tickets",
                "!health",
                "!recovery",
                "!afk Lunch",
                "I am back",
                "!prefix ?",
                "?ping",
                ":persona member",
                "?prefix !",
                ":persona owner",
                ":reset",
                "!ping",
                "!prefix",
                ":quit",
                "",
            ].join("\n"),
            "utf8",
        )

        const result = spawnSync(
            process.execPath,
            [cli, "simulate", "scripts/simulate-bot.ts", "--script", scriptFile, "--export", exportFile],
            {
                cwd: botDir,
                env: offlineEnv,
                encoding: "utf8",
                timeout: 20_000,
            },
        )

        assert.ifError(result.error)
        assert.equal(result.status, 0, result.stderr || result.stdout)
        assert.match(result.stdout, /effect mode, persona: owner, guild: Fixture Guild/)
        assert.match(result.stdout, /bot \[\d+\]: Pong!/)
        assert.match(result.stdout, /\*\*Basics commands\*\*/)
        assert.match(result.stdout, /\*\*Tickets\*\*/)
        assert.match(result.stdout, /\*\*Health check\*\*/)
        assert.match(result.stdout, /\*\*Connection:\*\* OK/)
        assert.match(result.stdout, /\*\*Permissions:\*\* OK/)
        assert.match(result.stdout, /\*\*Recovery inbox\*\*/)
        assert.match(result.stdout, /You are now AFK\. Send a message to clear your status/)
        assert.match(result.stdout, /Welcome back! Your AFK status has been cleared/)
        assert.match(result.stdout, /Prefix changed to \?/)
        assert.match(result.stdout, /Only the server owner or members with Manage community can change the prefix/)
        assert.match(result.stdout, /Reset world, bot state and recorded session steps/)
        assert.match(result.stdout, /Current prefix: !/)
        assert.doesNotMatch(result.stdout, /\[failure\]/)

        const exported = readFileSync(exportFile, "utf8")
        assert.match(exported, /import \{ createTestBot \} from "@neontechspace\/fluxerly\/effect\/testing"/)
        assert.match(exported, /import \{ bot \} from ".*simulate-bot\.ts"/)
        assert.match(exported, /world: true/)
        assert.match(exported, /testBot\.say\("!ping", \{ persona: "owner" \}\)/)
        assert.match(exported, /\["Pong!"\]/)
        assert.match(exported, /testBot\.say\("!prefix", \{ persona: "owner" \}\)/)
        assert.match(exported, /\["Current prefix: !"\]/)
        assert.match(exported, /assert\.deepEqual\(testBot\.failures\(\), \[\]\)/)
    } finally {
        rmSync(tempDir, { recursive: true, force: true })
    }
})

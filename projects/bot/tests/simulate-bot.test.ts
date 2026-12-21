import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const botDir = fileURLToPath(new URL("..", import.meta.url))
const cli = fileURLToPath(new URL("../node_modules/@neontechspace/fluxerly/dist/cli.js", import.meta.url))

// Strips bot credentials and backend settings so the test proves the simulator needs none of them
const offlineEnv = Object.fromEntries(
    Object.entries(process.env).filter(
        ([name]) =>
            name !== "NODE_TEST_CONTEXT" &&
            name !== "FLUXER_BOT_TOKEN" &&
            name !== "CONVEX_URL" &&
            !name.startsWith("NEONFLUX_"),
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
    // Run the exported file outside the checkout with the same dependencies as the bot
    try {
        symlinkSync(join(botDir, "node_modules"), join(tempDir, "node_modules"), "junction")
        const session: [string, RegExp?][] = [
            ["!ping", /^Pong!$/],
            ["!help basics", /!ping/],
            ["!setup tickets", /!ticket module on/],
            ["!health", /Connection.*OK.*Permissions.*OK/s],
            ["!recovery", /Recovery inbox/],
            ["!afk Lunch", /now AFK/],
            ["I am back", /AFK status has been cleared/],
            ["!prefix ?", /Prefix changed to \?/],
            ["?ping", /^Pong!$/],
            [":persona member"],
            ["?prefix !", /Manage community/],
            ["?ping", /^Pong!$/],
            [":persona owner"],
            [":reset"],
            ["!ping", /^Pong!$/],
            ["!prefix", /Current prefix: !/],
            [":quit"],
        ]
        writeFileSync(scriptFile, session.map(([command]) => command).join("\n") + "\n")

        const run = (args: string[]) => {
            const result = spawnSync(process.execPath, args, {
                cwd: botDir,
                env: offlineEnv,
                encoding: "utf8",
                timeout: 20_000,
            })
            assert.ifError(result.error)
            assert.equal(result.status, 0, result.stderr || result.stdout)
            return result.stdout
        }
        const report: {
            ok: boolean
            mode: string
            permissions: { enforced: boolean }
            summary: { capabilityViolations: number }
            steps: { delivered: { content: string }[] }[]
        } = JSON.parse(
            run([
                cli,
                "simulate",
                "scripts/simulate-bot.ts",
                "--strict",
                "--json",
                "--script",
                scriptFile,
                "--export",
                exportFile,
            ]),
        )
        assert.equal(report.ok, true)
        assert.equal(report.mode, "effect")
        assert.equal(report.permissions.enforced, true)
        assert.equal(report.summary.capabilityViolations, 0)
        assert.equal(report.steps.length, session.length)
        for (const [index, [command, expected]] of session.entries()) {
            const { delivered } = report.steps[index]!
            assert.equal(delivered.length, expected ? 1 : 0, command)
            if (expected) assert.match(delivered[0]!.content, expected, command)
        }

        const replay = run(["--test", "--test-reporter=tap", exportFile])
        assert.match(replay, /^# pass 1$/m)
    } finally {
        rmSync(tempDir, { recursive: true, force: true })
    }
})

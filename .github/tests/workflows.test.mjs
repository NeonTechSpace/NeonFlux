import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { test } from "node:test"

const require = createRequire(new URL("../../projects/package.json", import.meta.url))
const { parse } = require("yaml")

const workflowsDir = new URL("../workflows/", import.meta.url)
const workflowFiles = readdirSync(workflowsDir)
    .filter((file) => file.endsWith(".yml") || file.endsWith(".yaml"))
    .sort()

const workflows = new Map(workflowFiles.map((file) => [file, parse(readFileSync(new URL(file, workflowsDir), "utf8"))]))

const shaPin = /^[^/]+\/[^@]+@[0-9a-f]{40}$/

test("Every workflow uses read-only top-level permissions, pinned action SHAs and safe checkout and shell rules", () => {
    assert.ok(workflowFiles.length >= 4, `Expected at least 4 workflows, found ${workflowFiles.join(", ")}`)

    for (const [file, workflow] of workflows) {
        assert.deepEqual(
            workflow.permissions,
            { contents: "read" },
            `${file} must restrict top-level permissions to contents: read`,
        )

        const triggers = workflow.on ?? {}
        assert.equal("workflow_run" in triggers, false, `${file} must not use workflow_run`)
        if ("pull_request_target" in triggers) {
            assert.equal(file, "contributions.yml", `Only contributions.yml may use pull_request_target, found ${file}`)
        }

        const jobs = workflow.jobs ?? {}
        for (const [jobId, job] of Object.entries(jobs)) {
            assert.notEqual(job.secrets, "inherit", `${file}:${jobId} must not inherit all secrets`)
            assert.ok(typeof job["timeout-minutes"] === "number", `${file}:${jobId} must set timeout-minutes`)

            for (const step of job.steps ?? []) {
                if (typeof step.uses === "string" && !step.uses.startsWith("./")) {
                    assert.match(step.uses, shaPin, `${file}:${jobId} action ${step.uses} must be pinned to a 40-char SHA`)
                }
                if (typeof step.uses === "string" && step.uses.startsWith("actions/checkout@")) {
                    assert.equal(
                        step.with?.["persist-credentials"],
                        false,
                        `${file}:${jobId} checkout must set persist-credentials: false`,
                    )
                }
                if (typeof step.run === "string") {
                    assert.equal(
                        step.run.includes("${{"),
                        false,
                        `${file}:${jobId} run step must pass expressions through env instead of inline \${{ }}`,
                    )
                }
            }
        }
    }
})

test("ci.yml aggregator job waits for every other job with if: always()", () => {
    const ci = workflows.get("ci.yml")
    assert.ok(ci, "ci.yml must exist")
    const otherJobs = Object.keys(ci.jobs).filter((name) => name !== "ci").sort()
    const aggregator = ci.jobs.ci
    assert.ok(aggregator, "ci.yml must define aggregator job ci")
    assert.equal(aggregator.if, "always()")
    assert.deepEqual([...aggregator.needs].sort(), otherJobs)
})

test("contributions.yml enforces trusted default-branch callback invariants", () => {
    const wf = workflows.get("contributions.yml")
    assert.ok(wf, "contributions.yml must exist")
    assert.equal(wf["cache-mode"], "none")
    assert.equal(wf.concurrency?.group, "contribution-permissions")
    assert.equal(wf.concurrency?.["cancel-in-progress"], false)
    assert.equal(wf.concurrency?.queue, "max")
    assert.equal(wf.on?.workflow_dispatch?.inputs?.dry_run?.default, true)

    const job = wf.jobs?.permissions
    assert.ok(job, "contributions.yml must define permissions job")
    assert.deepEqual(job.permissions, {
        actions: "write",
        contents: "write",
        issues: "write",
        "pull-requests": "write",
    })
    const checkout = job.steps.find((step) => step.uses?.startsWith("actions/checkout@"))
    assert.equal(checkout?.with?.ref, "${{ github.event.repository.default_branch }}")
    const pnpmSetup = job.steps.find((step) => step.uses?.startsWith("pnpm/setup@"))
    assert.equal(pnpmSetup?.with?.install, false)
    assert.equal(pnpmSetup?.with?.cache, false)

    const runSteps = job.steps.filter((step) => typeof step.run === "string")
    assert.equal(runSteps.length, 1)
    assert.equal(runSteps[0].run.trim(), "node .github/scripts/contributions.mjs")
    assert.equal(runSteps[0].env?.GH_TOKEN, "${{ github.token }}")
})

test("images.yml keeps PR verification unprivileged and gates GHCR publishing inside environment image", () => {
    const wf = workflows.get("images.yml")
    assert.ok(wf, "images.yml must exist")

    const verify = wf.jobs?.verify
    assert.ok(verify, "images.yml must define verify job")
    assert.equal(verify.if, "github.event_name == 'pull_request'")
    assert.equal(verify.environment, undefined)
    assert.deepEqual(verify.permissions, { contents: "read" })
    for (const step of verify.steps ?? []) {
        if (step.uses?.startsWith("docker/build-push-action@")) {
            assert.equal(step.with?.push, false)
        }
    }

    const publish = wf.jobs?.publish
    assert.ok(publish, "images.yml must define publish job")
    assert.equal(publish.if, "github.event_name == 'workflow_dispatch'")
    assert.equal(publish.environment, "image")
    assert.deepEqual(publish.permissions, {
        contents: "read",
        packages: "write",
        "id-token": "write",
        attestations: "write",
    })
    for (const step of publish.steps ?? []) {
        if (step.uses?.startsWith("docker/build-push-action@")) {
            assert.equal(String(step.with?.["cache-from"] ?? "").includes("type=gha"), false)
            assert.equal(String(step.with?.["cache-to"] ?? "").includes("type=gha"), false)
        }
    }
})

test("site.yml deploys projects/site independently with full git history for sitemap dates", () => {
    const wf = workflows.get("site.yml")
    assert.ok(wf, "site.yml must exist")
    assert.deepEqual(Object.keys(wf.on ?? {}), ["workflow_dispatch"])

    const deploy = wf.jobs?.deploy
    assert.ok(deploy, "site.yml must define deploy job")
    assert.equal(deploy.environment?.name, "website")
    assert.equal(deploy.permissions, undefined)
    const checkout = deploy.steps.find((step) => step.uses?.startsWith("actions/checkout@"))
    assert.equal(checkout?.with?.["fetch-depth"], 0)
    const pnpmSetup = deploy.steps.find((step) => step.uses?.startsWith("pnpm/setup@"))
    assert.equal(pnpmSetup?.with?.cache, false)
})

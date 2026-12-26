import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const require = createRequire(
  new URL("../../projects/package.json", import.meta.url),
);
const { parse } = require("yaml");

const workflowsDir = new URL("../workflows/", import.meta.url);
const workflowFiles = readdirSync(workflowsDir)
  .filter((file) => file.endsWith(".yml") || file.endsWith(".yaml"))
  .sort();

const workflows = new Map(
  workflowFiles.map((file) => [
    file,
    parse(readFileSync(new URL(file, workflowsDir), "utf8")),
  ]),
);

const shaPin = /^[^/]+\/[^@]+@[0-9a-f]{40}$/;

// The only jobs allowed to hold write scopes, and exactly which scopes they hold
const writers = {
  "contributions.yml/permissions": {
    actions: "write",
    contents: "write",
    issues: "write",
    "pull-requests": "write",
  },
  "images.yml/publish-bot-amd64": {
    packages: "write",
  },
  "images.yml/publish-bot-arm64": {
    packages: "write",
  },
  "images.yml/publish-bot": {
    packages: "write",
    "id-token": "write",
    attestations: "write",
  },
  "images.yml/publish-dashboard-amd64": {
    packages: "write",
  },
  "images.yml/publish-dashboard-arm64": {
    packages: "write",
  },
  "images.yml/publish-dashboard": {
    packages: "write",
    "id-token": "write",
    attestations: "write",
  },
  "images.yml/clean-up": {
    packages: "write",
  },
};

test("Workflows default to read-only permissions, grant writes only to reviewed jobs and pin all actions", () => {
  assert.ok(
    workflowFiles.length >= 4,
    `Expected at least 4 workflows, found ${workflowFiles.join(", ")}`,
  );

  const seenJobs = new Set();
  for (const [file, workflow] of workflows) {
    assert.deepEqual(
      workflow.permissions,
      { contents: "read" },
      `${file} must restrict top-level permissions to contents: read`,
    );

    const triggers = workflow.on ?? {};
    assert.equal(
      "workflow_run" in triggers,
      false,
      `${file} must not use workflow_run`,
    );
    if ("pull_request_target" in triggers) {
      assert.equal(
        file,
        "contributions.yml",
        `Only contributions.yml may use pull_request_target, found ${file}`,
      );
    }

    const jobs = workflow.jobs ?? {};
    for (const [jobId, job] of Object.entries(jobs)) {
      const key = `${file}/${jobId}`;
      seenJobs.add(key);

      const grantedWrites = Object.fromEntries(
        Object.entries(job.permissions ?? {}).filter(
          ([, level]) => level === "write",
        ),
      );
      assert.deepEqual(
        grantedWrites,
        writers[key] ?? {},
        `${key} write permissions must match allowlist`,
      );
      assert.notEqual(
        job.secrets,
        "inherit",
        `${file}:${jobId} must not inherit all secrets`,
      );
      assert.ok(
        typeof job["timeout-minutes"] === "number",
        `${file}:${jobId} must set timeout-minutes`,
      );

      for (const step of job.steps ?? []) {
        if (typeof step.uses === "string" && !step.uses.startsWith("./")) {
          assert.match(
            step.uses,
            shaPin,
            `${file}:${jobId} action ${step.uses} must be pinned to a 40-char SHA`,
          );
        }
        if (
          typeof step.uses === "string" &&
          step.uses.startsWith("actions/checkout@")
        ) {
          assert.equal(
            step.with?.["persist-credentials"],
            false,
            `${file}:${jobId} checkout must set persist-credentials: false`,
          );
        }
        if (typeof step.run === "string") {
          assert.equal(
            step.run.includes("${{"),
            false,
            `${file}:${jobId} run step must pass expressions through env instead of inline \${{ }}`,
          );
        }
      }
    }
  }

  for (const key of Object.keys(writers)) {
    assert.ok(
      seenJobs.has(key),
      `Write-permission allowlist entry ${key} does not match an existing workflow job`,
    );
  }
});

test("the whitespace check in ci.yml fails on a committed conflict marker", () => {
  const step = workflows
    .get("ci.yml")
    .jobs.preflight.steps.find(
      (item) => item.name === "Check whitespace and conflict markers",
    );
  const root = mkdtempSync(join(tmpdir(), "neonflux-whitespace-"));
  const run = (command, args) =>
    spawnSync(command, args, { cwd: root, encoding: "utf8" }).status;
  const commit = (text) => {
    writeFileSync(join(root, "guide.md"), text);
    run("git", ["add", "."]);
    const author = ["-c", "user.name=test", "-c", "user.email=test@invalid"];
    assert.equal(run("git", [...author, "commit", "-qm", "test"]), 0);
  };
  try {
    run("git", ["init", "-q"]);
    commit("A line\n");
    assert.equal(run("bash", ["-ec", step.run]), 0);
    commit("<<<<<<< ours\nA line\n=======\nAnother\n>>>>>>> theirs\n");
    assert.notEqual(run("bash", ["-ec", step.run]), 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ci.yml aggregator waits for every job and jobs use filtered installs with main-only cache saves", () => {
  const ci = workflows.get("ci.yml");
  assert.ok(ci, "ci.yml must exist");
  const otherJobs = Object.keys(ci.jobs)
    .filter((name) => name !== "ci")
    .sort();
  const aggregator = ci.jobs.ci;
  assert.ok(aggregator, "ci.yml must define aggregator job ci");
  // The main branch ruleset waits for this exact GitHub Actions check on every PR
  assert.equal(aggregator.name, "All CI checks");
  assert.equal(aggregator.if, "always()");
  assert.deepEqual([...aggregator.needs].sort(), otherJobs);
  assert.ok(
    aggregator.steps.some(
      (step) =>
        typeof step.run === "string" &&
        step.run.includes("GITHUB_STEP_SUMMARY"),
    ),
    "ci aggregator must write GITHUB_STEP_SUMMARY",
  );

  const preflightSetup = ci.jobs.preflight.steps.find((step) =>
    step.uses?.startsWith("pnpm/setup@"),
  );
  assert.equal(preflightSetup?.with?.install, true);
  assert.equal(preflightSetup?.with?.cache, true);
  assert.equal(
    preflightSetup?.with?.["save-cache"],
    "${{ github.ref == 'refs/heads/main' }}",
  );

  const expectedFilters = {
    "contracts-site":
      "pnpm install --frozen-lockfile --filter . --filter @neonflux/contracts... --filter @neonflux/site",
    web: "pnpm install --frozen-lockfile --filter @neonflux/web... --filter @neonflux/bot... --filter @neonflux/site",
    bot: "pnpm install --frozen-lockfile --filter . --filter @neonflux/bot...",
    backend:
      "pnpm install --frozen-lockfile --filter . --filter @neonflux/backend... --filter @neonflux/bot... --filter @neonflux/web",
  };
  for (const [jobId, installCmd] of Object.entries(expectedFilters)) {
    const steps = ci.jobs[jobId].steps;
    const setup = steps.find((step) => step.uses?.startsWith("pnpm/setup@"));
    assert.equal(
      setup?.with?.install,
      false,
      `${jobId} pnpm/setup must set install: false`,
    );
    assert.equal(
      setup?.with?.cache,
      true,
      `${jobId} pnpm/setup must restore pnpm store cache`,
    );
    assert.equal(
      setup?.with?.["save-cache"],
      false,
      `${jobId} pnpm/setup must not save partial pnpm store`,
    );
    assert.ok(
      steps.some(
        (step) =>
          typeof step.run === "string" && step.run.trim() === installCmd,
      ),
      `${jobId} must run ${installCmd}`,
    );
  }

  assert.equal(ci.jobs.backend.name, "Convex backend typecheck and tests");
  assert.equal(
    ci.jobs.backend.steps.some(
      (step) =>
        typeof step.run === "string" && step.run.includes("pnpm run evals"),
    ),
    false,
    "backend must not duplicate non-gating pnpm run evals",
  );

  for (const jobId of ["preflight", "web", "bot", "backend"]) {
    const steps = ci.jobs[jobId].steps;
    const restoreIdx = steps.findIndex((step) =>
      step.uses?.startsWith("actions/cache/restore@"),
    );
    const saveIdx = steps.findIndex((step) =>
      step.uses?.startsWith("actions/cache/save@"),
    );
    assert.ok(restoreIdx !== -1, `${jobId} must restore its build/test cache`);
    assert.ok(
      saveIdx > restoreIdx,
      `${jobId} must save its build/test cache after checks`,
    );
    const saveStep = steps[saveIdx];
    assert.match(
      saveStep.if ?? "",
      /github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/,
      `${jobId} cache save must only run on pushes to main`,
    );
    assert.match(
      saveStep.if ?? "",
      /cache-hit != 'true'/,
      `${jobId} cache save must guard against cache hit`,
    );
  }
});

test("contributions.yml enforces trusted default-branch callback invariants", () => {
  const wf = workflows.get("contributions.yml");
  assert.ok(wf, "contributions.yml must exist");
  assert.equal(wf["cache-mode"], "none");
  assert.equal(wf.concurrency?.group, "contribution-permissions");
  assert.equal(wf.concurrency?.["cancel-in-progress"], false);
  assert.equal(wf.concurrency?.queue, "max");
  assert.equal(wf.on?.workflow_dispatch?.inputs?.dry_run?.default, true);
  for (const action of ["opened", "edited", "reopened", "synchronize", "ready_for_review"]) {
    assert.ok(wf.on.pull_request_target.types.includes(action), `Missing PR permission check on ${action}`);
  }
  assert.ok(wf.on.issue_comment.types.includes("created"));
  for (const action of ["opened", "edited", "closed", "reopened"]) {
    assert.ok(wf.on.issues.types.includes(action), `Missing issue permission check on ${action}`);
  }

  const job = wf.jobs?.permissions;
  assert.ok(job, "contributions.yml must define permissions job");
  assert.deepEqual(job.permissions, {
    actions: "write",
    contents: "write",
    issues: "write",
    "pull-requests": "write",
  });
  const checkout = job.steps.find((step) =>
    step.uses?.startsWith("actions/checkout@"),
  );
  assert.equal(
    checkout?.with?.ref,
    "${{ github.event.repository.default_branch }}",
  );
  const pnpmSetup = job.steps.find((step) =>
    step.uses?.startsWith("pnpm/setup@"),
  );
  assert.deepEqual(
    job.steps.filter((step) => step.uses).map((step) => step.uses),
    [checkout.uses, pnpmSetup.uses],
  );
  assert.equal(pnpmSetup?.with?.install, false);
  assert.equal(pnpmSetup?.with?.cache, false);

  const runSteps = job.steps.filter((step) => typeof step.run === "string");
  assert.equal(runSteps.length, 1);
  assert.equal(
    runSteps[0].run.trim(),
    "node .github/scripts/contributions.mjs",
  );
  assert.equal(runSteps[0].env?.GH_TOKEN, "${{ github.token }}");
});

test("images.yml splits parallel PR verification, unprivileged planning and native split-arch GHCR publishing", () => {
  const wf = workflows.get("images.yml");
  assert.ok(wf, "images.yml must exist");
  assert.equal(
    wf.jobs?.verify,
    undefined,
    "images.yml should split verify into verify-bot and verify-dashboard",
  );
  assert.equal(
    wf.jobs?.publish,
    undefined,
    "images.yml should split publish into plan and per-target publish jobs",
  );

  for (const [jobId, job] of Object.entries(wf.jobs ?? {})) {
    assert.equal(
      (job.steps ?? []).some((step) =>
        step.uses?.startsWith("docker/setup-qemu-action@"),
      ),
      false,
      `${jobId} must not use docker/setup-qemu-action`,
    );
  }

  assert.deepEqual(wf.on.schedule, [
    { cron: "20 0,12 * * *", timezone: "Europe/Berlin" },
  ]);
  // Two publishing runs at once could move the nightly back or remove an image that is being released
  assert.deepEqual(wf.concurrency, {
    group:
      "${{ github.event_name == 'pull_request' && format('images-verify-{0}', github.run_id) || 'images-publish' }}",
    "cancel-in-progress": false,
  });

  for (const [jobId, image] of [
    ["verify-bot", "neonflux-bot"],
    ["verify-dashboard", "neonflux-dashboard"],
  ]) {
    const job = wf.jobs?.[jobId];
    assert.ok(job, `images.yml must define ${jobId} job`);
    assert.equal(job.if, "github.event_name == 'pull_request'");
    assert.equal(job.environment, undefined);
    assert.deepEqual(job.permissions, { contents: "read" });
    assert.deepEqual(job.concurrency, {
      group: `images-${jobId}-\${{ github.ref }}`,
      "cancel-in-progress": true,
    });
    const buildSteps = (job.steps ?? []).filter((step) =>
      step.uses?.startsWith("docker/build-push-action@"),
    );
    assert.equal(buildSteps.length, 1, `${jobId} must build exactly one image`);
    assert.equal(buildSteps[0].with?.push, false);
    assert.equal(buildSteps[0].with?.["no-cache-filters"], "runtime");
    // A pull request reads the cache of main and can never write to one that main reads
    assert.equal(
      buildSteps[0].with?.["cache-from"],
      `type=registry,ref=ghcr.io/neontechspace/${image}:buildcache-amd64`,
    );
    assert.equal(buildSteps[0].with?.["cache-to"], undefined);
  }

  const plan = wf.jobs?.plan;
  assert.ok(plan, "images.yml must define plan job");
  assert.equal(plan.if, "github.event_name != 'pull_request'");
  assert.equal(plan.environment, undefined);
  assert.deepEqual(plan.permissions, {
    contents: "read",
    actions: "read",
    packages: "read",
  });
  const planCheckout = plan.steps.find((step) =>
    step.uses?.startsWith("actions/checkout@"),
  );
  assert.equal(planCheckout?.with?.["fetch-depth"], 0);
  assert.deepEqual(Object.keys(plan.outputs ?? {}).sort(), [
    "bot_nightly",
    "bot_tags",
    "build_bot",
    "build_dashboard",
    "clean_up",
    "dashboard_nightly",
    "dashboard_tags",
    "oci_version",
    "publish_bot",
    "publish_dashboard",
  ]);

  for (const [target, imageName] of [
    ["bot", "ghcr.io/neontechspace/neonflux-bot"],
    ["dashboard", "ghcr.io/neontechspace/neonflux-dashboard"],
  ]) {
    for (const [arch, runner, platform] of [
      ["amd64", "ubuntu-latest", "linux/amd64"],
      ["arm64", "ubuntu-24.04-arm", "linux/arm64"],
    ]) {
      const jobId = `publish-${target}-${arch}`;
      const job = wf.jobs?.[jobId];
      assert.ok(job, `images.yml must define ${jobId} job`);
      assert.equal(job.needs, "plan");
      assert.equal(job.if, `needs.plan.outputs.build_${target} == 'true'`);
      assert.equal(job["runs-on"], runner);
      assert.equal(job.environment, "image");
      assert.deepEqual(job.concurrency, {
        group: `images-${jobId}`,
        "cancel-in-progress": false,
        queue: "max",
      });
      assert.deepEqual(job.permissions, {
        contents: "read",
        packages: "write",
      });
      assert.deepEqual(job.outputs, {
        digest: "${{ steps.build.outputs.digest }}",
      });
      const buildSteps = (job.steps ?? []).filter((step) =>
        step.uses?.startsWith("docker/build-push-action@"),
      );
      assert.equal(
        buildSteps.length,
        1,
        `${jobId} must build and push exactly one architecture digest`,
      );
      assert.equal(buildSteps[0].with?.platforms, platform);
      assert.equal(buildSteps[0].with?.["no-cache-filters"], "runtime");
      assert.equal(buildSteps[0].with?.push, undefined);
      assert.equal(
        buildSteps[0].with?.outputs,
        `type=image,name=${imageName},push-by-digest=true,name-canonical=true,push=true`,
      );
      assert.equal(
        String(buildSteps[0].with?.["cache-from"] ?? "").includes("type=gha"),
        false,
      );
      assert.equal(
        String(buildSteps[0].with?.["cache-to"] ?? "").includes("type=gha"),
        false,
      );
      assert.equal(
        buildSteps[0].with?.["cache-from"],
        `type=registry,ref=${imageName}:buildcache-${arch}`,
      );
      assert.equal(
        buildSteps[0].with?.["cache-to"],
        `type=registry,ref=${imageName}:buildcache-${arch},mode=max`,
      );
    }

    const mergeJobId = `publish-${target}`;
    const mergeJob = wf.jobs?.[mergeJobId];
    assert.ok(mergeJob, `images.yml must define ${mergeJobId} job`);
    assert.deepEqual(mergeJob.needs, [
      "plan",
      `publish-${target}-amd64`,
      `publish-${target}-arm64`,
    ]);
    // A Stable has no build jobs, so their skip must not skip this job
    assert.equal(
      mergeJob.if,
      `\${{ !cancelled() && !failure() && needs.plan.outputs.publish_${target} == 'true' }}`,
    );
    assert.equal(mergeJob["runs-on"], "ubuntu-latest");
    assert.equal(mergeJob.environment, "image");
    assert.deepEqual(mergeJob.concurrency, {
      group: `images-${mergeJobId}`,
      "cancel-in-progress": false,
      queue: "max",
    });
    assert.deepEqual(mergeJob.permissions, {
      contents: "read",
      packages: "write",
      "id-token": "write",
      attestations: "write",
    });
    const mergeBuildSteps = (mergeJob.steps ?? []).filter((step) =>
      step.uses?.startsWith("docker/build-push-action@"),
    );
    assert.equal(
      mergeBuildSteps.length,
      0,
      `${mergeJobId} must merge digests instead of building images`,
    );
    const mergeStep = (mergeJob.steps ?? []).find(
      (step) => step.id === "merge",
    );
    assert.ok(mergeStep, `${mergeJobId} must define merge step`);
    assert.equal(
      mergeStep.env?.AMD64_DIGEST,
      `\${{ needs.publish-${target}-amd64.outputs.digest }}`,
    );
    assert.equal(
      mergeStep.env?.ARM64_DIGEST,
      `\${{ needs.publish-${target}-arm64.outputs.digest }}`,
    );
    assert.equal(
      mergeStep.env?.NIGHTLY_DIGEST,
      `\${{ needs.plan.outputs.${target}_nightly }}`,
    );
    assert.ok(
      typeof mergeStep.run === "string" &&
        mergeStep.run.includes("docker buildx imagetools create"),
      `${mergeJobId} must merge manifests with docker buildx imagetools create`,
    );
    assert.ok(
      typeof mergeStep.run === "string" &&
        mergeStep.run.includes("docker buildx imagetools inspect"),
      `${mergeJobId} must inspect the merged manifest digest`,
    );
    const attestStep = (mergeJob.steps ?? []).find((step) =>
      step.uses?.startsWith("actions/attest-build-provenance@"),
    );
    assert.ok(attestStep, `${mergeJobId} must attest build provenance`);
    assert.equal(attestStep.with?.["subject-name"], imageName);
    assert.equal(
      attestStep.with?.["subject-digest"],
      "${{ steps.merge.outputs.digest }}",
    );
    assert.equal(attestStep.with?.["push-to-registry"], true);
  }

  const cleanUp = wf.jobs?.["clean-up"];
  assert.deepEqual(cleanUp?.needs, ["plan", "publish-bot", "publish-dashboard"]);
  for (const condition of [
    "needs.plan.outputs.clean_up == 'true'",
    "needs.publish-bot.result == 'success'",
    "needs.publish-dashboard.result == 'success'",
  ])
    assert.ok(
      cleanUp.if.includes(condition),
      `clean-up must wait for ${condition}`,
    );
});

test("site.yml deploys projects/site independently with no cache, filtered install and live readback", () => {
  const wf = workflows.get("site.yml");
  assert.ok(wf, "site.yml must exist");
  assert.deepEqual(Object.keys(wf.on ?? {}), ["workflow_dispatch"]);
  assert.equal(wf["cache-mode"], "none");
  assert.deepEqual(wf.concurrency, {
    group: "site-deploy",
    "cancel-in-progress": false,
    queue: "max",
  });

  const deploy = wf.jobs?.deploy;
  assert.ok(deploy, "site.yml must define deploy job");
  assert.equal(deploy.environment?.name, "website");
  assert.deepEqual(deploy.permissions, { contents: "read", actions: "read" });
  const checkout = deploy.steps.find((step) =>
    step.uses?.startsWith("actions/checkout@"),
  );
  assert.equal(checkout?.with?.ref, "${{ github.sha }}");
  assert.equal(deploy.if, "github.ref == 'refs/heads/main'");
  assert.equal(checkout?.with?.["fetch-depth"], 0);
  const pnpmSetup = deploy.steps.find((step) =>
    step.uses?.startsWith("pnpm/setup@"),
  );
  assert.equal(pnpmSetup?.with?.install, false);
  assert.equal(pnpmSetup?.with?.cache, false);
  assert.ok(
    deploy.steps.some(
      (step) =>
        typeof step.run === "string" &&
        step.run.trim() ===
          "pnpm install --frozen-lockfile --filter @neonflux/site",
    ),
    "site.yml must install only @neonflux/site dependencies",
  );

  const wranglerIdx = deploy.steps.findIndex((step) =>
    step.uses?.startsWith("cloudflare/wrangler-action@"),
  );
  const verifyIdx = deploy.steps.findIndex((step) => step.id === "verify");
  const indexNowIdx = deploy.steps.findIndex((step) => step.id === "indexnow");
  assert.ok(
    wranglerIdx !== -1,
    "site.yml must deploy via cloudflare/wrangler-action",
  );
  assert.equal(
    deploy.steps[wranglerIdx].with?.command,
    "deploy --name=${{ vars.CLOUDFLARE_WORKER || 'neonflux' }}",
  );
  assert.ok(
    verifyIdx > wranglerIdx && verifyIdx < indexNowIdx,
    "site.yml must verify live readback before IndexNow",
  );

  const snapshot = deploy.steps.find((step) =>
    step.uses?.startsWith("actions/upload-artifact@"),
  );
  assert.equal(snapshot?.if, "steps.indexnow.outcome == 'success'");
  assert.equal(snapshot?.with?.name, "indexnow-pages");

  const wranglerRaw = readFileSync(
    new URL("../../projects/site/wrangler.jsonc", import.meta.url),
    "utf8",
  );
  // Strip JSONC trailing commas so Prettier-formatted .jsonc parses cleanly with JSON.parse
  const wranglerConfig = JSON.parse(wranglerRaw.replace(/,(\s*[}\]])/g, "$1"));
  assert.equal(wranglerConfig.name, "neonflux");
  assert.equal(wranglerConfig.workers_dev, false);
  assert.equal(wranglerConfig.preview_urls, false);
  assert.deepEqual(wranglerConfig.assets, {
    directory: "./dist",
    html_handling: "force-trailing-slash",
    not_found_handling: "404-page",
  });
  assert.deepEqual(wranglerConfig.routes, [
    {
      pattern: "neonflux.neontechspace.com",
      custom_domain: true,
    },
  ]);
});

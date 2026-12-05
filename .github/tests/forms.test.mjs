import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import test from "node:test"
import { parseModels } from "../scripts/contributions.mjs"

// Reuse the workspace's pinned YAML parser without adding a tooling package
const { parse } = createRequire(new URL("../../projects/package.json", import.meta.url))("yaml")
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8")
const issueForms = [
    ".github/ISSUE_TEMPLATE/bug_report.yml",
    ".github/ISSUE_TEMPLATE/documentation.yml",
]
const discussionForms = [
    ".github/DISCUSSION_TEMPLATE/ideas.yml",
]
const forms = [
    ...issueForms,
    ...discussionForms,
]

test("published forms use supported inputs, unique fields, and existing label definitions", () => {
    const discoveredIssueForms = readdirSync(new URL("../ISSUE_TEMPLATE", import.meta.url))
        .filter((file) => file.endsWith(".yml") && file !== "config.yml")
        .map((file) => `.github/ISSUE_TEMPLATE/${file}`)
        .sort()
    assert.deepEqual(discoveredIssueForms, [...issueForms].sort(), "Every issue form must be covered by the form test suite")
    const labels = JSON.parse(read(".github/labels.json")).map((label) => label.name)
    for (const path of forms) {
        const form = parse(read(path))
        assert.ok(Array.isArray(form.body), `Body array required in ${path}`)
        if (issueForms.includes(path)) assert.ok(form.name && form.description, `Name and description required in ${path}`)
        else assert.ok(form.title, `Title required in ${path}`)
        assert.ok(form.labels.every((label) => labels.includes(label)), `Every label in ${path} must exist in labels.json`)
        const ids = new Set()
        for (const field of form.body) {
            assert.ok(["markdown", "checkboxes", "dropdown", "input", "textarea", "upload"].includes(field.type))
            assert.ok(field.attributes)
            if (field.type === "markdown") {
                assert.ok(field.attributes.value)
                continue
            }
            assert.ok(field.id && !ids.has(field.id), `Unique field required in ${path}`)
            ids.add(field.id)
            assert.ok(field.attributes.label)
            if (field.type === "dropdown" || field.type === "checkboxes") assert.ok(field.attributes.options.length)
        }
    }
})

test("issue forms require the agreed version scope first and allow optional uploads", () => {
    for (const path of issueForms) {
        const fields = parse(read(path)).body.filter((field) => field.type !== "markdown")
        assert.equal(fields[0].type, "checkboxes")
        const scope = fields[0].attributes.options[0]
        assert.equal(scope.required, true)
        assert.match(scope.label, /current major.*previous major.*any nightly/)
        const upload = fields.find((field) => field.type === "upload")
        assert.ok(upload, "Report evidence must have an upload field")
        assert.equal(upload.validations.required, false)
    }
})

test("issue forms and the PR template produce the section the model check reads", () => {
    const line = "- Model: example-model-1 | Harness: example-cli"
    for (const path of issueForms) {
        const field = parse(read(path)).body.find((entry) => entry.id === "models-used")
        assert.ok(field, `${path} must include the models-used field`)
        // GitHub cannot know vouch status, so the workflow enforces the field instead of the form
        assert.equal(field.validations.required, false)
        assert.equal(parseModels(`### ${field.attributes.label}\n\n${field.attributes.placeholder}`).error, "malformed")
        assert.equal(parseModels(`### ${field.attributes.label}\n\n${line}`).models.length, 1)
        assert.deepEqual(parseModels(`### ${field.attributes.label}\n\nNone`, { allowNone: true }), { models: [] })
    }
    const template = read(".github/pull_request_template.md")
    assert.equal(parseModels(template, { allowNone: false }).error, "malformed")
    const filled = template.replace("- Model: (model id) | Harness: (harness)", line)
    assert.notEqual(filled, template)
    assert.equal(parseModels(filled, { allowNone: false }).models.length, 1)
    const nonePr = template.replace("- Model: (model id) | Harness: (harness)", "None")
    assert.equal(parseModels(nonePr, { allowNone: false }).error, "none not allowed")
})

test("issue routing reserves feature ideas and usage questions for the planned categories", () => {
    const chooser = parse(read(".github/ISSUE_TEMPLATE/config.yml"))
    assert.equal(chooser.blank_issues_enabled, false)
    const destinations = chooser.contact_links.map((link) => link.url)
    assert.ok(destinations.includes("https://github.com/NeonTechSpace/NeonFlux/discussions/categories/ideas"))
    assert.ok(destinations.includes("https://github.com/NeonTechSpace/NeonFlux/discussions/categories/q-a"))
    assert.ok(destinations.includes("https://github.com/NeonTechSpace/NeonFlux/security/advisories/new"))
})

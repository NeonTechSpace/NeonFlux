# Contribution administration

This guide covers repository maintainers managing contribution access, operating
permission commands, and recovering failed checks. Contributor requirements live
in [Contributing](CONTRIBUTING.md)

## Access

Anyone can open an issue, PR or discussion. The workflow checks issues and PRs. Maintainers review discussions manually. The `enabled` field in
[the contribution policy](../.github/contribution-policy.json) turns it on. Setting it to `false` through review pauses it, so it
reads trusted configuration and exits without changing comments, labels, trust files, or PRs

General vouching needs public PR creation because the workflow checks submissions after they are created. Native
collaborator-only PR access would stop vouched contributors from submitting. Normal branch review and merge requirements
always apply

The [Ideas form](../.github/DISCUSSION_TEMPLATE/ideas.yml) matches the `ideas` Discussions category, and Q&A uses the normal discussion editor. Issue reporting uses the [bug report](../.github/ISSUE_TEMPLATE/bug_report.yml) and [documentation](../.github/ISSUE_TEMPLATE/documentation.yml) forms

## Permission commands

Post one command as the entire comment. The workflow accepts permission-changing
commands only from numeric GitHub identities in `maintainerIds`. Repository write
access, an association badge, and a permission label do not authorize commands

| Command | Where | Result |
| --- | --- | --- |
| `/vouch @username` | An issue or PR | Prepares a reviewed PR adding the numeric user ID to the general trust list |
| `/unvouch @username` | An issue or PR | Prepares a reviewed PR removing general trust |
| `/allow-pr @username` | The open issue being worked on | Records permission for that person on that issue, without a commit |
| `/revoke-pr @username` | The open issue | Removes that person's issue grant, without a commit |
| `/recheck` | An open PR | Refreshes eligibility and the model check from its current body, permission records, and model list |

General permission changes take effect only after their trust-list PR merges to
`main`. These commits use the configured maintainer identity. No command bypasses
review or merges its change automatically. The workflow explicitly dispatches
the CI workflow on the trust-change branch because token-authored PRs do not
trigger PR workflows. The
[general trust list](../.github/VOUCHED.json) records user IDs and display logins,
so renaming an account does not transfer permission to a different account

Issue-specific permission is stored in one workflow-authored record comment on
the issue. A grant names the contributor, issuer, and source command. The PR body
must include a standalone `Issue: #123` line for that same repository issue.
Full issue URLs and standalone `Fixes`, `Closes`, or `Resolves` references also
work. Quoted text, fenced code, hidden instructions, and cross-repository links
do not count

- Issue closure and trust changes: Closing an issue suspends its grants and causes open PRs to be checked again, while reopening restores those grants until explicitly revoked. Removing general trust does not remove separate issue grants
- Automatic reopening: Authors without write access cannot reopen a PR or issue that the workflow closed. When it is edited and the edited version passes, the workflow reopens it only when the latest closure came from the workflow with its explanation comment, so a maintainer's own closure is never undone. Other closed PRs are never reopened automatically
- Manual refresh: Posting `/recheck` refreshes an open PR

Permission permits submission, not feature scope or merging. Maintainers record
approved feature direction and scope separately, using `scope:approved` as a
visible summary of linked approval

## Labels

[Label definitions](../.github/labels.json) own names, descriptions, and colors.
Most labels are applied during maintainer triage. The permission workflow manages
`vouch:trusted`, `vouch:unvouched`, and `permission:issue` on PRs, and `pr:allowed`
on issues. These labels display permission records and never grant authority

The `help wanted` and `good first issue` labels identify suitable work. Implementation
still requires permission. The `needs-triage`, `needs-info`, and `confirmed` labels
describe review progress. The `out-of-scope`, `not-planned`, and `duplicate` labels
explain disposition. Release targeting belongs in milestones and exact version fields

The `keep-open` label is a maintainer override. While it is present, neither the
permission check nor the model check closes that PR or issue. It suits
contributions already being worked through with the author. To keep a closed
item open, reopen it and add the label

## Allowed models

The [contribution policy](../.github/contribution-policy.json) checks main models for contributors without general vouch status

- `allowedModels` covers PRs and issues. PRs require at least one main model, and every declared model must belong to this list
- `issueOnlyModels` adds models for issues only. Issues also accept `None` when no model was used

The check stops before making changes if a model ID, name or alias matches both lists

Each entry has an `id`, a display `name`, optional `aliases`,
and an optional `allowedUntil` date in `YYYY-MM-DD` form. A declared model
matches the `id`, the `name`, or an alias. Matching ignores case and treats
spaces, underscores, and hyphens alike

Change either list through a reviewed PR. When replacing a model, set
`allowedUntil` on the old entry instead of removing it at once, so open work
keeps passing until that date. Remove the entry after the date passes

The model check runs only on a PR or issue's own events, such as opening,
editing, pushing, reopening, or marking ready, on `/recheck`, and on a manual
run for one PR. Changing the list re-checks permission on open PRs as before but
never re-checks their models, so a list change cannot close existing work

## GitHub settings

- Keep PR creation open to everyone. Require one approval, resolved conversations, CodeQL and the `All CI checks` check from GitHub Actions on `main`. Dismiss stale approvals on new commits and allow squash merges only
- Scope the `Contribution events` Actions policy to `.github/workflows/contributions.yml` alone. Allow `pull_request_target`, `issues`, `issue_comment`, `push` and `workflow_dispatch` for that file. Keep the checkout on the trusted default branch and never run code from the PR
- If a PR run fails before any job starts, check the run annotations and the [GitHub event policy](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target#default-policy-for-pull_request_target). A successful manual run checks the script but does not exercise the PR trigger

## Checks and recovery

From [projects/](../projects/), run:

```sh
pnpm run check:contributions
```

This runs `node --test ../.github/tests/*.test.mjs` against the contribution policy, script, forms, and PR template

The [aggregate check](CONTRIBUTING.md#prepare-and-check) also runs these tests.
CI checks the contribution behavior and workflow syntax. The privileged workflow
uses trusted `main` code and reads PR metadata without executing contributor code

After installation on `main`, inspect current permissions without mutations:

```sh
gh workflow run contributions.yml --repo NeonTechSpace/NeonFlux --ref main -f dry_run=true
```

Add `-f pr_number=123` to inspect one PR. Dry runs report proposed permission labels
and closures without applying them. While `enabled` is `false`, the run verifies
configuration and reports the disabled state

A failed lookup, malformed trust list, malformed model list, or ambiguous issue
record fails the check rather than closing a PR or issue on an unresolved
decision. Workflow events are queued to serialize grant updates. If a run fails
after some writes, inspect the current issue record, labels, and PR before
rerunning the failed job. Retries use
the same trust-change branch and avoid duplicate permission-result comments

Local behavioral checks and a read-only workflow run do not prove rendered GitHub
forms or live command writes

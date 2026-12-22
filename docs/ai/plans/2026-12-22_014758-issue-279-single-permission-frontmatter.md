---
status: completed
created: 2026-12-22
task: 3/3
issue: 279
parent_issue: 226
depends_on: 2026-12-21_194700-issue-279-opencode-v2-validation-fixes.md
required_gates:
  architect_review: true
  memory_update: true
---

# Single V1 permission frontmatter for shared agents (Issue #279 follow-up)

**Goal:** Stop emitting the OpenCode V2 `permissions:` block in shared `.agents/agents/*.md` frontmatter so shared agents carry only the V1 `permission:` map, eliminating Kilo's provider-visible `options.permissions` leak while OpenCode 2.6.1 continues to resolve equivalent permissions through its legacy `permission:` translation.

**Architecture:** `renderAgentWithCentralPermissions` (`cli/src/lib/permissions.ts`) renders only the V1 `permission:` block derived from `base/permissions/agents.yml` and continues stripping any existing `permission:`/`permissions:` blocks for idempotency and migration of prior dual-frontmatter installs. The V2 rule renderer (`renderV2PermissionRules` / `renderAgentV2PermissionBlock`) is removed because no runtime needs it once the shared frontmatter drops `permissions:`; `parseAgentPermissions` remains for the Claude projection. No per-runtime materialization is introduced, and no config-level `agents.<name>.permissions` emission is added in this change.

**Tech Stack:** TypeScript, Node.js >= 18, vitest, `make check`, OpenCode 2.6.1, Kilo Code 7.9.0 (and 7.8.17 check), `opencode-go` and `openai-compatible` providers.

**Scope classification:** `multi-task`

**Task budget rationale:** Three tasks separate the code/test change, the active-documentation/ADR update, and the runtime validation/closure record. Each is independently reviewable; the tasks are under the 4-task threshold requiring budget confirmation.

## Context

- Current branch: `feature/issue-279-opencode-v2-migration`, HEAD `cc0ff7b`, open PR #300, with Plan B (`docs/ai/plans/2026-10-22_171638-issue-226-opencode-v2-runtime.md`) and the validation-fix plan (`docs/ai/plans/2026-12-21_194700-issue-279-opencode-v2-validation-fixes.md`) both `in-progress`.
- Investigation on 2026-12-22 (temporary installs under `%TEMP%\opencode\wfg-verify`) confirmed:
  - Kilo 7.9.0 and 7.8.17 with `openai-compatible` fail every model request with `Unrecognized request argument supplied: permissions`.
  - `kilo debug config` shows the unknown `permissions:` frontmatter key under each agent's `options` as `options.permissions`; Kilo forwards agent options to the provider request. `opencode-go` tolerates the extra field; the `openai-compatible`/litellm path rejects it.
  - Removing the `permissions:` blocks from installed agents (keeping `permission:`) makes `kilo run "Reply with OK only."` pass with `openai-compatible` (exit 0, `OK`); restoring the dual frontmatter reintroduces the failure.
  - OpenCode 2.6.1 with only the V1 `permission:` map resolves identical permission rules for all six wayforge agents (planner/delivery 21 rules, code/architect/research 17, troubleshooter 18; same edit/shell rules as the dual-frontmatter install) and runs a model request successfully; no deprecation warning was emitted in `--print-logs --log-level debug` output.
  - The vendored V2 schema supports `agents.<name>.permissions` in generated config (tested on `architect` and honored by OpenCode); it is the documented fallback if OpenCode removes legacy `permission:` translation, but is not used in this fix.

## Decisions

- **D1 - Single V1 `permission:` frontmatter (chosen option 1, 2026-12-22).** Shared installed agents keep only the V1 `permission:` map; the V2 `permissions:` frontmatter block is removed from the renderer and from installed output. OpenCode 2.6.1 translates the V1 map into its V2 rule list (verified parity across all six agents), and Kilo no longer sees an unknown `permissions` key. This amends ADR-0051 Decision 6 and its dual-frontmatter trade-off/consequence text.
- **D2 - Keep stripping both keys during rendering.** `renderAgentWithCentralPermissions` continues to remove any existing `permission:` and `permissions:` frontmatter blocks before inserting the V1 block, so refresh over a prior dual-frontmatter install removes the old `permissions:` block and the result stays newline-idempotent and CRLF-safe. `parseAgentPermissions` and its structured fields remain for the Claude projection.
- **D3 - Residual risk and fallback.** Relying on OpenCode 2.x's legacy `permission:` translation is an accepted compatibility dependency; if a future OpenCode V2 release removes it, the fallback is emitting `agents.<name>.permissions` in the generated `opencode.jsonc` (already schema-supported and runtime-verified) or per-runtime materialization (#255). Record this residual in ADR-0051; do not implement the fallback now.

## Required gates

- `architect_review: true`: the change amends ADR-0051 Decision 6 (shared agent frontmatter contract), removes the V2 permission-rule renderer, and changes the shared `.agents/agents` output shape for both runtimes. Confirm the V1-only frontmatter decision and the legacy-translation residual before implementation.
- `memory_update: true`: ADR-0051 (Decision 6, Consequences, Validation; title/amendment wording), `docs/ai/architecture.md`, `README.md`, `CHANGELOG.md`, `docs/compatibility-matrix.md`, `docs/ai/logs/2026-12.md`, and status/cross-reference notes in the two existing plans (`2026-10-22_171638-issue-226-opencode-v2-runtime.md` and `2026-12-21_194700-issue-279-opencode-v2-validation-fixes.md`).
- Human runtime validation is required before closing this plan as completed: Kilo 7.9.0 (and 7.8.17 if available) with `openai-compatible` must complete a model request and `/ponytail lite` without the `permissions` rejection; Kilo with `opencode-go` and OpenCode 2.6.1 with `opencode-go` must retain working runtime behavior. Record host/versions/observed output in ADR-0051/log/matrix; do not mark matrix rows verified without recorded evidence.
- External metadata follow-up (not a repo plan file): after validation, update issue #279 and PR #300 bodies to replace the dual-frontmatter claim and record the single-frontmatter result.

## Tasks

### Task 1: Emit only the V1 `permission:` frontmatter block

**Objective:** Remove the V2 `permissions:` rule block from the agent renderer and update unit/integration assertions so installed shared agents contain only the V1 `permission:` map, while preserving Claude parsing and idempotent stripping.

**Files:**
- Modify: `cli/src/lib/permissions.ts`
- Modify: `cli/tests/unit/permissions.test.ts`
- Modify: `cli/tests/integration/install-v2.test.ts`
- Validate: `cli/tests/unit/permissions.test.ts`, `cli/tests/integration/install-v2.test.ts`, `cli/tests/unit/claude.test.ts`, `cli/tests/integration/install-layout.test.ts`, `npm run typecheck`

**Step 1: Establish expected behaviour**

- Fresh installs for `opencode`, `kilocode`, and mixed opencode+kilocode produce `.agents/agents/*.md` with `permission:` immediately after `description:` and **no** `permissions:` frontmatter key.
- `code.md` still has no `temperature:`; Claude projection output remains unchanged (`parseAgentPermissions` remains available and its behavior is untouched).
- Re-rendering a source or managed agent that already has a `permission:` block, a legacy `permissions:` block, or both strips those blocks and emits only the current V1 `permission:` block; a second render is byte-identical and CRLF source normalizes to LF.
- `renderAgentV2PermissionBlock` and `renderV2PermissionRules` are no longer needed and are removed; `renderAgentPermissionBlock` remains the V1 block renderer.

**Step 2: Add or update validation**

- In `cli/tests/unit/permissions.test.ts`: remove the `renderAgentV2PermissionBlock` import/helper and its `describe` block; keep the V1 renderer tests; update the `renderAgentWithCentralPermissions` tests so they assert `permission:` is inserted and `permissions:` is absent; keep/extend the idempotency and CRLF tests with a source containing both keys and assert only `permission:` remains; add a guard asserting rendered output for every agent contains no `^permissions:` line.
- In `cli/tests/integration/install-v2.test.ts`: update the three agent-content loops (fresh opencode, kilocode, and mixed installs) to assert `permission:` and assert no `permissions:` frontmatter key; add or extend a refresh test that seeds a managed agent containing the old dual blocks and confirms a normal refresh removes `permissions:` from the installed agent.
- Confirm `cli/tests/unit/claude.test.ts` stays green because `parseAgentPermissions` is unchanged.

**Step 3: Write minimal implementation**

- In `cli/src/lib/permissions.ts`, remove `renderV2PermissionRules` and `renderAgentV2PermissionBlock` and their doc comments; keep `renderV1PermissionBlock` and the `permission:` stripping behavior.
- Simplify `renderAgentWithCentralPermissions` to use the V1 `permission:` block only (reuse `renderAgentPermissionBlock` or the existing `agentPermissionLines` + `renderV1PermissionBlock` path), preserving the missing-permission log/exit and dry-run behavior; keep stripping both `permission:` and `permissions:` blocks from input frontmatter so old dual-frontmatter content is cleaned up.
- Do not change `base/permissions/agents.yml`, `parseAgentPermissions`, `cli/src/lib/claude.ts`, or `base/agents/*.md`.

**Step 4: Run test to verify pass**

Run: `npx vitest run cli/tests/unit/permissions.test.ts cli/tests/integration/install-v2.test.ts cli/tests/unit/claude.test.ts cli/tests/integration/install-layout.test.ts` and `npm run typecheck`
Expected: all targeted tests and typecheck pass; installed agents contain `permission:` only; no `permissions:` assertions remain in the positive path; Claude tests unchanged and green.

**Step 5: Commit**

`git add cli/src/lib/permissions.ts cli/tests/unit/permissions.test.ts cli/tests/integration/install-v2.test.ts`
`git commit -m "fix(cli): emit only V1 permission frontmatter (Issue #279)"`

### Task 2: Update active docs and ADR for single permission frontmatter

**Objective:** Align ADR-0051, architecture, README, changelog, compatibility-matrix wording, and existing plan notes with the single V1 `permission:` frontmatter contract before runtime validation.

**Files:**
- Modify: `docs/ai/decisions/ADR-0051-opencode-v2-runtime-shape.md`
- Modify: `docs/ai/architecture.md`
- Modify: `README.md`
- Modify: `CHANGELOG.md`
- Modify: `docs/compatibility-matrix.md`
- Modify: `docs/ai/plans/2026-10-22_171638-issue-226-opencode-v2-runtime.md`
- Modify: `docs/ai/plans/2026-12-21_194700-issue-279-opencode-v2-validation-fixes.md`

**Step 1: Establish expected behaviour**

- ADR-0051 no longer states that agents carry dual frontmatter or that OpenCode reads a file as V2 because `permissions` is present. Decision 6 records a dated 2026-12-22 amendment: shared agents carry only the V1 `permission:` map; OpenCode 2.6.1 translates it into equivalent V2 rules; Kilo no longer receives an unknown `permissions` option. The title and Consequences section reflect the single-frontmatter decision and the legacy-translation residual + fallback from D3.
- `docs/ai/architecture.md` describes the installed agent frontmatter as the V1 `permission:` map consumed by Kilo and translated by OpenCode 2.x, with `temperature` still removed and `parseAgentPermissions`/Claude unchanged.
- `README.md` no longer says shared agents carry both keys or that Kilo expects to ignore `permissions`; it describes the V1 `permission:` map and OpenCode 2.x translation.
- `CHANGELOG.md` `[Unreleased]` Breaking bullet replaces the dual-frontmatter sentence with the single V1 `permission:` statement; add a concise Fixed entry for the Kilo `openai-compatible` rejection if the same release entry is appropriate.
- `docs/compatibility-matrix.md` Agent row and the 2026-12-17 pending section remove dual-frontmatter wording and refer to the single `permission:` frontmatter; keep unverified statuses pending until Task 3 records human evidence.
- Both existing plans gain a dated follow-up note pointing to this plan and the single-frontmatter change; do not rewrite their historical task narratives or mark them completed.

**Step 2: Add or update validation**

- Run a text search over active docs for stale `dual`, `both \`permission:\` and \`permissions:\``, and `permissions:` frontmatter claims; only historical logs/plans may retain the old wording.
- Confirm `docs/compatibility-matrix.md` rows that remain pending stay clearly labeled pending; do not claim runtime verification in this task.

**Step 3: Write minimal documentation**

- Update the files listed above with the single-V1-frontmatter wording and the dated cross-reference; record the legacy-translation residual and generated-config fallback in ADR-0051.
- Leave `docs/ai/logs/2026-12.md` validation evidence and plan status changes for Task 3, after runtime results are recorded.

**Step 4: Run test to verify pass**

Run: `npx prettier --check docs/ai/decisions/ADR-0051-opencode-v2-runtime-shape.md docs/ai/architecture.md README.md CHANGELOG.md docs/compatibility-matrix.md docs/ai/plans/2026-10-22_171638-issue-226-opencode-v2-runtime.md docs/ai/plans/2026-12-21_194700-issue-279-opencode-v2-validation-fixes.md` (or the repository's documented Markdown formatting check; do not reformat unrelated content)
Expected: changed docs are clean, stale dual-frontmatter claims are gone from active docs, and links/plan references resolve.

**Step 5: Commit**

`git add docs/ai/decisions/ADR-0051-opencode-v2-runtime-shape.md docs/ai/architecture.md README.md CHANGELOG.md docs/compatibility-matrix.md docs/ai/plans/2026-10-22_171638-issue-226-opencode-v2-runtime.md docs/ai/plans/2026-12-21_194700-issue-279-opencode-v2-validation-fixes.md`
`git commit -m "docs: document single permission frontmatter (Issue #279)"`

### Task 3: Validate runtime behavior and record closure

**Objective:** Run the automated and human-owned runtime validations that prove the single-frontmatter fix resolves the Kilo `openai-compatible` failure without regressing OpenCode/Kilo behavior, then record the evidence and close the plan.

**Files:**
- Modify: `docs/ai/decisions/ADR-0051-opencode-v2-runtime-shape.md` (Validation evidence)
- Modify: `docs/compatibility-matrix.md` (recorded evidence; pending/verified rows and Kilo version note)
- Modify: `docs/ai/logs/2026-12.md`
- Modify: `docs/ai/plans/2026-12-22_014758-issue-279-single-permission-frontmatter.md` (status/task frontmatter at closure)
- Modify: `docs/ai/plans/2026-10-22_171638-issue-226-opencode-v2-runtime.md` and `docs/ai/plans/2026-12-21_194700-issue-279-opencode-v2-validation-fixes.md` (status notes if validation materially changes their state)
- Validate: full `make check` / equivalent Windows validation set (agent), plus the human runtime protocol below

**Step 1: Establish expected behaviour**

- Automated: full `make check` (or the documented Windows equivalent) passes; targeted permission/install tests pass; installed agents contain only `permission:` frontmatter.
- Human, Kilo 7.9.0 (and 7.8.17 where available) with `--providers openai-compatible`: install a temporary repo, confirm `kilo debug config` has no agent `options.permissions` entry, `kilo run "Reply with OK only."` exits 0 with `OK`, and `kilo run --command ponytail lite` exits 0 with the lite response. This is the regression that previously failed with `Unrecognized request argument supplied: permissions`.
- Human, Kilo 7.9.0 with `--providers opencode-go`: same smoke (`kilo run` and `/ponytail lite`) still passes.
- Human, OpenCode 2.6.1 with `--providers opencode-go`: install a temporary repo, confirm `opencode debug agents` resolves the six wayforge agents and expected permission rules (planner/delivery edit ask + shell deny-list; code edit allow; architect edit deny; research/troubleshooter expected rules), and `opencode run` completes a simple request. Re-run the existing OpenCode command/plugin flow if the validation protocol requires it (for example `/ponytail lite` and `session-tracker` `token_summary` showing `ponytail: 1`).
- Record host, runtime versions, commands, and observed output in ADR-0051 Validation, the monthly log, and the compatibility matrix; update plan statuses only as evidence supports. Do not claim unverified behavior.

**Step 2: Add or update validation**

- Agent: run the targeted tests from Task 1, `npm run typecheck`, and `make check` (or the repository's recorded Windows equivalent); verify installed-agent content directly from a temporary install (`^permission:` present, `^permissions:` absent, `temperature` absent).
- Human: run the Kilo `openai-compatible`, Kilo `opencode-go`, and OpenCode `opencode-go` procedures above on temporary repos outside the workspace, using the user's credentials; record exact commands and results. If a provider is unavailable, mark that row pending rather than claiming success.

**Step 3: Write minimal documentation**

- Append dated validation evidence to ADR-0051, `docs/ai/logs/2026-12.md`, and the relevant `docs/compatibility-matrix.md` rows/pending section; update the Kilo column/version note only with observed evidence.
- Update the plan frontmatter/status and dated notes in both parent plans as evidence warrants; keep any unexecuted human check explicitly pending.
- Refresh issue #279 / PR #300 external text after the evidence commit (maintainer/agent action; remove the old dual-frontmatter claim and replace it with the single-frontmatter result).

**Step 4: Run test to verify pass**

Run: `make check` (agent; on Windows record the exact equivalent commands if make is unavailable) and the human runtime procedure from Step 1.
Expected: automated gates green; Kilo `openai-compatible` and `opencode-go` runtime smokes pass; OpenCode 2.6.1 `opencode-go` agent/permission and model smoke pass; matrix/log/ADR contain the observed host/versions/output.

**Step 5: Commit**

`git add docs/ai/decisions/ADR-0051-opencode-v2-runtime-shape.md docs/compatibility-matrix.md docs/ai/logs/2026-12.md docs/ai/plans/2026-12-22_014758-issue-279-single-permission-frontmatter.md docs/ai/plans/2026-10-22_171638-issue-226-opencode-v2-runtime.md docs/ai/plans/2026-12-21_194700-issue-279-opencode-v2-validation-fixes.md`
`git commit -m "docs(memory): record single permission frontmatter validation (Issue #279)"`

## Out of scope

- Per-runtime materialization of `.agents/**` (#255) and moving V2 permission rules into generated `opencode.jsonc` (`agents.<name>.permissions`) are not implemented here; the latter is the recorded fallback if OpenCode removes legacy `permission:` translation.
- Changing `base/permissions/agents.yml`, the V1 permission semantics, `parseAgentPermissions`, the Claude projection, or the `temperature` removal.
- Reopening the already validated OpenCode V2 config/plugin/command work beyond regression checks.
- Changing Kilo V2 support (#277) or provider selection/provisioning (#273).

## Risks and follow-ups

- **Legacy translation dependency:** OpenCode 2.6.1 resolves the V1 `permission:` map into equivalent rules today (verified for all six agents); a future OpenCode version could remove that compatibility path. Record this in ADR-0051 and use `agents.<name>.permissions` in generated config (or per-runtime materialization) if it happens.
- **Existing installs:** refresh must remove the old `permissions:` block from previously rendered managed agents; the regression test in Task 1 and the runtime install check in Task 3 must confirm this. Unmanaged user-authored agent files remain untouched by existing conflict rules.
- **Provider-specific leak remains historical:** the `openai-compatible` failure was caused by Kilo forwarding the unknown frontmatter key as `options.permissions`; after this fix Kilo's config should no longer expose that option. Kilo's general handling of unknown frontmatter keys is still an upstream behavior and should be recorded as a residual in ADR-0051 if observed.
- **External status sync:** issue #279 and PR #300 currently describe dual frontmatter and must be refreshed after validation; the plan does not authorize mutating those work items from the planner.

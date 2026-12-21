---
status: in-progress
created: 2026-12-21
updated: 2026-12-21
task: 1/4
issue: 279
parent_issue: 226
depends_on: 2026-10-22_171638-issue-226-opencode-v2-runtime.md
required_gates:
  architect_review: true
  memory_update: true
---

# OpenCode V2 validation fixes (Issue #279) - Points 1-4

**Goal:** Correct the four defects confirmed during the temporary-repo validation of OpenCode V2: OpenCode version detection, `/ponytail` command handling, session-tracker command counting, and `token-counter` loading without a preinstalled `gpt-tokenizer`.

**Architecture:** Keep the runtime shape descriptor and shared `.agents/` tree unchanged. Fix version parsing in the shared version helper, add an explicit command marker convention to installed command templates so V2's expanded prompts remain identifiable to the prompt hooks, and make the V2 `token-counter` load independently of `gpt-tokenizer` while surfacing an actionable dependency message. Record the resulting contracts in ADR-0051 and the architecture/log memory.

**Tech Stack:** TypeScript, Node.js >= 18, Commander, fs-extra, vitest, `gpt-tokenizer` peer/dependency metadata, OpenCode 2.6.1, Kilo Code 7.9.0, `make check`.

**Scope classification:** `multi-task`

**Task budget rationale:** Four tasks. Each outcome is independently reviewable: (1) OpenCode version parsing, (2) V2 command prompt identification for `ponytail` and `session-tracker` (addresses points 2 and 3 together because they share one marker convention in `base/commands/*.md`), (3) `token-counter` dependency handling, and (4) memory/closure verification. Four is modest and below the 6-8 confirmation range; point 4 has a blocking decision noted below.

**Point mapping:** Task 1 -> point 1; Task 2 -> points 2 and 3; Task 3 -> point 4; Task 4 -> required memory/gate closure.

## Blocking decisions

- **D1 - `token-counter` dependency provisioning (before Task 3):** `gpt-tokenizer` is not installed by the installer into consumer repositories; OpenCode 2 local directory plugins fail to load when a dependency cannot be resolved. Recommended default for this plan: **lazy-load `gpt-tokenizer` inside `count_tokens` execution** so the plugin always loads, and return a clear remediation message when the package is missing; document that consumers who register `token-counter` must install `gpt-tokenizer` (until #273 owns plugin selection/provisioning). If turnkey `count_tokens` in a fresh repository is required, choose one alternative *before Task 3* and amend the plan: (a) vendor/bundle the `cl100k_base` tokenizer assets under `base/plugins/token-counter/` (about 1.6 MB data + small JS; changes share archive, licensing/notice, and ADR-0011/ADR-0051), or (b) make the installer provision `gpt-tokenizer@^3.4.0` (~50.6 MB unpacked; network/offline/dry-run implications). Both alternatives require `architect_review`.
- **D2 - command marker convention (confirm before Task 2):** wayforge commands are expanded by OpenCode 2 into ordinary user prompts, so the V2 prompt hook cannot see a leading `/name`. The plan adds one HTML-comment marker line (for example `<!-- wayforge-command: plan -->`) to each `base/commands/*.md`; this comment is sent to the model and is projected into Claude command copies. Confirm this small token overhead and public template convention are acceptable; otherwise replace the marker with an approved `ctx.command.transform`-based design before Task 2.

## Required gates

- `architect_review: true` before implementation: confirm the command marker contract in shared command templates (Task 2), the `token-counter` dependency/lazy-load contract and distribution impact (Task 3, D1), and the shared `parseMajorVersion` behavior change (Task 1).
- `memory_update: true`: ADR-0051, `docs/ai/architecture.md`, `README.md` (manual plugin registration/dependency expectations), `docs/ai/logs/2026-12.md`, and status notes in the parent Plan B document.
- Human runtime revalidation is required after automated checks (owners: `human`): OpenCode 2.6.1 over a temporary repo for the version-parse output, `/ponytail <mode>` via the command route, session-tracker command counts, and `token-counter` with/without `gpt-tokenizer`; Kilo Code 7.9.0 regression check for the shared command templates and V1 behavior. Record host/versions/observed output in ADR-0051 and the log; do not claim unverified runtime results.

## Tasks

### Task 1: Parse the real OpenCode 2 version output

**Objective:** Make `detectOpenCodeVersion` and `assertRuntimeSupported` recognize the actual `opencode --version` format (`opencode v2.6.1`) without a false "could not determine" warning, while still rejecting 1.x binaries.

**Files:**
- Modify: `cli/src/lib/version.ts` (`parseMajorVersion`)
- Modify: `cli/tests/unit/version.test.ts`
- Modify: `cli/tests/unit/runtime-version.test.ts`
- Validate: `cli/tests/unit/version.test.ts`, `cli/tests/unit/runtime-version.test.ts`, `cli/tests/unit/prereq.test.ts`

**Step 1: Establish expected behaviour**

- `parseMajorVersion('opencode v2.6.1') === 2`, `parseMajorVersion('opencode v1.19.6') === 1`, existing bare/v-prefixed inputs stay unchanged, and garbage remains `undefined`.
- `detectOpenCodeVersion({ runner: () => 'opencode v2.6.1\n' })` returns the trimmed raw version with `source: 'binary'` and no warning.
- `assertRuntimeSupported('opencode', { runner: () => 'opencode v2.6.1' })` passes without a warning; `runner: () => 'opencode v1.19.6'` fails with the OpenCode 2.x requirement message.
- The runtime validation warning `could not determine the OpenCode version; assuming OpenCode 2.x` disappears when a real 2.6.1 binary is on `PATH`.

**Step 2: Add or update validation**

- Update `cli/tests/unit/version.test.ts`: replace the `opencode 1.19.5`-is-invalid expectation with explicit prefixed-output cases, and keep garbage/empty coverage.
- Update `cli/tests/unit/runtime-version.test.ts`: add real-format runner cases for 2.x success and 1.x failure; keep the existing throw/garbage warning tests and env override tests.
- Ensure `cli/tests/unit/prereq.test.ts` still passes because `parseMajorVersion` is shared with the Node prerequisite parser.

**Step 3: Write minimal implementation**

- In `cli/src/lib/version.ts`, extend `parseMajorVersion` to accept an optional leading command-name token followed by `v?` and the major digits (for example `^(?:[A-Za-z][\\w-]*\\s+)?v?(\\d+)`), keeping the function pure and updating its comment/example.
- Do not change `detectOpenCodeVersion` return shape or the fail-open warning behavior for truly unparsable output; only the parsed major changes.

**Step 4: Run test to verify pass**

Run: `npx vitest run cli/tests/unit/version.test.ts cli/tests/unit/runtime-version.test.ts cli/tests/unit/prereq.test.ts`
Expected: all tests pass; real-format 2.x cases carry no warning; 1.x cases fail with `OpenCode 2.x is required`.

**Step 5: Commit**

`git add cli/src/lib/version.ts cli/tests/unit/version.test.ts cli/tests/unit/runtime-version.test.ts`
`git commit -m "fix(cli): parse OpenCode v2 version output (Issue #279)"`

### Task 2: Identify expanded V2 command prompts for ponytail and session-tracker

**Objective:** Make OpenCode 2 command invocations leave an identifiable marker in the expanded prompt so `/ponytail <mode>` sets the V2 mode and session-tracker counts real command invocations, while preserving raw `/name` prompt behavior and V1/Kilo behavior.

**Files:**
- Modify: `base/commands/implement-task.md`, `base/commands/init.md`, `base/commands/intent.md`, `base/commands/issue.md`, `base/commands/load-plan.md`, `base/commands/memory.md`, `base/commands/plan.md`, `base/commands/ponytail-audit.md`, `base/commands/ponytail-debt.md`, `base/commands/ponytail-gain.md`, `base/commands/ponytail-help.md`, `base/commands/ponytail-review.md`, `base/commands/ponytail.md`, `base/commands/review-task.md`, `base/commands/triage.md`
- Modify: `base/plugins/ponytail/ponytail.v2.mjs`
- Modify: `base/plugins/session-tracker/index.v2.js`
- Modify: `cli/tests/unit/plugin-entries.test.ts`
- Validate: `cli/tests/unit/plugin-entries.test.ts`, `cli/tests/unit/claude.test.ts`, `cli/tests/integration/install-v2.test.ts`

**Step 1: Establish expected behaviour**

- Each command template carries a marker immediately after its frontmatter: `<!-- wayforge-command: <command-name> -->`; `base/commands/ponytail.md` uses `<!-- wayforge-command: ponytail mode=$ARGUMENTS -->`.
- When OpenCode 2 expands `/ponytail lite` through the command route, the prompt contains the expanded marker `<!-- wayforge-command: ponytail mode=lite -->`; the V2 ponytail prompt hook sets the mode to `lite`.
- Raw prompt text `/ponytail ultra please` still sets `ultra` (existing leading-slash behavior preserved).
- Session-tracker counts the command name from either the marker or the existing leading `/name` fallback, and does not double-count a single prompt that contains both forms.
- Claude command/skill projection carries the marker line in the rendered body without breaking its existing routing; V1 `ponytail.mjs` and Kilo command hooks remain unchanged.
- Invalid marker modes are ignored.

**Step 2: Add or update validation**

- In `cli/tests/unit/plugin-entries.test.ts`:
  - Keep the existing raw `/ponytail ultra please` and non-matching prompt tests.
  - Add marker-based prompt tests for valid modes (`lite`, `full`, `ultra`, `off`) and invalid/absent mode.
  - Keep the session-tracker leading `/compact` count test; add marker prompt tests counting `ponytail` and proving no double count when both marker and `/name` appear.
  - Add a file-invariant test over `base/commands/*.md` asserting every command contains its matching marker and `ponytail.md` contains `mode=$ARGUMENTS`.
- Run `cli/tests/unit/claude.test.ts` and `cli/tests/integration/install-v2.test.ts` to confirm projection and installed-template expectations still hold; update assertions only where the added marker legitimately changes rendered command text.

**Step 3: Write minimal implementation**

- Add the marker line to the first body line of each `base/commands/*.md` (after frontmatter), using the exact command basename.
- In `base/plugins/ponytail/ponytail.v2.mjs`, extend the prompt hook to read the expanded marker path (`<!-- wayforge-command: ponytail mode=(lite|full|ultra|off)`) in addition to the existing raw `/ponytail ...` path, then call `setMode` only for valid modes.
- In `base/plugins/session-tracker/index.v2.js`, extend the prompt hook to extract a command name from the marker (`<!-- wayforge-command: <name> ... -->`) or, when absent, the existing leading `/name` regex; increment `session.commands` once per prompt.
- Update the comments in both V2 entrypoints to describe the marker contract and preserve the V1 entrypoints unchanged.

**Step 4: Run test to verify pass**

Run: `npx vitest run cli/tests/unit/plugin-entries.test.ts cli/tests/unit/claude.test.ts cli/tests/integration/install-v2.test.ts` and `node --check base/plugins/ponytail/ponytail.v2.mjs && node --check base/plugins/session-tracker/index.v2.js`
Expected: all targeted tests pass; marker and raw prompt paths both work; installed command files contain markers.

**Step 5: Commit**

`git add base/commands base/plugins/ponytail/ponytail.v2.mjs base/plugins/session-tracker/index.v2.js cli/tests/unit/plugin-entries.test.ts cli/tests/unit/claude.test.ts cli/tests/integration/install-v2.test.ts`
`git commit -m "fix(plugins): detect expanded V2 command prompts (Issue #279)"`

### Task 3: Make token-counter V2 load without gpt-tokenizer

**Objective:** Stop a missing `gpt-tokenizer` package from marking the `token-counter` V2 plugin as failed; register the tool regardless and return an actionable dependency message until the package is resolvable.

**Blocking decision:** D1 above must be confirmed before implementation. The steps below implement the recommended lazy-load contract; choose vendoring/provisioning before this task if turnkey behavior is required.

**Files:**
- Modify: `base/plugins/token-counter/index.v2.js`
- Modify: `base/plugins/token-counter/README.md`
- Modify: `cli/tests/unit/plugin-entries.test.ts`
- Validate: `cli/tests/unit/plugin-entries.test.ts`, `node --check base/plugins/token-counter/index.v2.js`

**Step 1: Establish expected behaviour**

- Importing and `setup()` of `base/plugins/token-counter/index.v2.js` succeed without `gpt-tokenizer` installed; `count_tokens` is still registered.
- Executing `count_tokens` with `gpt-tokenizer` available keeps the existing token-count table behavior.
- Executing `count_tokens` when `gpt-tokenizer` cannot be imported returns a clear content message telling the user to install `gpt-tokenizer` in the target repository (or make it resolvable from the repo root), without crashing the plugin or session.
- `package.json` keeps the `gpt-tokenizer` dependency declaration for package-environment consumers.
- A registered `token-counter` no longer appears with `state.status: "failed"` in OpenCode 2 when the dependency is absent.

**Step 2: Add or update validation**

- Update `cli/tests/unit/plugin-entries.test.ts` mocks/tests so the success path uses the mocked `gpt-tokenizer` encode function, and add a case where the dynamic import rejects and `execute` returns the actionable message.
- Keep the existing descriptor/package assertions (`dependencies['gpt-tokenizer'] === '^3.4.0'`, V2 entrypoint, stable id).
- Human runtime validation procedure (owner: `human`): in a temporary repo installed with OpenCode 2.6.1 and `token-counter` registered, run OpenCode with no `gpt-tokenizer` installed and confirm the plugin is active and `count_tokens` returns the remediation message; then install `gpt-tokenizer` in the repo `node_modules` and confirm the plugin returns the token table.

**Step 3: Write minimal implementation**

- In `base/plugins/token-counter/index.v2.js`, remove the top-level `gpt-tokenizer` import. Dynamically import it inside the tool's `execute` handler (caching or relying on module caching); on import failure return `{ content: "...install gpt-tokenizer..." }` with the exact remediation text documented in the README.
- Keep the tool JSON schema and success output unchanged; update the file comment to explain the lazy dependency boundary.
- Update `base/plugins/token-counter/README.md` with the dependency requirement, the consumer remediation, and the note that the plugin remains loadable while the dependency is missing.

**Step 4: Run test to verify pass**

Run: `npx vitest run cli/tests/unit/plugin-entries.test.ts` and `node --check base/plugins/token-counter/index.v2.js`
Expected: setup/tool registration tests pass; missing-dependency and success execution paths cover the documented behavior; syntax check passes.

**Step 5: Commit**

`git add base/plugins/token-counter/index.v2.js base/plugins/token-counter/README.md cli/tests/unit/plugin-entries.test.ts`
`git commit -m "fix(plugins): load token-counter without gpt-tokenizer (Issue #279)"`

### Task 4: Record memory and revalidate the fixes

**Objective:** Persist the new contracts and validation evidence in durable memory, update the parent plan status notes, and run the automated and human-owner validation closure for the four fixes.

**Files:**
- Modify: `docs/ai/decisions/ADR-0051-opencode-v2-runtime-shape.md`
- Modify: `docs/ai/architecture.md`
- Modify: `README.md`
- Modify: `docs/ai/logs/2026-12.md`
- Modify: `docs/ai/plans/2026-10-22_171638-issue-226-opencode-v2-runtime.md` (cross-reference the fixes and validation results; do not mark Plan B completed if human revalidation remains outstanding)
- Modify: `docs/compatibility-matrix.md` only if the recorded runtime evidence changes a pending note; do not mark rows verified without human evidence
- Validate: full `make check` (or the repo's equivalent Windows validation set as recorded in prior tasks)

**Step 1: Establish expected behaviour**

- ADR-0051 records the real OpenCode version output format, the command marker convention (`<!-- wayforge-command: ... -->`) and its model-token trade-off, the `token-counter` lazy dependency contract / chosen D1 outcome, and the updated validation status.
- `docs/ai/architecture.md` and `README.md` accurately describe V2 command detection, version parsing, and the `token-counter` dependency requirement/limitations.
- `docs/ai/logs/2026-12.md` contains a concise entry with host, versions (OpenCode 2.6.1, Kilo 7.9.0), temporary-repo validation evidence, fixes, and remaining human validations; no unverified runtime claim is recorded.
- The parent Plan B document links this fix plan and reflects that the four validation findings are addressed; its `status` remains `in-progress` until the human runtime revalidation and maintainer closure steps are complete.

**Step 2: Add or update validation**

- Re-run the targeted suites from Tasks 1-3 and then `make check` on a clean working tree.
- Human runtime revalidation procedure (owner: `human`):
  1. With OpenCode 2.6.1 on `PATH`, run `install --repo <temp> --providers openai-compatible --model openai-compatible/kimi-k2.5 --runtime opencode --no-track --skip-node-check`; expect no `could not determine the OpenCode version` warning.
  2. Start the OpenCode server in that repo and invoke `/ponytail lite` through the command route; with `ponytail` and `session-tracker` registered, verify `token_summary` reports the `ponytail` command count and a subsequent model request contains the lite instructions.
  3. Register `token-counter` without `gpt-tokenizer`: expect the plugin active and `count_tokens` returning the remediation message; install `gpt-tokenizer` in repo `node_modules` and expect the token table.
  4. On Kilo Code 7.9.0, confirm V1 agents/skills/commands still load and the marker lines do not break command execution or `permissions:` frontmatter handling.
- Record exact host/version/output in ADR-0051 and the log only after the human validation runs.

**Step 3: Write minimal documentation**

- Update ADR-0051 decisions/validation with the new contracts and cross-reference this plan.
- Update `docs/ai/architecture.md` around V2 plugin hooks, command templates, version detection, and token-counter dependency notes.
- Update `README.md` manual plugin registration guidance to state the `token-counter` dependency expectation and lazy-load message.
- Add the concise monthly log entry and cross-reference in the parent plan.

**Step 4: Run test to verify pass**

Run: `make check` (plus targeted suites if make is unavailable on Windows; record exact commands in the log)
Expected: typecheck, ESLint, Prettier, plugin syntax checks, and duplication checks pass; no unexpected dirty generated files in the repository.

**Step 5: Commit**

`git add docs/ai/decisions/ADR-0051-opencode-v2-runtime-shape.md docs/ai/architecture.md README.md docs/ai/logs/2026-12.md docs/ai/plans/2026-10-22_171638-issue-226-opencode-v2-runtime.md`
`git commit -m "docs(memory): record OpenCode v2 validation fixes (Issue #279)"`

## Out of scope

- Implementing #273 plugin selection (`--plugins` prompt/pruning) or auto-provisioning plugin dependencies as part of plugin selection; D1 only decides the immediate `token-counter` contract.
- Vendoring or bundling `gpt-tokenizer` unless D1 chooses that alternative and the architect approves distribution/licensing changes.
- Changing V1 `base/plugins/ponytail/ponytail.mjs`, V1 `session-tracker/index.js`, or Kilo V1 command semantics; only shared command templates receive the marker line.
- Reopening the OpenCode V2 config schema/provider translation, Claude projection, or host runtime installation beyond the fixes above.
- Marking compatibility-matrix runtime rows verified from automated/mock evidence alone.

## Risks and follow-ups

- **Marker visibility:** HTML comment markers are sent to the model and appear in Claude command projections; if D2 rejects them, replace with an approved command transform design before Task 2.
- **Command template drift:** new `base/commands/*.md` files must include the marker; the file-invariant test in Task 2 is the guard.
- **Dependency ambiguity:** lazy-loading fixes plugin load failures but leaves `count_tokens` unavailable until `gpt-tokenizer` is installed; confirm D1 explicitly. #273 should own installing or documenting plugin dependencies when selection lands.
- **Shared parser impact:** extending `parseMajorVersion` affects the Node prerequisite parser as well as OpenCode; run `prereq.test.ts` and verify real `node --version`/`opencode --version` formats.
- **Human validation remains required:** mock/temporary validation cannot substitute for the ADR-0051 runtime protocol; keep the parent plan in-progress and compatibility rows pending until recorded.

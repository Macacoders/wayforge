---
status: in-progress
created: 2026-12-21
updated: 2026-12-21
task: 2/5
issue: 279
parent_issue: 226
depends_on: 2026-10-22_171638-issue-226-opencode-v2-runtime.md
required_gates:
  architect_review: true
  memory_update: true
---

# OpenCode V2 validation fixes (Issue #279) - Points 1-4

**Goal:** Correct the four defects confirmed during the temporary-repo validation of OpenCode V2: OpenCode version detection, `/ponytail` command handling, session-tracker command counting, and `token-counter` loading without a preinstalled `gpt-tokenizer`.

**Architecture:** Keep `.agents/` as the canonical installed tree, but stop exposing shared command markdown files to OpenCode 2. A V2-only `wayforge-commands` plugin registers the installed `base/commands/*.md` templates through the native `ctx.command.transform` API, preserves `description`/`agent`/`$ARGUMENTS` behaviour, and passes command identity to ponytail and session-tracker through prompt-admission metadata (`{ wayforge: { command, arguments } }`). OpenCode V2 registers that plugin by default and exposes only the `.opencode/agents` pointer; Kilo keeps `.kilo/agents` + `.kilo/commands` and V1 hooks, and Claude keeps its existing projection. Fix version parsing in the shared version helper and make the V2 `token-counter` load independently of `gpt-tokenizer` while surfacing an actionable dependency message. Record the resulting contracts in ADR-0051 and the architecture/log memory.

**Tech Stack:** TypeScript, Node.js >= 18, Commander, fs-extra, vitest, `gpt-tokenizer` peer/dependency metadata, OpenCode 2.6.1 (`ctx.command.transform`, `ctx.session.prompt` metadata, prompt hooks), Kilo Code 7.9.0, `make check`.

**Scope classification:** `multi-task`

**Task budget rationale:** Five tasks. Each outcome is independently reviewable: (1) OpenCode version parsing, (2) the V2 `wayforge-commands` plugin plus the ponytail/session-tracker metadata contract, (3) install/config/pointer wiring so OpenCode 2 uses plugin-owned commands and drops the markdown `.opencode/commands` pointer, (4) `token-counter` dependency handling, and (5) memory/closure verification. The command fix is split into plugin behaviour (Task 2) and install wiring (Task 3) because the prompt/metadata contract and the installer/pointer migration are separate review surfaces. Five is below the 6-8 confirmation range; D1 remains blocking for Task 4.

**Point mapping:** Task 1 -> point 1; Tasks 2 and 3 -> points 2 and 3; Task 4 -> point 4; Task 5 -> required memory/gate closure.

## Blocking decisions

- **D1 - `token-counter` dependency provisioning (before Task 4):** `gpt-tokenizer` is not installed by the installer into consumer repositories; OpenCode 2 local directory plugins fail to load when a dependency cannot be resolved. Recommended default for this plan: **lazy-load `gpt-tokenizer` inside `count_tokens` execution** so the plugin always loads, and return a clear remediation message when the package is missing; document that consumers who register `token-counter` must install `gpt-tokenizer` (until #273 owns plugin selection/provisioning). If turnkey `count_tokens` in a fresh repository is required, choose one alternative *before Task 4* and amend the plan: (a) vendor/bundle the `cl100k_base` tokenizer assets under `base/plugins/token-counter/` (about 1.6 MB data + small JS; changes share archive, licensing/notice, and ADR-0011/ADR-0051), or (b) make the installer provision `gpt-tokenizer@^3.4.0` (~50.6 MB unpacked; network/offline/dry-run implications). Both alternatives require `architect_review`.

- **D2 - command ownership (resolved 2026-12-21):** OpenCode 2 expands markdown commands into ordinary prompt text and does not expose the command name to the prompt hook. The HTML-comment marker workaround was rejected. The approved design uses the native `ctx.command.transform` API: a new V2-only `wayforge-commands` plugin registers the installed command templates, routes `agent:` via `ctx.session.switchAgent`, submits via `ctx.session.prompt` with `metadata: { wayforge: { command, arguments } }`, and is registered by default alongside `ponytail` for OpenCode 2. OpenCode 2 stops exposing `.opencode/commands`; Kilo retains `.kilo/commands` and Claude projection is unchanged. This is an architectural change (OpenCode pointer set and default plugin registration) covered by the `architect_review` gate. The first architect review (2026-12-21) confirmed the API contract and requested the Task 3 stale-config regeneration amendment now included below; re-review is required before implementation.

## Required gates

- `architect_review: true` (re-review after the 2026-12-21 amendment): confirm the native command ownership contract (Tasks 2-3: `wayforge-commands` plugin, prompt-admission metadata, OpenCode default plugin registration, `.opencode/commands` pointer removal and stale-pointer cleanup, and automatic regeneration of managed OpenCode configs missing required default plugin entries per Decision 8), the `token-counter` dependency/lazy-load contract and distribution impact (Task 4, D1), and the shared `parseMajorVersion` behavior change (Task 1; reviewed 2026-12-21 with no conflicts). The Task 2-3 contract amends ADR-0051 Decisions 3, 4, 5, and 8 and ADR-0046 Decision 3.
- `memory_update: true`: ADR-0051, ADR-0046 (OpenCode V2 pointer amendment note), ADR-0018 (command-registration follow-up closure note), `docs/ai/architecture.md`, `README.md` (default plugin registration, plugin-owned V2 commands, and manual `token-counter` dependency expectations), `docs/ai/logs/2026-12.md`, and status notes in the parent Plan B document.
- Human runtime revalidation is required after automated checks (owners: `human`): OpenCode 2.6.1 over a temporary repo for the version-parse output, `/ponytail <mode>` and another command through the command route, session-tracker command counts, absence of prompt-visible command markers, `.opencode/commands` pointer absence, and `token-counter` with/without `gpt-tokenizer`; Kilo Code 7.9.0 regression check for the shared command templates (`.kilo/commands`), dual frontmatter, and V1 behavior. Record host/versions/observed output in ADR-0051 and the log; do not claim unverified runtime results.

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

### Task 2: Add the V2 command registry plugin and metadata handoff

**Objective:** Register the installed wayforge command templates through OpenCode 2's native `ctx.command.transform` API and pass command identity to the V2 ponytail and session-tracker prompt hooks through prompt-admission metadata, replacing the rejected HTML-marker approach.

**Files:**
- Create: `base/plugins/wayforge-commands/package.json`
- Create: `base/plugins/wayforge-commands/index.v2.js`
- Modify: `base/plugins/ponytail/ponytail.v2.mjs`
- Modify: `base/plugins/session-tracker/index.v2.js`
- Modify: `cli/tests/unit/plugin-entries.test.ts`
- Validate: `cli/tests/unit/plugin-entries.test.ts`, `cli/tests/unit/claude.test.ts`

**Step 1: Establish expected behaviour**

- `wayforge-commands` is a V2-only plugin (`exports["."]` -> `./index.v2.js`, peer `@opencode/plugin: ">=2"`, no V1 `main`) exporting `Plugin.define({ id: "wayforge.commands", setup(ctx) })`.
- `setup` reads `<ctx.location.directory>/.agents/commands/*.md`; each file's basename is the command name, its frontmatter supplies `description` and optional `agent`, and its trimmed body is the prompt template. A missing directory, missing `ctx.command.transform`, or malformed template fails safe without throwing or registering a broken command.
- Each command is registered once through `ctx.command.transform((editor) => editor.add({ name, description, execute }))`; no `base/commands/*.md` file is modified and no HTML comment marker or extra template text is sent to the model.
- Executing a command receives `{ sessionID, prompt, delivery }`: it replaces `$ARGUMENTS` in the body with `prompt.text` (or appends non-empty arguments after a blank line when the template has no placeholder), switches the session agent with `ctx.session.switchAgent({ sessionID, agent })` when frontmatter declares `agent:`, and submits via `ctx.session.prompt({ ...prompt, sessionID, text, delivery, metadata: { wayforge: { command: name, arguments: rawArgs } } })` so files/agents/skills are preserved.
- The ponytail V2 prompt hook sets the mode when `event.metadata.wayforge.command === 'ponytail'` and `event.metadata.wayforge.arguments` starts with a valid `lite|full|ultra|off` mode; raw `/ponytail ultra please` leading-slash fallback remains and invalid modes are ignored.
- The session-tracker V2 prompt hook increments `session.commands` once from `event.metadata.wayforge.command` when present, otherwise from the existing leading `/name` regex; a prompt carrying both metadata and a leading `/name` counts once.
- V1 `ponytail.mjs`, V1 `session-tracker/index.js`, Kilo hooks, `base/commands/*.md`, and the Claude command projection remain unchanged.

**Step 2: Add or update validation**

- In `cli/tests/unit/plugin-entries.test.ts`:
  - Add a `wayforge-commands` package/entry test and mock-context tests using a temporary `.agents/commands` directory: assert one registration per `.md`, names/descriptions, `$ARGUMENTS` rendering, append fallback, `agent:` switchAgent, metadata shape, and preserved attachments.
  - Add a file-invariant test over `base/commands/*.md` asserting each template parses for the plugin, includes `description` and `agent`, uses `$ARGUMENTS`, and contains no `<!-- wayforge-command` marker.
  - Keep the raw `/ponytail ultra please` and non-matching prompt tests; add metadata-based ponytail tests for valid modes (`lite`, `full`, `ultra`, `off`) and invalid/absent mode.
  - Keep the session-tracker leading `/compact` count test; add metadata prompt tests counting `ponytail` and proving a prompt with both metadata and `/name` counts once.
  - Confirm `cli/tests/unit/claude.test.ts` stays green because command templates are untouched.

**Step 3: Write minimal implementation**

- Create `base/plugins/wayforge-commands/package.json` and `index.v2.js`. Use a minimal frontmatter parser for `description`/`agent` (no YAML dependency), normalize CRLF, read `.md` files in deterministic sorted order, and skip malformed files without crashing setup.
- Implement command execution as described in Step 1: guard `ctx.session.switchAgent`/`ctx.session.prompt`, preserve attachments via `...prompt`, and attach the `{ wayforge: { command, arguments } }` metadata contract.
- In `base/plugins/ponytail/ponytail.v2.mjs`, extend the prompt hook to read `event.metadata.wayforge` first (parsing `.arguments` for a valid mode) and keep the existing raw `/ponytail ...` leading-slash fallback. Update the hook comments; do not edit the V1 entrypoint.
- In `base/plugins/session-tracker/index.v2.js`, extend the prompt hook to count `event.metadata.wayforge.command` once when present, falling back to the existing leading `/name` regex only when metadata is absent. Update the hook comments; do not edit the V1 entrypoint.

**Step 4: Run test to verify pass**

Run: `npx vitest run cli/tests/unit/plugin-entries.test.ts cli/tests/unit/claude.test.ts` and `node --check base/plugins/wayforge-commands/index.v2.js && node --check base/plugins/ponytail/ponytail.v2.mjs && node --check base/plugins/session-tracker/index.v2.js`
Expected: all targeted tests pass; command registration, template rendering, agent routing, metadata handoff, and raw prompt fallback are covered; syntax checks pass.

**Step 5: Commit**

`git add base/plugins/wayforge-commands base/plugins/ponytail/ponytail.v2.mjs base/plugins/session-tracker/index.v2.js cli/tests/unit/plugin-entries.test.ts`
`git commit -m "feat(plugins): register V2 commands through command transform (Issue #279)"`

### Task 3: Wire OpenCode V2 installs to plugin-owned commands

**Objective:** Register `wayforge-commands` by default for OpenCode V2, remove the OpenCode `.opencode/commands` markdown pointer, and migrate existing managed installs so plugin-owned commands are not overridden by markdown commands.

**Files:**
- Modify: `cli/src/lib/layout.ts`
- Modify: `cli/src/lib/pointers.ts`
- Modify: `cli/src/lib/config-gen.ts`
- Modify: `cli/src/commands/install.ts`
- Modify: `cli/tests/unit/layout-shapes.test.ts`
- Modify: `cli/tests/unit/config-gen.test.ts`
- Modify: `cli/tests/unit/pointers.test.ts`
- Modify: `cli/tests/unit/plugin-entries.test.ts`
- Modify: `cli/tests/unit/migration.test.ts`
- Modify: `cli/tests/integration/install-v2.test.ts`
- Modify: `cli/tests/integration/install-layout.test.ts`
- Validate: `cli/tests/unit/layout-shapes.test.ts`, `cli/tests/unit/config-gen.test.ts`, `cli/tests/unit/pointers.test.ts`, `cli/tests/unit/plugin-entries.test.ts`, `cli/tests/unit/migration.test.ts`, `cli/tests/integration/install-v2.test.ts`, `cli/tests/integration/install-layout.test.ts`, `npm run typecheck`

**Step 1: Establish expected behaviour**

- `RUNTIME_SHAPES.opencode.pluginEntries` includes `./.agents/plugins/wayforge-commands`; OpenCode's default `plugins` array registers both `./.agents/plugins/ponytail` and `./.agents/plugins/wayforge-commands`. Kilo keeps its four V1 file entries and still registers only `./.agents/plugins/ponytail/ponytail.mjs` by default.
- OpenCode V2 pointer categories are agents only: `pointerPathsFor('opencode')` returns `['.opencode/agents']`; `isPointerPath('.opencode/commands')` is false. Kilo's `pointerPathsFor('kilocode')` remains `['.kilo/agents', '.kilo/commands']`; Claude has none.
- A fresh OpenCode V2 install keeps `.agents/commands/*.md` (the plugin's template source), creates the `.opencode/agents` pointer, does not create `.opencode/commands`, and generates `opencode.jsonc` with both plugin entries.
- Refreshing an existing OpenCode V2 install that carries a managed `.opencode/commands` pointer removes that pointer and its manifest entry while leaving `.agents/commands` intact; dry-run reports the removal without mutating. Unmanaged `.opencode/commands` content is preserved.
- A managed OpenCode config whose top-level `plugins` array does not contain every required default entry (`./.agents/plugins/ponytail` and `./.agents/plugins/wayforge-commands`) is stale according to `isRuntimeConfigStale('opencode', ...)`; a normal refresh regenerates it alongside removing the stale pointer, so the migration does not leave an install with zero wayforge commands. `--force` remains available for broader explicit refresh but is not required for this migration. Existing `isRuntimeConfigStale` fixtures that use `"plugins": []` and expect a non-stale V2 config are updated to include the required entries or assert stale.
- Kilo migration/installs still create `.kilo/agents` and `.kilo/commands`; Kilo config staleness and config output are unchanged; Claude projection is unchanged.
- Plugin inventory expectations are updated: OpenCode has five entries, Kilo has four; `wayforge-commands` is V2-only (`exports["."]` + peer, no `main`), existing dual entrypoints retain `main`, and V1 entrypoints never import `@opencode/plugin`.

**Step 2: Add or update validation**

- Update `cli/tests/unit/layout-shapes.test.ts` for the OpenCode plugin entry and runtime-specific pointer categories (or cover categories in `pointers.test.ts`).
- Update `cli/tests/unit/config-gen.test.ts` OpenCode default `plugins` assertions and `isRuntimeConfigStale` cases: a managed config with an empty `plugins` array or missing any required default plugin entry is stale (including an array containing only `ponytail`), a config with both required entries is not stale, and existing V2 fixtures using `"plugins": []` are updated; keep the Kilo snapshot unchanged.
- Update `cli/tests/unit/pointers.test.ts` so OpenCode creates only the agents pointer, no commands pointer is created, and `isPointerPath` expectations match; Kilo expectations stay unchanged.
- Update `cli/tests/unit/plugin-entries.test.ts` inventory checks for five OpenCode entries and the V2-only `wayforge-commands` package; keep V1 `main` assertions for the existing dual entrypoints.
- Update `cli/tests/integration/install-v2.test.ts` fresh-install, migration, and mixed-runtime assertions; add a refresh test seeding a managed `.opencode/commands` pointer and an old managed `opencode.jsonc` (ponytail only) and asserting the pointer is removed and untracked, `.agents/commands` remains, and the config is regenerated without `--force` to include both plugin entries.
- Update `cli/tests/integration/install-layout.test.ts` and `cli/tests/unit/migration.test.ts` OpenCode pointer assertions; retain Kilo pointer coverage. Confirm Claude projection tests remain green.

**Step 3: Write minimal implementation**

- In `cli/src/lib/layout.ts`, add `wayforge-commands` to `RUNTIME_SHAPES.opencode.pluginEntries`, replace the shared pointer-category assumption with a runtime-specific helper (OpenCode: `agents`; Kilo: `agents` + `commands`), and add a named constant for the retired `.opencode/commands` pointer (for example `RETIRED_OPENCODE_COMMAND_POINTER`) so `install.ts` does not hardcode the literal. Keep `pointerPathsFor`/`isPointerPath` derived from the helper.
- In `cli/src/lib/pointers.ts`, iterate the runtime-specific pointer categories instead of the shared constant.
- In `cli/src/lib/config-gen.ts`, extend `DEFAULT_PLUGIN_NAMES` with `wayforge-commands` (filtering keeps Kilo at ponytail only), then extend `isRuntimeConfigStale('opencode', ...)` so a managed config whose top-level `plugins` array lacks any default OpenCode plugin entry (reusing the same default-plugin helper, not duplicating names) is stale. Do not change Kilo staleness or config output.
- In `cli/src/commands/install.ts`, during refresh for `opencode`, handle a manifest-managed pointer at the retired constant that targets `.agents/commands` before the generic manifest loop: remove it with the junction-aware `rm()` helper (or log the dry-run removal), skip it in the refresh loop, and exclude it from legacy cleanup/residual reporting so it is removed once and not re-tracked. Do not remove unmanaged directories/files. The ordinary config refresh path then regenerates the config because the updated staleness check reports the missing default plugin entry; do not require `--force` for this migration.
- Update the affected tests listed above; do not change V1/Kilo or Claude behavior.

**Step 4: Run test to verify pass**

Run: `npx vitest run cli/tests/unit/layout-shapes.test.ts cli/tests/unit/config-gen.test.ts cli/tests/unit/pointers.test.ts cli/tests/unit/plugin-entries.test.ts cli/tests/unit/migration.test.ts cli/tests/integration/install-v2.test.ts cli/tests/integration/install-layout.test.ts` and `npm run typecheck`
Expected: all targeted tests and typecheck pass; OpenCode generates both plugin entries, refresh regenerates a stale managed config without `--force`, and no `.opencode/commands` pointer remains; Kilo and Claude expectations are unchanged.

**Step 5: Commit**

`git add cli/src/lib/layout.ts cli/src/lib/pointers.ts cli/src/lib/config-gen.ts cli/src/commands/install.ts cli/tests/unit/layout-shapes.test.ts cli/tests/unit/config-gen.test.ts cli/tests/unit/pointers.test.ts cli/tests/unit/plugin-entries.test.ts cli/tests/unit/migration.test.ts cli/tests/integration/install-v2.test.ts cli/tests/integration/install-layout.test.ts`
`git commit -m "feat(cli): wire plugin-owned OpenCode v2 commands (Issue #279)"`

### Task 4: Make token-counter V2 load without gpt-tokenizer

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

### Task 5: Record memory and revalidate the fixes

**Objective:** Persist the new contracts and validation evidence in durable memory, update the parent plan status notes, and run the automated and human-owner validation closure for the four fixes.

**Files:**
- Modify: `docs/ai/decisions/ADR-0051-opencode-v2-runtime-shape.md`
- Modify: `docs/ai/decisions/ADR-0046-generic-agents-artifact-directory.md` (dated OpenCode V2 pointer amendment note; keep historical decisions intact)
- Modify: `docs/ai/decisions/ADR-0018-ts-plugin-migration-analysis.md` (closure note for follow-up #6: OpenCode command registration reassessment)
- Modify: `docs/ai/architecture.md`
- Modify: `README.md`
- Modify: `docs/ai/logs/2026-12.md`
- Modify: `docs/ai/plans/2026-10-22_171638-issue-226-opencode-v2-runtime.md` (cross-reference the fixes and validation results; do not mark Plan B completed if human revalidation remains outstanding)
- Modify: `docs/compatibility-matrix.md` only if the recorded runtime evidence changes a pending note; do not mark rows verified without human evidence
- Validate: full `make check` (or the repo's equivalent Windows validation set as recorded in prior tasks)

**Step 1: Establish expected behaviour**

- ADR-0051 records the real OpenCode version output format and the parser contract/residual risk from Task 1 (optional single command token; bare/v-prefixed unchanged; garbage `undefined`; `<word> <digits>` can now parse and multi-word prefixes stay unparsable), the native V2 command ownership contract (`wayforge-commands` plugin, `ctx.command.transform`, supported template fields `description`/`agent`/`$ARGUMENTS`, prompt metadata `{ wayforge: { command, arguments } }`, ponytail/session-tracker metadata consumption with raw `/name` fallback, no HTML markers), the OpenCode V2 pointer change (`.opencode/agents` only; stale managed `.opencode/commands` cleanup; `.agents/commands` remains the shared template source), the staleness amendment (managed OpenCode configs missing required default plugin entries are stale; plain refresh regenerates them; `--force` remains broader), the default plugin registration change (ponytail + wayforge-commands for OpenCode V2; Kilo unchanged), the V2-only plugin exception and `wayforge.commands` stable id in Decision 4 (no `main`), the prompt hook's documented non-exactly-once residual, the `token-counter` lazy dependency contract / chosen D1 outcome, and the updated validation status. Its supersession/amendment line covers ADR-0046 Decision 3 for `--runtime opencode`.
- ADR-0046 Decision 3 carries a dated amendment note for the OpenCode V2 agents-only pointer set; ADR-0018 records that its command-registration follow-up #6 was reassessed and executed through the V2 command plugin. Historical decisions stay intact.
- `docs/ai/architecture.md` and `README.md` accurately describe plugin-owned V2 commands, the OpenCode/Kilo pointer difference (including the command-delivery matrix rows that currently say "through the pointer" for OpenCode), default plugin registration, version parsing, and the `token-counter` dependency requirement/limitations.
- `docs/ai/logs/2026-12.md` contains a concise entry with host, versions (OpenCode 2.6.1, Kilo 7.9.0), temporary-repo validation evidence, fixes, and remaining human validations; no unverified runtime claim is recorded.
- The parent Plan B document links this fix plan and reflects that the four validation findings are addressed; its `status` remains `in-progress` until the human runtime revalidation and maintainer closure steps are complete.

**Step 2: Add or update validation**

- Re-run the targeted suites from Tasks 1-4 and then `make check` on a clean working tree.
- Human runtime revalidation procedure (owner: `human`):
  1. With OpenCode 2.6.1 on `PATH`, run `install --repo <temp> --providers openai-compatible --model openai-compatible/kimi-k2.5 --runtime opencode --no-track --skip-node-check`; expect no `could not determine the OpenCode version` warning, `opencode.jsonc` plugins containing both `./.agents/plugins/ponytail` and `./.agents/plugins/wayforge-commands`, `.opencode/agents` pointing at `.agents/agents`, no `.opencode/commands`, and `.agents/commands` present.
  2. Start the OpenCode server in that repo and invoke `/ponytail lite` through the command route; with `ponytail` and `session-tracker` registered, verify `token_summary` reports the `ponytail` command count, a subsequent model request contains the lite instructions, and the prompt contains no HTML comment command marker. Invoke one other command (for example `/plan`) and confirm its `agent:` routing and `$ARGUMENTS` rendering. On an existing V2 install with a managed `.opencode/commands` pointer and an old ponytail-only `opencode.jsonc`, run a plain refresh (no `--force`) and confirm the pointer is removed, `.agents/commands` remains, and the config is regenerated with both `wayforge-commands` and `ponytail` plugin entries.
  3. Register `token-counter` without `gpt-tokenizer`: expect the plugin active and `count_tokens` returning the remediation message; install `gpt-tokenizer` in repo `node_modules` and expect the token table.
  4. On Kilo Code 7.9.0, confirm V1 agents/skills/commands still load through `.kilo/commands`, the shared command templates are unchanged (no markers), and `permissions:` frontmatter handling still works.
- Record exact host/version/output in ADR-0051 and the log only after the human validation runs.

**Step 3: Write minimal documentation**

- Update ADR-0051 decisions/validation with the new contracts and cross-reference this plan; amend Decisions 3, 4, 5, and 8 for the OpenCode V2 pointer set, V2-only plugin exception/`wayforge.commands` id, default plugin registration, stale plugin-entry detection, and the prompt-hook non-exactly-once residual; update its supersession/amendment line to cover ADR-0046 Decision 3 and record the Task 1 parser contract/residual risk.
- Add a dated OpenCode V2 pointer amendment note to ADR-0046 Decision 3 (preserving the historical decision text) and a closure note to ADR-0018 follow-up #6.
- Update `docs/ai/architecture.md` around V2 plugin hooks, plugin-owned commands/templates, runtime pointer categories (including the `.opencode/commands`/matrix rows that change), version detection, and token-counter dependency notes.
- Update `README.md` for default plugin registration, plugin-owned OpenCode V2 commands, pointer differences, and the `token-counter` dependency expectation/lazy-load message.
- Add the concise monthly log entry and cross-reference in the parent plan.

**Step 4: Run test to verify pass**

Run: `make check` (plus targeted suites if make is unavailable on Windows; record exact commands in the log)
Expected: typecheck, ESLint, Prettier, plugin syntax checks, and duplication checks pass; no unexpected dirty generated files in the repository.

**Step 5: Commit**

`git add docs/ai/decisions/ADR-0051-opencode-v2-runtime-shape.md docs/ai/decisions/ADR-0046-generic-agents-artifact-directory.md docs/ai/decisions/ADR-0018-ts-plugin-migration-analysis.md docs/ai/architecture.md README.md docs/ai/logs/2026-12.md docs/ai/plans/2026-10-22_171638-issue-226-opencode-v2-runtime.md`
`git commit -m "docs(memory): record OpenCode v2 validation fixes (Issue #279)"`

## Out of scope

- Implementing #273 plugin selection (`--plugins` prompt/pruning) or auto-provisioning plugin dependencies as part of plugin selection; D1 only decides the immediate `token-counter` contract. #273 must preserve `wayforge-commands` registration for OpenCode V2 or explicitly migrate command ownership.
- Vendoring or bundling `gpt-tokenizer` unless D1 chooses that alternative and the architect approves distribution/licensing changes.
- Adding HTML comment markers or any prompt-visible command marker to shared command templates.
- Changing V1 `base/plugins/ponytail/ponytail.mjs`, V1 `session-tracker/index.js`, or Kilo V1 command semantics; Kilo keeps markdown commands through `.kilo/commands` and V1 hooks, and Claude keeps its projection.
- Supporting OpenCode markdown command features beyond the currently used `description`, `agent`, and `$ARGUMENTS` fields (for example `model`, positional `$1`, or shell blocks) in the V2 command plugin; the current templates use only the supported subset.
- Removing user-authored `.opencode/commands` content; only wayforge-managed pointer entries are migrated.
- Reopening the OpenCode V2 config schema/provider translation, Claude projection, or host runtime installation beyond the fixes above.
- Marking compatibility-matrix runtime rows verified from automated/mock evidence alone.

## Risks and follow-ups

- **Required command plugin:** OpenCode V2 commands now depend on `wayforge-commands` being registered. It is added to the default OpenCode plugin list; #273 plugin selection must keep it mandatory or move command ownership. Removing it otherwise drops all `/plan`, `/init`, `/ponytail`, and other wayforge commands.
- **Command template feature parity:** the plugin supports the current `description`, `agent`, and `$ARGUMENTS` subset; future OpenCode markdown features or new command templates must stay within that subset or extend the plugin. The `base/commands/*.md` invariant test is the guard.
- **Pointer migration and user commands:** existing V2 installs carry a managed `.opencode/commands` pointer; refresh must remove it or markdown commands override plugin commands. Unmanaged user `.opencode/commands` content is preserved, but user commands with the same names can shadow plugin commands; document this limitation.
- **Managed config regeneration scope:** treating a managed `opencode.jsonc` that lacks a required default plugin entry as stale regenerates it on plain refresh even if a user edited that entry out. This follows installer ownership of managed configs (ADR-0009/ADR-0051) but must be recorded in ADR-0051 Decision 8.
- **Prompt hook non-exactly-once:** OpenCode documents that concurrent prompt submissions can run prompt hooks more than once. Session-tracker counting via prompt metadata inherits a rare double-count race (pre-existing with the leading `/name` path); record it as an ADR-0051 residual rather than adding a new mechanism now.
- **Dependency ambiguity:** lazy-loading fixes plugin load failures but leaves `count_tokens` unavailable until `gpt-tokenizer` is installed; confirm D1 explicitly. #273 should own installing or documenting plugin dependencies when selection lands.
- **Shared parser impact/residual risk:** extending `parseMajorVersion` affects the Node prerequisite parser as well as OpenCode; run `prereq.test.ts` and verify real `node --version`/`opencode --version` formats. The accepted regex also parses a message of the form `<word> <digits>` as a major and leaves multi-word prefixes unparsable; record this residual risk in ADR-0051.
- **Human validation remains required:** mock/temporary validation cannot substitute for the ADR-0051 runtime protocol; keep the parent plan in-progress and compatibility rows pending until recorded.

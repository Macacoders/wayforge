---
status: completed
created: 2026-10-22
updated: 2026-12-23
task: 7/7
sequence: B
issue: 279
parent_issue: 226
depends_on: 2026-11-02_141731-issue-226-plan-a-opencode-v2-foundation.md
required_gates:
  architect_review: true
  memory_update: true
---

# OpenCode V2 migration (Plan B) - Issue #226

**Fix plan follow-up (2026-12-21):** the three validation findings are addressed by the fix plan `docs/ai/plans/2026-12-21_194700-issue-279-opencode-v2-validation-fixes.md` (Tasks 1-3: version parsing, V2 command ownership/ponytail/session-tracker, install wiring). Point 4 (`token-counter`/`gpt-tokenizer`) is deferred to #273. Human runtime revalidation was recorded in ADR-0051 and the plan was marked validated/completed by the maintainer on 2026-12-22 (`task: 7/7`).

**Follow-up (2026-12-22):** the D2 escalation trigger fired — the human Kilo `openai-compatible` check failed (`Unrecognized request argument supplied: permissions`; Kilo forwarded the unknown `permissions:` frontmatter key to the provider as `options.permissions`). D2 (dual frontmatter) is superseded by D1 of `docs/ai/plans/2026-12-22_014758-issue-279-single-permission-frontmatter.md`: shared agents now carry only the V1 `permission:` map, which OpenCode 2.6.1 translates into equivalent V2 rules. Historical task narratives above are unchanged.

**Follow-up (2026-12-23):** post-closure review synced docs/memory, validated `wayforge-update` `ack` semver input, added `.mjs` to the Makefile plugin syntax gate, and revalidated Kilo 7.3.8/7.8.17/7.9.0 V1 hooks/lite injection plus OpenCode 2.6.1 plugin loading/context injection/session scoping. OpenCode CLI `opencode run "/ponytail lite"` used the raw fallback without `metadata.wayforge` and did not invoke `wayforge-commands.execute` (15 commands registered); the V2 command execute/metadata path was then confirmed via the OpenCode 2.6.1 API (`POST /api/session/{id}/command`, observed `execute`, `metadata.wayforge`, and lite context injection). The behavior decisions from the review (symlink residual reporting, stale plugin-array type check, switch-failure warnings, session.deleted Map cleanup) were implemented on 2026-12-23. Details in ADR-0051 and the 2026-12 log; this follow-up note does not reopen the historical Plan B task narrative.

**Validation record (2026-12-22):** the human runtime protocol in ADR-0051 was executed at the user's request (Kilo 7.9.0 `openai-compatible`/`opencode-go`, Kilo 7.8.17 `openai-compatible`, OpenCode 2.6.1 `opencode-go`; Windows host, Node v24.19.0) and recorded in ADR-0051, the compatibility matrix, and the monthly log. The optional `wayforge-update` V2 TUI toast was validated on OpenCode 2.6.1 on 2026-12-22 (Windows temp repo, `--standalone`, cache acked `notifiedVersion: "v1.0.2"`). Remaining unexercised items (runtime `AGENTS.md` memory loading, free-tier default-model behavior, stale-config regeneration without `--force`, gate asymmetry, and the Kilo V1 plugin re-check) are recorded as accepted follow-ups in ADR-0051; the plan was marked validated/completed by the maintainer on 2026-12-22 (`task: 7/7`) and #273 retains `token-counter` provisioning.

**Command model follow-up (2026-12-22):** `wayforge-commands` now parses optional frontmatter `model:` and resolves native precedence (command `model` → selected command agent's configured model → current session model), applying it with `ctx.session.switchModel` before prompting. This restores `agent: delivery` model routing on profiles where planner/delivery models differ (e.g. `--providers openai`); all shipped command templates remain `description`/`agent`/`$ARGUMENTS` only. `temperature: 0.1` for `code` remains intentionally out of scope.

**Tracking:** GitHub issue #279, child of #226. Re-planned 2026-12-17 from `develop` at `b502290` after Plan A (#278) merged. This document supersedes the deferred outline at the same path on branch `feature/issue-279-opencode-v2-migration` (commit `fd3a586`); replace that branch's outline with this file when continuing.

**Goal:** Make `--runtime opencode` emit native OpenCode 2.x configuration and plugin entrypoints into the post-#227 `.agents/` layout, while `--runtime kilocode` keeps emitting the V1-shaped artifacts Kilo Code 1.x accepts and `--runtime claude` stays unchanged. The Plan A OpenCode 2.x preflight already rejects an unsupported OpenCode major before mutation.

**Architecture:** Consume the Plan A `RuntimeShape` descriptor (`cli/src/lib/layout.ts`) instead of hardcoded `runtime === 'opencode'` conditionals. `config-gen.ts` emits native V2 top-level keys, transforms the shared provider/model/agent fragments into V2 shapes for `opencode`, keeps V1 output for `kilocode`, and validates every OpenCode sample against the refreshed vendored V2 schema. The shared `.agents/agents/*.md` tree stays single-source: each agent carries both the V1 `permission:` map (Kilo) and the ordered V2 `permissions:` list (OpenCode, which reads a file containing `permissions` as V2). Plugin packages keep their V1 entrypoints and add V2 entrypoints plus `package.json` `exports`; install refresh switches to `isRuntimeConfigStale(runtime, file)`. No per-runtime materialization of `.agents/` is introduced. (The dual-frontmatter clause was superseded 2026-12-22 by the single-permission-frontmatter plan noted above.)

**Tech Stack:** TypeScript, Node.js >= 18, Commander, fs-extra, vitest, `ajv` 8 (draft 2020-12) as a CLI dev dependency, `make check`.

**Scope classification:** `multi-task`

**Task budget rationale:** Seven tasks. The outcomes are independently reviewable: native config generation + schema refresh, shared agent frontmatter/permissions, three plugin-entrypoint slices (ponytail, token-counter, session-tracker + wayforge-update + validation), install/refresh integration, and ADR/docs. Seven is within the 6-8 range; the user confirmed the seven-task budget on 2026-12-17 (plan skill and issue #279 re-plan trigger satisfied).

## Re-plan verification (2026-12-17)

Verified against `develop` at `b502290` (Plan A merge #280); working tree clean; `make check` green (26 test files, 586 passed / 13 skipped; typecheck, ESLint, Prettier, plugin syntax, jscpd 4.46% lines / 5.64% tokens).

### Plan A handoff contract (satisfied with recorded debt)

- `cli/src/lib/layout.ts` exports `RuntimeShape`, `RUNTIME_SHAPES`, `schemaUrlFor`, `pluginEntriesFor`, `configFileFor`, `RUNTIMES = ['opencode', 'kilocode', 'claude']`. `RUNTIME_SHAPES.opencode.keys` is plural (`agents`/`providers`/`plugins`/`permissions`); `RUNTIME_SHAPES.kilocode.keys` is singular. `pluginEntries` has four entries per config runtime: ponytail, session-tracker, token-counter, and wayforge-update (added after #274 merged). `minimumOpenCodeMajor` is 2 for opencode, undefined for kilocode.
- `cli/src/lib/runtime-version.ts` exports `detectOpenCodeVersion` / `assertRuntimeSupported`; the gate is wired in `doInstall` before `initManagedManifest` and applies only to `opencode`.
- `cli/tests/fixtures/opencode-v2-config.schema.json`, `cli/tests/fixtures/README.md`, `cli/tests/helpers/schema.ts` exist; `ajv ^8.20.0` is a CLI dev dependency. The fixture is date-stamped 2026-11-02.
- `cli/src/lib/config-gen.ts` exports `isRuntimeConfigStale(runtime, file)` unwired; `isLayoutStaleConfig` still drives refresh.
- Known Plan A follow-ups this plan must resolve: `hasExactKey` is content-wide and can match nested keys/values (the V2 schema itself has a nested `permission` in `AgentConfig`); `cli/src/lib/manifest.ts` hardcodes `opencode.jsonc`/`kilo.jsonc` outside the descriptor; the schema fixture drifted upstream; `isRuntimeConfigStale` duplicates layout checks and should share scoping.

### Newer repository state since the outline

- `#274` merged before Plan A: `base/plugins/wayforge-update/**` ships, but only `ponytail` is registered in generated configs. `#273` (install-time plugin selection, open, `status:doing`) owns `--plugins`, default `ponytail`, and preservation of existing selections; it is not implemented (`cli/src/lib/plugins.ts` does not exist). `opencode.jsonc`/`kilo.jsonc` currently register only `./.agents/plugins/ponytail/ponytail.mjs` (`PLUGIN_ENTRY`).
- `#293` merged: `claude` is a supported projection runtime (`cli/src/lib/claude.ts`, `.claude/**` + `CLAUDE.md`), has no generated config file, and must remain untouched. `permissions.ts` also feeds `parseAgentPermissions` to the Claude projection.
- `#255` is still open/deferred (branch `feature/issue-231-proportionate-workflow`, not merged). Agent set is the six current agents; no `reviewer`; permissions renderer must remain agent-list driven.
- ADR numbering moved: ADR-0048 is Claude Code projection, ADR-0049 is the laberit -> openai-compatible rename, ADR-0050 is the runtime update notifier. **Plan B uses ADR-0051**.
- Upstream versions re-checked 2026-12-17: `@opencode/cli` 2.6.1, `@opencode/plugin` 2.6.2, `opencode-ai` 1.19.6. CI sets `WAYFORGE_OPENCODE_VERSION=2.6.1`. Local workstation `opencode --version` is 1.19.6 (requires the env override), `kilo --version` is 7.3.8, npm `@kilocode/cli` latest is 7.9.0, and the compatibility matrix verifies Kilo 7.8.17. Human validation targets are OpenCode 2.6.1 and Kilo 7.8.17/7.9.0.
- **Kilo Code V2 status (re-checked 2026-12-17):** a **Kilo V2 preview exists**, but no stable V2 release does. `@kilocode/cli` `latest` is 7.9.0 (`rc` 7.9.3), and its V1 line remains current. The preview is published under the `kilo-v2` dist-tag as `0.0.0-v2-393` (published 2026-12-15, separate `kilo2` binary; `0.0.0-v2-*` builds since 2026-10-28), and repo branch `kilo-v2` exists. `@kilocode/plugin` has no V2 tag/release, GitHub releases list no V2 release, and no stable V2 docs/contract were found; issue #277 remains blocked on its stable-release trigger and this plan keeps Kilo on V1.
- Live `https://opencode.ai/config.json` fetched 2026-12-17 is 81,621 bytes with 51 top-level properties; the vendored fixture is 71,236 bytes with 49. Drift: new top-level `automations` and `identities`. The fixture needs a refresh before use.
- The V2 schema accepts V1 provider syntax only under the singular `provider` alias. Under native `providers`, `Config.ProviderEncoded` rejects `npm`, `options`, model `id`, and model `options` (`additionalProperties: false`). The existing `base/config/providers/*.jsonc` fragments are V1-shaped, so native V2 config generation must translate provider/model entries, not only the top-level key.
- V2 agent files: "V1 agent frontmatter is deprecated but still translated automatically. Each file is read as one format. A file that uses any of `permissions`, `request`, `system`, or `disabled` is read as V2, and V1 fields in it, such as `tools`, `permission`, or `temperature`, are ignored with a warning." This is the basis for the dual-block decision below.
- `#279` currently has `status:doing` and `status:blocked`; its body still says pending re-plan, references ADR-0049, and targets OpenCode 2.2.5. The 2026-12-17 decisions below are confirmed; a maintainer should remove `status:blocked` and refresh the issue body (the planner cannot mutate work items).

### Confirmed decisions (2026-12-17)

1. **D1 — Plugin registration (#273):** confirmed. Keep the default registration at `ponytail` only during Plan B; `#273` owns `--plugins` selection and will complete multi-plugin activation. Add V2 entrypoints/exports for all four shipped plugins so `#273` can select any of them, but do not register session-tracker, token-counter, or wayforge-update by default.
2. **D2 — Shared `.agents/agents` frontmatter:** confirmed. Emit both blocks in each installed agent file — the V1 `permission:` map (Kilo V1) and the ordered V2 `permissions:` list (OpenCode reads the file as V2). The human Kilo 7.8.x/7.9.0 check that the unknown `permissions` key is ignored remains required; OpenCode V2 will log a deprecation warning for the ignored V1 `permission` field.
3. **D3 — Task budget:** confirmed. Seven tasks are approved.

### Required gates and external sequencing

- `architect_review: true` before implementation: confirm (a) native V2 provider/model shape translation, (b) the confirmed dual frontmatter, (c) plugin entrypoint/exports layout, (d) stale-config regeneration rule, (e) Claude runtime isolation, (f) ADR-0051 replaces ADR-0049 references and amends ADR-0046's shared-tree guidance if needed.
- `memory_update: true`: ADR-0051, architecture, compatibility matrix, README, CHANGELOG, and the month log at closure.
- Human validation is required before closure (owners: `human`): OpenCode 2.6.1 and Kilo 7.8.17/7.9.0 runtime checks in Task 6/7. Automated tests use `WAYFORGE_OPENCODE_VERSION=2.6.1`; do not depend on the host binary being V2.
- `#255` remains deferred; do not wait for it. `#273` overlapping work: D1 keeps default `ponytail`; if #273 lands first, rebase Task 1's plugin emission onto its selection resolver and preserve its default output.
- Unit/integration validation owners are `agent`; the host runtime click-through protocol in Task 6 is `human`.

## Tasks

### Task 1: Refresh the V2 schema fixture and generate native OpenCode V2 config

**Objective:** Emit schema-valid, native OpenCode 2.x config for `--runtime opencode` while keeping the `kilocode` output byte-stable as a V1 snapshot, and make `isRuntimeConfigStale` top-level-scoped.

**Files:**
- Modify: `cli/tests/fixtures/opencode-v2-config.schema.json`, `cli/tests/fixtures/README.md`
- Modify: `cli/src/lib/config-gen.ts`
- Modify: `cli/tests/unit/config-gen.test.ts`, `cli/tests/unit/schema-harness.test.ts`
- Modify: `cli/tests/integration/install-layout.test.ts`, `cli/tests/unit/migration.test.ts` (OpenCode config expectations)
- Validate: `npx vitest run cli/tests/unit/config-gen.test.ts cli/tests/unit/schema-harness.test.ts cli/tests/integration/install-layout.test.ts cli/tests/unit/migration.test.ts`

**Step 1: Establish expected behaviour**

- Refresh the fixture from `https://opencode.ai/config.json`: replace every external `https://models.dev/model-schema.json#/$defs/Model` reference structurally with `{"type": "string"}`, record the 2026-12-17 fetch date/raw and vendored sizes, and list upstream drift (new `automations`, `identities` properties). Update `README.md`; keep the fixture offline-valid.
- For `opencode`, generated config contains native keys from `RUNTIME_SHAPES.opencode.keys`: `"agents"`, `"providers"`, `"plugins"`, `"permissions"`, plus `"skills": ["./.agents/skills"]`. It must not contain top-level `"agent"`, `"provider"`, `"plugin"`, or `"permission"`.
- `"permissions"` is `[{"action":"skill","resource":"*","effect":"allow"}]`; `"plugins"` contains the selected plugin's directory entry (D1 confirmed: default `./.agents/plugins/ponytail` only, with `#273` owning selection); `"agents"` uses the existing agent fragments with the top-level key renamed and hidden entries preserved. `enabled_providers`, `model`, `small_model`, `default_agent`, and `share` stay unchanged.
- Provider/model fragments are translated for native V2: provider `npm` becomes `package` with an `aisdk:` prefix when absent; provider `options` splits into `settings` (for `baseURL` and provider settings), `headers` (for `options.headers`), and `body` when needed; model `id` becomes `modelID`; model `options` becomes `settings`; `limit` and `name` stay. Built-in providers (`openai`, `github-copilot`, `opencode-go`, `opencode`) keep only the fields V2 accepts. Verify every provider combination validates against the fixture. Keep the `{env:}` / `{file:}` absence invariant.
- For `kilocode`, output is unchanged V1: singular keys, `https://app.kilo.ai/config.json`, `"skills": { "paths": ["./.agents/skills"] }`, file plugin entry `./.agents/plugins/ponytail/ponytail.mjs`, and the V1 `"permission": { "skill": { "*": "allow" } }`. Pin the complete Kilo config with a snapshot-style equality assertion so it cannot drift.
- `isRuntimeConfigStale` keeps its managed-header and legacy-layout checks, but the native-key/legacy-key detection is top-level-scoped: keys nested inside `agents` or values in strings must not make an otherwise valid V2 config stale. Share the legacy-layout helper rather than duplicating it.

**Step 2: Add or update validation**

- Add explicit V2 key presence and V1 key absence assertions for every `generateOpenCodeJsonc` sample (schema acceptance alone cannot prove the native shape because deprecated aliases are accepted).
- Parse each OpenCode sample with `parseGeneratedConfig` and call `expectValidOpenCodeV2Config`; cover free-tier, openai, github-copilot, openai+github-copilot, opencode-go, openai-compatible, combined providers, and model overrides.
- Add a Kilo full-output snapshot/equality test; keep the existing `{env:}`/`{file:}` assertions for both runtimes.
- Add `isRuntimeConfigStale` cases for nested `"permission"` (must not be stale) and top-level singular keys (must be stale).
- Update OpenCode config expectations in `install-layout.test.ts` and `migration.test.ts` to the new shape; do not alter Kilo expectations.

**Step 3: Write minimal implementation**

- Refresh fixture/README; add transform helpers in `config-gen.ts` for the V2 provider/model block and agent block key; use `RUNTIME_SHAPES[runtime].keys`, `schemaUrlFor`, `pluginEntriesFor` (filtered by the selected plugin set), and `SKILLS_CONFIG_PATH`.
- Generate `"permissions"` as a V2 rule list for opencode and keep the V1 map for kilocode. Keep `PLUGIN_ENTRY` only if still needed for the kilocode path or replace it with a descriptor-derived helper.
- Implement a top-level key scanner for `hasExactKey` (e.g. parse or track brace depth while ignoring string contents) and reuse the shared legacy-layout check.
- Do not wire `isRuntimeConfigStale` into install in this task; leave emission changes shippable.

**Step 4: Run test to verify pass**

Run: `npx vitest run cli/tests/unit/config-gen.test.ts cli/tests/unit/schema-harness.test.ts cli/tests/integration/install-layout.test.ts cli/tests/unit/migration.test.ts`
Expected: all targeted tests pass, including schema validation and the Kilo snapshot; `npx tsc --noEmit` clean.

**Step 5: Commit**

`git add cli/src/lib/config-gen.ts cli/tests/fixtures cli/tests/unit/config-gen.test.ts cli/tests/unit/schema-harness.test.ts cli/tests/integration/install-layout.test.ts cli/tests/unit/migration.test.ts`
`git commit -m "feat(cli): emit native OpenCode v2 config (Issue #226)"`

### Task 2: Render V2 agent permissions alongside the V1 map and remove `temperature`

**Objective:** Keep the shared `.agents/agents/*.md` tree usable by both Kilo V1 and OpenCode V2 by emitting both the V1 `permission:` map and the ordered V2 `permissions:` list, and remove the unsupported `temperature` field.

**Files:**
- Modify: `cli/src/lib/permissions.ts`
- Modify: `base/agents/code.md`
- Modify: `cli/tests/unit/permissions.test.ts`
- Validate: `npx vitest run cli/tests/unit/permissions.test.ts`

**Step 1: Establish expected behaviour**

- Each installed agent frontmatter contains both blocks in YAML order after `description:`: `permission:` (existing V1 map for Kilo) and `permissions:` (ordered V2 rules for OpenCode). OpenCode reads the file as V2 because `permissions` is present; Kilo uses `permission`. D2 is confirmed: implement the dual-block approach.
- V2 rules preserve `agents.yml` order and map: `read`/`edit`/`question` unchanged; `bash -> shell`; `external_directory` unchanged; `task -> subagent`. Scalar values become one rule with `resource: "*"`. A task map becomes deny `*` followed by allow entries in file order. Omitted keys emit no rule.
- The renderer derives agents from the `agents.yml` file (no hardcoded agent names) so `#255` can add agents after rebase.
- Re-rendering strips any previous `permission:` map and `permissions:` list before inserting the new blocks (idempotent, CRLF-safe).
- `base/agents/code.md` has no `temperature:` field; no other agent has V2-rejected fields.
- Claude projection behavior is unchanged (`claude.ts` continues to read `parseAgentPermissions`; its output must not contain `permission:`/`permissions:`).

**Step 2: Add or update validation**

- Keep the V1 map assertions; add V2 expectations for planner, code, research, architect, and an agent with scalar `task: deny` and a task map: ordered rules, `shell`/`subagent` renames, `external_directory` ordering, `question` presence/absence, scalar `resource: "*"`, and list indentation/format.
- Add a test asserting both blocks are inserted after `description:`, an existing pair is replaced, and a CRLF source stays LF.
- Add an assertion that `base/agents/code.md` contains no `temperature:` and that no installed agent file contains legacy V2-rejected fields (`temperature`, `top_p`, `prompt`, `tools`, `disable`, `maxSteps`).

**Step 3: Write minimal implementation**

- Extend `permissions.ts` with an ordered V2 rule renderer and a combined block writer used by `renderAgentWithCentralPermissions`; extend the strip logic to track both `permission:` and `permissions:` blocks and indented list items. Keep `parseAgentPermissions` unchanged for Claude.
- Remove `temperature: 0.1` from `base/agents/code.md`.
- Keep `syncAgentsTreeWithPermissions` runtime-independent because the dual blocks live in the single shared tree. Do not change install call sites for permission rendering.

**Step 4: Run test to verify pass**

Run: `npx vitest run cli/tests/unit/permissions.test.ts cli/tests/unit/claude.test.ts`
Expected: permission tests pass for both blocks; Claude tests still show no permission fields in `.claude/agents/*.md`.

**Step 5: Commit**

`git add cli/src/lib/permissions.ts base/agents/code.md cli/tests/unit/permissions.test.ts`
`git commit -m "feat(cli): render OpenCode v2 agent permissions (Issue #226)"`

### Task 3: Add the ponytail V2 entrypoint and package exports

**Objective:** Make ponytail load under the OpenCode 2.x plugin API without changing its V1 entrypoint for Kilo.

**Files:**
- Create: `base/plugins/ponytail/ponytail.v2.mjs`
- Modify: `base/plugins/ponytail/package.json`
- Create/extend: `cli/tests/unit/plugin-entries.test.ts`
- Validate: `npx vitest run cli/tests/unit/plugin-entries.test.ts`

**Step 1: Establish expected behaviour**

- `ponytail.v2.mjs` default-exports `Plugin.define({ id: "wayforge.ponytail", setup(ctx) { ... } })`; it reuses `ponytail-config.js` and `ponytail-instructions.js` (no duplicated mode/instruction logic).
- The system-prompt injection maps to `ctx.session.hook("context", (event) => ...)` and pushes `{ type: "text", text }` only when the heading is absent and the mode is not `off`.
- `/ponytail <lite|full|ultra|off>` handling maps to `ctx.session.hook("prompt", ...)` (or a command transform if the plugin owns the command); verify the prompt text shape against the installed OpenCode 2.6.1 docs and record any limitation.
- The V1 `ponytail.mjs` stays unchanged and never imports `@opencode/plugin`.
- `package.json` keeps `"main": "ponytail.mjs"`, adds `"exports": { ".": "./ponytail.v2.mjs" }`, and declares both `@opencode-ai/plugin` and `@opencode/plugin` (>=2) as peer dependencies so V2 directory resolution works while Kilo continues naming `ponytail.mjs` directly.

**Step 2: Add or update validation**

- Create `plugin-entries.test.ts` with the ponytail cases: opencode descriptor entry is a directory under `base/plugins/ponytail`; `package.json` has `main` and `exports["."]` pointing at an existing V2 file; the V2 file contains `Plugin.define` and a stable id; the V1 entrypoint does not contain `@opencode/plugin`.
- Add a unit test that invokes the V2 setup with a mock context (capturing `session.hook("context")` and `session.hook("prompt")` callbacks) to assert mode switching and prompt injection without loading the runtime.

**Step 3: Write minimal implementation**

- Add `ponytail.v2.mjs` using `Plugin` from `@opencode/plugin`, sharing the existing helpers and wrapping hooks in the same try/catch non-fatal behavior as V1. Keep the V1 module intact.
- Update `package.json` fields; do not add runtime install dependencies (wayforge copies local plugin files and does not install package dependencies).

**Step 4: Run test to verify pass**

Run: `npx vitest run cli/tests/unit/plugin-entries.test.ts` and `node --check base/plugins/ponytail/ponytail.v2.mjs`
Expected: tests and syntax check pass.

**Step 5: Commit**

`git add base/plugins/ponytail/ponytail.v2.mjs base/plugins/ponytail/package.json cli/tests/unit/plugin-entries.test.ts`
`git commit -m "feat(plugins): add ponytail v2 entrypoint (Issue #226)"`

### Task 4: Add the token-counter V2 entrypoint and package exports

**Objective:** Make token-counter load under OpenCode 2.x without breaking its V1 entrypoint.

**Files:**
- Create: `base/plugins/token-counter/index.v2.js`
- Modify: `base/plugins/token-counter/package.json`
- Extend: `cli/tests/unit/plugin-entries.test.ts`
- Validate: `npx vitest run cli/tests/unit/plugin-entries.test.ts`

**Step 1: Establish expected behaviour**

- `index.v2.js` default-exports `Plugin.define({ id: "wayforge.token-counter", setup(ctx) { ... } })`; `setup` captures `ctx.location.directory` for path resolution instead of V1 `ctx.directory`.
- Both existing tools (`token_summary`, `count_tokens`) register through `ctx.tool.transform((editor) => editor.add({ name, description, input, execute }))` with JSON Schema objects (`type`, `properties`, `required`, `additionalProperties: false`) mirroring the current zod args. Reuse `gpt-tokenizer` and the existing rendering helpers; no zod import in V2.
- V1 `index.js` stays unchanged and does not import `@opencode/plugin`.
- `package.json` keeps `"main": "index.js"`, adds `"exports": { ".": "./index.v2.js" }`, keeps `gpt-tokenizer` dependency, and declares both plugin SDK packages as peers.

**Step 2: Add or update validation**

- Extend `plugin-entries.test.ts` for token-counter: descriptor entry is a directory; package `main`/`exports`/peers; V2 file contains `Plugin.define` and stable id; V1 file lacks `@opencode/plugin`.
- Add a mock-context unit test (in `plugin-entries.test.ts` or a dedicated unit test) asserting both tools are added through `tool.transform`, their JSON schemas have the expected names/required fields, and execution uses the captured directory.

**Step 3: Write minimal implementation**

- Implement `index.v2.js` with JSON Schema input definitions and structured tool results matching V1 semantics; guard errors the same way as V1. Update `package.json`; keep the V1 file intact.

**Step 4: Run test to verify pass**

Run: `npx vitest run cli/tests/unit/plugin-entries.test.ts` and `node --check base/plugins/token-counter/index.v2.js`
Expected: tests and syntax check pass.

**Step 5: Commit**

`git add base/plugins/token-counter/index.v2.js base/plugins/token-counter/package.json cli/tests/unit/plugin-entries.test.ts`
`git commit -m "feat(plugins): add token-counter v2 entrypoint (Issue #226)"`

### Task 5: Add session-tracker and wayforge-update V2 entrypoints and complete plugin-entry validation

**Objective:** Make session-tracker and wayforge-update load under OpenCode 2.x, and prove the whole shipped plugin inventory is wired for both runtimes.

**Files:**
- Create: `base/plugins/session-tracker/index.v2.js`
- Create: `base/plugins/wayforge-update/index.v2.js`
- Modify: `base/plugins/session-tracker/package.json`, `base/plugins/wayforge-update/package.json`
- Extend: `cli/tests/unit/plugin-entries.test.ts`, `cli/tests/unit/wayforge-update-plugin.test.ts`
- Validate: `npx vitest run cli/tests/unit/plugin-entries.test.ts cli/tests/unit/wayforge-update-plugin.test.ts`

**Step 1: Establish expected behaviour**

- session-tracker V2: `Plugin.define({ id: "wayforge.session-tracker", setup(ctx) })`; tools via `ctx.tool.transform` with JSON Schema; `chat.params` -> `ctx.session.hook("context", ...)` to capture the active agent (verify payload; if it does not expose the agent, derive from session events and document the limitation); `tool.execute.after` -> `ctx.tool.hook("execute.after", ...)`; `command.execute.before` -> `ctx.session.hook("prompt", ...)`; `event` -> `ctx.event.subscribe({ signal })` with cleanup; keep the in-memory `Map` state. `package.json` keeps `main: index.js`, adds `exports["."]: ./index.v2.js`, declares both peers.
- wayforge-update V2: `Plugin.define({ id: "wayforge.update", setup(ctx) })`; subscribe with `ctx.event.subscribe({ signal: controller.signal })`, trigger the existing notifier on `session.created` (or the first eligible event) fire-and-forget, return a cleanup that aborts the subscription; reuse `core.js`; preserve the affirmative `WAYFORGE_UPDATE_CHECK` gate and all no-seam/egress rules; keep V1 `index.js` (`server`) and `kilo.js` unchanged. `package.json` keeps `main: index.js`, adds `exports["."]: ./index.v2.js`, and declares `@opencode/plugin` as a peer; do not add unused peers or dependencies.
- `plugin-entries.test.ts` validates all four descriptor entries: opencode entries are directories that exist under `base/plugins/**`, each has `package.json` `exports["."]` pointing to an existing V2 entrypoint containing `Plugin.define` and a stable id, and declares the required peers; kilocode entries are files that exist; V1 entrypoints never import `@opencode/plugin`; no plugin loses `main`; the descriptor retains four entries per runtime (or the updated set from #273 if it lands first).

**Step 2: Add or update validation**

- Add V2 setup unit tests for session-tracker (hooks, tool registration, event subscription cleanup) and wayforge-update (event subscription aborts; notifier runs only when `WAYFORGE_UPDATE_CHECK` is enabled; fire-and-forget), using mocked contexts and existing notifier test helpers.
- Finalize `plugin-entries.test.ts` to cover every `RUNTIME_SHAPES` plugin entry and every shipped plugin package; update `wayforge-update-plugin.test.ts` package metadata assertions for the new `exports`/peer fields.

**Step 3: Write minimal implementation**

- Implement both V2 entrypoints reusing existing helpers; update both `package.json` files; leave V1 and Kilo entrypoints untouched.

**Step 4: Run test to verify pass**

Run: `npx vitest run cli/tests/unit/plugin-entries.test.ts cli/tests/unit/wayforge-update-plugin.test.ts` and `node --check` on each new entrypoint.
Expected: all plugin tests pass; syntax checks pass.

**Step 5: Commit**

`git add base/plugins/session-tracker base/plugins/wayforge-update cli/tests/unit/plugin-entries.test.ts cli/tests/unit/wayforge-update-plugin.test.ts`
`git commit -m "feat(plugins): add v2 entrypoints and validate plugin inventory (Issue #226)"`

### Task 6: Thread the descriptor through install/refresh and add V2 integration coverage

**Objective:** Wire runtime-aware config staleness and descriptor-derived config paths into install/refresh, and prove fresh, refresh, migration, gate, Kilo, Claude, and mixed installs end to end.

**Files:**
- Modify: `cli/src/commands/install.ts` (`isRuntimeConfigStale` call sites in the refresh loop)
- Modify: `cli/src/lib/manifest.ts` (replace hardcoded config filenames with descriptor-derived config path detection)
- Modify: `cli/tests/helpers/install.ts` (V2 env helper; keep tests independent of the host binary)
- Create: `cli/tests/integration/install-v2.test.ts`
- Modify: `cli/tests/integration/install-layout.test.ts`, `cli/tests/unit/migration.test.ts`, `cli/tests/unit/manifest.test.ts` as needed
- Validate: `npx vitest run cli/tests/integration/install-v2.test.ts cli/tests/integration/install-layout.test.ts cli/tests/unit/migration.test.ts cli/tests/unit/manifest.test.ts` and `make check`

**Step 1: Establish expected behaviour**

- The refresh loop evaluates `isRuntimeConfigStale(runtime, configPath)` for the selected and existing sibling runtime configs, preserving `--force`, unmanaged-file preservation, and the "never create a config for a runtime not installed" rule. `isLayoutStaleConfig` is either removed or delegates to the runtime-aware checks; existing `#253` migration/pointer tests stay green.
- `manifest.ts` recognizes generated config paths through `RUNTIME_SHAPES`/`configFileFor` (plus `CLAUDE.md`/`.claude/` handling) instead of literal `opencode.jsonc`/`kilo.jsonc`.
- A fresh `--runtime opencode` install with `WAYFORGE_OPENCODE_VERSION=2.6.1` writes a V2-valid `opencode.jsonc` (validated with the fixture), native agent config block, both agent frontmatter permission forms, `.opencode/agents`/`.opencode/commands` pointers, `.agents/skills`, and plugin directory entry; a second identical install produces no file changes (idempotency) and a stable manifest.
- A refresh over a post-#227 managed V1-shaped `opencode.jsonc` (singular keys, `"skills"`, `.agents` paths) regenerates to V2 shape without `--force`; a refresh over a pre-#227 `.opencode` install migrates to `.agents` and writes V2 shape.
- `WAYFORGE_OPENCODE_VERSION=1.19.6` fails before `.wayforge-managed`, `.agents/**`, or pointers are written (including dry-run per Plan A); `--runtime kilocode` keeps the V1 snapshot, `.kilo` pointers, file plugin entry, and tolerates the dual agent frontmatter; `--runtime claude` emits no config and its existing projection tests stay green; a mixed opencode+kilocode install keeps both config shapes and shared dual-frontmatter agents.
- Tests use `WAYFORGE_OPENCODE_VERSION` (`2.6.1`) and never depend on the host OpenCode binary.
- Human runtime validation (owner: `human`, required before closure): with OpenCode `@opencode/cli@2.6.1`, install into a temp repo, run the runtime, and confirm all six agents, commands, skills, and all four plugin IDs load when registered; exercise `/ponytail full`, `token_summary`, `count_tokens`, a tool call counter increment, session-tracker events, and the unregistered/registered wayforge-update gate. With Kilo 7.8.17 (or current 7.9.0), confirm V1 config loads agents, commands, skills, and V1 plugins, and confirm the extra `permissions:` frontmatter list is ignored without errors. Record host, versions, and observed output in the ADR/log; do not claim unverified behavior.

**Step 2: Add or update validation**

- Add `install-v2.test.ts`: fresh install + schema/key/frontmatter/plugin/pointer assertions; idempotency via file hashes; stale V1-shaped upgrade; legacy migration; 1.x negative gate; Kilo V1 snapshot; Claude isolation; mixed install.
- Update existing layout/migration/manifest tests only where the expected OpenCode shape legitimately changed; keep Kilo and Claude expectations pinned.
- Add a manifest test that a descriptor config path (and a future config runtime) is recognized without literal duplication.

**Step 3: Write minimal implementation**

- Replace `isLayoutStaleConfig` call sites in `install.ts` with `isRuntimeConfigStale(runtime, configPath)`, passing the loop's runtime; keep the sibling-config behavior and `ctx.force` semantics.
- Update `syncManagedPathFromManifest`'s generated-config check to use the descriptor/helper; add the test-only V2 env helper in `cli/tests/helpers/install.ts` if needed.
- Do not alter the Plan A preflight or add new runtime ids.

**Step 4: Run test to verify pass**

Run: `npx vitest run cli/tests/integration/install-v2.test.ts cli/tests/integration/install-layout.test.ts cli/tests/unit/migration.test.ts cli/tests/unit/manifest.test.ts` then `make check`
Expected: all targeted tests and full `make check` pass. Human runtime validation above remains required and is executed by the user before closure.

**Step 5: Commit**

`git add cli/src/commands/install.ts cli/src/lib/manifest.ts cli/tests/helpers/install.ts cli/tests/integration/install-v2.test.ts cli/tests/integration/install-layout.test.ts cli/tests/unit/migration.test.ts cli/tests/unit/manifest.test.ts`
`git commit -m "feat(cli): wire OpenCode v2 descriptor through install (Issue #226)"`

### Task 7: Record ADR-0051, architecture, compatibility matrix, README, changelog, and log

**Objective:** Document the supported runtime/version matrix, shared-tree frontmatter decision, plugin entrypoint layout, schema refresh procedure, and migration behavior so consumers and maintainers do not rediscover them.

**Files:**
- Create: `docs/ai/decisions/ADR-0051-opencode-v2-runtime-shape.md`
- Modify: `docs/ai/architecture.md`
- Modify: `docs/compatibility-matrix.md`
- Modify: `README.md`
- Modify: `CHANGELOG.md`
- Modify: `docs/ai/logs/2026-12.md` (or the current month at completion)
- Modify: `docs/ai/plans/2026-10-22_171638-issue-226-opencode-v2-runtime.md` (frontmatter `status: completed`, `task: 7/7`, `updated` at closure)
- Validate: `make check`

**Step 1: Establish expected behaviour**

- ADR-0051 states: `--runtime opencode` targets OpenCode 2.x (`@opencode/cli` 2.6.1 verified, `@opencode/plugin` 2.6.2) and validates native config against the refreshed 2026-12-17 schema; `--runtime kilocode` stays V1 until #277; OpenCode 1.x fails before mutation and `WAYFORGE_OPENCODE_VERSION` is the offline/CI escape hatch; `.opencode` pointers reach `.agents` agents/commands, skills use `.agents/skills`, plugins use explicit directory entries; V1 and V2 plugin entrypoints coexist with `main` + `exports["."]`; the dual-frontmatter decision and its Kilo compatibility trade-off plus OpenCode deprecation warning; the default plugin registration state and #273 sequencing; wayforge-update opt-in gate `WAYFORGE_UPDATE_CHECK`; `temperature` removed; stale V1 configs regenerate; native provider/model key translation; schema refresh procedure/date and drift (`automations`, `identities`); `enabled_providers`/`small_model` deprecated but retained; wayforge `VERSION` is unrelated to OpenCode major; Plan A/Plan B split and #255 deferral; Claude runtime isolation; human validation results.
- `architecture.md` describes the V2 config shape, shape-specific plugin entrypoints, shared agent frontmatter, stale regeneration, and the descriptor as the single source; `docs/compatibility-matrix.md` updates the OpenCode column to 2.6.1 verified only after human validation (Kilo 7.8.17/7.9.0 V1, Claude row unchanged); `README.md` documents the OpenCode 2.x requirement, version gate, config/plugin entry shape, and the V2 manual `wayforge-update` registration entrypoint; `CHANGELOG.md` records the breaking runtime/config change under `[Unreleased]`; the month log records the plan completion, deviations, human validation, and issue cleanup notes.
- Record the confirmed D1/D2 decisions and any deviations from this plan in the ADR and log; do not claim human validation that did not run.

**Step 2: Add or update validation**

- Check every changed doc link and command matches the implemented behavior; run `make check` (agent) after code/docs changes. Human validation results from Task 6 must be pasted into the ADR/log before marking the plan complete.

**Step 3: Write minimal documentation**

- Create ADR-0051 and update the five docs/log files; update plan frontmatter as the memory gate; leave the deferred outline branch's file replacement note in the close log or PR description.
- Note for the maintainer (not performed by planner/delivery): remove `status:blocked` from issue #279 and update its stale OpenCode 2.2.5/ADR-0049 references (the seven-task budget is confirmed).

**Step 4: Run test to verify pass**

Run: `make check`
Expected: green. Confirm the compatibility matrix only marks runtime checks verified when human results are recorded.

**Step 5: Commit**

`git add docs/ai/decisions/ADR-0051-opencode-v2-runtime-shape.md docs/ai/architecture.md docs/compatibility-matrix.md README.md CHANGELOG.md docs/ai/logs/2026-12.md docs/ai/plans/2026-10-22_171638-issue-226-opencode-v2-runtime.md`
`git commit -m "docs(memory): record OpenCode v2 migration (Issue #226)"`

## Out of scope

- Per-runtime materialization of `.agents/**` for OpenCode/Kilo (D2 confirmed the shared dual-frontmatter approach; projection would need an eighth task and ADR-0046 amendment).
- Installer plugin selection (`--plugins`, interactive prompt, pruning) owned by #273.
- Changes to the update-notifier behavior or its egress/privacy rules; only its V2 entrypoint is added.
- Migrating consuming repositories' already-committed configs in place.
- Supporting OpenCode 1.x under `--runtime opencode`; reopening Plan A's version gate, schema harness design, or descriptor shape.
- Removing/replacing deprecated `enabled_providers` / `small_model`.
- Reopening `.kilo/**` routing (#227), Claude projection (#293), or legacy release installers.
- Waiting for #255; it rebases after #226 and adapts permissions/plan format then.
- Kilo Code V2 migration (#277).

## Risks and follow-ups

- **D1 resolved (2026-12-17):** keep `ponytail` as the default registration; `#273` completes multi-plugin selection. Add V2 entrypoints/exports for all four shipped plugins but do not register the others by default.
- **D2 resolved (2026-12-17):** implement dual `permission:` map + `permissions:` list frontmatter. Residual risk: it relies on Kilo 7.8.x/7.9.0 ignoring the unknown `permissions` frontmatter and OpenCode V2 accepting the V1 `permission` map with a warning; if the human Kilo check fails, stop and escalate/choose an alternative before Task 2 closes.
- **D3 resolved (2026-12-17):** seven tasks confirmed.
- **Kilo V2 preview:** the `kilo-v2` dist-tag (`0.0.0-v2-393`, `kilo2` binary) and branch `kilo-v2` are a preview only — no stable release, `@kilocode/plugin` V2 tag, or documented contract; do not infer V2 support from it and keep Kilo on V1 per issue #277.
- **V2 plugin API drift:** verified against current 2.6.x migration docs (`Plugin.define`, `ctx.tool.transform`, `ctx.session.hook`, `ctx.tool.hook`, `ctx.event.subscribe`); exact hook payloads for session-tracker/ponytail must be verified in Task 5/6 human smoke.
- **Local plugin dependencies:** V2 local plugin resolution of `gpt-tokenizer`/peer packages is unverified; document if a global/parent install is required.
- **Schema drift:** the 2026-12-17 fixture is point-in-time; record the refresh date and rerun tests on any future refresh.
- **Workstation runtime:** local OpenCode is 1.19.6 and Kilo is 7.3.8; tests must use `WAYFORGE_OPENCODE_VERSION=2.6.1`, and human validation needs OpenCode 2.6.1 / Kilo 7.8.17 or 7.9.0 installed.
- **Plan file location:** this re-planned document is on `develop` working tree; the existing deferred outline lives on `feature/issue-279-opencode-v2-migration` (`fd3a586`). Replace that branch's file (or rebase onto this) before delivery to avoid a same-path conflict.

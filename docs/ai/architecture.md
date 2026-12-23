# AI Configuration Architecture

## Scope

This repository provides reusable OpenCode source configuration and installs generated project-local runtime output for target projects.

## Runtime Boundary

- OpenCode (default), Kilo Code, and Claude Code are supported AI runtimes, selectable at install time via the `--runtime` parameter (`opencode`, `kilocode`, `claude`).
- Guided interactive installs are handled by the TypeScript CLI only (`wfg interactive`); non-interactive installs use `wfg install --repo <path>`. Users first install the CLI via the one-shot installer (`curl | sh` / `irm | iex`), then install configuration into each target repository. `wfg install --repo` requires Node.js >= 18 on PATH (the one-shot installer provisions it user-locally when missing).
- Supported provider sets during installation include `free-tier` (default for opencode), `openai`, `github-copilot`, `openai-compatible`, `opencode-go`, and comma-separated combinations of those providers (e.g. `openai,openai-compatible`, `opencode-go,openai-compatible`). `free-tier` is only available for the opencode runtime and installs the default OpenCode structure without configuring an external provider.
- OpenAI authentication is handled in OpenCode with `/connect` (ChatGPT Plus/Pro or Azure credentials).
- GitHub Copilot authentication is handled in OpenCode with `/connect` (device login flow).
- `openai-compatible` is configured via `OPENAI_BASE_URL` and `OPENAI_API_KEY`, both required in the process environment before launch (a project `.env` file is not picked up). Both runtimes emit the same unified provider shape — `env: ["OPENAI_API_KEY"]` + `options.baseURL: "${OPENAI_BASE_URL}"` — and generated project config never emits `{env:}`/`{file:}` references (invariant, candidate for a future ADR). This avoids Kilo's trusted-config guard: project-level `kilo.jsonc` is untrusted and rejects active `{env:VAR}` references. Fallback if Kilo stops honoring project-level `provider.env`: move `options` with `{env:...}` into the trusted global `~/.config/kilo/kilo.jsonc` (manual; the installer never writes it). A missing variable leaves `${VAR}` literal and the request fails loudly; see README for setup. Each model entry uses a neutral key and sets `id` to the endpoint's real model ID, so `/models` and model references stay neutral while requests send the upstream identifier.
- Model IDs are recommendations and may need adjustment with `/models` depending on account availability.
- Claude Code manages its own authentication, so `--providers` is ignored for `--runtime claude`. `--model` accepts a Claude alias (`sonnet`, `opus`, `haiku`, `fable`), `inherit` (default; subagents follow the session model), or a full Claude model ID; OpenCode provider IDs are rejected for Claude and `--small-model` is rejected because Claude Code has no small-model concept (ADR-0048).
- The default OpenAI model policy uses the current configured OpenAI model set (`openai/gpt-6-sol` plus lightweight `openai/gpt-5.6-luna`) and keeps installer defaults aligned with the provider fragment.
- Generated `opencode.jsonc` (or `kilo.jsonc` for Kilo Code) is the provider/model brain for each target repository and centralizes per-agent model assignments under `agents` for OpenCode (native V2 keys: `agents`, `providers`, `plugins`, `permissions`, plus the `skills` array) and under `agent` for Kilo Code (V1 keys: `agent`, `provider`, `plugin`, `permission`, `skills.paths`). The descriptor `RUNTIME_SHAPES` (`cli/src/lib/layout.ts`) is the single source for config files, schema URLs, key names, and plugin entries (ADR-0051).
- Generated runtime config includes `enabled_providers` based on installer provider selection. Agent presets (`balanced`, `fast`, `thorough`) were removed (ADR-0015); the interactive installer instead offers a model preset choice (installer defaults vs faster responses).
- Users can switch providers interactively: `/model openai/gpt-6-sol`, `/model github-copilot/gpt-5.4`, `/model openai-compatible/kimi-k2.6`, `/model openai-compatible/kimi-k2.7-code`, or `/model opencode-go/deepseek-v4.1-flash`.

## Installed Surface

### Installer (CLI)

The installer surface is a TypeScript CLI under `cli/src/`, distributed as a prebuilt binary plus a static source snapshot.

- **Framework**: TypeScript + Commander for argument parsing
- **Source**: `cli/src/index.ts` (entrypoint), `cli/src/commands/` (install, uninstall, update, upgrade, interactive), `cli/src/lib/` (shared libraries)
- **Binary compilation**: `make cli-binary` produces a standalone executable via `bun build --compile` (~100MB)
- **One-shot installer**: `install/install.sh` (POSIX) and `install/install.ps1` (PowerShell 5.1+) download the compiled binary and share archive into a dedicated prefix and register `bin` on the user PATH. Both installers verify the platform binary and share archive SHA-256 against the release's `wayforge-checksums.txt` before any prefix mutation; a mismatch or missing entry aborts with the prefix untouched, while releases predating the checksum asset (HTTP 404 only) warn and install unverified; any other checksum download failure aborts. When Node.js >= 18 is absent (or too old), the installer provisions a pinned user-local Node.js into the prefix (`node/`) and adds it to PATH; `--skip-node-check` / `-SkipNodeCheck` bypasses this. No administrator privileges are required.
- **Dedicated prefix / layout**:
  - Linux / macOS: `~/.wayforge`
  - Windows: `%LOCALAPPDATA%\wayforge`
  - Layout: `bin/wfg` (`wfg.exe` on Windows), `node/` (provisioned Node.js, when installed), `share/wayforge/base/**`, `share/wayforge/VERSION`, and `installed-projects.json`
- **Release workflow**: `.github/workflows/release.yml` builds binaries for linux-x64, linux-arm64, darwin-x64, darwin-arm64, win32-x64, win32-arm64, produces share archives (`wayforge-share-<version>.tar.gz` / `.zip`), generates `wayforge-checksums.txt` (SHA-256 over every binary and both share archives), and uploads `install.sh` / `install.ps1` as release assets
- **Update and upgrade**: `wfg update` reports the current and latest versions without downloading or writing anything; `wfg update` is reserved for the CLI release check (#238's managed-project refresh must adopt a different verb). `wfg upgrade` (installed binaries only) resolves the latest release, prompts unless `--yes`, downloads the platform binary, share archive, and `wayforge-checksums.txt`, verifies both SHA-256 hashes before changing the installed binary or `share/wayforge` contents, then replaces `share/wayforge` and `bin/wfg[.exe]` with `*.old-<pid>` backups and rollback; stale backup/temp artifacts are cleaned only after verification on the replacement path (older than 7 days). Commands other than `update`/`upgrade` never check for releases, and there is no CLI automatic notice or cache. From a source checkout `wfg upgrade` refuses and points at `git pull` or the one-shot installer.

- **Update notifier plugin (opt-in, runtime-only)**: `base/plugins/wayforge-update/**` ships a shared notifier core (`core.js`) with two thin entrypoints — OpenCode named `server` export (`index.js`) and Kilo Code default `{ id: 'wayforge-update', server }` descriptor (`kilo.js`), plus OpenCode 2.x server (`index.v2.js`), TUI (`tui.js`), and RPC (`rpc.js`) parts loaded through the package `exports`. It is disabled by default and default installs are unchanged: the installer copies the files into `.agents/plugins/wayforge-update/` but does not register them (OpenCode V2 registers ponytail + wayforge-commands by default; Kilo registers ponytail only; other plugins stay unregistered until #273 installer plugin selection). Until then, activation is manual: add `./.agents/plugins/wayforge-update` (directory entry in the `plugins` array of `opencode.jsonc`, OpenCode 2.x V2 entrypoint `index.v2.js` via `exports["."]` + `Plugin.define`) or `./.agents/plugins/wayforge-update/kilo.js` (file entry in the `plugin` array of `kilo.jsonc`, Kilo V1) — and `--force` regenerates the config, so the manual entry must be re-applied after it. Even when registered, the check runs only when `WAYFORGE_UPDATE_CHECK` is `1` or `true` (trimmed, case-insensitive); unset/empty/`0`/`false`/other keeps it disabled (no cache read, no fetch, no toast). When enabled, the release check runs at most once per 24 hours per user cache (a fresh cache answers later checks without a network request; failed lookups still advance `lastChecked`) in the background, so the TUI and sessions are never blocked, and the toast points at `wfg upgrade`. Egress is constrained: the release root is the constant `https://github.com/Macacoders/wayforge/releases`, the redirect must be HTTPS on `github.com` under `/Macacoders/wayforge/releases/tag/`, the response body is cancelled, and the `User-Agent` is the constant `wayforge-update-notifier` (the installed version is never sent). The plugin owns its own cache (`<user cache>/wayforge/update-notifier.json`, written atomically via temp file + rename) and never reads or writes CLI state — this is not the CLI cache withdrawn by ADR-0047. All network/cache/toast failures are silent no-ops and never block the session; the notifier only informs and never mutates the install or project. On OpenCode 2.x, the server part (`index.v2.js`, `Plugin.define`, `ctx.event.subscribe` on `session.created`, plus the location-scoped `wayforge.update` RPC) owns the gate/cache/fetch and runs with `client: null` (server plugins have no direct toast surface), while the TUI part (`tui.js`, `@opencode/plugin/tui`) calls the RPC and shows the toast via `context.ui.toast.show` when the TUI opens (`setup`) and again on each `session.created`; the toast is deduped per version by durable TUI storage, in-memory state, and the server cache `notifiedVersion` ack, so a new session (`/new`) re-evaluates the cached check without re-fetching within 24 hours or repeating the toast. V1 OpenCode (`index.js`) and Kilo Code keep the `session.created` → `checkAndNotify()` path with `client.tui.showToast` (fire-and-forget). Headless/CLI-only runs remain silent; visual toast validated on OpenCode 2.6.1 on 2026-12-22 (Windows host, temp repo, `--standalone`, provider `opencode-go`; cache acked `notifiedVersion: v1.0.2`) per ADR-0050/ADR-0051. See [ADR-0050](decisions/ADR-0050-runtime-update-notifier.md).

Reusable versioned source lives in this repository under `base/`. `base/{agents,commands,skills,plugins}` are installed content; `base/{config,permissions}` are generation inputs that are read and never installed.

Agent permissions are centrally maintained in `base/permissions/agents.yml`. The installer renders those permissions into installed `.agents/agents/*.md` frontmatter because OpenCode consumes native agent metadata and does not natively import shared permission fragments from secondary files. Each shared agent file carries only the V1 `permission:` map, rendered from `base/permissions/agents.yml`: Kilo consumes it directly, and OpenCode 2.x translates it into equivalent V2 rules (ADR-0051, amended 2026-12-22); no per-runtime materialization. `temperature` was removed from `code` (V2 schema rejects it, ADR-0051). The Claude projection still uses `parseAgentPermissions` and carries no permission fields (ADR-0048).

Target projects receive one canonical installed tree plus runtime indirection:

- `.agents/agents/**`, `.agents/commands/**`, `.agents/skills/**`, `.agents/plugins/**` — canonical installed artifacts
- `opencode.jsonc` / `kilo.jsonc` (generated per install); skills point at `.agents/skills` (OpenCode `skills` array, Kilo `skills.paths`), and plugin entries point at `./.agents/plugins/ponytail` and `./.agents/plugins/wayforge-commands` (OpenCode V2 directory entries) / `.agents/plugins/ponytail/ponytail.mjs` (Kilo V1 file entry). The `wayforge-update` notifier plugin is installed under `.agents/plugins/wayforge-update/` but is not registered by the installer; see the update-notifier bullet above for the interim manual-registration path.
- `.opencode/agents` — OpenCode directory pointer to `.agents/agents` (relative symlink; Windows junction fallback). The `.opencode/commands` pointer is retired: OpenCode V2 commands are plugin-owned (see the ponytail/plugin bullet below), while `.agents/commands` remains the shared template source for the `wayforge-commands` plugin, Kilo, and Claude.
- `.kilo/agents` + `.kilo/commands` — Kilo Code directory pointers to `.agents/` (Kilo no longer reads `.opencode/`)
- `.claude/agents/**`, `.claude/commands/**`, `.claude/skills/**`, `CLAUDE.md` — Claude Code projection generated at install time from `base/**` (ADR-0048): six agents with translated frontmatter, generated skills for the 9 colliding command+skill names (skill-first policy; the command's `agent:` routing is re-attached as a role line and `$ARGUMENTS` gets an explicit section), generated command files for the 6 command-only names, and skill-only entries linked into `.agents/skills` (relative symlink, junction fallback, managed-copy fallback). `CLAUDE.md` imports `@AGENTS.md`; no workflow rules are duplicated.
- `AGENTS.md` (repo-specific entrypoint generated/curated per repository)
- `.wayforge-managed` (manifest of managed paths, including pointer entries)
- The ponytail plugin (`.agents/plugins/ponytail/ponytail.mjs`) injects the reuse-first ladder into the system prompt and keeps intensity mode per session in memory (never persisted to disk or carried across sessions/projects; `PONYTAIL_DEFAULT_MODE` is the default for sessions without an explicit `/ponytail` mode). OpenCode 2.x (V2, ADR-0051): `ctx.session.hook("context")` mutates `event.system` and `ctx.session.hook("prompt")` reads `event.prompt.text`; the V1 `config` hook (`skillsDir`) is dropped because skills come from the generated config's `skills` array. Kilo Code (V1) keeps the `experimental.chat.system.transform` + `command.execute.before` hooks, scoped by `input.sessionID`. Per-session ponytail overrides and session-tracker accumulators are cleared on `session.deleted` in both V1 (`event` hook) and V2 (`ctx.event.subscribe`). Disable with `/ponytail off` or `PONYTAIL_DEFAULT_MODE=off`. `base/commands/ponytail.md` is consumed by OpenCode V2 (`wayforge-commands`) and Kilo V1 (`.kilo/commands`), where the ponytail plugin is registered by default; Claude Code projects the colliding name from the ponytail skill body (the command body is not emitted), and Pi does not load commands.
- Default plugin registration (ADR-0051 Decision 5, amended 2026-12-21): OpenCode V2 registers `./.agents/plugins/ponytail` **and** `./.agents/plugins/wayforge-commands`; Kilo registers only ponytail. The V2-only `wayforge-commands` plugin (stable id `wayforge.commands`, no V1 `main`) registers the installed `.agents/commands/*.md` templates through the native `ctx.command.transform` API, preserving `description`/`agent`/`model`/`$ARGUMENTS` behavior (model precedence: command `model` → configured command agent model → current session model, applied via `ctx.session.switchModel`; switch failures are isolated so the prompt is still submitted), and passes command identity to ponytail and session-tracker through prompt-admission metadata (`{ wayforge: { command, arguments } }`); both consumers read that metadata and fall back to a raw `/name` prompt match. No HTML command markers are injected. V1 and V2 plugin entrypoints share pure helpers under `base/plugins/lib/` (`render-table.js`, `subscribe-events.js`, `session-summary.js`, `file-scan.js`) instead of duplicating them.
- `parseMajorVersion` (`cli/src/lib/version.ts`) accepts the real `opencode --version` output (`opencode v2.6.1`): an optional single command-name token, optional `v`, then major digits; bare/v-prefixed inputs are unchanged and garbage returns `undefined`. Residuals: a `<word> <digits>` message can parse as a major, multi-word prefixes stay unparsable, and the parser is shared with the Node prerequisite check.
- `token-counter` remains shipped but unregistered by default, as it was in V1 (the installer has never registered it or provisioned `gpt-tokenizer` into consuming repos); its dependency/load fix is deferred to #273 (plugin selection/provisioning).

`.agents/` is the single source of installed content; `.opencode/` and the generated pointer directories under `.kilo/` contain only runtime indirection. Pi reads `.agents/skills/**/SKILL.md` natively and needs no installer step. Claude Code is the exception: its translated projection is generated (ADR-0048, amending ADR-0046 Decisions 3, 6, and 7), while OpenCode/Kilo keep pointers plus generated config and per-runtime materialization of `.agents/` remains future work for them.

### Claude Code projection

The Claude surface is generated from `sourceDir/base/**` at install time — the same source as the generated configs — and is a build artifact, not a second source; there is no `base/claude/**` mirror. The cross-runtime matrix:

| Name type | OpenCode | Kilo Code | Claude Code |
| --- | --- | --- | --- |
| Colliding command + skill (9) | commands registered from `.agents/commands/*.md` by the `wayforge-commands` plugin (no `.opencode/commands` pointer); skills via `opencode.jsonc` | `.kilo/commands` pointer + `.kilo/agents` pointer; skills via `kilo.jsonc` | Generated `.claude/skills/<name>/SKILL.md` with role line and `$ARGUMENTS`; **no** `.claude/commands/<name>.md` |
| Command-only (6) | registered from `.agents/commands/<name>.md` by the `wayforge-commands` plugin (no pointer) | same through the `.kilo` pointer | Generated `.claude/commands/<name>.md` |
| Skill-only (4) | `.agents/skills/<name>/SKILL.md` via `opencode.jsonc` | same via `kilo.jsonc` | `.claude/skills/<name>` link to `.agents/skills/<name>` (symlink → junction → managed copy) |
| Memory | `AGENTS.md` (managed) | `AGENTS.md` (managed) | `CLAUDE.md` importing `@AGENTS.md` (managed) |
| Plugins | `.agents/plugins/**` via generated config | same via `kilo.jsonc` | n/a — no plugin projection; ponytail plugin port is a follow-up |

The projection is additive and isolated: it writes only `.claude/**` and `CLAUDE.md` plus manifest entries, and never edits `base/**`, `.agents/**`, or the OpenCode/Kilo surfaces. Permission translation, the accepted-loss register, and the collision policy are recorded in ADR-0048.

### AGENTS.md vs docs/ai/README.md Relationship

- **AGENTS.md**: Practical repo-specific entrypoint for AI agents. Installed as a managed file (customizable per repository). Contains project-specific guidance, build/test commands, and conventions. Workflow and engineering rules are delegated to the `planner` agent (single source of truth). Read this first when starting work in a repository.
- **docs/ai/README.md**: Durable AI memory index. Persistent across work sessions. Contains architecture, decisions, plans, and logs. Load when the task touches structure, boundaries, or historical decisions.
- **Relationship**: AGENTS.md is the "how to work in this repo" guide; docs/ai/README.md is the "what we've decided and built" memory. Both use progressive disclosure.

The `.agents/` directory and generated runtime pointers in consuming repositories are local/generated runtime output, not the reusable source-of-truth for this repository.

## Repository-Self Editing Rule

- In the `wayforge` repository itself, durable workflow changes should normally be made in `base/**`, `base/AGENTS.md`, and the installer scripts.
- Root `.agents/`, `.opencode/`, `.kilo/agents`, `.kilo/commands`, `opencode.jsonc`, and `kilo.jsonc` are local/generated artifacts and are gitignored in this repository. Do not blanket-ignore `.kilo/` because it may hold user-authored Kilo configuration.
- `base/AGENTS.md` is now a general Coldtea-shaped template (project sections + `[FILL IN]` placeholders + a fixed `## Working with wayforge` section) used for onboarding target repositories.
- `/init` (overriding the built-in command) + `research` are responsible for full onboarding: scaffolding/populating `docs/ai/` and filling each target repository root `AGENTS.md`.
- Root `AGENTS.md` in this `wayforge` repository is curated repo-specific guidance and may be tracked/updated directly when repository guidance changes.

The installer must not overwrite unmanaged existing files by default and supports dry-run preview. With force enabled, it refreshes the managed `.agents/` tree (`.agents/agents`, `.agents/commands`, `.agents/skills`, `.agents/plugins`), regenerates runtime config, and repairs runtime pointers when encountered.

Stale-config regeneration is runtime-aware: `isRuntimeConfigStale(runtime, configPath)` (`cli/src/lib/config-gen.ts`, ADR-0051) flags a managed config that still describes the legacy layout (names `.opencode/` paths or lacks a `skills` key) or — for opencode — misses the native V2 keys (`agents`/`providers`/`plugins`/`permissions`) or carries present V1 singular keys (`agent`/`provider`/`plugin`/`permission`) or — for opencode — misses the required default plugin entries (`./.agents/plugins/ponytail` and `./.agents/plugins/wayforge-commands`) or contains a non-string plugin entry; a plain refresh (without `--force`) regenerates such stale managed configs, while `--force` remains the broader overwrite path; the check strips the managed header comment line and parses the remaining body as strict JSON (an unparsable or commented body is treated as stale), so nested keys and object-form plugin entries are handled precisely. `--force` governs only the selected runtime's config; a wayforge-owned stale sibling config is regenerated, a user-authored sibling is never overwritten, and no config is created for a runtime that is not installed. Config path detection is descriptor-derived (`isGeneratedConfigPath` in `layout.ts`); the former `isLayoutStaleConfig` helper was removed.

Portable workflow helpers used by shared commands should be packaged under `base/skills/**` so they are installed to `.agents/skills/**` and available through the installed surface; consuming repositories should not require a top-level `scripts/` directory for those helpers.

### GitHub shared-task credentials

`/issue` keeps GitHub API calls in the TypeScript helper and resolves its
credential in this order: `GITHUB_TOKEN`, `GH_TOKEN`, then an internal
`gh auth token` lookup. A fine-grained, repository-scoped PAT needs Issues and
Pull requests read/write plus Contents read access for PR operations; `gh auth
login` is the alternative for a machine-wide CLI credential. Inject either
environment variable through a secret manager, direnv, or keyring-backed
environment integration, never through versioned files or agent prompts.

```bash
gh auth login
npx tsx .agents/skills/shared-task/scripts/gh-issue.ts check
```

The helper alone invokes `gh auth token` and never emits its credential output.
Existing `.gh-config/github-token.json` and `.gh-config/app.yml` files are
legacy artifacts: the helper neither reads nor cleans them up, so users migrate
by configuring one of the supported credential sources and validating with the
helper's `check` operation.

### Installed Projects Tracking

`installed-projects.json` lives in the per-user wayforge prefix (`~/.wayforge/installed-projects.json` on Linux/macOS, `%LOCALAPPDATA%\wayforge\installed-projects.json` on Windows). It is excluded from version control via `.gitignore`.

- **Format**: Structured JSON with `schemaVersion` and `projects` array. Each entry contains:
  - `projectId`: UUIDv4 identifying the logical project. Stored in `.wayforge-managed` as `project_id: <uuid>` so the installer can recognize the same project after a rename or move.
  - `name`: Project directory basename.
  - `path`: Canonical absolute path (Windows-native format `C:\DEV\project` on WSL).
  - `lastUpdated`: ISO 8601 timestamp of the install.
  - `wayforgeVersion`: wayforge version used for the install.
  - `installRef`: Git ref (branch, tag, or commit) used for the install.
- **Created by**: `wfg install --repo` appends to the tracking file after a successful first install.
- **Identity matching** (3-tier): On reinstall, the installer matches existing entries in this order:
  1. **`projectId` match** → update existing entry in-place (name, path, lastUpdated, wayforgeVersion, installRef). This handles project renames and moves.
  2. **Path match** (fallback) → idempotent no-op. Backward-compatible with pre-projectId entries.
  3. **No match** → append new entry.
- **Upgrade path**: Existing projects without `projectId` (installed before this feature) receive a generated UUID on next reinstall, written to `.wayforge-managed` for future matching.
- **`--force`/`-Force` behavior**: Force refreshes skip tracking entirely.
- **`--dry-run`/`-DryRun` behavior**: Dry runs never write to the tracking file.
- **Cross-platform paths**: The TS CLI normalizes paths internally; on WSL it writes Windows-native paths for consistency.

### Bootstrap Scripts

The canonical install surface is the one-shot installer (`install/install.sh` / `install/install.ps1`) plus the `wfg install --repo <path>` command. The former frozen legacy installers were removed after ADR-0033's deletion trigger was executed; no legacy bootstrap entrypoints remain.

- **No Administrator privileges required** (PowerShell): The one-shot installer uses file writes and updates the User PATH — no symbolic link creation and no elevation.
- **Managed sync**: Deployed by the TS CLI — agents, commands, skill, and plugin files are synced into `.agents/` with `.wayforge-managed` markers for safe refresh without clobbering local additions.
- **Legacy retirement**: `install/legacy/**` and its legacy-only tests were removed after the flat-source transition (ADR-0033, ADR-0046); only the TypeScript CLI is supported for repository installation.

### Runtime source-directory resolution

`resolveSourceDir()` (`cli/src/lib/source-dir.ts`) resolves the reusable `base/**` source tree at runtime using this precedence:

1. `WAYFORGE_HOME` if non-empty.
2. A location-based fallback: `path.join(path.dirname(process.execPath), '..', 'share', 'wayforge')`, but only when `base/` exists there. This lets a compiled binary at `<prefix>/bin/wfg` find `<prefix>/share/wayforge/base` without an env var.
3. Dev fallback: `path.resolve(__dirname, '..', '..', '..')` (checkout via `npx tsx`).

If no source tree is found, `install` raises a clear error rather than silently installing nothing. `--ref` continues to override `sourceDir` with a cloned checkout.

## Agent Topology

- `planner` is the default primary agent. It uses a non-native id to avoid colliding with OpenCode's built-in `plan` agent. It formalizes intent (via the `intent` skill) and produces task-based implementation plans (via the `plan` skill).
- `delivery` is a primary orchestration gate that reads an approved plan from disk and drives it through three commands: `/load-plan` (identify the current task), `/implement-task` (handoff to `code`), and `/review-task` (validate and redirect). It does not implement code or own memory.
- `research` is a subagent used for onboarding existing repositories before implementation planning.
- `code` is a conservative implementation subagent used once per approved task, with medium reasoning effort and low temperature.
- `architect` is a read-only review subagent that flags architectural-boundary conflicts against ADRs and proposes new ADRs.
- `troubleshooter` is a `mode: primary` chat agent reachable via `/troubleshooter` that provides command-first, safe, non-destructive diagnostic troubleshooting guidance. It is opt-in (not the default agent; default stays `planner`) and is distinct from `planner` and `code` — it diagnoses problems but does not plan features or implement changes.

## Context Strategy

The system uses progressive disclosure:

- Agents start from indexes and task-specific references.
- Read `docs/ai/README.md` first as the memory router before loading other `docs/ai/**` files.
- `docs/ai/README.md` is intentionally tiny and acts as a route map, not a summary corpus.
- Load only routed memory files that are task-relevant.
- Memory lookup/maintenance should route through planner-owned `/memory` intents (`find`, `check`, `update`) to keep context and writes minimal.
- Handoffs contain compact briefs and reference paths.
- Subagents do not inherit whole planning transcripts.
- Persistent memory stores durable decisions, not chat history.
- Shared task operations live in GitHub Issues; repository direction and transition continuity should be captured through issues, ADRs, plans, architecture notes, and short logs.
- The active repository root is the default boundary for searches, reads, edits, commands, and reviews.
- Handoffs include `Repository root:` so subagents inherit the same boundary.

## Workflow Boundaries

The delivery workflow is:

1. Onboard unfamiliar repositories through `research` and create initial `docs/ai/` memory.
2. Formalize intent (`intent` skill) and plan task-based work with acceptance criteria (`plan` skill).
3. Apply task economy before implementation: 1 task for simple work, justification above 3 tasks, explicit confirmation for 6-8 tasks, and splitting above 8 tasks.
4. `delivery` loads the approved plan (`/load-plan`) and hands each task to `code` (`/implement-task`).
5. Check reasonable existing patterns, utilities, scripts, helpers, commands, tests, and conventions before creating new repeatable logic.
6. Pause after each atomic step for manual validation.
7. Review the completed task with git evidence (`/review-task`).
8. Update docs, decisions, and logs at close via `/memory`.

The shared issue creation workflow is:

1. Start with `/issue create` and a problem, idea, or repository improvement request.
2. `planner` formalizes the request into an intent (via the `intent` skill) and translates that intent directly into the issue body.
3. `planner` creates a GitHub Issue with type/priority/status labels (initial status `status:to-do`) through `gh-issue`.
4. `planner` reports the created issue number and URL.

## Invariants

- Keep installation project-local.
- Keep all operations inside the active repository root unless the user explicitly approves an external path.
- Keep subagent handoffs compact.
- Keep repository onboarding separate from feature planning.
- Keep tasks as reviewable deliverables, not technical microtasks.
- Keep plans above 8 apparent tasks out of single-task planning; split them into smaller tasks first.
- Keep manual validation checkpoints between atomic steps.
- Keep durable memory under `docs/ai/`.
- Keep `.agents/` as the single installed artifact tree for OpenCode/Kilo; runtime-native pointer directories contain only indirection for runtimes that use pointers, and unmanaged files are never deleted to force a pointer into place. Claude Code is the documented exception: its translated projection is generated under `.claude/**` plus `CLAUDE.md` (ADR-0048, amending ADR-0046 Decisions 3, 6, and 7); materialization is allowed only for Claude's projection, not as a general OpenCode/Kilo fallback.
- Keep GitHub Issues as the operational shared source of truth for team tasks.
- Keep shared tasks in GitHub Issues rather than a local JSONL backlog.
- Keep reuse-first guidance explicit: avoid unnecessary copying and speculative abstraction, and justify or flag new duplication.

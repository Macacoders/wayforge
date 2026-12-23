# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **`wfg update` and `wfg upgrade` commands (Issue #237; [ADR-0047](docs/ai/decisions/ADR-0047-cli-release-detection-and-self-update.md)).** `wfg update` reports the installed and latest release without changing anything; `wfg upgrade [--yes]` downloads the platform binary, the share archive, and `wayforge-checksums.txt`, verifies both SHA-256 hashes, stages them, and replaces the installed binary and `share/wayforge` contents with backup/rollback on failure. `wfg upgrade` refuses from a source checkout or when no install prefix resolves; no `wfg` command other than `update`/`upgrade` touches the network, and there is no automatic release notice or cache.
- **Claude Code runtime (Issue #293; [ADR-0048](docs/ai/decisions/ADR-0048-claude-code-runtime-projection.md)).** `--runtime claude` projects the canonical templates into `.claude/agents`, `.claude/commands`, `.claude/skills`, and `CLAUDE.md` (importing `@AGENTS.md`) with Claude-native frontmatter and translated permissions; the interactive installer offers the same runtime. Claude Code manages authentication itself, so `--providers` is ignored; `--model` accepts a Claude alias (`sonnet`, `opus`, `haiku`, `fable`), `inherit` (default), or a full `claude-*` model ID, and `--small-model` is rejected. Known projection limitations (permission granularity, no per-agent provider models, no default-agent routing, no ponytail plugin hooks, dropped `temperature`) are documented in the README and ADR-0048.
- **OpenCode 2.x plugins and command ownership (Issues #226, #278, #279).** Plugin packages keep a V1 `main` entrypoint and add V2 `exports["."]` entrypoints (except the V2-only `wayforge-commands`); OpenCode V2 registers `ponytail` and `wayforge-commands` by default while Kilo keeps `ponytail` only. `wayforge-commands` registers `.agents/commands/*.md` templates through `ctx.command.transform` (`description`, `agent`, optional `model: provider/model[#variant]`, `$ARGUMENTS`), applies native model precedence (`model:` > command agent's configured model > current session model), switches the session agent/model before prompting, and submits the prompt with `metadata.wayforge` preserved for hooks; ponytail mode changes and session-tracker command counts consume that metadata. V2 entrypoints are also added for `ponytail`, `session-tracker`, `token-counter`, and `wayforge-update`.
- **Opt-in update notifier plugin (Issue #239; [ADR-0050](docs/ai/decisions/ADR-0050-runtime-update-notifier.md)).** `base/plugins/wayforge-update/` is installed to `.agents/plugins/wayforge-update/` but not registered by default. Users opt in by registering the entrypoint (OpenCode 2.x: `./.agents/plugins/wayforge-update` directory in `plugins`; Kilo: `./.agents/plugins/wayforge-update/kilo.js` in `plugin`) and setting `WAYFORGE_UPDATE_CHECK=1` (or `true`). It checks the GitHub release tag at most once per 24 hours per user cache, contacts only `github.com/Macacoders/wayforge` releases with a constant `User-Agent`, and never blocks the session; OpenCode 2.x shows the one-time-per-version toast from the TUI part via the location-scoped `wayforge.update` RPC (the server part owns gate/cache/fetch; visually validated on OpenCode 2.6.1 on 2026-12-22), while Kilo keeps the V1 `session.created` toast. Registration remains manual until #273.
- **`/issue edit` operation (Issue #220; docs refined in Issue #288).** The shared-task `gh-issue.ts` helper can update an existing issue's title, body, and labels through `/issue edit`, following the same validation and output conventions as the other operations.
- **Maintainer review request on PR creation (Issue #234).** `prclose` requests a review from the `wayforge-maintainers` GitHub team after creating a pull request; a failed review request warns without failing PR creation, the issue comment, or the status transition.
- **Documentation:** added `docs/compatibility-matrix.md` (per-runtime artifact support and verification evidence; Issue #227), `docs/security/windows-code-signing.md` (Windows artifacts are unsigned; SignPath Foundation declined the application and integrity relies on the published checksums; Issues #240, #281), and refreshed README/RELEASE docs for the new commands, runtimes, `.agents/` layout, and providers.
- **CI:** added `.github/workflows/check.yml`, running `make check` on pull requests and pushes to `develop` and `main`.

### Changed

- **Breaking: `--runtime opencode` now targets OpenCode 2.x (Issues #226, #278, #279; [ADR-0051](docs/ai/decisions/ADR-0051-opencode-v2-runtime-shape.md)).** OpenCode 1.x is rejected before any mutation (`WAYFORGE_OPENCODE_VERSION` is the offline/CI escape hatch), and the version parser accepts `opencode v2.6.1`-style output. The generated `opencode.jsonc` is native V2 with plural `agents`/`providers`/`plugins`/`permissions` keys, a `skills` array, directory plugin entries, and translated provider/model blocks (`npm`→`package`, `options`→`settings`/`headers`, model `id`→`modelID`, model `options`→`settings`); generated configs are validated against the vendored OpenCode V2 schema. Free-tier installs omit top-level `model`/`small_model`; a stale managed config (legacy layout, missing V2 keys, or missing default plugin entries) regenerates on a plain reinstall. Shared agents carry only the V1 `permission:` map (OpenCode 2.x translates it into equivalent V2 rules; `temperature: 0.1` was removed from `code`), and `.opencode/commands` is retired in favor of `wayforge-commands` (a managed pointer is removed on refresh; unmanaged content is preserved). `--runtime kilocode` stays V1 and `--runtime claude` is independent.
- **Breaking: `.agents/` artifact tree replaces `.opencode/` installs (Issue #227; [ADR-0046](docs/ai/decisions/ADR-0046-generic-agents-artifact-directory.md)).** Agents, commands, skills, and plugins install to `.agents/{agents,commands,skills,plugins}`, and source templates flatten from `base/opencode/**` to `base/**`. OpenCode reaches agents through `.opencode/agents`; Kilo reaches agents and commands through `.kilo/agents` + `.kilo/commands` (relative symlink, Windows junction fallback) and no longer reads `.opencode/`; skills and plugins load through generated config (`opencode.jsonc` `skills` array; `kilo.jsonc` `skills.paths`; plugin directory entries for OpenCode and file entries for Kilo). Refreshing migrates managed `.opencode/**` files to `.agents/**` and drops legacy paths; stale configs regenerate on plain reinstall (including sibling configs in mixed installs); unmanaged or blocking files are preserved and reported as residuals. Command/skill docs and scripts now reference `.agents/skills/...` paths.
- **Breaking: `laberit` provider renamed to `openai-compatible` (Issue #275; [ADR-0049](docs/ai/decisions/ADR-0049-rename-laberit-provider.md)).** Install with `--providers openai-compatible`; model keys are now `openai-compatible/kimi-k2.6` (was `laberit/laberit-ai-preview`), `openai-compatible/kimi-k2.5` (was `laberit/laberit-ai`), `openai-compatible/gpt-5.6-luna`, and the new `openai-compatible/kimi-k2.7-code` (Issue #242), with each neutral key mapping to its upstream `laberit-*` ID via `id`. `OPENAI_BASE_URL` and `OPENAI_API_KEY` stay as environment variables (a project `.env` file is not read); the provider is emitted with `env: ["OPENAI_API_KEY"]` and `baseURL: "${OPENAI_BASE_URL}"` instead of `{env:}` placeholders, which Kilo accepts (Issue #247). There is no `laberit` alias; re-run `wfg install --repo <path> --providers openai-compatible --force` to migrate.
- **Breaking: `/issue` authentication delegated (Issue #252).** GitHub credentials resolve in the order `GITHUB_TOKEN`, `GH_TOKEN`, then `gh auth token` (no persisted tokens; the resolved token is never printed). The GitHub App OAuth device flow, the `--gh-app-client-id` installer option/interactive prompt, and `.gh-config/app.yml` / `github-token.json` provisioning are gone; existing users must configure a token or run `gh auth login`, and legacy cached credentials are neither read, refreshed, nor deleted automatically.
- **Provider presets and agent limits (Issue #242).** Added the `opencode-go,openai-compatible` provider combination (interactive menu entry, balanced agent model block, and opencode-go defaults); every provider agent block now gives the `code` subagent at least 16 steps (previously 5–15 or unset); interactive provider choices and credential hints follow the `openai-compatible` rename.

### Removed

- Removed the frozen `install/legacy/**` installer scripts and their legacy-only bats/Pester tests. `wfg` and the one-shot `install.sh`/`install.ps1` are the only installers.
- Removed the previously ignored optional `encoding` argument from the V1 `token-counter` `count_tokens` tool; token counting always uses `cl100k_base` (Issue #279).
- Removed the unused `open` npm dependency (Issue #290).

### Fixed

- `/memory` (and its `find`, `check`, and `update` intents) runs again: the command's `agent` frontmatter is the single valid owner `planner` instead of the unresolvable `planner,delivery`. A new guard test rejects empty, comma-separated, or unknown command agents, and the `ai-memory` skill points at the installed `.agents/skills/ai-memory/scripts/ai-memory.ts` path (Issue #260).
- The `code` subagent starts again on the balanced `opencode-go` profiles: `opencode-go/glm-5.3-flash` no longer carries `textVerbosity`, which OpenCode sends as the `verbosity` request field that the GLM endpoint rejects. Existing installs keep their generated `opencode.jsonc` unless it is refreshed: run `wfg upgrade`, then `wfg install --repo <repo> --providers opencode-go --force` (Issue #261).
- Shared-task operations are hardened: mutating `/issue` commands (`claim`, `assign`, `release`, `close`, `prclose`, `edit`) reject pull-request targets before changing anything, and `create`/`edit` validate empty or invalid arguments such as `--body-file` (Issue #241).
- `wfg --version` reports the installed version from the `VERSION` file (or `WAYFORGE_VERSION`) instead of the hardcoded `0.1.0` (Issue #237).
- Installer refresh fails fast with guidance on a corrupt `.wayforge-managed` manifest instead of falling back to a full sync, removes managed junction/symlink pointers on uninstall, and dry-run reports the same residuals a real run would leave (Issue #227).

### Security

- **Release checksums.** Releases now publish `wayforge-checksums.txt` (SHA-256 for every platform binary and both share archives). `wfg upgrade` and the one-shot installers (`install.sh` / `install.ps1`) verify the binary and share archive against it before changing the install prefix; a missing checksum entry or mismatched hash aborts with no changes, any checksum download failure other than HTTP 404 aborts, and only releases without the asset (confirmed 404) install unverified with a warning (Issues #237, #243). Windows artifacts remain unsigned — see `docs/security/windows-code-signing.md`.

## [1.0.2] - 2026-10-16

### Fixed

- One-shot Windows installer (`install/install.ps1`) now resolves the latest release on both Windows PowerShell 5.1 and PowerShell 7, so `powershell -c "irm .../install.ps1 | iex"` installs without passing `-Version`.
- `install.ps1` now builds asset URLs from the resolved release tag (`.../releases/download/v<tag>/...`) instead of the non-existent `.../releases/download/latest/...`.

## [1.0.0] - 2026-10-15

### Changed

- Clean-break project rename: `ai-config` → `wayforge`. There is no migration path; pre-rename installs and prefixes are abandoned.
- CLI command renamed: `ai-config` → `wfg`.
- GitHub repository renamed: `Macacoders/ai-config` → `Macacoders/wayforge`.
- Environment variables renamed: `AI_CONFIG_*` → `WAYFORGE_*`.
- Managed marker renamed: `.ai-config-managed` → `.wayforge-managed`.
- Install prefix renamed: `~/.ai-config` → `~/.wayforge` (Windows: `%LOCALAPPDATA%\ai-config` → `%LOCALAPPDATA%\wayforge`).
- Release artifacts renamed: `ai-config-*` → `wayforge-*`.

## [0.1.0] - 2026-06-10

### Added

- `VERSION` file at repo root with initial SemVer value `0.1.0`.
- `CHANGELOG.md` to track notable changes per release.
- `RELEASE.md` documenting the release workflow, SemVer convention, branch strategy (`main` as stable, `develop` as active development), release preparation steps, and consuming-repo guidance.
- `docs/ai/decisions/ADR-0009-unified-managed-file-format.md` recording the decision to replace per-file/per-directory `.ai-config-managed` markers with a single project-level `.ai-config-managed` file.
- "Releases & Versioning" section in `README.md` explaining how consuming repos should install from a stable release/tag.
- `main` branch created from `develop` as the stable/release branch.

### Changed

- Unified managed-file infrastructure: replaced per-file `.ai-config-managed` sidecar markers with a single project-level `.ai-config-managed` file containing version and managed paths (ADR-0009).
- Installer now reads the `VERSION` file and records it in the unified manifest.
- Re-install (`bootstrap.sh`/`.ps1`) now auto-detects existing `.ai-config-managed` and performs manifest-aware selective refresh without requiring `--force`: reads existing manifest, refreshes only tracked files, discovers new source templates, and writes updated manifest.
- `--ref` / `-Ref` argument now fetches the specified release source from GitHub and records the ref in `.ai-config-managed`. Without `--ref`, installer uses the local source tree (developer mode).

[1.0.2]: https://github.com/Macacoders/wayforge/releases/tag/v1.0.2
[1.0.0]: https://github.com/Macacoders/wayforge/releases/tag/v1.0.0
[0.1.0]: https://github.com/Macacoders/ai-config/releases/tag/v0.1.0

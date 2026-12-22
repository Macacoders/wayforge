# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- **Breaking:** `--runtime opencode` now targets OpenCode 2.x and emits native V2 config — plural `agents`/`providers`/`plugins`/`permissions` keys, a `skills` array, directory plugin entries, and translated provider/model blocks (Issue #226, [ADR-0051](docs/ai/decisions/ADR-0051-opencode-v2-runtime-shape.md)). OpenCode 1.x fails before any mutation (`WAYFORGE_OPENCODE_VERSION` is the offline/CI escape hatch). Shared agents carry only the V1 `permission:` frontmatter (OpenCode 2.x translates it into equivalent V2 rules) and `temperature` was removed from `code`. A stale V1-shaped managed `opencode.jsonc` regenerates on reinstall. `--runtime kilocode` stays V1 and `--runtime claude` is unchanged. The `--runtime opencode` free-tier install omits top-level `model`/`small_model`. The `wayforge-update` notifier gains V2 server/TUI/RPC parts (`index.v2.js`, `tui.js`, `rpc.js`) loaded through the `./.agents/plugins/wayforge-update` directory entry: the server owns gate/cache/fetch and the TUI part shows the one-time-per-version toast via the location-scoped `wayforge.update` RPC when the TUI opens or a session is created (24-hour cache; ADR-0050/ADR-0051; OpenCode 2.6.1 visual toast validated 2026-12-22).
- **Breaking:** Renamed the `laberit` provider to `openai-compatible` (Issue #275). Install with `--providers openai-compatible`; model IDs are now `openai-compatible/kimi-k2.6` (was `laberit/laberit-ai-preview`), `openai-compatible/kimi-k2.5` (was `laberit/laberit-ai`), `openai-compatible/gpt-5.6-luna`, and `openai-compatible/kimi-k2.7-code`. Each neutral model key carries `id` with the endpoint's real `laberit-*` ID, so requests keep working while `/models` stays neutral; `laberit` remains only as that upstream identifier. Environment variables (`OPENAI_BASE_URL` / `OPENAI_API_KEY`), model limits, defaults, and agent pins are unchanged. There is no `laberit` alias; re-run `wfg install --repo <path> --providers openai-compatible --force` to migrate existing installs. See ADR-0049.

### Fixed

- `wayforge-commands` now restores native command model resolution on OpenCode V2: optional frontmatter `model:` overrides the command agent's configured model, which overrides the current session model; the resolved model is applied via `ctx.session.switchModel` before prompting, keeping `agent: delivery` commands on delivery's model when planner/delivery differ (Issue #279).
- Kilo Code `openai-compatible` requests no longer fail with `Unrecognized request argument supplied: permissions`: shared agents no longer carry the V2 `permissions:` frontmatter key that Kilo forwarded to the provider as `options.permissions` (Issue #279).
- Kilo Code now accepts the generated `kilo.jsonc`: the `skills` entry uses Kilo's `{ "paths": ["..."] }` shape instead of the OpenCode array, which Kilo rejected as `ConfigInvalidError`. `opencode.jsonc` keeps the array form.

### Removed

- Removed `install/legacy/**` (the frozen legacy Bash/PowerShell installers) and its legacy-only bats/Pester tests. `wfg` is the only supported installer. Release artifacts are unchanged. Contributors relying on the frozen source scripts lose them.
- Removed the SignPath application artifacts (`CODE_SIGNING_POLICY.md`, `.signpath/artifact-configuration.xml`) and the README claim that Windows artifacts are Authenticode-signed. SignPath Foundation denied the project's application on 2026-11-03; Windows release artifacts are unsigned and integrity is verified with `wayforge-checksums.txt` (SHA-256). See [Windows code signing](docs/security/windows-code-signing.md).

### Fixed

- `/memory` (and its `find`, `check`, and `update` intents) runs again: the command's `agent` frontmatter is a single valid owner (`planner`) instead of the unresolvable `planner,delivery`. A new `tests/typescript/base-templates/command-frontmatter.test.ts` guard rejects empty, comma-separated, or unknown command agents, and the `ai-memory` skill documents its installed `.agents/skills/ai-memory/scripts/ai-memory.ts` path.
- The `code` subagent starts again on the balanced `opencode-go` profiles: `opencode-go/glm-5.3-flash` no longer carries `textVerbosity`, which OpenCode sends as the `verbosity` request field that the GLM endpoint rejects. Existing installs keep their generated `opencode.jsonc` unless it is refreshed: run `wfg upgrade`, then `wfg install --repo <repo> --providers opencode-go --force`.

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

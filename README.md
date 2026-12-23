# wayforge

`wayforge` installs a repeatable, task-based AI-assisted workflow into OpenCode projects. It provides shared agents, commands, skills, and a `docs/ai/` memory convention, managed from a single CLI.

## Getting started

Five steps: install the CLI, connect providers, install the runtime into your repo, review the generated files, and onboard the repository with `/init`.

### 1. Install the CLI

Install the CLI with the one-shot installer:

**Linux / macOS**

```bash
curl -fsSL https://github.com/Macacoders/wayforge/releases/latest/download/install.sh | sh
```

**Windows** (PowerShell)

```powershell
powershell -c "irm https://github.com/Macacoders/wayforge/releases/latest/download/install.ps1 | iex"
```

Default prefix: `~/.wayforge` (Linux/macOS) or `%LOCALAPPDATA%\wayforge` (Windows).

The installer downloads the platform binary and share archive together with the release's `wayforge-checksums.txt` and verifies both SHA-256 hashes before installing anything; a mismatch aborts with no changes. Releases that predate the checksum asset (confirmed by an HTTP 404) install unverified with a warning instead; any other checksum download failure aborts with no changes.

### Windows code signing

Windows release artifacts are currently **unsigned** (no Authenticode signature). SignPath Foundation declined the project's application, and no free public-trust option is viable for the current direct-download distribution. Integrity is verified via `wayforge-checksums.txt` (SHA-256); SmartScreen may show an unknown-publisher warning. See [Windows code signing](./docs/security/windows-code-signing.md).

### Requirements

- **Node.js >= 18** is required to run the installed workflow (skills and commands execute via `npx tsx`).
- The one-shot installer provisions Node.js (>= 18) user-locally into the prefix when it is missing or too old — no manual install needed.
- `wfg install --repo` requires Node.js >= 18 on PATH; pass `--skip-node-check` to bypass the check.

### 2. Connect providers

Open the OpenCode TUI with `opencode`, then run `/connect` to authenticate a provider (API key or OAuth) and `/models` to pick a model. Credentials are stored by OpenCode outside the repo — nothing lands in your project.

The provider IDs you connect must match the `enabled_providers` list and the `provider` block in `opencode.jsonc` (see step 4). See the [OpenCode providers doc](https://opencode.ai/docs/providers) for supported providers.

The `openai-compatible` provider does not use `/connect`. Instead, export `OPENAI_BASE_URL` and `OPENAI_API_KEY` in the process environment before launching OpenCode (a project `.env` file is not read). A missing variable stays literal (`${OPENAI_API_KEY}`) in the generated config and the request fails loudly. After install, run `/models` and pick e.g. `openai-compatible/kimi-k2.6`.

### 3. Install the runtime into your repo

Install the workflow into a target repository:

```bash
wfg install --repo /path/to/repo --providers openai-compatible
```

`--runtime` selects the target runtime: `opencode` (default), `kilocode`, or `claude`. `--runtime opencode` requires **OpenCode 2.x** (target: `@opencode/cli` 2.6.1; runtime validation from 2026-12-22 is recorded in ADR-0051, with remaining unexercised checks listed there); an OpenCode 1.x install fails before any file is mutated. For offline/CI environments where the version check cannot resolve, set `WAYFORGE_OPENCODE_VERSION` (e.g. `2.6.1`) to pin the assumed version. See [ADR-0051](./docs/ai/decisions/ADR-0051-opencode-v2-runtime-shape.md):

```bash
wfg install --repo /path/to/repo --runtime claude
```

Claude Code manages its own authentication, so `--providers` is ignored for `--runtime claude`. `--model` accepts a Claude alias (`sonnet`, `opus`, `haiku`, `fable`), `inherit` (the default, so subagents follow the session model), or a full Claude model ID; `--small-model` is rejected for Claude because Claude Code has no small-model concept. See [`docs/ai/decisions/ADR-0048-claude-code-runtime-projection.md`](./docs/ai/decisions/ADR-0048-claude-code-runtime-projection.md).

| Command | Purpose |
|---|---|
| `wfg install --repo <path>` | Install runtime config into a repo |
| `wfg uninstall --repo <path>` | Remove wayforge managed files from a repo |
| `wfg interactive` | Guided interactive installer |

Use `--dry-run` to preview and `--force` to refresh managed files. Remove the CLI itself with `install.sh --uninstall` or `install.ps1 -Uninstall`.

### 4. Review the generated files

`wfg install` installs wayforge artifacts into one canonical `.agents/` tree and wires each runtime to it:

- **`.agents/`** — installed agents, commands, skills, and plugins under `.agents/{agents,commands,skills,plugins}`. Runtime content lives here; `.opencode/` and `.kilo/` no longer hold wayforge copies.
- **`opencode.jsonc` / `kilo.jsonc`** — generated runtime config. OpenCode 2.x emits the native V2 shape: plural `agents`/`providers`/`plugins`/`permissions` keys plus a `skills` array, with directory plugin entries (`./.agents/plugins/ponytail`, `./.agents/plugins/wayforge-commands`). Kilo Code keeps the V1 shape: `agent`/`provider`/`plugin` (file entry)/`permission` map and `skills.paths` (`.agents/plugins/ponytail/ponytail.mjs`). Shared agent frontmatter carries only the V1 `permission:` map, which Kilo consumes directly and OpenCode 2.x translates into equivalent V2 rules (ADR-0051, amended 2026-12-22). See [ADR-0051](./docs/ai/decisions/ADR-0051-opencode-v2-runtime-shape.md).
- **`.opencode/agents`** — OpenCode directory pointer to `.agents/agents` (relative symlink, or Windows junction fallback); `.opencode/commands` is retired for OpenCode V2, where commands are registered from `.agents/commands/*.md` by the default `wayforge-commands` plugin. Command frontmatter keeps `agent:` routing and supports optional `model:`; model precedence is command `model:` → selected agent's configured model → current session model, applied via `ctx.session.switchModel` before prompting.
- **`.kilo/agents` + `.kilo/commands`** — Kilo Code directory pointers to `.agents/` (Kilo no longer reads `.opencode/`).
- **`.claude/agents`, `.claude/commands`, `.claude/skills`, `CLAUDE.md`** — Claude Code projection generated at install time from `base/**`. Agents, commands, and colliding skills are generated copies; skill-only entries link to `.agents/skills`. `CLAUDE.md` imports `@AGENTS.md`. These are build artifacts, not source.
- **`.wayforge-managed`** — the manifest of managed paths (with a `project_id` header) that tracks everything wayforge owns.
- **`token-counter`** — shipped under `.agents/plugins/token-counter/` but unregistered by default, as it was in V1 (the installer has never registered it or provisioned `gpt-tokenizer` into consuming repos); its dependency/provisioning fix is deferred to #273.

Pi reads `.agents/skills/**/SKILL.md` natively and needs no installer step. OpenCode and Kilo still use pointers plus generated config; Claude Code is the exception — its translated projection is generated because its frontmatter must be translated (ADR-0048). Per-runtime materialization of `.agents/` for other runtimes is future work. See [`docs/compatibility-matrix.md`](./docs/compatibility-matrix.md) for verified runtime support.

All of these are generated output, not source, and must not be hand-edited. To refresh managed artifacts and regenerate config after a template update, re-run `wfg install --repo <path> --force`. A plain refresh without `--force` also regenerates a stale managed config (legacy layout, missing V2 keys, or missing required default plugin entries); see [`RELEASE.md`](./RELEASE.md). In a mixed install, changing `base/**` also requires `wfg install --repo <path> --runtime claude --force` to regenerate the Claude copies; symlinked skill-only entries update automatically.

### Known limitations (Claude Code projection)

The Claude projection accepts documented losses (full register in [ADR-0048](./docs/ai/decisions/ADR-0048-claude-code-runtime-projection.md); status in the [compatibility matrix](./docs/compatibility-matrix.md)):

- Bash/PowerShell per-command deny prefixes and `external_directory` rules cannot be expressed per subagent; broad Bash/PowerShell stay allowed.
- `permissionMode` is ignored when the main session runs in `bypassPermissions`, `acceptEdits`, or auto mode.
- No default-agent setting: primary agents and hard `agent:` routing require `claude --agent <name>`; commands use an instruction role line instead.
- `AskUserQuestion` is removed from subagents; `Agent(research, code, architect)` allow-lists are only enforced in main-session `--agent` mode.
- No per-agent provider models: `model: inherit` or one `--model` for all agents; `--small-model` is unavailable.
- Ponytail plugin hooks are not ported; `/ponytail` is guidance-only and `/ponytail-help` paths are annotated.
- Colliding command bodies are dropped except `agent:` + `$ARGUMENTS` (notably the `plan` command's body guidance).
- `temperature: 0.1` on `code` is dropped; Claude Code has no temperature control.

### 5. Onboard the repository with `/init`

From the repo root, run `/init` in the OpenCode TUI. This is wayforge's overridden command (owned by the `planner` agent) and it initializes **both**:

- **`docs/ai/` memory** — scaffolds and populates the durable memory convention: `architecture.md`, `decisions/` (ADRs), `logs/`, and `plans/`. See [`docs/ai/README.md`](./docs/ai/README.md).
- **Root `AGENTS.md`** — generated from the `base/AGENTS.md` placeholder template, with every `[FILL IN]` placeholder filled with project-specific guidance. See [`AGENTS.md`](./AGENTS.md).

If `AGENTS.md` already exists with useful content, `/init` improves it in place rather than replacing it.

### Use from source

Prefer a clone over the release? Run the installer straight from TypeScript source:

```bash
git clone https://github.com/Macacoders/wayforge.git
cd wayforge
npm install
npx tsx cli/src/index.ts install --repo /path/to/your-project --providers openai-compatible
```

Build a standalone binary with `make cli-binary` (no Node.js needed).

See [`RELEASE.md`](./RELEASE.md) and [`CHANGELOG.md`](./CHANGELOG.md) for release and version history.

### Update the CLI

An installed `wfg` can check for and install newer releases with two explicit commands:

```bash
wfg update        # report current and latest versions; changes nothing
wfg upgrade       # confirm, verify, then install the latest release
wfg upgrade --yes # skip the confirmation prompt
```

`wfg update` only reports whether a newer release exists; it never downloads or writes. `wfg upgrade` downloads the platform binary, the share archive, and `wayforge-checksums.txt`, verifies both SHA-256 checksums before changing the installed binary or `share/wayforge` contents, then replaces them with temporary backup/rollback. Missing or mismatched checksums abort with no changes. The share is extracted to a temporary directory that is removed if validation fails. No `wfg` command other than `update` and `upgrade` checks for releases, and there is no automatic notice or cache.

`wfg upgrade` requires an installed binary and a resolvable prefix. From a source checkout it refuses and points at `git pull` or the one-shot installer (`install.sh` / `install.ps1`). The `*.old-<pid>` backups are a failure-recovery measure only: there is no user-facing backup, restore, or downgrade command. On Windows, the running executable's backup may remain until a later verified upgrade removes it after 7 days.

Exit codes: `wfg update` exits `0` whether a newer release is available or not, and `1` on a release-lookup or parse error. `wfg upgrade` exits `0` when it updates, finds the install up to date, or the user declines, and `1` for a source checkout, a missing install prefix, a verification failure, or an install failure. Non-interactive `wfg upgrade` without `--yes` auto-declines through `promptYesNo`; automation must pass `--yes`.

### Optional: update notifier

wayforge ships an opt-in update notifier plugin (`base/plugins/wayforge-update/`) that can show a one-time toast per newer release in the OpenCode 2.x TUI or a Kilo Code session. It is **disabled by default** and default installs are unchanged: the plugin files are installed to `.agents/plugins/wayforge-update/` but nothing runs until you both register the plugin and enable the gate. The notifier only informs — it never downloads, installs, or updates anything; updating stays with `wfg upgrade`.

Until installer plugin selection lands (#273), registration is manual. Add the entrypoint for your runtime to the generated config:

- OpenCode 2.x — `opencode.jsonc`: add `./.agents/plugins/wayforge-update` (the directory, not `index.js`) to the `plugins` array; the package exports its V2 server (`index.v2.js`), TUI (`tui.js`), and RPC (`rpc.js`) parts through `exports`
- Kilo Code — `kilo.jsonc`: add `./.agents/plugins/wayforge-update/kilo.js` to the `plugin` array

OpenCode 2.x uses the plugin's server part (`index.v2.js`) for the gate, cache, and release fetch and its TUI part (`tui.js`, `exports["./tui"]`) for the toast via the `wayforge.update` RPC (`rpc.js`, `exports["./rpc"]`); the TUI part checks when the TUI opens and again on each `session.created`, and shows the toast once per version (deduped by durable TUI storage, in-memory state, and the server cache `notifiedVersion` ack). Toast display requires the TUI part, so headless/CLI-only runs stay silent. Visual toast validated on OpenCode 2.6.1 (2026-12-22, Windows, temp repo, `--standalone`, provider `opencode-go`; cache acked `notifiedVersion: v1.0.2`; ADR-0050/ADR-0051). Kilo Code keeps the V1 toast path (visual toast validation remains human-owned per ADR-0050).

Registration alone is not enough. The runtime gate is the affirmative `WAYFORGE_UPDATE_CHECK` flag:

| `WAYFORGE_UPDATE_CHECK` | Update check |
|---|---|
| unset, empty, `0`, `false`, or any other value | disabled (no cache read, no network call, no toast) |
| `1` or `true` (case-insensitive) | enabled (when the plugin is registered) |

When enabled, the plugin checks the latest GitHub release at most once per 24 hours per user cache: while the cached `lastChecked` is younger than 24 hours, later checks read the cache without a network request, and a failed lookup still advances `lastChecked`. On OpenCode 2.x, the TUI part checks when the TUI opens and on each `session.created`, and the server part checks on `session.created` to warm the cache; a `/new` session re-evaluates the cached check but neither fetches again within 24 hours nor repeats a toast already shown for the version. Checks run in the background — hooks return before the lookup resolves — so the TUI and session are never blocked. Kilo Code keeps the V1 `session.created` path (one toast per newer version). The toast message is:

```text
wayforge v1.0.3 is available (installed v1.0.2). Run `wfg upgrade` to update.
```

The check result is cached in the plugin's own cache file — `%LOCALAPPDATA%\wayforge\update-notifier.json` on Windows, `${XDG_CACHE_HOME:-~/.cache}/wayforge/update-notifier.json` on Unix — which is separate from all CLI state. The lookup only ever targets the wayforge GitHub releases page (`https://github.com/Macacoders/wayforge/releases`), the redirect must land on that repo's release tag page, and the request carries a constant `User-Agent` (your installed version is never sent). Network, cache, and toast failures never block the session. A normal reinstall refreshes only a stale managed config (legacy layout, missing V2 keys, or missing required default plugin entries); otherwise it keeps your manual entry. `wfg install --force` regenerates `opencode.jsonc` / `kilo.jsonc` from scratch, so you must re-apply a manual entry after `--force`. See [ADR-0050](docs/ai/decisions/ADR-0050-runtime-update-notifier.md) for the full decision record.

## Use

Work flows through five workflows: formalize intent, plan approved intent, track via issues, deliver task by task, and keep durable memory current.

Node colors: gray = you · blue = `planner` · orange = `delivery` · green = `code` · purple = `research`.

### `/intent`

Formalize an ambiguous request into a bounded intent: problem, outcome, and acceptance criteria.

```mermaid
flowchart LR
    A["User request"] --> B{"Ambiguous?"}
    B -- "clarify" --> C["Ask one question"]
    C --> B
    B -- "clear" --> D["Intent: problem, outcome, criteria"]
    D --> E["Approve"] --> F["/issue or /plan"]

    classDef user fill:#1f2937,stroke:#6b7280,color:#e5e7eb
    classDef planner fill:#1e3a8a,stroke:#60a5fa,color:#dbeafe
    class A,E user
    class B,C,D,F planner
```

### `/plan`

Turn an approved intent into a concrete, task-based implementation plan.

```mermaid
flowchart LR
    A["Approved intent"] --> B["Investigate repo gaps"]
    B -- "delegates" --> C["research subagent scouts repo"]
    C -- "reports back" --> B
    B --> D["Task plan + acceptance criteria"]
    D --> E["Save to docs/ai/plans/"]
    E --> F["Approve"] --> G["/load-plan"]

    classDef user fill:#1f2937,stroke:#6b7280,color:#e5e7eb
    classDef planner fill:#1e3a8a,stroke:#60a5fa,color:#dbeafe
    classDef research fill:#581c87,stroke:#c084fc,color:#f3e8ff
    classDef delivery fill:#7c2d12,stroke:#fb923c,color:#ffedd5
    class A,F user
    class B,D,E planner
    class C research
    class G delivery
```

### GitHub authentication for `/issue`

`/issue` resolves credentials in this order: `GITHUB_TOKEN`, `GH_TOKEN`, then
an internal GitHub CLI lookup. Prefer a fine-grained, repository-scoped PAT
for the environment variables. Grant **Issues** and **Pull requests** read and
write access, plus **Contents** read access for PR operations. Alternatively,
run `gh auth login` when a machine-wide GitHub CLI credential for all of that
machine's repositories is appropriate.

Inject credentials through a secret manager, direnv, or OS keyring-backed
environment integration; do not commit tokens, put them in generated config,
or paste them into agent prompts. Verify the configured repository access with:

```bash
npx tsx .agents/skills/shared-task/scripts/gh-issue.ts check
```

**Breaking change:** `/issue` no longer reads, refreshes, or removes legacy
`.gh-config/github-token.json` or `.gh-config/app.yml` files. Existing users
must configure an environment token or authenticate the GitHub CLI; remove old
credential files manually only after confirming they are no longer needed.

Helper operations (list, create, claim, close, PR creation) are documented in [`base/skills/shared-task/SKILL.md`](./base/skills/shared-task/SKILL.md).

### `/issue`

Create and track a shared GitHub Issue for a problem or idea.

```mermaid
flowchart LR
    A["Problem or idea"] --> B["/issue create"]
    B --> C["Formalize intent"]
    C --> D["GitHub Issue + labels"]
    D --> E["status:to-do"]
    E --> F["claim → status:doing"]

    classDef user fill:#1f2937,stroke:#6b7280,color:#e5e7eb
    classDef planner fill:#1e3a8a,stroke:#60a5fa,color:#dbeafe
    class A,F user
    class B,C,D,E planner
```

### Delivery loop

Load an approved plan and implement it task by task, reviewing each step.

```mermaid
flowchart LR
    A["Approved plan"] --> B["/load-plan"]
    B --> C["/implement-task"]
    C -- "handoff" --> D["code subagent implements"]
    D --> E["Pause for review"]
    E --> F["/review-task git evidence"]
    F -- "more tasks" --> B
    F -- "done" --> G["/memory"]

    classDef user fill:#1f2937,stroke:#6b7280,color:#e5e7eb
    classDef delivery fill:#7c2d12,stroke:#fb923c,color:#ffedd5
    classDef code fill:#14532d,stroke:#4ade80,color:#dcfce7
    classDef planner fill:#1e3a8a,stroke:#60a5fa,color:#dbeafe
    class A,E user
    class B,C,F delivery
    class D code
    class G planner
```

### `/memory`

Find, check, and update durable `docs/ai/` memory with low-token routing — load only the smallest relevant files, never the whole memory tree.

```mermaid
flowchart LR
    A["Question or finished task"] --> B{"/memory"}
    B -- "find <topic>" --> C["Route to smallest docs/ai/ file(s)"]
    B -- "check" --> D["Freshness check before review"]
    B -- "update <summary>" --> E["Minimal durable update"]
    C --> F["docs/ai/ stays compact"]
    D --> F
    E --> F

    classDef user fill:#1f2937,stroke:#6b7280,color:#e5e7eb
    classDef planner fill:#1e3a8a,stroke:#60a5fa,color:#dbeafe
    class A user
    class B,C,D,E,F planner
```

Deep memory guidance is in [`docs/ai/README.md`](./docs/ai/README.md); deterministic bookkeeping (`status`, `list-plans`, `list-adrs`, `close-check`, `init`) is in the [`ai-memory` skill](./base/skills/ai-memory/SKILL.md).

## Contribute

Edit source templates under `base/**`. `base/{agents,commands,skills,plugins}` are installed into `.agents/`; `base/{config,permissions}` are installer inputs and are never installed. Never edit generated `.agents/` content, runtime pointer directories (`.opencode/agents`, `.kilo/agents`, `.kilo/commands`), or generated config files — they are gitignored and overwritten on reinstall.

> **Protection rule:** Agents must never merge changes to `develop` that touch `base/` markdown files for skills, agents, or commands — `base/skills/**/SKILL.md`, `base/agents/**/*.md`, and `base/commands/**/*.md`. Changes to these files must always be validated through a pull request.

Deep workflow and memory guidance is in [`docs/ai/README.md`](./docs/ai/README.md) and [`AGENTS.md`](./AGENTS.md).

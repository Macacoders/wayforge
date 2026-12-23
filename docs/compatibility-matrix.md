# Runtime Compatibility Matrix

Date: 2026-12-22 (updated 2026-12-23)

Scope: wayforge installs content once into `.agents/`. OpenCode and Kilo Code reach it through runtime-specific directory pointers or generated config paths (ADR-0046); Claude Code reaches it through a generated projection (`.claude/**` + `CLAUDE.md`, ADR-0048). `verified` means the artifact was exercised against the named runtime version, revision, and environment stated in its evidence. `pending` means the implementation is in place but has not been exercised on the required post-fix environment; historical evidence does not change that status. `n/a` means the runtime does not consume that artifact format.

| Artifact | OpenCode 2.6.1 | Kilo Code 7.8.17 / 7.9.0 | Pi | Claude Code |
| --- | --- | --- | --- | --- |
| Agents | verified — 2026-12-22 Windows/Node v24.19.0 temp install (OpenCode 2.6.1, `opencode-go`): six wayforge agents resolved with expected rules through the single V1 `permission:` frontmatter legacy translation (planner/delivery 21 rules, code/architect/research 17, troubleshooter 18; edit ask/allow/deny and shell deny-list checked) | verified — 2026-12-22 Windows/Node v24.19.0 temp installs (Kilo 7.9.0 `openai-compatible` + `opencode-go`, Kilo 7.8.17 `openai-compatible`): six agents installed with only `permission:`; `kilo debug config` shows the permission map and no `options.permissions`; model request succeeds | n/a — Pi does not load OpenCode agent definitions | pending — 6 agents generated in `.claude/agents` (automated CLI smoke); no Claude Code session run yet |
| Commands | verified — 2026-12-22 OpenCode 2.6.1 `opencode-go` temp install: `opencode run "/ponytail lite"` exited 0 and loaded the ponytail skill; `session-tracker` `token_summary` showed ponytail command count 1 | verified — 2026-10-28 post-fix Windows check (debug config showed intent/load-plan); rechecked 2026-12-22 on Kilo 7.9.0/7.8.17: `kilo run --command ponytail lite` exited 0 with the lite response | n/a — Pi does not load OpenCode command definitions | pending — 6 command-only files generated in `.claude/commands` plus 9 colliding names as skills (automated CLI smoke); no Claude Code session run yet |
| Skills | verified — 2026-12-22 OpenCode 2.6.1 `opencode-go` temp install: `/ponytail lite` loaded the ponytail skill from `.agents/skills` (`token_summary` showed `skill: 1`); config carries the `skills` array | verified — 2026-10-28 post-fix Windows check; rechecked 2026-12-22 on Kilo 7.9.0/7.8.17: the ponytail skill loaded from `.agents/skills` | pending - Pi 0.73.1 package documentation confirms .agents/skills/**/SKILL.md auto-discovery, but no active session was run; explicit maintainer waiver still required | pending — 9 colliding skills generated, 4 skill-only entries linked (junction fallback observed on Windows); no Claude Code session run yet |
| Memory | pending — the installer path (managed `AGENTS.md`) is covered by automated validation, but runtime `AGENTS.md` loading was not exercised on OpenCode 2.6.1 | pending — same: installer path covered, runtime `AGENTS.md` loading not exercised in this matrix | n/a — Pi AGENTS.md loading not in scope | pending — `CLAUDE.md` generated with `@AGENTS.md` (automated CLI smoke); `/memory` not exercised in a session |
| Plugins | verified — 2026-12-22 OpenCode 2.6.1 `opencode-go` temp install: `./.agents/plugins/ponytail`, `wayforge-commands`, and registered `session-tracker` loaded and ran (`token_summary` tool and command flow observed) | verified — 2026-12-22 Kilo 7.9.0 (`openai-compatible`/`opencode-go`) and 7.8.17 (`openai-compatible`): V1 `ponytail.mjs` entry loaded, ponytail skill/mode worked, no `options.permissions` leak | n/a — Pi does not consume OpenCode plugin modules | n/a — no plugin projection; the ponytail plugin port is a follow-up (ADR-0048) |

**Post-validation note (2026-12-23):** the `verified` rows above reflect the 2026-12-22 runtime runs. Target revalidation on 2026-12-23 via `npx` confirmed Kilo 7.3.8, 7.8.17, and 7.9.0 V1 hooks (`experimental.chat.system.transform` `{sessionID, model}` -> mutable `{system: string[]}`; `command.execute.before` `{command, sessionID, arguments}`) and an installed `/ponytail lite` smoke with `PONYTAIL_DEFAULT_MODE=off` injected the lite instruction into `output.system` with response `OK`. OpenCode 2.6.1 loaded the V2 plugins, injected lite instructions under `PONYTAIL_DEFAULT_MODE=off`, and a subsequent fresh session had no lite injection; CLI `opencode run "/ponytail lite"` sent raw prompt text without `metadata.wayforge` (raw fallback applied lite) and did not invoke `wayforge-commands.execute` despite 15 commands registering; follow-up OpenCode 2.6.1 API command-surface validation on 2026-12-23 (`POST /api/session/{id}/command` with `{name:"ponytail", text:"lite"}`) invoked `wayforge-commands.execute` and delivered `metadata.wayforge = {command:"ponytail", arguments:"lite"}` with `hasLite:true` in the context hook. Remaining 2026-12-23 changes (`switchAgent`/`switchModel` failure isolation, retired-pointer removal on any refresh) are covered by automated tests at head `6fdf28b` (30 files, 734 passed / 18 skipped; all skipped tests symlink-guarded), plus the current working-tree follow-up tests.

## Pointer mechanism

| Environment | Mechanism | Status |
| --- | --- | --- |
| Linux / macOS | relative directory symlink (keeps the repository relocatable) | verified |
| Windows | directory junction fallback with an absolute target; the pointer does not survive moving the repository | verified - 2026-10-28 on Microsoft Windows NT 10.0.26300.0 with Node v24.19.0: junction creation, relocation (the absolute target was no longer traversable), residual reporting on reinstall, recovery after removing stale pointers, and uninstall removal preserving a user-authored file. Junctions do not survive moving the repository. Removal falls back from unlink to rmdir for a junction (EPERM/EISDIR), which removes only the link |
| Filesystem rejects symlinks (WSL `/mnt/c`, exFAT/FAT32, SMB/UNC repository) | probe runs on the repository volume, so the junction is chosen up front; if creation still fails the pointer is reported as a residual with the OS error code and the install exits non-zero instead of crashing | implemented — covered on every platform by the mocked-`EPERM` case in `cli/tests/unit/pointers.test.ts` (`reports a residual instead of crashing`) |
| Symlinks and junctions unavailable | generated stub files (copy `.agents/` content into the native directory) | deferred — not implemented (ADR-0046 decision 6) |

## Claude projection mechanism

| Environment | Mechanism | Status |
| --- | --- | --- |
| Claude Code (all platforms) | generated projection files (`.claude/agents`, `.claude/commands`, colliding `.claude/skills`) plus skill-only links (relative symlink → junction → managed copy), all manifest-tracked. Junction links use an absolute target (ADR-0046 Decision 4 / ADR-0031) and do not survive moving the repository | pending — human smoke not run |

Per-runtime materialization of the `.agents/` tree into native runtime directories is future work for OpenCode and Kilo; their supported design is pointers plus generated config paths. Claude Code is the documented exception: its translated projection is generated (ADR-0048).

## Verification notes

The 2026-10-26 evidence below predates the final Issue #227 combined revision
`b1affb6`, so it remains historical evidence rather than post-fix verification.
The user-confirmed OpenCode 1.18.35 Linux check at `3d5d3be` is the separate
post-fix verification recorded below. The 2026-10-28 Windows check below
verifies Kilo 7.8.17. Pi remains pending or requires an explicit maintainer
waiver; record the host, runtime version, and output or the waiver.

Verified on 2026-10-26 with scratch installs from the pre-final-revision
checkout, not from `b1affb6`:

```bash
# OpenCode
npx tsx cli/src/index.ts install --repo /tmp/wfg-matrix-oc --providers openai --runtime opencode --no-track --skip-node-check
cd /tmp/wfg-matrix-oc
opencode agent list
OPENCODE_DISABLE_EXTERNAL_SKILLS=1 opencode debug skill
opencode debug config

# Kilo Code
npx tsx cli/src/index.ts install --repo /tmp/wfg-matrix-kilo --providers openai --runtime kilocode --no-track --skip-node-check
cd /tmp/wfg-matrix-kilo
npx --yes @kilocode/cli@7.8.17 agent list
npx --yes @kilocode/cli@7.8.17 debug skill
npx --yes @kilocode/cli@7.8.17 debug config
```

Pi evidence: this repository's active Pi session discovers its skills from `.agents/skills/<name>/SKILL.md`; Pi needs no installer output for skills. Pi has no equivalent loader for OpenCode agent, command, or plugin definitions.

### 2026-10-27 post-fix OpenCode smoke

User-reported Linux environment (distribution and host version unspecified), from a
fresh disposable `/tmp/wayforge-oc-ZC6xJi` install at `3d5d3be`: OpenCode
1.18.35 completed the dry-run and actual install without errors. `opencode agent
list`, `OPENCODE_DISABLE_EXTERNAL_SKILLS=1 opencode debug skill`, and `opencode
debug config` also completed without errors; the user confirmed all six agents,
wayforge skills, the `.agents/plugins/ponytail` plugin path, and wayforge command
entries including `intent` and `load-plan`. This is a user summary with only a
partial config excerpt rather than retained raw output, so it does not freshly
verify the historical 15-command count. Host metadata is partial. It verifies
OpenCode only; it does not verify Kilo, Pi, or Windows junction behavior.

### 2026-10-28 post-fix Windows and Kilo smoke

Native Windows host `Microsoft Windows NT 10.0.26300.0`, Node `v24.19.0`, revision
`6e90494` plus the refactor-only Task 1 working tree. A fresh OpenCode install
created real junction pointers for `.opencode/agents` and `.opencode/commands`
because symlink creation was unavailable; both were traversable. Moving the
repository left both junctions pointing at the old absolute path; reinstall
reported both as residuals and exited 1, and reinstall after removing the stale
pointers recreated junctions to the new path. Uninstall removed the pointers and
managed `.agents` targets while preserving a user-authored
`.agents/agents/user-note.md`.

Kilo Code 7.8.17 on the same host: `agent list` showed `planner`, `delivery`,
`troubleshooter`, `research`, `code`, and `architect`; `debug skill` resolved
wayforge skills from `.agents/skills`; `debug config` resolved
`.agents/plugins/ponytail/ponytail.mjs` and command entries including `intent`
and `load-plan`.

Pi 0.73.1 documents `.agents/skills` discovery but no active session was run;
Pi remains pending or requires an explicit maintainer waiver.

Uninstall removes pointer entries with `unlink`; a pointer that refuses `unlink` with `EPERM`/`EISDIR` (a Windows junction) is removed with `rmdir`, which deletes only the link. The fallback is covered on every platform by the mocked-`EPERM` case in `cli/tests/unit/uninstall.test.ts`; junction creation, relocation, recovery, and removal are verified on the 2026-10-28 Windows host above.

Kilo's `.kilo/.gitignore` is generated by Kilo itself; wayforge only manages the `.kilo/agents` and `.kilo/commands` pointers and does not blanket-ignore `.kilo/`.

### Claude Code verification (pending)

Automated evidence already observed (agent, 2026-11-05, Windows host `Microsoft Windows NT 10.0.26300.0`, from source):

- `make check` green (452 passed / 13 skipped; typecheck, ESLint, Prettier, jscpd clean).
- CLI install/uninstall smoke: `--dry-run` predicted the full surface with no writes; the real install created 6 `.claude/agents/*.md`, 9 colliding `.claude/skills/<name>/SKILL.md`, 6 `.claude/commands/*.md`, 4 skill-only links (junction fallback — symlink creation was unavailable on this host), and `CLAUDE.md` containing `@AGENTS.md`; `wfg uninstall` removed all managed files and links and cleaned `.claude/` and `CLAUDE.md`.

Human smoke **pending**: `claude --version` was unavailable on the automation host, so no Claude Code version or session observation is recorded and none is fabricated. A maintainer must run the plan's commands and checklist (ADR-0048 and plan `docs/ai/plans/2026-11-05_113638-issue-293-claude-runtime.md`):

```bash
claude --version
npx tsx cli/src/index.ts install --repo /tmp/wfg-claude --runtime claude --no-track --skip-node-check --dry-run
npx tsx cli/src/index.ts install --repo /tmp/wfg-claude --runtime claude --no-track --skip-node-check
cd /tmp/wfg-claude
claude
```

Checklist: `/agents` lists the six agents; `/skills` lists the wayforge skills and `/intent`, `/plan`, `/triage`, `/issue`, `/memory`, `/load-plan`, `/implement-task`, `/review-task`, `/ponytail-review`, `/ponytail-audit`, `/ponytail-debt`, `/ponytail-gain` are invocable; `/memory` shows `CLAUDE.md` and `AGENTS.md`; `/intent` and `/plan` accept an argument (for example `/plan issue 293`) and the `$ARGUMENTS` text reaches the skill; a subagent invocation shows the expected tool restriction (for example `architect` cannot edit); with a default install `/model` changes the session model and subagents follow it (`inherit`), with `--model sonnet` `/tasks` shows the generated agents on Sonnet — record which behavior was observed; `wfg uninstall --repo /tmp/wfg-claude` removes the managed surface and preserves a user-authored `.claude/agents/user.md`. On Windows, additionally verify the skill link fallback (symlink or junction) and record the mechanism used.

Record the Claude Code version, host, link mechanism, and observed output here before changing the Claude column from `pending` to `verified`.

### 2026-12-17 OpenCode 2.6.1 and Kilo single-frontmatter re-check (verified 2026-12-22; memory rows pending)

Issue #226 (Plan B, ADR-0051) retargeted `--runtime opencode` at OpenCode 2.x:
native V2 config keys (`agents`/`providers`/`plugins`/`permissions` + `skills`
array), directory plugin entries, the single V1 `permission:` agent frontmatter
(amended 2026-12-22 by
`docs/ai/plans/2026-12-22_014758-issue-279-single-permission-frontmatter.md`;
OpenCode 2.6.1 translates it into equivalent V2 rules), and V2 plugin
entrypoints. Automated validation is green (final full
`make check` at head `0c8e759` on 2026-12-22: 30 files, 712 passed / 17 skipped,
all skipped tests symlink-guarded on this host; typecheck, ESLint, Prettier,
plugin syntax, jscpd 4.13% lines / 5.15% tokens clean; targeted 4-file
permission/install suite 89 passed / 2 skipped at Task 3; temp install verified
all six agents carry only the V1 `permission:` frontmatter with no `^permissions:`
or `temperature` line).

Runtime validation was executed at the user's request on 2026-12-22 (Windows,
Node v24.19.0; temp installs under `%TEMP%\opencode\wfg-verify\postfix`):
Kilo 7.9.0 `openai-compatible` (no `options.permissions`; `kilo run` → `OK`;
`/ponytail lite` → lite response), Kilo 7.9.0 `opencode-go` (`OK` + lite),
Kilo 7.8.17 `openai-compatible` (`OK` + lite on retry), OpenCode 2.6.1
`opencode-go` (`opencode debug agents` listed six agents with expected rules;
`opencode run` → `OK`; `/ponytail lite` + `session-tracker` `token_summary`
→ `Command invocations: ponytail | 1`). The Agents/Commands/Skills/Plugins
rows for OpenCode 2.6.1 and Kilo 7.8.17/7.9.0 are `verified` on that
evidence; the Memory rows remain `pending`.

Historical evidence (OpenCode 1.x — **no longer supported**; `--runtime
opencode` now fails before mutation on OpenCode 1.x): the 2026-10-26 scratch
installs, the 2026-10-27 post-fix Linux smoke at `3d5d3be` (OpenCode 1.18.35),
and the OpenCode half of the 2026-10-28 Windows smoke were recorded against
OpenCode 1.18.35 and remain valid only as historical records of the V1 shape.
The Kilo 7.8.17 half of the 2026-10-28 Windows smoke is likewise historical
for the new single-frontmatter/plugin-entrypoint surface.

Remaining unexercised (protocol in
[ADR-0051](ai/decisions/ADR-0051-opencode-v2-runtime-shape.md)): runtime
`AGENTS.md` memory loading (Memory rows remain `pending`), free-tier
default-model behavior without top-level `model`/`small_model`, stale V1-shaped config regeneration without `--force`, the kilocode-refresh-over-V1-shaped-opencode.jsonc gate asymmetry, the Kilo V1 plugin entrypoint re-check beyond the
ponytail presence observed, and live revalidation of
`switchAgent`/`switchModel` failure isolation and retired-pointer removal on
any refresh (Kilo 7.3.8/7.8.17/7.9.0 and OpenCode 2.6.1 hook/lite
revalidation was recorded on 2026-12-23; the V2 command `execute`/metadata
path was confirmed via the OpenCode 2.6.1 API command endpoint on 2026-12-23). Token-counter validation is deferred to #273;
Pi and Claude Code remain pending per their rows.

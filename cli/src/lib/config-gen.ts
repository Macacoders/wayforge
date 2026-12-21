import fs from 'fs-extra'
import path from 'path'
import { ManifestContext, MANAGED_OPENCODE_HEADER } from './context.js'
import { ensureDir, rm, writeFile } from './files.js'
import type { Provider, Runtime } from '../types.js'
import { validateFreeTierRuntime, resolveDefaultModels } from './providers.js'
import {
	ARTIFACT_ROOT,
	LEGACY_ARTIFACT_ROOT,
	PLUGIN_ENTRY,
	RUNTIME_SHAPES,
	SKILLS_CONFIG_PATH,
	configFileFor,
	pluginEntriesFor,
	schemaUrlFor,
	sourceDirFor,
} from './layout.js'
import { isManagedOpenCodeFile } from './manifest.js'

export interface GenerateOptions {
	runtime: Runtime
	selected: Provider[]
	modelOverride?: string
	smallModelOverride?: string
	sourceDir: string
}

export function readFragment(sourceDir: string, subPath: string): string {
	const file = path.join(sourceDirFor(sourceDir, 'config'), subPath)
	if (!fs.pathExistsSync(file)) {
		console.error(`error: missing config fragment: ${file}`)
		process.exit(1)
	}
	// Bash $(<file) command substitution strips a single trailing newline,
	// NOT all whitespace. Preserve fragment indentation.
	const raw = fs.readFileSync(file, 'utf8')
	// Normalize CRLF -> LF so generated output stays LF-only even when the
	// working tree is checked out with CRLF (Windows). No-op on LF platforms.
	const normalized = raw.replace(/\r\n/g, '\n')
	return normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized
}

export function buildEnabledProvidersJson(
	selected: Provider[],
	runtime: Runtime,
): string {
	const parts: string[] = []

	if (runtime === 'opencode') {
		parts.push('"opencode"')
	}

	for (const provider of selected) {
		if (provider === 'free-tier') {
			continue
		}
		parts.push(`"${provider}"`)
	}

	return parts.join(', ')
}

export function buildProviderBlockJson(
	selected: Provider[],
	runtime: Runtime,
	sourceDir: string,
): string {
	const fragments: string[] = []

	if (runtime === 'opencode') {
		fragments.push(
			readFragment(sourceDir, 'providers/opencode-provider-block.jsonc'),
		)
	}

	if (selected.includes('openai')) {
		fragments.push(
			readFragment(sourceDir, 'providers/openai-provider-block.jsonc'),
		)
	}

	if (selected.includes('github-copilot')) {
		fragments.push(
			readFragment(
				sourceDir,
				'providers/github-copilot-provider-block.jsonc',
			),
		)
	}

	if (selected.includes('openai-compatible')) {
		fragments.push(
			readFragment(
				sourceDir,
				'providers/openai-compatible-provider-block.jsonc',
			),
		)
	}

	if (selected.includes('opencode-go')) {
		fragments.push(
			readFragment(
				sourceDir,
				'providers/opencode-go-provider-block.jsonc',
			),
		)
	}

	return fragments.join(',\n')
}

const OPENCODE_HIDDEN = ['build', 'general', 'explore', 'plan']
const KILOCODE_HIDDEN = [
	'plan',
	'general',
	'explore',
	'debug',
	'orchestrator',
	'ask',
]

export function buildAgentBlockJson(
	selected: Provider[],
	sourceDir: string,
	runtime: Runtime,
): string {
	let fragment: string

	if (selected.includes('openai') && selected.includes('github-copilot')) {
		fragment = readFragment(
			sourceDir,
			'agents/balanced-openai-github-copilot-agent-block.jsonc',
		)
	} else if (
		selected.includes('opencode-go') &&
		selected.includes('openai-compatible')
	) {
		fragment = readFragment(
			sourceDir,
			'agents/balanced-opencode-go-openai-compatible-agent-block.jsonc',
		)
	} else if (selected.length === 1 && selected[0] === 'github-copilot') {
		fragment = readFragment(
			sourceDir,
			'agents/balanced-github-copilot-only-agent-block.jsonc',
		)
	} else if (selected.length === 1 && selected[0] === 'openai-compatible') {
		fragment = readFragment(
			sourceDir,
			'agents/balanced-openai-compatible-only-agent-block.jsonc',
		)
	} else if (selected.length === 1 && selected[0] === 'opencode-go') {
		fragment = readFragment(
			sourceDir,
			'agents/balanced-opencode-go-only-agent-block.jsonc',
		)
	} else if (selected.every((p) => p === 'free-tier')) {
		fragment = readFragment(sourceDir, 'agents/free-tier-agent-block.jsonc')
	} else {
		fragment = readFragment(
			sourceDir,
			'agents/balanced-openai-only-agent-block.jsonc',
		)
	}

	// Append runtime-specific hidden entries before the closing }
	const hiddenAgents =
		runtime === 'kilocode' ? KILOCODE_HIDDEN : OPENCODE_HIDDEN
	const hiddenEntries = hiddenAgents
		.map((name) => `    "${name}": {\n      "hidden": true\n    }`)
		.join(',\n')

	const lastBrace = fragment.lastIndexOf('}')
	const beforeBrace = fragment.slice(0, lastBrace).trimEnd()
	const hasEntries = beforeBrace.endsWith('}')
	const separator = hasEntries ? ',\n' : '\n'

	return (
		beforeBrace +
		separator +
		hiddenEntries +
		'\n  ' +
		fragment.slice(lastBrace)
	)
}

/** Plugins registered by default; #273 owns `--plugins` selection. */
const DEFAULT_PLUGIN_NAMES = ['ponytail', 'wayforge-commands'] as const

/**
 * Plugin entries for a runtime filtered down to the default registration
 * (ponytail and wayforge-commands for OpenCode V2; Kilo stays ponytail-only
 * because its V1 entrypoints never ship a `wayforge-commands` variant).
 */
function defaultPluginEntries(runtime: Runtime): string[] {
	const prefixes = DEFAULT_PLUGIN_NAMES.map(
		(name) => `./${ARTIFACT_ROOT}/plugins/${name}`,
	)
	return pluginEntriesFor(runtime).filter((entry) =>
		prefixes.some(
			(prefix) => entry === prefix || entry.startsWith(`${prefix}/`),
		),
	)
}

/** Translate a V1 model fragment into the native V2 `Config.ModelEncoded`. */
function transformModelV2(
	model: Record<string, unknown>,
): Record<string, unknown> {
	const { id, options, ...rest } = model
	const out: Record<string, unknown> = { ...rest }
	if (id !== undefined) {
		out.modelID = id
	}
	if (options !== undefined) {
		out.settings = options
	}
	return out
}

/** Translate a V1 provider fragment into the native V2 `Config.ProviderEncoded`. */
function transformProviderV2(
	provider: Record<string, unknown>,
): Record<string, unknown> {
	const { npm, options, models, ...rest } = provider
	const out: Record<string, unknown> = { ...rest }
	if (typeof npm === 'string') {
		out.package = npm.startsWith('aisdk:') ? npm : `aisdk:${npm}`
	}
	if (options && typeof options === 'object') {
		const { baseURL, headers, ...settings } = options as Record<
			string,
			unknown
		>
		const merged: Record<string, unknown> = {}
		if (baseURL !== undefined) {
			merged.baseURL = baseURL
		}
		Object.assign(merged, settings)
		if (Object.keys(merged).length > 0) {
			out.settings = merged
		}
		if (headers !== undefined) {
			out.headers = headers
		}
	}
	if (models && typeof models === 'object') {
		out.models = Object.fromEntries(
			Object.entries(
				models as Record<string, Record<string, unknown>>,
			).map(([key, model]) => [key, transformModelV2(model)]),
		)
	}
	return out
}

/**
 * Native V2 `providers` block: reuses the V1 fragment concatenation and
 * translates each provider structurally (npm→package, options→settings/
 * headers, model id→modelID, model options→settings).
 */
function buildProvidersV2(
	selected: Provider[],
	sourceDir: string,
): Record<string, unknown> {
	const block = buildProviderBlockJson(selected, 'opencode', sourceDir)
	if (!block) {
		return {}
	}
	const v1 = JSON.parse(`{${block}}`) as Record<
		string,
		Record<string, unknown>
	>
	return Object.fromEntries(
		Object.entries(v1).map(([key, provider]) => [
			key,
			transformProviderV2(provider),
		]),
	)
}

/**
 * Native V2 `agents` block: reuses the V1 agent fragment (with hidden
 * entries appended) and renames its top-level `agent` key to `agents`.
 */
function buildAgentsV2(
	selected: Provider[],
	sourceDir: string,
): Record<string, unknown> {
	const block = buildAgentBlockJson(selected, sourceDir, 'opencode')
	const parsed = JSON.parse(`{${block}}`) as {
		agent: Record<string, unknown>
	}
	return parsed.agent
}

export function generateOpenCodeJsonc(opts: GenerateOptions): string {
	validateFreeTierRuntime(opts.selected, opts.runtime)

	const defaults = resolveDefaultModels(opts.selected)
	let finalModel = defaults.model
	let finalSmallModel = defaults.smallModel

	if (opts.modelOverride) {
		finalModel = opts.modelOverride
	}
	if (opts.smallModelOverride) {
		finalSmallModel = opts.smallModelOverride
	}

	const schemaUrl = schemaUrlFor(opts.runtime)

	if (opts.runtime === 'opencode') {
		const keys = RUNTIME_SHAPES[opts.runtime].keys
		const config = {
			$schema: schemaUrl,
			enabled_providers: JSON.parse(
				`[${buildEnabledProvidersJson(opts.selected, opts.runtime)}]`,
			) as string[],
			// V2 schema rejects empty strings for `model`/`small_model`, so
			// free-tier (no defaults) omits them entirely.
			...(finalModel ? { model: finalModel } : {}),
			...(finalSmallModel ? { small_model: finalSmallModel } : {}),
			default_agent: 'planner',
			share: 'disabled',
			[keys.agents]: buildAgentsV2(opts.selected, opts.sourceDir),
			[keys.providers]: buildProvidersV2(opts.selected, opts.sourceDir),
			[keys.plugins]: defaultPluginEntries(opts.runtime),
			skills: [SKILLS_CONFIG_PATH],
			[keys.permissions]: [
				{ action: 'skill', resource: '*', effect: 'allow' },
			],
		}
		return `${MANAGED_OPENCODE_HEADER}\n${JSON.stringify(config, null, 2)}\n`
	}

	const enabledProvidersJson = buildEnabledProvidersJson(
		opts.selected,
		opts.runtime,
	)
	const providerBlock = buildProviderBlockJson(
		opts.selected,
		opts.runtime,
		opts.sourceDir,
	)
	const agentBlock = buildAgentBlockJson(
		opts.selected,
		opts.sourceDir,
		opts.runtime,
	)
	const agentSection = agentBlock ? `${agentBlock},\n  ` : ''
	// Kilo expects `skills` as an object with `paths`; a bare array is
	// rejected as ConfigInvalidError. OpenCode (handled above) uses the
	// array form.
	const skillsLine = `"skills": { "paths": ["${SKILLS_CONFIG_PATH}"] },`

	return `${MANAGED_OPENCODE_HEADER}
{
  "\$schema": "${schemaUrl}",
  "enabled_providers": [${enabledProvidersJson}],
  "model": "${finalModel}",
  "small_model": "${finalSmallModel}",
  "default_agent": "planner",
  "share": "disabled",
  ${agentSection}"provider": {
${providerBlock}
  },
  "plugin": ["${PLUGIN_ENTRY}"],
  ${skillsLine}
  "permission": {
    "skill": {
      "*": "allow"
    }
  }
}
`
}

function isLegacyLayoutContent(content: string): boolean {
	return (
		content.includes(`${LEGACY_ARTIFACT_ROOT}/`) ||
		!content.includes('"skills"')
	)
}

/** Index just past the closing quote of the string starting at `start`. */
function skipJsonString(content: string, start: number): number {
	let i = start + 1
	while (i < content.length && content[i] !== '"') {
		if (content[i] === '\\') {
			i++
		}
		i++
	}
	return i + 1
}

/**
 * Exact top-level key match: scans JSON/JSONC content and reports whether
 * `"key":` appears at object depth 1. String contents and `//` comments are
 * skipped, so nested keys (e.g. an agent entry's `permission`) and text
 * inside string values never match.
 */
function hasExactKey(content: string, key: string): boolean {
	let depth = 0
	let i = 0
	while (i < content.length) {
		const ch = content[i]
		if (ch === '"') {
			const end = skipJsonString(content, i)
			if (depth === 1) {
				const name = content.slice(i + 1, end - 1)
				let j = end
				while (j < content.length && /\s/.test(content[j])) {
					j++
				}
				if (content[j] === ':' && name === key) {
					return true
				}
			}
			i = end
			continue
		}
		if (ch === '/' && content[i + 1] === '/') {
			while (i < content.length && content[i] !== '\n') {
				i++
			}
			continue
		}
		if (ch === '{' || ch === '[') {
			depth++
		} else if (ch === '}' || ch === ']') {
			depth--
		}
		i++
	}
	return false
}

/**
 * String values of a top-level JSON/JSONC array key, or null when the key is
 * absent or not an array. Reuses the same scanner discipline as
 * `hasExactKey`: string contents and `//` comments are skipped, and only
 * depth-2 strings (direct array elements) are collected.
 */
function topLevelArrayValues(
	content: string,
	key: string,
): string[] | null {
	let depth = 0
	let i = 0
	while (i < content.length) {
		const ch = content[i]
		if (ch === '"') {
			const end = skipJsonString(content, i)
			if (depth === 1) {
				const name = content.slice(i + 1, end - 1)
				let j = end
				while (j < content.length && /\s/.test(content[j])) {
					j++
				}
				if (content[j] === ':' && name === key) {
					let k = j + 1
					while (k < content.length && /\s/.test(content[k])) {
						k++
					}
					if (content[k] !== '[') return null
					depth++
					k++
					const values: string[] = []
					while (k < content.length) {
						const c = content[k]
						if (c === '"') {
							const e = skipJsonString(content, k)
							if (depth === 2) {
								values.push(content.slice(k + 1, e - 1))
							}
							k = e
							continue
						}
						if (c === '/' && content[k + 1] === '/') {
							while (k < content.length && content[k] !== '\n') {
								k++
							}
							continue
						}
						if (c === '[') {
							depth++
						} else if (c === ']') {
							depth--
							if (depth < 2) break
						}
						k++
					}
					return values
				}
			}
			i = end
			continue
		}
		if (ch === '/' && content[i + 1] === '/') {
			while (i < content.length && content[i] !== '\n') {
				i++
			}
			continue
		}
		if (ch === '{' || ch === '[') {
			depth++
		} else if (ch === '}' || ch === ']') {
			depth--
		}
		i++
	}
	return null
}

/**
 * Runtime-aware staleness check for wayforge-managed configs. Beyond the
 * legacy-layout checks (`.opencode/` references or a missing `"skills"`
 * key), an OpenCode config is stale when it lacks any native V2 key, still
 * carries a V1 singular key (from `RUNTIME_SHAPES`), or its top-level
 * `plugins` array is missing a default plugin entry (issue #279). Kilo
 * configs are only judged by the legacy checks for as long as Kilo stays V1.
 *
 * Wired into the install refresh loop.
 */
export function isRuntimeConfigStale(
	runtime: Runtime,
	filePath: string,
): boolean {
	if (!isManagedOpenCodeFile(filePath)) {
		return false
	}
	const content = fs.readFileSync(filePath, 'utf8')
	if (isLegacyLayoutContent(content)) {
		return true
	}
	if (runtime !== 'opencode') {
		return false
	}
	// Required native V2 keys for OpenCode and the V1 singular keys for
	// kilocode come from the descriptor; Kilo stays V1, revisit if it ships
	// V2 (issue #277).
	const requiredKeys = Object.values(RUNTIME_SHAPES.opencode.keys)
	const legacyKeys = Object.values(RUNTIME_SHAPES.kilocode.keys)
	if (
		requiredKeys.some((key) => !hasExactKey(content, key)) ||
		legacyKeys.some((key) => hasExactKey(content, key))
	) {
		return true
	}
	const requiredPlugins = defaultPluginEntries('opencode')
	const plugins = topLevelArrayValues(
		content,
		RUNTIME_SHAPES.opencode.keys.plugins,
	)
	return (
		!plugins ||
		requiredPlugins.some((entry) => !plugins.includes(entry))
	)
}

export function syncGeneratedOpenCodeJsonc(
	repo: string,
	runtime: Runtime,
	opts: GenerateOptions,
	ctx: ManifestContext,
): void {
	const configFile = configFileFor(runtime)
	if (!configFile) return
	const dst = path.join(repo, configFile)
	const parent = path.dirname(dst)

	if (fs.pathExistsSync(dst)) {
		const lstat = fs.lstatSync(dst)
		if (lstat.isSymbolicLink()) {
			if (!ctx.force) {
				const target = fs.readlinkSync(dst)
				ctx.log(
					`skip existing symlink (use --force to replace): ${dst} -> ${target}`,
				)
				return
			}
			rm(dst, ctx)
		} else {
			if (!ctx.force) {
				ctx.log(
					`skip existing non-symlink (use --force to regenerate): ${dst}`,
				)
				return
			}
			rm(dst, ctx)
		}
	}

	ensureDir(parent, ctx)
	const content = generateOpenCodeJsonc(opts)
	writeFile(dst, content, ctx)
	if (!ctx.dryRun) {
		ctx.log(`wrote runtime config: ${dst}`)
	}
}

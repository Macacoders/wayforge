import path from 'path'
import type { Runtime } from '../types.js'

/** Canonical installed artifact tree for every runtime. */
export const ARTIFACT_ROOT = '.agents'

/** Legacy installed tree written by earlier installer versions. */
export const LEGACY_ARTIFACT_ROOT = '.opencode'

/** Claude Code projection root (generated build artifacts, never source). */
export const CLAUDE_ROOT = '.claude'
/** Claude Code subagent directory. */
export const CLAUDE_AGENT_DIR = '.claude/agents'
/** Claude Code command directory. */
export const CLAUDE_COMMAND_DIR = '.claude/commands'
/** Claude Code skill directory. */
export const CLAUDE_SKILLS_DIR = '.claude/skills'
/** Claude Code memory entrypoint that imports `AGENTS.md`. */
export const CLAUDE_MEMORY_FILE = 'CLAUDE.md'

/** Categories installed into the artifact tree. */
export const CONTENT_CATEGORIES = [
	'agents',
	'commands',
	'skills',
	'plugins',
] as const

type ContentCategory = (typeof CONTENT_CATEGORIES)[number]

/** Categories read as generation inputs; never installed. */
export type InputCategory = 'config' | 'permissions'

/** Runtime-specific native directory used to reach the artifact tree. */
export const RUNTIME_POINTER_DIRS: Partial<Record<Runtime, string>> = {
	opencode: '.opencode',
	kilocode: '.kilo',
}

/** Runtimes that emit a generated config file (Claude projects native files). */
export type ConfigRuntime = Exclude<Runtime, 'claude'>

/** Top-level config key names a runtime expects in its generated config. */
export type RuntimeShapeKeys = Record<
	'agents' | 'providers' | 'plugins' | 'permissions',
	string
>

/** Runtime-specific shape of the generated config file. */
export interface RuntimeShape {
	/** Generated runtime config filename. */
	configFile: string
	/** JSON schema URL referenced by the generated config. */
	schemaUrl: string
	/** Top-level key names used by the runtime's config schema. */
	keys: RuntimeShapeKeys
	/** Repo-relative plugin entrypoints, POSIX separators. */
	pluginEntries: readonly string[]
	/** Minimum OpenCode major version; undefined when not applicable. */
	minimumOpenCodeMajor?: number
}

function pluginEntry(name: string, file?: string): string {
	return file
		? `./${ARTIFACT_ROOT}/plugins/${name}/${file}`
		: `./${ARTIFACT_ROOT}/plugins/${name}`
}

/** Plugins registered by default; #273 owns `--plugins` selection. */
const DEFAULT_PLUGIN_NAMES = ['ponytail', 'wayforge-commands'] as const

/** Resolved default plugin entries shared by config emission and staleness checks. */
export const DEFAULT_PLUGIN_ENTRIES = DEFAULT_PLUGIN_NAMES.map((name) =>
	pluginEntry(name),
)

/** Runtime-specific config shape data; the single source of truth. */
export const RUNTIME_SHAPES: Record<ConfigRuntime, RuntimeShape> = {
	opencode: {
		configFile: 'opencode.jsonc',
		schemaUrl: 'https://opencode.ai/config.json',
		keys: {
			agents: 'agents',
			providers: 'providers',
			plugins: 'plugins',
			permissions: 'permissions',
		},
		pluginEntries: [
			...DEFAULT_PLUGIN_ENTRIES,
			pluginEntry('session-tracker'),
			pluginEntry('token-counter'),
			pluginEntry('wayforge-update'),
		],
		minimumOpenCodeMajor: 2,
	},
	kilocode: {
		configFile: 'kilo.jsonc',
		schemaUrl: 'https://app.kilo.ai/config.json',
		keys: {
			agents: 'agent',
			providers: 'provider',
			plugins: 'plugin',
			permissions: 'permission',
		},
		pluginEntries: [
			pluginEntry('ponytail', 'ponytail.mjs'),
			pluginEntry('session-tracker', 'index.js'),
			pluginEntry('token-counter', 'index.js'),
			pluginEntry('wayforge-update', 'kilo.js'),
		],
	},
}

/** Every supported runtime. */
export const RUNTIMES: Runtime[] = ['opencode', 'kilocode', 'claude']

/** True when a runtime emits a generated config file. */
export function isConfigRuntime(runtime: Runtime): runtime is ConfigRuntime {
	return runtime in RUNTIME_SHAPES
}

/** Repo-relative generated config path for a runtime, or null when the runtime has no generated config file (Claude projects native files instead). */
export function configFileFor(runtime: Runtime): string | null {
	return isConfigRuntime(runtime) ? RUNTIME_SHAPES[runtime].configFile : null
}

/** True when `relativePath` is a generated runtime config file. */
export function isGeneratedConfigPath(relativePath: string): boolean {
	return RUNTIMES.some((runtime) => configFileFor(runtime) === relativePath)
}

/** Schema URL referenced by a runtime's generated config. */
export function schemaUrlFor(runtime: Runtime): string {
	if (!isConfigRuntime(runtime)) {
		throw new Error(`runtime '${runtime}' has no generated config`)
	}
	return RUNTIME_SHAPES[runtime].schemaUrl
}

/** Plugin entrypoints for a runtime, as a fresh array. */
export function pluginEntriesFor(runtime: Runtime): string[] {
	if (!isConfigRuntime(runtime)) {
		throw new Error(`runtime '${runtime}' has no generated config`)
	}
	return [...RUNTIME_SHAPES[runtime].pluginEntries]
}

/** Categories a runtime may reach through a pointer directory. */
type PointerCategory = 'agents' | 'commands'

/** Runtime-specific pointer categories; OpenCode V2 serves commands through the `wayforge-commands` plugin instead of a markdown pointer. */
const RUNTIME_POINTER_CATEGORIES: Partial<
	Record<Runtime, readonly PointerCategory[]>
> = {
	opencode: ['agents'],
	kilocode: ['agents', 'commands'],
}

/** Categories reached through a runtime directory pointer. */
export function pointerCategoriesFor(
	runtime: Runtime,
): readonly PointerCategory[] {
	return RUNTIME_POINTER_CATEGORIES[runtime] ?? []
}

/** OpenCode pointer retired in favor of plugin-owned commands (issue #279). */
export const RETIRED_OPENCODE_COMMAND_POINTER = '.opencode/commands'

/** Repo-relative pointer directories for a runtime; empty for projection runtimes like Claude. */
export function pointerPathsFor(runtime: Runtime): string[] {
	const root = RUNTIME_POINTER_DIRS[runtime]
	if (!root) return []
	return pointerCategoriesFor(runtime).map(
		(category) => `${root}/${category}`,
	)
}

/** Every runtime's pointer directories. */
export const POINTER_PATHS = RUNTIMES.flatMap((runtime) =>
	pointerPathsFor(runtime),
)

/** Normalize Windows backslashes to POSIX forward slashes. */
export function posixPath(p: string): string {
	return p.replace(/\\/g, '/')
}

/** True when a manifest path is a runtime pointer directory. */
export function isPointerPath(relPath: string): boolean {
	return POINTER_PATHS.includes(posixPath(relPath))
}

/** Generated config entry for the bundled plugin. */
export const PLUGIN_ENTRY = `./${ARTIFACT_ROOT}/plugins/ponytail/ponytail.mjs`

/** Generated config path for skill discovery. */
export const SKILLS_CONFIG_PATH = `./${ARTIFACT_ROOT}/skills`

/** Source directory holding a category's templates. */
export function sourceDirFor(
	sourceDir: string,
	category: ContentCategory | InputCategory,
): string {
	return path.join(sourceDir, 'base', category)
}

/** Installed tree-relative path for a category entry. */
export function destRelFor(
	category: ContentCategory,
	subpath?: string,
): string {
	return subpath
		? `${ARTIFACT_ROOT}/${category}/${subpath}`
		: `${ARTIFACT_ROOT}/${category}`
}

function isContentCategory(value: string): value is ContentCategory {
	return (CONTENT_CATEGORIES as readonly string[]).includes(value)
}

interface ArtifactRelPath {
	category: ContentCategory
	subpath: string
}

/** Split an artifact path under the canonical or legacy root. */
function parseArtifactRel(relPath: string): ArtifactRelPath | null {
	const normalized = posixPath(relPath)
	for (const root of [ARTIFACT_ROOT, LEGACY_ARTIFACT_ROOT]) {
		const prefix = `${root}/`
		if (!normalized.startsWith(prefix)) {
			continue
		}

		const rest = normalized.slice(prefix.length)
		const separator = rest.indexOf('/')
		if (separator <= 0) {
			return null
		}

		const category = rest.slice(0, separator)
		const subpath = rest.slice(separator + 1)
		if (!isContentCategory(category) || !subpath) {
			return null
		}

		return { category, subpath }
	}

	return null
}

/** True when a managed path was written by a legacy `.opencode` install. */
export function isLegacyManagedPath(relPath: string): boolean {
	return posixPath(relPath).startsWith(`${LEGACY_ARTIFACT_ROOT}/`)
}

/**
 * Canonical destination for a managed path, translating legacy `.opencode`
 * prefixes into the `.agents/` tree.
 */
export function destRelForManagedPath(relPath: string): string | null {
	const parsed = parseArtifactRel(relPath)
	return parsed ? destRelFor(parsed.category, parsed.subpath) : null
}

/**
 * Source file for a managed artifact path, or null when the path does not
 * belong to a content category under the canonical or legacy root.
 */
export function sourceForDest(
	sourceDir: string,
	relPath: string,
): string | null {
	const parsed = parseArtifactRel(relPath)
	return parsed
		? path.join(sourceDirFor(sourceDir, parsed.category), parsed.subpath)
		: null
}

import fs from 'fs-extra'
import path from 'path'
import type { ManifestContext } from './context.js'
import { writeFile } from './files.js'
import { isManagedFile, readFileLines, syncManagedTree } from './manifest.js'

/**
 * Scan `agents.yml` for one agent's permission entries and return the block
 * lines relative to the agent key (without the `permission:` header), or null
 * when the agent has no entry. Shared by `renderAgentPermissionBlock` and
 * `parseAgentPermissions` so both see the same parsed surface.
 */
function agentPermissionLines(
	agentName: string,
	permissionsFile: string,
): string[] | null {
	const lines = readFileLines(permissionsFile)

	let inAgents = false
	let agentsIndent = 0
	let capturing = false
	let targetIndent = 0
	const output: string[] = []

	for (const line of lines) {
		if (!inAgents) {
			const trimmed = line.trim()
			if (trimmed === 'agents:') {
				inAgents = true
				agentsIndent = line.length - line.trimStart().length
			}
			continue
		}

		if (line.trim() === '') {
			continue
		}

		const indent = line.length - line.trimStart().length

		if (indent <= agentsIndent) {
			inAgents = false
			continue
		}

		if (indent === agentsIndent + 2) {
			const agentMatch = matchAgentKey(line.slice(indent))
			if (agentMatch) {
				if (agentMatch === agentName) {
					capturing = true
					targetIndent = indent
				} else if (capturing) {
					break
				} else {
					capturing = false
				}
				continue
			}
		}

		if (!capturing) {
			continue
		}

		if (indent <= targetIndent) {
			break
		}

		if (line.trim().startsWith('#')) {
			continue
		}

		output.push(line.slice(targetIndent))
	}

	return capturing ? output : null
}

/** Render the V1 `permission:` block from already-captured block lines. */
function renderV1PermissionBlock(blockLines: string[]): string {
	return ['permission:', ...blockLines].join('\n')
}

/**
 * Render the OpenCode V2 `permissions:` rule list from parsed permissions.
 * Rules are `{ action, resource, effect }` triples in `agents.yml` order:
 * scalars become one rule with `resource: "*"`, maps emit one rule per entry,
 * `bash` maps to `shell` and `task` maps to `subagent` (deny `*` first, then
 * allow entries).
 */
function renderV2PermissionRules(perms: AgentPermissions): string {
	const rules: string[] = []
	const push = (action: string, resource: string, effect: string): void => {
		rules.push(`  - action: ${action}`)
		rules.push(`    resource: "${resource}"`)
		rules.push(`    effect: ${effect}`)
	}

	if (perms.read) {
		push('read', '*', perms.read)
	}
	if (perms.edit) {
		push('edit', '*', perms.edit)
	}
	if (perms.question !== null) {
		push('question', '*', perms.question)
	}
	if (perms.bash) {
		for (const [resource, effect] of Object.entries(perms.bash)) {
			push('shell', resource, effect)
		}
	}
	if (perms.externalDirectory) {
		for (const [resource, effect] of Object.entries(
			perms.externalDirectory,
		)) {
			push('external_directory', resource, effect)
		}
	}
	if (perms.task !== null) {
		push('subagent', '*', perms.task)
	} else if (perms.taskMap) {
		for (const [resource, effect] of Object.entries(perms.taskMap)) {
			push('subagent', resource, effect)
		}
	}

	return ['permissions:', ...rules].join('\n')
}

export function renderAgentPermissionBlock(
	agentName: string,
	permissionsFile: string,
): string {
	const blockLines = agentPermissionLines(agentName, permissionsFile)

	if (blockLines === null) {
		throw new Error(
			`missing permissions in ${permissionsFile} for agent '${agentName}'`,
		)
	}

	return renderV1PermissionBlock(blockLines)
}

function matchAgentKey(trimmed: string): string | null {
	// Match /^([^:#]+):[[:space:]]*$/ from awk
	const match = trimmed.match(/^([^:#]+):\s*$/)
	if (!match) {
		return null
	}
	return match[1].trim()
}

/** Permission values parsed from one agent's `agents.yml` entry. */
export interface AgentPermissions {
	read: string
	edit: string
	question: string | null
	bash: Record<string, string> | null
	externalDirectory: Record<string, string> | null
	/** Scalar `task` value (`deny`), or null when `task` is a map. */
	task: string | null
	/** `task` map entries, or null when `task` is a scalar or absent. */
	taskMap: Record<string, string> | null
	/** Subagent names allowed by a `task` map, in file order. */
	taskAllowList: string[] | null
}

type PermissionValue = string | Record<string, string>

/**
 * Parse the flat `key: value` / nested-map block lines produced by
 * `agentPermissionLines`. Keys may be quoted (`"*": allow`); values are plain
 * scalars. No YAML dependency: the file contract is flat YAML (ADR-0009).
 */
function parsePermissionBlock(
	lines: string[],
): Record<string, PermissionValue> {
	const result: Record<string, PermissionValue> = {}
	let currentKey: string | null = null

	for (const line of lines) {
		const trimmed = line.trim()
		if (trimmed === '') continue
		const match = trimmed.match(/^("[^"]+"|[^:#]+):\s*(.*)$/)
		if (!match) continue
		const key = match[1].replace(/^"|"$/g, '')
		const value = match[2]
		if (line.length - line.trimStart().length === 2) {
			if (value === '') {
				currentKey = key
				result[key] = {}
			} else {
				currentKey = null
				result[key] = value
			}
		} else if (currentKey) {
			;(result[currentKey] as Record<string, string>)[key] = value
		}
	}

	return result
}

function asString(value: PermissionValue | undefined): string | null {
	return typeof value === 'string' ? value : null
}

function asMap(
	value: PermissionValue | undefined,
): Record<string, string> | null {
	return value && typeof value === 'object' ? value : null
}

/**
 * Structured view of one agent's `agents.yml` entry, for consumers that need
 * permission semantics (the Claude projection) instead of the rendered block.
 */
export function parseAgentPermissions(
	agentName: string,
	permissionsFile: string,
): AgentPermissions {
	const blockLines = agentPermissionLines(agentName, permissionsFile)
	if (blockLines === null) {
		throw new Error(
			`missing permissions in ${permissionsFile} for agent '${agentName}'`,
		)
	}
	return parseAgentPermissionsFromLines(blockLines)
}

function parseAgentPermissionsFromLines(
	blockLines: string[],
): AgentPermissions {
	const parsed = parsePermissionBlock(blockLines)
	const task = parsed.task
	const taskMap = asMap(task)
	let taskAllowList: string[] | null = null
	if (taskMap) {
		taskAllowList = Object.entries(taskMap)
			.filter(([key, value]) => key !== '*' && value === 'allow')
			.map(([key]) => key)
	}

	return {
		read: asString(parsed.read) ?? '',
		edit: asString(parsed.edit) ?? '',
		question: asString(parsed.question),
		bash: asMap(parsed.bash),
		externalDirectory: asMap(parsed.external_directory),
		task: asString(task),
		taskMap,
		taskAllowList,
	}
}

/**
 * Render the OpenCode V2 `permissions:` rule list for one agent. Rules are
 * `{ action, resource, effect }` triples in `agents.yml` order: scalars become
 * one rule with `resource: "*"`, maps emit one rule per entry, `bash` maps to
 * `shell` and `task` maps to `subagent` (deny `*` first, then allow entries).
 */
export function renderAgentV2PermissionBlock(
	agentName: string,
	permissionsFile: string,
): string {
	return renderV2PermissionRules(
		parseAgentPermissions(agentName, permissionsFile),
	)
}

export function renderAgentWithCentralPermissions(
	srcFile: string,
	dstFile: string,
	agentName: string,
	permissionsFile: string,
	ctx: ManifestContext,
): void {
	let permissionBlock: string
	let v2PermissionBlock: string
	try {
		const blockLines = agentPermissionLines(agentName, permissionsFile)
		if (blockLines === null) {
			throw new Error('missing permissions')
		}
		permissionBlock = renderV1PermissionBlock(blockLines)
		v2PermissionBlock = renderV2PermissionRules(
			parseAgentPermissionsFromLines(blockLines),
		)
	} catch {
		ctx.log(
			`error: missing permissions in ${permissionsFile} for agent '${agentName}'`,
		)
		process.exit(1)
	}

	if (permissionBlock === '') {
		ctx.log(
			`error: missing permissions in ${permissionsFile} for agent '${agentName}'`,
		)
		process.exit(1)
	}

	const combinedBlock = [permissionBlock, v2PermissionBlock].join('\n')

	if (ctx.dryRun) {
		ctx.log(`DRY-RUN: would render centralized permissions: ${dstFile}`)
		return
	}

	const lines = readFileLines(srcFile)
	const output: string[] = []

	let inFrontmatter = false
	let frontmatterDone = false
	let skippingPermission = false
	let permissionIndent = -1
	let inserted = false

	for (const line of lines) {
		if (line === '---') {
			if (!inFrontmatter) {
				inFrontmatter = true
				output.push(line)
				continue
			}

			if (!frontmatterDone) {
				if (!inserted) {
					inserted = insertPermissionBlock(output, combinedBlock, 0)
				}
				frontmatterDone = true
				inFrontmatter = false
				output.push(line)
				continue
			}
		}

		if (!inFrontmatter || frontmatterDone) {
			output.push(line)
			continue
		}

		const indent = line.length - line.trimStart().length
		const trimmed = line.slice(indent).trim()

		if (skippingPermission) {
			if (trimmed === '' || indent > permissionIndent) {
				continue
			}
			skippingPermission = false
		}

		if (trimmed === 'permission:' || trimmed === 'permissions:') {
			skippingPermission = true
			permissionIndent = indent
			continue
		}

		output.push(line)

		if (!inserted && trimmed.startsWith('description:')) {
			inserted = insertPermissionBlock(output, combinedBlock, indent)
		}
	}

	while (output.length > 0 && output[output.length - 1] === '') {
		output.pop()
	}

	writeFile(dstFile, output.join('\n'), ctx)
}

function insertPermissionBlock(
	output: string[],
	permissionBlock: string,
	indent: number,
): boolean {
	const prefix = ' '.repeat(indent)
	const blockLines = permissionBlock.split('\n')
	for (const bl of blockLines) {
		output.push(prefix + bl)
	}
	return true
}

export function syncAgentsTreeWithPermissions(
	srcDir: string,
	dstDir: string,
	permissionsFile: string,
	ctx: ManifestContext,
): void {
	const result = syncManagedTree(srcDir, dstDir, ctx)
	if (result.action !== 'copied') {
		return
	}

	const entries = fs.readdirSync(srcDir, { withFileTypes: true })
	for (const entry of entries) {
		if (!entry.isFile() || !entry.name.endsWith('.md')) {
			continue
		}

		const agentFile = entry.name
		const agentName = agentFile.slice(0, -3)
		const dstAgent = path.join(dstDir, agentFile)

		if (!isManagedFile(dstAgent)) {
			ctx.log(
				`skip conflict with unmanaged path (preserving local content): ${dstAgent}`,
			)
			continue
		}

		renderAgentWithCentralPermissions(
			path.join(srcDir, agentFile),
			dstAgent,
			agentName,
			permissionsFile,
			ctx,
		)
	}
}

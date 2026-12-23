import { describe, it, expect, vi, afterEach } from 'vitest'
import { mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
	collectFiles,
	formatResults,
	isSupportedFile,
	resolvePatterns,
} from '../../../base/plugins/lib/file-scan.js'
import { createSessionTracker } from '../../../base/plugins/lib/session-summary.js'
import { subscribeEvents } from '../../../base/plugins/lib/subscribe-events.js'
import {
	applyCommandMode,
	applyMode,
	clearMode,
	getMode,
	setMode,
} from '../../../base/plugins/ponytail/ponytail-config.js'
import {
	createTempDirTracker,
	makeEventSource,
} from '../helpers/plugin.js'

const tempDirs = createTempDirTracker()
const makeTempDir = tempDirs.make

afterEach(() => tempDirs.cleanup())

describe('file-scan resolvePatterns', () => {
	it('expands an existing directory to a recursive glob', async () => {
		const dir = await makeTempDir('wayforge-scan-')
		const patterns = resolvePatterns([dir], os.tmpdir())
		expect(patterns).toEqual([path.join(dir, '**', '*')])
	})

	it('keeps an existing file as a resolved file path', async () => {
		const dir = await makeTempDir('wayforge-scan-')
		const file = path.join(dir, 'a.md')
		await writeFile(file, 'x', 'utf8')
		const patterns = resolvePatterns([file], os.tmpdir())
		expect(patterns).toEqual([path.resolve(file)])
	})

	it('keeps a nonexistent path as a resolved glob pattern', () => {
		const missing = path.join(
			os.tmpdir(),
			'wayforge-missing-xyz',
			'**',
			'*',
		)
		const patterns = resolvePatterns([missing], os.tmpdir())
		expect(patterns).toEqual([path.resolve(missing)])
	})
})

describe('file-scan collectFiles', () => {
	it('collects files recursively, skips node_modules/.git, dedupes, sorts', async () => {
		const dir = await makeTempDir('wayforge-collect-')
		await mkdir(path.join(dir, 'sub'), { recursive: true })
		await mkdir(path.join(dir, 'node_modules'), { recursive: true })
		await mkdir(path.join(dir, '.git'), { recursive: true })
		const b = path.join(dir, 'b.md')
		const a = path.join(dir, 'sub', 'a.md')
		await writeFile(b, 'b', 'utf8')
		await writeFile(a, 'a', 'utf8')
		await writeFile(path.join(dir, 'node_modules', 'skip.md'), 's', 'utf8')
		await writeFile(path.join(dir, '.git', 'skip.md'), 's', 'utf8')

		// Overlapping patterns: directory glob plus an explicit file.
		const files = collectFiles([
			path.join(dir, '**', '*'),
			path.join(dir, 'b.md'),
		])

		// Default sort is lexicographic: "b.md" sorts before "sub\...".
		expect(files).toEqual([path.normalize(b), path.normalize(a)])
	})
})

describe('file-scan isSupportedFile', () => {
	it('matches extensions case-insensitively', () => {
		expect(isSupportedFile('notes.MD')).toBe(true)
		expect(isSupportedFile('notes.md')).toBe(true)
	})

	it('rejects unsupported extensions', () => {
		expect(isSupportedFile('image.png')).toBe(false)
	})
})

describe('file-scan formatResults', () => {
	it('returns only the encoding footer for empty results', () => {
		expect(formatResults([], 0)).toBe('Encoding: cl100k_base')
	})

	it('renders the table with a total row and encoding footer', () => {
		const output = formatResults(
			[
				['a.md', 2],
				['b.md', 3],
			],
			5,
		)
		expect(output).toContain('File')
		expect(output).toContain('Tokens')
		expect(output).toContain('Total (2 files):')
		expect(output).toMatch(/Total \(2 files\):\s*\|\s*5/)
		expect(output.trim().endsWith('Encoding: cl100k_base')).toBe(true)
	})
})

describe('session-summary createSessionTracker', () => {
	it('renders a placeholder for a fresh session', () => {
		const tracker = createSessionTracker()
		const summary = tracker.renderSummary(
			's-fresh',
			tracker.getSession('s-fresh'),
		)
		expect(summary).toContain('No token usage recorded for this session.')
	})

	it('sorts agents by total desc, shows percentages, cache, and cost', () => {
		const tracker = createSessionTracker()
		const session = tracker.getSession('s-agents')
		tracker.accumulateTokens(
			session,
			'planner',
			{
				input: 26,
				cache: { read: 3, write: 1 },
			},
			0.5,
		)
		tracker.accumulateTokens(session, 'code', { input: 21 }, 0.25)
		const summary = tracker.renderSummary('s-agents', session)

		const plannerRow = summary.indexOf('planner')
		const codeRow = summary.indexOf('code')
		expect(plannerRow).toBeGreaterThan(-1)
		expect(codeRow).toBeGreaterThan(plannerRow)
		expect(summary).toContain('58.8%')
		expect(summary).toContain('41.2%')
		expect(summary).toContain('4 (3 read / 1 write)')
		expect(summary).toMatch(/Estimated cost:\*\* \$0[.,]750000/)
	})

	it('sorts tools and commands by count desc then name', () => {
		const tracker = createSessionTracker()
		const session = tracker.getSession('s-tools')
		// Tools are only rendered when the session has token usage.
		tracker.accumulateTokens(session, 'planner', { input: 1 })
		tracker.countTool(session, 'bash')
		tracker.countTool(session, 'read')
		tracker.countTool(session, 'read')
		tracker.countTool(session, 'read')
		tracker.countTool(session, 'zed')
		tracker.countTool(session, 'zed')
		tracker.countCommand(session, '/compact')
		tracker.countCommand(session, '/review')
		tracker.countCommand(session, '/review')

		const summary = tracker.renderSummary('s-tools', session)
		const toolsSection = summary.slice(
			summary.indexOf('### Tool invocations'),
			summary.indexOf('### Command invocations'),
		)
		expect(toolsSection.indexOf('read')).toBeLessThan(
			toolsSection.indexOf('zed'),
		)
		expect(toolsSection.indexOf('zed')).toBeLessThan(
			toolsSection.indexOf('bash'),
		)
		const commandsSection = summary.slice(
			summary.indexOf('### Command invocations'),
		)
		expect(commandsSection.indexOf('/review')).toBeLessThan(
			commandsSection.indexOf('/compact'),
		)
	})

	it('reports empty tool and command sections', () => {
		const tracker = createSessionTracker()
		const session = tracker.getSession('s-empty')
		tracker.accumulateTokens(session, 'planner', { input: 1 })
		const summary = tracker.renderSummary('s-empty', session)
		expect(summary).toContain('No tool invocations recorded.')
		expect(summary).toContain('No command invocations recorded.')
	})

	it('tolerates missing tokens, missing cache, and non-number cost', () => {
		const tracker = createSessionTracker()
		const session = tracker.getSession('s-missing')
		tracker.accumulateTokens(session, undefined, undefined, 'not-a-number')
		const summary = tracker.renderSummary('s-missing', session)
		expect(summary).not.toContain('NaN')
		expect(summary).toContain('unknown')
	})

	it('countTool and countCommand increment counts', () => {
		const tracker = createSessionTracker()
		const session = tracker.getSession('s-counts')
		tracker.countTool(session, 'read')
		tracker.countTool(session, 'read')
		tracker.countCommand(session, '/compact')
		expect(session.tools.get('read')).toBe(2)
		expect(session.commands.get('/compact')).toBe(1)
	})

	it('deleteSession drops accumulated state for one session', () => {
		const tracker = createSessionTracker()
		const session = tracker.getSession('s-delete')
		tracker.accumulateTokens(session, 'planner', { input: 5 })
		tracker.countTool(session, 'read')
		expect(tracker.renderSummary('s-delete', session)).toContain('planner')

		tracker.deleteSession('s-delete')
		const fresh = tracker.getSession('s-delete')
		expect(tracker.renderSummary('s-delete', fresh)).toContain(
			'No token usage recorded for this session.',
		)
	})
})

describe('subscribe-events', () => {
	it('delivers events and cleanup aborts the subscription signal', async () => {
		const onEvent = vi.fn()
		const { event, subscriptions } = makeEventSource([{ n: 1 }, { n: 2 }])
		const cleanup = subscribeEvents({ event } as never, onEvent)
		await vi.waitFor(() => {
			expect(onEvent).toHaveBeenCalledTimes(2)
		})
		expect(onEvent).toHaveBeenCalledWith({ n: 1 })
		expect(onEvent).toHaveBeenCalledWith({ n: 2 })
		expect(subscriptions[0]!.signal?.aborted).toBe(false)
		cleanup()
		expect(subscriptions[0]!.signal?.aborted).toBe(true)
	})

	it('swallows a stream that throws mid-iteration after delivering earlier events', async () => {
		const onEvent = vi.fn()
		const event = {
			subscribe: () =>
				(async function* () {
					yield { n: 1 }
					throw new Error('stream blew up')
				})(),
		}
		const cleanup = subscribeEvents({ event } as never, onEvent)
		await vi.waitFor(() => {
			expect(onEvent).toHaveBeenCalledTimes(1)
		})
		// Give the async loop a chance to surface any unhandled rejection.
		await new Promise((resolve) => setTimeout(resolve, 10))
		expect(onEvent).toHaveBeenCalledTimes(1)
		expect(typeof cleanup).toBe('function')
	})

	it('returns a cleanup function when ctx.event.subscribe throws synchronously', async () => {
		const event = {
			subscribe: () => {
				throw new Error('subscribe failed')
			},
		}
		const onEvent = vi.fn()
		const cleanup = subscribeEvents({ event } as never, onEvent)
		expect(typeof cleanup).toBe('function')
		await new Promise((resolve) => setTimeout(resolve, 10))
		expect(onEvent).not.toHaveBeenCalled()
	})
})

describe('ponytail-config', () => {
	afterEach(() => {
		vi.unstubAllEnvs()
	})

	it('uses PONYTAIL_DEFAULT_MODE when the session has no override', () => {
		vi.stubEnv('PONYTAIL_DEFAULT_MODE', 'ultra')
		expect(getMode('cfg-env')).toBe('ultra')
	})

	it('ignores an invalid PONYTAIL_DEFAULT_MODE and falls back to full', () => {
		vi.stubEnv('PONYTAIL_DEFAULT_MODE', 'bogus')
		expect(getMode('cfg-invalid-env')).toBe('full')
	})

	it('defaults to full when nothing is set', () => {
		expect(getMode('cfg-default')).toBe('full')
	})

	it('session mode overrides the env default', () => {
		vi.stubEnv('PONYTAIL_DEFAULT_MODE', 'ultra')
		setMode('lite', 'cfg-override')
		expect(getMode('cfg-override')).toBe('lite')
	})

	it('setMode stores a valid mode for one session only', () => {
		setMode('lite', 'cfg-session')
		expect(getMode('cfg-session')).toBe('lite')
		expect(getMode('cfg-other')).toBe('full')
	})

	it('setMode ignores invalid modes and missing session ids', () => {
		setMode('lite', 'cfg-invalid-mode')
		setMode('bogus', 'cfg-invalid-mode')
		setMode('ultra')
		expect(getMode('cfg-invalid-mode')).toBe('lite')
		expect(getMode('cfg-no-session')).toBe('full')
	})

	it('clearMode removes only one session override', () => {
		setMode('lite', 'cfg-clear-a')
		setMode('ultra', 'cfg-clear-b')
		clearMode('cfg-clear-a')
		expect(getMode('cfg-clear-a')).toBe('full')
		expect(getMode('cfg-clear-b')).toBe('ultra')
		clearMode('cfg-clear-b')
		expect(getMode('cfg-clear-b')).toBe('full')
	})

	it('applyMode stores the first valid token for the session', () => {
		applyMode(' lite extra', 'cfg-apply')
		expect(getMode('cfg-apply')).toBe('lite')
	})

	it('applyMode ignores an invalid first token', () => {
		applyMode(' bogus extra', 'cfg-apply-bad')
		expect(getMode('cfg-apply-bad')).toBe('full')
	})

	it('applyCommandMode stores the mode from /ponytail args', () => {
		applyCommandMode('/ponytail ultra please', 'cfg-cmd')
		expect(getMode('cfg-cmd')).toBe('ultra')
	})

	it('applyCommandMode handles tab-separated args', () => {
		applyCommandMode('/ponytail\tlite', 'cfg-tab')
		expect(getMode('cfg-tab')).toBe('lite')
	})

	it('applyCommandMode ignores non-ponytail or bare /ponytail text', () => {
		applyCommandMode('/ponytailx full', 'cfg-nope')
		applyCommandMode('/ponytail', 'cfg-nope')
		applyCommandMode('just ordinary text', 'cfg-nope')
		expect(getMode('cfg-nope')).toBe('full')
	})
})

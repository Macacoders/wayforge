import { describe, it, expect, afterEach, vi } from 'vitest'
import {
	mkdir,
	writeFile,
	readFile as fsReadFile,
	readdir,
} from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

vi.mock('@opencode/plugin', () => ({
	Plugin: { define: (d: unknown) => d },
}))

vi.mock('@opencode/plugin/rpc', () => ({
	Rpc: { define: (d: unknown) => d },
}))

vi.mock('@opencode/plugin/tui', () => ({
	Plugin: { define: (d: unknown) => d },
}))

import {
	createTempDirTracker,
	makeEventSource,
} from '../helpers/plugin.js'

import {
	buildToastMessage,
	isUpdateCheckEnabled,
	resolveInstallPrefix,
	resolveCachePath,
	readCache,
	writeCache,
	createNotifier,
	parseSemver,
	isNewer,
} from '../../../base/plugins/wayforge-update/core.js'
import { server as opencodeServer } from '../../../base/plugins/wayforge-update/index.js'
import kiloPlugin from '../../../base/plugins/wayforge-update/kilo.js'
import wayforgeUpdateV2 from '../../../base/plugins/wayforge-update/index.v2.js'
import wayforgeUpdateTui from '../../../base/plugins/wayforge-update/tui.js'
import { UpdateRpc } from '../../../base/plugins/wayforge-update/rpc.js'

/** Production tag URL that passes the redirect validation. */
const PROD_TAG_BASE = 'https://github.com/Macacoders/wayforge/releases/tag/'
const PROD_LOOKUP_URL = 'https://github.com/Macacoders/wayforge/releases/latest'

const tempDirs = createTempDirTracker()
const makeTempDir = () => tempDirs.make('wayforge-update-test-')

afterEach(async () => {
	await tempDirs.cleanup()
})

function redirectResponse(tag: string): Response {
	return {
		ok: false,
		status: 302,
		headers: new Headers({ location: `${PROD_TAG_BASE}${tag}` }),
	} as unknown as Response
}

function redirectFetch(tag: string) {
	return vi.fn(async () => redirectResponse(tag)) as unknown as typeof fetch
}

function failingFetch() {
	return vi.fn(async () => {
		throw new Error('network down')
	}) as unknown as typeof fetch
}

function makeClient() {
	return { tui: { showToast: vi.fn(async () => undefined) } }
}

const EXPECTED_TOAST = {
	body: {
		message:
			'wayforge v1.0.3 is available (installed v1.0.2). Run `wfg upgrade` to update.',
		variant: 'info',
	},
}

function expectNoOp(
	result: { checked: boolean; notified: boolean },
	fetchMock: ReturnType<typeof redirectFetch>,
	client: ReturnType<typeof makeClient>,
) {
	expect(result).toMatchObject({ checked: false, notified: false })
	expect(fetchMock).not.toHaveBeenCalled()
	expect(client.tui.showToast).not.toHaveBeenCalled()
}

function gatedFetch() {
	let releaseFetch: () => void = () => undefined
	let signalFetchEntered: () => void = () => undefined
	const fetchEntered = new Promise<void>((resolve) => {
		signalFetchEntered = resolve
	})
	const fetchImpl = vi.fn(() => {
		signalFetchEntered()
		return new Promise<Response>((resolve) => {
			releaseFetch = () => resolve(redirectResponse('v1.0.3'))
		})
	}) as unknown as typeof fetch
	return { fetchImpl, fetchEntered, release: () => releaseFetch() }
}

function sessionCreated() {
	return { event: { type: 'session.created', properties: {} } }
}

interface Fixture {
	dir: string
	prefix: string
	cachePath: string
}

async function writeVersionFile(prefix: string, version: string) {
	const dir = path.join(prefix, 'share', 'wayforge')
	await mkdir(dir, { recursive: true })
	await writeFile(path.join(dir, 'VERSION'), `${version}\n`, 'utf8')
}

async function writeCacheFile(cachePath: string, value: unknown) {
	await writeFile(cachePath, JSON.stringify(value), 'utf8')
}

async function readCacheFile(cachePath: string) {
	return JSON.parse(await fsReadFile(cachePath, 'utf8'))
}

describe('runtime gate (isUpdateCheckEnabled)', () => {
	const cases: Array<[Record<string, string>, boolean]> = [
		[{}, false],
		[{ WAYFORGE_UPDATE_CHECK: '' }, false],
		[{ WAYFORGE_UPDATE_CHECK: '0' }, false],
		[{ WAYFORGE_UPDATE_CHECK: 'false' }, false],
		[{ WAYFORGE_UPDATE_CHECK: 'FALSE' }, false],
		[{ WAYFORGE_UPDATE_CHECK: 'yes' }, false],
		[{ WAYFORGE_UPDATE_CHECK: 'off' }, false],
		[{ WAYFORGE_UPDATE_CHECK: '1' }, true],
		[{ WAYFORGE_UPDATE_CHECK: 'true' }, true],
		[{ WAYFORGE_UPDATE_CHECK: 'TRUE' }, true],
		[{ WAYFORGE_UPDATE_CHECK: ' 1 ' }, true],
	]

	for (const [env, expected] of cases) {
		it(`returns ${expected} for ${JSON.stringify(env)}`, () => {
			expect(isUpdateCheckEnabled(env)).toBe(expected)
		})
	}
})

describe('resolveInstallPrefix / resolveCachePath', () => {
	it('prefers WAYFORGE_INSTALL_DIR', () => {
		expect(
			resolveInstallPrefix({ WAYFORGE_INSTALL_DIR: '/tmp/wf' }, 'linux'),
		).toBe(path.resolve('/tmp/wf'))
	})

	it('uses LOCALAPPDATA\\wayforge on Windows', () => {
		expect(
			resolveInstallPrefix(
				{ LOCALAPPDATA: 'C:\\Users\\t\\AppData\\Local' },
				'win32',
			),
		).toBe(path.join('C:\\Users\\t\\AppData\\Local', 'wayforge'))
	})

	it('uses ~/.wayforge on non-Windows', () => {
		const prefix = resolveInstallPrefix({}, 'linux')
		expect(prefix.endsWith(path.join('.wayforge'))).toBe(true)
	})

	it('defaults to the user cache dir per platform', () => {
		expect(
			resolveCachePath(
				{ LOCALAPPDATA: 'C:\\Users\\t\\AppData\\Local' },
				'win32',
			),
		).toBe(
			path.join(
				'C:\\Users\\t\\AppData\\Local',
				'wayforge',
				'update-notifier.json',
			),
		)
		expect(resolveCachePath({ XDG_CACHE_HOME: '/xdg' }, 'linux')).toBe(
			path.join('/xdg', 'wayforge', 'update-notifier.json'),
		)
		expect(resolveCachePath({}, 'linux')).toBe(
			path.join(
				os.homedir(),
				'.cache',
				'wayforge',
				'update-notifier.json',
			),
		)
	})
})

describe('cache helpers', () => {
	it('discards corrupt JSON', async () => {
		const dir = await makeTempDir()
		const cachePath = path.join(dir, 'cache.json')
		await writeFile(cachePath, 'not json', 'utf8')
		expect(await readCache(cachePath)).toBeNull()
	})

	it('discards a mismatched schema version', async () => {
		const dir = await makeTempDir()
		const cachePath = path.join(dir, 'cache.json')
		await writeCacheFile(cachePath, {
			schemaVersion: 2,
			lastChecked: new Date().toISOString(),
			latestVersion: null,
			notifiedVersion: null,
		})
		expect(await readCache(cachePath)).toBeNull()
	})

	it('round-trips a valid cache and leaves no temp file', async () => {
		const dir = await makeTempDir()
		const cachePath = path.join(dir, 'cache.json')
		const cache = {
			schemaVersion: 1,
			lastChecked: new Date().toISOString(),
			latestVersion: 'v1.0.3',
			notifiedVersion: null,
		}
		expect(await writeCache(cachePath, cache)).toBe(true)
		expect(await readCache(cachePath)).toEqual(cache)
		expect((await readdir(dir)).filter((f) => f.endsWith('.tmp'))).toEqual(
			[],
		)
	})

	it('writeCache creates a missing parent directory', async () => {
		const dir = await makeTempDir()
		const cachePath = path.join(
			dir,
			'nested',
			'wayforge',
			'update-notifier.json',
		)
		const cache = {
			schemaVersion: 1,
			lastChecked: new Date().toISOString(),
			latestVersion: null,
			notifiedVersion: null,
		}
		expect(await writeCache(cachePath, cache)).toBe(true)
		expect(JSON.parse(await fsReadFile(cachePath, 'utf8'))).toEqual(cache)
	})

	it('writeCache swallows failures and cleans up its temp file', async () => {
		const dir = await makeTempDir()
		const cachePath = path.join(dir, 'update-notifier.json')
		// A directory at the final path makes the atomic rename fail.
		await mkdir(cachePath)
		expect(await writeCache(cachePath, {})).toBe(false)
		expect((await readdir(dir)).filter((f) => f.endsWith('.tmp'))).toEqual(
			[],
		)
	})
})

describe('createNotifier', () => {
	afterEach(() => {
		vi.restoreAllMocks()
		vi.unstubAllGlobals()
	})

	interface FixtureOptions {
		client?: unknown
		env?: Record<string, string>
		fetchImpl?: typeof fetch
		version?: string | null
	}

	function envFor(fixture: Fixture) {
		return {
			WAYFORGE_UPDATE_CHECK: '1',
			WAYFORGE_INSTALL_DIR: fixture.prefix,
			LOCALAPPDATA: fixture.dir,
			XDG_CACHE_HOME: fixture.dir,
		}
	}

	function notifierOptions(
		fixture: Fixture,
		extra: { client?: unknown; env?: Record<string, string> } = {},
	) {
		const { env, ...rest } = extra
		return {
			client: makeClient(),
			env: { ...envFor(fixture), ...env },
			...rest,
		}
	}

	function notifierFor(
		fixture: Fixture,
		extra: {
			client?: unknown
			env?: Record<string, string>
			fetchImpl?: typeof fetch
		} = {},
	) {
		const { fetchImpl, ...options } = extra
		if (fetchImpl) vi.stubGlobal('fetch', fetchImpl)
		return createNotifier(notifierOptions(fixture, options))
	}

	async function enabledFixture(extra: FixtureOptions = {}) {
		const {
			version = '1.0.2',
			fetchImpl = redirectFetch('v1.0.3'),
			...overrides
		} = extra
		const dir = await makeTempDir()
		const prefix = await makeTempDir()
		const cachePath = path.join(dir, 'wayforge', 'update-notifier.json')
		await mkdir(path.dirname(cachePath), { recursive: true })
		if (version !== null) await writeVersionFile(prefix, version)
		const client =
			(overrides.client as ReturnType<typeof makeClient> | undefined) ??
			makeClient()
		const fixture = { dir, prefix, cachePath }
		const notifier = notifierFor(fixture, {
			...overrides,
			client,
			fetchImpl,
		})
		return { ...fixture, client, notifier, fetchMock: fetchImpl }
	}

	it('does nothing when the gate is disabled (no cache file, no fetch, no toast)', async () => {
		const { cachePath, client, notifier, fetchMock } = await enabledFixture(
			{
				env: { WAYFORGE_UPDATE_CHECK: '0' },
			},
		)
		const result = await notifier.checkAndNotify()
		expect(result).toMatchObject({ checked: false, notified: false })
		expect(fetchMock).not.toHaveBeenCalled()
		expect(client.tui.showToast).not.toHaveBeenCalled()
		expect(existsSync(cachePath)).toBe(false)
	})

	it.each(['1', 'true', 'TRUE'])(
		'runs the check when WAYFORGE_UPDATE_CHECK=%s',
		async (value) => {
			const { client, notifier } = await enabledFixture({
				env: { WAYFORGE_UPDATE_CHECK: value },
			})
			const result = await notifier.checkAndNotify()
			expect(result.checked).toBe(true)
			expect(client.tui.showToast).toHaveBeenCalledTimes(1)
		},
	)

	it('shows one toast with the exact message and variant info for a newer version', async () => {
		const { client, notifier, fetchMock } = await enabledFixture()
		await notifier.checkAndNotify()
		expect(fetchMock).toHaveBeenCalledWith(
			PROD_LOOKUP_URL,
			expect.objectContaining({ redirect: 'manual' }),
		)
		expect(client.tui.showToast).toHaveBeenCalledTimes(1)
		expect(client.tui.showToast).toHaveBeenCalledWith(EXPECTED_TOAST)
	})

	it('shows no toast for equal versions', async () => {
		const { client, notifier } = await enabledFixture({ version: '1.0.3' })
		const result = await notifier.checkAndNotify()
		expect(result).toMatchObject({
			checked: true,
			updateAvailable: false,
			notified: false,
		})
		expect(client.tui.showToast).not.toHaveBeenCalled()
	})

	it('does not repeat the toast once notifiedVersion is persisted', async () => {
		const fixture = await enabledFixture()
		await fixture.notifier.checkAndNotify()
		const first = await readCacheFile(fixture.cachePath)
		expect(first.notifiedVersion).toBe('v1.0.3')

		// New notifier instance (fresh process) reading the persisted cache.
		const client2 = makeClient()
		const notifier2 = notifierFor(fixture, { client: client2 })
		await notifier2.checkAndNotify()
		expect(client2.tui.showToast).not.toHaveBeenCalled()
	})

	it('fresh cache performs no network request; stale cache fetches once', async () => {
		const fixture = await enabledFixture()
		await fixture.notifier.checkAndNotify()
		expect(fixture.client.tui.showToast).toHaveBeenCalledTimes(1)

		// Fresh cache: no second fetch, no second toast.
		const fetchMock = redirectFetch('v1.0.3')
		const client2 = makeClient()
		const notifier2 = notifierFor(fixture, {
			client: client2,
			fetchImpl: fetchMock,
		})
		await notifier2.checkAndNotify()
		expect(fetchMock).not.toHaveBeenCalled()
		expect(client2.tui.showToast).not.toHaveBeenCalled()

		// Stale cache: fetch called once against the production release root.
		const stale = await readCacheFile(fixture.cachePath)
		stale.lastChecked = new Date(
			Date.now() - 25 * 60 * 60 * 1000,
		).toISOString()
		stale.notifiedVersion = null
		await writeCacheFile(fixture.cachePath, stale)
		const fetchMock3 = redirectFetch('v1.0.3')
		const notifier3 = notifierFor(fixture, { fetchImpl: fetchMock3 })
		await notifier3.checkAndNotify()
		expect(fetchMock3).toHaveBeenCalledTimes(1)
		expect(fetchMock3).toHaveBeenCalledWith(
			PROD_LOOKUP_URL,
			expect.objectContaining({ redirect: 'manual' }),
		)
	})

	it('no-ops when the VERSION file is missing, even when enabled', async () => {
		const fetchMock = redirectFetch('v1.0.3')
		const { client, notifier } = await enabledFixture({
			version: null,
			fetchImpl: fetchMock,
		})
		expectNoOp(await notifier.checkAndNotify(), fetchMock, client)
	})

	it('no-ops on an unparseable VERSION file', async () => {
		const fetchMock = redirectFetch('v1.0.3')
		const { client, notifier } = await enabledFixture({
			version: 'garbage',
			fetchImpl: fetchMock,
		})
		expectNoOp(await notifier.checkAndNotify(), fetchMock, client)
	})

	it('tolerates a missing showToast API', async () => {
		const { notifier } = await enabledFixture({ client: {} })
		await expect(notifier.checkAndNotify()).resolves.toMatchObject({
			notified: true,
		})
	})

	it('tolerates a throwing toast', async () => {
		const client = {
			tui: {
				showToast: vi.fn(async () => {
					throw new Error('tui gone')
				}),
			},
		}
		const { notifier } = await enabledFixture({ client })
		await expect(notifier.checkAndNotify()).resolves.toMatchObject({
			notified: true,
		})
	})

	it('swallows fetch failures and still updates lastChecked', async () => {
		const { cachePath, notifier, client } = await enabledFixture({
			fetchImpl: failingFetch(),
		})
		const result = await notifier.checkAndNotify()
		expect(result).toMatchObject({ checked: true, updateAvailable: false })
		expect(client.tui.showToast).not.toHaveBeenCalled()
		const cache = await readCacheFile(cachePath)
		expect(Number.isFinite(Date.parse(cache.lastChecked))).toBe(true)
		expect(cache.latestVersion).toBeNull()
	})

	it('discards a corrupt cache and recomputes', async () => {
		const { cachePath, client, notifier } = await enabledFixture()
		await writeFile(cachePath, 'corrupt', 'utf8')
		await notifier.checkAndNotify()
		expect(client.tui.showToast).toHaveBeenCalledTimes(1)
		const cache = await readCacheFile(cachePath)
		expect(cache.schemaVersion).toBe(1)
	})

	it('discards a mismatched-schema cache and recomputes', async () => {
		const { cachePath, client, notifier } = await enabledFixture()
		await writeCacheFile(cachePath, { schemaVersion: 99, lastChecked: 'x' })
		await notifier.checkAndNotify()
		expect(client.tui.showToast).toHaveBeenCalledTimes(1)
		expect((await readCacheFile(cachePath)).schemaVersion).toBe(1)
	})

	it('falls back to in-process state when the cache write fails', async () => {
		const { cachePath, client, notifier } = await enabledFixture()
		// A directory at the final cache path makes the atomic rename fail.
		await mkdir(cachePath)
		await notifier.checkAndNotify()
		expect(client.tui.showToast).toHaveBeenCalledTimes(1)
		// Second call in the same process must not re-toast.
		await notifier.checkAndNotify()
		expect(client.tui.showToast).toHaveBeenCalledTimes(1)
	})

	it('in-flight guard prevents duplicate concurrent checks', async () => {
		const { fetchImpl, fetchEntered, release } = gatedFetch()
		const { client, notifier } = await enabledFixture({ fetchImpl })

		const first = notifier.checkAndNotify()
		const second = notifier.checkAndNotify()
		// Wait deterministically until run() has actually reached the fetch.
		await fetchEntered
		release()
		await Promise.all([first, second])

		expect(fetchImpl).toHaveBeenCalledTimes(1)
		expect(client.tui.showToast).toHaveBeenCalledTimes(1)
	})

	it('sends a constant User-Agent with no installed version', async () => {
		const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
			expect(
				(init?.headers as Record<string, string>)['User-Agent'],
			).toBe('wayforge-update-notifier')
			return redirectResponse('v1.0.3')
		}) as unknown as typeof fetch
		const { notifier, client } = await enabledFixture({
			fetchImpl: fetchMock,
		})
		await notifier.checkAndNotify()
		expect(fetchMock).toHaveBeenCalledTimes(1)
		expect(client.tui.showToast).toHaveBeenCalledTimes(1)
	})

	it('cancels the response body after the lookup', async () => {
		const cancel = vi.fn(async () => undefined)
		const fetchMock = vi.fn(async () => ({
			ok: false,
			status: 302,
			headers: new Headers({ location: `${PROD_TAG_BASE}v1.0.3` }),
			body: { cancel },
		})) as unknown as typeof fetch
		const { notifier, client } = await enabledFixture({
			fetchImpl: fetchMock,
		})
		await notifier.checkAndNotify()
		expect(cancel).toHaveBeenCalledTimes(1)
		expect(client.tui.showToast).toHaveBeenCalledTimes(1)
	})

	it.each([
		[
			'non-HTTPS',
			'http://github.com/Macacoders/wayforge/releases/tag/v1.0.3',
		],
		[
			'wrong host',
			'https://evil.example/Macacoders/wayforge/releases/tag/v1.0.3',
		],
		[
			'wrong repo path',
			'https://github.com/other/repo/releases/tag/v1.0.3',
		],
		[
			'missing /tag/ segment',
			'https://github.com/Macacoders/wayforge/releases/download/v1.0.3/f',
		],
		[
			'non-semver tag',
			'https://github.com/Macacoders/wayforge/releases/tag/not-a-version',
		],
	])('rejects a redirect with a %s location', async (_label, location) => {
		const fetchMock = vi.fn(async () => ({
			ok: false,
			status: 302,
			headers: new Headers({ location }),
		})) as unknown as typeof fetch
		const { cachePath, client, notifier } = await enabledFixture({
			fetchImpl: fetchMock,
		})
		const result = await notifier.checkAndNotify()
		expect(result).toMatchObject({
			checked: true,
			updateAvailable: false,
			notified: false,
		})
		expect(client.tui.showToast).not.toHaveBeenCalled()
		const cache = await readCacheFile(cachePath)
		expect(cache.latestVersion).toBeNull()
	})

	it('buildToastMessage formats the release notice', () => {
		expect(buildToastMessage('v1.0.3', '1.0.2')).toBe(
			'wayforge v1.0.3 is available (installed v1.0.2). Run `wfg upgrade` to update.',
		)
	})

	it('check reports status and preserves notifiedVersion until ack', async () => {
		const fixture = await enabledFixture()
		const result = await fixture.notifier.check()
		expect(result).toEqual({
			checked: true,
			updateAvailable: true,
			latestVersion: 'v1.0.3',
			installedVersion: '1.0.2',
			notifiedVersion: null,
		})
		expect(fixture.client.tui.showToast).not.toHaveBeenCalled()
		let cache = await readCacheFile(fixture.cachePath)
		expect(cache.latestVersion).toBe('v1.0.3')
		expect(cache.notifiedVersion).toBeNull()

		expect(await fixture.notifier.ack('v1.0.3')).toBe(true)
		cache = await readCacheFile(fixture.cachePath)
		expect(cache.notifiedVersion).toBe('v1.0.3')

		await expect(fixture.notifier.check()).resolves.toMatchObject({
			checked: true,
			updateAvailable: true,
			latestVersion: 'v1.0.3',
			installedVersion: '1.0.2',
			notifiedVersion: 'v1.0.3',
		})
		expect(fixture.fetchMock).toHaveBeenCalledTimes(1)
	})

	it('ack rejects non-semver versions and trims accepted ones', async () => {
		const fixture = await enabledFixture()
		await fixture.notifier.check()
		for (const invalid of [
			'',
			'not-a-version',
			'1.2',
			'v1.2.3.4',
			'1.2.3-beta',
		]) {
			expect(await fixture.notifier.ack(invalid)).toBe(false)
		}
		expect((await readCacheFile(fixture.cachePath)).notifiedVersion).toBeNull()

		expect(await fixture.notifier.ack('  v1.0.3  ')).toBe(true)
		expect((await readCacheFile(fixture.cachePath)).notifiedVersion).toBe(
			'v1.0.3',
		)
	})

	it('check respects the disabled gate and ack is a no-op without a cache', async () => {
		const disabled = await enabledFixture({
			env: { WAYFORGE_UPDATE_CHECK: '0' },
		})
		await expect(disabled.notifier.check()).resolves.toEqual({
			checked: false,
			updateAvailable: false,
			latestVersion: null,
			installedVersion: null,
			notifiedVersion: null,
		})
		expect(disabled.fetchMock).not.toHaveBeenCalled()
		expect(existsSync(disabled.cachePath)).toBe(false)
		expect(await disabled.notifier.ack('v1.0.3')).toBe(false)

		const noCache = await enabledFixture({ version: null })
		expect(await noCache.notifier.ack('v1.0.3')).toBe(false)
	})
})

describe('entrypoints', () => {
	afterEach(() => {
		vi.unstubAllEnvs()
		vi.unstubAllGlobals()
	})

	/**
	 * Real-fs end-to-end env: the VERSION file and the cache (with a missing
	 * parent directory) are exercised exactly as in a real session.
	 */
	async function pluginEnv() {
		const prefix = await makeTempDir()
		await writeVersionFile(prefix, '1.0.2')
		const cacheDir = await makeTempDir()
		const cachePath = path.join(
			cacheDir,
			'wayforge',
			'update-notifier.json',
		)
		vi.stubEnv('WAYFORGE_UPDATE_CHECK', '1')
		vi.stubEnv('WAYFORGE_INSTALL_DIR', prefix)
		vi.stubEnv('LOCALAPPDATA', cacheDir)
		vi.stubEnv('XDG_CACHE_HOME', cacheDir)
		return cachePath
	}

	async function expectToastAfterSession(
		hooks: { event: (input: unknown) => unknown },
		client: ReturnType<typeof makeClient>,
	) {
		await hooks.event(sessionCreated())
		// Fire-and-forget: the toast lands asynchronously after the hook returns.
		await vi.waitFor(() => {
			expect(client.tui.showToast).toHaveBeenCalledTimes(1)
		})
		expect(client.tui.showToast).toHaveBeenCalledWith(EXPECTED_TOAST)
	}

	it('OpenCode server() returns an event hook and toasts on session.created', async () => {
		await pluginEnv()
		const fetchMock = redirectFetch('v1.0.3')
		vi.stubGlobal('fetch', fetchMock)
		const client = makeClient()

		const hooks = await opencodeServer({ client } as never)
		expect(typeof hooks.event).toBe('function')
		await expectToastAfterSession(hooks, client)
	})

	it('OpenCode event hook ignores non-session.created events', async () => {
		await pluginEnv()
		const fetchMock = redirectFetch('v1.0.3')
		vi.stubGlobal('fetch', fetchMock)
		const client = makeClient()

		const hooks = await opencodeServer({ client } as never)
		await hooks.event({
			event: { type: 'message.updated', properties: {} },
		})
		expect(fetchMock).not.toHaveBeenCalled()
		expect(client.tui.showToast).not.toHaveBeenCalled()
	})

	it('OpenCode event hook returns before the fetch resolves (fire-and-forget)', async () => {
		await pluginEnv()
		const { fetchImpl, fetchEntered, release } = gatedFetch()
		vi.stubGlobal('fetch', fetchImpl)
		const client = makeClient()

		const hooks = await opencodeServer({ client } as never)
		// The hook must return immediately, while the fetch is still pending.
		expect(hooks.event(sessionCreated())).toBeUndefined()
		await fetchEntered
		expect(client.tui.showToast).not.toHaveBeenCalled()

		release()
		await vi.waitFor(() => {
			expect(client.tui.showToast).toHaveBeenCalledTimes(1)
		})
		expect(client.tui.showToast).toHaveBeenCalledTimes(1)
	})

	it('Kilo default export has id and server, and its event hook calls the shared core', async () => {
		await pluginEnv()
		const fetchMock = redirectFetch('v1.0.3')
		vi.stubGlobal('fetch', fetchMock)
		const client = makeClient()

		expect(kiloPlugin.id).toBe('wayforge-update')
		expect(typeof kiloPlugin.server).toBe('function')

		const hooks = kiloPlugin.server({ client } as never)
		await expectToastAfterSession(hooks, client)
	})

	it('Kilo event hook respects the disabled gate', async () => {
		await pluginEnv()
		vi.stubEnv('WAYFORGE_UPDATE_CHECK', '0')
		const fetchMock = redirectFetch('v1.0.3')
		vi.stubGlobal('fetch', fetchMock)
		const client = makeClient()

		const hooks = kiloPlugin.server({ client } as never)
		await hooks.event(sessionCreated())
		expect(fetchMock).not.toHaveBeenCalled()
		expect(client.tui.showToast).not.toHaveBeenCalled()
	})

	const entrypoints = [
		{ name: 'OpenCode', load: opencodeServer },
		{ name: 'Kilo', load: (ctx: unknown) => kiloPlugin.server(ctx) },
	]

	it.each(entrypoints)(
		'$name entrypoint works with real fs: reads VERSION, creates cache dir, persists notifiedVersion',
		async ({ load }) => {
			const cachePath = await pluginEnv()
			const fetchMock = redirectFetch('v1.0.3')
			vi.stubGlobal('fetch', fetchMock)
			const client = makeClient()

			const hooks = await load({ client } as never)
			await expectToastAfterSession(hooks, client)
			await vi.waitFor(async () => {
				expect(existsSync(cachePath)).toBe(true)
				const cache = JSON.parse(await fsReadFile(cachePath, 'utf8'))
				expect(cache.notifiedVersion).toBe('v1.0.3')
			})

			// Simulate a new process: fresh notifier, same env, real fs.
			const fetchMock2 = redirectFetch('v1.0.3')
			vi.stubGlobal('fetch', fetchMock2)
			const client2 = makeClient()
			const hooks2 = await load({ client: client2 } as never)
			await hooks2.event(sessionCreated())
			await vi.waitFor(() => {
				expect(fetchMock2).not.toHaveBeenCalled()
			})
			expect(client2.tui.showToast).not.toHaveBeenCalled()
		},
	)

	it('package.json marks the plugin as ESM with index.js as main and V2 exports', async () => {
		const pkg = JSON.parse(
			await fsReadFile(
				path.resolve(
					import.meta.dirname,
					'../../../base/plugins/wayforge-update/package.json',
				),
				'utf8',
			),
		)
		expect(pkg.type).toBe('module')
		expect(pkg.main).toBe('index.js')
		expect(pkg.exports['.']).toBe('./index.v2.js')
		expect(pkg.exports['./rpc']).toBe('./rpc.js')
		expect(pkg.exports['./tui']).toBe('./tui.js')
		expect(pkg.peerDependencies['@opencode/plugin']).toBe('>=2')
		expect(pkg.peerDependencies['@opencode-ai/plugin']).toBeUndefined()
		expect(pkg.dependencies).toBeUndefined()
		for (const file of ['index.v2.js', 'rpc.js', 'tui.js']) {
			expect(
				existsSync(
					path.resolve(
						import.meta.dirname,
						'../../../base/plugins/wayforge-update',
						file,
					),
				),
				file,
			).toBe(true)
		}
	})

	it('V2 entrypoint imports Plugin from @opencode/plugin and reuses core.js', async () => {
		const source = await fsReadFile(
			path.resolve(
				import.meta.dirname,
				'../../../base/plugins/wayforge-update/index.v2.js',
			),
			'utf8',
		)
		expect(source).toContain('@opencode/plugin')
		expect(source).toContain('./core.js')
	})

	it('plugin files import only Node built-ins and relative modules', async () => {
		const base = path.resolve(
			import.meta.dirname,
			'../../../base/plugins/wayforge-update',
		)
		for (const file of ['core.js', 'index.js', 'kilo.js']) {
			const source = await fsReadFile(path.join(base, file), 'utf8')
			const specifiers = [
				...source.matchAll(/from\s+['"]([^'"]+)['"]/g),
			].map((m) => m[1])
			expect(specifiers.length).toBeGreaterThan(0)
			for (const specifier of specifiers) {
				expect(
					specifier.startsWith('node:') || specifier.startsWith('./'),
				).toBe(true)
			}
		}
	})

	describe('V2 entrypoint', () => {
		function makeV2Context(events: Array<unknown> = []) {
			const { event, subscriptions } = makeEventSource(events)
			return { ctx: { event }, subscriptions }
		}

		type RpcHandler = (input?: unknown) => Promise<Record<string, unknown>>

		function makeV2RpcContext(events: Array<unknown> = []) {
			const { event, subscriptions } = makeEventSource(events)
			const handlers: Record<string, RpcHandler> = {}
			const dispose = vi.fn()
			const register = vi.fn(
				async (
					_definition: unknown,
					registered: Record<string, RpcHandler>,
				) => {
					Object.assign(handlers, registered)
					return { dispose }
				},
			)
			return {
				ctx: { event, rpc: { register } },
				subscriptions,
				handlers,
				dispose,
				register,
			}
		}

		it('V2 setup triggers the notifier on session.created (fire-and-forget)', async () => {
			const cachePath = await pluginEnv()
			const { fetchImpl, fetchEntered, release } = gatedFetch()
			vi.stubGlobal('fetch', fetchImpl)
			const { ctx } = makeV2Context([
				{ type: 'session.created', data: {} },
			])

			const cleanup = await wayforgeUpdateV2.setup(ctx as never)
			expect(typeof cleanup).toBe('function')
			await fetchEntered
			expect(existsSync(cachePath)).toBe(false)
			release()
			await vi.waitFor(() => {
				expect(fetchImpl).toHaveBeenCalledTimes(1)
				expect(existsSync(cachePath)).toBe(true)
			})
		})

		it('V2 setup registers the RPC contract and serves check/ack', async () => {
			const cachePath = await pluginEnv()
			const fetchMock = redirectFetch('v1.0.3')
			vi.stubGlobal('fetch', fetchMock)
			const { ctx, handlers, dispose, register } = makeV2RpcContext()

			const cleanup = await wayforgeUpdateV2.setup(ctx as never)
			expect(register).toHaveBeenCalledWith(
				UpdateRpc,
				expect.objectContaining({
					check: expect.any(Function),
					ack: expect.any(Function),
				}),
			)
			const status = await handlers.check!({})
			expect(status).toEqual({
				updateAvailable: true,
				latestVersion: 'v1.0.3',
				installedVersion: '1.0.2',
				notifiedVersion: '',
				message: buildToastMessage('v1.0.3', '1.0.2'),
			})
			let cache = await readCacheFile(cachePath)
			expect(cache.notifiedVersion).toBeNull()

			await expect(
				handlers.ack!({ version: 'not-a-version' }),
			).resolves.toEqual({ ok: false })
			expect((await readCacheFile(cachePath)).notifiedVersion).toBeNull()

			await expect(
				handlers.ack!({ version: 'v1.0.3' }),
			).resolves.toEqual({ ok: true })
			cache = await readCacheFile(cachePath)
			expect(cache.notifiedVersion).toBe('v1.0.3')
			await expect(handlers.check!({})).resolves.toMatchObject({
				notifiedVersion: 'v1.0.3',
			})

			cleanup!()
			expect(dispose).toHaveBeenCalledTimes(1)
		})

		it('V2 setup respects the disabled gate', async () => {
			await pluginEnv()
			vi.stubEnv('WAYFORGE_UPDATE_CHECK', '0')
			const fetchMock = redirectFetch('v1.0.3')
			vi.stubGlobal('fetch', fetchMock)
			const { ctx } = makeV2Context([
				{ type: 'session.created', data: {} },
			])

			await wayforgeUpdateV2.setup(ctx as never)
			await new Promise((r) => setTimeout(r, 10))
			expect(fetchMock).not.toHaveBeenCalled()
		})

		it('V2 cleanup aborts the event subscription', async () => {
			const { ctx, subscriptions } = makeV2Context()
			const cleanup = await wayforgeUpdateV2.setup(ctx as never)
			expect(subscriptions).toHaveLength(1)
			expect(subscriptions[0]!.signal?.aborted).toBe(false)
			cleanup!()
			expect(subscriptions[0]!.signal?.aborted).toBe(true)
		})
	})

	describe('TUI part', () => {
		const availableStatus = {
			updateAvailable: true,
			latestVersion: 'v1.0.3',
			installedVersion: '1.0.2',
			notifiedVersion: '',
			message: buildToastMessage('v1.0.3', '1.0.2'),
		}

		function makeTuiContext(
			options: {
				status?: Record<string, unknown>
				reject?: boolean
				storedVersion?: string
				location?: unknown
			} = {},
		) {
			const check = vi.fn(async () => {
				if (options.reject) throw new Error('rpc unavailable')
				return options.status ?? availableStatus
			})
			const ack = vi.fn(async () => ({ ok: true }))
			const toastShow = vi.fn()
			let sessionHandler: (() => void) | undefined
			const unsubscribe = vi.fn()
			const state = { version: options.storedVersion ?? '' }
			const update = vi.fn(
				async (mutation: (draft: { version: string }) => void) => {
					const draft = { ...state }
					mutation(draft)
					state.version = draft.version
				},
			)
			const store = vi.fn(() => [state, update])
			const context = {
				location: options.location ?? { directory: '/repo' },
				client: { rpc: vi.fn(() => ({ check, ack })) },
				ui: { toast: { show: toastShow } },
				data: {
					on: vi.fn((_event: string, handler: () => void) => {
						sessionHandler = handler
						return unsubscribe
					}),
				},
				storage: { store },
			}
			return {
				context,
				check,
				ack,
				toastShow,
				update,
				state,
				unsubscribe,
				trigger: () => sessionHandler?.(),
			}
		}

		it('shows one toast for an available update and acks it', async () => {
			const fixture = makeTuiContext()
			const cleanup = wayforgeUpdateTui.setup(fixture.context as never)
			await vi.waitFor(() => {
				expect(fixture.toastShow).toHaveBeenCalledTimes(1)
				expect(fixture.ack).toHaveBeenCalledWith(
					{ version: 'v1.0.3' },
					{ location: { directory: '/repo' } },
				)
			})
			expect(fixture.toastShow).toHaveBeenCalledWith({
				title: 'wayforge update',
				message: availableStatus.message,
				variant: 'info',
			})
			expect(fixture.check).toHaveBeenCalledWith(
				{},
				{ location: { directory: '/repo' } },
			)
			expect(fixture.update).toHaveBeenCalledTimes(1)
			expect(fixture.state.version).toBe('v1.0.3')

			fixture.trigger()
			await new Promise((r) => setTimeout(r, 10))
			expect(fixture.check).toHaveBeenCalledTimes(2)
			expect(fixture.toastShow).toHaveBeenCalledTimes(1)

			cleanup?.()
			expect(fixture.unsubscribe).toHaveBeenCalledTimes(1)
		})

		it.each([
			[
				'no update available',
				{ ...availableStatus, updateAvailable: false },
				'',
			],
			[
				'already notified by server',
				{ ...availableStatus, notifiedVersion: 'v1.0.3' },
				'',
			],
			['already stored in the TUI', availableStatus, 'v1.0.3'],
		])('does not toast when %s', async (_label, status, storedVersion) => {
			const fixture = makeTuiContext({
				status: status as Record<string, unknown>,
				storedVersion,
			})
			wayforgeUpdateTui.setup(fixture.context as never)
			await vi.waitFor(() => {
				expect(fixture.check).toHaveBeenCalledTimes(1)
			})
			await new Promise((r) => setTimeout(r, 10))
			expect(fixture.toastShow).not.toHaveBeenCalled()
			expect(fixture.ack).not.toHaveBeenCalled()
		})

		it('swallows RPC failures and returns no toast', async () => {
			const fixture = makeTuiContext({ reject: true })
			const cleanup = wayforgeUpdateTui.setup(fixture.context as never)
			await vi.waitFor(() => {
				expect(fixture.check).toHaveBeenCalledTimes(1)
			})
			expect(fixture.toastShow).not.toHaveBeenCalled()
			expect(() => cleanup?.()).not.toThrow()
			expect(fixture.unsubscribe).toHaveBeenCalledTimes(1)
		})

		it('returns cleanly when rpc or toast APIs are absent', () => {
			expect(
				wayforgeUpdateTui.setup({ client: {}, ui: {} } as never),
			).toBeUndefined()
			expect(
				wayforgeUpdateTui.setup({
					client: { rpc: vi.fn() },
					ui: {},
				} as never),
			).toBeUndefined()
		})
	})
})

describe('semver helpers', () => {
	it('parseSemver accepts optional v prefix and rejects garbage', () => {
		expect(parseSemver('v1.2.3')).toEqual({ major: 1, minor: 2, patch: 3 })
		expect(parseSemver('1.2.3')).toEqual({ major: 1, minor: 2, patch: 3 })
		expect(parseSemver('abc')).toBeNull()
	})

	it('isNewer compares numerically', () => {
		expect(isNewer('1.0.2', 'v1.0.3')).toBe(true)
		expect(isNewer('1.0.10', '1.0.9')).toBe(false)
		expect(isNewer('1.0.2', 'not-a-version')).toBe(false)
	})
})

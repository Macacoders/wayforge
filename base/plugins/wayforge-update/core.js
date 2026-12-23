import path from "node:path";
import os from "node:os";
import {
  readFile,
  writeFile,
  mkdir,
  rename,
  unlink,
} from "node:fs/promises";

/**
 * Shared update-notifier core for the OpenCode and Kilo Code entrypoints.
 *
 * Dependency-free on purpose: Node built-ins plus global `fetch` only, so
 * either runtime can load it without resolving plugin SDK packages.
 */

const SCHEMA_VERSION = 1;
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;
/** Release root is a constant (ADR-0050). */
const RELEASE_ROOT = "https://github.com/Macacoders/wayforge/releases";
const RELEASE_TAG_PATH = "/Macacoders/wayforge/releases/tag/";
const USER_AGENT = "wayforge-update-notifier";
const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)$/;

/** Empty check status returned when the check is disabled or cannot run. */
const EMPTY_CHECK_STATUS = Object.freeze({
  checked: false,
  updateAvailable: false,
  latestVersion: null,
  installedVersion: null,
  notifiedVersion: null,
});

/** Empty notify result returned when the notify path cannot run or fails. */
const EMPTY_NOTIFY_RESULT = Object.freeze({
  checked: false,
  updateAvailable: false,
  notified: false,
});

export function parseSemver(value) {
  if (typeof value !== "string") return null;
  const match = SEMVER_RE.exec(value.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

export function isNewer(current, candidate) {
  const currentParsed = parseSemver(current);
  const candidateParsed = parseSemver(candidate);
  if (!currentParsed || !candidateParsed) return false;
  return (
    (candidateParsed.major - currentParsed.major ||
      candidateParsed.minor - currentParsed.minor ||
      candidateParsed.patch - currentParsed.patch) > 0
  );
}

/**
 * The update check is disabled by default. Only an explicit `1` or `true`
 * (trimmed, case-insensitive) enables it; unset, empty, `0`, `false`, or any
 * other value keeps it disabled.
 */
export function isUpdateCheckEnabled(env) {
  const value = env?.WAYFORGE_UPDATE_CHECK;
  if (typeof value !== "string") return false;
  const trimmed = value.trim().toLowerCase();
  return trimmed === "1" || trimmed === "true";
}

function localAppDataDir(env) {
  const local = env?.LOCALAPPDATA;
  return local && local.trim() !== "" ? local.trim() : path.join(os.homedir(), "AppData", "Local");
}

/**
 * Prefix resolution mirrors the CLI: `WAYFORGE_INSTALL_DIR` when set,
 * otherwise `%LOCALAPPDATA%\wayforge` on Windows and `~/.wayforge` elsewhere.
 * `WAYFORGE_HOME` is deliberately ignored (ADR-0050).
 */
export function resolveInstallPrefix(env, platform = process.platform) {
  const configured = env?.WAYFORGE_INSTALL_DIR;
  if (configured && configured.trim() !== "") {
    return path.resolve(configured.trim());
  }
  if (platform === "win32") {
    return path.join(localAppDataDir(env), "wayforge");
  }
  return path.join(os.homedir(), ".wayforge");
}

/**
 * Installed version comes from `<prefix>/share/wayforge/VERSION`. Missing or
 * unparseable returns null so callers can no-op.
 */
async function resolveInstalledVersion(prefix) {
  if (!prefix) return null;
  try {
    const raw = await readFile(path.join(prefix, "share", "wayforge", "VERSION"), "utf8");
    const trimmed = raw.trim();
    if (trimmed !== "" && parseSemver(trimmed)) return trimmed;
  } catch {
    // Fall through to null.
  }
  return null;
}

/**
 * Cache path: `<user cache>/wayforge/update-notifier.json` — `%LOCALAPPDATA%`
 * on Windows, `${XDG_CACHE_HOME:-~/.cache}` on Unix.
 */
export function resolveCachePath(env, platform = process.platform) {
  if (platform === "win32") {
    return path.join(localAppDataDir(env), "wayforge", "update-notifier.json");
  }
  const xdg = env?.XDG_CACHE_HOME;
  const base = xdg && xdg.trim() !== "" ? xdg.trim() : path.join(os.homedir(), ".cache");
  return path.join(base, "wayforge", "update-notifier.json");
}

function isValidCache(value) {
  if (!value || typeof value !== "object") return false;
  if (value.schemaVersion !== SCHEMA_VERSION) return false;
  if (typeof value.lastChecked !== "string") return false;
  if (value.latestVersion !== null && typeof value.latestVersion !== "string") return false;
  if (value.notifiedVersion !== null && typeof value.notifiedVersion !== "string") return false;
  return true;
}

/** Corrupt JSON or a mismatched schema is discarded (returns null). */
export async function readCache(filePath) {
  if (!filePath) return null;
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return isValidCache(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Best-effort atomic persistence; a failed write returns false, never throws.
 * The JSON is written to a unique temp file in the same directory, then
 * renamed over the final path — so a crash never leaves a half-written cache
 * and the rename replaces (rather than follows) a symlink at the final path.
 * The cache parent directory is created recursively if missing, and the temp
 * file is removed best-effort on any failure. */
export async function writeCache(filePath, cache) {
  if (!filePath) return false;
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(tempPath, `${JSON.stringify(cache, null, 2)}\n`, "utf8");
    await rename(tempPath, filePath);
    return true;
  } catch {
    try {
      await unlink(tempPath);
    } catch {
      // The temp file may not exist; cleanup is best-effort.
    }
    return false;
  }
}

/**
 * The redirect must land on the wayforge releases tag page on github.com over
 * HTTPS; anything else is rejected so a compromised or hostile redirect can
 * never feed a version string into the notifier.
 */
function parseRedirectTag(redirectUrl) {
  if (redirectUrl.protocol !== "https:" || redirectUrl.hostname !== "github.com") {
    return null;
  }
  if (!redirectUrl.pathname.startsWith(RELEASE_TAG_PATH)) {
    return null;
  }
  const tag = redirectUrl.pathname.slice(RELEASE_TAG_PATH.length);
  if (!tag || tag.includes("/") || !parseSemver(tag)) return null;
  return tag;
}

/** Cancel the response body before returning or throwing; best-effort. */
async function cancelBody(response) {
  try {
    await response.body?.cancel();
  } catch {
    // Body cancellation is best-effort; mocks may have no body.
  }
}

/**
 * Mirrors `cli/src/lib/release.ts`: manual redirects keep the release page
 * body off the wire; the tag lives in the Location header. The User-Agent is
 * a constant — the installed version is never sent to the server.
 */
async function resolveLatestVersion() {
  const requestUrl = `${RELEASE_ROOT}/latest`;
  const response = await globalThis.fetch(requestUrl, {
    redirect: "manual",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { "User-Agent": USER_AGENT },
  });
  await cancelBody(response);

  const isRedirect = response.status >= 300 && response.status < 400;
  if (!isRedirect) return null;
  const location = response.headers.get("location");
  if (!location) return null;
  return parseRedirectTag(new URL(location, requestUrl));
}

export function buildToastMessage(latestVersion, installedVersion) {
  const latest = latestVersion.replace(/^v/, "");
  const installed = installedVersion.replace(/^v/, "");
  return `wayforge v${latest} is available (installed v${installed}). Run \`wfg upgrade\` to update.`;
}

async function showToast(client, message) {
  try {
    await client?.tui?.showToast?.({ body: { message, variant: "info" } });
  } catch {
    // A missing or throwing toast API must never break the session.
  }
}

/**
 * Factory returning `{ check, checkAndNotify, ack }`. Reads `client` and `env`
 * from options; all I/O failures are silent no-ops and never block the session.
 */
export function createNotifier(options = {}) {
  const { client = null, env = process.env } = options;

  let checkInFlight = null;
  let notifyInFlight = null;
  let memoryCache = null;

  /**
   * Gate/install-prefix/VERSION/cache/fetch logic without any toast side
   * effect: `notifiedVersion` is preserved but never set here. Used directly
   * by the V2 RPC layer (the TUI owns toast display) and by `checkAndNotify`.
   */
  async function runCheck() {
    // Runtime gate: disabled by default, no cache read / network / toast.
    if (!isUpdateCheckEnabled(env)) {
      return EMPTY_CHECK_STATUS;
    }

    const prefix = resolveInstallPrefix(env);
    const current = await resolveInstalledVersion(prefix);
    if (!current) {
      return EMPTY_CHECK_STATUS;
    }

    const resolvedCachePath = resolveCachePath(env);
    let cache = memoryCache ?? (await readCache(resolvedCachePath));
    memoryCache = cache;

    const checkedAt = Date.now();
    const lastCheckedMs = cache ? Date.parse(cache.lastChecked) : Number.NaN;
    const isFresh = cache && Number.isFinite(lastCheckedMs) && checkedAt - lastCheckedMs < CHECK_INTERVAL_MS;

    let latestVersion = null;
    let fetched = false;
    if (isFresh) {
      latestVersion = cache.latestVersion;
    } else {
      fetched = true;
      try {
        latestVersion = await resolveLatestVersion();
      } catch {
        latestVersion = null;
      }
    }

    const updateAvailable = latestVersion ? isNewer(current, latestVersion) : false;

    // Failed lookups still advance `lastChecked` best-effort so an outage
    // cannot add a 5-second timeout to every session. `notifiedVersion` is
    // preserved untouched — only `ack()` (or the V1 toast path) sets it.
    if (fetched) {
      cache = {
        schemaVersion: SCHEMA_VERSION,
        lastChecked: new Date(checkedAt).toISOString(),
        latestVersion,
        notifiedVersion: cache?.notifiedVersion ?? null,
      };
      memoryCache = cache;
      await writeCache(resolvedCachePath, cache);
    }

    return {
      checked: true,
      updateAvailable,
      latestVersion,
      installedVersion: current,
      notifiedVersion: cache?.notifiedVersion ?? null,
    };
  }

  /**
   * Check-only lookup for the V2 RPC layer: same gate/cache/fetch semantics
   * as `checkAndNotify`, but never toasts and never sets `notifiedVersion`.
   * Concurrent calls share one in-flight check.
   */
  async function check() {
    if (checkInFlight) return checkInFlight;
    checkInFlight = runCheck()
      .catch(() => EMPTY_CHECK_STATUS)
      .finally(() => {
        checkInFlight = null;
      });
    return checkInFlight;
  }

  /**
   * Record `notifiedVersion` in memory/cache so the version is not toasted
   * again. No-op false when no cache exists or the version is not semver.
   */
  async function ack(version) {
    if (typeof version !== "string") return false;
    const normalized = version.trim();
    if (!parseSemver(normalized)) return false;
    const resolvedCachePath = resolveCachePath(env);
    if (!memoryCache) {
      memoryCache = await readCache(resolvedCachePath);
      if (!memoryCache) return false;
    }
    memoryCache = { ...memoryCache, notifiedVersion: normalized };
    return writeCache(resolvedCachePath, memoryCache);
  }

  async function runNotify() {
    const status = await check();
    if (!status.checked) {
      return EMPTY_NOTIFY_RESULT;
    }

    const shouldNotify =
      status.updateAvailable && status.notifiedVersion !== status.latestVersion;
    if (shouldNotify) {
      await showToast(client, buildToastMessage(status.latestVersion, status.installedVersion));
      await ack(status.latestVersion);
    }

    return { checked: true, updateAvailable: status.updateAvailable, notified: shouldNotify };
  }

  async function checkAndNotify() {
    if (notifyInFlight) return notifyInFlight;
    notifyInFlight = runNotify()
      .catch(() => EMPTY_NOTIFY_RESULT)
      .finally(() => {
        notifyInFlight = null;
      });
    return notifyInFlight;
  }

  return { check, checkAndNotify, ack };
}

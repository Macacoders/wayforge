const VALID_MODES = ["off", "lite", "full", "ultra"];

/** In-memory per-session intensity overrides (never persisted). */
const sessionModes = new Map();

export function isValidMode(mode) {
  return VALID_MODES.includes(mode);
}

/** Default intensity for sessions without an explicit override. */
function defaultMode() {
  const envMode = process.env.PONYTAIL_DEFAULT_MODE;
  if (envMode && isValidMode(envMode)) {
    return envMode;
  }
  return "full";
}

/** Active mode for one session: explicit session override, else the default. */
export function getMode(sessionID) {
  const sessionMode = sessionID ? sessionModes.get(sessionID) : undefined;
  return sessionMode ?? defaultMode();
}

/** Store a mode for one session; missing session or invalid mode is ignored. */
export function setMode(mode, sessionID) {
  if (!sessionID || !isValidMode(mode)) {
    return;
  }
  sessionModes.set(sessionID, mode);
}

/** Remove a session's stored override (session.deleted cleanup). */
export function clearMode(sessionID) {
  if (sessionID) {
    sessionModes.delete(sessionID);
  }
}

/** Parse a mode from free-form text (first token) and store it for the session. */
export function applyMode(text, sessionID) {
  setMode(text.trim().split(/\s+/)[0], sessionID);
}

/** Parse `/ponytail <args>` from command/prompt text and store it for the session. */
export function applyCommandMode(text, sessionID) {
  const match = /^\/ponytail\s+/.exec(text || "");
  if (match) {
    applyMode(text.slice(match[0].length), sessionID);
  }
}

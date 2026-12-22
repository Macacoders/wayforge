import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const VALID_MODES = ["off", "lite", "full", "ultra"];

function stateFile() {
  return path.join(os.homedir(), ".config", "opencode", ".ponytail-active");
}

export function isValidMode(mode) {
  return VALID_MODES.includes(mode);
}

export function getMode() {
  try {
    const envMode = process.env.PONYTAIL_DEFAULT_MODE;
    if (envMode && isValidMode(envMode)) {
      return envMode;
    }
  } catch {
    // ignore env read errors
  }

  try {
    const file = stateFile();
    if (fs.existsSync(file)) {
      const stored = fs.readFileSync(file, "utf8").trim();
      if (isValidMode(stored)) {
        return stored;
      }
    }
  } catch {
    // ignore state file read errors
  }

  return "full";
}

export function setMode(mode) {
  if (!isValidMode(mode)) {
    return;
  }

  try {
    const file = stateFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, mode, "utf8");
  } catch {
    // ignore state file write errors
  }
}

/** Parse a mode from free-form text (first token) and persist it when valid. */
export function applyMode(text) {
  const mode = text.trim().split(/\s+/)[0];
  if (isValidMode(mode)) {
    setMode(mode);
  }
}

/** Parse `/ponytail <args>` from command/prompt text and persist a valid mode. */
export function applyCommandMode(text) {
  const match = /^\/ponytail\s+(.*)$/.exec(text || "");
  if (match) {
    applyMode(match[1]);
  }
}

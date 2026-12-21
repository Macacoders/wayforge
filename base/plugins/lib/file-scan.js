import fs from "node:fs";
import path from "node:path";
import { renderTable } from "./render-table.js";

export const DEFAULT_ENCODING = "cl100k_base";

const SUPPORTED_EXTENSIONS = new Set([
  ".md",
  ".json",
  ".jsonc",
  ".yaml",
  ".yml",
  ".txt",
  ".sh",
  ".ps1",
]);

const SKIP_DIRS = new Set(["node_modules", ".git"]);

export function isSupportedFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return SUPPORTED_EXTENSIONS.has(ext);
}

function shouldSkip(filePath) {
  return filePath
    .split(path.sep)
    .some((part) => SKIP_DIRS.has(part));
}

export function resolvePatterns(paths, baseDir) {
  const patterns = [];

  for (const rawPath of paths) {
    const resolved = path.resolve(baseDir, rawPath);

    try {
      const stat = fs.statSync(resolved);
      if (stat.isDirectory()) {
        patterns.push(path.join(resolved, "**", "*"));
      } else {
        patterns.push(resolved);
      }
    } catch {
      // Treat as a glob pattern if stat fails.
      patterns.push(resolved);
    }
  }

  return patterns;
}

export function collectFiles(patterns) {
  const files = new Set();

  for (const pattern of patterns) {
    for (const match of fs.globSync(pattern, { withFileTypes: false })) {
      const normalized = path.normalize(match);
      if (fs.statSync(normalized).isFile() && !shouldSkip(normalized)) {
        files.add(normalized);
      }
    }
  }

  return [...files].sort();
}

export function formatResults(
  results,
  total,
  fileCount,
  encoding = DEFAULT_ENCODING,
) {
  if (results.length === 0) return `Encoding: ${encoding}`;

  const headers = ["File", "Tokens"];
  const rows = results.map(([file, count]) => [file, count.toLocaleString()]);
  rows.push([`Total (${fileCount} files):`, total.toLocaleString()]);

  return renderTable(headers, rows) + `\nEncoding: ${encoding}`;
}

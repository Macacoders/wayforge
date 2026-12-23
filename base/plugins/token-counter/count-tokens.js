import fs from "node:fs";
import path from "node:path";
import { encode } from "gpt-tokenizer";
import {
  collectFiles,
  DEFAULT_ENCODING,
  formatResults,
  isSupportedFile,
  resolvePatterns,
} from "../lib/file-scan.js";

export const TOOL_DESCRIPTION = `Count tokens in AI configuration files using ${DEFAULT_ENCODING} encoding. Scans Markdown, JSON/JSONC, YAML, and text files.`;

/**
 * Shared token-counting loop for the V1 and V2 token-counter entrypoints:
 * resolve patterns, collect supported files, count tokens per file, and
 * format the results table.
 */
export function summarizeTokenFiles(paths, baseDir) {
  const patterns = resolvePatterns(paths, baseDir);
  const allFiles = collectFiles(patterns);
  const files = allFiles.filter(isSupportedFile);

  const results = [];
  let total = 0;

  for (const file of files) {
    const content = fs.readFileSync(file, "utf-8");
    const count = encode(content).length;
    total += count;
    results.push([path.relative(baseDir, file), count]);
  }

  return formatResults(results, total);
}

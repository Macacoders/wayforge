import { Plugin } from "@opencode/plugin";
import { encode } from "gpt-tokenizer";
import { renderTable } from "../lib/render-table.js";
import fs from "node:fs";
import path from "node:path";

// OpenCode 2.x entrypoint (V2 plugin SDK). Mirrors V1 index.js semantics
// (count_tokens tool) without zod: tool args are plain JSON Schema objects.
// Note: token_summary lives in session-tracker, not here.
// ponytail: debt — helpers below duplicate V1 index.js; share helpers with V1
// when #277/#273 changes the V1 entrypoint.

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

function isSupportedFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return SUPPORTED_EXTENSIONS.has(ext);
}

function shouldSkip(filePath) {
  return filePath
    .split(path.sep)
    .some((part) => SKIP_DIRS.has(part));
}

function resolvePatterns(paths, baseDir) {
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

function collectFiles(patterns) {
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

function formatResults(results, total, fileCount, encoding) {
  if (results.length === 0) return `Encoding: ${encoding}`;

  const headers = ["File", "Tokens"];
  const rows = results.map(([file, count]) => [file, count.toLocaleString()]);
  rows.push([`Total (${fileCount} files):`, total.toLocaleString()]);

  return renderTable(headers, rows) + "\nEncoding: " + encoding;
}

export default Plugin.define({
  id: "wayforge.token-counter",
  async setup(ctx) {
    // V2 replaces V1's ctx.directory with ctx.location.directory.
    const baseDir = ctx.location.directory ?? process.cwd();

    await ctx.tool.transform((editor) => {
      editor.add({
        name: "count_tokens",
        description:
          "Count tokens in AI configuration files using cl100k_base encoding. Scans Markdown, JSON/JSONC, YAML, and text files.",
        options: { codemode: false },
        input: {
          type: "object",
          properties: {
            paths: {
              type: "array",
              items: { type: "string" },
              description: "File globs or directory paths to scan",
            },
            encoding: {
              type: "string",
              default: "cl100k_base",
              description: "Tokenizer encoding (default: cl100k_base)",
            },
          },
          required: ["paths"],
          additionalProperties: false,
        },
        async execute(input) {
          const encoding = input.encoding ?? "cl100k_base";

          const patterns = resolvePatterns(input.paths, baseDir);
          const allFiles = collectFiles(patterns);
          const files = allFiles.filter(isSupportedFile);

          const results = [];
          let total = 0;

          for (const file of files) {
            const content = fs.readFileSync(file, "utf-8");
            const tokens = encode(content);
            const count = tokens.length;
            total += count;
            results.push([path.relative(baseDir, file), count]);
          }

          return {
            content: formatResults(results, total, results.length, encoding),
          };
        },
      });
    });

    return {};
  },
});

import { Plugin } from "@opencode/plugin";
import { encode } from "gpt-tokenizer";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_ENCODING,
  collectFiles,
  formatResults,
  isSupportedFile,
  resolvePatterns,
} from "../lib/file-scan.js";

// OpenCode 2.x entrypoint (V2 plugin SDK). Mirrors V1 index.js semantics
// (count_tokens tool) without zod: tool args are plain JSON Schema objects.
// Note: token_summary lives in session-tracker, not here.

export default Plugin.define({
  id: "wayforge.token-counter",
  async setup(ctx) {
    // V2 replaces V1's ctx.directory with ctx.location.directory.
    const baseDir = ctx.location.directory ?? process.cwd();

    await ctx.tool.transform((editor) => {
      editor.add({
        name: "count_tokens",
        description:
          `Count tokens in AI configuration files using ${DEFAULT_ENCODING} encoding. Scans Markdown, JSON/JSONC, YAML, and text files.`,
        options: { codemode: false },
        input: {
          type: "object",
          properties: {
            paths: {
              type: "array",
              items: { type: "string" },
              description: "File globs or directory paths to scan",
            },
          },
          required: ["paths"],
          additionalProperties: false,
        },
        async execute(input) {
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
            content: formatResults(results, total, results.length),
          };
        },
      });
    });

    return {};
  },
});

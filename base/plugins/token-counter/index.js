import { tool } from "@opencode-ai/plugin/tool";
import { encode } from "gpt-tokenizer";
import fs from "node:fs";
import path from "node:path";
import {
  collectFiles,
  formatResults,
  isSupportedFile,
  resolvePatterns,
} from "../lib/file-scan.js";

export async function server(input) {
  return {
    tool: {
      count_tokens: tool({
        description:
          "Count tokens in AI configuration files using cl100k_base encoding. Scans Markdown, JSON/JSONC, YAML, and text files.",
        args: {
          paths: tool.schema
            .array(tool.schema.string())
            .describe("File globs or directory paths to scan"),
          encoding: tool.schema
            .string()
            .optional()
            .default("cl100k_base")
            .describe("Tokenizer encoding (default: cl100k_base)"),
        },
        async execute(args, ctx) {
          const baseDir = ctx.directory ?? process.cwd();
          const encoding = args.encoding ?? "cl100k_base";

          const patterns = resolvePatterns(args.paths, baseDir);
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

          return formatResults(results, total, results.length, encoding);
        },
      }),
    },
  };
}

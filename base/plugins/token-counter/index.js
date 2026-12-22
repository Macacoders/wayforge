import { tool } from "@opencode-ai/plugin/tool";
import { summarizeTokenFiles } from "./count-tokens.js";
import { DEFAULT_ENCODING } from "../lib/file-scan.js";

export async function server(input) {
  return {
    tool: {
      count_tokens: tool({
        description:
          `Count tokens in AI configuration files using ${DEFAULT_ENCODING} encoding. Scans Markdown, JSON/JSONC, YAML, and text files.`,
        args: {
          paths: tool.schema
            .array(tool.schema.string())
            .describe("File globs or directory paths to scan"),
        },
        async execute(args, ctx) {
          const baseDir = ctx.directory ?? process.cwd();
          return summarizeTokenFiles(args.paths, baseDir);
        },
      }),
    },
  };
}

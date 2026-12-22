import { tool } from "@opencode-ai/plugin/tool";
import { DEFAULT_ENCODING, summarizeTokenFiles } from "./count-tokens.js";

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
          encoding: tool.schema
            .string()
            .optional()
            .default(DEFAULT_ENCODING)
            .describe(`Tokenizer encoding (default: ${DEFAULT_ENCODING})`),
        },
        async execute(args, ctx) {
          const baseDir = ctx.directory ?? process.cwd();
          const encoding = args.encoding ?? DEFAULT_ENCODING;
          return summarizeTokenFiles(args.paths, baseDir, encoding);
        },
      }),
    },
  };
}

import { tool } from "@opencode-ai/plugin/tool";
import { summarizeTokenFiles, TOOL_DESCRIPTION } from "./count-tokens.js";

export async function server(input) {
  return {
    tool: {
      count_tokens: tool({
        description: TOOL_DESCRIPTION,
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

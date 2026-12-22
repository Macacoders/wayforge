import { Plugin } from "@opencode/plugin";
import { summarizeTokenFiles } from "./count-tokens.js";
import { DEFAULT_ENCODING } from "../lib/file-scan.js";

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
          return {
            content: summarizeTokenFiles(input.paths, baseDir),
          };
        },
      });
    });

    return {};
  },
});

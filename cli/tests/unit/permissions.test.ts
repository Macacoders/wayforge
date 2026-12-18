import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs-extra";
import os from "os";
import path from "path";
import { ManifestContext } from "../../src/lib/context.js";
import {
  renderAgentPermissionBlock,
  renderAgentV2PermissionBlock,
  renderAgentWithCentralPermissions,
} from "../../src/lib/permissions.js";

const permissionsFile = path.resolve(
  __dirname,
  '../../..',
  "base",
  "permissions",
  "agents.yml",
);

const agentsDir = path.resolve(
  __dirname,
  "../../..",
  "base",
  "agents",
);

const allAgents = fs
  .readdirSync(agentsDir)
  .filter((entry) => entry.endsWith(".md"))
  .map((entry) => entry.replace(/\.md$/, ""))
  .sort();

function makeCtx(dryRun = false): ManifestContext {
  return new ManifestContext(dryRun, false, false);
}

describe("renderAgentPermissionBlock", () => {
  it("extracts planner permissions", () => {
    const block = renderAgentPermissionBlock("planner", permissionsFile);

    expect(block.startsWith("permission:")).toBe(true);
    expect(block).toContain("read: allow");
    expect(block).toContain("edit: ask");
    expect(block).toContain("bash:");
    expect(block).toContain('"*": allow');
    expect(block).not.toContain("agents:");
    expect(block.indexOf('"*": allow')).toBeLessThan(
      block.indexOf('"sudo*": deny'),
    );
    expect(block).toContain('"sudo*": deny');
    expect(block).toContain('"rm -rf*": deny');
    expect(block).toContain('"git push --force*": deny');
    expect(block).toContain('"git push -f*": deny');
    expect(block).toContain("external_directory:");
    expect(block).toContain('"*": deny');
    expect(block).toContain('"/tmp/**": allow');
  });

  it("renders the correct edit permission for each agent", () => {
    expect(renderAgentPermissionBlock("code", permissionsFile)).toContain(
      "edit: allow",
    );
    expect(renderAgentPermissionBlock("planner", permissionsFile)).toContain(
      "edit: ask",
    );
    expect(renderAgentPermissionBlock("delivery", permissionsFile)).toContain(
      "edit: ask",
    );
    expect(renderAgentPermissionBlock("research", permissionsFile)).toContain(
      "edit: ask",
    );
    expect(renderAgentPermissionBlock("architect", permissionsFile)).toContain(
      "edit: deny",
    );
  });

  it("renders question: allow only for planner, delivery, and troubleshooter", () => {
    for (const agent of ["planner", "delivery", "troubleshooter"]) {
      expect(renderAgentPermissionBlock(agent, permissionsFile)).toContain(
        "question: allow",
      );
    }
    for (const agent of ["code", "research", "architect"]) {
      expect(renderAgentPermissionBlock(agent, permissionsFile)).not.toContain(
        "question: allow",
      );
    }
  });

  it("throws for unknown agent", () => {
    expect(() =>
      renderAgentPermissionBlock("nonexistent-agent", permissionsFile),
    ).toThrow();
  });
});

describe("renderAgentV2PermissionBlock", () => {
  it("renders ordered rules for planner (task map)", () => {
    const block = renderAgentV2PermissionBlock("planner", permissionsFile);
    const lines = block.split("\n");

    expect(lines[0]).toBe("permissions:");
    // Ordered: read, edit, question, shell (bash), external_directory, subagent (task)
    const actions = lines
      .filter((line) => line.trim().startsWith("- action:"))
      .map((line) => line.trim().replace("- action: ", ""));
    expect(actions).toEqual([
      "read",
      "edit",
      "question",
      "shell",
      "shell",
      "shell",
      "shell",
      "shell",
      "external_directory",
      "external_directory",
      "subagent",
      "subagent",
      "subagent",
      "subagent",
    ]);

    // bash -> shell rename with patterns in file order
    expect(block).toContain('- action: shell\n    resource: "*"\n    effect: allow');
    expect(block).toContain('- action: shell\n    resource: "sudo*"\n    effect: deny');
    expect(block).toContain(
      '- action: shell\n    resource: "git push --force*"\n    effect: deny',
    );

    // external_directory ordering: deny * before /tmp/** allow
    expect(block.indexOf('resource: "*"')).toBeLessThan(
      block.indexOf('resource: "/tmp/**"'),
    );

    // task map: deny * first, then allow entries in file order
    expect(block).toContain('- action: subagent\n    resource: "*"\n    effect: deny');
    expect(block).toContain(
      '- action: subagent\n    resource: "research"\n    effect: allow',
    );
    expect(block).toContain(
      '- action: subagent\n    resource: "code"\n    effect: allow',
    );
    expect(block).toContain(
      '- action: subagent\n    resource: "architect"\n    effect: allow',
    );
    const subagentIdx = block.indexOf("- action: subagent");
    expect(block.indexOf('resource: "*"')).toBeLessThan(subagentIdx);
    expect(block.indexOf('resource: "research"')).toBeGreaterThan(subagentIdx);
  });

  it("renders scalar task as one rule with resource: \"*\" (research)", () => {
    const block = renderAgentV2PermissionBlock("research", permissionsFile);

    expect(block).toContain('- action: subagent\n    resource: "*"\n    effect: deny');
    expect(block).not.toContain('resource: "research"');
    // No question rule when omitted
    expect(block).not.toContain("question");
  });

  it("omits question for code and architect", () => {
    for (const agent of ["code", "research", "architect"]) {
      expect(renderAgentV2PermissionBlock(agent, permissionsFile)).not.toContain(
        "question",
      );
    }
    for (const agent of ["planner", "delivery", "troubleshooter"]) {
      expect(renderAgentV2PermissionBlock(agent, permissionsFile)).toContain(
        "- action: question\n    resource: \"*\"\n    effect: allow",
      );
    }
  });

  it("renders edit effect per agent", () => {
    expect(renderAgentV2PermissionBlock("code", permissionsFile)).toContain(
      '- action: edit\n    resource: "*"\n    effect: allow',
    );
    expect(renderAgentV2PermissionBlock("architect", permissionsFile)).toContain(
      '- action: edit\n    resource: "*"\n    effect: deny',
    );
  });

  it("uses two-space list indentation", () => {
    const block = renderAgentV2PermissionBlock("code", permissionsFile);
    for (const line of block.split("\n").slice(1)) {
      expect(line.startsWith("  - action: ") || line.startsWith("    ")).toBe(
        true,
      );
    }
  });

  it("omits rules for keys missing from agents.yml", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wayforge-perm-omit-"));
    try {
      const agentsYml = path.join(tmp, "agents.yml");
      fs.writeFileSync(
        agentsYml,
        ["agents:", "  tempagent:", "    edit: ask"].join("\n") + "\n",
      );
      const block = renderAgentV2PermissionBlock("tempagent", agentsYml);
      expect(block).toContain(
        '- action: edit\n    resource: "*"\n    effect: ask',
      );
      expect(block).not.toContain("action: read");
      expect(block).not.toContain("action: question");
      expect(block).not.toMatch(/effect:\s*$/m);
    } finally {
      fs.removeSync(tmp);
    }
  });

  it("throws for unknown agent", () => {
    expect(() =>
      renderAgentV2PermissionBlock("nonexistent-agent", permissionsFile),
    ).toThrow();
  });
});

describe("coarse permission guards", () => {
  it("renders a non-empty permission block for every agent", () => {
    for (const agent of allAgents) {
      const block = renderAgentPermissionBlock(agent, permissionsFile);
      expect(block.startsWith("permission:")).toBe(true);
      const nonEmpty = block.split("\n").filter((line) => line.trim() !== "");
      expect(nonEmpty.length).toBeGreaterThan(1);
    }
  });

  it("renders read: allow for every agent", () => {
    for (const agent of allAgents) {
      expect(renderAgentPermissionBlock(agent, permissionsFile)).toContain(
        "read: allow",
      );
    }
  });

  it('starts every bash map with the "*": allow catch-all', () => {
    for (const agent of allAgents) {
      const lines = renderAgentPermissionBlock(agent, permissionsFile).split(
        "\n",
      );
      const bashIdx = lines.findIndex((line) => line.trim() === "bash:");
      expect(bashIdx).toBeGreaterThan(-1);
      expect(lines[bashIdx + 1].trim()).toBe('"*": allow');
    }
  });

  it("renders the bash deny-list in every agent", () => {
    for (const agent of allAgents) {
      const block = renderAgentPermissionBlock(agent, permissionsFile);
      expect(block).toContain('"sudo*": deny');
      expect(block).toContain('"rm -rf*": deny');
      expect(block).toContain('"git push --force*": deny');
      expect(block).toContain('"git push -f*": deny');
    }
  });

  it("places the bash catch-all before the deny-list entries", () => {
    for (const agent of allAgents) {
      const block = renderAgentPermissionBlock(agent, permissionsFile);
      const catchAllIdx = block.indexOf('"*": allow');
      expect(catchAllIdx).toBeGreaterThan(-1);
      expect(catchAllIdx).toBeLessThan(block.indexOf('"sudo*": deny'));
      expect(catchAllIdx).toBeLessThan(block.indexOf('"rm -rf*": deny'));
      expect(catchAllIdx).toBeLessThan(
        block.indexOf('"git push --force*": deny'),
      );
      expect(catchAllIdx).toBeLessThan(block.indexOf('"git push -f*": deny'));
    }
  });

  it("renders no comments into any agent block", () => {
    for (const agent of allAgents) {
      const block = renderAgentPermissionBlock(agent, permissionsFile);
      expect(block.includes("#")).toBe(false);
    }
  });

  it("renders the external_directory boundary for every agent", () => {
    for (const agent of allAgents) {
      const block = renderAgentPermissionBlock(agent, permissionsFile);
      expect(block).toContain("external_directory:");
      expect(block).toContain('"*": deny');
      expect(block).toContain('"/tmp/**": allow');
    }
  });
});

describe("renderAgentWithCentralPermissions", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wayforge-perm-test-"));
  });

  afterEach(() => {
    fs.removeSync(tmpDir);
  });

  it("injects permissions into frontmatter", () => {
    const src = path.join(tmpDir, "testagent.md");
    const dst = path.join(tmpDir, "testagent-out.md");
    const agentsYml = path.join(tmpDir, "agents.yml");

    fs.writeFileSync(
      src,
      ["---", "name: testagent", "description: A test agent", "---", "# Content"].join(
        "\n",
      ) + "\n",
    );
    fs.writeFileSync(
      agentsYml,
      ["agents:", "  testagent:", "    edit: ask"].join("\n") + "\n",
    );

    renderAgentWithCentralPermissions(src, dst, "testagent", agentsYml, makeCtx());

    const content = fs.readFileSync(dst, "utf8");
    expect(content).toContain("description: A test agent");
    expect(content).toContain("permission:");
    expect(content).toContain("  edit: ask");
    const descIdx = content.indexOf("description: A test agent");
    const permIdx = content.indexOf("permission:");
    const endFmIdx = content.indexOf("---", descIdx);
    expect(permIdx).toBeGreaterThan(descIdx);
    expect(permIdx).toBeLessThan(endFmIdx);
  });

  it("injects permissions into a CRLF source file", () => {
    const src = path.join(tmpDir, "testagent.md");
    const dst = path.join(tmpDir, "testagent-out.md");
    const agentsYml = path.join(tmpDir, "agents.yml");

    fs.writeFileSync(
      src,
      ["---", "name: testagent", "description: A test agent", "---", "# Content"].join(
        "\r\n",
      ) + "\r\n",
    );
    fs.writeFileSync(
      agentsYml,
      ["agents:", "  testagent:", "    edit: ask"].join("\n") + "\n",
    );

    renderAgentWithCentralPermissions(src, dst, "testagent", agentsYml, makeCtx());

    const content = fs.readFileSync(dst, "utf8");
    expect(content).toContain("description: A test agent");
    expect(content).toContain("permission:");
    expect(content).toContain("  edit: ask");
    expect(content).not.toContain("\r");
  });

  it("strips existing permission block", () => {
    const src = path.join(tmpDir, "testagent.md");
    const dst = path.join(tmpDir, "testagent-out.md");
    const agentsYml = path.join(tmpDir, "agents.yml");

    fs.writeFileSync(
      src,
      [
        "---",
        "name: testagent",
        "description: A test agent",
        "permission:",
        "  edit: deny",
        "---",
        "# Content",
      ].join("\n") + "\n",
    );
    fs.writeFileSync(
      agentsYml,
      ["agents:", "  testagent:", "    edit: ask"].join("\n") + "\n",
    );

    renderAgentWithCentralPermissions(src, dst, "testagent", agentsYml, makeCtx());

    const content = fs.readFileSync(dst, "utf8");
    expect(content).toContain("  edit: ask");
    expect(content).not.toContain("  edit: deny");
  });

  it("inserts after description line", () => {
    const src = path.join(tmpDir, "testagent.md");
    const dst = path.join(tmpDir, "testagent-out.md");
    const agentsYml = path.join(tmpDir, "agents.yml");

    fs.writeFileSync(
      src,
      [
        "---",
        "name: testagent",
        "description: A test agent",
        "---",
        "# Content",
      ].join("\n") + "\n",
    );
    fs.writeFileSync(
      agentsYml,
      ["agents:", "  testagent:", "    edit: ask"].join("\n") + "\n",
    );

    renderAgentWithCentralPermissions(src, dst, "testagent", agentsYml, makeCtx());

    const lines = fs.readFileSync(dst, "utf8").split("\n");
    const descIdx = lines.findIndex((line) =>
      line.startsWith("description:"),
    );
    expect(lines[descIdx + 1]).toBe("permission:");
    expect(lines[descIdx + 2]).toBe("  edit: ask");
  });

  it("dry-run logs without writing", () => {
    const src = path.join(tmpDir, "testagent.md");
    const dst = path.join(tmpDir, "testagent-out.md");
    const agentsYml = path.join(tmpDir, "agents.yml");

    fs.writeFileSync(
      src,
      ["---", "name: testagent", "description: A test agent", "---", "# Content"].join(
        "\n",
      ) + "\n",
    );
    fs.writeFileSync(
      agentsYml,
      ["agents:", "  testagent:", "    edit: ask"].join("\n") + "\n",
    );

    const ctx = makeCtx(true);
    renderAgentWithCentralPermissions(src, dst, "testagent", agentsYml, ctx);

    expect(fs.pathExistsSync(dst)).toBe(false);
  });

  it("inserts both permission and permissions blocks after description", () => {
    const src = path.join(tmpDir, "testagent.md");
    const dst = path.join(tmpDir, "testagent-out.md");

    fs.writeFileSync(
      src,
      ["---", "name: testagent", "description: A test agent", "---", "# Content"].join(
        "\n",
      ) + "\n",
    );

    renderAgentWithCentralPermissions(
      src,
      dst,
      "planner",
      permissionsFile,
      makeCtx(),
    );

    const lines = fs.readFileSync(dst, "utf8").split("\n");
    const descIdx = lines.findIndex((line) =>
      line.startsWith("description:"),
    );
    expect(lines[descIdx + 1]).toBe("permission:");
    expect(lines.slice(descIdx + 1)).toContain("permissions:");
    const endFmIdx = lines.findIndex(
      (line, idx) => idx > descIdx && line === "---",
    );
    const permIdx = lines.indexOf("permission:");
    const v2Idx = lines.indexOf("permissions:");
    expect(permIdx).toBeGreaterThan(descIdx);
    expect(v2Idx).toBeGreaterThan(permIdx);
    expect(endFmIdx).toBeGreaterThan(v2Idx);
  });

  it("replaces an existing permission/permissions pair idempotently", () => {
    const src = path.join(tmpDir, "testagent.md");
    const dst = path.join(tmpDir, "testagent-out.md");

    fs.writeFileSync(
      src,
      [
        "---",
        "name: testagent",
        "description: A test agent",
        "permission:",
        "  edit: deny",
        "permissions:",
        "  edit: deny",
        "---",
        "# Content",
      ].join("\n") + "\n",
    );

    renderAgentWithCentralPermissions(
      src,
      dst,
      "planner",
      permissionsFile,
      makeCtx(),
    );
    const first = fs.readFileSync(dst, "utf8");
    expect(first).not.toContain("edit: deny");
    expect(first).toContain("permissions:");

    renderAgentWithCentralPermissions(
      dst,
      dst,
      "planner",
      permissionsFile,
      makeCtx(),
    );
    const second = fs.readFileSync(dst, "utf8");
    expect(second).toBe(first);
  });

  it("normalizes CRLF source to LF output with both blocks", () => {
    const src = path.join(tmpDir, "testagent.md");
    const dst = path.join(tmpDir, "testagent-out.md");

    fs.writeFileSync(
      src,
      ["---", "name: testagent", "description: A test agent", "---", "# Content"].join(
        "\r\n",
      ) + "\r\n",
    );

    renderAgentWithCentralPermissions(
      src,
      dst,
      "planner",
      permissionsFile,
      makeCtx(),
    );

    const content = fs.readFileSync(dst, "utf8");
    expect(content).not.toContain("\r");
    expect(content).toContain("permission:");
    expect(content).toContain("permissions:");
  });

  it("rejects legacy frontmatter fields in base agents", () => {
    const codeFm = fs.readFileSync(path.join(agentsDir, "code.md"), "utf8");
    expect(codeFm).not.toMatch(/^temperature\s*:/m);

    const rejected = /^(temperature|top_p|prompt|tools|disable|maxSteps)\s*:/m;
    for (const agent of allAgents) {
      const content = fs.readFileSync(
        path.join(agentsDir, `${agent}.md`),
        "utf8",
      );
      const frontmatter = content.split("---")[1] ?? "";
      expect(frontmatter).not.toMatch(rejected);
    }
  });
});

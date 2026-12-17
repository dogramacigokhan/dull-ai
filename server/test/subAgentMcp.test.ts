// Lean sub-agents (d-0120): which MCP servers a coordinator's sub-agents start without.
// Also the coordinator-only Dull tools a sub-agent is refused (agent.ts coordinatorOnly).
import { describe, expect, it } from "vitest";
import { DEFAULT_MODELS } from "../src/store.ts";
import { coordinatorOnly, subAgents } from "../src/agent.ts";
import { PAGE_TOOLS } from "../src/subAgentMcp.ts";
import { mcpToolPrefix, subAgentMcpDenials } from "../src/subAgentMcp.ts";

// Made-up names in the shapes the CLI reports: claude.ai connectors (spaces), a plugin's server, user servers
const SERVERS = ["dull", "claude.ai Cloud Notes", "claude.ai Bugtrap", "plugin:rocket:rocket", "EngineMCP", "smart-lights", "issue-server"];

describe("mcpToolPrefix", () => {
  it("replaces every character outside [A-Za-z0-9_-] with _", () => {
    expect(mcpToolPrefix("claude.ai Cloud Notes")).toBe("mcp__claude_ai_Cloud_Notes");
    expect(mcpToolPrefix("plugin:rocket:rocket")).toBe("mcp__plugin_rocket_rocket");
    expect(mcpToolPrefix("smart-lights")).toBe("mcp__smart-lights");
    expect(mcpToolPrefix("dull")).toBe("mcp__dull");
  });
  it("a claude.ai connector's runs of _ collapse and its ends are trimmed; other names keep theirs", () => {
    expect(mcpToolPrefix("claude.ai Acme (staging)")).toBe("mcp__claude_ai_Acme_staging");
    expect(mcpToolPrefix("claude.ai  Acme -- Docs ")).toBe("mcp__claude_ai_Acme_--_Docs");
    expect(mcpToolPrefix("plugin:acme:(staging)")).toBe("mcp__plugin_acme__staging_");
    expect(mcpToolPrefix("my server (local)")).toBe("mcp__my_server__local_");
  });
});

describe("subAgentMcpDenials", () => {
  it("denies dull first, then every connector and plugin server; other servers stay", () => {
    expect(subAgentMcpDenials(SERVERS, "Fix the login bug")).toEqual([
      "mcp__dull", "mcp__claude_ai_Cloud_Notes", "mcp__claude_ai_Bugtrap", "mcp__plugin_rocket_rocket",
    ]);
    expect(subAgentMcpDenials([], "")).toEqual(["mcp__dull"]);
  });
  it("keeps one the task names: short name as a whole word, any case, or its tool prefix", () => {
    expect(subAgentMcpDenials(SERVERS, "check bugtrap for new crashes and the cloud notes page")).toEqual(["mcp__dull", "mcp__plugin_rocket_rocket"]);
    expect(subAgentMcpDenials(SERVERS, "Deploy with Rocket.")).not.toContain("mcp__plugin_rocket_rocket");
    expect(subAgentMcpDenials(SERVERS, "use mcp__claude_ai_Bugtrap__search_issues")).not.toContain("mcp__claude_ai_Bugtrap");
  });
  it("a short name inside another word doesn't count", () => {
    expect(subAgentMcpDenials(SERVERS, "bugtrapper and rocketed")).toEqual([
      "mcp__dull", "mcp__claude_ai_Cloud_Notes", "mcp__claude_ai_Bugtrap", "mcp__plugin_rocket_rocket",
    ]);
  });
  it("denies a claude.ai connector under the name its tools carry", () => {
    expect(subAgentMcpDenials(["claude.ai Acme (staging)"], "")).toEqual(["mcp__dull", "mcp__claude_ai_Acme_staging"]);
  });
  it("no duplicates", () => {
    expect(subAgentMcpDenials(["claude.ai Bugtrap", "claude.ai Bugtrap", "dull"], "")).toEqual(["mcp__dull", "mcp__claude_ai_Bugtrap"]);
  });
});

describe("subAgents", () => {
  it("puts the page tools and the denials in every role's disallowedTools; the researcher keeps its edit denials first", () => {
    const a = subAgents(DEFAULT_MODELS, undefined, ["mcp__dull", "mcp__claude_ai_Bugtrap"]);
    const tail = [...PAGE_TOOLS, "mcp__dull", "mcp__claude_ai_Bugtrap"];
    expect(a.coder!.disallowedTools).toEqual(tail);
    expect(a.mechanic!.disallowedTools).toEqual(tail);
    expect(a.researcher!.disallowedTools).toEqual(["Edit", "Write", "NotebookEdit", ...tail]);
  });
  it("no role gets the page tools, even with no MCP denials", () => {
    const a = subAgents(DEFAULT_MODELS);
    for (const role of ["coder", "researcher", "mechanic"]) expect(a[role]!.disallowedTools).toEqual(expect.arrayContaining(["Artifact", "ArtifactComments", "ArtifactData"]));
  });
});

describe("coordinatorOnly (guardHook: Dull tools a sub-agent of any type is refused)", () => {
  it("refuses services, push_branches, update_runner, reply and set_claude_project to sub-agents only", () => {
    for (const t of ["service_start", "service_stop", "push_branches", "update_runner", "reply", "set_claude_project"]) {
      expect(coordinatorOnly(`mcp__dull__${t}`, "a1")).toMatch(/^Only the coordinator/);
      expect(coordinatorOnly(`mcp__dull__${t}`, undefined)).toBeNull();
    }
    for (const t of ["mcp__dull__report_progress", "mcp__dull__toString", "mcp__other__reply", "Bash"]) expect(coordinatorOnly(t, "a1")).toBeNull();
  });
});

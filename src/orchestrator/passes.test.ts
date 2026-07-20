import { describe, it, expect, vi, beforeEach } from "vitest";
import { REVIEW_PASSES, executeMultiPassReview } from "./passes.js";
import { McpClientHelper } from "./mcp-client.js";

// Mock ollama module
vi.mock("./ollama.js", () => ({
  generateChatStream: vi.fn().mockImplementation(async (options: any) => {
    if (options.errorContext === "Pass 4 Critic Filter") {
      return `> ### 🟢 STATUS: APPROVED\n\n### 🗺️ Behavioral Intent & Symbol Map\n| Intent | Symbol | Dependents | Risk |\n| Test | Foo | Bar | None |\n\nAll checks passed cleanly.`;
    }
    return "Pass completed with no issues detected.";
  })
}));

describe("Passes Orchestration & Configuration", () => {
  it("should define exactly 3 primary review passes with required properties", () => {
    expect(REVIEW_PASSES).toHaveLength(3);
    for (const pass of REVIEW_PASSES) {
      expect(pass.id).toBeDefined();
      expect(pass.name).toBeDefined();
      expect(pass.emoji).toBeDefined();
      expect(pass.systemPrompt).toBeDefined();
      expect(typeof pass.systemPrompt).toBe("string");
    }
  });

  it("should include Behavioral Intent & Symbol Map instructions in Pass 1 system prompt", () => {
    const pass1 = REVIEW_PASSES.find(p => p.id === "pass1_architecture");
    expect(pass1).toBeDefined();
    expect(pass1?.systemPrompt).toContain("### 🗺️ Behavioral Intent & Symbol Map");
  });

  it("should include Knowledge-Gap Discovery instructions in Pass 1 and Pass 2 prompts", () => {
    const pass1 = REVIEW_PASSES.find(p => p.id === "pass1_architecture");
    const pass2 = REVIEW_PASSES.find(p => p.id === "pass2_logic_security");
    expect(pass1?.systemPrompt).toContain("KNOWLEDGE-GAP DISCOVERY");
    expect(pass2?.systemPrompt).toContain("KNOWLEDGE-GAP VERIFICATION");
  });

  it("should execute multi-pass review pipeline successfully", async () => {
    const mockMcp = {
      connect: vi.fn(),
      close: vi.fn(),
      callTool: vi.fn(),
      getSymbolContext: vi.fn(),
      searchGraph: vi.fn(),
      tracePath: vi.fn()
    } as unknown as McpClientHelper;

    const options = {
      diffPart: "\n--- a/src/foo.ts\n+++ b/src/foo.ts\n@@ -1 +1 @@\n-const a = 1;\n+const a = 2;\n",
      mcpPart: "Graph context: None",
      modelName: "ornith:35b",
      contextSize: 32768,
      mcp: mockMcp,
      timeout: 5000,
      maxTurnPerPass: 1
    };

    const report = await executeMultiPassReview(options);
    expect(report).toBeDefined();
    expect(typeof report).toBe("string");
    expect(report).toContain("Multi-Pass AI Code Review");
    expect(report).toContain("STATUS: APPROVED");
  });
});

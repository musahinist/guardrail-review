import { generateChatStream } from "./ollama.js";
import { McpClientHelper } from "./mcp-client.js";
import { executeAgentTool, parseToolCalls } from "./reviewer.js";
import { validateDoDCompliance } from "./dod-engine.js";
import { validateFindingBounds } from "./validator.js";
import pc from "picocolors";

export interface ReviewPassConfig {
  id: string;
  name: string;
  emoji: string;
  systemPrompt: string;
}

export const REVIEW_PASSES: ReviewPassConfig[] = [
  {
    id: "pass1_architecture",
    name: "Architecture & Downstream Impact Analysis",
    emoji: "🏗️",
    systemPrompt: `You are a Senior Software Architect inspecting git code changes.

### 📋 PROCEDURAL SKILL BLUEPRINT (DataFlow-Skills Pattern)
Follow this exact execution sequence:
1. EXTRACT SYMBOLS: Scan diff hunk headers for modified exported classes, functions, or interface signatures.
2. KNOWLEDGE-GAP DISCOVERY: Use <call:trace_path symbol="NAME" direction="inbound" /> and <call:search_graph /> to identify downstream caller sites across the codebase.
3. VERIFY CONTRACT BREAKS: Check if modified or removed parameters break caller invocations.
4. MAP BEHAVIOR & INTENT: Construct the Markdown table "### 🗺️ Behavioral Intent & Symbol Map":
   | Behavioral Intent / Feature | Modified File & Symbol | Affected Downstream Dependents | Impact Risk |
5. EMIT FINDINGS: Focus purely on architectural breaking changes and downstream caller risks. Do NOT report style nits.`
  },
  {
    id: "pass2_logic_security",
    name: "Logic, Edge Cases & Security Analysis",
    emoji: "🔍",
    systemPrompt: `You are a Senior Security Engineer and Code Logic Auditor inspecting git code changes.

### 📋 PROCEDURAL SKILL BLUEPRINT (DataFlow-Skills Pattern)
Follow this exact execution sequence:
1. BOUNDARY & NULL AUDIT: Inspect off-by-one errors, null/undefined reference errors, array out-of-bound errors, or unhandled promise rejections.
2. INPUT SANITIZATION & SECURITY: Check command injection, un-sanitized inputs, hardcoded secrets, or insecure defaults.
3. KNOWLEDGE-GAP VERIFICATION: Query source snippets via <call:get_code_snippet ... /> if boundary types are unclear before asserting bugs.
4. EMIT FINDINGS: Focus on concrete logic flaws and security vulnerabilities. Do NOT repeat architectural warnings.`
  },
  {
    id: "pass3_dod_quality",
    name: "Guardrail & Definition of Done (DoD) Compliance",
    emoji: "🛡️",
    systemPrompt: `You are a Quality & DoD Compliance Auditor inspecting git code changes.

### 📋 PROCEDURAL SKILL BLUEPRINT (DataFlow-Skills Pattern)
Follow this exact execution sequence:
1. DOD-1 (Error Handling): Check swallowed exceptions, empty catch blocks, unhandled promise rejections.
2. DOD-2 (Interface Stability): Check parameter consistency across caller sites.
3. DOD-3 (Resource Cleanup): Check unclosed streams, timers, listeners, or processes.
4. DOD-4 (Test Coverage & Sufficiency): Verify non-trivial logic additions and conditional branches are accompanied by boundary & edge-case test scenarios.
5. DOD-5 (Null & Async Safety): Check explicit await on promises and null-safe accessors.
6. EMIT FINDINGS: Synthesize compliance observations clearly.`
  }
];

/**
 * Strips raw tool call outputs (Tool: ... Args: ...) and tool XML tags from final report text.
 */
function cleanReportOutput(text: string): string {
  if (!text) return "";
  // Remove XML tool call tags if any remain in text
  let cleaned = text.replace(/<call:[^>]+>/g, "").trim();
  // If the text starts with raw tool result markers, reject it as report text
  if (cleaned.startsWith("Tool:") && cleaned.includes("Result:")) {
    return "";
  }
  return cleaned;
}

export async function executeMultiPassReview(options: {
  diffPart: string;
  mcpPart: string;
  modelName: string;
  contextSize: number;
  mcp: McpClientHelper;
  timeout: number;
  maxTurnPerPass?: number;
  onToken?: (token: string) => void;
}): Promise<string> {
  const passReports: string[] = [];
  const fullPrompt = `${options.mcpPart}${options.diffPart}`;
  const maxTurn = options.maxTurnPerPass ?? 3;

  // Execute Passes 1 to 3
  for (let i = 0; i < REVIEW_PASSES.length; i++) {
    const pass = REVIEW_PASSES[i];
    console.log(pc.cyan(`\n======================================================`));
    console.log(pc.cyan(` [Pass ${i + 1}/${REVIEW_PASSES.length + 1}] ${pass.emoji} ${pass.name}`));
    console.log(pc.cyan(`======================================================\n`));

    const messages = [
      { role: "system", content: `${pass.systemPrompt}\n\nInvestigate graph context and files if needed using tool XML tags (<call:trace_path symbol="NAME" />, <call:read_file ... />, <call:get_code_snippet ... />). When ready, write your pass findings.` },
      { role: "user", content: fullPrompt }
    ];

    let passOutput = "";
    let turn = 0;

    while (turn < maxTurn) {
      console.log(pc.dim(`[Pass ${i + 1}] Turn ${turn + 1} evaluating...`));
      const response = await generateChatStream({
        messages,
        modelName: options.modelName,
        contextSize: options.contextSize,
        onToken: (token) => {
          if (options.onToken) options.onToken(token);
        },
        errorContext: pass.name
      });

      messages.push({ role: "assistant", content: response });
      const toolCalls = parseToolCalls(response);

      if (toolCalls.length > 0) {
        console.log(pc.yellow(`[Pass ${i + 1}] Executing ${toolCalls.length} investigation tool(s)...`));
        const toolResults = await Promise.all(
          toolCalls.map(async (tc) => {
            const res = await executeAgentTool(options.mcp, tc, options.timeout);
            return `Tool: ${tc.name}\nArgs: ${JSON.stringify(tc.args)}\nResult:\n\`\`\`\n${res}\n\`\`\``;
          })
        );
        messages.push({ role: "user", content: toolResults.join("\n\n---\n\n") });
        turn++;
        if (turn === maxTurn - 1) {
          messages.push({ role: "user", content: "Note: This is your final turn for this pass. Do NOT invoke any tool tags (<call:... />). Write your pass review report in Markdown format now." });
        }
      } else {
        passOutput = cleanReportOutput(response);
        break;
      }
    }

    if (!passOutput) {
      // Find the latest assistant message that contains actual report text
      const assistantMsgs = messages.filter((m) => m.role === "assistant");
      for (let m = assistantMsgs.length - 1; m >= 0; m--) {
        const candidate = cleanReportOutput(assistantMsgs[m].content);
        if (candidate) {
          passOutput = candidate;
          break;
        }
      }
    }

    if (!passOutput) {
      passOutput = "No issues or findings reported in this pass.";
    }

    passReports.push(`## ${pass.emoji} Pass ${i + 1}: ${pass.name}\n\n${passOutput}`);
  }

  // Generate DoD Validation Report
  const rawDraftText = passReports.join("\n\n---\n\n");
  const draftReportText = validateFindingBounds(options.diffPart, rawDraftText);
  const dodValidation = validateDoDCompliance(options.diffPart, draftReportText);

  // Pass 4: Critic Refinement & False Positive Elimination Filter
  console.log(pc.cyan(`\n======================================================`));
  console.log(pc.cyan(` [Pass 4/4] 👨‍🍳 False Positive & Nit-Pick Verification Filter`));
  console.log(pc.cyan(`======================================================\n`));

  const criticSystemPrompt = `You are the Chef (Critic/Verifier) of an agentic code review pipeline.
Your job is to strictly challenge, audit, and refine the multi-pass draft review report against the Git Diff and Codebase Context.

Follow these rules:
1. STRIP FALSE POSITIVES: Verify every finding against the git diff AND the actual source files. If a file or dependency exists or a claim is invalid, completely remove it!
2. STRIP STYLE NITS: Completely remove code formatting, style, or variable naming nits.
3. STATUS BLOCK: Start your report with a clear status block:
   - > ### 🟢 STATUS: APPROVED (no issues found)
   - > ### 🟡 STATUS: APPROVED WITH SUGGESTIONS (only minor low/info suggestions)
   - > ### 🔴 STATUS: REQUEST CHANGES (critical or medium issues confirmed)
4. BEHAVIOR-SYMBOL MAP: Preserve and refine the "### 🗺️ Behavioral Intent & Symbol Map" table at the beginning of the verified report for clear high-level navigation.
5. Format in clean, professional Markdown. Output only confirmed, verified findings.

You have access to investigation tools to verify findings before including them. Use them to check if reported issues actually exist in the source code.`;

  const criticMessages = [
    { role: "system", content: `${criticSystemPrompt}\n\nInvestigate source files if needed using tool XML tags (<call:read_file file="PATH" start_line="N" end_line="M" />, <call:get_code_snippet qualified_name="SYMBOL" />, <call:trace_path symbol="NAME" direction="inbound" />). When ready, write your final verified report.` },
    { role: "user", content: `
# Git Diff & Context
${fullPrompt}

# Draft Multi-Pass Report
${draftReportText}

# Guardrail & DoD Audit
${dodValidation.markdownSummary}

Please audit and verify the draft findings. Use investigation tools to check reported issues in the actual source code. Strip false positives and style nits. Output the final verified report.
` }
  ];

  let verifiedReport = "";
  try {
    let turn = 0;
    while (turn < maxTurn) {
      console.log(pc.dim(`[Pass 4] Turn ${turn + 1} verifying...`));
      const response = await generateChatStream({
        messages: criticMessages,
        modelName: options.modelName,
        contextSize: options.contextSize,
        onToken: (token) => {
          if (options.onToken) options.onToken(token);
        },
        errorContext: "Pass 4 Critic Filter"
      });

      criticMessages.push({ role: "assistant", content: response });
      const toolCalls = parseToolCalls(response);

      if (toolCalls.length > 0) {
        console.log(pc.yellow(`[Pass 4] Executing ${toolCalls.length} verification tool(s)...`));
        const toolResults = await Promise.all(
          toolCalls.map(async (tc) => {
            const res = await executeAgentTool(options.mcp, tc, options.timeout);
            return `Tool: ${tc.name}\nArgs: ${JSON.stringify(tc.args)}\nResult:\n\`\`\`\n${res}\n\`\`\``;
          })
        );
        criticMessages.push({ role: "user", content: toolResults.join("\n\n---\n\n") });
        turn++;
        if (turn === maxTurn - 1) {
          criticMessages.push({ role: "user", content: "Note: This is your final verification turn. Do NOT invoke any tool tags (<call:... />). Write your final verified review report in Markdown format now." });
        }
      } else {
        verifiedReport = cleanReportOutput(response);
        break;
      }
    }

    if (!verifiedReport) {
      const assistantMsgs = criticMessages.filter((m) => m.role === "assistant");
      for (let m = assistantMsgs.length - 1; m >= 0; m--) {
        const candidate = cleanReportOutput(assistantMsgs[m].content);
        if (candidate) {
          verifiedReport = candidate;
          break;
        }
      }
    }

    if (!verifiedReport) {
      verifiedReport = draftReportText;
    }
  } catch (e: any) {
    console.warn(`[Critic Filter] Warning: Pass 4 filter error: ${e.message}. Falling back to draft report.`);
    verifiedReport = draftReportText;
  }

  let finalReport = `# 🤖 Multi-Pass AI Code Review & Guardrail Report\n\n`;
  finalReport += `${dodValidation.markdownSummary}\n\n---\n\n`;
  finalReport += verifiedReport;

  return finalReport;
}

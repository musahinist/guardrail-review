import { generateChatStream } from "./ollama.js";
import { McpClientHelper } from "./mcp-client.js";
import { executeAgentTool, parseToolCalls } from "./reviewer.js";
import { validateDoDCompliance } from "./dod-engine.js";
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
Your primary focus in this pass is:
1. BEHAVIOR-SYMBOL MAP: Start your output with a Markdown table titled "### 🗺️ Behavioral Intent & Symbol Map" mapping:
   | Behavioral Intent / Feature | Modified File & Symbol | Affected Downstream Dependents | Impact Risk |
2. KNOWLEDGE-GAP DISCOVERY: Identify missing repository context questions before asserting findings. Resolve them via graph tools (<call:trace_path />, <call:search_graph />) first.
3. DOWNSTREAM IMPACT: Analyze if modified exported functions, classes, or parameters break existing callers or consumers in the codebase.
4. GRAPH DEPENDENCIES: Utilize the provided Codebase Graph Context (callers, callees, definitions) to trace affected components across files.
5. STRUCTURAL INTEGRITY: Verify clean layer boundaries, modularity, and interface stability.
Do NOT report minor formatting or style issues. Focus purely on architectural breaking changes and downstream caller risks.`
  },
  {
    id: "pass2_logic_security",
    name: "Logic, Edge Cases & Security Analysis",
    emoji: "🔍",
    systemPrompt: `You are a Senior Security Engineer and Code Logic Auditor inspecting git code changes.
Your primary focus in this pass is:
1. LOGIC BUGS: Identify off-by-one errors, null/undefined reference errors, array out-of-bound errors, race conditions, or incorrect control flows.
2. SECURITY VULNERABILITIES: Inspect input validation, injection risks, unsafe command execution, hardcoded credentials, or insecure defaults.
3. BOUNDARY CONDITIONS: Check edge cases, unexpected empty arrays/strings, and missing error propagation.
4. KNOWLEDGE-GAP VERIFICATION: Resolve any uncertainty about boundary conditions or signature types by executing investigation tools before reporting bugs.
Do NOT repeat architectural warnings already covered. Focus on concrete logic flaws and security bugs.`
  },
  {
    id: "pass3_dod_quality",
    name: "Guardrail & Definition of Done (DoD) Compliance",
    emoji: "🛡️",
    systemPrompt: `You are a Quality & DoD Compliance Auditor inspecting git code changes.
Your primary focus in this pass is:
1. DOD-1 (Error Handling): Ensure no swallowed exceptions, empty catch blocks, or unhandled promise rejections.
2. DOD-2 (Interface Stability): Verify signature consistency across caller sites.
3. DOD-3 (Resource Cleanup): Ensure open timers, file streams, processes, or event listeners are cleaned up/disposed.
4. DOD-4 (Test Coverage): Verify non-trivial logic additions are accompanied by unit tests.
5. DOD-5 (Null & Async Safety): Check explicit await usage on promises and null-safe accessors.
Synthesize compliance observations clearly.`
  }
];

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
      } else {
        passOutput = response.trim();
        break;
      }
    }

    if (!passOutput) {
      passOutput = messages[messages.length - 1].content.trim();
    }

    passReports.push(`## ${pass.emoji} Pass ${i + 1}: ${pass.name}\n\n${passOutput}`);
  }

  // Generate DoD Validation Report
  const draftReportText = passReports.join("\n\n---\n\n");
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
      } else {
        verifiedReport = response.trim();
        break;
      }
    }

    if (!verifiedReport) {
      verifiedReport = criticMessages[criticMessages.length - 1].content.trim();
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

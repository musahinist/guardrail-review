import { getGitDiff } from "./git.js";
import { McpClientHelper } from "./mcp-client.js";
import { getBestAvailableModel, generateReviewStream, generateCriticStream } from "./ollama.js";
import * as path from "path";
import * as fs from "fs";
import { execSync, execFileSync } from "child_process";
import pc from "picocolors";

/**
 * Runs local TypeScript static analysis check.
 */
function runStaticAnalysis(): string {
  try {
    const projectPath = process.cwd();
    const tsconfigPath = path.join(projectPath, "tsconfig.json");

    if (!fs.existsSync(tsconfigPath)) {
      console.log(pc.yellow(`[Static Analysis] No tsconfig.json found. Skipping TypeScript compiler check.`));
      return "No tsconfig.json found. Skipping TypeScript compiler check.";
    }

    console.log(pc.blue(`[Static Analysis] Running TypeScript compiler check (tsc --noEmit)...`));

    // 1. Try to locate local node_modules/.bin/tsc
    const localTscPath = path.join(projectPath, "node_modules", ".bin", "tsc");
    if (fs.existsSync(localTscPath)) {
      try {
        const output = execFileSync(localTscPath, ["--noEmit"], { encoding: "utf-8" });
        return output.trim() || "No compilation errors found.";
      } catch (error: any) {
        return (error.stdout || error.stderr || error.message || "").trim();
      }
    }

    // 2. Fallback to global tsc if local binary is not directly accessible
    console.warn(pc.yellow(`[Static Analysis] Warning: Local node_modules/.bin/tsc not found. Falling back to global 'tsc' which may result in a TypeScript version mismatch.`));
    try {
      const output = execFileSync("tsc", ["--noEmit"], { encoding: "utf-8" });
      return output.trim() || "No compilation errors found.";
    } catch (error: any) {
      if (error.code === "ENOENT") {
        console.log(pc.yellow(`[Static Analysis] TypeScript compiler (tsc) not found in local workspace or environment. Skipping.`));
        return "TypeScript compiler (tsc) is not available. Skipping static analysis.";
      }
      return (error.stdout || error.stderr || error.message || "").trim();
    }
  } catch (error: any) {
    return `Static analysis encountered an error: ${error.message}`;
  }
}


/**
 * Helper to extract potential symbol names from changed lines in a diff.
 * Looks for common patterns like function/class definitions in TS, Python, Go.
 */
function extractSymbolNames(diff: string): string[] {
  const symbolNames = new Set<string>();
  const lines = diff.split("\n");
  
  // Regexes for function/class/method definitions
  const patterns = [
    /def\s+([a-zA-Z0-9_]+)\s*\(/,                     // Python function
    /class\s+([a-zA-Z0-9_]+)/,                        // TS/JS/Python class
    /function\s+([a-zA-Z0-9_]+)\s*\(/,                // JS/TS function
    /const\s+([a-zA-Z0-9_]+)\s*=\s*(?:async\s*)?\(/,  // JS/TS arrow function
    /func\s+(?:\([^)]+\)\s*)?([a-zA-Z0-9_]+)\s*\(/,    // Go function
  ];

  for (const line of lines) {
    // Only scan added/removed/modified lines to capture renames and avoid querying unchanged context symbols
    if ((line.startsWith("+") && !line.startsWith("+++")) || (line.startsWith("-") && !line.startsWith("---"))) {
      const content = line.substring(1).trim();
      // Skip comments to avoid querying non-existent symbols mentioned in comments/docs
      if (content.startsWith("//") || content.startsWith("#") || content.startsWith("/*") || content.startsWith("*")) {
        continue;
      }
      for (const pattern of patterns) {
        const match = content.match(pattern);
        if (match && match[1]) {
          symbolNames.add(match[1]);
        }
      }
    }
  }

  return Array.from(symbolNames);
}

/**
 * Safe concurrency pool to batch async execution without external dependencies.
 */
async function pool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let index = 0;
  
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (index < items.length) {
      // index++ is safe here because JS event loop guarantees synchronous execution before next await.
      const myIndex = index++;
      results[myIndex] = await fn(items[myIndex]);
    }
  });
  
  await Promise.all(workers);
  return results;
}

export async function runReview(options: {
  targetBranch: string;
  model: string;
  onlyStaged: boolean;
  contextSize?: number;
  onToken: (token: string) => void;
}): Promise<string> {
  const projectPath = process.cwd();
  
  console.log(`[Reviewer] Reading git changes (target: ${options.targetBranch}, staged only: ${options.onlyStaged})...`);
  const changes = getGitDiff(options.targetBranch, options.onlyStaged);
  
  if (changes.length === 0) {
    return "No changes found to review.";
  }

  console.log(`[Reviewer] Found ${changes.length} changed file(s).`);

  // 1. Run Static Analysis first to pre-flight compiler errors and measure saPart size
  const staticAnalysisOutput = runStaticAnalysis();
  const hasCompileErrors = /error TS\d+/i.test(staticAnalysisOutput);
  
  if (hasCompileErrors) {
    console.log(pc.red(`[Static Analysis] Found compilation issue(s):\n${staticAnalysisOutput}\n`));
  } else {
    console.log(pc.green(`[Static Analysis] No compilation errors found.\n`));
  }

  const contextSize = options.contextSize || 32768;
  const limit = Math.floor(contextSize * 0.75); // 75% safety threshold to compensate for estimation variance
  const maxChars = Math.floor(limit * 3.0); // Conservative estimate: 1 token ≈ 3 characters. A floor of 3.0-3.5 balances context window usage against overflow risks.

  // Build the review prompt parts (adding compilation output if present)
  let diffPart = `# Git Changes (Diff)\n\n`;
  for (const file of changes) {
    diffPart += `## File: ${file.filepath}\n<diff>\n${file.diff}\n</diff>\n\n`;
  }

  let saPart = `# Static Analysis Compiler Output\n\n\`\`\`\n${staticAnalysisOutput}\n\`\`\`\n\n`;

  // Initialize and connect MCP
  const mcp = new McpClientHelper(projectPath);
  let mcpContextText = "";
  
  try {
    await mcp.connect();
    await mcp.indexRepository();

    console.log(`[Reviewer] Resolving codebase context via MCP...`);
    for (const file of changes) {
      const symbols = extractSymbolNames(file.diff);
      if (symbols.length === 0) continue;

      // Early-break: Check budget BEFORE querying MCP to avoid wasted I/O & memory accumulation
      if (diffPart.length + mcpContextText.length + saPart.length > maxChars) {
        console.warn(pc.yellow(`[Reviewer] Warning: Prompt size exceeds limit during MCP resolution. Stopping graph queries early.`));
        mcpContextText += `\n... [MCP Context Truncated due to Context Limit] ...\n`;
        break;
      }

      mcpContextText += `### File: ${file.filepath}\n`;
      
      // Query symbol contexts in parallel with a safe concurrency limit of 5 to avoid overloading the local MCP server
      const results = await pool(symbols, 5, async (symbol) => {
        console.log(`[MCP] Querying graph context for symbol: '${symbol}'`);
        try {
          const context = await mcp.getSymbolContext(symbol);
          return { symbol, context };
        } catch (e) {
          return { symbol, context: null };
        }
      });
      
      for (const { symbol, context } of results) {
        if (context) {
          mcpContextText += `#### Symbol: ${symbol}\n`;
          if (context.definition) {
            mcpContextText += `**Definition:**\n\`\`\`\n${context.definition}\n\`\`\`\n`;
          }
          if (context.relations.length > 0) {
            mcpContextText += `**Codebase References/Callers:**\n`;
            for (const rel of context.relations) {
              mcpContextText += `- ${rel.name}\n`;
            }
          }
          mcpContextText += `\n`;
        }
      }
    }
  } catch (error: any) {
    console.warn(`[Reviewer] MCP query failed, proceeding with diff-only context: ${error.message}`);
  } finally {
    await mcp.close();
  }

  let mcpPart = "";
  if (mcpContextText) {
    mcpPart += `# Codebase Context (Graph References)\n\n`;
    mcpPart += `Use the following structural references from the codebase to verify if this diff breaks any downstream calls or mismatches parameter types:\n\n`;
    mcpPart += mcpContextText;
  } else {
    mcpPart += `# Codebase Context\n\n(No semantic graph references found in database. Rely on diff only.)\n`;
  }

  const getPromptLength = (mcpStr: string, saStr: string) => {
    return diffPart.length + mcpStr.length + saStr.length;
  };

  let currentLength = getPromptLength(mcpPart, saPart);
  if (currentLength > maxChars) {
    console.warn(pc.yellow(`[Reviewer] Warning: Prompt size (${Math.ceil(currentLength / 3.0)} tokens) exceeds 85% of context size (${limit} tokens). Truncating MCP context to fit.`));
    
    // 1. Truncate MCP context first by discarding bottom lines to preserve layout structural integrity
    const lines = mcpPart.split("\n");
    let mcpJoined = mcpPart;
    while (lines.length > 2 && getPromptLength(mcpJoined, saPart) > maxChars) {
      lines.splice(Math.floor(lines.length * 0.75)); // Discard bottom 25% of lines
      mcpJoined = lines.join("\n");
    }
    mcpPart = mcpJoined;
    if (mcpPart) {
      mcpPart += "\n... [MCP Context Truncated due to Context Limit] ...\n";
    }
  }

  currentLength = getPromptLength(mcpPart, saPart);
  if (currentLength > maxChars) {
    console.warn(pc.yellow(`[Reviewer] Warning: Prompt size still exceeds limit. Truncating static analysis output.`));
    
    // 2. Truncate static analysis output by discarding bottom lines to preserve layout structural integrity
    const lines = saPart.split("\n");
    let saJoined = saPart;
    while (lines.length > 2 && getPromptLength(mcpPart, saJoined) > maxChars) {
      lines.splice(Math.floor(lines.length * 0.75)); // Discard bottom 25% of lines
      saJoined = lines.join("\n");
    }
    saPart = saJoined;
    if (saPart) {
      saPart += "\n... [Static Analysis Output Truncated] ...\n";
    }
  }

  currentLength = getPromptLength(mcpPart, saPart);
  if (currentLength > maxChars) {
    console.warn(pc.red(`[Reviewer] Error: Git diff alone exceeds 85% of the Ollama context window size (${limit} tokens).`));
    throw new Error(`Git diff size exceeds the allowed prompt token limit. Please run review on smaller changes (e.g. using --staged or by chunking commits) or increase the context size parameter.`);
  }

  // Reconstruct final prompt
  const prompt = `${diffPart}${mcpPart}${saPart}`;

  // Resolve LLM model
  console.log(`[Reviewer] Selecting best available Ollama model...`);
  const resolvedModelName = await getBestAvailableModel(options.model);
  
  // Phase 1: Draft review (in-memory)
  console.log(pc.blue(`[Reviewer] Generating draft review using model: '${resolvedModelName}'...`));
  
  let draftTokens = "";
  const draftReport = await generateReviewStream(prompt, resolvedModelName, contextSize, (token) => {
    draftTokens += token;
  });

  // Phase 2: Single-Pass Critic Refinement Step
  console.log(pc.yellow(`[Reviewer] Running Critic/Verifier (Single-Pass Refinement) to audit draft review and remove false positives...\n`));

  let criticPrompt = `
# Original Git Diff & Context
${prompt}

# Draft Review Report
${draftReport}

Please verify the Draft Review Report against the Original Git Diff & Context, and the Static Analysis Compiler Output.
Correct any false positives, remove wrong line number references, verify all claims, and output the final verified and refined review report.
`;

  // Validate critic prompt size against context window
  if (criticPrompt.length > maxChars) {
    console.warn(pc.yellow(`[Reviewer] Warning: Critic prompt size (${Math.ceil(criticPrompt.length / 3)} tokens) exceeds context limit. Minimizing prompt context.`));
    
    // Fallback: Strip MCP context entirely in critic prompt to free up space
    criticPrompt = `
# Original Git Diff & Context
${diffPart}${saPart}

# Draft Review Report
${draftReport}

Please verify the Draft Review Report against the Original Git Diff & Context, and the Static Analysis Compiler Output.
Correct any false positives, remove wrong line number references, verify all claims, and output the final verified and refined review report.
`;
  }

  if (criticPrompt.length > maxChars) {
    console.warn(pc.yellow(`[Reviewer] Warning: Critic prompt still exceeds limit. Truncating draft report in critic prompt.`));
    
    // Truncate draft report to fit within the remaining character budget
    const targetBaseLen = criticPrompt.length - draftReport.length;
    const allowedDraftLen = maxChars - targetBaseLen - 100;
    const truncatedDraft = allowedDraftLen > 100
      ? draftReport.substring(0, allowedDraftLen) + "\n... [Draft Report Truncated due to Context Limit] ...\n"
      : "[Draft Report Truncated]";

    criticPrompt = `
# Original Git Diff & Context
${diffPart}${saPart}

# Draft Review Report
${truncatedDraft}

Please verify the Draft Review Report against the Original Git Diff & Context, and the Static Analysis Compiler Output.
Correct any false positives, remove wrong line number references, verify all claims, and output the final verified and refined review report.
`;
  }

  const finalReport = await generateCriticStream(criticPrompt, resolvedModelName, contextSize, options.onToken);
  return finalReport;
}

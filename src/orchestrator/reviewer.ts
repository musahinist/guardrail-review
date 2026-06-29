import { getGitDiff } from "./git.js";
import { McpClientHelper } from "./mcp-client.js";
import { getBestAvailableModel, generateReviewStream, generateCriticStream } from "./ollama.js";
import * as path from "path";
import { execSync } from "child_process";
import pc from "picocolors";

/**
 * Runs local TypeScript static analysis check.
 */
function runStaticAnalysis(): string {
  try {
    console.log(pc.blue(`[Static Analysis] Running TypeScript compiler check (npx tsc --noEmit)...`));
    const output = execSync("npx tsc --noEmit 2>&1", { encoding: "utf-8" });
    return output.trim() || "No compilation errors found.";
  } catch (error: any) {
    return (error.stdout || error.stderr || error.message || "").trim();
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
    // Only look at added/modified lines in the diff
    if (line.startsWith("+") && !line.startsWith("+++")) {
      for (const pattern of patterns) {
        const match = line.match(pattern);
        if (match && match[1]) {
          symbolNames.add(match[1]);
        }
      }
    }
  }

  return Array.from(symbolNames);
}

export async function runReview(options: {
  targetBranch: string;
  model: string;
  onlyStaged: boolean;
  onToken: (token: string) => void;
}): Promise<string> {
  const projectPath = process.cwd();
  
  console.log(`[Reviewer] Reading git changes (target: ${options.targetBranch}, staged only: ${options.onlyStaged})...`);
  const changes = getGitDiff(options.targetBranch, options.onlyStaged);
  
  if (changes.length === 0) {
    return "No changes found to review.";
  }

  console.log(`[Reviewer] Found ${changes.length} changed file(s).`);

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

      mcpContextText += `### File: ${file.filepath}\n`;
      
      for (const symbol of symbols) {
        console.log(`[MCP] Querying graph context for symbol: '${symbol}'`);
        const context = await mcp.getSymbolContext(symbol);
        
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

  // 1. Run Static Analysis
  const staticAnalysisOutput = runStaticAnalysis();
  const hasCompileErrors = !staticAnalysisOutput.includes("No compilation errors") && staticAnalysisOutput.length > 0;
  
  if (hasCompileErrors) {
    console.log(pc.red(`[Static Analysis] Found compilation issue(s):\n${staticAnalysisOutput}\n`));
  } else {
    console.log(pc.green(`[Static Analysis] No compilation errors found.\n`));
  }

  // Build the review prompt (adding compilation output if present)
  let prompt = `# Git Changes (Diff)\n\n`;
  for (const file of changes) {
    prompt += `## File: ${file.filepath}\n\`\`\`diff\n${file.diff}\n\`\`\`\n\n`;
  }

  if (mcpContextText) {
    prompt += `# Codebase Context (Graph References)\n\n`;
    prompt += `Use the following structural references from the codebase to verify if this diff breaks any downstream calls or mismatches parameter types:\n\n`;
    prompt += mcpContextText;
  } else {
    prompt += `# Codebase Context\n\n(No semantic graph references found in database. Rely on diff only.)\n`;
  }

  prompt += `# Static Analysis Compiler Output\n\n`;
  prompt += `\`\`\`\n${staticAnalysisOutput}\n\`\`\`\n\n`;

  // Resolve LLM model
  console.log(`[Reviewer] Selecting best available Ollama model...`);
  const resolvedModelName = await getBestAvailableModel(options.model);
  
  // Phase 1: Draft review (in-memory)
  console.log(pc.blue(`[Reviewer] Generating draft review using model: '${resolvedModelName}'...`));
  
  let draftTokens = "";
  const draftReport = await generateReviewStream(prompt, resolvedModelName, (token) => {
    draftTokens += token;
  });

  // Phase 2: Critic / Verifier Loop (Chef Loop)
  console.log(pc.yellow(`[Reviewer] Running Critic/Verifier (Chef Loop) to audit draft review and remove false positives...\n`));

  const criticPrompt = `
# Original Git Diff & Context
${prompt}

# Draft Review Report
${draftReport}

Please verify the Draft Review Report against the Original Git Diff & Context, and the Static Analysis Compiler Output.
Correct any false positives, remove wrong line number references, verify all claims, and output the final verified and refined review report.
`;

  const finalReport = await generateCriticStream(criticPrompt, resolvedModelName, options.onToken);
  return finalReport;
}

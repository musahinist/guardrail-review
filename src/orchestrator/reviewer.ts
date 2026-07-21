import { getGitDiff } from "./git.js";
import { McpClientHelper } from "./mcp-client.js";
import { getBestAvailableModel, generateChatStream } from "./ollama.js";
import { executeMultiPassReview } from "./passes.js";
import { pruneCodeSnippet, pruneTerminalOutput, computeDynamicBudget } from "./pruner.js";
import { clusterChangedFiles } from "./cluster.js";
import * as path from "path";
import * as fs from "fs";
import pc from "picocolors";

// read_file and run_terminal_command are intentionally excluded — they are intercepted and handled separately in executeAgentTool before the allowlist check.
const ALLOWED_MCP_TOOLS = new Set(["get_code_snippet", "trace_path", "search_code"]);

/**
 * Fast, local, and language-independent parser that extracts potential symbol names (classes, functions, methods)
 * from Git hunk headers (the @@ lines).
 */
export function extractSymbolsFromDiffHeaders(diffText: string): string[] {
  // Note: Only scanning hunk headers is an intentional design trade-off. It avoids extracting newly added
  // symbols (which wouldn't be indexed in codebase-memory-mcp yet anyway) and strictly focuses on
  // existing enclosing context and modified functions.
  const symbols = new Set<string>();
  const lines = diffText.split("\n");
  
  const KEYWORDS = new Set([
    "if", "for", "while", "switch", "catch", "else", "try", "finally",
    "function", "func", "def", "class", "const", "let", "var", "return",
    "await", "typeof", "void", "throw", "import", "export", "public",
    "private", "protected", "static", "package", "interface", "struct",
    "fn", "fun", "method", "val", "override", "extends", "implements",
    "new", "delete", "true", "false", "null", "undefined", "string",
    "number", "boolean", "any", "int", "double", "float", "char", "long",
    "error", "nil", "self", "this"
  ]);

  for (const line of lines) {
    if (line.startsWith("@@")) {
      const parts = line.split("@@");
      if (parts.length < 3) continue;
      const header = parts[2].trim();
      if (!header) continue;

      // 1. Match class/interface/struct definitions: "class Name", "interface Name", etc.
      const definitionMatch = header.match(/(?:class|interface|struct|def|func|fn)\s+([a-zA-Z_][a-zA-Z0-9_]*)/i);
      if (definitionMatch && definitionMatch[1]) {
        const candidate = definitionMatch[1];
        if (!KEYWORDS.has(candidate)) {
          symbols.add(candidate);
        }
      }

      // 2. Match function calls/definitions followed by parenthesis: e.g. "myFunction("
      const parenMatches = header.matchAll(/([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/g);
      for (const match of parenMatches) {
        const candidate = match[1];
        if (!KEYWORDS.has(candidate)) {
          symbols.add(candidate);
        }
      }
    }
  }
  
  const parsedSymbols = Array.from(symbols);
  if (parsedSymbols.length > 0) {
    console.log(pc.green(`[Symbol Extractor] Extracted symbols locally: ${parsedSymbols.join(", ")}`));
  }
  return parsedSymbols;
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

export function readFileLines(filePath: string, startLine: number, endLine: number): string {
  try {
    const projectPath = path.resolve(process.cwd());
    const fullPath = path.resolve(projectPath, filePath);
    const normalizedPath = path.normalize(fullPath);
    
    // Strict containment verification (ensures path starts with project directory to catch edge cases)
    const isInside = normalizedPath === projectPath || normalizedPath.startsWith(projectPath + path.sep);
    const relative = path.relative(projectPath, normalizedPath);
    // path.isAbsolute(relative) is not dead code; on Windows, path.relative can return an
    // absolute path when comparing paths across different drive roots (e.g. C: and D:).
    if (!isInside || relative.startsWith("..") || path.isAbsolute(relative)) {
      return "Security Error: Cannot read files outside the project directory.";
    }
    if (!fs.existsSync(normalizedPath)) {
      return `Error: File '${filePath}' does not exist.`;
    }
    const content = fs.readFileSync(normalizedPath, "utf-8");
    const lines = content.split("\n");
    return lines.slice(startLine - 1, endLine).join("\n");
  } catch (e: any) {
    return `Error reading file: ${e.message}`;
  }
}

export interface ToolCall {
  name: string;
  args: Record<string, string | number | boolean>;
}

export function parseToolCalls(response: string): ToolCall[] {
  // Strip markdown code blocks (```...```) and inline code (`...`) to prevent executing example calls
  let cleanResponse = response.replace(/```[\s\S]*?```/g, "");
  cleanResponse = cleanResponse.replace(/`[^`\n]+`/g, "");

  const toolCalls: ToolCall[] = [];
  // Use global flag 'g' to find all occurrences in the response text
  const tagRegex = /<(?:call:)?(read_file|get_code_snippet|trace_path|search_code|run_terminal_command)\s+([\s\S]*?)\s*\/>/g;
  
  let match;
  while ((match = tagRegex.exec(cleanResponse)) !== null) {
    const name = match[1];
    const attrsStr = match[2];
    const args: Record<string, string | number | boolean> = {};

    // Unquoted value capture uses a lookahead to greedily consume space-separated tokens
    // until the next key=value pair, handling LLM outputs like: query=hello world
    const attrRegex = /([a-zA-Z_0-9\-]+)\s*=\s*(?:"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|([^\s"']+(?:\s+(?![a-zA-Z_0-9\-]+=)[^\s"']+)*))/g;
    let attrMatch;
    while ((attrMatch = attrRegex.exec(attrsStr)) !== null) {
      const key = attrMatch[1];
      let val = attrMatch[2] !== undefined ? attrMatch[2] : (attrMatch[3] !== undefined ? attrMatch[3] : attrMatch[4]);
      if (val !== undefined) {
        val = val.replace(/\\(.)/g, "$1");
        if (/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(val)) {
          const num = Number(val);
          // Avoid precision loss beyond safe integer bounds. Fallback to raw string if unsafe.
          if (num > Number.MAX_SAFE_INTEGER || num < Number.MIN_SAFE_INTEGER) {
            args[key] = val;
          } else {
            args[key] = num;
          }
        } else if (val === "true") {
          args[key] = true;
        } else if (val === "false") {
          args[key] = false;
        } else {
          args[key] = val;
        }
      }
    }
    toolCalls.push({ name, args });
  }
  return toolCalls;
}

export function parseToolCall(response: string): ToolCall | null {
  const calls = parseToolCalls(response);
  return calls.length > 0 ? calls[0] : null;
}

export interface SymbolData {
  filepath: string;
  symbol: string;
  definition: string | null;
  relations: { name: string }[];
}

export function serializeMcpContext(
  data: SymbolData[],
  options: { includeRelations: boolean; truncateDefinitions: boolean; maxDefinitionLines?: number }
): string {
  const maxLines = options.maxDefinitionLines ?? 15;
  let text = "";
  for (const item of data) {
    text += `### File: ${item.filepath}\n`;
    text += `#### Symbol: ${item.symbol}\n`;
    if (item.definition) {
      let def = item.definition;
      if (options.truncateDefinitions) {
        def = pruneCodeSnippet(def, maxLines);
      }
      text += `**Definition:**\n\`\`\`\n${def}\n\`\`\`\n`;
    }
    if (options.includeRelations && item.relations.length > 0) {
      text += `**Codebase References/Callers:**\n`;
      for (const rel of item.relations) {
        text += `- ${rel.name}\n`;
      }
    }
    text += `\n`;
  }
  return text.trim();
}

/**
 * Quote-aware and escape-aware command tokenizer. Splits a command string into [executable, ...args]
 * while respecting single/double quotes and backslash escapes — e.g. `echo "hello \"world\""` → `["echo", "hello \"world\""]`.
 * This is necessary because spawnSync(shell: false) requires a proper argv array.
 */
export function tokenizeCommand(cmd: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inQuote: string | null = null;
  let escaped = false;

  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];

    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }

    if (ch === "\\") {
      escaped = true;
      continue;
    }

    if (inQuote) {
      if (ch === inQuote) {
        inQuote = null; // close quote
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      inQuote = ch; // open quote
    } else if (ch === " " || ch === "\t") {
      if (current) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }

  if (current) tokens.push(current);
  return tokens;
}

export async function executeAgentTool(mcp: McpClientHelper, tool: ToolCall, timeout: number = 30000): Promise<string> {
  if (tool.name === "read_file") {
    const file = tool.args.file || tool.args.filePath || tool.args.file_path;
    if (!file) return "Error: 'file' parameter is required for read_file.";
    const startRaw = tool.args.start || tool.args.startLine || tool.args.start_line || 1;
    const endRaw = tool.args.end || tool.args.endLine || tool.args.end_line || 100;
    if (!/^\d+$/.test(String(startRaw)) || !/^\d+$/.test(String(endRaw))) {
      return `Error: Invalid line range (start=${startRaw}, end=${endRaw}). Both must be positive integers.`;
    }
    const start = Number(startRaw);
    const end = Number(endRaw);
    if (start < 1 || end < start) {
      return `Error: Invalid line range (start=${startRaw}, end=${endRaw}). Both must be positive integers with start <= end.`;
    }
    return readFileLines(String(file), start, end);
  }

  if (tool.name === "run_terminal_command") {
    const command = tool.args.command || tool.args.cmd;
    if (!command) return "Error: 'command' parameter is required for run_terminal_command.";
    
    const cmdStr = String(command).trim();

    // 1. Defense-in-depth: Block shell metacharacters (spawnSync shell:false already prevents interpretation)
    const dangerousPatterns = /[|;&$`\(\)<>{}\n]/;
    if (dangerousPatterns.test(cmdStr)) {
      return "Security Error: Command contains forbidden shell metacharacters (| ; & $ ` ( ) < > { } \\n) to prevent command injection.";
    }

    // 2. Tokenize command string with quote-aware splitting
    const tokens = tokenizeCommand(cmdStr);
    if (tokens.length === 0) return "Error: Empty command.";
    const executable = tokens[0];
    const args = tokens.slice(1);

    // 3. Defense-in-depth: Block execution of dangerous binaries
    const blockedBinaries = /^(curl|wget|bash|sh|zsh|eval|sudo|chmod|nc|netcat|python|python3|perl|ruby|php|scp|rsync|git)$/i;
    const executableName = path.basename(executable);
    if (blockedBinaries.test(executableName)) {
      return `Security Error: Command executable '${executable}' is blocked for security reasons.`;
    }

    // 4. Defense-in-depth: Block inline Node.js script execution
    if (executable.toLowerCase() === "node" && args.some(a => /^-(e|p|-eval|-print)$/i.test(a))) {
      return "Security Error: Executing inline Node.js scripts via eval/print flags is blocked for security reasons.";
    }

    console.log(pc.yellow(`[Agent] Executing terminal command: ${cmdStr}`));
    try {
      const { spawnSync } = await import("child_process");
      const result = spawnSync(executable, args, {
        timeout,
        maxBuffer: 10 * 1024 * 1024,
        encoding: "utf-8",
        cwd: process.cwd(),
        shell: false
      });
      const rawOutput = result.status !== 0 
        ? `Command failed. Exit code: ${result.status}\nOutput/Error:\n${result.stdout || ""}\n${result.stderr || ""}`
        : `Command executed successfully. Output:\n${result.stdout || ""}`;
      
      if (result.error) {
        return `Command failed. Error: ${result.error.message}\nOutput/Error:\n${result.stdout || ""}\n${result.stderr || ""}`;
      }
      return pruneTerminalOutput(rawOutput);
    } catch (error: any) {
      return `Command failed. Error: ${error.message}`;
    }
  }
  
  if (!ALLOWED_MCP_TOOLS.has(tool.name)) {
    return `Security Error: Tool '${tool.name}' is not allowed. Only 'read_file', 'get_code_snippet', 'trace_path', and 'search_code' are permitted.`;
  }

  // Parameter guard: intercept file paths passed to symbol-based tools.
  // Note: Rejects only `.ts`/`.js` extensions and path separators; dotted qualified names (e.g. Module.SubClass.method) are permitted.
  // search_code is intentionally excluded — its query parameter legitimately accepts
  // arbitrary strings including file paths, code snippets, and multi-word search terms.
  if (tool.name === "get_code_snippet" || tool.name === "trace_path") {
    const symbol = tool.args.qualified_name || tool.args.symbol || tool.args.name;
    if (typeof symbol === "string" && (symbol.endsWith(".ts") || symbol.endsWith(".js") || symbol.includes("/") || symbol.includes("\\"))) {
      return `Error: '${tool.name}' expects a symbol name (e.g. 'McpClientHelper', 'runReview'), not a file path ('${symbol}'). To inspect file contents, please use the 'read_file' tool with 'file', 'start_line', and 'end_line' parameters instead.`;
    }
  }
  
  // Track timeout handle to prevent timer leak when the tool call resolves before timeout
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      mcp.callTool(tool.name, tool.args),
      new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => reject(new Error("Tool call timeout")), timeout);
      })
    ]);
    return JSON.stringify(response.content ?? response, null, 2);
  } catch (error: any) {
    if (error.message === "Tool call timeout") {
      return `Error executing MCP tool '${tool.name}': Timeout of ${timeout}ms exceeded`;
    }
    return `Error executing MCP tool '${tool.name}': ${error.message}`;
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
  }
}

export async function runReview(options: {
  targetBranch: string;
  model: string;
  onlyStaged: boolean;
  contextSize?: number;
  maxReviewerTurns?: number;
  maxCriticTurns?: number;
  timeout?: number;
  onToken: (token: string) => void;
}): Promise<string> {
  if (options.maxReviewerTurns !== undefined && options.maxReviewerTurns < 1) {
    throw new Error("maxReviewerTurns must be >= 1");
  }
  if (options.maxCriticTurns !== undefined && options.maxCriticTurns < 1) {
    throw new Error("maxCriticTurns must be >= 1");
  }
  if (options.timeout !== undefined && options.timeout <= 0) {
    throw new Error("timeout must be a positive integer");
  }
  if (options.contextSize !== undefined && (options.contextSize <= 0 || options.contextSize > 262144)) {
    throw new Error("contextSize must be between 1 and 262144");
  }

  const projectPath = process.cwd();
  const timeout = options.timeout ?? 30000;
  
  console.log(`[Reviewer] Reading git changes (target: ${options.targetBranch}, staged only: ${options.onlyStaged})...`);
  const changes = getGitDiff(options.targetBranch, options.onlyStaged);
  
  if (changes.length === 0) {
    return "No changes found to review.";
  }

  console.log(`[Reviewer] Found ${changes.length} changed file(s).`);

  const contextSize = options.contextSize ?? 131072;
  const limit = Math.floor(contextSize * 0.75); // 75% safety threshold to compensate for estimation variance
  const maxChars = Math.floor(limit * 3.0); // Conservative estimate: 1 token ≈ 3 characters. A floor of 3.0-3.5 balances context window usage against overflow risks.

  // Resolve LLM model early to use for symbol extraction
  console.log(`[Reviewer] Selecting best available Ollama model...`);
  const resolvedModelName = await getBestAvailableModel(options.model);

  // Build the review prompt parts
  let diffPart = `# Git Changes (Diff)\n\n`;
  for (const file of changes) {
    diffPart += `## File: ${file.filepath}\n<diff>\n${file.diff}\n</diff>\n\n`;
  }

  // Initialize and connect MCP
  const mcp = new McpClientHelper(projectPath);
  
  try {
    await mcp.connect();
    await mcp.indexRepository();

    // Determine if Graph-Aware Batching is needed based on file count or prompt size threshold
    const totalDiffChars = changes.reduce((acc, f) => acc + f.diff.length, 0);
    const targetClusterBudget = Math.floor(maxChars * 0.5);

    if (changes.length > 10 || totalDiffChars > targetClusterBudget) {
      console.log(pc.cyan(`\n[Reviewer] Large codebase/PR detected (${changes.length} files, ${totalDiffChars} diff chars).`));
      console.log(pc.cyan(`[Reviewer] Initiating Graph-Aware (Semantic) Batching via Knowledge Graph...`));

      const clusters = await clusterChangedFiles(changes, mcp, targetClusterBudget);

      if (clusters.length > 1) {
        const clusterDraftReports: string[] = [];

        for (let idx = 0; idx < clusters.length; idx++) {
          const cluster = clusters[idx];
          console.log(pc.cyan(`\n======================================================`));
          console.log(pc.cyan(` 📦 Reviewing Cluster [${idx + 1}/${clusters.length}]: ${cluster.name}`));
          console.log(pc.cyan(`    Files (${cluster.files.length}): ${cluster.files.map(f => path.basename(f.filepath)).join(", ")}`));
          console.log(pc.cyan(`======================================================\n`));

          // Build diff part for this cluster
          let clusterDiffPart = `# Git Changes (${cluster.name})\n\n`;
          for (const file of cluster.files) {
            clusterDiffPart += `## File: ${file.filepath}\n<diff>\n${file.diff}\n</diff>\n\n`;
          }

          // Resolve symbol context for cluster files
          const clusterSymbolDataList: SymbolData[] = [];
          for (const file of cluster.files) {
            const symbols = extractSymbolsFromDiffHeaders(file.diff);
            if (symbols.length === 0) continue;

            const results = await pool(symbols, 5, async (symbol) => {
              try {
                const context = await mcp.getSymbolContext(symbol);
                return { symbol, context };
              } catch (e) {
                return { symbol, context: null };
              }
            });

            for (const { symbol, context } of results) {
              if (context) {
                clusterSymbolDataList.push({
                  filepath: file.filepath,
                  symbol,
                  definition: context.definition || null,
                  relations: context.relations
                });
              }
            }
          }

          const clusterBudget = maxChars - clusterDiffPart.length;
          let clusterMcpText = "";
          if (clusterSymbolDataList.length > 0) {
            clusterMcpText = serializeMcpContext(clusterSymbolDataList, {
              includeRelations: true,
              truncateDefinitions: false,
              maxDefinitionLines: 15
            });
            if (clusterMcpText.length > clusterBudget) {
              clusterMcpText = serializeMcpContext(clusterSymbolDataList, {
                includeRelations: false,
                truncateDefinitions: true,
                maxDefinitionLines: 10
              });
            }
          }

          let clusterMcpPart = "";
          if (clusterMcpText) {
            clusterMcpPart += `# Codebase Context (${cluster.name})\n\n${clusterMcpText}\n\n`;
          } else {
            clusterMcpPart += `# Codebase Context (${cluster.name})\n\n(No semantic graph references found in database.)\n\n`;
          }

          const clusterReport = await executeMultiPassReview({
            diffPart: clusterDiffPart,
            mcpPart: clusterMcpPart,
            modelName: resolvedModelName,
            contextSize,
            mcp,
            timeout,
            onToken: options.onToken
          });

          clusterDraftReports.push(`## 📦 ${cluster.name} Review Report\n\n${clusterReport}`);
        }

        console.log(pc.green(`\n✔ Graph-Aware Batching completed for all ${clusters.length} clusters!`));
        return clusterDraftReports.join("\n\n---\n\n");
      }
    }

    // Standard Single-Batch Review Flow for small changes
    const symbolDataList: SymbolData[] = [];
    console.log(`[Reviewer] Resolving codebase context via MCP...`);
    for (const file of changes) {
      const symbols = extractSymbolsFromDiffHeaders(file.diff);
      if (symbols.length === 0) continue;

      const estimatedLength = diffPart.length + symbolDataList.length * 400;
      if (estimatedLength > maxChars) {
        console.warn(pc.yellow(`[Reviewer] Warning: Estimated prompt size exceeds budget. Stopping graph queries early.`));
        break;
      }

      const results = await pool(symbols, 5, async (symbol) => {
        try {
          const context = await mcp.getSymbolContext(symbol);
          return { symbol, context };
        } catch (e) {
          return { symbol, context: null };
        }
      });
      
      for (const { symbol, context } of results) {
        if (context) {
          symbolDataList.push({
            filepath: file.filepath,
            symbol,
            definition: context.definition || null,
            relations: context.relations
          });
        }
      }
    }

    // Progressive Context Pruning based on target budget
    const budget = maxChars - diffPart.length;
    let mcpContextText = "";
    
    if (symbolDataList.length > 0) {
      let serialized = serializeMcpContext(symbolDataList, { includeRelations: true, truncateDefinitions: false });
      
      if (serialized.length > budget) {
        console.warn(pc.yellow(`[Reviewer] Warning: Full MCP context size (${serialized.length} chars) exceeds budget (${budget} chars). Pruning relations (Level 1)...`));
        serialized = serializeMcpContext(symbolDataList, { includeRelations: false, truncateDefinitions: false });
      }
      
      if (serialized.length > budget) {
        console.warn(pc.yellow(`[Reviewer] Warning: MCP context size (${serialized.length} chars) still exceeds budget. Truncating definitions to signatures (Level 2)...`));
        serialized = serializeMcpContext(symbolDataList, { includeRelations: false, truncateDefinitions: true });
      }
      
      if (serialized.length > budget) {
        console.warn(pc.yellow(`[Reviewer] Warning: MCP context size (${serialized.length} chars) still exceeds budget. Dropping symbols progressively (Level 3)...`));
        const prunedList = [...symbolDataList];
        while (prunedList.length > 0 && serialized.length > budget) {
          prunedList.pop();
          serialized = serializeMcpContext(prunedList, { includeRelations: false, truncateDefinitions: true });
        }
        if (prunedList.length > 0) {
          serialized += `\n... [MCP Context Truncated due to Context Limit] ...\n`;
        }
      }
      
      mcpContextText = serialized;
    }

    let mcpPart = "";
    if (mcpContextText) {
      mcpPart += `# Codebase Context (Graph References)\n\n`;
      mcpPart += `Use the following structural references from the codebase to verify if this diff breaks any downstream calls or mismatches parameter types:\n\n`;
      mcpPart += mcpContextText;
    } else {
      mcpPart += `# Codebase Context\n\n(No semantic graph references found in database. Rely on diff only.)\n`;
    }

    if (diffPart.length > maxChars) {
      console.warn(pc.red(`[Reviewer] Error: Git diff alone (${diffPart.length} chars) exceeds allowed context size.`));
      throw new Error(`Git diff size exceeds the allowed prompt token limit. Please run review on smaller changes or increase context size.`);
    }

    return await executeMultiPassReview({
      diffPart,
      mcpPart,
      modelName: resolvedModelName,
      contextSize,
      mcp,
      timeout,
      onToken: options.onToken
    });
  } catch (error: any) {
    console.warn(`[Reviewer] MCP query or execution warning: ${error.message}`);
    throw error;
  } finally {
    await mcp.close();
  }
}

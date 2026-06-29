import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import * as path from "path";

export interface SymbolRelation {
  name: string;
  type: string; // 'caller' or 'callee' or 'definition'
  filepath?: string;
  snippet?: string;
}

export interface SymbolContext {
  symbolName: string;
  definition?: string;
  relations: SymbolRelation[];
}

export class McpClientHelper {
  private client: Client;
  private transport: StdioClientTransport;
  private projectPath: string;
  private projectName: string;
  private isConnected: boolean = false;

  constructor(projectPath: string) {
    this.projectPath = path.resolve(projectPath);
    this.projectName = path.basename(this.projectPath);

    this.client = new Client({
      name: "local-code-reviewer-client",
      version: "1.0.0"
    }, {
      capabilities: {}
    });

    this.transport = new StdioClientTransport({
      command: "codebase-memory-mcp",
      args: ["server"]
    });
  }

  async connect() {
    if (this.isConnected) return;
    try {
      await this.client.connect(this.transport);
      this.isConnected = true;
    } catch (error: any) {
      if (error.code === "ENOENT" || (error.message && error.message.includes("ENOENT"))) {
        throw new Error("MCP sunucusu 'codebase-memory-mcp' sisteminizde bulunamadı. Lütfen sunucuyu global kurduğunuzdan emin olun (npm install -g codebase-memory-mcp) veya PATH değişkenini kontrol edin.");
      }
      throw new Error(`MCP sunucusuna bağlanırken hata oluştu: ${error.message}`);
    }
  }

  async close() {
    if (!this.isConnected) return;
    try {
      await this.client.close();
    } catch (e) {
      // Ignore close errors
    }
    this.isConnected = false;
  }

  async indexRepository() {
    await this.connect();
    console.log(`[MCP] Indexing repository at ${this.projectPath}...`);
    const response = await this.client.callTool({
      name: "index_repository",
      arguments: {
        project: this.projectName,
        path: this.projectPath
      }
    });
    return response;
  }

  /**
   * Resolves references and definitions for a specific symbol name using codebase-memory-mcp tools.
   */
  async getSymbolContext(symbolName: string): Promise<SymbolContext | null> {
    await this.connect();

    try {
      const context: SymbolContext = {
        symbolName,
        relations: []
      };

      // 1. Try to fetch the code snippet for this symbol (definition)
      try {
        const snippetResult = await this.client.callTool({
          name: "get_code_snippet",
          arguments: {
            project: this.projectName,
            qualified_name: symbolName
          }
        });
        
        if (snippetResult.content && Array.isArray(snippetResult.content)) {
          const textContent = snippetResult.content.map(c => c.type === "text" ? c.text : "").join("\n");
          if (textContent && !textContent.includes("not found")) {
            context.definition = textContent;
          }
        }
      } catch (e: any) {
        console.warn(`[MCP] Warning: Failed to fetch code snippet for symbol '${symbolName}': ${e.message}`);
      }

      // 2. Trace callers (what calls this symbol)
      try {
        const traceResult = await this.client.callTool({
          name: "trace_path",
          arguments: {
            project: this.projectName,
            function_name: symbolName,
            mode: "calls"
          }
        });

        if (traceResult.content && Array.isArray(traceResult.content)) {
          const traceText = traceResult.content.map(c => c.type === "text" ? c.text : "").join("\n").trim();
          if (traceText) {
            let matchedCount = 0;
            
            // Try structured JSON parsing first in case the MCP server outputs JSON
            if (traceText.startsWith("[") || traceText.startsWith("{")) {
              try {
                const parsed = JSON.parse(traceText);
                const items = Array.isArray(parsed) ? parsed : [parsed];
                for (const item of items) {
                  const caller = item.caller || item.caller_name || item.from;
                  const callee = item.callee || item.callee_name || item.to;
                  if (caller && callee) {
                    matchedCount++;
                    context.relations.push({
                      name: `${caller} calls ${callee}`,
                      type: "caller"
                    });
                  }
                }
              } catch (jsonErr) {
                // Ignore and fall back to regex line-by-line parsing
              }
            }
            
            // Line-by-line regex parsing fallback
            if (matchedCount === 0) {
              const lines = traceText.split("\n");
              for (const line of lines) {
                // Match pattern like: callee_name <- caller_name (supports paths, line numbers, etc.)
                const match = line.match(/^([a-zA-Z0-9_/.:-]+)\s*<-\s*([a-zA-Z0-9_/.:-]+)/);
                if (match) {
                  matchedCount++;
                  context.relations.push({
                    name: `${match[2]} calls ${match[1]}`,
                    type: "caller"
                  });
                }
              }
              if (matchedCount === 0 && traceText.includes("<-")) {
                console.warn(`[MCP] Warning: Trace output found but regex failed to parse any caller relations for symbol '${symbolName}'. This might indicate an MCP output format change.`);
              }
            }
          }
        }
      } catch (e: any) {
        console.warn(`[MCP] Warning: Failed to trace path for symbol '${symbolName}': ${e.message}`);
      }

      return context;
    } catch (error) {
      console.warn(`[MCP] Failed to fetch context for symbol ${symbolName}:`, error);
      return null;
    }
  }
}

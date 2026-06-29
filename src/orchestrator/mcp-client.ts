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
    await this.client.connect(this.transport);
    this.isConnected = true;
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
      } catch (e) {
        // Snippet fetch might fail if qualified name isn't fully matched, ignore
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
          const traceText = traceResult.content.map(c => c.type === "text" ? c.text : "").join("\n");
          
          // Parse the trace output (codebase-memory-mcp trace path returns a list/graph representation in text)
          const lines = traceText.split("\n");
          for (const line of lines) {
            // Find references to other functions/files
            if (line.includes("<-") || line.includes("calls")) {
              context.relations.push({
                name: line.trim(),
                type: "caller"
              });
            }
          }
        }
      } catch (e) {
        // Trace might fail or return empty, ignore
      }

      return context;
    } catch (error) {
      console.warn(`[MCP] Failed to fetch context for symbol ${symbolName}:`, error);
      return null;
    }
  }
}

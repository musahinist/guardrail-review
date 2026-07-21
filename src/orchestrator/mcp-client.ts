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
        throw new Error("MCP server 'codebase-memory-mcp' was not found on your system. Please make sure codebase-memory-mcp is installed globally (npm install -g codebase-memory-mcp) or check your PATH environment variable.");
      }
      throw new Error(`Failed to connect to MCP server: ${error.message}`);
    }
  }

  async close() {
    if (!this.isConnected) return;
    try {
      await this.client.close();
    } catch (e: any) {
      console.debug(`[MCP] Non-critical close error: ${e.message}`);
    }
    this.isConnected = false;
  }

  async indexRepository() {
    console.log(`[MCP] Indexing repository at ${this.projectPath}...`);
    // Use the callTool helper for consistent project injection and auto-connect
    const response = await this.callTool("index_repository", {
      // Renamed to match MCP server v2 tool schema (codebase-memory-mcp)
      repo_path: this.projectPath
    });

    try {
      if (response && response.content && Array.isArray(response.content)) {
        const text = response.content.map((c: any) => c.type === "text" ? c.text : "").join("\n").trim();
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]);
          if (parsed && parsed.project) {
            this.projectName = parsed.project;
            console.log(`[MCP] Resolved project name to: '${this.projectName}'`);
          }
        }
      }
    } catch (e: any) {
      console.warn(`[MCP] Warning: Failed to parse indexer response for project name: ${e.message}`);
    }

    return response;
  }

  /**
   * Executes any codebase-memory-mcp tool dynamically, injecting project name arguments automatically.
   */
  async callTool(name: string, args: any): Promise<any> {
    await this.connect();

    // Skip project name checks for listing projects or other global tools
    if (name !== "list_projects" && name !== "delete_project" && !this.projectName) {
      throw new Error("MCP Project name is not resolved yet. Call indexRepository() first.");
    }

    const enrichedArgs = args && typeof args === "object" && ("project" in args) && args.project
      ? { ...args }
      : { project: this.projectName, ...args };

    return await this.client.callTool({
      name,
      arguments: enrichedArgs
    });
  }

  /**
   * Executes a search_graph query using pattern matching.
   */
  async searchGraph(pattern: string): Promise<any> {
    try {
      return await this.callTool("search_graph", { name_pattern: pattern });
    } catch (e: any) {
      console.warn(`[MCP] Warning: searchGraph failed for pattern '${pattern}': ${e.message}`);
      return null;
    }
  }

  /**
   * Traces paths using trace_path tool (inbound or outbound).
   */
  async tracePath(functionName: string, direction: "inbound" | "outbound" = "inbound"): Promise<any> {
    try {
      return await this.callTool("trace_path", {
        function_name: functionName,
        direction,
        mode: "calls"
      });
    } catch (e: any) {
      console.warn(`[MCP] Warning: tracePath failed for '${functionName}' (${direction}): ${e.message}`);
      return null;
    }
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
        const snippetResult = await this.callTool("get_code_snippet", {
          qualified_name: symbolName
        });
        
        if (snippetResult && snippetResult.content && Array.isArray(snippetResult.content)) {
          const textContent = snippetResult.content.map((c: any) => c.type === "text" ? c.text : "").join("\n");
          if (textContent && !textContent.includes("not found")) {
            context.definition = textContent;
          }
        }
      } catch (e: any) {
        console.warn(`[MCP] Warning: Failed to fetch code snippet for symbol '${symbolName}': ${e.message}`);
      }

      // 2. Trace callers (inbound: who calls this symbol) and callees (outbound: what this calls)
      const directions: Array<"inbound" | "outbound"> = ["inbound", "outbound"];
      for (const dir of directions) {
        try {
          const traceResult = await this.tracePath(symbolName, dir);
          if (traceResult && traceResult.content && Array.isArray(traceResult.content)) {
            const traceText = traceResult.content.map((c: any) => c.type === "text" ? c.text : "").join("\n").trim();
            if (traceText) {
              const lines = traceText.split("\n");
              for (const line of lines) {
                const match = line.match(/^([a-zA-Z0-9_/.:-]+)\s*<-\s*([a-zA-Z0-9_/.:-]+)/);
                if (match) {
                  context.relations.push({
                    name: dir === "inbound" ? `${match[2]} calls ${match[1]}` : `${match[1]} calls ${match[2]}`,
                    type: dir === "inbound" ? "caller" : "callee"
                  });
                }
              }
            }
          }
        } catch (e: any) {
          console.warn(`[MCP] Warning: Failed to trace path (${dir}) for symbol '${symbolName}': ${e.message}`);
        }
      }

      // 3. Search graph for related components/types
      try {
        const searchResult = await this.searchGraph(`.*${symbolName}.*`);
        if (searchResult && searchResult.content && Array.isArray(searchResult.content)) {
          const searchText = searchResult.content.map((c: any) => c.type === "text" ? c.text : "").join("\n").trim();
          if (searchText && !searchText.includes("No matching")) {
            const lines = searchText.split("\n").slice(0, 5);
            for (const line of lines) {
              if (line.trim()) {
                context.relations.push({
                  name: `Related node: ${line.trim()}`,
                  type: "definition"
                });
              }
            }
          }
        }
      } catch (e: any) {
        // search_graph optional fallback
      }

      return context;
    } catch (error) {
      console.warn(`[MCP] Failed to fetch context for symbol ${symbolName}:`, error);
      return null;
    }
  }
}

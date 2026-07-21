import * as path from "path";
import pc from "picocolors";
import { ChangedFile } from "./git.js";
import { McpClientHelper } from "./mcp-client.js";
import { extractSymbolsFromDiffHeaders } from "./reviewer.js";

export interface FileCluster {
  id: string;
  name: string;
  files: ChangedFile[];
  totalChars: number;
}

/**
 * Fast multi-language static import & dependency reference parser.
 * Extracts imported relative paths and module names from TS/JS, Python, Go, Java, and Rust source code.
 */
export function parseLocalImports(filepath: string, fileContent: string): string[] {
  if (!fileContent || typeof fileContent !== "string") return [];
  const dir = path.dirname(filepath);
  const importedPaths = new Set<string>();
  const ext = path.extname(filepath).toLowerCase();

  const lines = fileContent.split("\n");

  for (const line of lines) {
    const trimmed = line.trim();

    // TS/JS: import ... from './foo' or require('./foo')
    if (ext === ".ts" || ext === ".js" || ext === ".tsx" || ext === ".jsx" || ext === ".mjs" || ext === ".cjs") {
      const matchImport = trimmed.match(/(?:import|export)\s+.*?from\s+['"](.*?)['"]/);
      const matchRequire = trimmed.match(/require\(['"](.*?)['"]\)/);
      const target = matchImport ? matchImport[1] : (matchRequire ? matchRequire[1] : null);
      if (target && (target.startsWith(".") || target.startsWith("/"))) {
        const resolved = path.normalize(path.join(dir, target));
        importedPaths.add(resolved);
      }
    }

    // Python: from .foo import bar OR import foo
    if (ext === ".py") {
      const matchFrom = trimmed.match(/^from\s+(\.?\w+(?:\.\w+)*)\s+import/);
      const matchImport = trimmed.match(/^import\s+(\w+(?:\.\w+)*)/);
      const mod = matchFrom ? matchFrom[1] : (matchImport ? matchImport[1] : null);
      if (mod) {
        const pyPath = mod.replace(/\./g, "/") + ".py";
        importedPaths.add(pyPath);
      }
    }

    // Go: import "pkg/foo" or multi-line import (...) blocks
    if (ext === ".go") {
      const matchSingleGo = trimmed.match(/^import\s+["'](.*?)["']/);
      const matchBlockGo = trimmed.match(/^["'](.*?)["']/);
      const target = matchSingleGo ? matchSingleGo[1] : (matchBlockGo ? matchBlockGo[1] : null);
      if (target && !target.includes(" ") && target !== "(" && target !== ")") {
        importedPaths.add(target);
      }
    }

    // Rust: use crate::foo::bar; or mod foo;
    if (ext === ".rs") {
      const matchMod = trimmed.match(/^(?:pub\s+)?mod\s+([a-zA-Z0-9_]+);/);
      if (matchMod && matchMod[1]) {
        importedPaths.add(`${matchMod[1]}.rs`);
      }
    }
  }

  return Array.from(importedPaths);
}

/**
 * Checks if fileA references fileB either via direct import path or relative base path.
 */
export function isPathDependent(fileA: string, fileB: string, importsA: string[]): boolean {
  const normA = path.normalize(fileA);
  const normB = path.normalize(fileB);
  
  const baseB = path.basename(normB, path.extname(normB));
  const dirB = path.dirname(normB);

  for (const imp of importsA) {
    const normImp = path.normalize(imp);
    if (normImp === normB) return true;
    if (normImp.endsWith(normB) || normB.endsWith(normImp)) return true;
    if (normImp.includes(baseB) && (dirB === "." || normImp.includes(dirB))) return true;
  }
  return false;
}

/**
 * Partitions a list of changed files into semantically-cohesive module clusters using:
 * 1. codebase-memory-mcp symbol call graph edges (trace_path / callers & callees)
 * 2. Static multi-language import dependency resolution
 * 3. Character prompt budget constraints
 */
export async function clusterChangedFiles(
  files: ChangedFile[],
  mcp: McpClientHelper | null,
  maxClusterChars: number = 45000
): Promise<FileCluster[]> {
  if (!files || files.length === 0) return [];
  if (files.length === 1) {
    return [{
      id: "cluster-1",
      name: `Module: ${path.dirname(files[0].filepath)}`,
      files,
      totalChars: files[0].diff.length
    }];
  }

  const fileCount = files.length;
  const adjacencyMatrix: number[][] = Array.from({ length: fileCount }, () => new Array(fileCount).fill(0));

  // 1. Build local import dependency weights
  const fileImports: string[][] = files.map(f => parseLocalImports(f.filepath, f.diff));

  for (let i = 0; i < fileCount; i++) {
    for (let j = 0; j < fileCount; j++) {
      if (i === j) continue;
      if (isPathDependent(files[i].filepath, files[j].filepath, fileImports[i])) {
        adjacencyMatrix[i][j] += 3; // Direct import weight
        adjacencyMatrix[j][i] += 3;
      }
      // Directory proximity bonus
      if (path.dirname(files[i].filepath) === path.dirname(files[j].filepath)) {
        adjacencyMatrix[i][j] += 1;
        adjacencyMatrix[j][i] += 1;
      }
    }
  }

  // 2. Enrich adjacency matrix via MCP symbol graph query if MCP is connected
  if (mcp) {
    try {
      console.log(`[Cluster] Enriching dependency graph via codebase-memory-mcp...`);
      for (let i = 0; i < fileCount; i++) {
        const file = files[i];
        const symbols = extractSymbolsFromDiffHeaders(file.diff);
        if (symbols.length === 0) continue;

        for (const sym of symbols.slice(0, 5)) { // Query top 5 symbols per file
          try {
            const context = await mcp.getSymbolContext(sym);
            if (context && context.relations && context.relations.length > 0) {
              for (const rel of context.relations) {
                for (let j = 0; j < fileCount; j++) {
                  if (i === j) continue;
                  const targetBase = path.basename(files[j].filepath, path.extname(files[j].filepath));
                  if (rel.name.includes(targetBase) || rel.name.includes(files[j].filepath)) {
                    adjacencyMatrix[i][j] += 5; // Knowledge graph call weight
                    adjacencyMatrix[j][i] += 5;
                  }
                }
              }
            }
          } catch (e) {
            // Non-critical query error — proceed with existing weights
          }
        }
      }
    } catch (e: any) {
      console.warn(pc.yellow(`[Cluster] MCP graph enrichment warning: ${e.message}`));
    }
  }

  // 3. Greedy Connected Components Clustering under maxClusterChars budget
  const visited = new Set<number>();
  const clusters: FileCluster[] = [];
  let clusterIdCounter = 1;

  for (let i = 0; i < fileCount; i++) {
    if (visited.has(i)) continue;

    const clusterFileIndices: number[] = [i];
    visited.add(i);
    let currentChars = files[i].diff.length;

    // Queue for BFS traversal over strongly connected neighbors
    const queue: number[] = [i];

    while (queue.length > 0) {
      const current = queue.shift()!;

      // Find unvisited neighbors sorted by weight descending
      const neighbors: { index: number; weight: number }[] = [];
      for (let j = 0; j < fileCount; j++) {
        if (!visited.has(j) && adjacencyMatrix[current][j] > 0) {
          neighbors.push({ index: j, weight: adjacencyMatrix[current][j] });
        }
      }
      neighbors.sort((a, b) => b.weight - a.weight);

      for (const neighbor of neighbors) {
        const fileLen = files[neighbor.index].diff.length;
        if (currentChars + fileLen <= maxClusterChars) {
          visited.add(neighbor.index);
          clusterFileIndices.push(neighbor.index);
          queue.push(neighbor.index);
          currentChars += fileLen;
        }
      }
    }

    const clusterFiles = clusterFileIndices.map(idx => files[idx]);
    const commonDir = deriveClusterName(clusterFiles);

    clusters.push({
      id: `cluster-${clusterIdCounter++}`,
      name: commonDir,
      files: clusterFiles,
      totalChars: currentChars
    });
  }

  console.log(pc.green(`[Cluster] Graph-Aware Batching: Partitioned ${files.length} file(s) into ${clusters.length} semantically-cohesive cluster(s).`));
  for (const cl of clusters) {
    console.log(pc.dim(`  ├─ ${cl.name} (${cl.files.length} files, ${cl.totalChars} chars): ${cl.files.map(f => path.basename(f.filepath)).join(", ")}`));
  }

  return clusters;
}

/**
 * Derives a human-readable name for a cluster based on common path prefix or dominant directory.
 */
function deriveClusterName(files: ChangedFile[]): string {
  if (files.length === 0) return "Empty Module";
  if (files.length === 1) return `Module: ${path.dirname(files[0].filepath)}`;

  const dirs = files.map(f => path.dirname(f.filepath));
  const firstDir = dirs[0];
  const allSame = dirs.every(d => d === firstDir);

  if (allSame) {
    return `Module: ${firstDir}`;
  }

  // Find longest common directory prefix
  const parts = firstDir.split(path.sep);
  let common = "";
  for (let i = 0; i < parts.length; i++) {
    const candidate = parts.slice(0, i + 1).join(path.sep);
    if (dirs.every(d => d.startsWith(candidate))) {
      common = candidate;
    } else {
      break;
    }
  }

  return common ? `Module Group: ${common}` : `Cross-Module Cluster (${files.length} files)`;
}

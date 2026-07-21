import { describe, it, expect } from "vitest";
import { parseLocalImports, isPathDependent, clusterChangedFiles } from "./cluster.js";
import { ChangedFile } from "./git.js";

describe("Graph-Aware Semantic Clustering (cluster.ts)", () => {
  describe("parseLocalImports", () => {
    it("should parse relative TypeScript imports", () => {
      const code = `
        import { McpClientHelper } from "./mcp-client.js";
        import { runReview } from "../orchestrator/reviewer.js";
        const express = require("express");
      `;
      const imports = parseLocalImports("src/cli.ts", code);
      expect(imports.some(i => i.includes("mcp-client.js"))).toBe(true);
      expect(imports.some(i => i.includes("reviewer.js"))).toBe(true);
      // Non-relative "express" should be excluded
      expect(imports.some(i => i === "express")).toBe(false);
    });

    it("should parse Python module imports", () => {
      const pyCode = `
        from .utils import helper
        import db_model
      `;
      const imports = parseLocalImports("app/main.py", pyCode);
      expect(imports.some(i => i.includes("utils.py"))).toBe(true);
      expect(imports.some(i => i.includes("db_model.py"))).toBe(true);
    });

    it("should parse Go imports", () => {
      const goCode = `
        package main
        import (
          "fmt"
          "github.com/my/project/pkg/auth"
        )
      `;
      const imports = parseLocalImports("main.go", goCode);
      expect(imports).toContain("github.com/my/project/pkg/auth");
    });
  });

  describe("isPathDependent", () => {
    it("should detect path matching between importing file and target file", () => {
      const fileA = "src/cli.ts";
      const fileB = "src/mcp-client.ts";
      const importsA = parseLocalImports(fileA, 'import { McpClientHelper } from "./mcp-client.js";');

      expect(isPathDependent(fileA, fileB, importsA)).toBe(true);
    });

    it("should return false for unrelated files", () => {
      const fileA = "src/cli.ts";
      const fileB = "src/utils/math.ts";
      const importsA = parseLocalImports(fileA, 'import { McpClientHelper } from "./mcp-client.js";');

      expect(isPathDependent(fileA, fileB, importsA)).toBe(false);
    });
  });

  describe("clusterChangedFiles", () => {
    it("should group importing files into the same cluster", async () => {
      const files: ChangedFile[] = [
        {
          filepath: "src/orchestrator/reviewer.ts",
          diff: 'import { executeMultiPassReview } from "./passes.js";\nimport { McpClientHelper } from "./mcp-client.js";\n// diff text',
          addedLines: [1, 2]
        },
        {
          filepath: "src/orchestrator/passes.ts",
          diff: 'import { validateDoDCompliance } from "./dod-engine.js";\n// passes diff',
          addedLines: [1]
        },
        {
          filepath: "src/utils/unrelated.ts",
          diff: "export function helper() { return true; }",
          addedLines: [1]
        }
      ];

      const clusters = await clusterChangedFiles(files, null, 100000);
      expect(clusters.length).toBeGreaterThan(0);

      // reviewer.ts and passes.ts should land in the same cluster because reviewer imports passes
      const reviewerCluster = clusters.find(c => c.files.some(f => f.filepath.includes("reviewer.ts")));
      expect(reviewerCluster).toBeDefined();
      expect(reviewerCluster!.files.some(f => f.filepath.includes("passes.ts"))).toBe(true);
    });

    it("should partition clusters when maxClusterChars budget is exceeded", async () => {
      const fileA: ChangedFile = {
        filepath: "src/a.ts",
        diff: "x".repeat(300),
        addedLines: [1]
      };
      const fileB: ChangedFile = {
        filepath: "src/b.ts",
        diff: "y".repeat(300),
        addedLines: [1]
      };

      // Set max budget to 400 (not enough for both 300 + 300)
      const clusters = await clusterChangedFiles([fileA, fileB], null, 400);
      expect(clusters.length).toBe(2);
    });
  });
});

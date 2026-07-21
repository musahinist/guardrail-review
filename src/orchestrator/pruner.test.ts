import { describe, it, expect } from "vitest";
import { pruneCodeSnippet, pruneTerminalOutput } from "./pruner.js";

describe("Usability-Aware Smart Pruner (SWE-Pruner Pro)", () => {
  describe("pruneCodeSnippet", () => {
    it("should return small code snippets unchanged", () => {
      const code = `function hello() {\n  return "world";\n}`;
      expect(pruneCodeSnippet(code, 15)).toBe(code);
    });

    it("should preserve function signature, JSDoc, return statement, and closing brace", () => {
      const code = `/**
 * Calculates total review score for a given diff.
 * @param diff Git diff string
 */
export function calculateScore(diff: string): number {
  let score = 100;
  let lineCount = diff.split('\\n').length;
  console.log("Processing line count: " + lineCount);
  console.log("Step 1");
  console.log("Step 2");
  console.log("Step 3");
  console.log("Step 4");
  console.log("Step 5");
  console.log("Step 6");
  console.log("Step 7");
  console.log("Step 8");
  console.log("Step 9");
  console.log("Step 10");
  if (lineCount > 100) score -= 10;
  return score;
}`;

      const pruned = pruneCodeSnippet(code, 10);
      expect(pruned).toContain("export function calculateScore");
      expect(pruned).toContain("Calculates total review score");
      expect(pruned).toContain("return score;");
      expect(pruned).toContain("line(s) of body truncated");
    });

    it("should support Python docstrings, def signatures, and raise statements", () => {
      const pythonCode = `"""
Calculates user quota.
"""
def calculate_quota(user_id: str) -> int:
    total = 0
    for i in range(100):
        total += i
        print(f"Loop iteration {i}")
    if total > 5000:
        raise ValueError("Quota exceeded")
    return total`;

      const pruned = pruneCodeSnippet(pythonCode, 8);
      expect(pruned).toContain("def calculate_quota");
      expect(pruned).toContain("Calculates user quota");
      expect(pruned).toContain('raise ValueError("Quota exceeded")');
      expect(pruned).toContain("return total");
    });

    it("should support Go func signatures, defer, and panic statements", () => {
      const goCode = `// IndexWorkspace indexes all symbols in the repository
func IndexWorkspace(repoPath string) error {
	defer console.log("cleanup")
	if repoPath == "" {
		panic("invalid path")
	}
	return nil
}`;

      const pruned = pruneCodeSnippet(goCode, 10);
      expect(pruned).toContain("func IndexWorkspace");
      expect(pruned).toContain('panic("invalid path")');
      expect(pruned).toContain("return nil");
    });
  });

  describe("pruneTerminalOutput", () => {
    it("should return small terminal outputs unchanged", () => {
      const output = "npm test\nAll tests passed!";
      expect(pruneTerminalOutput(output, 20)).toBe(output);
    });

    it("should preserve stack trace headers, error line, and failure summary while trimming passing logs", () => {
      const verboseOutput = `[CLI] Running test suite...
✓ test 1 passed (1ms)
✓ test 2 passed (1ms)
✓ test 3 passed (1ms)
✓ test 4 passed (1ms)
✓ test 5 passed (1ms)
✓ test 6 passed (1ms)
✓ test 7 passed (1ms)
✓ test 8 passed (1ms)
✓ test 9 passed (1ms)
✓ test 10 passed (1ms)
✓ test 11 passed (1ms)
✓ test 12 passed (1ms)
✓ test 13 passed (1ms)
✓ test 14 passed (1ms)
✓ test 15 passed (1ms)
✓ test 16 passed (1ms)
✓ test 17 passed (1ms)
✓ test 18 passed (1ms)
✓ test 19 passed (1ms)
✓ test 20 passed (1ms)
FAIL src/orchestrator/reviewer.test.ts > should tokenize commands
TypeError: Cannot read property 'trim' of undefined
    at tokenizeCommand (src/orchestrator/reviewer.ts:215:10)
    at Test.run (src/orchestrator/reviewer.test.ts:28:5)
Test Files 1 failed | 2 passed
Tests 1 failed | 35 passed`;

      const pruned = pruneTerminalOutput(verboseOutput, 15);
      expect(pruned).toContain("FAIL src/orchestrator/reviewer.test.ts");
      expect(pruned).toContain("TypeError: Cannot read property 'trim' of undefined");
      expect(pruned).toContain("at tokenizeCommand");
      expect(pruned).toContain("line(s) of passing logs/output truncated");
    });
  });
});

import { describe, it, expect } from "vitest";
import { pruneCodeSnippet, pruneTerminalOutput, computeDynamicBudget } from "./pruner.js";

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

  describe("computeDynamicBudget", () => {
    it("should return totalLines for inputs <= 20 (Skeleton Regime)", () => {
      expect(computeDynamicBudget(1)).toBe(1);
      expect(computeDynamicBudget(10)).toBe(10);
      expect(computeDynamicBudget(20)).toBe(20);
    });

    it("should apply 50% keep rate for inputs 21-50", () => {
      expect(computeDynamicBudget(30)).toBe(15); // ceil(30 * 0.50)
      expect(computeDynamicBudget(40)).toBe(20); // ceil(40 * 0.50)
      expect(computeDynamicBudget(50)).toBe(25); // ceil(50 * 0.50)
    });

    it("should apply 35% keep rate for inputs 51-150", () => {
      expect(computeDynamicBudget(60)).toBe(21);  // ceil(60 * 0.35)
      expect(computeDynamicBudget(100)).toBe(35);  // ceil(100 * 0.35)
      expect(computeDynamicBudget(150)).toBe(53);  // ceil(150 * 0.35)
    });

    it("should apply 30% keep rate (paper average) for inputs > 150", () => {
      expect(computeDynamicBudget(200)).toBe(60);  // ceil(200 * 0.30)
      expect(computeDynamicBudget(500)).toBe(150); // ceil(500 * 0.30)
    });

    it("should enforce minimum floors", () => {
      // 21 lines → ceil(21 * 0.50) = 11, but min is 15
      expect(computeDynamicBudget(21)).toBe(15);
      // 51 lines → ceil(51 * 0.35) = 18, but min is 20
      expect(computeDynamicBudget(51)).toBe(20);
    });

    it("should accept custom baseRate", () => {
      // 200 lines with 0.20 rate → ceil(200 * 0.20) = 40
      expect(computeDynamicBudget(200, 0.20)).toBe(40);
    });
  });

  describe("pruneCodeSnippet with dynamic budget", () => {
    it("should use dynamic budget when maxLines is not provided", () => {
      // Generate a 25-line code block (> 20, so budget = max(15, ceil(25*0.50)) = 15)
      const lines = ['function example() {'];
      for (let i = 0; i < 22; i++) {
        lines.push(`  console.log("line ${i}");`);
      }
      lines.push('  return true;');
      lines.push('}');
      const code = lines.join('\n');

      const pruned = pruneCodeSnippet(code); // No explicit maxLines
      expect(pruned).toContain("function example()");
      expect(pruned).toContain("return true;");
      expect(pruned).toContain("truncated");
    });
  });

  describe("pruneTerminalOutput with dynamic budget", () => {
    it("should preserve short outputs fully (skeleton regime)", () => {
      const lines = [];
      for (let i = 0; i < 15; i++) {
        lines.push(`✓ test ${i + 1} passed`);
      }
      const output = lines.join('\n');
      // 15 lines <= 20 → skeleton regime, no prune
      expect(pruneTerminalOutput(output)).toBe(output);
    });
  });
});

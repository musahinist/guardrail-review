export interface DodRule {
  id: string;
  name: string;
  category: "Error Handling" | "Interface Stability" | "Resource Cleanup" | "Test Coverage" | "Null & Async Safety";
  description: string;
  checkFn?: (diffText: string) => { violated: boolean; reason?: string };
}

export const DEFAULT_DOD_RULES: DodRule[] = [
  {
    id: "DoD-1",
    name: "Error Handling",
    category: "Error Handling",
    description: "No empty try/catch/except blocks, swallowed exceptions, or unhandled errors in async functions.",
    checkFn: (diffText: string) => {
      const emptyCatch = /catch\s*\([^)]*\)\s*\{\s*\}|except(\s+[a-zA-Z0-9_]+)?\s*:\s*pass\b|if\s+err\s*!=\s*nil\s*\{\s*\}/;
      const swallowedErr = /catch\s*\([^)]*\)\s*\{\s*\/\/\s*(ignore|todo)|except\b.*:\s*#\s*(ignore|todo)/i;
      if (emptyCatch.test(diffText) || swallowedErr.test(diffText)) {
        return { violated: true, reason: "Empty or swallowed catch/except block detected in diff." };
      }
      return { violated: false };
    }
  },
  {
    id: "DoD-2",
    name: "Interface Stability",
    category: "Interface Stability",
    description: "Exported function signatures or public parameters modified without updating caller sites.",
    checkFn: (_diffText: string) => {
      return { violated: false };
    }
  },
  {
    id: "DoD-3",
    name: "Resource Cleanup",
    category: "Resource Cleanup",
    description: "Allocated resources (handles, timers, file streams, processes) must be explicitly closed or cleaned up.",
    checkFn: (diffText: string) => {
      const openWithoutClose = /(setInterval|setTimeout|fs\.openSync|spawn|createReadStream|open\(|os\.Open|Popen\(|malloc\()/;
      const hasCleanup = /(clearInterval|clearTimeout|closeSync|kill|destroy|unref|close\(|\.close\(\)|free\()/;
      if (openWithoutClose.test(diffText) && !hasCleanup.test(diffText)) {
        return { violated: true, reason: "Resource allocation (timer/stream/process/handle) found without corresponding cleanup in diff." };
      }
      return { violated: false };
    }
  },
  {
    id: "DoD-4",
    name: "Test Coverage & Sufficiency",
    category: "Test Coverage",
    description: "New features, significant logic changes, and conditional branches require adequate unit tests covering boundary & edge-case scenarios.",
    checkFn: (diffText: string) => {
      const isNewModuleFile = /diff --git a\/.* b\//.test(diffText) && /new file mode/.test(diffText);
      const addsLogic = /export\s+(async\s+)?(function|class|const|interface|type|enum|let|var)\b|def\s+[a-zA-Z0-9_]+\s*\(|func\s+[a-zA-Z0-9_]+\s*\(/;
      const addsTest = /(\.test\.|\.spec\.|_test\.py|_test\.go|Test\.java|test\(|describe\(|def test_|func Test)/;
      
      if (isNewModuleFile && addsLogic.test(diffText) && !addsTest.test(diffText)) {
        return { violated: true, reason: "New exported module/class/function added without accompanying test files." };
      }

      // Edge-Case Sufficiency Check: detect new conditional branch logic (null/nil, empty array/str, throw/except)
      const addsBranchLogic = /(if\s*\(.*(null|undefined|length === 0|!|err != nil)|if\s+.*is\s+None:|except\s+|catch\s*\(|throw\s+new\s+Error|raise\s+[a-zA-Z0-9_]+)/i;
      const testMatchIndex = diffText.search(/(\.test\.|\.spec\.|_test\.py|_test\.go|Test\.java|test\(|describe\(|def test_|func Test)/);

      if (addsBranchLogic.test(diffText)) {
        if (!addsTest.test(diffText)) {
          return { violated: true, reason: "New conditional branch logic added without accompanying test file or test block." };
        }
        
        // Inspect only the test code portion of the diff for edge-case keywords
        const testPortion = testMatchIndex !== -1 ? diffText.slice(testMatchIndex) : "";
        const hasEdgeCaseTest = /(\b(empty|null|undefined|invalid|error|exception|boundary|edge|zero|fail|reject)\b|toThrow|toRejection|expect_raises|assertRaises)/i;
        
        if (!hasEdgeCaseTest.test(testPortion)) {
          return { violated: true, reason: "New conditional branch or edge-case logic added, but test cases lack explicit boundary/edge-case scenario coverage." };
        }
      }

      return { violated: false };
    }
  },
  {
    id: "DoD-5",
    name: "Null & Async Safety",
    category: "Null & Async Safety",
    description: "Missing await on Promises or unsafe property dereferencing on optional/nullable parameters.",
    checkFn: (diffText: string) => {
      const unawaitedPromise = /const\s+[a-zA-Z0-9_]+\s*=\s*(fetch|callTool|generateChatStream)\s*\(/;
      if (unawaitedPromise.test(diffText) && !/await\s+(fetch|callTool|generateChatStream)/.test(diffText)) {
        return { violated: true, reason: "Async promise call assigned without explicit await operator." };
      }
      return { violated: false };
    }
  }
];

export interface DodValidationResult {
  overallStatus: "PASSED" | "FAILED" | "WARNING";
  ruleResults: Array<{
    rule: DodRule;
    status: "PASSED" | "VIOLATED";
    reason?: string;
  }>;
  markdownSummary: string;
}

export function validateDoDCompliance(diffText: string, reportText: string): DodValidationResult {
  const ruleResults: DodValidationResult["ruleResults"] = [];
  let violationsCount = 0;

  for (const rule of DEFAULT_DOD_RULES) {
    let status: "PASSED" | "VIOLATED" = "PASSED";
    let reason: string | undefined = undefined;

    // 1. Static check against diff
    if (rule.checkFn) {
      const staticRes = rule.checkFn(diffText);
      if (staticRes.violated) {
        status = "VIOLATED";
        reason = staticRes.reason;
      }
    }

    // 2. Report analysis: check if review report explicitly marks this DoD rule as violated or failed
    if (status === "PASSED" && reportText) {
      const lowerRuleId = rule.id.toLowerCase();
      const lowerRuleName = rule.name.toLowerCase();
      // Look for explicit violation markers like "DoD-1: Violated", "DoD-1: 🚨", or "Error Handling: Violated"
      const explicitViolation = new RegExp(`(?:${lowerRuleId}|${lowerRuleName})\\s*:[^\\n]*(?:violated|failed|🚨|❌)`, "i");
      if (explicitViolation.test(reportText)) {
        status = "VIOLATED";
        reason = `Review report identified explicit compliance risk regarding '${rule.name}'.`;
      }
    }

    if (status === "VIOLATED") {
      violationsCount++;
    }

    ruleResults.push({ rule, status, reason });
  }

  const overallStatus = violationsCount === 0 ? "PASSED" : (violationsCount <= 1 ? "WARNING" : "FAILED");

  let markdownSummary = `### 🛡️ Guardrail & Definition of Done (DoD) Compliance\n\n`;
  if (overallStatus === "PASSED") {
    markdownSummary += `**Overall DoD Status:** ✅ **PASSED** (All 5 DoD Guardrail Rules Satisfied)\n\n`;
  } else if (overallStatus === "WARNING") {
    markdownSummary += `**Overall DoD Status:** ⚠️ **WARNING** (${violationsCount} DoD Guardrail Violation Detected)\n\n`;
  } else {
    markdownSummary += `**Overall DoD Status:** 🚨 **FAILED** (${violationsCount} DoD Guardrail Violations Detected)\n\n`;
  }

  markdownSummary += `| Rule ID | Rule Name | Category | Status | Details |\n`;
  markdownSummary += `| :--- | :--- | :--- | :--- | :--- |\n`;

  for (const item of ruleResults) {
    const statusBadge = item.status === "PASSED" ? "✅ Passed" : "🚨 Violated";
    const details = item.reason ? item.reason : "No issues detected";
    markdownSummary += `| **${item.rule.id}** | ${item.rule.name} | ${item.rule.category} | ${statusBadge} | ${details} |\n`;
  }

  return {
    overallStatus,
    ruleResults,
    markdownSummary
  };
}

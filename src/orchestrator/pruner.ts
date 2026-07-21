/**
 * Usability-Aware Language-Agnostic Smart Pruning Engine
 * Inspired by SWE-Pruner Pro (arXiv:2607.18213)
 *
 * Implements universal, POSIX/IEEE diagnostic compliant context pruning for:
 * 1. Code snippets (uses structural scope anchors & universal declaration boundaries)
 * 2. Terminal outputs (uses POSIX file:line anchors & ISO diagnostic levels)
 */

/**
 * Strips ANSI color escape sequences from terminal text.
 */
export function stripAnsi(text: string): string {
  if (!text) return "";
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*[mGKB]/g, "").replace(/\x1B\[[0-9;]*[a-zA-Z]/g, "");
}

/**
 * Length-Aware Dynamic Budget Calculator.
 * Inspired by SWE-Pruner Pro (arXiv:2607.18213) §3.2 Length-Aware Embedding.
 *
 * The cost of mis-pruning is highly non-uniform in N: a few lines wrongly stripped
 * from a 5-line response is catastrophic, while the same on a 300-line response is negligible.
 * This function provides the heuristic equivalent of the paper's learned ẽ(N) embedding.
 */
export function computeDynamicBudget(totalLines: number, baseRate: number = 0.30): number {
  if (totalLines <= 20) return totalLines;                                    // Skeleton regime: preserve fully
  if (totalLines <= 50) return Math.max(15, Math.ceil(totalLines * 0.50));    // 50% keep rate
  if (totalLines <= 150) return Math.max(20, Math.ceil(totalLines * 0.35));   // 35% keep rate
  return Math.max(25, Math.ceil(totalLines * baseRate));                      // 30% keep rate (paper average)
}

/**
 * Universal, language-agnostic code snippet pruner.
 * Uses structural scope anchors, docstrings, and control boundaries rather than single-language keywords.
 */
export function pruneCodeSnippet(codeText: string, maxLines?: number): string {
  if (!codeText || typeof codeText !== "string") return "";
  const lines = codeText.split("\n");
  const budget = maxLines ?? computeDynamicBudget(lines.length);
  if (lines.length <= budget) return codeText;

  const preserved: { index: number; line: string; priority: number }[] = [];
  let inDocstring = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const cleanLine = stripAnsi(line);
    const trimmed = cleanLine.trim();

    // 1. Multi-language Docstrings (JSDoc /**, Python """, ''', C-style /*)
    const isDocStart = trimmed.startsWith("/**") || trimmed.startsWith("/*") || trimmed.startsWith('"""') || trimmed.startsWith("'''");
    const isSingleLineDoc = (trimmed.startsWith('"""') && trimmed.endsWith('"""') && trimmed.length >= 6) ||
                            (trimmed.startsWith("'''") && trimmed.endsWith("'''") && trimmed.length >= 6) ||
                            (trimmed.startsWith("/*") && trimmed.endsWith("*/") && trimmed.length >= 4);

    if (isDocStart) {
      inDocstring = true;
    }
    if (inDocstring) {
      preserved.push({ index: i, line, priority: 1 });
      if (isSingleLineDoc || trimmed.endsWith("*/") || trimmed.endsWith('"""') || trimmed.endsWith("'''")) {
        inDocstring = false;
      }
      continue;
    }

    // 2. Structural Scope & Declaration Anchors (Top-level or root-scoped declarations across all languages)
    const isRootScoped = /^\s{0,4}[^\s]/.test(cleanLine);
    const isUniversalSignature = /^(export|public|private|protected|static|async|def|func|function|class|interface|type|struct|enum|fn|trait|impl|package|import|include|const|let|var)\b/i.test(trimmed);

    if (isUniversalSignature || (isRootScoped && (trimmed.endsWith("{") || trimmed.endsWith(":") || trimmed.includes("=>")))) {
      preserved.push({ index: i, line, priority: 1 });
      continue;
    }

    // 3. Universal Control Boundaries & Exceptions (return, throw, raise, catch, except, finally, defer, panic, yield)
    if (/^(return|throw|raise|catch|except|finally|defer|panic|yield)\b/i.test(trimmed)) {
      preserved.push({ index: i, line, priority: 2 });
      continue;
    }

    // 4. Initial N lines of body execution context (Priority 3)
    if (i < budget - 3) {
      preserved.push({ index: i, line, priority: 3 });
      continue;
    }

    // 5. Scope Closing Anchors / Last Line (Priority 1)
    if (i === lines.length - 1 || trimmed === "}" || trimmed === "};") {
      preserved.push({ index: i, line, priority: 1 });
      continue;
    }
  }

  // Sort preserved lines by original index
  preserved.sort((a, b) => a.index - b.index);

  // Budget enforcement: select top priority lines first
  let selected = preserved;
  if (selected.length > budget) {
    const highPriority = preserved.filter(p => p.priority <= 2);
    if (highPriority.length <= budget) {
      const remaining = budget - highPriority.length;
      const lowerPriority = preserved.filter(p => p.priority > 2).slice(0, remaining);
      selected = [...highPriority, ...lowerPriority].sort((a, b) => a.index - b.index);
    } else {
      selected = highPriority.slice(0, budget).sort((a, b) => a.index - b.index);
    }
  }

  // Reconstruct code with structural truncation markers
  const result: string[] = [];
  let lastIndex = -1;

  for (const item of selected) {
    if (lastIndex !== -1 && item.index > lastIndex + 1) {
      const skippedCount = item.index - lastIndex - 1;
      result.push(`... [${skippedCount} line(s) of body truncated for context budget] ...`);
    }
    result.push(item.line);
    lastIndex = item.index;
  }

  if (lastIndex < lines.length - 1) {
    result.push(`... [${lines.length - 1 - lastIndex} line(s) truncated] ...`);
  }

  return result.join("\n");
}

/**
 * Universal, Language-Agnostic Terminal & Command Output Pruner.
 * Uses POSIX File:Line anchors (path/file.ext:line:col) and ISO Diagnostic Keywords (error, fatal, panic, exception).
 */
export function pruneTerminalOutput(outputText: string, maxLines?: number): string {
  if (!outputText || typeof outputText !== "string") return "";
  const lines = outputText.split("\n");
  const budget = maxLines ?? computeDynamicBudget(lines.length);
  if (lines.length <= budget) return outputText;

  const criticalIndices = new Set<number>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const cleanLine = stripAnsi(line);
    const trimmed = cleanLine.trim();

    // 1. POSIX File:Line Anchor Matching (IEEE/POSIX Standard across GCC, Clang, Rustc, Go, PyTest, Vitest, Jest, Cargo, Maven, Gradle)
    const isPosixFileLine = /[a-zA-Z0-9_\-./\\]+\.[a-zA-Z0-9_]+\:\d+(?:\:\d+)?/.test(cleanLine) || /File\s+".*",\s*line\s+\d+/i.test(cleanLine);

    // 2. ISO Diagnostic Keyword Matching
    const isIsoDiagnostic = /^(Traceback|Error|TypeError|ReferenceError|SyntaxError|AssertionError|Security Error|Command failed|FAIL|FAILED|panic|fatal|exception)\b/i.test(trimmed) ||
                           /\b(error|fatal|panic|exception|failed|failure|assertionerror)\b/i.test(trimmed);

    if (isPosixFileLine || isIsoDiagnostic || /^\s*at\s+/.test(cleanLine) || /Exit code:/i.test(cleanLine)) {
      // Keep diagnostic line and 1 before, 2 after for complete context window
      for (let offset = -1; offset <= 2; offset++) {
        const target = i + offset;
        if (target >= 0 && target < lines.length) {
          criticalIndices.add(target);
        }
      }
      continue;
    }

    // 3. Summary & Diagnostic Header lines
    if (
      /^(Test Files|Tests|Duration|Start at|FAIL|RUN|FAILURES|Summary|Results)/i.test(trimmed) ||
      /^[=─-]{5,}$/.test(trimmed)
    ) {
      criticalIndices.add(i);
      continue;
    }

    // 4. Invocation context (first 3 lines)
    if (i < 3) {
      criticalIndices.add(i);
      continue;
    }

    // 5. Final exit status (last 3 lines)
    if (i >= lines.length - 3) {
      criticalIndices.add(i);
      continue;
    }
  }

  // Sort selected line indices
  const selectedIndices = Array.from(criticalIndices).sort((a, b) => a - b);

  // Reconstruct terminal output with truncation markers
  const result: string[] = [];
  let lastIndex = -1;

  for (const idx of selectedIndices) {
    if (lastIndex !== -1 && idx > lastIndex + 1) {
      const skipped = idx - lastIndex - 1;
      result.push(`... [${skipped} line(s) of passing logs/output truncated] ...`);
    }
    result.push(lines[idx]);
    lastIndex = idx;
  }

  if (lastIndex < lines.length - 1) {
    result.push(`... [${lines.length - 1 - lastIndex} line(s) truncated] ...`);
  }

  return result.join("\n");
}

/**
 * Usability-Aware Smart Pruning Engine
 * Inspired by SWE-Pruner Pro (arXiv:2607.18213)
 *
 * Implements intelligent, usability-preserving context pruning for:
 * 1. Code snippets (preserves signatures, JSDoc/types, error blocks, and execution body)
 * 2. Terminal outputs (preserves stack traces, exception lines, and failure summaries while trimming passing logs and footers)
 */

/**
 * Smartly prunes a code snippet while preserving usability (signatures, JSDoc, error blocks, and initial body).
 */
export function pruneCodeSnippet(codeText: string, maxLines: number = 15): string {
  if (!codeText || typeof codeText !== "string") return "";
  const lines = codeText.split("\n");
  if (lines.length <= maxLines) return codeText;

  const preserved: { index: number; line: string; priority: number }[] = [];

  let inJsdoc = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // 1. JSDoc & Type definition blocks (High priority)
    if (trimmed.startsWith("/**")) inJsdoc = true;
    if (inJsdoc) {
      preserved.push({ index: i, line, priority: 1 });
      if (trimmed.endsWith("*/")) inJsdoc = false;
      continue;
    }

    // 2. Export declarations, function signatures, class/interface definitions (Highest priority)
    if (
      /^(export\s+)?(async\s+)?(function|class|interface|type|enum|const|let|var)\b/.test(trimmed) ||
      /^(public|private|protected|readonly)\s+/.test(trimmed) ||
      /^(type|interface)\s+/.test(trimmed)
    ) {
      preserved.push({ index: i, line, priority: 1 });
      continue;
    }

    // 3. Return statements, error throws, and catch blocks (High priority)
    if (/^(return|throw\s+new|catch\b|finally\b)/.test(trimmed)) {
      preserved.push({ index: i, line, priority: 2 });
      continue;
    }

    // 4. Initial N lines of body (Priority 3)
    if (i < maxLines - 3) {
      preserved.push({ index: i, line, priority: 3 });
      continue;
    }

    // 5. Closing brace / last line (Priority 1)
    if (i === lines.length - 1 || trimmed === "}" || trimmed === "};") {
      preserved.push({ index: i, line, priority: 1 });
      continue;
    }
  }

  // Sort preserved lines by original index
  preserved.sort((a, b) => a.index - b.index);

  // Take top maxLines items if preserved count exceeds budget
  let selected = preserved;
  if (selected.length > maxLines) {
    // Keep priority 1 & 2 first
    const highPriority = preserved.filter(p => p.priority <= 2);
    if (highPriority.length <= maxLines) {
      const remaining = maxLines - highPriority.length;
      const lowerPriority = preserved.filter(p => p.priority > 2).slice(0, remaining);
      selected = [...highPriority, ...lowerPriority].sort((a, b) => a.index - b.index);
    } else {
      selected = highPriority.slice(0, maxLines).sort((a, b) => a.index - b.index);
    }
  }

  // Reconstruct code with truncation markers for gaps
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
 * Smartly prunes terminal & command outputs (preserves stack traces, errors, and failure summaries while trimming passing test logs and footers).
 */
export function pruneTerminalOutput(outputText: string, maxLines: number = 25): string {
  if (!outputText || typeof outputText !== "string") return "";
  const lines = outputText.split("\n");
  if (lines.length <= maxLines) return outputText;

  const criticalIndices = new Set<number>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // 1. Stack trace & Exception markers
    if (
      /^(Traceback|Error|TypeError|ReferenceError|SyntaxError|AssertionError|Security Error|Command failed|FAIL|FAILED)\b/i.test(trimmed) ||
      /^\s*at\s+/.test(line) ||
      /^\s*File\s+".*",\s*line\s+\d+/i.test(line) ||
      /AssertionError:/i.test(line) ||
      /Exit code:/i.test(line)
    ) {
      // Keep error line and surrounding context lines (1 before, 2 after)
      for (let offset = -1; offset <= 2; offset++) {
        const target = i + offset;
        if (target >= 0 && target < lines.length) {
          criticalIndices.add(target);
        }
      }
      continue;
    }

    // 2. Summary & Header lines
    if (
      /^(Test Files|Tests|Duration|Start at|FAIL|RUN|FAILURES|Summary)/i.test(trimmed) ||
      /^[=─-]{5,}$/.test(trimmed)
    ) {
      criticalIndices.add(i);
      continue;
    }

    // 3. Keep first 3 lines (command invocation context)
    if (i < 3) {
      criticalIndices.add(i);
      continue;
    }

    // 4. Keep last 3 lines (final output status)
    if (i >= lines.length - 3) {
      criticalIndices.add(i);
      continue;
    }
  }

  // Convert Set to sorted array
  const selectedIndices = Array.from(criticalIndices).sort((a, b) => a - b);

  // Reconstruct output with truncation markers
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

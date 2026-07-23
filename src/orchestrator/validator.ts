/**
 * DataFlow-Harness (arXiv:2607.16617) Mediated Validation Layer
 * Enforces strict Request-Validate-Commit protocol by checking that reported findings
 * fall within actual modified Git diff hunk bounds.
 */

export interface DiffHunkRange {
  file: string;
  startLine: number;
  endLine: number;
}

/**
 * Parses Git diff text and extracts modified line ranges per file from hunk headers (@@ -x,y +a,b @@).
 */
export function parseDiffHunkRanges(diffText: string): DiffHunkRange[] {
  const ranges: DiffHunkRange[] = [];
  const lines = diffText.split("\n");
  let currentFile = "";

  for (const line of lines) {
    if (line.startsWith("diff --git")) {
      const match = line.match(/b\/(.+)$/);
      if (match) {
        currentFile = match[1].trim();
      }
    } else if (line.startsWith("+++ b/")) {
      currentFile = line.substring(6).trim();
    } else if (line.startsWith("@@") && currentFile) {
      // Example: @@ -10,5 +12,8 @@
      const hunkMatch = line.match(/@@\s+-[0-9]+(?:,[0-9]+)?\s+\+([0-9]+)(?:,([0-9]+))?\s+@@/);
      if (hunkMatch) {
        const startLine = parseInt(hunkMatch[1], 10);
        const count = hunkMatch[2] !== undefined ? parseInt(hunkMatch[2], 10) : 1;
        const endLine = count === 0 ? startLine : startLine + count - 1;
        ranges.push({
          file: currentFile,
          startLine,
          endLine
        });
      }
    }
  }

  return ranges;
}

/**
 * Validates a reported finding's line reference against extracted diff hunk ranges.
 * Returns true if line reference is within a modified hunk range or if no specific line is asserted.
 */
export function isLineInDiffBounds(filePath: string, lineNum: number, ranges: DiffHunkRange[]): boolean {
  const fileRanges = ranges.filter((r) => r.file.endsWith(filePath) || filePath.endsWith(r.file));
  if (fileRanges.length === 0) {
    // If file is not in diff at all, it's out of bounds
    return false;
  }

  // Check if line falls within any modified hunk range for this file
  // Allow a small +- 3 line buffer for context lines around diff hunks
  return fileRanges.some((r) => lineNum >= Math.max(1, r.startLine - 3) && lineNum <= r.endLine + 3);
}

/**
 * Scans draft review text and filters out finding lines that reference file line numbers
 * outside the Git diff bounds.
 */
export function validateFindingBounds(diffText: string, reportText: string): string {
  const ranges = parseDiffHunkRanges(diffText);
  if (ranges.length === 0) {
    return reportText;
  }

  const reportLines = reportText.split("\n");
  const filteredLines: string[] = [];
  let skippedCount = 0;

  for (const line of reportLines) {
    // Match line references like "file.ts:45", "path/to/file.ts:L45", "file.ts line 45"
    const lineRefMatch = line.match(/([a-zA-Z0-9_\-/\\]+\.[a-zA-Z0-9]+)(?::|:\s*L|\s+line\s+)([0-9]+)/i);

    if (lineRefMatch) {
      const filePath = lineRefMatch[1];
      const lineNum = parseInt(lineRefMatch[2], 10);

      // Check if file exists in diff ranges
      const isFileInDiff = ranges.some((r) => r.file.endsWith(filePath) || filePath.endsWith(r.file));

      if (isFileInDiff) {
        if (!isLineInDiffBounds(filePath, lineNum, ranges)) {
          skippedCount++;
          // Skip invalid hallucinated line finding
          continue;
        }
      }
    }

    filteredLines.push(line);
  }

  if (skippedCount > 0) {
    console.log(`[Mediated Validation] Filtered out ${skippedCount} hallucinated finding line(s) outside Git diff bounds.`);
  }

  return filteredLines.join("\n");
}

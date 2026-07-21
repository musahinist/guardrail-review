import { execFileSync } from "child_process";
import pc from "picocolors";

export interface ChangedFile {
  filepath: string;
  diff: string;
  addedLines: number[]; // Line numbers in the new file that were added or modified
}

/**
 * Parses the diff of a single file to extract added/modified line numbers.
 */
function parseAddedLines(fileDiff: string): number[] {
  const addedLines: number[] = [];
  const lines = fileDiff.split("\n");
  let currentNewLineNum = 0;
  let hasValidHunk = false;
  
  for (const line of lines) {
    if (line.startsWith("@@")) {
      const match = line.match(/@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,(\d+))?\s+@@/);
      if (match) {
        currentNewLineNum = parseInt(match[1], 10);
        hasValidHunk = true;
      } else {
        console.info(`[Git] Skipping malformed hunk header: "${line}"`);
      }
    } else if (hasValidHunk && currentNewLineNum > 0) {
      if (line.startsWith("+")) {
        addedLines.push(currentNewLineNum);
        currentNewLineNum++;
      } else if (line.startsWith("-")) {
        // Line removed (doesn't increment line number in the new file)
      } else if (!line.startsWith("\\")) {
        // Context line (starts with space or is empty). Increment new line counter.
        currentNewLineNum++;
      }
    }
  }
  return addedLines;
}

/**
 * Retrieves the list of changed files, their diffs, and the specific line numbers that changed.
 * Uses execFileSync to prevent shell injection and runs git diff once for performance.
 * @param targetBranch Branch or commit to compare against (default: 'main')
 * @param onlyStaged If true, only checks staged changes
 */
export function getGitDiff(targetBranch: string = "main", onlyStaged: boolean = false): ChangedFile[] {
  try {
    let resolvedBranch = targetBranch;
    if (targetBranch === "all") {
      try {
        resolvedBranch = execFileSync("git", ["hash-object", "-t", "tree", "/dev/null"], { encoding: "utf-8" }).trim();
      } catch (hashError) {
        resolvedBranch = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"; // Fallback to standard SHA-1 empty tree hash
      }
    } else if (!onlyStaged && targetBranch === "main" && !isRepositoryClean()) {
      // Ideal behavior: If working directory has uncommitted (staged or unstaged) changes, compare against HEAD
      resolvedBranch = "HEAD";
    }

    // 1. Get the list of modified files using execFileSync to prevent shell injection
    const maxBuf = 50 * 1024 * 1024; // 50MB buffer
    let filesOutput = "";
    try {
      const args = onlyStaged 
        ? ["diff", "--name-only", "-z", "--staged"]
        : ["diff", "--name-only", "-z", resolvedBranch];
      filesOutput = execFileSync("git", args, { encoding: "utf-8", maxBuffer: maxBuf }).trim();
    } catch (e: any) {
      if (!onlyStaged && targetBranch !== "all") {
        try {
          console.warn(pc.yellow(`[Git] Local branch/commit '${resolvedBranch}' not found. Trying 'origin/${resolvedBranch}'...`));
          const fallbackArgs = ["diff", "--name-only", "-z", `origin/${resolvedBranch}`];
          filesOutput = execFileSync("git", fallbackArgs, { encoding: "utf-8", maxBuffer: maxBuf }).trim();
        } catch (fallbackError) {
          throw e; // throw the original error if fallback also fails
        }
      } else {
        throw e;
      }
    }

    if (!filesOutput) {
      return [];
    }

    const files = filesOutput.split("\0").filter(Boolean);
    if (files.length === 0) {
      return [];
    }

    // 2. Fetch the entire diff in one command
    let diffOutput = "";
    try {
      const diffArgs = onlyStaged 
        ? ["diff", "--staged"]
        : ["diff", resolvedBranch];
      diffOutput = execFileSync("git", diffArgs, { encoding: "utf-8", maxBuffer: maxBuf });
    } catch (e: any) {
      if (!onlyStaged && targetBranch !== "all") {
        try {
          console.warn(pc.yellow(`[Git] Local diff query failed for '${resolvedBranch}'. Trying 'origin/${resolvedBranch}'...`));
          const fallbackDiffArgs = ["diff", `origin/${resolvedBranch}`];
          diffOutput = execFileSync("git", fallbackDiffArgs, { encoding: "utf-8", maxBuffer: maxBuf });
        } catch (fallbackError) {
          throw e;
        }
      } else {
        throw e;
      }
    }

    // 3. Parse the diff output in memory
    const parsedDiffs: { [filepath: string]: string } = {};
    const diffLines = diffOutput.split("\n");
    let currentFilepath = "";
    let currentDiffLines: string[] = [];

    for (const line of diffLines) {
      if (line.startsWith("diff --git ")) {
        if (currentFilepath && currentDiffLines.length > 0) {
          parsedDiffs[currentFilepath] = currentDiffLines.join("\n") + "\n";
        }
        currentDiffLines = [line];
        currentFilepath = "";
      } else {
        if (currentDiffLines.length > 0) {
          currentDiffLines.push(line);
        }
        if (line.startsWith("+++ b/")) {
          // Unescape git's octal/escaped encodings to match raw --name-only filepaths
          currentFilepath = line.substring(6).replace(/\\([0-7]{3}|[nrtbfv\\"'])/g, (m, p1) => {
            if (/^[0-7]{3}$/.test(p1)) return String.fromCharCode(parseInt(p1, 8));
            const escapes: Record<string, string> = { 'n': '\n', 'r': '\r', 't': '\t', 'b': '\b', 'f': '\f', 'v': '\v', '\\': '\\', '"': '"', "'": "'" };
            return escapes[p1] || m;
          });
        } else if (line.startsWith("+++ \"b/")) {
          const match = line.match(/^\+\+\+\s+"?b\/(.*?)"?$/);
          if (match) {
            currentFilepath = match[1].replace(/\\([0-7]{3}|[nrtbfv\\"'])/g, (m, p1) => {
              if (/^[0-7]{3}$/.test(p1)) return String.fromCharCode(parseInt(p1, 8));
              const escapes: Record<string, string> = { 'n': '\n', 'r': '\r', 't': '\t', 'b': '\b', 'f': '\f', 'v': '\v', '\\': '\\', '"': '"', "'": "'" };
              return escapes[p1] || m;
            });
          }
        }
      }
    }
    // Save last file
    if (currentFilepath && currentDiffLines.length > 0) {
      parsedDiffs[currentFilepath] = currentDiffLines.join("\n") + "\n";
    }

    // 4. Map files to result
    const result: ChangedFile[] = [];
    for (const file of files) {
      const fileDiff = parsedDiffs[file];
      if (!fileDiff) continue; // Skip if no diff found (e.g. untracked/binary/ignored)
      
      const addedLines = parseAddedLines(fileDiff);
      result.push({
        filepath: file,
        diff: fileDiff,
        addedLines
      });
    }

    return result;
  } catch (error: any) {
    throw new Error(`Failed to get git diff: ${error.message}`);
  }
}

/**
 * Checks if the git repository has no unstaged or staged changes.
 */
export function isRepositoryClean(): boolean {
  try {
    const status = execFileSync("git", ["status", "--porcelain"], { encoding: "utf-8" }).trim();
    return status === "";
  } catch (e) {
    return false;
  }
}

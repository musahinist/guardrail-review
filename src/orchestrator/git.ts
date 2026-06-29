import { execSync } from "child_process";

export interface ChangedFile {
  filepath: string;
  diff: string;
  addedLines: number[]; // Line numbers in the new file that were added or modified
}

/**
 * Retrieves the list of changed files, their diffs, and the specific line numbers that changed.
 * @param targetBranch Branch or commit to compare against (default: 'main')
 * @param onlyStaged If true, only checks staged changes
 */
export function getGitDiff(targetBranch: string = "main", onlyStaged: boolean = false): ChangedFile[] {
  try {
    // 1. Get the list of modified files
    let fileListCmd = `git diff --name-only ${targetBranch}`;
    if (onlyStaged) {
      fileListCmd = "git diff --name-only --staged";
    }
    
    let filesOutput = "";
    try {
      filesOutput = execSync(fileListCmd, { encoding: "utf-8" }).trim();
    } catch (e: any) {
      // If comparing with target branch fails, try origin/target branch
      if (!onlyStaged) {
        fileListCmd = `git diff --name-only origin/${targetBranch}`;
        filesOutput = execSync(fileListCmd, { encoding: "utf-8" }).trim();
      } else {
        throw e;
      }
    }
    
    if (!filesOutput) {
      return [];
    }
    
    const files = filesOutput.split("\n").filter(Boolean);
    const result: ChangedFile[] = [];
    
    for (const file of files) {
      let diffCmd = onlyStaged 
        ? `git diff --staged -- "${file}"` 
        : `git diff ${targetBranch} -- "${file}"`;
        
      let fileDiff = "";
      try {
        fileDiff = execSync(diffCmd, { encoding: "utf-8" });
      } catch (e) {
        if (!onlyStaged) {
          diffCmd = `git diff origin/${targetBranch} -- "${file}"`;
          fileDiff = execSync(diffCmd, { encoding: "utf-8" });
        } else {
          throw e;
        }
      }
      
      const addedLines: number[] = [];
      const lines = fileDiff.split("\n");
      let currentNewLineNum = 0;
      
      for (const line of lines) {
        if (line.startsWith("@@")) {
          // Parse hunk header: @@ -1,4 +5,6 @@
          const match = line.match(/@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,(\d+))?\s+@@/);
          if (match) {
            currentNewLineNum = parseInt(match[1], 10);
          }
        } else if (line.startsWith("+") && !line.startsWith("+++")) {
          // Line added/modified in the new file
          addedLines.push(currentNewLineNum);
          currentNewLineNum++;
        } else if (line.startsWith("-") && !line.startsWith("---")) {
          // Line removed (doesn't increment line number in the new file)
        } else if (!line.startsWith("---") && !line.startsWith("+++") && !line.startsWith("index")) {
          // Unchanged line context
          currentNewLineNum++;
        }
      }
      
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
    const status = execSync("git status --porcelain", { encoding: "utf-8" }).trim();
    return status === "";
  } catch (e) {
    return false;
  }
}


# 🚀 Pass Checkpointing & Incremental Resumption Engine - Design & Task Roadmap

> **Status:** 📑 Planned (Saved for Future Evaluation)  
> **Target System:** `guardrail-review` Multi-Pass Agent Pipeline  
> **Core Objective:** Enable incremental pass execution, automatic resumption on failure/interruption, and zero-latency caching for unchanged Git diffs.

---

## 🏗️ 1. Architecture Overview

Currently, `guardrail-review` executes 4 sequential passes:
1. **Pass 1:** Architecture & Downstream Impact
2. **Pass 2:** Logic, Edge Cases & Security
3. **Pass 3:** Guardrail & DoD Compliance
4. **Pass 4:** Critic Verification & False-Positive Filter

If an execution is interrupted (network timeout, process crash, user cancellation), re-running `local-review` restarts from Pass 1. 

The **Pass Checkpointing Engine** introduces a stateful DAG cache katmanı (`src/orchestrator/cache.ts`). Each completed pass persists its output into a local `.review_cache/` folder, keyed by the SHA256 hash of the Git diff and pass parameters.

```
 [Git Diff] ──► SHA256 Diff Hash Engine ──► Check .review_cache/
                                                  │
                ┌─────────────────────────────────┴────────────────────────────────┐
                ▼                                                                  ▼
    [Cache Hit: Hash Matches]                                         [Cache Miss / Diff Changed]
    • Pass 1: Loaded from Cache (0.001s) ⚡                          • Execute Pass 1 ➔ Save to Cache
    • Pass 2: Loaded from Cache (0.001s) ⚡                          • Execute Pass 2 ➔ Save to Cache
    • Pass 3: Resumes Execution 🚀                                   • Execute Pass 3 ➔ Save to Cache
```

---

## 📐 2. Technical Specifications

### A. Cache File Structure
Cache files will be stored locally in `.review_cache/`:
- `.review_cache/<diff_hash>_pass1_architecture.json`
- `.review_cache/<diff_hash>_pass2_logic_security.json`
- `.review_cache/<diff_hash>_pass3_dod_quality.json`

### B. Cache Metadata Schema
```json
{
  "diffHash": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "passId": "pass1_architecture",
  "modelName": "ornith:35b",
  "timestamp": "2026-07-23T12:00:00.000Z",
  "passReport": "## 🏗️ Pass 1: Architecture & Downstream Impact Analysis\n\n..."
}
```

### C. Cache Invalidation Rules
1. **Diff Change:** Any modification to the Git diff alters `diffHash`, causing automatic cache invalidation.
2. **Model Change:** Switching models (`-m ornith:9b` -> `-m ornith:35b`) invalidates prior cache.
3. **Manual Bypass:** Passing `--no-cache` forces full re-execution without reading cache.
4. **Manual Clear:** Passing `-c` or `--clear-cache` purges `.review_cache/`.

---

## 📝 3. Detailed Task Breakdown

### Task 1: Create Cache Management Engine (`src/orchestrator/cache.ts`)
- Implement `computeDiffHash(diffText: string, modelName: string): string` using Node.js `crypto`.
- Implement `getCachedPassOutput(cacheDir: string, diffHash: string, passId: string): string | null`.
- Implement `savePassOutput(cacheDir: string, diffHash: string, passId: string, output: string): void`.
- Implement `clearReviewCache(cacheDir: string): void`.

### Task 2: Integrate Checkpointing into Orchestrator (`src/orchestrator/passes.ts`)
- Modify `executeMultiPassReview` to check for cached pass outputs before initiating LLM streaming.
- Print cache hit notices in CLI console (e.g. `[Pass 1/4] 🏗️ Loaded from Cache (0.001s) ⚡`).
- Save each pass output immediately upon completion so partial runs are preserved.

### Task 3: Add CLI Options (`src/cli.ts`)
- Add `--no-cache` flag to bypass reading/writing to `.review_cache/`.
- Add `-c, --clear-cache` flag to purge stored cache files before starting review.

### Task 4: Add Unit Test Suite (`src/orchestrator/cache.test.ts`)
- Write unit tests verifying:
  - SHA256 hash generation consistency.
  - Cache write and read roundtrip.
  - Diff hash invalidation on code change.
  - Cache clearing functionality.

### Task 5: Safety & Git Integration
- Update `.gitignore` to include `.review_cache/` so cache files are never committed to version control.
- Update `README.md` CLI usage options to document `--no-cache` and `--clear-cache`.

---

## 🛡️ 4. Safety & Compatibility Guarantees

1. **Zero Breaking Changes:** Completely backward-compatible. Default behavior falls back to standard execution if cache read fails.
2. **Git Hygiene:** `.review_cache/` is strictly local and ignored by Git.
3. **Language-Agnostic:** Operates purely on raw Git diff hashes, preserving compatibility with all programming languages (TS, Python, Go, Java, Rust, C++, etc.).

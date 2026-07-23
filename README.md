# Local Code Reviewer

A local, privacy-first, MCP-enabled AI Code Reviewer tool.

## Features
*   **Ornith-35B / 9B Support & Self-Scaffolding:** Runs 100% locally via Ollama, keeping your code private while leveraging Ornith's self-scaffolding reasoning capabilities.
*   **4-Pass Specialized Agent Architecture:** Replaces monolithic single-prompt reviews with 4 focused investigation passes (Architecture & Downstream Impact, Logic & Security, Guardrail & DoD Compliance, and Critic Verification Filter).
*   **Automated Graph Context (`codebase-memory-mcp`):** Uses `trace_path` (inbound/outbound callers) and `search_graph` symbol resolution to verify downstream contract breaks before generating review comments.
*   **Definition of Done (DoD) Guardrail Engine:** Automatically audits diffs against 5 core software engineering DoD rules (Error Handling, Interface Stability, Resource Cleanup, Test Coverage, Null & Async Safety).
*   **Critic False-Positive Filter (Pass 4):** Cross-examines all findings against git diffs to strip false positives, remove formatting nits, and generate standardized status badges (`🟢 APPROVED`, `🟡 APPROVED WITH SUGGESTIONS`, `🔴 REQUEST CHANGES`).

## Prerequisites & Installation

### Easy Installation (Automated Setup)
You can automate the entire setup process (checking Ollama installation, downloading appropriate model based on your system RAM, installing `codebase-memory-mcp` globally, installing CLI dependencies, compiling, and linking) with a single command:
```bash
npm run setup
```

### Manual Installation (Step-by-step)

### 1. Ollama & LLM Setup
This tool requires **Ollama** to run local LLMs.

1. Download and install Ollama from the [Official Ollama Website](https://ollama.com).
2. Download the recommended `ornith:35b` model (or the lighter `ornith:9b` model):
   ```bash
   # Recommended powerful model (Requires 32GB+ RAM/VRAM)
   ollama pull ornith:35b

   # Lighter model alternative
   ollama pull ornith:9b
   ```

### 2. codebase-memory-mcp Setup
For semantic analysis of codebase references, symbols, and dependencies, `codebase-memory-mcp` must be installed globally on your system.

**Method A (Direct Global Installation via npm - Recommended):**
This will automatically pull and install the correct native C binary for your system:
```bash
npm install -g codebase-memory-mcp
```

**Method B (Installation via Official Installer Script):**
*   **macOS / Linux:**
    ```bash
    curl -fsSL https://raw.githubusercontent.com/DeusData/codebase-memory-mcp/main/install.sh | bash
    ```
*   **Windows (PowerShell):**
    ```powershell
    Invoke-WebRequest -Uri https://raw.githubusercontent.com/DeusData/codebase-memory-mcp/main/install.ps1 -OutFile install.ps1
    .\install.ps1
    ```

Make sure the Ollama application/service is running in the background before starting the reviewer.

### 3. Local Code Reviewer CLI Setup
Once prerequisites are ready, compile and link this project:
```bash
# In the project directory:
npm install
npm run build
npm link
```

## Usage
```bash
# Review current unstaged/staged changes against main:
local-review

# Compare changes against a specific branch/commit:
local-review -b main

# Review staged changes only:
local-review -s
```

---

## 📚 Academic References & Theoretical Foundations

This project's architecture is built directly on empirical software engineering research and state-of-the-art agent scaffolding papers:

1. **From Human-Centric to Agentic Code Review: The Impact of Different Generations of Generative AI Technology on Review Quality**
   * **Authors:** Suzhen Zhong, Shayan Noei, Bram Adams, Ying Zou (*Queen's University, 2026*)
   * **arXiv:** [`2607.13196`](https://arxiv.org/abs/2607.13196)
   * **Key Takeaway & Integration:** Analyzed 1.02 million PRs to identify that monolithic LLM reviews introduce high *Review Smell* rates (%80+ quality risks). This informed our **4-Pass Agent Pipeline** and **DoD Guardrail Engine** to eliminate *Review Buddies* anti-patterns and false positives.

2. **Recursive Harness Self-Improvement (RHI)**
   * **Authors:** Hyunin Lee, Jinglue Xu, Jeffrey Seely, Donghyun Lee, Matei Zaharia, Yujin Tang (*Stanford / UC Berkeley / Anyscale, 2026*)
   * **arXiv:** [`2607.15524`](https://arxiv.org/abs/2607.15524)
   * **Key Takeaway & Integration:** Establishes the *Model-Harness Co-Evolution* framework, proving that context management (`trace_path` / graph retrieval) and iterative harness refinement outperform raw chain-of-thought length while reducing inference costs by up to 60%. This underpins our integration with `codebase-memory-mcp` and `ornith:35b`'s self-scaffolding engine.

3. **SWE-Pruner Pro: The Coder LLM Already Knows What to Prune**
   * **Authors:** SWE-Pruner Research Group (*July 2026*)
   * **arXiv:** [`2607.18213`](https://arxiv.org/abs/2607.18213)
   * **Key Takeaway & Integration:** Proves that usability-aware pruning (preserving signatures, JSDoc/types, error stack traces, and initial body execution while trimming verbose logs and footers) outperforms naive F1 label matching. This powers our **Usability-Aware Smart Pruning Engine** (`src/orchestrator/pruner.ts`), dynamically trimming terminal outputs and MCP code context while preserving usability for the LLM.

4. **Compressing Context to Enhance Inference Efficiency of Large Language Models (Selective / Progressive Context Pruning)**
   * **Authors:** Yucheng Li, Bo Dong, Chenghua Lin, Frank Guerin (*EMNLP 2023*)
   * **arXiv:** [`2310.06201`](https://arxiv.org/abs/2310.06201)
   * **Key Takeaway & Integration:** Proves that coarse-to-fine hierarchical context compression prevents LLM context window overflows while preserving essential semantic units. This directly powers our **Progressive Context Pruning Engine** in `reviewer.ts` (Level 0 full context → Level 1 relation pruning → Level 2 signature truncation → Level 3 symbol budget enforcement).

5. **RAGU: A Multi-Step GraphRAG Engine with a Compact Domain-Adapted LLM**
   * **Authors:** RAGU Research Team (*July 2026*)
   * **arXiv:** [`2607.11683`](https://arxiv.org/abs/2607.11683)
   * **Key Takeaway & Integration:** Establishes the multi-step GraphRAG engine architecture for deduplicated graph context retrieval and community detection. This provides the theoretical foundation for our **`codebase-memory-mcp` integration** (`search_graph`, `trace_path`), proving that structured graph context enables compact models (7B-9B) to outperform 32B+ monolithic models on structural reasoning tasks.

6. **Harness Handbook: Making Evolving Agent Harnesses Readable, Navigable, and Editable**
   * **Authors:** Ruhan Wang, Yucheng Shi, Zongxia Li, Yue Yu, Junyao Yang, Kishan Panaganti et al. (*July 2026*)
   * **arXiv:** [`2607.13285`](https://arxiv.org/abs/2607.13285)
   * **Key Takeaway & Integration:** Introduces *Behavior-Guided Progressive Disclosure (BGPD)* to solve the behavior localization bottleneck in complex agent codebases. This directly powers our **Behavioral Intent & Symbol Map** (`### 🗺️ Behavioral Intent & Symbol Map`) in Pass 1 and Pass 4, linking high-level system behaviors directly to modified source code symbols.

7. **Know Before Fix: QA-Driven Repository Knowledge Acquisition for Software Issue Resolution (ACQUIRE)**
   * **Authors:** Haotian Lin, Silin Chen, Xiaodong Gu et al. (*July 2026*)
   * **arXiv:** [`2607.11111`](https://arxiv.org/abs/2607.11111)
   * **Key Takeaway & Integration:** Establishes the *Know Before Fix* framework, proving that explicit knowledge-gap identification (QA-driven exploration) prior to patch generation eliminates hallucinated assumptions. This powers our **Knowledge-Gap Discovery** instructions in Pass 1 and Pass 2, forcing the LLM to query codebase graph tools (`trace_path`, `search_graph`) to resolve uncertainties before stating findings.

8. **DataFlow-Harness: A Grounded Code-Agent Platform for Constructing Editable LLM Data Pipelines**
   * **Authors:** Wentao Zhang et al. (*Peking University / IAAR, July 2026*)
   * **arXiv:** [`2607.16617`](https://arxiv.org/abs/2607.16617)
   * **Key Takeaway & Integration:** Proves that grounding agent execution with **Procedural Skill Blueprints** and a **Request-Validate-Commit protocol** reduces LLM token costs by 72.5% and latency by 49.9% while maintaining 93.3% pass rates. This directly powers our **Procedural Skill Blueprints** in `passes.ts` and our **Mediated Validation Layer** (`validator.ts`) to eliminate false-positive line references outside Git diff bounds.




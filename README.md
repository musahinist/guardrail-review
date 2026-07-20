# Local Code Reviewer

A local, privacy-first, MCP-enabled AI Code Reviewer tool.

## Features
*   **Ornith-35B/9B Support:** Runs 100% locally via Ollama, keeping your code private.
*   **codebase-memory-mcp Integration:** Connects your changes to the project's dependency graph for context-aware code review.
*   **Real-time Streaming:** Streams review feedback in the terminal and saves a detailed report automatically.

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

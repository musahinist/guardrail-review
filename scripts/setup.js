import { execSync, spawnSync } from "child_process";
import * as os from "os";
import * as fs from "fs";

console.log("\n=======================================================");
console.log("       🤖 LOCAL CODE REVIEWER AUTOMATED SETUP          ");
console.log("=======================================================\n");

// Helper function to check if a command exists
function commandExists(cmd) {
  try {
    const isWin = process.platform === "win32";
    const whereCmd = isWin ? "where" : "which";
    const result = spawnSync(whereCmd, [cmd], { shell: false });
    return result.status === 0;
  } catch {
    return false;
  }
}

// 1. Detect System RAM & suggest appropriate model
const totalMemBytes = os.totalmem();
const totalMemGB = Math.round(totalMemBytes / (1024 * 1024 * 1024));
console.log(`[Setup] System RAM Detected: ${totalMemGB} GB`);

let recommendedModel = "ornith:9b";
if (totalMemGB >= 30) {
  recommendedModel = "ornith:35b";
  console.log(`[Setup] Powerful system detected (>= 32GB RAM). Recommended model: ${recommendedModel}`);
} else {
  console.log(`[Setup] Under 32GB RAM detected. Recommended model (for smooth local execution): ${recommendedModel}`);
}

// 2. Check Ollama Installation
console.log("\n[Step 1/4] Checking Ollama installation...");
if (!commandExists("ollama")) {
  console.error("❌ Error: 'ollama' CLI is not installed on your system.");
  console.log("👉 Please download and install Ollama from: https://ollama.com");
  console.log("   Once installed, restart your terminal and run this setup script again.\n");
  process.exit(1);
}
console.log("✔ Ollama CLI is installed.");

// Check if Ollama daemon is running
console.log("[Setup] Checking if Ollama service is running...");
try {
  let isRunning = false;
  try {
    // Attempt ping with fetch API since curl might not be installed (e.g. Windows without curl)
    execSync('node -e "fetch(\'http://127.0.0.1:11434\').then(r => process.exit(0)).catch(e => process.exit(1))"', { timeout: 2000 });
    isRunning = true;
  } catch {
    // Fallback to curl
    const checkService = spawnSync("curl", ["-s", "-I", "http://127.0.0.1:11434"], { timeout: 2000 });
    if (checkService.status === 0 || (checkService.stdout && checkService.stdout.toString().includes("200 OK"))) {
      isRunning = true;
    }
  }
  
  if (!isRunning) {
    throw new Error("Ollama service not responding.");
  }
  console.log("✔ Ollama service is active and running.");
} catch {
  console.error("\n❌ Error: Ollama service is NOT running.");
  console.log("👉 Please start the Ollama application on your machine and run this setup script again.\n");
  process.exit(1);
}

// 3. Pull recommended LLM model
console.log(`\n[Step 2/4] Pulling Ollama model: '${recommendedModel}'...`);
console.log("   (This might take several minutes depending on your internet connection)");
try {
  const pullProcess = spawnSync("ollama", ["pull", recommendedModel], { stdio: "inherit" });
  if (pullProcess.status !== 0) {
    throw new Error(`Failed to pull model '${recommendedModel}'.`);
  }
  console.log(`✔ Successfully fetched model: ${recommendedModel}`);
} catch (err) {
  console.error(`❌ Warning: Failed to automatically pull model: ${err.message}`);
  console.log(`   You can manually download it later by running: ollama pull ${recommendedModel}`);
}

// 4. Install codebase-memory-mcp globally
console.log("\n[Step 3/4] Installing 'codebase-memory-mcp' globally...");
try {
  const mcpInstall = spawnSync("npm", ["install", "-g", "codebase-memory-mcp"], { stdio: "inherit", shell: process.platform === "win32" });
  if (mcpInstall.status !== 0) {
    throw new Error("npm install failed");
  }
  console.log("✔ codebase-memory-mcp installed successfully.");
} catch (err) {
  console.error("❌ Error: Failed to install codebase-memory-mcp globally.");
  console.log("👉 Try running: sudo npm install -g codebase-memory-mcp");
  console.log("   Or use the manual installer scripts from their repository.\n");
  process.exit(1);
}

// 5. Install dependencies and compile Local Code Reviewer CLI
console.log("\n[Step 4/4] Setting up Local Code Reviewer CLI...");
try {
  console.log("[Setup] Running npm install...");
  spawnSync("npm", ["install"], { stdio: "inherit", shell: process.platform === "win32" });
  
  console.log("[Setup] Building project (compiling TypeScript)...");
  spawnSync("npm", ["run", "build"], { stdio: "inherit", shell: process.platform === "win32" });
  
  console.log("[Setup] Linking CLI globally via npm link...");
  spawnSync("npm", ["link"], { stdio: "inherit", shell: process.platform === "win32" });

  console.log("\n✔ Local Code Reviewer successfully compiled and linked globally.");
} catch (err) {
  console.error(`❌ Error during Local Code Reviewer compilation: ${err.message}`);
  process.exit(1);
}

console.log("\n=======================================================");
console.log("🎉      SETUP COMPLETED SUCCESSFULLY!                 ");
console.log("=======================================================\n");
console.log("You can now run the reviewer from any git repository using:");
console.log("   local-review");
console.log(`\nDefault model configured: ${recommendedModel}`);
console.log("Enjoy your private and local agentic code reviews!\n");

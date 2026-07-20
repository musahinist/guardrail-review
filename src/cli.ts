#!/usr/bin/env node

import { Command } from "commander";
import pc from "picocolors";
import * as fs from "fs";
import * as path from "path";
import { runReview } from "./orchestrator/reviewer.js";
import { isRepositoryClean } from "./orchestrator/git.js";

const program = new Command();

// Default Ollama context window size (128k tokens) to fit large codebase context,
// git diffs, static analysis outputs, and multi-turn agent conversations.
const MAX_CONTEXT_SIZE = 262144;     // Upper bound (256k tokens) — prevents accidental OOM from excessively large context.
const DEFAULT_CONTEXT_SIZE = 131072; 
const DEFAULT_REVIEWER_TURNS = Infinity;   // Unlimited turns by default. Loop is capped by physical context size buffer.
const DEFAULT_CRITIC_TURNS = Infinity;     // Unlimited turns by default.
const DEFAULT_TIMEOUT = 30000;      // 30 seconds execution timeout for external processes and tool calls.
const DEFAULT_REPORT_FILE = ".review_report.md";

program
  .name("local-review")
  .description("Privacy-first, local AI Code Reviewer CLI powered by Ollama and MCP")
  .version("1.0.0")
  .option("-b, --branch <branch>", "Target git branch or commit to compare against", "main")
  .option("-a, --all", "Inspect the entire codebase from scratch", false)
  .option("-m, --model <model>", "Ollama model name to use", "ornith:35b")
  .option("-s, --staged", "Inspect only staged git changes", false)
  .option("-c, --context <size>", `Ollama context window size to use (default: ${DEFAULT_CONTEXT_SIZE})`, (val) => {
    const num = parseInt(val, 10);
    if (isNaN(num) || num <= 0 || num > MAX_CONTEXT_SIZE) {
      throw new Error(`Context size must be an integer between 1 and ${MAX_CONTEXT_SIZE}.`);
    }
    return num;
  }, DEFAULT_CONTEXT_SIZE)
  .option("-t, --timeout <ms>", `Execution timeout in milliseconds for processes/tool calls (default: ${DEFAULT_TIMEOUT})`, (val) => {
    const num = parseInt(val, 10);
    if (isNaN(num) || num <= 0) {
      throw new Error("Timeout must be a positive integer.");
    }
    return num;
  }, DEFAULT_TIMEOUT)
  .option("-o, --output <file>", `Path to save the generated markdown review report (default: ${DEFAULT_REPORT_FILE})`, DEFAULT_REPORT_FILE)
  .option("--max-reviewer-turns <number>", `Maximum turns for the Reviewer agent (default: unlimited)`, (val) => {
    if (val.toLowerCase() === "unlimited" || val.toLowerCase() === "infinity") {
      return Infinity;
    }
    const num = parseInt(val, 10);
    if (isNaN(num) || num <= 0) {
      throw new Error("Reviewer turns must be a positive integer or 'unlimited'.");
    }
    return num;
  }, DEFAULT_REVIEWER_TURNS)
  .option("--max-critic-turns <number>", `Maximum turns for the Critic agent (default: unlimited)`, (val) => {
    if (val.toLowerCase() === "unlimited" || val.toLowerCase() === "infinity") {
      return Infinity;
    }
    const num = parseInt(val, 10);
    if (isNaN(num) || num <= 0) {
      throw new Error("Critic turns must be a positive integer or 'unlimited'.");
    }
    return num;
  }, DEFAULT_CRITIC_TURNS)
  .action(async (options) => {
    try {
      console.log(pc.cyan(`\n======================================================`));
      console.log(pc.cyan(`       🤖 LOCAL CODE REVIEWER (Ornith + MCP)          `));
      console.log(pc.cyan(`======================================================\n`));

      console.log(`[CLI] Repository Clean Status: ${isRepositoryClean() ? pc.green("Clean") : pc.yellow("Dirty")}\n`);

      const startTime = Date.now();
      
      const report = await runReview({
        targetBranch: options.all ? "all" : options.branch,
        model: options.model,
        onlyStaged: options.staged,
        contextSize: Number(options.context) ?? DEFAULT_CONTEXT_SIZE,
        maxReviewerTurns: options.maxReviewerTurns,
        maxCriticTurns: options.maxCriticTurns,
        timeout: options.timeout,
        onToken: (token) => {
          process.stdout.write(pc.white(token));
        }
      });

      console.log(pc.cyan(`\n\n======================================================`));
      
      if (!report || report.trim().length === 0) {
        throw new Error("Generated review report is empty or model failed to respond.");
      }
      
      // Save report to file
      const resolvedOutput = options.output;
      const outputPath = path.resolve(resolvedOutput);
      const parentDir = path.dirname(outputPath);
      
      // Security Check: Resolve physical symlinks and check containment BEFORE creating any directory
      const resolvedCwd = fs.realpathSync(process.cwd());
      let current = parentDir;
      while (current && !fs.existsSync(current)) {
        current = path.dirname(current);
      }
      const resolvedParentDir = current ? fs.realpathSync(current) : "";
      
      const relative = path.relative(resolvedCwd, resolvedParentDir);
      if (!resolvedParentDir || relative.startsWith("..")) {
        throw new Error("Security Error: Output path must reside inside the project root directory.");
      }
      
      // Create directory only after path validation passes
      if (!fs.existsSync(parentDir)) {
        fs.mkdirSync(parentDir, { recursive: true });
      }
      
      fs.writeFileSync(outputPath, report, "utf-8");
      
      const duration = ((Date.now() - startTime) / 1000).toFixed(1);
      console.log(pc.green(`✔ Review completed successfully in ${duration}s!`));
      console.log(pc.green(`📝 Detailed report saved to: ${pc.underline(outputPath)}\n`));
    } catch (error: any) {
      console.error(pc.red(`\n❌ Error occurred: ${error.message}\n`));
      process.exit(1);
    }
  });

await program.parseAsync(process.argv);

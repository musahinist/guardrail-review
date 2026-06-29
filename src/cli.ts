#!/usr/bin/env node

import { Command } from "commander";
import pc from "picocolors";
import * as fs from "fs";
import * as path from "path";
import { runReview } from "./orchestrator/reviewer.js";
import { isRepositoryClean } from "./orchestrator/git.js";

const program = new Command();

program
  .name("local-review")
  .description(" Yerel ve gizlilik odaklı, MCP destekli AI Kod Gözden Geçirme Aracı")
  .version("1.0.0")
  .option("-b, --branch <branch>", "Karşılaştırılacak hedef git dalı / commit", "main")
  .option("-m, --model <model>", "Kullanılacak Ollama modeli", "ornith:35b")
  .option("-s, --staged", "Sadece sahnelenmiş (staged) git değişikliklerini inceler", false)
  .option("-o, --output <file>", "İnceleme raporunun kaydedileceği dosya yolu", ".review_report.md")
  .action(async (options) => {
    try {
      console.log(pc.cyan(`\n======================================================`));
      console.log(pc.cyan(`       🤖 LOCAL CODE REVIEWER (Ornith + MCP)          `));
      console.log(pc.cyan(`======================================================\n`));

      console.log(`[CLI] Repository Clean Status: ${isRepositoryClean() ? pc.green("Clean") : pc.yellow("Dirty")}\n`);

      const startTime = Date.now();
      
      const report = await runReview({
        targetBranch: options.branch,
        model: options.model,
        onlyStaged: options.staged,
        onToken: (token) => {
          process.stdout.write(pc.white(token));
        }
      });

      console.log(pc.cyan(`\n\n======================================================`));
      
      // Save report to file
      const outputPath = path.resolve(options.output);
      fs.writeFileSync(outputPath, report, "utf-8");
      
      const duration = ((Date.now() - startTime) / 1000).toFixed(1);
      console.log(pc.green(`✔ İnceleme başarıyla tamamlandı! (${duration} saniye)`));
      console.log(pc.green(`📝 Detaylı rapor kaydedildi: ${pc.underline(outputPath)}\n`));
    } catch (error: any) {
      console.error(pc.red(`\n❌ Hata oluştu: ${error.message}\n`));
      process.exit(1);
    }
  });

program.parse(process.argv);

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
  .option("-a, --all", "Tüm kod tabanını baştan aşağı inceler", false)
  .option("-m, --model <model>", "Kullanılacak Ollama modeli", "ornith:35b")
  .option("-s, --staged", "Sadece sahnelenmiş (staged) git değişikliklerini inceler", false)
  .option("-c, --context <size>", "Kullanılacak Ollama bağlam (context) boyutu", (val) => {
    const num = parseInt(val, 10);
    if (isNaN(num) || num <= 0 || num > 131072) {
      throw new Error("Bağlam boyutu 1 ile 131072 arasında bir tam sayı olmalıdır.");
    }
    return num;
  }, 32768)
  .option("-o, --output <file>", "İnceleme raporunun kaydedileceği dosya yolu", ".review_report.md")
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
        contextSize: Number(options.context) || 32768,
        onToken: (token) => {
          process.stdout.write(pc.white(token));
        }
      });

      console.log(pc.cyan(`\n\n======================================================`));
      
      if (!report || report.trim().length === 0) {
        throw new Error("Gözden geçirme raporu boş üretildi veya model yanıt vermedi.");
      }
      
      // Save report to file
      const outputPath = path.resolve(options.output);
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
        throw new Error("Güvenlik Hatası: Rapor çıktısı sadece proje dizini içerisinde bir konuma kaydedilebilir.");
      }
      
      // Create directory only after path validation passes
      if (!fs.existsSync(parentDir)) {
        fs.mkdirSync(parentDir, { recursive: true });
      }
      
      fs.writeFileSync(outputPath, report, "utf-8");
      
      const duration = ((Date.now() - startTime) / 1000).toFixed(1);
      console.log(pc.green(`✔ İnceleme başarıyla tamamlandı! (${duration} saniye)`));
      console.log(pc.green(`📝 Detaylı rapor kaydedildi: ${pc.underline(outputPath)}\n`));
    } catch (error: any) {
      console.error(pc.red(`\n❌ Hata oluştu: ${error.message}\n`));
      process.exit(1);
    }
  });

await program.parseAsync(process.argv);

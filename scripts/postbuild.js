import * as fs from "fs";
import * as path from "path";

const cliPath = path.resolve("dist/cli.js");

try {
  if (fs.existsSync(cliPath)) {
    if (process.platform !== "win32") {
      fs.chmodSync(cliPath, 0o755);
      console.log(`[Postbuild] Successfully set executable permissions on ${cliPath}`);
    } else {
      console.log(`[Postbuild] Windows platform detected. Skipping chmodSync permissions setting (NTFS limitation).`);
    }
  } else {
    console.warn(`[Postbuild] Warning: dist/cli.js not found.`);
  }
} catch (error) {
  console.error(`[Postbuild] Failed to set permissions: ${error.message}`);
  process.exit(1);
}

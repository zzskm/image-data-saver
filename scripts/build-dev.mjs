import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SRC = path.join(ROOT, "src");
const TMP = path.join(ROOT, "dist", ".dev-src");
const OUT = path.join(ROOT, "dist");

fs.rmSync(TMP, { recursive: true, force: true });
fs.cpSync(SRC, TMP, { recursive: true });

const manifestPath = path.join(TMP, "manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
manifest.name = `${manifest.name} (Dev)`;
manifest.browser_specific_settings.gecko.id = "image-data-saver-dev@zzskm.github.io";
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

try {
  const args = [
    "--yes",
    "web-ext",
    "build",
    "-s",
    TMP,
    "-a",
    OUT,
    "--filename",
    "image_data_saver_dev-{version}.zip",
    "--overwrite-dest"
  ];
  if (process.platform === "win32") {
    execFileSync("cmd.exe", ["/d", "/s", "/c", "npx", ...args], { stdio: "inherit" });
  } else {
    execFileSync("npx", args, { stdio: "inherit" });
  }
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}

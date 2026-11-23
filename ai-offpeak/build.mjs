/**
 * 打包脚本（无第三方依赖）。
 *
 *   node build.mjs
 *
 * 产物默认写到 `~/.cache/chrome-plugins/ai-offpeak/`，不放在仓库目录里，
 * 避免构建产物污染源码目录。可用 AI_OFFPEAK_OUT 覆盖：
 *
 *   AI_OFFPEAK_OUT=/some/dir node build.mjs
 *
 * 产物：
 *   chrome/                            可直接「加载已解压的扩展程序」
 *   ai-offpeak-chrome.zip           manifest.json 位于根目录，便于上传/归档
 *   ai-offpeak-chrome-unpacked.zip  带一层文件夹，用于小范围分发
 */
import { cpSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

const NAME = "ai-offpeak";
const RUNTIME_FILES = [
  "manifest.json",
  "background.js",
  "harvest.js",
  "clock.js",
  "data.js",
  "cost.js",
  "popup.html",
  "popup.css",
  "popup.js",
  "icons",
  "content",
];

const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
const root = process.env.AI_OFFPEAK_OUT || join(homedir(), ".cache", "chrome-plugins", NAME);
const out = join(root, "chrome");
const stage = join(root, ".stage");
const flatZip = join(root, `${NAME}-chrome.zip`);
const unpackedZip = join(root, `${NAME}-chrome-unpacked.zip`);

rmSync(out, { recursive: true, force: true });
rmSync(stage, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

for (const file of RUNTIME_FILES) {
  cpSync(file, join(out, file), { recursive: true });
}

// 根目录带 manifest.json 的 zip，便于归档或上传
rmSync(flatZip, { force: true });
execFileSync("zip", ["-qrX", flatZip, ".", "-x", ".DS_Store", "*/.DS_Store"], { cwd: out });

// 小范围分发：解压后得到 ai-offpeak/ 文件夹
cpSync(out, join(stage, NAME), { recursive: true });
rmSync(unpackedZip, { force: true });
execFileSync("zip", ["-qrX", unpackedZip, NAME, "-x", "*.DS_Store"], { cwd: stage });
rmSync(stage, { recursive: true, force: true });

console.log(`built v${manifest.version}`);
console.log(`  ${out}/`);
console.log(`  ${flatZip}`);
console.log(`  ${unpackedZip}`);

#!/usr/bin/env node
/**
 * scripts/build-exe.js
 * 
 * Standalone Windows Executable (.exe) Packager for ShaderStudio.
 * 
 * Compiles src-tauri into a native standalone release desktop application
 * with an embedded WebView2 window, native dialogs, and system tray.
 * Outputs ShaderStudio.exe to the workspace root.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

// Ensure rustc has adequate thread stack for LTO and macro expansion on Windows MSVC
process.env.RUST_MIN_STACK = process.env.RUST_MIN_STACK || "67108864";

// ANSI Color Helpers
const colors = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  green: "\x1b[32m",
  cyan: "\x1b[36m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  dim: "\x1b[2m",
};

function logStep(step, message) {
  console.log(`\n${colors.bold}${colors.cyan}[Step ${step}]${colors.reset} ${message}`);
}

function logSuccess(message) {
  console.log(`  ${colors.green}✓${colors.reset} ${message}`);
}

function logError(message) {
  console.error(`  ${colors.red}✗${colors.reset} ${message}`);
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(2)} kB`;
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}

function getDirSizeBytes(dirPath) {
  let total = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) total += getDirSizeBytes(full);
    else if (entry.isFile()) total += fs.statSync(full).size;
  }
  return total;
}

function runCommand(command, args, cwd = ROOT) {
  const line = [command, ...args].join(" ");
  console.log(`  ${colors.dim}$ ${line}${colors.reset}`);
  const startTime = Date.now();

  const env = {
    ...process.env,
    RUST_MIN_STACK: "67108864",
  };

  const res = process.platform === "win32"
    ? spawnSync(line, { cwd, stdio: "inherit", shell: true, env })
    : spawnSync(command, args, { cwd, stdio: "inherit", env });

  const duration = ((Date.now() - startTime) / 1000).toFixed(2);
  if (res.status !== 0) {
    logError(`Command failed with exit code ${res.status} (${duration}s)`);
    process.exit(res.status || 1);
  }
  logSuccess(`Completed in ${duration}s`);
}

async function main() {
  const totalStart = Date.now();

  console.log(`\n${colors.bold}${colors.cyan}================================================================${colors.reset}`);
  console.log(`  ${colors.bold}ShaderStudio Native Desktop Executable Builder (Tauri v2)${colors.reset}`);
  console.log(`${colors.bold}${colors.cyan}================================================================${colors.reset}`);

  // Step 1: Build the native desktop binary
  logStep(1, "Compiling Native Desktop Application (Tauri release)");
  runCommand("npx", ["tauri", "build", "--no-bundle"]);

  // Step 2: Copy binary to workspace root
  logStep(2, "Packaging Executable Deliverables");
  const targetExe = path.join(
    ROOT,
    "src-tauri",
    "target",
    "release",
    "shaderstudio-desktop.exe"
  );

  if (!fs.existsSync(targetExe)) {
    logError(`Could not find compiled binary at: ${targetExe}`);
    process.exit(1);
  }

  const rootExe = path.join(ROOT, "ShaderStudio.exe");
  fs.copyFileSync(targetExe, rootExe);

  const exeStat = fs.statSync(rootExe);
  logSuccess(`Created root executable: ShaderStudio.exe (${formatBytes(exeStat.size)})`);

  const distDir = path.join(ROOT, "dist");
  const distBudget = 15 * 1024 * 1024;
  let distSummary = "unknown";
  if (fs.existsSync(distDir)) {
    const distBytes = getDirSizeBytes(distDir);
    distSummary = `${formatBytes(distBytes)} / 15.00 MB target`;
    if (distBytes < distBudget) {
      logSuccess(`Embedded web bundle (dist/): ${distSummary}`);
    } else {
      console.log(`  ${colors.yellow}⚠ Warning:${colors.reset} Embedded web bundle (dist/) is ${distSummary}`);
    }
  }

  const totalDuration = ((Date.now() - totalStart) / 1000).toFixed(2);
  console.log(`\n${colors.bold}${colors.green}================================================================${colors.reset}`);
  console.log(`  ${colors.bold}${colors.green}✓ Standalone Executable Successfully Generated in ${totalDuration}s!${colors.reset}`);
  console.log(`  File:     ${colors.bold}ShaderStudio.exe${colors.reset} (${formatBytes(exeStat.size)})`);
  console.log(`  Bundle:   ${distSummary}`);
  console.log(`  Features: Native Desktop Window (Auto Screen Size / Maximized), System Tray, Hardware Accelerated`);
  console.log(`${colors.bold}${colors.green}================================================================${colors.reset}`);
  console.log(`\n${colors.bold}How to Run:${colors.reset}`);
  console.log(`  1. Double-click ${colors.cyan}ShaderStudio.exe${colors.reset} in Windows Explorer.`);
  console.log(`  2. Or from terminal: ${colors.dim}.\\ShaderStudio.exe${colors.reset}\n`);
}

main().catch((err) => {
  console.error("Executable build failed:", err);
  process.exit(1);
});

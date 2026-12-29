#!/usr/bin/env node
// Lightweight repository checks with no extra dependencies: JavaScript syntax,
// strict LF line endings, a final newline, and no trailing whitespace.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const TEXT_FILE = /\.(?:css|html|js|json|md|mjs|svg|txt|webmanifest|ya?ml)$|(?:^|\/)(?:Dockerfile|LICENSE|\.\w*ignore)$/;
const SCRIPT_FILE = /\.m?js$/;

const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
  .split("\n")
  .filter(file => file && TEXT_FILE.test(file) && file !== "package-lock.json");

const problems = [];
for (const file of files) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") continue;
    throw error;
  }
  if (text.includes("\r")) problems.push(`${file}: use LF line endings`);
  if (text && !text.endsWith("\n")) problems.push(`${file}: missing final newline`);
  text.split("\n").forEach((line, index) => {
    if (/[ \t]+\r?$/.test(line)) problems.push(`${file}:${index + 1}: trailing whitespace`);
  });
  if (SCRIPT_FILE.test(file)) {
    try {
      execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
    } catch (error) {
      problems.push(`${file}: ${String(error.stderr).trim().split("\n").slice(0, 5).join("\n  ")}`);
    }
  }
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`Checked ${files.length} files`);

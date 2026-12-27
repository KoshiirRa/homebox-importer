#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { lookupBook } from "../src/books.js";
import { HomeboxClient } from "../src/homebox.js";
import { applyApprovedReport, enrichRpgBooks } from "../src/rpg-enrichment.js";

const USAGE = `Usage:
  enrich-rpg-books.mjs [--dry-run]
  enrich-rpg-books.mjs --write --apply-report=<approved-dry-run.json>
  enrich-rpg-books.mjs --write --unreviewed`;

// Runs before any HomeBox call: a mistyped option must never widen what gets written.
function parseCliArguments(argv) {
  const { values, tokens } = parseArgs({
    args: argv,
    options: {
      "dry-run": { type: "boolean" },
      write: { type: "boolean" },
      unreviewed: { type: "boolean" },
      "apply-report": { type: "string" }
    },
    strict: true,
    allowPositionals: false,
    tokens: true
  });
  const names = tokens.filter(token => token.kind === "option").map(token => token.name);
  const duplicate = names.find((name, index) => names.indexOf(name) !== index);
  if (duplicate) throw new Error(`--${duplicate} may only be given once`);

  const applyReportPath = values["apply-report"];
  const write = Boolean(values.write);
  if (applyReportPath !== undefined && (!applyReportPath.trim() || applyReportPath.startsWith("-"))) {
    throw new Error("--apply-report requires a report file path");
  }
  if (values["dry-run"] && write) throw new Error("Choose either --dry-run or --write");
  if (applyReportPath !== undefined && !write) throw new Error("--apply-report requires --write");
  if (values.unreviewed && !write) throw new Error("--unreviewed requires --write");
  if (values.unreviewed && applyReportPath !== undefined) throw new Error("Choose either --apply-report or --unreviewed");
  if (write && applyReportPath === undefined && !values.unreviewed) {
    throw new Error("--write requires --apply-report=<file>, or --unreviewed to write without a reviewed report");
  }
  return { write, applyReportPath };
}

let options;
try {
  options = parseCliArguments(process.argv.slice(2));
} catch (error) {
  console.error(`${error.message}\n\n${USAGE}`);
  process.exit(1);
}
const { write, applyReportPath } = options;

const homebox = new HomeboxClient({
  baseUrl: process.env.HOMEBOX_URL ?? "http://homebox:7745",
  apiKey: process.env.HOMEBOX_API_KEY
});
const concurrency = Math.max(1, Math.min(10, Number.parseInt(process.env.RPG_ENRICH_CONCURRENCY ?? "4", 10) || 4));
const lookupIsbn = isbn => lookupBook(isbn, fetch, {
  googleBooksApiKey: process.env.GOOGLE_BOOKS_API_KEY,
  hardcoverApiToken: process.env.HARDCOVER_API_TOKEN,
  isbnDbApiKey: process.env.ISBNDB_API_KEY,
  braveSearchApiKey: process.env.BRAVE_SEARCH_API_KEY
});

const report = applyReportPath
  ? await applyApprovedReport({ homebox, report: JSON.parse(await readFile(applyReportPath, "utf8")), concurrency })
  : await enrichRpgBooks({ homebox, lookupIsbn, write, concurrency });
console.log(JSON.stringify(report, null, 2));
if (report.errors.length) process.exitCode = 1;

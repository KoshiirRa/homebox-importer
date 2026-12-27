import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/enrich-rpg-books.mjs", import.meta.url));

async function setup(t) {
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    response.setHeader("content-type", "application/json");
    response.end("[]");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const directory = await mkdtemp(path.join(tmpdir(), "rpg-cli-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const report = path.join(directory, "approved.json");
  await writeFile(report, JSON.stringify({ mode: "dry-run" }));
  const run = args => new Promise(resolve => {
    // A minimal environment keeps real HomeBox and provider credentials out of the run.
    const env = { PATH: process.env.PATH, HOMEBOX_URL: `http://127.0.0.1:${server.address().port}` };
    execFile(process.execPath, [script, ...args], { env, timeout: 20_000 }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code ?? 1 : 0, stdout, stderr });
    });
  });
  return { requests, run, report };
}

test("invalid enrichment arguments make no HomeBox calls", async t => {
  const { requests, run, report } = await setup(t);
  const invalid = [
    ["--write"],
    ["--write", "--apply-report="],
    ["--write", "--apply-report", ""],
    ["--write", "--apply-report"],
    ["--write", "--apply-report", "--unreviewed"],
    ["--write", "--apply-reprot", report],
    ["--write", "--unreviewed", "--force"],
    ["--write", "--unreviewed", report],
    ["--write", "--unreviewed", `--apply-report=${report}`],
    ["--write", "--write", "--unreviewed"],
    ["--write", `--apply-report=${report}`, `--apply-report=${report}`],
    ["--write=false", "--unreviewed"],
    ["--dry-run", "--write", "--unreviewed"],
    ["--unreviewed"],
    [`--apply-report=${report}`],
    ["write"],
    ["--write", `--apply-report=${report}.missing`]
  ];
  for (const args of invalid) {
    const result = await run(args);
    assert.notEqual(result.code, 0, `expected ${JSON.stringify(args)} to fail`);
  }
  assert.deepEqual(requests, []);
});

test("a space-separated approved report stays in approved mode", async t => {
  const { requests, run, report } = await setup(t);
  for (const args of [["--write", "--apply-report", report], ["--write", `--apply-report=${report}`]]) {
    const result = await run(args);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).mode, "approved-report-write");
  }
  assert.deepEqual(requests, [], "an empty approved report must not trigger an inventory scan");
});

test("dry run and explicitly unreviewed write are accepted", async t => {
  const { run } = await setup(t);
  for (const [args, mode] of [[[], "dry-run"], [["--dry-run"], "dry-run"], [["--write", "--unreviewed"], "write"]]) {
    const result = await run(args);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).mode, mode);
  }
});

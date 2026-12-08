// OCCT backend benchmark runner. Usage:
//   node spike/occt8/bench.mjs --out spike/occt8/results/<label>.json [--runs 5] [--only a,b]
// Each run of each case is its own child process (case.mjs). A run that exceeds
// its timeout is killed and recorded as "timed out". Reports the median of every
// numeric field across the successful runs.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : true]);
  return acc;
}, []));
const RUNS = Number(args.runs ?? 5);
const OUT = args.out;

// [case, runs, timeoutMs]
const PLAN = [
  ["cold", RUNS, 120e3],
  ["plateHoles", RUNS, 300e3], ["unionChain", RUNS, 300e3],
  ["threadClearance", RUNS, 300e3], ["tappedBore", RUNS, 300e3],
  ["coincidentRaw", 1, 300e3], ["coincidentReplicad", 1, 300e3],
  ["partScrew", RUNS, 300e3], ["partPlanter", RUNS, 300e3], ["partGasket", RUNS, 300e3], ["partFilletedBox", RUNS, 300e3],
  ["fillet12", RUNS, 300e3], ["chamfer12", RUNS, 300e3], ["fillet48", RUNS, 300e3], ["chamfer48", RUNS, 300e3],
  ["fillet198", RUNS, 300e3], ["chamfer198", RUNS, 300e3],
  ["shellBox", RUNS, 300e3], ["shellFilleted", RUNS, 300e3],
  ["offsetGrow", RUNS, 300e3], ["offsetShrinkSphere", RUNS, 300e3], ["offsetFails", RUNS, 300e3], ["roundAllBox", RUNS, 300e3],
  ["meshThreaded", RUNS, 300e3], ["meshFilleted", RUNS, 300e3],
  ["stepRoundTrip", RUNS, 300e3],
  ["leakRaw", 1, 600e3], ["leakKernel", 1, 600e3], ["leakThread", 1, 600e3],
];

function runOnce(name, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--expose-gc", path.join(HERE, "case.mjs"), name], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    const timer = setTimeout(() => { child.kill("SIGKILL"); resolve({ case: name, ok: false, timedOut: true, ms: timeoutMs }); }, timeoutMs);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      const line = out.split("\n").find((l) => l.startsWith("@@RESULT "));
      if (line) resolve(JSON.parse(line.slice(9)));
      else resolve({ case: name, ok: false, exitCode: code, signal, error: (err || out).slice(-800) });
    });
  });
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

const only = args.only ? new Set(String(args.only).split(",")) : null;
const results = {};
for (const [name, runs, timeoutMs] of PLAN) {
  if (only && !only.has(name)) continue;
  const all = [];
  for (let i = 0; i < runs; i++) {
    const r = await runOnce(name, timeoutMs);
    all.push(r);
    process.stderr.write(`${name} #${i + 1}: ${r.ok ? `${r.ms.toFixed(0)} ms` : r.timedOut ? "TIMED OUT" : `FAIL ${r.error?.slice(0, 200)}`}\n`);
    if (r.timedOut) break; // one timeout is the answer
  }
  const good = all.filter((r) => r.ok);
  const summary = { runs: all.length, ok: good.length, timedOut: all.some((r) => r.timedOut) };
  if (good.length) {
    for (const key of Object.keys(good[0])) {
      if (typeof good[0][key] === "number") summary[key] = median(good.map((r) => r[key]));
      else if (!(key in summary)) summary[key] = good[0][key];
    }
    summary.msAll = good.map((r) => Math.round(r.ms));
  } else summary.error = all[all.length - 1]?.error;
  results[name] = summary;
}

const payload = { date: new Date().toISOString(), node: process.version, platform: `${process.platform}-${process.arch}`, results };
if (OUT) { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(payload, null, 2)); }
console.log(JSON.stringify(payload, null, 2));

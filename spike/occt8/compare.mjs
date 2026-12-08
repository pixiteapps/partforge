// node spike/occt8/compare.mjs <before.json> <after.json> → a markdown before/after table.
import fs from "node:fs";
const [a, b] = process.argv.slice(2).map((f) => JSON.parse(fs.readFileSync(f, "utf8")).results);
const fmtMs = (r) => (!r ? "—" : r.timedOut ? "timed out (>300 s)" : r.ok ? `${(r.ms / 1000).toFixed(r.ms < 10000 ? 2 : 1)} s` : "failed");
const mb = (x) => (Number.isFinite(x) ? `${(x / 1048576).toFixed(0)}` : "—");
const vol = (r) => (r?.volume !== undefined ? r.volume.toFixed(3) : r?.threw !== undefined ? (r.threw ? "throws" : "builds") : "");
const rows = ["| case | OCCT 7.6 | OCCT 8.0.1 | ratio | heap MB 7.6 → 8 | result 7.6 | result 8 |", "|---|---:|---:|---:|---|---|---|"];
for (const name of Object.keys(a)) {
  const x = a[name], y = b[name];
  if (name.startsWith("leak")) continue;
  const ratio = x?.ok && y?.ok ? `${(y.ms / x.ms).toFixed(2)}×` : "";
  rows.push(`| ${name} | ${fmtMs(x)} | ${fmtMs(y)} | ${ratio} | ${mb(x?.heapAfter)} → ${mb(y?.heapAfter)} | ${vol(x)} | ${vol(y)} |`);
}
console.log(rows.join("\n"));
for (const name of Object.keys(a).filter((n) => n.startsWith("leak"))) {
  const per = (r) => { const s = r?.samples; if (!s) return "—"; const [i0, h0] = s[1] ?? s[0], [i1, h1] = s[s.length - 1]; return `${((h1 - h0) / (i1 - i0) / 1024).toFixed(1)} KB/op (heap ${mb(s[0][1])} → ${mb(h1)} MB)`; };
  console.log(`\n${name}: 7.6 ${per(a[name])}; 8.0.1 ${per(b[name])}`);
}

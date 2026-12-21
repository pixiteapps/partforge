import { sourceIndex, sourceLinks } from "./source-map.js";

// Display cache key only. Never use names, dimensions or the delivery job ID
// as graph identity. Two independent accumulators keep long chains bounded.
export function fingerprint(data) {
  const text = JSON.stringify(data);
  let a = 2166136261,
    b = 5381;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ text.charCodeAt(i);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

export function graphContext(nodes, part, source, params) {
  let links = new Map();
  try {
    if (source) links = sourceLinks(sourceIndex(source)(part), nodes);
  } catch {
    /* The entry module can delegate to an imported helper. */
  }
  const keys = new Map(),
    records = new Map(),
    groups = new Map();
  for (const node of nodes) {
    if (!node.id) continue;
    const offset = links.get(node.id);
    const line = offset == null ? -1 : source.lastIndexOf("\n", offset) + 1;
    const end = offset == null ? -1 : source.indexOf("\n", offset);
    const call =
      line < 0
        ? undefined
        : source
            .slice(Math.max(line, offset - 120), Math.min(end < 0 ? source.length : end, offset + 200))
            .trim();
    const snippet = line < 0 ? undefined : source.slice(Math.max(0, offset - 175), offset + 220).trim();
    const inputs = node.inputs.map((i) => [i.role, keys.get(i.id)]);
    const base = fingerprint([node.op, node.label, call, node.parameterKeys, node.derivedKeys, inputs]);
    keys.set(node.id, base);
    if (!groups.has(base)) groups.set(base, []);
    groups.get(base).push(node.id);
    const values = Object.fromEntries(
      (node.parameterKeys ?? [])
        .map((k) => [k, params[k]])
        .filter(
          ([, v]) =>
            typeof v === "boolean" || Number.isFinite(v) || (typeof v === "string" && v.length <= 80),
        ),
    );
    records.set(node.id, {
      id: node.id,
      op: node.op,
      label: node.label,
      inputs: node.inputs,
      usedBy: [],
      args: node.args,
      values,
      derived: node.derivedValues,
      snippet,
    });
    for (const input of node.inputs) records.get(input.id)?.usedBy.push(node.id);
  }
  // Where a helper repeats, bind its occurrences to this specific structural
  // revision. Never carry a positional match into an edited or reordered graph.
  const revision = fingerprint([source, [...keys], nodes.map((n) => n.inputs)]);
  for (const [base, ids] of groups) {
    for (const id of ids) {
      const r = records.get(id);
      r.key = ids.length === 1 && links.has(id) ? base : fingerprint([revision, base, id]);
    }
  }
  return records;
}

import { fingerprint } from "./context.js";
import { sourceDocument, displayLinks } from "./source-map.js";

const clip = (s, limit) => s.length <= limit ? s : s.slice(0, limit - 1) + "…";
const summary = (n) => n.label ? n.label + " (" + n.op + ")" : n.op + " #" + n.id;

export function referenceable(n) {
  return !!n?.id && !n.pattern && !n.copy && !["output","reference"].includes(n.op);
}

// Work from the authored graph, independent of which cards happen to be
// expanded, visible or named by the assistant. Build lazily on user action.
export function referenceIndex(graph, folded, groups, editor) {
  const { part, source, sourceFiles } = editor;
  const owners = new Map(), users = new Map(), sites = new Map();
  for (const f of graph.features ?? []) for (const id of f.nodeIds) owners.set(id, f.name);
  let documentSource = source;
  const anchors = new Map();
  if (source) {
    try {
      const doc = sourceDocument(source, sourceFiles);
      documentSource = doc.source;
      const calls = doc.index(part);
      const ends = new Map();
      for (const sites of calls.values()) for (const site of sites) ends.set(site.start, site.end);
      const offsets = displayLinks(calls, graph.nodes, folded.cards, groups, graph.patterns);
      for (const group of groups.values()) {
        const matches = calls.get("feature")?.filter(c => c.name === group.label);
        if (matches?.length === 1) offsets.set(group.id, matches[0].start);
      }
      for (const [id, offset] of offsets) {
        const file = doc.files?.findLast(f => f.offset <= offset);
        const end = ends.get(offset);
        if (id > 0 && end != null) anchors.set(id, fingerprint(doc.source.slice(offset, Math.min(end, offset + 512))));
        sites.set(id, { file: file?.path ?? "part.js", offset: offset - (file?.offset ?? 0) });
      }
    } catch { /* Graph-only references still work for unparseable source. */ }
  }
  const keys = new Map(), matches = new Map();
  function register(n, data) {
    const key = fingerprint([part, data]);
    keys.set(n.id, key);
    matches.set(key, matches.has(key) ? null : n.id);
  }
  for (const n of folded.nodes) {
    for (const i of n.inputs) {
      if (!users.has(i.id)) users.set(i.id, []);
      users.get(i.id).push(n);
    }
    register(n, [owners.get(n.id), n.op, n.label, sites.get(n.id)?.file, anchors.get(n.id),
      n.parameterKeys, n.derivedKeys, n.inputs.map(i => [i.role, keys.get(i.id)])]);
  }
  for (const group of groups.values()) {
    register(group, ["feature", group.label, sites.get(group.id)?.file, group.description]);
  }
  // Indistinguishable occurrences are addressable only in the same graph.
  const revision = fingerprint([documentSource, [...keys]]);
  return {
    reference(n, title) {
      const key = keys.get(n.id);
      if (!key || !referenceable(n)) return null;
      const feature = n.op === "feature";
      // Visible inputs can point to collapsed groups instead of authored operations.
      const params = editor.parameters();
      const inputs = folded.cards.get(n.id)?.inputs ?? [];
      const details = feature
        ? [n.description, "Operations: " + n.members.slice(0, 16).map(summary).join(" → "),
            n.previewId && "Result: " + summary(folded.cards.get(n.previewId))]
        : ["Arguments: " + clip(JSON.stringify(n.args), 300),
            ...inputs.slice(0, 6).map(i => {
              const input = folded.cards.get(i.id);
              return i.role + ": " + summary(input) + " " + clip(JSON.stringify(input.args), 100);
            }),
            users.has(n.id) && "Used by: " + users.get(n.id).slice(0, 4).map(summary).join(", ")];
      if (n.parameterKeys?.length) details.push("Parameters: " + n.parameterKeys.slice(0, 10)
        .map(k => k + "=" + params[k]).join(", "));
      return {
        kind: feature ? "feature" : "operation", part, id: n.id, op: n.op,
        label: clip(n.displayName || n.label || n.hole?.title || title + " #" + n.id, 120),
        feature: owners.get(n.id)?.slice(0, 120), site: sites.get(n.id),
        key, revision, unique: matches.get(key) === n.id,
        details: clip(details.filter(Boolean).join("\n"), 1100),
      };
    },
    resolve(ref) {
      if (ref.part !== part || !ref.key) return null;
      if (ref.revision === revision && keys.get(ref.id) === ref.key) return ref.id;
      return ref.unique ? matches.get(ref.key) ?? null : null;
    },
  };
}

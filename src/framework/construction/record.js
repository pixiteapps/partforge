import { screwHoleDimensions, screwProfile } from "../geometry/screw-hole.js";
import { patternHook } from "../geometry/pattern-hook.js";
import { labelSections, profileRecorder } from "./profiles.js";
import { newReadSink, orderedReads } from "../read-recorder.js";
import { recordedParams } from "../part-model.js";
import { outlineInfo } from "./outline.js";
import { featureInfo } from "../geometry/feature.js";
import { graphSignature } from "./signature.js";

// Trace author calls, never kernel internals. Each call gets its own handle:
// even two calls returning the same cached solid have distinct parents.
const plain = v => Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null;
const geometry = v => v?._shape2d || typeof v?.toMesh === "function";

function summary(value, refs, depth = 0) {
  if (refs.has(value)) return "#" + refs.get(value).id;
  if (typeof value === "string") return value.slice(0, 80);
  if (typeof value === "function") return "function";
  if (!value || typeof value !== "object") return value;
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return value.byteLength + " bytes";
  if (Array.isArray(value) && value.length > 6) return value.length + " items";
  if (depth >= 3 || (!Array.isArray(value) && !plain(value))) return "…";
  if (Array.isArray(value)) return value.map(v => summary(v, refs, depth + 1));
  return Object.fromEntries(Object.keys(value).slice(0, 12).map(k => [k, summary(value[k], refs, depth + 1)]));
}

// Capture only the selected result, while its backend handle is still live.
// Packed profile rings keep holes distinct and give the cache an exact byte cost.
function snapshot(result) {
  if (result._shape2d) {
    const ring = points => Float64Array.from(points.flat());
    return { regions: result.toRegions().map(({ outer, holes }) => [ring(outer), ...holes.map(ring)]) };
  }
  if (result.isEmpty?.()) return { positions: new Float32Array() };
  const { positions, normals, indices, edges } = result.toMesh({ quality: "preview" });
  return { positions, normals, indices, edges };
}

export function recordConstruction(kernel, build, p = {}, d = {}, target, attribution, nudged) {
  const sink = newReadSink({ log: true });
  const { log } = sink;
  const rec = recordedParams({ p, d }, sink);
  let cursor = 0;
  // Method lookup precedes argument evaluation. Prefer those reads (skipping
  // preceding branch guards). Fall back to locals prepared since the previous
  // call, e.g. a batch of contours. Nested calls consume their own reads.
  function dependencies(start, profileReads) {
    const entries = log.slice(start < log.length ? Math.max(cursor, start) : cursor);
    cursor = log.length;
    // A helper can take {...d, wall:p.wall, ...}. The enumeration makes
    // orderedReads decline attribution. Keep only the explicit raw reads
    // after that spread for the profile inspector, never for rebuilds.
    if (profileReads && entries.includes("*")) {
      const last = entries.findLastIndex(e => e?.path);
      if (last > entries.lastIndexOf("*")) {
        profileReads.prepared = [...new Set(entries.slice(last+1).filter(e => typeof e === "string"))];
      }
    }
    const derivedKeys = [...new Set(entries.flatMap(e => e?.path ? [e.path] : []))];
    const reliable = entries.filter(e => !e?.path || nudged?.depsForPath(e.path)
      || attribution?.depsOf?.has(e.path.split(".")[0]));
    // orderedReads ranks newest first. Reverse to retain argument order.
    const ordered = orderedReads(reliable.reverse(), { attribution, nudged }) ?? [];
    const parameterKeys = ordered.filter(key => !nudged?.uncertain?.has(key) || entries.includes(key));
    const values = derivedKeys.flatMap(key => {
      const value = Object.getOwnPropertyDescriptor(d, key)?.value;
      return Number.isFinite(value) || typeof value === "boolean" ? [[key, value]] : [];
    });
    return { parameterKeys, derivedKeys, derivedValues: Object.fromEntries(values) };
  }
  let preview;
  const refs = new WeakMap();
  const nodes = [];
  const features = [];
  const patterns = [];
  function beginPattern(seed, raw) {
    const start = nodes.length;
    // Recorded operations are positive integers. A half-step uniquely names
    // this helper call without consuming an operation ID.
    const id = start + 1.5;
    return (out, options) => {
      const instances = out.map(copy => refs.get(copy).id);
      const internals = nodes.slice(start);
      const nodeIds = internals.map(n => n.id);
      const offsets = internals.filter(n => n.op === "translate").map(n => n.args[0]);
      // For a Z-axis orbit only infer a pitch circle from an explicitly
      // translated, origin-centred cylinder. Its tessellated bounds can lie.
      if (options.kind === "circular" && options.radius == null && options.axis === "Z" &&
          ["at","translate"].includes(seed.op) && nodes[seed.inputs[0]?.id-1]?.op === "cylinder") {
        const [x,y] = seed.args[0];
        const dx = x-options.center[0], dy = y-options.center[1];
        options.pitchRadius = Math.hypot(dx,dy);
        options.orbitStart = Math.atan2(dy,dx)*180/Math.PI;
      }
      patterns.push({ ...options, id, seed: seed.id, instances, nodeIds, offsets });
      if (target?.id !== id) return;
      // Translation-only copies can share the exact same mesh and edges.
      if (offsets.length === out.length && !internals.some(n => n.op === "rotate")) {
        const mesh = snapshot(raw);
        preview = { instances: offsets.map(translation => ({ ...mesh, translation })) };
      } else {
        preview = { instances: out.map(copy => snapshot(refs.get(copy).raw)) };
      }
    };
  }
  let inFeature = false;
  function feature(options, callback) {
    if (inFeature) return kernel.feature(options, callback);
    const info = featureInfo(options);
    const start = nodes.length;
    const firstRead = log.length;
    inFeature = true;
    try {
      const result = kernel.feature(info, callback);
      const output = refs.get(result)?.id;
      if (nodes.length > start) {
        const nodeIds = nodes.slice(start).map(n => n.id);
        // Include feature-local reads made outside individual kernel calls
        // (helper setup and branch guards). Never consume the per-op cursor.
        const reads = log.slice(firstRead).filter(e => !e?.path || nudged?.depsForPath(e.path)
          || attribution?.depsOf?.has(e.path.split(".")[0]));
        const keys = orderedReads(reads, { attribution, nudged }) ?? [];
        const parameterKeys = keys.filter(key => !nudged?.uncertain?.has(key) || reads.includes(key));
        features.push({ ...info, nodeIds, output, parameterKeys });
      }
      return result;
    } finally { inFeature = false; }
  }
  const recordProfiles = profileRecorder(nodes, refs, target);
  function wrap(handle, receiver) {
    return new Proxy(handle, {
      get(t, op) {
        if (!receiver && op === "feature") return feature;
        if (receiver && op === patternHook) return () => beginPattern(receiver, t);
        const fn = Reflect.get(t, op);
        if (typeof fn !== "function" || typeof op !== "string" || op.startsWith("_")) return fn;
        const start = log.length;
        return (...args) => {
          const inputs = receiver ? [{ id: receiver.id, role: "body" }] : [];
          // Preserve untouched arrays and objects, especially large profile data.
          function unwrap(v, role, depth = 0) {
            if (!v || typeof v !== "object") return v;
            const ref = refs.get(v);
            if (ref) {
              inputs.push({ id: ref.id, role });
              return ref.raw;
            }
            const outline = outlineInfo(v);
            if (outline) {
              const id = nodes.length + 1;
              nodes.push({ id, op: "outline", ...dependencies(start), label: outline.label, inputs: [],
                args: [{ ...summary(outline.parameters, refs), points: v.length }] });
              refs.set(v, { id, raw: v });
              inputs.push({ id, role });
              if (id === target?.id) preview = { regions: [[Float64Array.from(v.flat())]] };
              return v;
            }
            if (depth >= 4 || (!Array.isArray(v) && !plain(v))) return v;
            let copy;
            for (const key of Object.keys(v)) {
              const next = unwrap(v[key], Array.isArray(v) ? role : key, depth + 1);
              if (next !== v[key]) {
                copy ??= Array.isArray(v) ? v.slice() : { ...v };
                copy[key] = next;
              }
            }
            return copy ?? v;
          }
          const raw = args.map(a => unwrap(a, /^cut/.test(op) ? "tool" : "input"));
          // Preserve the positioned operand before the backend consumes it.
          // Batch 2D cuts also accept raw contours with no graph node of their own.
          let ghosts;
          if (nodes.length + 1 === target?.id && ["cut","cutAll","intersect","union"].includes(op)) {
            const operands = !receiver ? raw[0].slice(1) : op === "cutAll" ? raw[0] : [raw[0]];
            ghosts = operands.map(v => snapshot(geometry(v) ? v : kernel.shape2d(v)))
              .filter(g => g.positions?.length || g.regions?.length);
          }
          const result = fn.apply(t, raw);
          if (!geometry(result)) return result;
          const profileReads = {};
          const reads = dependencies(start, profileReads);
          let section, note;
          try {
            section = recordProfiles(op, args, raw, receiver, t, inputs, reads, profileReads.prepared);
            if (section?.preview) preview = section.preview;
          } catch {
            note = "Unable to draw this profile. The operation result is still available.";
          }
          const id = nodes.length + 1;
          const node = { id, op, inputs, ...reads, ...section?.info, args: args.map(a => summary(a, refs)) };
          // Keep calculated titles out of identity and saved-name keys.
          if (op === "screwHole") node.hole = screwHoleDimensions(raw[0]);
          if (note) node.note = note;
          cursor = log.length;
          if (["implicit", "subdiv", "import"].includes(op)) node.note = "Compound geometry shown as one operation";
          nodes.push(node);
          if (id === target?.id) {
            preview = snapshot(result);
            if (section?.overlays) preview.overlays = section.overlays;
            if (node.hole) {
              preview.screw = true;
              preview.ghosts = [snapshot(kernel.revolve({profile:screwProfile(node.hole)}))];
            }
            if (ghosts?.length) preview.ghosts = ghosts;
          }
          const proxy = wrap(result, node);
          refs.set(proxy, { id, raw: result });
          return proxy;
        };
      },
    });
  }
  const result = build(wrap(kernel), rec.p, rec.d);
  const output = refs.get(result)?.id;
  if (!output) throw new Error("No traceable solid returned by this build");
  const used = new Set([output]);
  for (let i = nodes.length - 1; i >= 0; i--) {
    if (used.has(nodes[i].id)) for (const input of nodes[i].inputs) used.add(input.id);
  }
  const graph = { output, nodes: nodes.filter(n => used.has(n.id)) };
  const live = features.map(f => ({ ...f, nodeIds: f.nodeIds.filter(id => used.has(id)) }))
    .filter(f => f.nodeIds.length);
  if (live.length) graph.features = live.map((f,i) => ({ ...f, id: i+1 }));
  const active = patterns.filter(p => p.instances.some(id => used.has(id)));
  if (active.length) {
    for (const f of graph.features ?? []) {
      const members = new Set(f.nodeIds);
      for (const pattern of active) if (pattern.instances.some(id => members.has(id))) pattern.feature = f.id;
    }
    graph.patterns = active;
  }
  labelSections(graph.nodes);
  if (target && (!preview || (!used.has(target.id) && !active.some(p => p.id === target.id)) || target.signature !== graphSignature(graph))) {
    throw new Error("Construction changed. Select the operation again.");
  }
  return { solid: refs.get(result).raw, graph, preview };
}

// Inspection-only data. Never substitute sampled rings into the author's build.
import { extrusionFrame } from "../geometry/extrusion-frame.js";
import { profileBounds } from "../geometry/contour-ops.js";
import { tessellateProfile } from "../geometry/profile.js";
import { regularPolygon } from "../geometry/polygon.js";
import { resolveSweepStations } from "../geometry/sweep.js";

const lofts = new Set(["loft", "loftSmooth"]);
const singles = new Set(["extrude", "revolve", "sweep", "screwSweep"]);

function sample(profile, segments) {
  const regions = profile._shape2d
    ? profile._regions
    : Array.isArray(profile) && profile[0]?.outer
      ? profile
      : [profile];
  return regions.map((region) => {
    const { outer, holes } = tessellateProfile(region, segments);
    return [outer, ...holes];
  });
}

function profilePreview(profile) {
  return { regions: sample(profile, 96).map((region) => region.map((r) => Float64Array.from(r.flat()))) };
}

// Do not construct Paper paths for dense polygonal lofts and gears.
function bounds(profile) {
  if (!Array.isArray(profile?.[0])) return profileBounds(profile);
  const min = [Infinity, Infinity],
    max = [-Infinity, -Infinity];
  for (const point of profile)
    for (let i = 0; i < 2; i++) {
      min[i] = Math.min(min[i], point[i]);
      max[i] = Math.max(max[i], point[i]);
    }
  return { min, max };
}

// Bound the total number of vertices on the wire, including holes. Never
// silently fill omitted holes: fall back to dimensions for very complex art.
function thumbnail(profile, radial) {
  const { min, max } = bounds(profile);
  if (!min || !max || ![...min, ...max].every(Number.isFinite)) throw Error("Empty profile");
  const regions = sample(profile, 32);
  const count = regions.reduce((sum, r) => sum + r.length, 0);
  const limit = Math.floor(256 / count);
  const rings =
    limit < 3
      ? []
      : regions.flatMap((region) =>
          region.map((points) => {
            const n = Math.min(points.length, limit);
            return Array.from({ length: n }, (_, i) =>
              points[Math.floor((i * points.length) / n)].slice(0, 2),
            );
          }),
        );
  return { min, max, radial, rings };
}

function polygon(section, smooth) {
  if (section.polygon) return section.polygon;
  if (!smooth) return regularPolygon(section.sides, section.radius);
  // Smooth loft's shorthand starts at +X, ordinary loft's at +Y.
  return Array.from({ length: section.sides }, (_, i) => {
    const a = (i * 2 * Math.PI) / section.sides;
    return [Math.cos(a) * section.radius, Math.sin(a) * section.radius];
  });
}

// Each preview plane maps local (u,v) to origin + u*x + v*y in model space.
function plane(op, options, section) {
  if (section) {
    const angle = ((section.rotate ?? 0) * Math.PI) / 180;
    const c = Math.cos(angle),
      s = Math.sin(angle),
      scale = section.scale ?? 1;
    const [x, y] = Array.isArray(scale) ? scale : [scale, scale];
    return { origin: [0, 0, section.z], x: [c * x, s * x, 0], y: [-s * y, c * y, 0] };
  }
  if (op === "sweep") {
    // Probe the same affine station map even for a closed, mitered start.
    const delta = 1e-4;
    const [origin, a, b] = resolveSweepStations(
      [
        [0, 0],
        [delta, 0],
        [0, delta],
      ],
      options.path,
      options,
    ).stations[0];
    const axis = (p) => p.map((v, i) => (v - origin[i]) / delta);
    return { origin, x: axis(a), y: axis(b) };
  }
  if (op === "extrude") return extrusionFrame(options.plane, options.offset);
  return { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1] };
}

export function profileRecorder(nodes, refs, target) {
  // Separate from the recorder's handle table. A point array can also be
  // used as unrelated data (e.g. a path) and may change between calls.
  const shared = new WeakMap();
  return function record(op, args, raw, receiver, handle, inputs, reads, prepared) {
    if (!lofts.has(op) && !singles.has(op)) return;
    const isLoft = lofts.has(op);
    const radial = op === "revolve" || op === "screwSweep";
    const field = op === "loftSmooth" ? "sections" : "rings";
    const sections = isLoft ? (raw[0]?.[field] ?? raw[0]) : [null];
    const options =
      receiver || raw[0]?.profile
        ? (raw[0] ?? {})
        : op === "sweep"
          ? { ...raw[2], path: raw[1] }
          : (raw[1] ?? {});
    const descriptors = sections.map((section, i) => {
      const value = section
        ? polygon(section, op === "loftSmooth")
        : receiver
          ? handle
          : (raw[0]?.profile ?? raw[0]);
      const authored = section ? (args[0][field] ?? args[0])[i].polygon : (args[0]?.profile ?? args[0]);
      const ref = receiver ?? refs.get(authored) ?? refs.get(authored?.outer);
      const key = ref ? null : JSON.stringify(value);
      const prior = shared.get(value);
      const existing = ref ?? (prior?.key === key ? prior : null);
      const source = ref && authored?.outer && refs.has(authored.outer) ? authored.outer : value;
      const drawing = (existing && nodes[existing.id - 1].profile) ?? thumbnail(source, radial);
      return { section, value, existing, drawing, key };
    });
    let preview;
    const links = [];
    for (const [i, { value, existing, drawing, key, section }] of descriptors.entries()) {
      // Recheck for a profile repeated within this same loft.
      const prior = shared.get(value);
      const ref = existing ?? (prior?.key === key ? prior : null);
      let node = ref && nodes[ref.id - 1];
      if (!node) {
        const id = nodes.length + 1;
        node = { id, op: "profile", inputs: [], ...reads, args: [{ min: drawing.min, max: drawing.max }] };
        if (prepared?.length) {
          node.parameterKeys = prepared;
          node.prepared = true;
        }
        nodes.push(node);
        shared.set(value, { id, key });
        if (target?.id === id) preview = profilePreview(value);
      }
      node.profile = drawing;
      if (radial) drawing.radial = true;
      links.push({ id: node.id, role: section ? "section " + (i + 1) : "profile" });
    }
    if (isLoft) inputs.splice(0, inputs.length, ...links);
    else if (!inputs.some((input) => input.id === links[0].id)) inputs.unshift(links[0]);
    const info = {};
    if (isLoft) info.sectionCount = sections.length;
    if (op === "revolve") info.degrees = options.degrees ?? 360;
    if (op === "extrude") info.height = options.h ?? raw[1];
    let overlays;
    if (target?.id === nodes.length + 1) {
      overlays = descriptors.map(({ value, section }) => ({
        ...profilePreview(value),
        ...plane(op, options, section),
        degrees: info.degrees,
      }));
    }
    return { preview, overlays, info };
  };
}

// A common shell starts with a revolved blank and subtracts a second
// revolution, sometimes clipped to a box. Never rename a shared section.
export function labelSections(nodes) {
  const index = new Map(nodes.map((n) => [n.id, n]));
  const uses = new Map();
  for (const n of nodes) for (const { id } of n.inputs) uses.set(id, (uses.get(id) ?? 0) + 1);
  function radial(node) {
    if (node?.op !== "revolve" || uses.get(node.id) !== 1) return;
    const profile = index.get(node.inputs[0]?.id);
    if (profile?.op === "profile" && uses.get(profile.id) === 1) return profile;
  }
  for (const n of nodes) {
    const input = (role) => index.get(n.inputs.find((i) => i.role === role)?.id);
    if (n.op === "cut") {
      const blank = radial(input("body"));
      const tool = input("tool");
      const cavity = radial(
        tool?.op === "intersect" && uses.get(tool.id) === 1 ? index.get(tool.inputs[0]?.id) : tool,
      );
      if (blank && cavity) {
        blank.label = "Outer profile";
        cavity.label = "Cavity profile";
        // Some helpers unpack both sets of dimensions before the first
        // revolution. Present these as shared controls, not exact reads.
        if (blank.prepared && !cavity.parameterKeys.length) {
          blank.sharedShell = cavity.sharedShell = true;
          cavity.parameterKeys = blank.parameterKeys;
        }
      }
    }
    if (n.sectionCount) {
      n.inputs.forEach(({ id }, i) => {
        const profile = index.get(id);
        if (profile?.op === "profile" && uses.get(id) === 1) profile.label = "Section " + (i + 1);
      });
    }
  }
}

// photoView: a part drawn from the camera a photo was taken with, for a host to lay over the
// photo. partforge never sees the photo: it gets the photo's size and pairs of matching spots,
// or the name of a camera saved in the part's `photos` block. The browser's worker, a server
// sandbox and an eval runner all call this one function, so the same request gives the same
// answer: always the view at the part's DEFAULT params, never the ones a user has on screen.
//
// pointInView: the point of the part under a spot on one of its canonical renders. That is how
// a pair can name a spot on a render in place of a point in mm.
//
// What goes wrong is answered as `{ ok: false, error }`, worded for the agent that asked, with
// pairs numbered from 1. DOM-free, three-free and node:-free like the rest of the oracle.

import { resolveDefaultView } from "../default-view.js";
import { isNumbers, projectPoint } from "../geometry/photo-camera.js";
import { loadMeshFieldBuilder } from "../geometry/implicit/mesh-field-loader.js";
import { isJobLoopError } from "../job-errors.js";
import { describeKernelThrow } from "../kernel-error.js";
import { lineMeshes } from "../lines/meshes.js";
import { normalizeLines } from "../lines/read.js";
import { withNamedDisplay } from "../materials/named-display.js";
import { resolveParams } from "../part-model.js";
import { readPhoto } from "../photos.js";
import { getRenderStyle } from "../renderStyles.js";
import { makeCamera } from "../softrender/camera.js";
import { drawnOpacity, renderStyled } from "../softrender/index.js";
import { boundsOf, modelToWorld, styleFraming } from "../style-camera.js";
import { CANONICAL_VIEWS } from "../view-angles.js";
import { buildView } from "./build.js";
import { buildBVH } from "./bvh.js";
import { pngDataUrl } from "./profile-draw/png.js";
import { solveCamera } from "./solve-camera.js";

const PAIRS = [6, 24];
const MAX_PHOTO_SIDE = 8192;
const MAX_PICTURE_SIDE = 2048; // the renderer works at twice the size: about 600 MB here
const DEFAULT_EDGE = 1024;
const MARKED_SIDE = 1024;
const SLACK = 0.02; // of the model's diagonal: a surface this close to a point is the point's own

const ANGLES = CANONICAL_VIEWS.join(", ");
const quoted = (names) => names.map((n) => JSON.stringify(n)).join(", ");
const isObject = (v) => v !== null && typeof v === "object";
const isSpot = (v) => isNumbers(v, 2) && v.every((c) => c >= 0 && c <= 1);
/** An object without its null fields: a caller that fills in every field sends null for the ones it leaves out. */
const given = (o) => Object.fromEntries(Object.entries(o).filter(([, value]) => value !== null));
const inRange = (v, max) => Number.isFinite(v) && v >= 1 && v <= max;

/**
 * One view of a part as renderStyled takes it, `[{ name, mesh, display, opacity }]`: every
 * sub-part, then a tube for every declared line. The meshes outlive the build, which is freed.
 * `opacity` maps a sub-part's name to 0 (not drawn) to 1.
 */
export async function viewSubpartList(kernel, part, view, params = {}, opacity = {}) {
  part = withNamedDisplay(part);
  // Own-key lookups only — a part named "constructor" must not inherit a value
  // off Object.prototype and vanish from the render.
  const opacityOf = (name) => {
    if (!Object.hasOwn(opacity ?? {}, name)) return 1;
    const v = Number(opacity[name]);
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1; // a junk value renders solid
  };
  await loadMeshFieldBuilder(); // a k.implicit `solid` leaf's builder: it builds the caller's part
  let built;
  try { built = buildView(kernel, part, view, params); }
  catch (e) {
    try { kernel.cleanup?.(); } catch { /* a trap leaves the kernel corrupt: `e` is what to report */ }
    throw e;
  }
  kernel.cleanup?.(); // meshes are JS-owned: safe after cleanup
  const subparts = built.map((b) => ({ name: b.name, mesh: b.mesh, display: part.parts?.[b.name]?.display, opacity: opacityOf(b.name) }));
  // A declared rope is drawn as a tube after the sub-parts: a display mesh, no feature
  // edges, never exported. A part with no `lines` block derives nothing extra.
  if (normalizeLines(part).length) {
    const { d } = resolveParams(part, params);
    for (const l of lineMeshes(part, view, d)) {
      if (l.mesh) subparts.push({ name: l.name, mesh: { ...l.mesh, edges: new Float32Array(0) }, display: l.display, opacity: 1 });
    }
  }
  return subparts;
}

/** The drawn meshes to cast rays at, in the part's frame. `dir` has length 1, and so `t` is in mm. */
function surfaceOf(subparts) {
  const drawn = subparts.filter((sp) => sp.mesh?.positions?.length && drawnOpacity(sp) > 0).map((sp) => sp.mesh);
  const box = boundsOf(drawn.map((mesh) => mesh.positions));
  const indexes = drawn.map(buildBVH);
  return {
    diagonal: box ? Math.hypot(...box.max.map((c, i) => c - box.min[i])) : 0,
    /** How far along the ray the nearest surface is, or null. */
    cast(origin, dir, range) {
      let nearest = null;
      for (const index of indexes) {
        const hit = index.raycast(origin, dir, range);
        if (hit && (nearest === null || hit.t < nearest)) nearest = hit.t;
      }
      return nearest;
    },
  };
}

/** `(view, at) => point | null` on the canonical cad renders `aspect` wide for 1 high. */
function picker(subparts, surface, aspect) {
  const style = getRenderStyle("cad");
  const meshes = subparts.map((sp) => modelToWorld(sp.mesh?.positions ?? []));
  const cameras = new Map();
  const cameraOf = (view) => {
    if (!cameras.has(view)) {
      const { pose, fov } = styleFraming(style, view, meshes, { aspect });
      cameras.set(view, makeCamera(pose, { fov, width: aspect, height: 1 }));
    }
    return cameras.get(view);
  };
  const toModel = ([x, y, z]) => [x, -z, y]; // modelToWorld's inverse
  return (view, [u, v]) => {
    const camera = cameraOf(view);
    const ray = toModel(camera.ray(u * aspect, v));
    const length = Math.hypot(...ray);
    const dir = ray.map((c) => c / length);
    const from = toModel(camera.position);
    const t = surface.cast(from, dir);
    return t === null ? null : from.map((c, k) => c + t * dir[k]);
  };
}

/**
 * The point of the part, mm, under the spot `at` ([u, v], fractions from the top left) of its
 * canonical `view` render; null when the spot is on the background. `subparts` is what was
 * drawn, `[{ mesh, display?, opacity? }]`, and `aspect` the render's width over its height.
 */
export function pointInView({ subparts, view, at, aspect = 1 }) {
  if (!CANONICAL_VIEWS.includes(view)) throw new Error(`pointInView: view must be one of ${ANGLES}`);
  return picker(subparts, surfaceOf(subparts), aspect)(view, at);
}

/**
 * Whether the solved camera looks at the model from behind the points. A point tells only
 * when the model covers it from one side alone, along the line from the camera: covered on the
 * camera's side it is a point of the far side, covered on neither it is in plain sight. One
 * covered on both sides, such as the middle of a hole, is inside the part and hidden from
 * everywhere, so it says nothing.
 */
function fromBehind(surface, camera, points) {
  const slack = SLACK * surface.diagonal;
  let far = 0, seen = 0;
  for (const point of points) {
    const line = point.map((c, k) => c - camera.from[k]);
    const distance = Math.hypot(...line);
    const dir = line.map((c) => c / distance);
    if (surface.cast(camera.from, dir, { tMax: distance - slack }) === null) seen++;
    else if (surface.cast(point, dir, { tMin: slack }) === null) far++;
  }
  return far > seen;
}

/** What is wrong with one pair, or null. */
function pairProblem(pair) {
  if (!isObject(pair)) return "must be { photo, point } or { photo, view, at }";
  const { photo, point, view, at } = pair;
  if (!isSpot(photo)) return "photo must be two numbers from 0 to 1, fractions of the photo from its top left";
  const onRender = view !== undefined || at !== undefined;
  if (point !== undefined && onRender) return "give either point, or view and at, not both";
  if (!onRender) return isNumbers(point, 3) ? null : "point must be three finite numbers [x, y, z] in millimetres, or give view and at in its place";
  if (!CANONICAL_VIEWS.includes(view)) return `view must be one of the renders ${ANGLES}`;
  return isSpot(at) ? null : "at must be two numbers from 0 to 1, fractions of the render from its top left";
}

/** What is wrong with an align request, as far as it shows before the build, or null. */
function alignProblem({ pairs, fov, width, height, maxEdge }) {
  const [least, most] = PAIRS;
  if (!Array.isArray(pairs)) return `pairs must be a list of ${least} to ${most} pairs, each { photo: [u, v], point: [x, y, z] } or { photo: [u, v], view, at: [u, v] }`;
  if (pairs.length < least || pairs.length > most) return `give ${least} to ${most} pairs, spread over the model: got ${pairs.length}`;
  for (let i = 0; i < pairs.length; i++) {
    const problem = pairProblem(pairs[i]);
    if (problem) return `pair ${i + 1}: ${problem}`;
  }
  if (!inRange(width, MAX_PHOTO_SIDE) || !inRange(height, MAX_PHOTO_SIDE)) return `width and height must be the photo's size, 1 to ${MAX_PHOTO_SIDE} pixels each`;
  if (!inRange(maxEdge, MAX_PICTURE_SIDE)) return `maxEdge must be from 1 to ${MAX_PICTURE_SIDE} pixels`;
  if (fov !== undefined && !(Number.isFinite(fov) && fov >= 1 && fov <= 150)) return "fov must be a vertical angle of view from 1 to 150 degrees; leave it out when the lens is not known";
  return null;
}

/** The view at the part's defaults, `{ subparts }`, or `{ error }` when it does not build. */
async function buildDefaults(kernel, part, view) {
  let subparts;
  try { subparts = await viewSubpartList(kernel, part, view); }
  catch (thrown) {
    if (isJobLoopError(thrown)) throw thrown;
    const e = describeKernelThrow(thrown, { evidence: kernel._throwEvidence?.(thrown) });
    return { error: `the view ${JSON.stringify(view)} did not build at the part's default params, so fix that first: ${String(e?.message || e)}` };
  }
  if (!subparts.some((sp) => sp.mesh.positions.length)) return { error: `the view ${JSON.stringify(view)} has nothing to draw at the part's default params: name another view` };
  return { subparts };
}

/** The part as the camera sees it, on a clear background. */
async function drawFrom(subparts, camera, size) {
  const { rgba } = renderStyled(subparts, { view: { camera }, size, background: "transparent" });
  return pngDataUrl(rgba, ...size);
}

const pixels = (...sides) => sides.map((side) => Math.max(1, Math.round(side)));

async function alignPhoto(kernel, part, request) {
  const { fov, width, height, maxEdge = DEFAULT_EDGE } = request;
  const pairs = Array.isArray(request.pairs) ? request.pairs.map((pair) => (isObject(pair) ? given(pair) : pair)) : request.pairs;
  const problem = alignProblem({ pairs, fov, width, height, maxEdge });
  if (problem) return { error: problem };
  const view = request.view ?? resolveDefaultView(part);
  const views = Object.keys(part.views ?? {});
  if (!views.includes(view)) return { error: view === null ? "the part declares no views" : `the part has no view ${JSON.stringify(view)} (it has: ${quoted(views)})` };

  const { subparts, error } = await buildDefaults(kernel, part, view);
  if (error) return { error };
  const surface = surfaceOf(subparts);
  const pick = picker(subparts, surface, 1);
  const solvable = pairs.map(({ photo, point, view: angle, at }) => ({ photo, point: point ?? pick(angle, at) }));
  const missed = pairs.flatMap(({ view: angle }, i) => (solvable[i].point ? [] : [`pair ${i + 1} (${angle})`]));
  if (missed.length) return { error: `these spots are on the background of their render, not on the model: ${missed.join(", ")}. Move each onto the model, a little inside its edge` };

  const solved = solveCamera({ pairs: solvable, width, height, fov });
  if (solved.error) return solved;
  const { camera, misses } = solved;
  if (fromBehind(surface, camera, solvable.map((p) => p.point))) {
    return { error: "the camera that fits these pairs is on the far side of the model, where the model hides most of the points. Check the pairs for left and right or front and back swapped, and that each point in mm is on the side the photo shows; then add pairs at other depths" };
  }

  const scale = Math.min(1, maxEdge / Math.max(width, height));
  // Drawn at supersample 1: there may be seven, and at 2 four of them take over 3 s in a
  // browser on a part of 200k triangles.
  const marked = [];
  for (const angle of new Set(pairs.flatMap((p) => p.view ?? []))) {
    const { rgba } = renderStyled(subparts, { view: angle, style: "cad", size: [MARKED_SIDE, MARKED_SIDE], supersample: 1 });
    marked.push({
      angle, image: await pngDataUrl(rgba, MARKED_SIDE, MARKED_SIDE),
      marks: pairs.flatMap((p, i) => (p.view === angle ? [{ pair: i + 1, at: p.at }] : [])),
    });
  }
  return {
    view, camera, misses,
    ends: solvable.map(({ photo, point }) => ({ photo, model: projectPoint(camera, point) })),
    image: await drawFrom(subparts, camera, pixels(width * scale, height * scale)),
    marked,
  };
}

async function savedPhoto(kernel, part, { name, maxWidth, maxHeight }) {
  if (!inRange(maxWidth, MAX_PICTURE_SIDE) || !inRange(maxHeight, MAX_PICTURE_SIDE)) return { error: `maxWidth and maxHeight must be from 1 to ${MAX_PICTURE_SIDE} pixels each` };
  const photo = readPhoto(part, name);
  if (photo.error) return photo;
  const { subparts, error } = await buildDefaults(kernel, part, photo.view);
  if (error) return { error };
  const width = Math.min(maxWidth, maxHeight * photo.camera.aspect);
  return { name, ...photo, image: await drawFrom(subparts, photo.camera, pixels(width, width / photo.camera.aspect)) };
}

/**
 * Draw a part from a photo's camera: solved from `pairs`, or, given a `name`, read from the
 * part's `photos` block. Answers `{ ok: true, ... }` with the picture as a PNG data URL on a
 * clear background, or `{ ok: false, error }`. A null field is one left out. It throws only
 * what the worker's job loop handles itself (job-errors.js): the caller loads what is missing
 * or changes backend, and asks again.
 */
export async function photoView(kernel, part, request) {
  try {
    const asked = given(request ?? {});
    const { name, pairs } = asked;
    if (name !== undefined && pairs !== undefined) return { ok: false, error: "give either name, for a photo saved in the part, or pairs, to align one, not both" };
    const answer = await (name === undefined ? alignPhoto : savedPhoto)(kernel, part, asked);
    return answer.error ? { ok: false, error: answer.error } : { ok: true, ...answer };
  } catch (e) {
    if (isJobLoopError(e)) throw e;
    return { ok: false, error: `the part could not be drawn from the photo's camera: ${String(e?.message || e)}` };
  }
}

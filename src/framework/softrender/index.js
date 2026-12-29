// src/framework/softrender/index.js
// renderStyled: one view of a set of sub-part meshes in a named capture style
// (renderStyles.js), as raw sRGB RGBA. The CPU twin of the viewer's offscreen
// captures: same framing (style-camera.js), same lights and material model
// (shade.js), same contact shadow (contact-shadow.js). Encoding is the
// caller's. Opacity keeps the old contract: pre-blended toward the
// background, still occluding — real transparency is out of scope.
//
// `view` is an angle, or { camera }: a photo's camera (geometry/photo-camera.js). The picture
// is then what that camera sees, never reframed, so a point of the part lands where
// projectPoint puts it. Its shape comes from `size` alone, and `camera.aspect` is not read: give
// a size of the camera's shape. With any other, heights still agree with projectPoint and
// widths do not. A triangle or an edge line that reaches behind the camera is left out whole.
//
// `background: "transparent"` leaves the background out. A pixel's alpha is how much of it the
// model covers, edge lines included, 0 to 255 (a faded sub-part covers by its opacity). Its
// colour is straight, not premultiplied: the model's own, with no background in it, so nothing
// pale shows at the edges over a photo. Where alpha is 0 the colour is 0. There is no shadow.
import { getRenderStyle, srgbHexToLinear, SRGB8 } from "../renderStyles.js";
import { stylePose, cameraPose, sceneBoundsOf, modelToWorld, boundsOf } from "../style-camera.js";
import { validCamera } from "../geometry/photo-camera.js";
import { contactShadowMask, sampleShadowMask } from "../contact-shadow.js";
import { cadAppearance, hasAppearance } from "../materials/resolve.js";
import { makeCamera } from "./camera.js";
import { createGBuffer, rasterizeMesh } from "./raster.js";
import { prepareMaterial, prepareLights, shade } from "./shade.js";
import { drawEdges } from "./edges.js";

const NORMAL_SAME = 0.9995; // samples this aligned share one shading evaluation
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function renderStyled(subparts, { view, style = "cad", size = [1024, 1024], supersample = 2, edges = true, background } = {}) {
  const st = getRenderStyle(style);
  const angle = view ?? st.view ?? "iso";
  const [W, H] = size;
  const ss = Math.round(supersample);
  if (!Number.isFinite(ss) || ss < 1) throw new Error("renderStyled: supersample must be a positive integer");
  if (background !== undefined && background !== "transparent") throw new Error('renderStyled: background must be "transparent" or left out');
  const clear = background === "transparent";
  const fromCamera = typeof angle === "object" && Object.hasOwn(angle, "camera");
  const problem = fromCamera ? validCamera(angle.camera) : null;
  if (problem) throw new Error(`renderStyled: ${problem}`);
  const WS = W * ss, HS = H * ss;

  const parts = subparts.map((sp) => {
    const opacity = Number.isFinite(sp.opacity) ? clamp01(sp.opacity) : 1;
    const look = hasAppearance(sp.display) ? cadAppearance(sp.display) : { ...st.material, opacity: 1 };
    return {
      positions: modelToWorld(sp.mesh.positions ?? []),
      normals: sp.mesh.normals?.length ? modelToWorld(sp.mesh.normals) : null,
      indices: sp.mesh.indices,
      edges: sp.mesh.edges?.length ? modelToWorld(sp.mesh.edges) : null,
      opacity: opacity * (Number.isFinite(look.opacity) ? look.opacity : 1),
      material: prepareMaterial(look),
    };
  });
  // Framing counts EVERY sub-part, visible or not: a fade must not reframe.
  const box = boundsOf(parts.map((p) => p.positions));
  const framed = () => {
    const points = new Float32Array(parts.reduce((n, p) => n + p.positions.length, 0));
    parts.reduce((o, p) => { points.set(p.positions, o); return o + p.positions.length; }, 0);
    return stylePose(st, angle, box, { aspect: W / H, points });
  };
  const { pose, fov, sceneBounds } = fromCamera ? { ...cameraPose(angle.camera), sceneBounds: sceneBoundsOf(st, box) } : framed();
  const cam = makeCamera(pose, { fov, width: WS, height: HS });
  const visible = parts.map((p, i) => ({ ...p, owner: i })).filter((p) => p.opacity > 0);

  const gb = createGBuffer(WS, HS);
  for (const p of visible) rasterizeMesh(gb, cam, { positions: p.positions, normals: p.normals, indices: p.indices }, p.owner);

  // Blending toward black is premultiplying, so on a clear background everything below that
  // mixes with `bg` leaves premultiplied colour, and `alpha` holds what to divide it by.
  const bg = clear ? [0, 0, 0] : srgbHexToLinear(st.background);
  const alpha = clear ? new Float32Array(WS * HS) : null;
  if (alpha) for (let k = 0; k < alpha.length; k++) if (gb.owner[k] >= 0) alpha[k] = parts[gb.owner[k]].opacity;
  const lights = prepareLights(st.lights, pose);
  const color = new Float32Array(WS * HS * 3);

  // Shadow: only from visible geometry, only seen from above the floor.
  const mask = !clear && st.shadow && box && pose.position[1] > box.min[1]
    ? contactShadowMask(visible.map((p) => ({ positions: p.positions, indices: p.indices })), box, st.shadow)
    : null;

  const N = [0, 0, 0], V = [0, 0, 0], R = [0, 0, 0], tmp = new Float32Array(3);
  const paintBackground = (k, sx, sy) => {
    let a = 0;
    if (mask) {
      const r = cam.ray(sx, sy, R);
      if (r[1] < 0) {
        const t = (mask.y - cam.position[1]) / r[1];
        a = sampleShadowMask(mask, cam.position[0] + r[0] * t, cam.position[2] + r[2] * t) * st.shadow.opacity;
      }
    }
    color[k * 3] = bg[0] * (1 - a); color[k * 3 + 1] = bg[1] * (1 - a); color[k * 3 + 2] = bg[2] * (1 - a);
  };
  const surface = (k, owner, sx, sy, out, o) => {
    N[0] = gb.normal[k * 3]; N[1] = gb.normal[k * 3 + 1]; N[2] = gb.normal[k * 3 + 2];
    const r = cam.ray(sx, sy, R);
    const l = Math.hypot(r[0], r[1], r[2]);
    V[0] = -r[0] / l; V[1] = -r[1] / l; V[2] = -r[2] / l;
    const p = parts[owner];
    shade(N, V, p.material, lights, out, o);
    if (p.opacity < 1) for (let c = 0; c < 3; c++) out[o + c] = bg[c] + (out[o + c] - bg[c]) * p.opacity;
  };

  // Shade per output pixel; a pixel whose samples all belong to one sub-part
  // with near-identical normals is shaded once (most of the image), others
  // per sample (silhouettes, creases). Same picture, far fewer evaluations.
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const k0 = (y * ss) * WS + x * ss;
    const owner0 = gb.owner[k0];
    let uniform = owner0 >= 0;
    for (let j = 0; j < ss && uniform; j++) for (let i = 0; i < ss && uniform; i++) {
      const k = (y * ss + j) * WS + x * ss + i;
      if (gb.owner[k] !== owner0) uniform = false;
      else {
        const d = gb.normal[k * 3] * gb.normal[k0 * 3] + gb.normal[k * 3 + 1] * gb.normal[k0 * 3 + 1] + gb.normal[k * 3 + 2] * gb.normal[k0 * 3 + 2];
        if (d < NORMAL_SAME) uniform = false;
      }
    }
    if (uniform) {
      surface(k0, owner0, (x + 0.5) * ss, (y + 0.5) * ss, tmp, 0);
      for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) color.set(tmp, ((y * ss + j) * WS + x * ss + i) * 3);
    } else {
      for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) {
        const k = (y * ss + j) * WS + x * ss + i;
        const sx = x * ss + i + 0.5, sy = y * ss + j + 0.5;
        if (gb.owner[k] < 0) paintBackground(k, sx, sy);
        else surface(k, gb.owner[k], sx, sy, color, k * 3);
      }
    }
  }

  if (edges) {
    const edgeRgb = srgbHexToLinear(st.edges.color);
    const bias = sceneBounds.radius * 0.01;
    for (const p of visible) {
      const rgb = p.opacity < 1 ? edgeRgb.map((c, i) => bg[i] + (c - bg[i]) * p.opacity) : edgeRgb;
      drawEdges(color, gb, cam, p.edges, rgb, st.edges.opacity, st.edges.widthPx, ss, bias, alpha && { alpha, opacity: p.opacity });
    }
  }

  // Resolve: average linear samples (as an MSAA resolve does), quantize to a
  // linear byte, then the same sRGB LUT the viewer's readback uses.
  const rgba = new Uint8ClampedArray(W * H * 4);
  const inv = 1 / (ss * ss);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) {
      const k = (y * ss + j) * WS + x * ss + i, o = k * 3;
      r += color[o]; g += color[o + 1]; b += color[o + 2];
      if (alpha) a += alpha[k];
    }
    const q = (y * W + x) * 4;
    if (alpha) {
      rgba[q + 3] = Math.round(a * inv * 255);
      if (rgba[q + 3] === 0) continue; // the pixel stays 0, 0, 0, 0
      rgba[q] = SRGB8[Math.round(clamp01(r / a) * 255)];
      rgba[q + 1] = SRGB8[Math.round(clamp01(g / a) * 255)];
      rgba[q + 2] = SRGB8[Math.round(clamp01(b / a) * 255)];
      continue;
    }
    rgba[q] = SRGB8[Math.round(clamp01(r * inv) * 255)];
    rgba[q + 1] = SRGB8[Math.round(clamp01(g * inv) * 255)];
    rgba[q + 2] = SRGB8[Math.round(clamp01(b * inv) * 255)];
    rgba[q + 3] = 255;
  }
  return { width: W, height: H, rgba, view: angle };
}

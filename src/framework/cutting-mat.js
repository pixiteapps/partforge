// src/framework/cutting-mat.js
// The live CAD view's floor in an app (`createViewer(…, { floor: "mat" })`, which
// mount passes): a cutting mat the part sits on, ruled in the display unit, so a
// part's real size reads at a glance. Live-view only: the canonical captures
// and thumbnails never draw it.
//
// The mat comes in set sizes (matSpec) rather than growing with every slider
// step, so it stays a fixed thing the part changes on. Its picture is one 2-D
// canvas drawn in fractions of the ruled size, so every size has the same
// proportions; it is redrawn only when the size, unit or theme changes.
import * as THREE from "three";
import { MM_PER_IN } from "./units.js";

const MAT_THEMES = {
  light: { mat: "#dce9fc", edge: "#b4cdf5", minor: "rgba(255,255,255,.75)", major: "#ffffff", ink: "#355fb3", drop: "rgba(40,80,160,.25)" },
  dark: { mat: "#1e2736", edge: "#33425c", minor: "rgba(160,185,235,.10)", major: "rgba(160,185,235,.22)", ink: "#8ba9e0", drop: "rgba(0,0,0,.4)" },
};

// The picture's layout, as fractions of the ruled size: the ruled square, a
// margin round it for the numerals, and room outside for the drop shadow.
const MARGIN = 0.13;
const BLEED = 0.12;
const OUTER = 1 + 2 * (MARGIN + BLEED);
const TEXTURE_PX = 2048;
// The part takes at most this much of the ruled square before the next size up.
const MAX_COVER = 0.9;

// [size, cell, major]. Millimetres past the small sizes go up in even steps (mmSize);
// inches need their own ladder up to 12 in, since rulers divide an inch by halves.
const MM_SMALL = [[10, 1, 5], [20, 1, 5], [30, 1, 10], [40, 5, 10], [50, 5, 10]];
const IN_SMALL = [[1, 0.125, 0.5], [2, 0.25, 1], [4, 0.5, 1], [8, 0.5, 2]];
const IN_LADDER = [[12, 1, 3], [20, 1, 5], [40, 2, 10], [80, 5, 20]];

// 100 to 1000 mm in steps of 50, then the same again ten times bigger.
function mmSize(need) {
  let k = 1;
  while (need > 1000 * k) k *= 10;
  const size = Math.max(2, Math.ceil(need / (50 * k) - 1e-9)) * 50;
  return [[size, size <= 300 ? 10 : 50, size <= 300 ? 50 : size <= 600 ? 100 : 200], k];
}

/**
 * The numbered steps along a mat's edge: every `major`, and always the full size,
 * which need not be a whole number of them. A step too close to that last numeral
 * to be read beside it goes without its own.
 */
export function matNumerals({ size, major }) {
  const at = [];
  for (let i = 0; i * major < 0.88 * size; i++) at.push(i * major);
  return [...at, size];
}

/**
 * The mat for a part whose footprint is `footprint` mm across: the ruled size,
 * the cell and the numbered step, in `units` ("mm" | "in"), and the ruled size in mm.
 */
export function matSpec(footprint, units = "mm") {
  const inch = units === "in";
  const mmPer = inch ? MM_PER_IN : 1;
  const need = (Number.isFinite(footprint) && footprint > 0 ? footprint : 0) / mmPer / MAX_COVER;
  const answer = ([size, cell, major], k) => ({ units: inch ? "in" : "mm", size: size * k, cell: cell * k, major: major * k, sizeMm: size * k * mmPer });
  for (const row of inch ? IN_SMALL : MM_SMALL) if (row[0] >= need) return answer(row, 1);
  if (!inch) return answer(...mmSize(need));
  for (let k = 1; ; k *= 10) for (const row of IN_LADDER) if (row[0] * k >= need) return answer(row, k);
}

/**
 * Make a floor material paint before the part instead of being depth-tested
 * against it. The part's surface is pushed back in depth (polygonOffset, for its
 * edge lines), so a floor drawn after it won the last pixel along the base and
 * showed as a pale blue line there. Nothing of the part is ever under the mat,
 * so painting it first is exact. Blended, yet in three's opaque list (which draws
 * first, by renderOrder): hence custom blending with `transparent` off.
 */
export function paintUnderPart(material) {
  material.transparent = false;
  material.blending = THREE.CustomBlending; // NormalBlending's own factors
  material.blendSrc = THREE.SrcAlphaFactor;
  material.blendDst = THREE.OneMinusSrcAlphaFactor;
  material.blendSrcAlpha = THREE.OneFactor;
  material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  material.depthTest = false;
  material.depthWrite = false;
  return material;
}

function drawMat(ctx, spec, palette, px) {
  const u = px / OUTER; // one ruled size, in pixels
  const mm = u / 100;   // the drawing's own unit: a hundredth of it
  const edge = BLEED * u, side = (1 + 2 * MARGIN) * u, o = (BLEED + MARGIN) * u;
  ctx.clearRect(0, 0, px, px);
  ctx.save();
  ctx.shadowColor = palette.drop;
  ctx.shadowBlur = 7 * mm;
  ctx.shadowOffsetY = 1 * mm;
  ctx.fillStyle = palette.mat;
  ctx.beginPath();
  const far = edge + side, r = 6 * mm; // arcTo, not roundRect: Safari before 16 has none
  ctx.moveTo(edge + r, edge);
  ctx.arcTo(far, edge, far, far, r);
  ctx.arcTo(far, far, edge, far, r);
  ctx.arcTo(edge, far, edge, edge, r);
  ctx.arcTo(edge, edge, far, edge, r);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  ctx.lineWidth = 0.7 * mm;
  ctx.strokeStyle = palette.edge;
  ctx.stroke();

  const cells = Math.round(spec.size / spec.cell), perMajor = Math.round(spec.major / spec.cell);
  for (const major of [false, true]) {
    ctx.strokeStyle = major ? palette.major : palette.minor;
    ctx.lineWidth = (major ? 0.8 : 0.4) * mm;
    ctx.beginPath();
    for (let i = 0; i <= cells; i++) {
      if ((i % perMajor === 0 || i === cells) !== major) continue; // the far edge is always a heavy line
      const p = o + (i / cells) * u;
      ctx.moveTo(p, o); ctx.lineTo(p, o + u);
      ctx.moveTo(o, p); ctx.lineTo(o + u, p);
    }
    ctx.stroke();
  }

  // Numerals on the two edges nearest the default camera; the last one names the unit.
  ctx.fillStyle = palette.ink;
  ctx.font = `500 ${3.3 * mm}px "Geist Variable", system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const value of matNumerals(spec)) {
    const at = (value / spec.size) * u;
    const text = `${+value.toFixed(3)}${value === spec.size ? ` ${spec.units}` : ""}`;
    ctx.fillText(text, o + at, o + 1.065 * u);
    if (!value) continue; // the corner's 0 is already there
    ctx.save();
    ctx.translate(o + 1.065 * u, o + u - at);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(text, 0, 0);
    ctx.restore();
  }
}

/** The mat as a scene object. `onRedraw` is called when its picture changed on its own (the font landed). */
export function createCuttingMat({ theme = "dark", units = "mm", anisotropy = 1, onRedraw } = {}) {
  const canvas = document.createElement("canvas");
  // No 2-D context (a headless DOM): a plain sheet in the mat's colour.
  let ctx = null;
  try { ctx = canvas.getContext("2d"); } catch { /* same */ }
  let texture = null;
  if (ctx) {
    canvas.width = canvas.height = TEXTURE_PX;
    texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = anisotropy;
  }
  // One-sided, so the part's underside is in plain view from below.
  const material = paintUnderPart(new THREE.MeshBasicMaterial({ map: texture, toneMapped: false }));
  const geometry = new THREE.PlaneGeometry(1, 1);
  geometry.rotateX(-Math.PI / 2);
  const object = new THREE.Mesh(geometry, material);
  object.name = "cutting-mat";
  object.renderOrder = -10; // before everything else

  let footprint = 0, spec = null, disposed = false;
  const palette = () => MAT_THEMES[theme] ?? MAT_THEMES.dark;
  function redraw() {
    object.scale.setScalar(spec.sizeMm * OUTER);
    if (ctx) {
      try {
        drawMat(ctx, spec, palette(), TEXTURE_PX);
        texture.needsUpdate = true;
        return;
      } catch (e) { // a floor is never worth the viewer: fall back to the plain sheet
        console.warn("partforge: cutting mat drawing failed", e);
        ctx = null;
        material.map = null;
        material.needsUpdate = true;
      }
    }
    material.color.set(palette().mat);
  }
  function update(next) {
    const changed = !spec || next.size !== spec.size || next.units !== spec.units;
    spec = next;
    if (changed) redraw();
    return changed;
  }
  update(matSpec(100 * MAX_COVER, units)); // a 100 mm mat until there is a part

  // Canvas text uses a web font only once it has loaded.
  const face = '500 40px "Geist Variable"';
  if (ctx && document.fonts?.load && !document.fonts.check?.(face)) {
    document.fonts.load(face).then((faces) => {
      if (disposed || !faces?.length) return;
      redraw();
      onRedraw?.();
    }, () => {});
  }

  return {
    object,
    /** Half the drawn sheet's width, mm. */
    get half() { return (spec.sizeMm * OUTER) / 2; },
    get spec() { return spec; },
    /** Fit a footprint (mm across). `shrink: false` only ever goes up a size. */
    fit(mm, { shrink = true } = {}) {
      const next = matSpec(mm, spec.units);
      if (!shrink && next.sizeMm < spec.sizeMm) return false;
      footprint = mm;
      return update(next);
    },
    setUnits(next) { return update(matSpec(footprint || 100 * MAX_COVER, next)); },
    setTheme(next) { if (next !== theme) { theme = next; redraw(); } },
    dispose() { disposed = true; geometry.dispose(); texture?.dispose(); material.dispose(); },
  };
}

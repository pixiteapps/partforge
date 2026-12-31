// src/framework/lint/rules-materials.js
// Appearance findings. All WARNINGS by design: a misspelled material must never
// block geometry, and the viewer already falls back (resolve.js). Pure — imports
// only three-free materials and sheet data (test/lint-purity.test.js).
import { warn } from "./finding.js";
import { PRESETS } from "../materials/presets.js";
import { ENVIRONMENTS } from "../materials/environments.js";
import { resolveMaterial, resolveEnvironmentId, OVERRIDE_RANGES } from "../materials/resolve.js";
import { suggest } from "../geometry/op-options.js";
import { sheetStockLook } from "../materials/sheet-look.js";
import { withNamedDisplay } from "../materials/named-display.js";
import { APPEARANCE_OVERRIDE_KEYS } from "../materials/overrides.js";
import { VIEW_STYLE_IDS } from "../view-looks.js";

const listedPresets = () => Object.keys(PRESETS);
const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const subParts = (part) => Object.entries(part?.parts ?? {}).filter(([, sp]) => sp && typeof sp === "object");
// The top-level `display` map's entries that name a declared sub-part
// (materials/named-display.js). The rest are display-unknown-sub-part's.
const namedEntries = (part) => (isObject(part?.display) ? Object.entries(part.display) : [])
  .filter(([name, entry]) => isObject(entry) && isObject(part.parts) && Object.hasOwn(part.parts, name) && isObject(part.parts[name]));
// Every display block as it is WRITTEN, with the path it is written at: each
// sub-part's own, then each named entry. `who` starts the finding's message.
const blocks = (part) => [
  ...subParts(part).map(([name, sp]) => ({ name, display: sp.display, path: `parts.${name}.display`, who: `sub-part "${name}"`, block: `sub-part "${name}" display` })),
  ...namedEntries(part).map(([name, entry]) => ({ name, display: entry, path: `display.${name}`, who: `display.${name}`, block: `display.${name}`, named: true })),
];
// A named entry takes appearance keys only: `opacity` is a key resolveMaterial
// knows, but the map ignores it, so it is reported as unknown there.
const issuesIn = (b) => [
  ...resolveMaterial(b.display).issues,
  ...(b.named && Object.hasOwn(b.display, "opacity") ? [{ kind: "material-key-unknown", key: "opacity" }] : []),
];
const issuesOf = (part, kind) => blocks(part).flatMap((b) =>
  issuesIn(b).filter((i) => i.kind === kind).map((i) => ({ ...b, ...i })));

export const MATERIAL_RULES = [
  {
    id: "unknown-material",
    run: ({ part }) => issuesOf(part, "unknown-material").map(({ name, value, who, path }) => {
      const near = typeof value === "string" ? suggest(value, listedPresets()) : null;
      // A laser or routed sheet falls back to its stock's look, not to PLA (materials/sheet-look.js) —
      // read from a string label only: a label written as a function takes the default look.
      const sp = part.parts[name];
      const stock = sheetStockLook(sp);
      const why = typeof sp.sheet?.material === "string" ? ", from its stock label" : ": its stock label is a function";
      const fallback = stock ? `in realistic mode \`${stock}\`${why}` : "a PLA print in realistic mode";
      return warn("unknown-material",
        `${who} names material ${JSON.stringify(value)}, which is not in the library`,
        `${near ? `Did you mean "${near}"? ` : ""}It is drawn as if it named none (${fallback}). Known materials: ${listedPresets().join(", ")}.`,
        `${path}.material`);
    }),
  },
  {
    // A `color` on a scanned-texture preset that is not tintable MULTIPLIES the scan
    // (physical.js), so the grain goes muddy — usually an agent "helping" a wood look
    // with a brown. A warning, not an error: a deliberate stain is legitimate.
    id: "material-tint-textured",
    // Judged on the look as DRAWN (the named entry laid over the sub-part's own
    // block), and reported where the colour is written.
    run: ({ part }) => subParts(withNamedDisplay(part)).flatMap(([name, sp]) => {
      const d = sp.display;
      if (!d || typeof d !== "object" || d.color == null || typeof d.material !== "string") return [];
      if (!Object.hasOwn(PRESETS, d.material)) return [];
      const preset = PRESETS[d.material];
      if (!preset.textures || preset.tintable) return [];
      const named = namedEntries(part).some(([n, entry]) => n === name && entry.color != null);
      return [warn("material-tint-textured",
        `sub-part "${name}" sets display.color on "${d.material}", a textured material: the colour multiplies the scanned ${preset.label.toLowerCase()} and dulls its grain`,
        `Drop display.color to show ${d.material}'s own colour and grain — the preset already carries it, in the CAD view too. Keep color only for a deliberate stain.`,
        named ? `display.${name}.color` : `parts.${name}.display.color`)];
    }),
  },
  {
    id: "unknown-environment",
    run: ({ part }) => {
      const env = part?.meta?.environment;
      if (resolveEnvironmentId(env).known) return [];
      return [warn("unknown-environment",
        `meta.environment ${JSON.stringify(env)} is not a known environment`,
        `Realistic mode uses "studio" instead. Known environments: ${Object.keys(ENVIRONMENTS).join(", ")}.`,
        "meta.environment")];
    },
  },
  {
    // The look a view tab opens in (view-looks.js).
    id: "unknown-view-style",
    run: ({ part }) => Object.entries(isObject(part?.views) ? part.views : {})
      .filter(([, view]) => view?.style !== undefined && !VIEW_STYLE_IDS.includes(view.style))
      .map(([key, { style }]) => warn("unknown-view-style",
        `view "${key}" has unknown style ${JSON.stringify(style)}`,
        `The key is ignored. Known styles: ${VIEW_STYLE_IDS.join(", ")}.`,
        `views.${key}.style`)),
  },
  {
    id: "material-key-unknown",
    run: ({ part }) => issuesOf(part, "material-key-unknown").map(({ key, block, path, named }) =>
      warn("material-key-unknown",
        `${block} has unknown key "${key}"`,
        named
          ? `It is ignored. A top-level display entry accepts ${APPEARANCE_OVERRIDE_KEYS.join(", ")}; opacity belongs on the sub-part's own display.`
          : `It is ignored. display accepts color, opacity, material and the overrides ${Object.keys(OVERRIDE_RANGES).join(", ")}; transmission, IOR, sheen and iridescence come only from a preset.`,
        `${path}.${key}`)),
  },
  {
    id: "material-override-clamped",
    run: ({ part }) => issuesOf(part, "material-override-clamped").map(({ key, value, clampedTo, block, path }) => {
      const [lo, hi] = OVERRIDE_RANGES[key];
      return warn("material-override-clamped",
        `${block}.${key} = ${JSON.stringify(value)} is outside ${lo}..${hi}; using ${clampedTo}`,
        `Give ${key} a number from ${lo} to ${hi}.`,
        `${path}.${key}`);
    }),
  },
  {
    // The top-level `display` map is keyed by sub-part name. An entry under any
    // other name draws nothing — usually a renamed sub-part or a typo.
    id: "display-unknown-sub-part",
    run: ({ part }) => {
      const map = part?.display;
      if (map == null) return [];
      if (!isObject(map)) {
        return [warn("display-unknown-sub-part",
          "the top-level display is not a map of sub-part names",
          "It is ignored. Write display: { <sub-part name>: { material, color, … } }, or set display on the sub-part itself.",
          "display")];
      }
      const names = subParts(part).map(([name]) => name);
      return Object.entries(map).flatMap(([name, entry]) => {
        if (!names.includes(name) || !Object.hasOwn(part.parts, name)) {
          const near = suggest(name, names);
          return [warn("display-unknown-sub-part",
            `the top-level display names "${name}", which is not a sub-part`,
            `${near ? `Did you mean "${near}"? ` : ""}The entry is ignored. Sub-parts: ${names.join(", ")}.`,
            `display.${name}`)];
        }
        if (!isObject(entry)) {
          return [warn("display-unknown-sub-part",
            `display.${name} is not a display block`,
            "It is ignored. Write an object, such as { color: 0xb3261e }.",
            `display.${name}`)];
        }
        return [];
      });
    },
  },
];

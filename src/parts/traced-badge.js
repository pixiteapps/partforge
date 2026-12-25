// The `partforge trace` reference part: an image reduced to three colours, each
// colour its own body, for a multi-colour print.
//
// The artwork was not drawn by hand. assets/traced-badge.png (a leaf in a ring,
// on a ground that is not part of the badge) was traced with
//
//   npx partforge trace src/parts/assets/traced-badge.png --out src/parts/assets/traced-badge \
//     --colors green=#3a8c4a,cream=#f0e4be,dark=#222c34 \
//     --subject 0.5,0.04:0.83,0.17:0.96,0.5:0.83,0.83:0.5,0.96:0.17,0.83:0.04,0.5:0.17,0.17 \
//     --width 60 --min-feature 0.8 --smooth 0.15
//
// which wrote traced-badge.vector.json (read below) and traced-badge.trace.json
// (the recipe: `npx partforge trace --recipe …trace.json` makes the vector file
// again, and `partforge trace-edit` changes it). The rough eight-point outline
// only has to contain the badge; the tracer finds its edge.
//
// What the trace gives a part:
//   - one shape per colour, fetched with { shape: "<name>" };
//   - `silhouette`, every colour as one, for the plate under them.
// Colours that touch share their boundary points, so the three bodies neither
// overlap nor leave a gap (verify's `overlaps: 0` holds that below).
//
// Two rules the build follows:
//   - No size on any k.vector2d call. The document is in millimetres, and a size
//     on one shape would scale it against its own bounds and break the fit
//     (ERROR-PATTERNS.md#vector-mm-shapes-misscaled). One `.scale` for all.
//   - The base comes from { shape: "silhouette" }, never from k.vector2d("badge")
//     with no shape: that unions every shape, which is slow and not exact on
//     shapes that share whole edges.

const TRACED_AT = 60;   // the --width of the trace, mm
const COLOURS = { cream: 0xf0e4be, green: 0x3a8c4a, dark: 0x222c34 };   // the trace's --colors

const colour = (shape, label) => ({
  label,
  views: ["badge"],
  export: { name: `traced-badge-${shape}` },
  display: { color: COLOURS[shape] },
  build: (k, p, d) => k
    .vector2d("badge", { shape })
    .scale(d.s)
    .extrude({ h: p.color_t })
    .translate([0, 0, p.base_t]),
});

export default {
  meta: { title: "Traced badge", units: "mm", background: 0x15181d },
  vectors: { badge: new URL("./assets/traced-badge.vector.json", import.meta.url) },
  parameters: [
    {
      id: "badge",
      title: "Badge",
      description: "A traced image as a three-colour badge: a base plate with one body per colour on it.",
      controls: [
        { key: "size", label: "Size", unit: "mm", min: 30, max: 120, step: 1,
          description: "Width of the traced image. The badge itself is about 80% of it." },
        { key: "base_t", label: "Base thickness", unit: "mm", min: 0.6, max: 4, step: 0.2,
          description: "Thickness of the plate under the colours." },
        { key: "color_t", label: "Colour thickness", unit: "mm", min: 0.2, max: 2, step: 0.2,
          description: "Thickness of the colour layer. Three 0.2 mm layers hide the base under a pale colour." },
      ],
    },
  ],
  defaults: { size: 60, base_t: 1.2, color_t: 0.6 },
  derive: (p) => ({ s: p.size / TRACED_AT }),
  parts: {
    base: {
      label: "Base",
      views: ["badge"],
      export: { name: "traced-badge-base" },
      display: { color: 0x8a8f98 },
      // The silhouette, 1.2 mm larger all round so the colours sit inside a rim.
      build: (k, p, d) => k
        .vector2d("badge", { shape: "silhouette" })
        .scale(d.s)
        .offset(1.2)
        .extrude({ h: p.base_t }),
    },
    cream: colour("cream", "Cream"),
    green: colour("green", "Green"),
    dark: colour("dark", "Dark"),
  },
  views: { badge: { label: "Badge" } },
  verify: {
    expect: {
      base: { watertight: true, bbox: "<=[52,52,1.3]" },
      cream: { watertight: true },
      green: { watertight: true },
      dark: { watertight: true },
      // The promise of the trace: no two colours share volume. (That they leave
      // no gap either is held by test/traced-badge.test.js, on their volumes.)
      _view: { overlaps: 0 },
    },
  },
};

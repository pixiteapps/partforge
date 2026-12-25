// A box that refuses to build past w = 40, with a default past it: `measure --ranges` must
// give the defaults their own table row (test/cli.test.js).
export default {
  meta: { title: "Ranges fixture, broken defaults", units: "mm" },
  parameters: [{ id: "s", title: "Size", controls: [{ key: "w", label: "Width", min: 5, max: 50, step: 0.1 }] }],
  defaults: { w: 45 },
  parts: { body: { label: "Body", build: (k, p) => {
    if (p.w > 40) throw new Error("too wide");
    return k.box({ min: [0, 0, 0], max: [p.w, 5, 5] });
  }, views: { main: true } } },
  views: { main: { label: "Main" } },
};

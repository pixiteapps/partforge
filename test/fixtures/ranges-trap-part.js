// A box whose build traps the kernel at w = max only: `measure --ranges` must stop there,
// since every build after a trap runs on a corrupt kernel (test/cli.test.js).
export default {
  meta: { title: "Ranges trap fixture", units: "mm" },
  parameters: [{ id: "s", title: "Size", controls: [
    { key: "w", label: "Width", min: 5, max: 50 },
    { key: "h", label: "Height", min: 2, max: 8 },
  ] }],
  defaults: { w: 10, h: 4 },
  parts: { body: { label: "Body", build: (k, p) => {
    if (p.w === 50) throw new WebAssembly.RuntimeError("memory access out of bounds");
    return k.box({ min: [0, 0, 0], max: [p.w, 5, p.h] });
  }, views: { main: true } } },
  views: { main: { label: "Main" } },
};

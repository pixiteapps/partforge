// A part whose verify gates a probe's value (verify.expect._probes): two flat arms 0.1 mm
// apart, held to at least 0.3 mm. Fails the gate on purpose.
const arm = (k, x) => k.shape2d([[x, 0], [x + 1, 0], [x + 1, 1], [x, 1]]);
export default {
  meta: { title: "Probe gate", units: "mm" },
  defaults: {},
  parts: { block: { views: ["v"], build: (k) => k.box({ size: [1, 1, 1] }) } },
  views: { v: { label: "V" } },
  probes: { armGap: (k) => arm(k, 0).distanceTo(arm(k, 1.1)) },
  verify: { expect: { block: { volume: ">0" }, _probes: { "armGap.distance": ">=0.3" } } },
};

// A stand-in cable for the line-limit tests: a line source whose numbers are functions of the
// `hinge` param, so a test can put a bend's dip, a twist or an unreadable pose where it wants.
export const D = 1.5; // the cable's diameter, mm

/** A slack line's `lineInfo()` entry; `minBend` null is a straight cable (no bend limit). */
export function cable({ length = 72.1, minBend = 14.2, minBendLimit = 12, limits = [] } = {}) {
  const bend = minBend == null || minBendLimit == null ? [] : [{ what: "bend", value: minBend, limit: minBendLimit, unit: "mm", ok: minBend >= minBendLimit }];
  return {
    mode: "slack", d: D, closed: false, length,
    bendRatio: minBend == null ? null : (2 * minBend) / D, minBendRatio: null,
    minBend, minBendLimit, limits: [...bend, ...limits],
    points: [[0, 0, 20], [30, 0, 20], [60, 0, 20]],
  };
}

export const twist = (value, limit = 360) => ({ what: "twist", value, limit, unit: "°/m", ok: value <= limit });

export const source = (lines) => ({ lineInfo: () => ({ kind: "partforge.lines", lines }) });

/** A part whose lines come from `linesAt(hinge)`, one `lines` entry per name, `extra` spread on each. */
export function cablePart(linesAt, { extra = {}, view } = {}) {
  return {
    meta: { title: "Cable", units: "mm" },
    parameters: [{ id: "m", title: "Hinge", description: "The hinge.", controls: [
      { key: "hinge", label: "Hinge", unit: "°", min: 0, max: 180, step: 1, description: "Hinge angle." },
    ] }],
    defaults: { hinge: 0 },
    derive: (p) => ({ wiring: source(linesAt(p.hinge)) }),
    parts: { base: { label: "Base", build: (k) => k.box({ min: [0, 0, 0], max: [10, 10, 2] }), views: { assembly: (s) => s } } },
    views: { assembly: { label: "Assembly" } },
    lines: Object.fromEntries(Object.keys(linesAt(0)).map((n) => [n, { on: "wiring", ...extra }])),
    verify: { sweeps: { hinge: { param: "hinge" } }, ...(view ? { expect: { _view: view } } : {}) },
  };
}

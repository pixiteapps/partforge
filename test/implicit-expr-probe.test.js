import { expect, it } from "vitest";
import { compileExprSource, evalExprScalar } from "../src/framework/geometry/implicit/expr-lower.js";
import { probeExpr } from "../src/framework/geometry/implicit/expr-probe.js";
import { sampleTexture } from "../src/framework/geometry/implicit/textures.js";

const fixtures = [
  ["blends", "return smax(smin(length(p.xy) - radius, p.z * 0.3, 2.0), -p.y, 0.8);", { uniforms: { radius: 3 } }],
  ["waves", "return sin(p.x) + cos(p.y) * sqrt(abs(p.z));"],
  ["textures", "return texture(img, p.xy) + smoothstep(0.0, 1.0, p.z);", { textureSlots: { img: 0 } }],
  ["branches", "return p.x < p.y ? max(p.z, p.x) : clamp(p.y, -1.0, 1.0);"],
  ["signed zero", "return -p.x;"],
  ["division", "return p.x / p.y;"],
  ["constant", "return 4.0;"],
];

it.each(fixtures)("matches the reference expression on repeated block probes: %s", (_, source, options) => {
  const expr = compileExprSource(source, options);
  for (const value of [0.25, 0.75]) {
    const textures = [{ width: 2, height: 2, data: [value, 0.2, 0.5, 1] }];
    for (const [x, y, z] of [[0, 0, 0], [-0, 1, -1], [1, -0, 0.5], [0.2, 0.9, 0.5], [-17, 23, 51], [41, -6, 2]]) {
      expect(probeExpr(expr, x, y, z, textures)).toBe(evalExprScalar(expr, x, y, z, textures, sampleTexture));
    }
  }
});

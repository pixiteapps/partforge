// A primitive with a bad size (a radius, height or size at 0) builds to a solid in an
// error state, which reads as an empty solid and which the first boolean names as the
// invalid operand. manifold-3d 4 throws where 3.5 answered, so the backend stands in for
// it (`fresh` and `readable`, manifold-backend.js). These pin the two paths a review of
// that migration found broken: a cached primitive read again after cleanup(), and a
// compound primitive whose inner cylinders are the bad ones.
import { beforeAll, expect, test } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });

const rounds = (make) => {
  const seen = [];
  for (let round = 0; round < 3; round++) {
    k.beginSubPart("invalid-primitive-reads");
    try {
      const s = make();
      seen.push([s.toMesh().triangles, s.volume(), s.isEmpty()]);
    } finally { k.endSubPart(); k.cleanup(); }
  }
  return seen;
};

test("a cached zero-size primitive reads as empty on every build, not only the first", () => {
  expect(rounds(() => k.cylinder(0, 0, 5))).toEqual([[0, 0, true], [0, 0, true], [0, 0, true]]);
});

test.each([
  ["od", { od: 0, h: 5, bore: 2 }],
  ["h", { od: 8, h: 0, bore: 2 }],
  ["bore", { od: 8, h: 5, bore: 0 }],
])("a bored cylinder with a zero %s reads as empty and is named by the boolean it reaches", (_, args) => {
  expect(rounds(() => k.boredCylinder(args))).toEqual([[0, 0, true], [0, 0, true], [0, 0, true]]);
  expect(() => k.box({ size: [10, 10, 10] }).cut(k.boredCylinder(args)).volume())
    .toThrow(/cut: operand 1 is not a valid solid \(Manifold status InvalidConstruction\)/);
  k.cleanup();
});

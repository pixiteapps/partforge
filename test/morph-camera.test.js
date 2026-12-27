// The morph player's cameras: the idle one, the live viewer's, and the way between.
import { Matrix4, PerspectiveCamera, OrthographicCamera, Vector3, Vector4 } from "three";
import { describe, expect, test } from "vitest";
import { blendPoses, idlePose, modelMatrix, targetPose } from "../src/framework/morph/camera.js";

const AREA = { left: 0, top: 0, width: 800, height: 600 };
const LIGHTS = [new Vector3(0, 1, 0), new Vector3(8, 14, 10).normalize()];
const idle = (over = {}, area = AREA) => idlePose({ angle: 0.4, middle: [0, 0, 0], home: 0, lights: LIGHTS, ...over }, area);

// Where a point of the shape lands in the viewport, -1..1.
function project(pose, [x, y, z]) {
  const p = new Vector4(x, y, z, 1).applyMatrix4(modelMatrix(pose)).applyMatrix4(pose.projection);
  return [p.x / p.w, p.y / p.w, p.z / p.w];
}

// A forge 120 mm across, as the live viewer shows it, and its prepared form.
const SHAPE = { center: [30, -12, 8], scale: 1 / 60 };
function liveView(camera) {
  camera.position.set(140, 90, 160);
  camera.lookAt(5, 0, -3);
  camera.updateMatrixWorld();
  const model = new Matrix4().makeRotationX(-Math.PI / 2).multiply(new Matrix4().makeTranslation(-30, 12, -8));
  return {
    matrix: model.toArray(), view: camera.matrixWorldInverse.toArray(), projection: camera.projectionMatrix.toArray(),
    rect: { left: 20, top: 10, width: 700, height: 500 },
  };
}
const CAMERAS = {
  perspective: () => new PerspectiveCamera(45, 1.4, 1, 1000),
  orthographic: () => new OrthographicCamera(-90, 90, 64, -64, 1, 1000),
};

test("the ±1 cube's bounding sphere fills 80% of the area's short side", () => {
  for (const area of [AREA, { ...AREA, width: 300 }]) {
    const pose = idle({}, area);
    const distance = pose.position.length();
    const edge = Math.tan(Math.asin(Math.sqrt(3) / distance)); // the sphere's outline, per unit of depth
    const { elements } = pose.projection;
    expect(Math.max(edge * elements[0], edge * elements[5])).toBeCloseTo(0.8, 6);
  }
});

test("at the start of Grow the shape's middle is in the centre, whatever the angle", () => {
  for (const angle of [0, 1, 4]) {
    const [x, y] = project(idle({ angle, middle: [0.2, -0.1, 0.3], home: 1 }), [0.2, -0.1, 0.3]);
    expect(Math.hypot(x, y)).toBeLessThan(1e-9);
  }
});

test("the model stands upright", () => {
  const pose = idle();
  expect(project(pose, [0, 0, 1])[1]).toBeGreaterThan(project(pose, [0, 0, -1])[1]);
});

describe.each(Object.keys(CAMERAS))("the live viewer's %s camera", (kind) => {
  const target = liveView(CAMERAS[kind]());
  const end = targetPose(target, SHAPE, LIGHTS);

  test("a point of the shape lands where the viewer draws it", () => {
    for (const p of [[1, 0.5, -0.3], [-0.7, 0.2, 0.9]]) {
      const original = p.map((v, axis) => v / SHAPE.scale + SHAPE.center[axis]);
      const live = new Vector3(...original).applyMatrix4(new Matrix4().fromArray(target.matrix))
        .applyMatrix4(new Matrix4().fromArray(target.view)).applyMatrix4(new Matrix4().fromArray(target.projection));
      project(blendPoses(idle(), end, 1), p).forEach((v, axis) => expect(v).toBeCloseTo(live.getComponent(axis), 5));
    }
  });
});

test("the blend starts at the idle camera, and the size goes steadily from one to the other", () => {
  const start = idle();
  const end = targetPose(liveView(CAMERAS.perspective()), SHAPE, LIGHTS);
  expect(project(blendPoses(start, end, 0), [1, 1, 1])).toEqual(project(start, [1, 1, 1]));
  const sizeAt = (b) => {
    const pose = blendPoses(start, end, b);
    const [ax, ay] = project(pose, [0, 0, 1]), [bx, by] = project(pose, [0, 0, -1]);
    return Math.hypot((ax - bx) * pose.rect.width, (ay - by) * pose.rect.height);
  };
  const sizes = Array.from({ length: 21 }, (_, i) => sizeAt(i / 20));
  const low = Math.min(sizes[0], sizes[20]), high = Math.max(sizes[0], sizes[20]);
  for (const size of sizes) {
    expect(size).toBeGreaterThan(low * 0.95);
    expect(size).toBeLessThan(high * 1.05);
  }
});

test("the lights turn with the camera, and blend as directions", () => {
  const start = idle();
  const end = targetPose(liveView(CAMERAS.perspective()), SHAPE, LIGHTS);
  for (const b of [0, 0.5, 1]) for (const light of blendPoses(start, end, b).lights) expect(light.length()).toBeCloseTo(1, 9);
  // The light from above stays above in both.
  expect(start.lights[0].y).toBeGreaterThan(0.8);
  expect(end.lights[0].y).toBeGreaterThan(0.8);
});

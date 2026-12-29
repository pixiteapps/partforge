// The morph player's cameras: the idle one, the live viewer's, and the way between.
import { Matrix4, PerspectiveCamera, OrthographicCamera, Quaternion, Vector3, Vector4 } from "three";
import { describe, expect, test } from "vitest";
import { blendPoses, createGlide, idlePose, modelMatrix, reach, targetPose, VIEW_DIRECTION, widen } from "../src/framework/morph/camera.js";
import { FAT } from "../src/framework/morph/constants.js";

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

test("the sphere around a full cube's goo fits the area's short side exactly", () => {
  for (const area of [AREA, { ...AREA, width: 300 }]) {
    const pose = idle({}, area);
    const distance = pose.position.length();
    const edge = Math.tan(Math.asin((Math.sqrt(3) + FAT) / distance)); // the sphere's outline, per unit of depth
    const { elements } = pose.projection;
    expect(Math.max(edge * elements[0], edge * elements[5])).toBeCloseTo(1, 6);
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

test("a ±1 cube and its goo are inside the area at every angle, wide or tall", () => {
  for (const area of [{ ...AREA, width: 1200, height: 500 }, { ...AREA, width: 400, height: 900 }]) {
    for (let angle = 0; angle < 2 * Math.PI; angle += 0.02) {
      const pose = idle({ angle }, area);
      for (let c = 0; c < 8; c++) {
        const goo = 1 + FAT / Math.sqrt(3); // the rounded corner's farthest point
        const [x, y] = project(pose, [c & 1 ? goo : -goo, c & 2 ? goo : -goo, c & 4 ? goo : -goo]);
        expect(Math.max(Math.abs(x), Math.abs(y))).toBeLessThan(1);
      }
    }
  }
});

test("a widened pose draws the same picture in a larger viewport", () => {
  const onPage = (pose, point) => {
    const [x, y] = project(pose, point);
    const { left, top, width, height } = pose.rect;
    return [left + ((x + 1) / 2) * width, top + ((1 - y) / 2) * height];
  };
  const pose = idle({}, { left: 30, top: 50, width: 400, height: 300 });
  const wide = widen(pose, 1.25, 1.25);
  expect(wide.rect).toEqual({ left: -20, top: 12.5, width: 500, height: 375 });
  for (const point of [[1, 1, 1], [-1, 0.3, 0]]) {
    onPage(wide, point).forEach((v, axis) => expect(v).toBeCloseTo(onPage(pose, point)[axis], 9));
  }
  expect(widen(pose, 1, 1).projection.elements).toEqual(pose.projection.elements);
});

test("a viewport widened by its reach covers the canvas, on both sides of an area at one end", () => {
  const area = { left: 30, top: 50, width: 400, height: 300 };
  const { rect } = widen(idle({}, area), reach(30, 400, 1200), reach(50, 300, 400));
  expect(rect.left).toBeLessThanOrEqual(0);
  expect(rect.left + rect.width).toBeCloseTo(1200, 9);
  expect(rect.top).toBeCloseTo(0, 9);
  expect(rect.top + rect.height).toBeCloseTo(400, 9);
  expect(reach(0, 400, 400)).toBe(1);
});

describe("the glide to a new area", () => {
  const FRAME = 1 / 60;
  const at = (left) => ({ left, top: 10, width: 400, height: 300 });
  // A glide already drawn at `at(0)`, at time 0.
  const started = () => {
    const glide = createGlide();
    glide.to(at(0));
    glide.at(0);
    return glide;
  };

  test("the first area is taken at once", () => {
    const glide = createGlide();
    glide.to(at(100));
    glide.to(at(200)); // nothing has been drawn yet
    expect(glide.at(5)).toEqual(at(200));
  });

  test("one change takes 0.2 s, without going back or past", () => {
    const glide = started();
    glide.to(at(100));
    const seen = Array.from({ length: 12 }, (_, i) => glide.at((i + 1) * FRAME).left);
    expect(seen[0]).toBeGreaterThan(0);
    expect(seen[10]).toBeLessThan(100);
    expect(seen[11]).toBe(100);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
  });

  test("a change on every frame keeps up", () => {
    const glide = started();
    const behind = [];
    for (let i = 1; i <= 60; i++) {
      glide.to(at((400 * i) / 60));
      behind.push((400 * i) / 60 - glide.at(i * FRAME).left);
    }
    expect(Math.max(...behind)).toBeLessThan(25);
    expect(glide.at(1.2).left).toBe(400);
  });

  test("the same area again on every frame does not hold it up", () => {
    const glide = started();
    for (let i = 1; i <= 12; i++) {
      glide.to(at(100));
      glide.at(i * FRAME);
    }
    expect(glide.at(12 * FRAME)).toEqual(at(100));
  });

  test("a change midway carries on from where it is", () => {
    const glide = started();
    glide.to(at(100));
    const before = glide.at(0.1).left;
    glide.to(at(0));
    const after = glide.at(0.1 + 1e-6).left;
    expect(Math.abs(after - before)).toBeLessThan(0.1);
    expect(glide.at(0.31)).toEqual(at(0));
  });

  test("under reduced motion it is there at once", () => {
    const glide = started();
    glide.to(at(100));
    expect(glide.at(0, true)).toEqual(at(100));
    expect(glide.at(0.01)).toEqual(at(100));
  });
});

test("a look half as far away draws the middle in the same place, larger", () => {
  const near = { toCamera: idleTurn(), distance: 0.5, move: { x: 0, y: 0 } };
  const [x, y] = project(idle({ look: near }), [0, 0, 0]);
  expect(Math.hypot(x, y)).toBeLessThan(1e-9);
  const height = (pose) => project(pose, [0, 0, 0.5])[1] - project(pose, [0, 0, -0.5])[1];
  expect(height(idle({ look: near }))).toBeGreaterThan(1.8 * height(idle()));
});

test("the ending gets to the live viewer's camera from any look", () => {
  const target = liveView(CAMERAS.perspective());
  const end = targetPose(target, SHAPE, LIGHTS);
  const look = { toCamera: new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 3), distance: 0.7, move: { x: 0.2, y: -0.1 } };
  const point = [1, 0.5, -0.3];
  project(blendPoses(idle({ look }), end, 1), point).forEach((v, axis) => expect(v).toBeCloseTo(project(end, point)[axis], 9));
});

// What the camera of the opening view is turned by.
function idleTurn() {
  const camera = new PerspectiveCamera();
  camera.position.copy(VIEW_DIRECTION);
  camera.lookAt(0, 0, 0);
  return camera.quaternion.clone().invert();
}

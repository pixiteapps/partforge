// @vitest-environment happy-dom
// The person's own view of the morph player: the gestures, their limits, and letting go.
import { Vector3 } from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { idlePose, VIEW_DIRECTION } from "../src/framework/morph/camera.js";
import { createLook } from "../src/framework/morph/look.js";

let canvas, look, onChange;
beforeEach(() => {
  canvas = document.createElement("canvas");
  Object.defineProperties(canvas, { clientWidth: { value: 800 }, clientHeight: { value: 600 } });
  Object.assign(canvas, { setPointerCapture() {}, releasePointerCapture() {} });
  document.body.append(canvas);
  onChange = vi.fn();
  look = createLook(canvas, onChange);
});
afterEach(() => {
  look.dispose();
  canvas.remove();
});

const pointer = (type, x, y, button = 0) => canvas.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: "mouse", button, clientX: x, clientY: y, bubbles: true, cancelable: true }));
function drag(dx, dy, button = 0) {
  pointer("pointerdown", 400, 300, button);
  pointer("pointermove", 400 + dx, 300 + dy, button);
  pointer("pointerup", 400 + dx, 300 + dy, button);
}
const wheel = (deltaY) => canvas.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true }));
const AREA = { left: 0, top: 0, width: 800, height: 600 };
const view = (area = AREA) => look.at(area, 600, true);
const opening = VIEW_DIRECTION.clone().normalize();
// The direction the shape is seen from.
const from = () => new Vector3(0, 0, 1).applyQuaternion(view().toCamera.invert());
const RIGHT = 2;

test("it starts at the opening view", () => {
  expect(from().distanceTo(opening)).toBeLessThan(1e-9);
  expect(view()).toMatchObject({ distance: 1, move: { x: 0, y: 0 } });
});

test("a drag turns it about the shape, at the same distance", () => {
  drag(150, 40);
  expect(from().angleTo(opening)).toBeGreaterThan(0.5);
  expect(view().distance).toBeCloseTo(1, 6);
  expect(onChange).toHaveBeenCalled();
});

test("the right button moves it with the pointer, whatever the area's height", () => {
  const half = { ...AREA, height: 300 }; // of the canvas's height
  view(half);
  drag(30, -15, RIGHT);
  // Pixels of a picture 300 px tall, which is 2 tan(22.5°) at distance 1.
  const pixel = (2 * Math.tan(Math.PI / 8)) / 300;
  expect(view(half).move.x).toBeCloseTo(30 * pixel, 6);
  expect(view(half).move.y).toBeCloseTo(15 * pixel, 6);
});

// Where the shape's middle is drawn, -1..1.
function middle(area) {
  const { toCamera, distance, move } = view(area);
  const pose = idlePose({ angle: 0, middle: [0, 0, 0], home: 0, lights: [], look: { toCamera, distance, move } }, area);
  return pose.position.clone().applyMatrix4(pose.projection);
}

test("its middle cannot leave the area: wide or narrow, near or far, after any turn", () => {
  for (const area of [AREA, { ...AREA, width: 330 }, { ...AREA, height: 100 }]) {
    for (const zoom of [-200, 200]) {
      for (let i = 0; i < 30; i++) {
        drag(300, i % 2 ? 0 : -300, RIGHT);
        view(area);
        drag(70, 20);
        wheel(zoom);
        const { x, y } = middle(area);
        expect(Math.max(Math.abs(x), Math.abs(y))).toBeLessThan(0.76);
      }
    }
  }
});

test("moved, then turned, it is still turned about the shape and never nearer than half", () => {
  drag(200, 0, RIGHT);
  const { move } = view();
  drag(175, 0);
  expect(view().move.x).toBeCloseTo(move.x, 6);
  for (let i = 0; i < 100; i++) wheel(-200);
  expect(view().distance).toBeCloseTo(0.5, 6);
});

test("the wheel zooms, between half and twice the distance", () => {
  for (let i = 0; i < 100; i++) wheel(-200);
  expect(view().distance).toBeCloseTo(0.5, 6);
  for (let i = 0; i < 100; i++) wheel(200);
  expect(view().distance).toBeCloseTo(2, 6);
});

test("it is held between press and lift", () => {
  pointer("pointerdown", 400, 300);
  expect(look.held()).toBe(true);
  pointer("pointerup", 400, 300);
  expect(look.held()).toBe(false);
});

test("released in the middle of a drag it stays where it is, and presses go below", () => {
  expect(canvas.style.pointerEvents).toBe("auto");
  pointer("pointerdown", 400, 300);
  pointer("pointermove", 450, 300);
  const at = from();
  look.release();
  expect(look.held()).toBe(false);
  expect(canvas.style.pointerEvents).toBe("none");
  pointer("pointermove", 600, 300);
  expect(from().distanceTo(at)).toBeLessThan(1e-9);
});

test("a canvas the host has already removed leaves no listener on the page", () => {
  const added = [];
  const spies = ["addEventListener", "removeEventListener"].map((name) => vi.spyOn(document, name).mockImplementation((type, fn) => {
    if (name === "addEventListener") added.push([type, fn]);
    else { const i = added.findIndex(([t, f]) => t === type && f === fn); if (i >= 0) added.splice(i, 1); }
  }));
  const other = document.createElement("canvas");
  document.body.append(other);
  const second = createLook(other, () => {});
  expect(added.map(([type]) => type)).toContain("keydown");
  other.remove();
  second.dispose();
  expect(added).toEqual([]);
  spies.forEach((spy) => spy.mockRestore());
});

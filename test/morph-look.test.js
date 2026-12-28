// @vitest-environment happy-dom
// The person's own view of the morph player: the gestures, their limits, and letting go.
import { Vector3 } from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { VIEW_DIRECTION } from "../src/framework/morph/camera.js";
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
const from = () => look.at(1, true).from.clone();
const opening = VIEW_DIRECTION.clone().normalize();
// Where the shape's middle is in the camera's frame.
const middle = () => { const { toCamera, from: place } = look.at(1, true); return place.clone().negate().applyQuaternion(toCamera); };

test("it starts at the opening view", () => {
  expect(from().distanceTo(opening)).toBeLessThan(1e-9);
  expect(middle().distanceTo(new Vector3(0, 0, -1))).toBeLessThan(1e-9);
});

test("a drag turns it about the shape, at the same distance", () => {
  drag(150, 40);
  expect(from().angleTo(opening)).toBeGreaterThan(0.5);
  expect(from().length()).toBeCloseTo(1, 6);
  expect(onChange).toHaveBeenCalled();
});

test("the right button moves it with the pointer, whatever the area's height, and never out of sight", () => {
  look.at(0.5, true); // the shape is drawn in half of the canvas's height
  drag(30, 0, 2);
  // 30 px of a picture 300 px tall, which is 2 tan(22.5°) at distance 1.
  expect(middle().x).toBeCloseTo((30 / 300) * 2 * Math.tan(Math.PI / 8), 6);
  for (let i = 0; i < 20; i++) drag(300, 0, 2);
  expect(Math.hypot(middle().x, middle().y)).toBeLessThan(0.41);
});

test("the wheel zooms, between half and twice the distance", () => {
  for (let i = 0; i < 100; i++) wheel(-200);
  expect(from().length()).toBeCloseTo(0.5, 6);
  for (let i = 0; i < 100; i++) wheel(200);
  expect(from().length()).toBeCloseTo(2, 6);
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

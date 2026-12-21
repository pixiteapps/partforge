// Profile basis in model coordinates, shared by placement and the graph overlay.
export function extrusionFrame(plane = "XY", offset = 0) {
  if (plane === "XZ") return { origin: [0, offset, 0], x: [1, 0, 0], y: [0, 0, 1] };
  if (plane === "YZ") return { origin: [offset, 0, 0], x: [0, 1, 0], y: [0, 0, 1] };
  return { origin: [0, 0, offset], x: [1, 0, 0], y: [0, 1, 0] };
}

// Which of the two pieces a joint joins is a frame on? A crossing gives its joint in a frame of
// its own (or in the part's coordinates), and anything written there that has a direction, like
// a loop's bulge, turns with whatever that frame turns with. Two frames' names say nothing
// about that; the tree they hang in does.
//
// L is the nearest common ancestor of the two pieces' frames. The joint lies between L and the
// branch that leaves it, so a frame below L on a piece's branch is on that piece, and L itself,
// with all it hangs from, is on the piece whose frame IS L. When neither piece's is (two pieces
// side by side on a third), nothing at or above L tells which of them the joint is on.

/** From a frame up to the part, which is null: `["elbow", "arm", null]`. */
function pathUp(parentOf, frame) {
  const up = [frame];
  while (up[up.length - 1] != null) up.push(parentOf(up[up.length - 1]) ?? null);
  return up;
}

/**
 * Which piece `frame` is on: 0 for the one riding on frame `a`, 1 for `b`, null for neither.
 * Null as a frame is the part itself. `parentOf(name)` gives a frame's parent, null or
 * undefined for one that hangs from the part. Two pieces on one frame are one piece, 0.
 */
export function pieceOf(parentOf, frame, a, b) {
  const [up, upA, upB] = [frame, a, b].map((f) => pathUp(parentOf, f));
  const L = upA.find((f) => upB.includes(f));
  // on a piece's branch: up from the frame, the branch is met below L (or the frame is on it)
  const joins = (piece) => piece.indexOf(up.find((f) => piece.includes(f))) < piece.indexOf(L);
  if (joins(upA)) return 0;
  if (joins(upB)) return 1;
  if (!pathUp(parentOf, L).includes(frame)) return null; // a third branch
  return a === L ? 0 : b === L ? 1 : null;
}

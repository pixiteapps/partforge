// The skin hand (src/parts/skin-hand.js) for the stroke tests and the drag bench: `straight`
// is the cage its strokes are drawn on, `handPose(params)` a posed one, and `detail` the
// strokes as k.subdiv takes them, the same list at every pose.
//
// The part makes the folds inside a joint shallower as the joint closes, so that nothing
// crosses. Here nothing does that. They are also half as wide again and as deep, with higher
// lips, on fuller finger pads. So they run into each other in a bent hand, where easing has
// to deal with them, and still touch nothing in a straight one.
import { resolveParams } from "../../src/framework/part-model.js";
import { createCage } from "../../src/framework/geometry/subdiv/cage.js";
import hand, { skinCage } from "../../src/parts/skin-hand.js";

const posed = (params) => resolveParams(hand, { ...hand.defaults, ...params });

// What the part hands k.subdiv at rest, read from its own build by a kernel that only listens.
let drawn;
{
  const { p, d } = posed({});
  hand.parts.hand.build({ cage: createCage, box: () => null, subdiv: (_cage, options) => { drawn = options; return { cut: () => null }; } }, p, d);
}

const INNER_FOLD = /^(index|middle|ring|pinky) (dip palm crease|pip palm crease|root palm crease|fine) \d$/, PAD = /^(index|middle|ring|pinky) (tip|middle|root) pad$/;
export const straight = drawn.on;
export const detail = drawn.detail.map((s) => {
  if (INNER_FOLD.test(s.name)) return { ...s, width: 1.5 * s.width, depth: 1.5 * s.depth, rim: 0.7 };
  return PAD.test(s.name) ? { ...s, height: 2.5 * s.height } : s;
});

/** The hand's cage at `params`, made with `make` (k.cage, or createCage). */
export const handCage = (make, params) => skinCage(make, posed(params).d);
export const handPose = (params) => handCage(createCage, params).snapshot();
/** A bent hand: every finger at a different bend, the thumb across. */
export const CURLED = { indexKnuckle: 40, indexCurl: 85, middleKnuckle: 50, middleCurl: 90, ringKnuckle: 60, ringCurl: 95, pinkyKnuckle: 70, pinkyCurl: 100, thumbCurl: 30, thumbOppose: 30 };
/** A closed fist, bent as far as the hand goes. */
export const FIST = { indexKnuckle: 90, indexCurl: 100, middleKnuckle: 90, middleCurl: 100, ringKnuckle: 90, ringCurl: 100, pinkyKnuckle: 90, pinkyCurl: 100, thumbCurl: 40, thumbOppose: 80, thumbAbduct: 35 };

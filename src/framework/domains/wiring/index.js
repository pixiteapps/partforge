import { crossingHelper } from "./crossing.js";

export { harness } from "./harness.js";
/** A flat loop of cable beside a hinge, for a run's `path`. */
export const serviceLoop = crossingHelper("serviceLoop");
/** A cable straight along a twisting joint's axis, for a run's `path`. */
export const throughBore = crossingHelper("throughBore");
/** A flat clock-spring of cable round a turning hub, for a run's `path`. */
export const wrap = crossingHelper("wrap");

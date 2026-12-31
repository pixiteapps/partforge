// Group — `photos`: the camera each photo was taken with and the lines traced on it
// (photos.js, the reader a photo render uses, so lint refuses what it refuses and in the
// same words). No geometry, and no photo: lint sees only the numbers in the part.
import { err } from "./finding.js";
import { photoProblems } from "../photos.js";

const DECLARATION = "Declare each photo as `photos: { front: { ref: \"<the photo's ref>\", view: \"<a view>\", camera: { from: [x, y, z], at: [x, y, z], up: [x, y, z], fov, aspect }, lines: { edge: [[u, v], [u, v], …] } } }`. The name is 1 to 32 of a-z, 0-9, _ and -. `view` (optional) is a key of `views`, by default the part's default view. The camera is in the part's millimetres, with `fov` its vertical angle in degrees and `aspect` the photo's width / height: copy one that was solved, do not write it by hand. `lines` (optional) holds traced lines of at least 2 points, each two fractions, 0 to 1, of the photo from its top left.";

const badDeclaration = ({ part }) =>
  photoProblems(part).map(({ path, message }) => err("photo-bad-declaration", path === "photos" ? message : `${path} ${message}`, DECLARATION, path));

export const PHOTO_RULES = [{ id: "photo-bad-declaration", run: badDeclaration }];

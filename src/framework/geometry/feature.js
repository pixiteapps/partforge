// A feature is a synchronous authoring boundary. It must not create another
// solid handle, cache entry, transform, or provenance boundary.
export function featureInfo(options) {
  const { name, description = "" } = typeof options === "string" ? { name: options } : options ?? {};
  if (typeof name !== "string" || !name.trim()) throw new TypeError("k.feature requires a non-empty name");
  if (typeof description !== "string") throw new TypeError("k.feature description must be a string");
  return { name: name.trim(), description: description.trim() };
}

export function runFeature(options, build, valid = s => typeof s?.toMesh === "function" && !s._shape2d) {
  const { name } = featureInfo(options);
  if (typeof build !== "function") throw new TypeError(`Feature "${name}" requires a build callback`);
  let solid;
  try {
    solid = build();
  } catch (error) {
    // Preserve typed kernel failures, including routing and retry signals.
    if (error?.constructor === Error && !error.code)
      throw new Error(`Feature "${name}": ${error.message}`, { cause: error });
    throw error;
  }
  if (!valid(solid)) throw new TypeError(`Feature "${name}" must return a Solid synchronously`);
  return solid;
}

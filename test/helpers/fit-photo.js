// A photo of a part's `fit.points`, for the fit's job, command and guide tests: every point
// projected by a level camera on the part's -Y side, `away` mm off, with the part turned by
// `turn` degrees about Z. The focal length is the longer side, as the fit takes it.
export function fitPhoto(part, values, data, { id = "photo", turn = 20, away = 400, width = 800, height = 1000 } = {}) {
  const c = Math.cos((turn * Math.PI) / 180), s = Math.sin((turn * Math.PI) / 180);
  const f = Math.max(width, height);
  const points = {};
  for (const [name, [x, y, z]] of Object.entries(part.fit.points({ ...part.defaults, ...values }, data))) {
    const depth = away + s * x + c * y;
    points[name] = [width / 2 + (f * (c * x - s * y)) / depth, height / 2 - (f * z) / depth, 1];
  }
  return { id, width, height, points };
}

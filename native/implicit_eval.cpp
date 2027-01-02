// C++ port of the implicit engine's evaluator: primitives.js, frames.js's
// xformPoint/xformDir, expr-lower.js's UN/BIN/TER tables, textures.js's
// sampleTexture, contact.js's contactValue/bulgeOffset (the CONTACT and BULGE
// ops), mesh-field.js's meshDistance/regionOf (the MESH op) and program.js's
// runProgram/evalBatch/evalBatchContact. See implicit_eval.h.
//
// What bit-exact parity needs, beyond native/README.md's rules:
//   - every expression keeps the JS's association: `a - b + c` is (a - b) + c,
//     `m - s * k * 0.25` is m - ((s * k) * 0.25), Math.min(a, b, c) is
//     jsmin(jsmin(a, b), c) (NaN propagates either way, -0 still beats +0);
//   - comparisons are the JS's: `v === v` is v == v, `!==` is != (NaN != NaN);
//   - the JS compares opcode operands with === (warp kind, mirror axis, get
//     component), so a value that is not 1 or 2 is the taper, not 0 or 1 is z
//     — kept as double comparisons;
//   - texels are float32, read and promoted to double, all arithmetic double;
//   - UNION/INTER visit a lane's operands in program order, so arg-min/arg-max
//     ties go to the first operand, as in unionN/intersectN, and the smooth sum
//     accumulates from +0 in that order; the damped UNION_D/INTER_D take the
//     extreme by jsmin/jsmax and sum over the gaps SORTED ascending, as
//     unionD/intersectD (damped_lanes);
//   - CONTACT runs contactValue per lane in its order: the attachment weights,
//     then each slot's c_i over the other slots in slot order (the pair's
//     weight is its FIRST attachment's, either order), then the attachments'
//     2-operand unionN in attachment order; BULGE sums its regions in order
//     from +0;
//   - CONTACT, under eval_contact, captures per lane after its value, from that
//     lane's own c_i and weights, in captureOwner's loop order (capture_owner);
//   - MESH is meshDistance per lane: bvh.cpp's closestPoint (the JS's tree and
//     traversal, so the same triangle on a tie, the same point and distance),
//     +Infinity when it finds no triangle, +0 for a zero distance, else regionOf's
//     branches (closestOnTri's, in its order) pick the pseudonormal JS computed
//     and handed in, and the sign is that of (p - q) . n summed x, y, z in order.
//     The session's BVH is built over the vertices as doubles where a Manifold
//     soup's JS BVH holds float32: every value bvh.cpp stores in the vertex type
//     is a vertex coordinate (a box corner is one), so both convert exactly and
//     all arithmetic is double either way; the tree and every answer are the same.
// Structure differs from the JS, never a lane's arithmetic: register files are
// flat vectors of BATCH-lane blocks; a validated program is decoded once into
// Insts (integer registers and sub-codes); each op dispatches its primitive or
// fn once and loops over the lanes inside; UNION/INTER run operand-major with
// per-lane running extremes (blend_lanes), the damped ones lane-major
// (damped_lanes); the ellipsoid's lane-invariant min(P0, P1, P2) is computed
// once per op; and CONTACT's pair -> attachment
// lookup (lane-invariant: it reads only the program) is tabled once per op.
#include "implicit_eval.h"

#include <algorithm>
#include <cmath>
#include <cstring>

#include "bvh.h"

#include "implicit_math.h"
#include "js_math.h"

namespace ipe {

// narrow (below): a program of fewer primitives than NARROW_PRIMS runs whole; a cluster of
// NARROW_LANES points, or one with NARROW_ENOUGH primitives left, is not split again. Timed on hair.
constexpr int NARROW_PRIMS = 24, NARROW_LANES = 14, NARROW_ENOUGH = 32;

using jsmath::hypot3;
// WASM min/max preserve the sign of zero and propagate NaNs, unlike
// std::fmin/fmax. Canonicalize NaNs to match the portable JS math helpers.
#if defined(__wasm__) && defined(__clang__)
#if __has_builtin(__builtin_elementwise_minimum) && __has_builtin(__builtin_elementwise_maximum)
#define PF_WASM_MINMAX
#endif
#endif
#ifdef PF_WASM_MINMAX
inline double jsmax(double a, double b) {
  const double v = __builtin_elementwise_maximum(a, b);
  return std::isnan(v) ? NAN : v;
}
inline double jsmin(double a, double b) {
  const double v = __builtin_elementwise_minimum(a, b);
  return std::isnan(v) ? NAN : v;
}
#else
using jsmath::jsmax;
using jsmath::jsmin;
#endif

namespace {

enum Op { END = 0, XFORM = 1, XDIR = 2, PRIM = 3, UNION = 4, INTER = 5, NEG = 6, MIN2 = 7, MIRRORP = 8, ADDC = 9,
          ONION = 10, WARP = 11, DISP = 12, SANITIZE = 13, CONTACT = 14, BULGE = 15, UNION_D = 16, INTER_D = 17, GET = 20, CONST = 21, UN = 22, BIN = 23, TER = 24, TEX = 25,
          MESH = 26, CALL = 27 };

// FN_CODES (program.js), pinned by test/implicit-program.test.js.
enum Un { U_NEG, U_ABS, U_FLOOR, U_FRACT, U_SQRT, U_SIN, U_COS, U_NOT, U_COUNT };
enum Bin { B_ADD, B_SUB, B_MUL, B_DIV, B_MIN, B_MAX, B_MOD, B_STEP, B_LT, B_GT, B_LE, B_GE, B_EQ, B_NE, B_AND, B_OR, B_COUNT };
enum Ter { T_CLAMP, T_MIX, T_SMOOTHSTEP, T_SMIN, T_SMAX, T_SELECT, T_COUNT };

inline double sgn(double v) { return v > 0 ? 1 : v < 0 ? -1 : 0; }

inline double sanitize(double v) { return v == v ? (v > BIG ? BIG : v < -BIG ? -BIG : v) : BIG; }
inline double clamp_unit(double v) { return v > -1 ? (v < 1 ? v : 1) : v == v ? -1 : 0; }

inline void warp_point(double* out, double kind, const double* W, double x, double y, double z) {
  if (kind == 1) {
    const double a = -W[0] * z, c = ipm::pf_cos(a), s = ipm::pf_sin(a);
    out[0] = c * x - s * y; out[1] = s * x + c * y; out[2] = z;
  } else if (kind == 2) {
    const double R = W[0], u = R - x, rho = std::sqrt(u * u + z * z);
    out[0] = R - rho; out[1] = y; out[2] = R * ipm::pf_atan2(z, u);
  } else {
    double t = (z - W[0]) / (W[2] - W[0]);
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const double s = W[1] + (W[3] - W[1]) * t;
    out[0] = x / s; out[1] = y / s; out[2] = z;
  }
}

// expr-lower.js's smin2 / smax2.
inline double smin2(double a, double b, double k) {
  if (!(k > 0)) return jsmin(a, b);
  const double h = jsmax(k - std::fabs(a - b), 0) / k;
  return jsmin(a, b) - h * h * k * 0.25;
}
inline double smax2(double a, double b, double k) { return -smin2(-a, -b, k); }

inline double un_fn(int f, double a) {
  switch (f) {
    case U_NEG: return -a;
    case U_ABS: return std::fabs(a);
    case U_FLOOR: return std::floor(a);
    case U_FRACT: return a - std::floor(a);
    case U_SQRT: return std::sqrt(a);
    case U_SIN: return ipm::pf_sin(a);
    case U_COS: return ipm::pf_cos(a);
    default: return a == 0 ? 1 : 0;   // U_NOT
  }
}

inline double bin_fn(int f, double a, double b) {
  switch (f) {
    case B_ADD: return a + b;
    case B_SUB: return a - b;
    case B_MUL: return a * b;
    case B_DIV: return a / b;
    case B_MIN: return jsmin(a, b);
    case B_MAX: return jsmax(a, b);
    case B_MOD: return a - b * std::floor(a / b);
    case B_STEP: return b < a ? 0 : 1;    // step(e = a, x = b)
    case B_LT: return a < b ? 1 : 0;
    case B_GT: return a > b ? 1 : 0;
    case B_LE: return a <= b ? 1 : 0;
    case B_GE: return a >= b ? 1 : 0;
    case B_EQ: return a == b ? 1 : 0;
    case B_NE: return a != b ? 1 : 0;
    case B_AND: return a != 0 && b != 0 ? 1 : 0;
    default: return a != 0 || b != 0 ? 1 : 0;   // B_OR
  }
}

inline double ter_fn(int f, double a, double b, double c) {
  switch (f) {
    case T_CLAMP: return jsmin(jsmax(a, b), c);
    case T_MIX: return a * (1 - c) + b * c;
    case T_SMOOTHSTEP: {
      const double t = jsmin(jsmax((c - a) / (b - a), 0), 1);
      return t * t * (3 - 2 * t);
    }
    case T_SMIN: return smin2(a, b, c);
    case T_SMAX: return smax2(a, b, c);
    default: return a != 0 ? b : c;   // T_SELECT
  }
}

// Highest P index each primitive reads, plus one (evalPrim).
int prim_params(double code) {
  if (code == 1) return 1;
  if (code == 2) return 3;
  if (code == 3) return 7;
  if (code == 4) return 12;
  if (code == 5) return 4;
  if (code == 6) return 3;
  if (code == 7) return 2;
  if (code == 8) return 4;
  if (code == 9) return 10;
  return -1;   // evalPrim throws on an unknown code
}

inline bool is_index(double v, double limit) { return v >= 0 && v < limit && v == std::floor(v); }

// contact.js's packed layouts.
constexpr int ATTACH_STRIDE = 8;   // [ia, ib, ax, ay, az, r0, band, k]
constexpr int BULGE_STRIDE = 5;    // [cx, cy, cz, A, rho]

// contact.js's attachWeight (A: one attachment's 8 doubles).
inline double attach_weight(const double* A, double x, double y, double z) {
  const double dx = x - A[2], dy = y - A[3], dz = z - A[4];
  const double d = std::sqrt(dx * dx + dy * dy + dz * dz);
  double t = (d - A[5]) / A[6];
  t = jsmax(0, jsmin(1, t));
  return 1 - t * t * (3 - 2 * t);
}

// contact.js cutPiece: slot i's value maxed, in slot order, with its cut against every
// other slot, eased by the pair's first attachment's weight when above 0.
inline double cut_piece(const double* g, int nK, int i, double cl, const int32_t* pairA, const double* w) {
  double ci = g[i];
  for (int j = 0; j < nK; j++) {
    if (j == i) continue;
    const int32_t a = pairA[i * nK + j];
    const double wij = a >= 0 ? w[a] : 0;
    // contact.js: a bare cut of two pieces more than cl apart changes no bit; skip it.
    if (!(wij > 0) && g[i] + g[j] > cl + 1e-9 * (std::fabs(g[i]) + std::fabs(g[j]) + cl)) continue;
    const double cut = (g[i] - g[j] + cl) * 0.5;
    const double u = wij > 0 ? cut + wij * (g[i] - cut) : cut;
    ci = jsmax(ci, u);
  }
  return ci;
}

// primitives.js's unionN(v, 2, k) on [a, b], k > 0 (the caller's kk > 0 test).
inline double union2(double a, double b, double k) {
  double m = a;
  int am = 0;
  if (b < m) { m = b; am = 1; }
  if (!(k > 0)) return m;
  double s = 0;
  if (am != 0) { const double g = k - (a - m); if (g > 0) { const double h = g / k; s += h * h; } }
  if (am != 1) { const double g = k - (b - m); if (g > 0) { const double h = g / k; s += h * h; } }
  return m - s * k * 0.25;
}

// program.js's captureOwner: one lane of the contact op's capture, from what the
// lane's contactValue just computed — cs[j] slot j's cut value, w[a] the attachment
// weights. kid[j] is slot j's child index, rank[j] its tie rank (doubles, read from the
// program and compared as the JS compares them). Same loops, same order, same tests.
void capture_owner(const Capture& cap, int lane, const double* kid, const double* rank, int nK, const double* att, int nA,
                   const double* cs, const double* w, double* sh) {
  const size_t q = (size_t)lane * (size_t)cap.K;
  // Each slot's share: its cut, lowered by every attachment blend it takes part in, in order.
  for (int j = 0; j < nK; j++) sh[j] = cs[j];
  for (int a = 0; a < nA; a++) {   // a blend lowers both of its pieces' shares
    const double* A = att + (size_t)a * ATTACH_STRIDE;
    const double kk = A[7] * w[a];
    if (!(w[a] > 0) || !(kk > 0)) continue;
    const int ia = (int)A[0], ib = (int)A[1];
    const double u = union2(cs[ia], cs[ib], kk);
    if (u < sh[ia]) sh[ia] = u;
    if (u < sh[ib]) sh[ib] = u;
  }
  if (cap.cuts) for (int j = 0; j < nK; j++) cap.cuts[q + (size_t)kid[j]] = cs[j];
  if (cap.shares) for (int j = 0; j < nK; j++) cap.shares[q + (size_t)kid[j]] = sh[j];
  if (cap.piece) {
    // The least share; a tie to a child whose own cut is the share, then the lesser rank,
    // then the lesser child (program.js's comment has the why).
    int bp = -1, bo = 1;
    double bs = INFINITY;
    for (int j = 0; j < nK; j++) {
      const double sj = sh[j];
      const int own = sj == cs[j] ? 0 : 1;
      if (bp < 0 || sj < bs || (sj == bs && (own < bo || (own == bo && (rank[j] < rank[bp] || (rank[j] == rank[bp] && kid[j] < kid[bp])))))) {
        bp = j; bs = sj; bo = own;
      }
    }
    cap.piece[lane] = (int32_t)kid[bp];
  }
  if (cap.owner) {
    // TEST-ONLY, as in program.js: no production stage captures `owner` (meshing reads `piece`).
    // The least cut (the first, on a tie); overlapping attachment zones merge to the lesser child
    // of the pair holding it, until stable.
    int best = 0;
    for (int j = 1; j < nK; j++) if (cs[j] < cs[best]) best = j;
    int owner = (int)kid[best];
    for (bool moved = true; moved;) {
      moved = false;
      for (int a = 0; a < nA; a++) {
        if (!(w[a] > 0)) continue;
        const double* A = att + (size_t)a * ATTACH_STRIDE;
        const int ka = (int)kid[(int)A[0]], kb = (int)kid[(int)A[1]];
        const int lo = ka < kb ? ka : kb;
        if ((ka == owner || kb == owner) && lo < owner) { owner = lo; moved = true; }
      }
    }
    cap.owner[lane] = owner;
  }
}

// contact.js's bulgeOffset (R: nR regions of 5 doubles).
inline double bulge_offset(const double* R, int nR, double x, double y, double z) {
  double s = 0;
  for (int k = 0; k < nR; k++, R += BULGE_STRIDE) {
    const double dx = x - R[0], dy = y - R[1], dz = z - R[2];
    const double t = std::sqrt(dx * dx + dy * dy + dz * dz) / R[4];
    s += t < 1 ? R[3] * ((1 - t * t) * (1 - t * t)) : 0;
  }
  return s;
}

// mesh-field.js's NORMALS_PER_TRI and region codes (a region is its normal's slot).
constexpr int NORMALS_PER_TRI = 21;
enum Region { FACE = 0, EDGE_AB = 1, EDGE_BC = 2, EDGE_CA = 3, CORNER_A = 4, CORNER_B = 5, CORNER_C = 6 };

// mesh-field.js's regionOf: closestOnTri's branches, on the same expressions, in the same order.
inline int region_of(double px, double py, double pz, const double* V, size_t base) {
  const double ax = V[base], ay = V[base + 1], az = V[base + 2];
  const double bx = V[base + 3], by = V[base + 4], bz = V[base + 5];
  const double cx = V[base + 6], cy = V[base + 7], cz = V[base + 8];
  const double abx = bx - ax, aby = by - ay, abz = bz - az;
  const double acx = cx - ax, acy = cy - ay, acz = cz - az;
  const double apx = px - ax, apy = py - ay, apz = pz - az;
  const double d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return CORNER_A;
  const double bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const double d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return CORNER_B;
  const double vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return EDGE_AB;
  const double cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const double d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return CORNER_C;
  const double vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return EDGE_CA;
  const double va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) return EDGE_BC;
  return FACE;
}

std::vector<Session*> g_sessions;   // id = index + 1; null once destroyed

}  // namespace

namespace {
void decode(Program& p);   // below run's helpers; validate calls it on success

// primitives.js's triangle pieces (Quilez udTriangle). edgeSide: which side of edge e the
// point p (taken from the edge's start) lies on, about the normal n — (e x n) . p, positive
// toward the inside. segmentSq: the squared distance from p (from the edge's start) to the
// segment along e. The JS's association, term for term.
__attribute__((always_inline)) inline double edge_side(double ex, double ey, double ez, double nx, double ny, double nz,
                                                       double px, double py, double pz) {
  const double cx = ey * nz - ez * ny, cy = ez * nx - ex * nz, cz = ex * ny - ey * nx;
  return cx * px + cy * py + cz * pz;
}
__attribute__((always_inline)) inline double segment_sq(double ex, double ey, double ez, double px, double py, double pz) {
  double t = (ex * px + ey * py + ez * pz) / (ex * ex + ey * ey + ez * ez);
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const double qx = ex * t - px, qy = ey * t - py, qz = ez * t - pz;
  return qx * qx + qy * qy + qz * qz;
}

// eval_prim's body, forced inline so prim_lanes<CODE> folds the switch away.
__attribute__((always_inline)) inline double prim_at(int code, const double* P, double x, double y, double z) {
  switch (code) {
    case 1: return hypot3(x, y, z) - P[0];
    case 2: return jsmin(jsmin(P[0], P[1]), P[2]) * (hypot3(x / P[0], y / P[1], z / P[2]) - 1);
    case 3: {
      const double px = x - P[0], py = y - P[1], pz = z - P[2];
      const double bx = P[3] - P[0], by = P[4] - P[1], bz = P[5] - P[2];
      const double bb = bx * bx + by * by + bz * bz;
      double h = bb > 0 ? (px * bx + py * by + pz * bz) / bb : 0;
      h = h < 0 ? 0 : h > 1 ? 1 : h;
      return hypot3(px - bx * h, py - by * h, pz - bz * h) - P[6];
    }
    case 4: {
      const double pax = x - P[0], pay = y - P[1], paz = z - P[2];
      const double bax = P[3], bay = P[4], baz = P[5], l2 = P[6], rr = P[7], a2 = P[8], il2 = P[9];
      const double yv = pax * bax + pay * bay + paz * baz, zv = yv - l2;
      const double xx = pax * l2 - bax * yv, xy = pay * l2 - bay * yv, xz = paz * l2 - baz * yv;
      const double x2 = xx * xx + xy * xy + xz * xz, y2 = yv * yv * l2, z2 = zv * zv * l2;
      const double k = sgn(rr) * rr * rr * x2;
      // The JS's three returns as selects, with one square root: the lanes then run without branches.
      const bool atB = sgn(zv) * a2 * z2 > k, atA = sgn(yv) * a2 * y2 < k;
      const double q = std::sqrt(atB ? x2 + z2 : atA ? x2 + y2 : x2 * a2 * il2);
      const double side = (q + yv * rr) * il2, end = q * il2;
      return (atB || atA ? end : side) - (atB ? P[11] : P[10]);
    }
    case 5: {
      const double r = P[3];
      const double qx = std::fabs(x) - P[0] + r, qy = std::fabs(y) - P[1] + r, qz = std::fabs(z) - P[2] + r;
      return hypot3(jsmax(qx, 0), jsmax(qy, 0), jsmax(qz, 0)) + jsmin(jsmax(jsmax(qx, qy), qz), 0) - r;
    }
    case 6: {
      const double r = P[2];
      const double dx = std::sqrt(x * x + y * y) - P[1] + r, dz = std::fabs(z) - P[0] + r;
      const double mx = jsmax(dx, 0), mz = jsmax(dz, 0);
      return std::sqrt(mx * mx + mz * mz) + jsmin(jsmax(dx, dz), 0) - r;
    }
    case 7: {
      const double q = std::sqrt(x * x + y * y) - P[0];
      return std::sqrt(q * q + z * z) - P[1];
    }
    case 9: {
      // P = a, b, c, r: the exact unsigned distance to the triangle, less r. The edges and
      // the normal are recomputed per evaluation, as the JS does; the inside test is three
      // strict > 0, and the edge minimum two explicit compares (m2 < m, then m3 < m).
      const double bax = P[3] - P[0], bay = P[4] - P[1], baz = P[5] - P[2];
      const double cbx = P[6] - P[3], cby = P[7] - P[4], cbz = P[8] - P[5];
      const double acx = P[0] - P[6], acy = P[1] - P[7], acz = P[2] - P[8];
      const double pax = x - P[0], pay = y - P[1], paz = z - P[2];
      const double pbx = x - P[3], pby = y - P[4], pbz = z - P[5];
      const double pcx = x - P[6], pcy = y - P[7], pcz = z - P[8];
      const double nx = bay * acz - baz * acy, ny = baz * acx - bax * acz, nz = bax * acy - bay * acx;
      if (edge_side(bax, bay, baz, nx, ny, nz, pax, pay, paz) > 0
          && edge_side(cbx, cby, cbz, nx, ny, nz, pbx, pby, pbz) > 0
          && edge_side(acx, acy, acz, nx, ny, nz, pcx, pcy, pcz) > 0) {
        const double dn = nx * pax + ny * pay + nz * paz;
        return std::sqrt((dn * dn) / (nx * nx + ny * ny + nz * nz)) - P[9];
      }
      double m = segment_sq(bax, bay, baz, pax, pay, paz);
      const double m2 = segment_sq(cbx, cby, cbz, pbx, pby, pbz);
      if (m2 < m) m = m2;
      const double m3 = segment_sq(acx, acy, acz, pcx, pcy, pcz);
      if (m3 < m) m = m3;
      return std::sqrt(m) - P[9];
    }
    default: return P[0] * x + P[1] * y + P[2] * z - P[3];   // 8; validate() refuses others
  }
}
}  // namespace

double eval_prim(int code, const double* P, double x, double y, double z) { return prim_at(code, P, x, y, z); }

MeshField::~MeshField() { bvh_destroy(bvh); }

// mesh-field.js's meshDistance.
double mesh_distance(const MeshField& f, double x, double y, double z) {
  const double p[3] = {x, y, z};
  double r[4];   // [qx, qy, qz, dist]
  const int32_t tri = bvh_closest_point(f.bvh, p, r);
  if (tri < 0) return INFINITY;   // no triangle found: NaN, infinite or overflowing input
  const double d = r[3];
  if (d == 0) return 0;           // +0, whatever the sign test would say
  const size_t n = (size_t)tri * NORMALS_PER_TRI + (size_t)region_of(x, y, z, f.verts.data(), (size_t)tri * 9) * 3;
  const double* N = f.normals.data();
  const double s = (x - r[0]) * N[n] + (y - r[1]) * N[n + 1] + (z - r[2]) * N[n + 2];
  return s < 0 ? -d : d;
}

bool runnable(const Session& s, const Program& p) {
  return p.ok && p.maxSlot < (int)s.textures.size() && p.maxMesh < (int)s.meshes.size() && p.maxFormula < (int)s.formulas.size();
}

double sample_texture(const Texture& t, double u, double v) {
  const double uc = u > 0 ? (u < 1 ? u : 1) : 0;   // NaN fails `u > 0` -> 0
  const double vc = v > 0 ? (v < 1 ? v : 1) : 0;
  const double fx = uc * (t.width - 1), fy = vc * (t.height - 1);
  const double x0 = std::floor(fx), y0 = std::floor(fy);
  const double x1 = x0 + 1 < t.width ? x0 + 1 : x0, y1 = y0 + 1 < t.height ? y0 + 1 : y0;
  const double ax = fx - x0, ay = fy - y0;
  const float* d = t.data.data();
  const int w = t.width, ix0 = (int)x0, ix1 = (int)x1, iy0 = (int)y0, iy1 = (int)y1;
  const double top = (double)d[iy0 * w + ix0] * (1 - ax) + (double)d[iy0 * w + ix1] * ax;
  const double bot = (double)d[iy1 * w + ix0] * (1 - ax) + (double)d[iy1 * w + ix1] * ax;
  return top * (1 - ay) + bot * ay;
}

void validate(Program& p) {
  p.ok = false;
  p.maxSlot = -1;
  p.maxMesh = -1;
  p.maxFormula = -1;
  p.maxKid = -1;
  const std::vector<double>& c = p.code;
  const size_t len = c.size();
  if (len < 2) return;
  const double nP = c[0], nV = c[1];
  if (!(nP >= 1 && nP <= 1e7 && nP == std::floor(nP)) || !(nV >= 0 && nV <= 1e7 && nV == std::floor(nV))) return;
  p.nP = (int)nP;
  p.nV = (int)nV;
  size_t pc = 2;
  auto has = [&](size_t k) { return pc + k <= len; };
  auto isP = [&](size_t at) { return is_index(c[at], nP); };
  auto isV = [&](size_t at) { return is_index(c[at], nV); };
  for (;;) {
    if (!has(1)) return;   // ran off the end: the JS reads undefined -> bad opcode
    const double op = c[pc];
    if (op != std::floor(op)) return;
    switch ((int)op) {
      case END:
        if (!has(2) || !isV(pc + 1)) return;
        p.ok = true;
        decode(p);
        return;
      case XFORM: case XDIR:
        if (!has(15) || !isP(pc + 1) || !isP(pc + 2)) return;
        pc += 15; break;
      case PRIM: {
        if (!has(5) || !isV(pc + 2) || !isP(pc + 3) || !is_index(c[pc + 4], 1e9)) return;
        const int need = prim_params(c[pc + 1]);
        const size_t np = (size_t)c[pc + 4];
        if (need < 0 || np < (size_t)need || !has(5 + np)) return;
        pc += 5 + np; break;
      }
      case UNION: case INTER: case UNION_D: case INTER_D: {
        if (!has(4) || !isV(pc + 1) || !is_index(c[pc + 3], 1e9) || c[pc + 3] < 1) return;
        const size_t cnt = (size_t)c[pc + 3];
        if (!has(4 + cnt)) return;
        for (size_t j = 0; j < cnt; j++) if (!isV(pc + 4 + j)) return;
        pc += 4 + cnt; break;
      }
      case CONTACT: {
        // [CONTACT, dst, p, cl, nK, nA, kid x nK, att x nA, (child, rank) x nK]; every slot
        // index (ia, ib) must name an operand, as the JS would read undefined, and every child
        // index must be one an owner array holds (below MAX_OWNER_K).
        if (!has(6) || !isV(pc + 1) || !isP(pc + 2) || !is_index(c[pc + 4], 1e9) || c[pc + 4] < 1 || !is_index(c[pc + 5], 1e9)) return;
        const size_t nK = (size_t)c[pc + 4], nA = (size_t)c[pc + 5];
        if (nK > len || nA > len / ATTACH_STRIDE || !has(6 + nK + nA * ATTACH_STRIDE + 2 * nK)) return;
        for (size_t j = 0; j < nK; j++) if (!isV(pc + 6 + j)) return;
        const size_t ao = pc + 6 + nK, ko = ao + nA * ATTACH_STRIDE;
        for (size_t a = 0; a < nA; a++) {
          if (!is_index(c[ao + a * ATTACH_STRIDE], (double)nK) || !is_index(c[ao + a * ATTACH_STRIDE + 1], (double)nK)) return;
        }
        for (size_t j = 0; j < nK; j++) {
          if (!is_index(c[ko + j], MAX_OWNER_K)) return;
          if ((int)c[ko + j] > p.maxKid) p.maxKid = (int)c[ko + j];
        }
        pc = ko + 2 * nK;
        break;
      }
      case BULGE: {
        if (!has(5) || !isV(pc + 1) || !isV(pc + 2) || !isP(pc + 3) || !is_index(c[pc + 4], 1e9)) return;
        const size_t nR = (size_t)c[pc + 4];
        if (nR > len / BULGE_STRIDE || !has(5 + nR * BULGE_STRIDE)) return;
        pc += 5 + nR * BULGE_STRIDE; break;
      }
      case NEG: case SANITIZE:
        if (!has(3) || !isV(pc + 1) || !isV(pc + 2)) return;
        pc += 3; break;
      case MIN2:
        if (!has(4) || !isV(pc + 1) || !isV(pc + 2) || !isV(pc + 3)) return;
        pc += 4; break;
      case MIRRORP:
        if (!has(4) || !isP(pc + 1) || !isP(pc + 2)) return;
        pc += 4; break;
      case ADDC: case ONION:
        if (!has(4) || !isV(pc + 1) || !isV(pc + 2)) return;
        pc += 4; break;
      case WARP: {
        if (!has(5) || !isP(pc + 2) || !isP(pc + 3) || !is_index(c[pc + 4], 1e9)) return;
        const double kind = c[pc + 1];
        const size_t need = kind == 1 || kind == 2 ? 1 : 4, np = (size_t)c[pc + 4];
        if (np < need || !has(5 + np)) return;
        pc += 5 + np; break;
      }
      case DISP:
        if (!has(5) || !isV(pc + 1) || !isV(pc + 2) || !isV(pc + 3)) return;
        pc += 5; break;
      case GET:
        if (!has(4) || !isV(pc + 1) || !isP(pc + 2)) return;
        pc += 4; break;
      case CONST:
        if (!has(3) || !isV(pc + 1)) return;
        pc += 3; break;
      case UN:
        if (!has(4) || !is_index(c[pc + 1], U_COUNT) || !isV(pc + 2) || !isV(pc + 3)) return;
        pc += 4; break;
      case BIN:
        if (!has(5) || !is_index(c[pc + 1], B_COUNT) || !isV(pc + 2) || !isV(pc + 3) || !isV(pc + 4)) return;
        pc += 5; break;
      case TER:
        if (!has(6) || !is_index(c[pc + 1], T_COUNT) || !isV(pc + 2) || !isV(pc + 3) || !isV(pc + 4) || !isV(pc + 5)) return;
        pc += 6; break;
      case TEX:
        if (!has(5) || !isV(pc + 1) || !is_index(c[pc + 2], 1e9) || !isV(pc + 3) || !isV(pc + 4)) return;
        if ((int)c[pc + 2] > p.maxSlot) p.maxSlot = (int)c[pc + 2];
        pc += 5; break;
      case MESH:   // [MESH, dst, p, slot]
        if (!has(4) || !isV(pc + 1) || !isP(pc + 2) || !is_index(c[pc + 3], 1e9)) return;
        if ((int)c[pc + 3] > p.maxMesh) p.maxMesh = (int)c[pc + 3];
        pc += 4; break;
      case CALL:   // [CALL, dst, p, slot]
        if (!has(4) || !isV(pc + 1) || !isP(pc + 2) || !is_index(c[pc + 3], 1e9)) return;
        if ((int)c[pc + 3] > p.maxFormula) p.maxFormula = (int)c[pc + 3];
        pc += 4; break;
      default: return;
    }
  }
}

namespace {

// The ops' register operands and sub-codes as ints, once per program (see Inst).
// A rounded polygon repeatedly evaluates smax(d, x*ax + y*ay + bias, k).
// Fuse these lane loops at decode time so projection and grid sampling both
// avoid writing full register blocks for each product, sum and literal.
// This is private to the decoded interpreter, never a wire opcode.
constexpr int PLANE_BLEND = -1;
void fuse_planes(Program& p) {
  auto& ops = p.insts;
  p.planes.clear();
  if (ops.size() < 10 || (size_t)p.nV > ops.size()*2) return;
  // Conservatively track the last read of each register. The inline
  // operand lists are the only sources outside a/b/c.
  std::vector<size_t> last(p.nV, 0);
  for (size_t i = 0; i < ops.size(); ++i) {
    const auto& op = ops[i];
    for (int r : {op.a, op.b, op.c}) if ((unsigned)r < last.size()) last[r] = i;
    switch (op.op) {
      case UNION: case INTER: case UNION_D: case INTER_D: case CONTACT: {
        int at = op.at + (op.op == CONTACT ? 3 : 2);
        for (int j = 0; j < op.cnt; ++j) last[(int)p.code[at+j]] = i;
        break;
      }
    }
  }
  size_t write = 0;
  for (size_t i = 0; i < ops.size(); ++i) {
    const size_t begin = i;
    auto literal = [&](double& value, int& reg) {
      if (i >= ops.size() || ops[i].op != CONST) return false;
      value = p.code[ops[i].at];
      reg = ops[i++].d;
      if (i < ops.size() && ops[i].op == UN && ops[i].sub == U_NEG && ops[i].a == reg) {
        value = -value;
        reg = ops[i++].d;
      }
      return true;
    };
    auto binary = [&](int fn, int a, int b, int& dst) {
      if (i >= ops.size() || ops[i].op != BIN || ops[i].sub != fn || ops[i].a != a || ops[i].b != b) return false;
      dst = ops[i++].d;
      return true;
    };
    auto term = [&](double& factor, int& src, int& dst) {
      int k;
      if (!literal(factor, k) || i >= ops.size()) return false;
      src = ops[i].a;
      return binary(B_MUL, src, k, dst);
    };
    PlaneBlend plane;
    int x, y, u, v, sum, bias, dist, k;
    if (term(plane.x, x, u) && term(plane.y, y, v) && binary(B_ADD, u, v, sum)
        && literal(plane.bias, bias) && binary(B_ADD, sum, bias, dist)
        && literal(plane.radius, k) && i < ops.size()) {
      const auto& end = ops[i];
      const int first = ops[begin].d;
      bool safe = end.op == TER && (end.sub == T_SMAX || end.sub == T_SMIN)
          && end.b == dist && end.c == k && x < first && y < first && end.a < first;
      // Only fold fresh, consecutive temporaries with no later readers.
      for (size_t j = begin; safe && j <= i; ++j)
        safe = ops[j].d == first + (int)(j - begin) && (j == i || last[ops[j].d] <= i);
      if (safe) {
        ops[write++] = {PLANE_BLEND, end.sub, end.d, end.a, x, y, (int)p.planes.size(), 0};
        p.planes.push_back(plane);
        continue;
      }
    }
    i = begin;
    ops[write++] = ops[i];
  }
  ops.resize(write);
}

void decode(Program& p) {
  const double* c = p.code.data();
  std::vector<Inst>& out = p.insts;
  out.clear();
  size_t pc = 2;
  for (;;) {
    Inst I{(int32_t)c[pc], -1, 0, 0, 0, 0, 0, 0};
    switch (I.op) {
      case END: {
        I.a = (int32_t)c[pc + 1]; out.push_back(I);
        // Only rigid frames, primitives and unions: what narrow() has bounds for.
        int prims = 0;
        bool tree = true;
        for (const Inst& J : out) { if (J.op == PRIM) prims++; else if (J.op != XFORM && J.op != UNION && J.op != UNION_D && J.op != END) tree = false; }
        p.narrows = tree && prims >= NARROW_PRIMS;
        fuse_planes(p);
        return;
      }
      case XFORM: case XDIR: I.d = (int32_t)c[pc + 1]; I.a = (int32_t)c[pc + 2]; I.at = (int32_t)(pc + 3); pc += 15; break;
      case PRIM:
        I.sub = (int32_t)c[pc + 1]; I.d = (int32_t)c[pc + 2]; I.a = (int32_t)c[pc + 3]; I.at = (int32_t)(pc + 5);
        pc += 5 + (size_t)c[pc + 4]; break;
      case UNION: case INTER: case UNION_D: case INTER_D:
        I.d = (int32_t)c[pc + 1]; I.at = (int32_t)(pc + 2); I.cnt = (int32_t)c[pc + 3]; pc += 4 + (size_t)I.cnt; break;
      case CONTACT:
        I.d = (int32_t)c[pc + 1]; I.a = (int32_t)c[pc + 2]; I.at = (int32_t)(pc + 3);
        I.cnt = (int32_t)c[pc + 4]; I.b = (int32_t)c[pc + 5];
        pc += 6 + 3 * (size_t)I.cnt + (size_t)I.b * ATTACH_STRIDE; break;
      case BULGE:
        I.d = (int32_t)c[pc + 1]; I.a = (int32_t)c[pc + 2]; I.b = (int32_t)c[pc + 3]; I.cnt = (int32_t)c[pc + 4];
        I.at = (int32_t)(pc + 5); pc += 5 + (size_t)I.cnt * BULGE_STRIDE; break;
      case NEG: case SANITIZE: I.d = (int32_t)c[pc + 1]; I.a = (int32_t)c[pc + 2]; pc += 3; break;
      case MIN2: I.d = (int32_t)c[pc + 1]; I.a = (int32_t)c[pc + 2]; I.b = (int32_t)c[pc + 3]; pc += 4; break;
      case MIRRORP: {
        const double axis = c[pc + 3];
        I.sub = axis == 0 ? 0 : axis == 1 ? 1 : axis == 2 ? 2 : -1;
        I.d = (int32_t)c[pc + 1]; I.a = (int32_t)c[pc + 2]; pc += 4; break;
      }
      case ADDC: case ONION: I.d = (int32_t)c[pc + 1]; I.a = (int32_t)c[pc + 2]; I.at = (int32_t)(pc + 3); pc += 4; break;
      case WARP: {
        const double kind = c[pc + 1];
        I.sub = kind == 1 ? 1 : kind == 2 ? 2 : 0;
        I.d = (int32_t)c[pc + 2]; I.a = (int32_t)c[pc + 3]; I.at = (int32_t)(pc + 5);
        pc += 5 + (size_t)c[pc + 4]; break;
      }
      case DISP:
        I.d = (int32_t)c[pc + 1]; I.a = (int32_t)c[pc + 2]; I.b = (int32_t)c[pc + 3]; I.at = (int32_t)(pc + 4); pc += 5; break;
      case GET: {
        const double comp = c[pc + 3];
        I.sub = comp == 0 ? 0 : comp == 1 ? 1 : 2;
        I.d = (int32_t)c[pc + 1]; I.a = (int32_t)c[pc + 2]; pc += 4; break;
      }
      case CONST: I.d = (int32_t)c[pc + 1]; I.at = (int32_t)(pc + 2); pc += 3; break;
      case UN: I.sub = (int32_t)c[pc + 1]; I.d = (int32_t)c[pc + 2]; I.a = (int32_t)c[pc + 3]; pc += 4; break;
      case BIN:
        I.sub = (int32_t)c[pc + 1]; I.d = (int32_t)c[pc + 2]; I.a = (int32_t)c[pc + 3]; I.b = (int32_t)c[pc + 4]; pc += 5; break;
      case TER:
        I.sub = (int32_t)c[pc + 1]; I.d = (int32_t)c[pc + 2]; I.a = (int32_t)c[pc + 3]; I.b = (int32_t)c[pc + 4];
        I.c = (int32_t)c[pc + 5]; pc += 6; break;
      case TEX:
        I.sub = (int32_t)c[pc + 2]; I.d = (int32_t)c[pc + 1]; I.a = (int32_t)c[pc + 3]; I.b = (int32_t)c[pc + 4]; pc += 5; break;
      case CALL: case MESH: I.d = (int32_t)c[pc + 1]; I.a = (int32_t)c[pc + 2]; I.sub = (int32_t)c[pc + 3]; pc += 4; break;
      default: return;   // unreachable: decode runs on validated programs only
    }
    out.push_back(I);
  }
}

// One primitive over n lanes: the code is dispatched once per op, the lane loop
// is eval_prim's case body (inlined), with the same arithmetic per lane. The
// ellipsoid's min(P0, P1, P2) is lane-invariant, so it is computed once — the
// same double every lane would compute.
template <int CODE>
void prim_lanes(const double* P, const double* X, const double* Y, const double* Z, int n, double* d) {
  if (CODE == 2) {
    const double r = jsmin(jsmin(P[0], P[1]), P[2]), p0 = P[0], p1 = P[1], p2 = P[2];
    for (int i = 0; i < n; i++) d[i] = r * (hypot3(X[i] / p0, Y[i] / p1, Z[i] / p2) - 1);
  } else {
    for (int i = 0; i < n; i++) d[i] = prim_at(CODE, P, X[i], Y[i], Z[i]);
  }
}

// unionN / intersectN over n lanes, operand-major: each pass runs one operand
// across every lane, and a lane's own operations are the same, in the same
// operand order, as primitives.js's unionN / intersectN (first-wins ties, the sum
// from +0).
template <bool UNI>
void blend_lanes(Session& s, const double* const* src, int cnt, double k, int n, double* d) {
  double* m = s.um.data();
  double* sum = s.us.data();
  int32_t* am = s.uam.data();
  const double* v0 = src[0];
  for (int i = 0; i < n; i++) { m[i] = v0[i]; am[i] = 0; }
  for (int j = 1; j < cnt; j++) {
    const double* v = src[j];
    for (int i = 0; i < n; i++) {
      if (UNI ? v[i] < m[i] : v[i] > m[i]) { m[i] = v[i]; am[i] = j; }
    }
  }
  if (!(k > 0)) { for (int i = 0; i < n; i++) d[i] = m[i]; return; }
  for (int i = 0; i < n; i++) sum[i] = 0;
  for (int j = 0; j < cnt; j++) {
    const double* v = src[j];
    for (int i = 0; i < n; i++) {
      if (j == am[i]) continue;
      const double g = UNI ? k - (v[i] - m[i]) : k - (m[i] - v[i]);
      if (g > 0) { const double h = g / k; sum[i] += h * h; }
    }
  }
  for (int i = 0; i < n; i++) d[i] = UNI ? m[i] - sum[i] * k * 0.25 : m[i] + sum[i] * k * 0.25;
}

// primitives.js's DAMPED_WIDTH: the double nearest (2 + sqrt 2)/4.
constexpr double DAMPED_WIDTH = 0.8535533905932737;

// unionD / intersectD (UNION_D / INTER_D), the partition blend: per lane, the
// extreme by jsmin / jsmax over the operands in order (Math.min / Math.max), then
// primitives.js's dampedSink — the gaps under c gathered in operand order and
// insertion-sorted ascending (`>` shifts, as the JS), the prefix solve with the
// same operations in the same order (A += g; B += g * g; disc = A * A - q * (B - cc),
// clamped at 0; y = (A + sqrt(disc)) / q), and only a positive sink applied. The
// sorted gaps depend only on the multiset of operands, so any operand order gives
// the same bits, as in the JS.
template <bool UNI>
void damped_lanes(Session& s, const double* const* src, int cnt, double k, int n, double* d) {
  if (s.dbuf.size() < (size_t)cnt) s.dbuf.resize(cnt);
  double* buf = s.dbuf.data();
  const double c = k * DAMPED_WIDTH, cc = c * c;
  for (int i = 0; i < n; i++) {
    double m = src[0][i];
    for (int j = 1; j < cnt; j++) m = UNI ? jsmin(m, src[j][i]) : jsmax(m, src[j][i]);
    if (!(k > 0) || !(m > -INFINITY && m < INFINITY)) { d[i] = m; continue; }
    int p = 0;
    for (int j = 0; j < cnt; j++) {
      const double g = UNI ? src[j][i] - m : m - src[j][i];
      if (!(g < c)) continue;
      int q = p++;
      while (q > 0 && buf[q - 1] > g) { buf[q] = buf[q - 1]; q--; }
      buf[q] = g;
    }
    double A = 0, B = 0, y = c;
    for (int j = 1; j < p; j++) {
      const double g = buf[j];
      if (!(g < y)) break;
      A += g; B += g * g;
      const double q = (double)(j + 1);
      double disc = A * A - q * (B - cc);
      if (disc < 0) disc = 0;
      y = (A + std::sqrt(disc)) / q;
    }
    const double sk = c - y;
    d[i] = sk > 0 ? (UNI ? m - sk : m + sk) : m;
  }
}

}  // namespace

namespace {
void run_at(Session& s, const Program& p, const double* X, const double* Y, const double* Z, int n, double* out,
            const Capture* cap, int off, const Focus* focus, double* PX, double* PY, double* PZ, double* V);
}

void run(Session& s, const Program& p, const double* X, const double* Y, const double* Z, int n, double* out,
         const Capture* cap, int off, const Focus* focus) {
  // A CALL runs its formula on the blocks past the program's own: one point register, formulaV values.
  const bool calls = p.maxFormula >= 0;
  const size_t needP = (size_t)(p.nP + calls) * BATCH, needV = (size_t)((p.nV > 0 ? p.nV : 1) + (calls ? s.formulaV : 0)) * BATCH;
  if (s.PX.size() < needP) { s.PX.resize(needP); s.PY.resize(needP); s.PZ.resize(needP); }
  if (s.V.size() < needV) s.V.resize(needV);
  if (s.um.size() < (size_t)BATCH) { s.um.resize(BATCH); s.us.resize(BATCH); s.uam.resize(BATCH); }
  run_at(s, p, X, Y, Z, n, out, cap, off, focus, s.PX.data(), s.PY.data(), s.PZ.data(), s.V.data());
}

namespace {
void run_at(Session& s, const Program& p, const double* X, const double* Y, const double* Z, int n, double* out,
            const Capture* cap, int off, const Focus* focus, double* PX, double* PY, double* PZ, double* V) {
  auto px = [&](int32_t r) { return PX + (size_t)r * BATCH; };
  auto py = [&](int32_t r) { return PY + (size_t)r * BATCH; };
  auto pz = [&](int32_t r) { return PZ + (size_t)r * BATCH; };
  auto vr = [&](int32_t r) { return V + (size_t)r * BATCH; };
  std::memcpy(PX, X, sizeof(double) * n);
  std::memcpy(PY, Y, sizeof(double) * n);
  std::memcpy(PZ, Z, sizeof(double) * n);
  const double* c = p.code.data();
  const size_t steps = focus ? focus->insts.size() : p.insts.size();
  for (size_t step = 0; step < steps; step++) {
    const Inst& I = p.insts[focus ? (size_t)focus->insts[step] : step];
    switch (I.op) {
      case END: {
        const double* v = vr(I.a);
        for (int i = 0; i < n; i++) out[i] = v[i];
        return;
      }
      case XFORM: case XDIR: {
        const double* M = c + I.at;
        const double m0 = M[0], m1 = M[1], m2 = M[2], m3 = M[3], m4 = M[4], m5 = M[5], m6 = M[6], m7 = M[7], m8 = M[8];
        const double *sx = px(I.a), *sy = py(I.a), *sz = pz(I.a);
        double *dx = px(I.d), *dy = py(I.d), *dz = pz(I.d);
        if (I.op == XFORM) {
          const double t0 = M[9], t1 = M[10], t2 = M[11];
          for (int i = 0; i < n; i++) {
            const double x = sx[i], y = sy[i], z = sz[i];
            dx[i] = m0 * x + m1 * y + m2 * z + t0;
            dy[i] = m3 * x + m4 * y + m5 * z + t1;
            dz[i] = m6 * x + m7 * y + m8 * z + t2;
          }
        } else {
          for (int i = 0; i < n; i++) {
            const double x = sx[i], y = sy[i], z = sz[i];
            dx[i] = m0 * x + m1 * y + m2 * z;
            dy[i] = m3 * x + m4 * y + m5 * z;
            dz[i] = m6 * x + m7 * y + m8 * z;
          }
        }
        break;
      }
      case PRIM: {
        double* dv = vr(I.d);
        const double *sx = px(I.a), *sy = py(I.a), *sz = pz(I.a);
        const double* P = c + I.at;
        switch (I.sub) {
          case 1: prim_lanes<1>(P, sx, sy, sz, n, dv); break;
          case 2: prim_lanes<2>(P, sx, sy, sz, n, dv); break;
          case 3: prim_lanes<3>(P, sx, sy, sz, n, dv); break;
          case 4: prim_lanes<4>(P, sx, sy, sz, n, dv); break;
          case 5: prim_lanes<5>(P, sx, sy, sz, n, dv); break;
          case 6: prim_lanes<6>(P, sx, sy, sz, n, dv); break;
          case 7: prim_lanes<7>(P, sx, sy, sz, n, dv); break;
          case 9: prim_lanes<9>(P, sx, sy, sz, n, dv); break;
          default: prim_lanes<8>(P, sx, sy, sz, n, dv); break;
        }
        break;
      }
      case UNION: case INTER: case UNION_D: case INTER_D: {
        const double k = c[I.at];
        if ((int)s.gsrc.size() < I.cnt) s.gsrc.resize(I.cnt);
        const double** src = s.gsrc.data();
        int cnt = 0;
        for (int j = 0; j < I.cnt; j++) {
          const int32_t v = (int32_t)c[I.at + 2 + j];
          if (!focus || focus->alive[v]) src[cnt++] = vr(v);
        }
        if (I.op == UNION) blend_lanes<true>(s, src, cnt, k, n, vr(I.d));
        else if (I.op == INTER) blend_lanes<false>(s, src, cnt, k, n, vr(I.d));
        else if (I.op == UNION_D) damped_lanes<true>(s, src, cnt, k, n, vr(I.d));
        else damped_lanes<false>(s, src, cnt, k, n, vr(I.d));
        break;
      }
      case CONTACT: {
        // contactValue per lane (contact.js), lane-major.
        const int nK = I.cnt, nA = I.b;
        const double cl = c[I.at];
        const double* att = c + I.at + 3 + nK;
        if ((int)s.gsrc.size() < nK) s.gsrc.resize(nK);
        if ((int)s.cg.size() < nK) { s.cg.resize(nK); s.cc.resize(nK); s.csh.resize(nK); }
        if ((int)s.cw.size() < nA) s.cw.resize(nA);
        if (s.cpair.size() < (size_t)nK * nK) s.cpair.resize((size_t)nK * nK);
        const double** src = s.gsrc.data();
        for (int j = 0; j < nK; j++) src[j] = vr((int32_t)c[I.at + 3 + j]);
        // The pair's first attachment, either order (contactValue's search, which
        // reads only the program).
        int32_t* pairA = s.cpair.data();
        for (int i = 0; i < nK; i++) {
          for (int j = 0; j < nK; j++) {
            int32_t hit = -1;
            for (int a = 0; a < nA; a++) {
              const int ia = (int)att[a * ATTACH_STRIDE], ib = (int)att[a * ATTACH_STRIDE + 1];
              if ((ia == i && ib == j) || (ia == j && ib == i)) { hit = a; break; }
            }
            pairA[i * nK + j] = hit;
          }
        }
        double *g = s.cg.data(), *ci_ = s.cc.data(), *w = s.cw.data(), *sh = s.csh.data();
        const double *sx = px(I.a), *sy = py(I.a), *sz = pz(I.a);
        double* dv = vr(I.d);
        // The child map and tie ranks (after the attachments), read by the capture.
        const double* kid = att + (size_t)nA * ATTACH_STRIDE;
        for (int l = 0; l < n; l++) {
          const double x = sx[l], y = sy[l], z = sz[l];
          for (int a = 0; a < nA; a++) w[a] = attach_weight(att + (size_t)a * ATTACH_STRIDE, x, y, z);
          for (int j = 0; j < nK; j++) g[j] = src[j][l];
          double value = INFINITY;
          for (int i = 0; i < nK; i++) {
            const double ci = cut_piece(g, nK, i, cl, pairA, w);
            ci_[i] = ci;
            value = jsmin(value, ci);
          }
          for (int a = 0; a < nA; a++) {
            const double* A = att + (size_t)a * ATTACH_STRIDE;
            const double kk = A[7] * w[a];
            if (kk > 0) value = jsmin(value, union2(ci_[(int)A[0]], ci_[(int)A[1]], kk));
          }
          dv[l] = value;
          if (cap) capture_owner(*cap, off + l, kid, kid + nK, nK, att, nA, ci_, w, sh);
        }
        break;
      }
      case BULGE: {
        double* d = vr(I.d);
        const double* a = vr(I.a);
        const double *sx = px(I.b), *sy = py(I.b), *sz = pz(I.b);
        const double* R = c + I.at;
        const int nR = I.cnt;
        for (int i = 0; i < n; i++) d[i] = a[i] - bulge_offset(R, nR, sx[i], sy[i], sz[i]);
        break;
      }
      case NEG: {
        double* d = vr(I.d);
        const double* a = vr(I.a);
        for (int i = 0; i < n; i++) d[i] = -a[i];
        break;
      }
      case MIN2: {
        double* d = vr(I.d);
        const double *a = vr(I.a), *b = vr(I.b);
        for (int i = 0; i < n; i++) d[i] = jsmin(a[i], b[i]);
        break;
      }
      case MIRRORP: {
        const double *sx = px(I.a), *sy = py(I.a), *sz = pz(I.a);
        double *dx = px(I.d), *dy = py(I.d), *dz = pz(I.d);
        const int axis = I.sub;
        for (int i = 0; i < n; i++) {
          const double x = sx[i], y = sy[i], z = sz[i];
          dx[i] = axis == 0 ? -x : x; dy[i] = axis == 1 ? -y : y; dz[i] = axis == 2 ? -z : z;
        }
        break;
      }
      case ADDC: {
        double* d = vr(I.d);
        const double* a = vr(I.a);
        const double k = c[I.at];
        for (int i = 0; i < n; i++) d[i] = a[i] + k;
        break;
      }
      case ONION: {
        double* d = vr(I.d);
        const double* a = vr(I.a);
        const double t = c[I.at];
        for (int i = 0; i < n; i++) d[i] = std::fabs(a[i]) - t;
        break;
      }
      case WARP: {
        const double* W = c + I.at;
        const double *sx = px(I.a), *sy = py(I.a), *sz = pz(I.a);
        double *dx = px(I.d), *dy = py(I.d), *dz = pz(I.d);
        const double kind = I.sub;   // 1 twist, 2 bend, 0 taper (warp_point's else)
        double tmp[3];
        for (int i = 0; i < n; i++) {
          warp_point(tmp, kind, W, sx[i], sy[i], sz[i]);
          dx[i] = tmp[0]; dy[i] = tmp[1]; dz[i] = tmp[2];
        }
        break;
      }
      case DISP: {
        double* d = vr(I.d);
        const double *a = vr(I.a), *b = vr(I.b);
        const double amt = c[I.at];
        for (int i = 0; i < n; i++) d[i] = a[i] - amt * clamp_unit(b[i]);
        break;
      }
      case SANITIZE: {
        double* d = vr(I.d);
        const double* a = vr(I.a);
        for (int i = 0; i < n; i++) d[i] = sanitize(a[i]);
        break;
      }
      case GET: {
        double* d = vr(I.d);
        const double* src = I.sub == 0 ? px(I.a) : I.sub == 1 ? py(I.a) : pz(I.a);
        for (int i = 0; i < n; i++) d[i] = src[i];
        break;
      }
      case CONST: {
        double* d = vr(I.d);
        const double k = c[I.at];
        for (int i = 0; i < n; i++) d[i] = k;
        break;
      }
#define PF_LANES(EXPR) for (int i = 0; i < n; i++) d[i] = (EXPR); break
      case UN: {
        double* d = vr(I.d);
        const double* a = vr(I.a);
        switch (I.sub) {
          case U_NEG: PF_LANES(un_fn(U_NEG, a[i]));
          case U_ABS: PF_LANES(un_fn(U_ABS, a[i]));
          case U_FLOOR: PF_LANES(un_fn(U_FLOOR, a[i]));
          case U_FRACT: PF_LANES(un_fn(U_FRACT, a[i]));
          case U_SQRT: PF_LANES(un_fn(U_SQRT, a[i]));
          case U_SIN: PF_LANES(un_fn(U_SIN, a[i]));
          case U_COS: PF_LANES(un_fn(U_COS, a[i]));
          default: PF_LANES(un_fn(U_NOT, a[i]));
        }
        break;
      }
      case BIN: {
        double* d = vr(I.d);
        const double *a = vr(I.a), *b = vr(I.b);
        switch (I.sub) {
          case B_ADD: PF_LANES(bin_fn(B_ADD, a[i], b[i]));
          case B_SUB: PF_LANES(bin_fn(B_SUB, a[i], b[i]));
          case B_MUL: PF_LANES(bin_fn(B_MUL, a[i], b[i]));
          case B_DIV: PF_LANES(bin_fn(B_DIV, a[i], b[i]));
          case B_MIN: PF_LANES(bin_fn(B_MIN, a[i], b[i]));
          case B_MAX: PF_LANES(bin_fn(B_MAX, a[i], b[i]));
          case B_MOD: PF_LANES(bin_fn(B_MOD, a[i], b[i]));
          case B_STEP: PF_LANES(bin_fn(B_STEP, a[i], b[i]));
          case B_LT: PF_LANES(bin_fn(B_LT, a[i], b[i]));
          case B_GT: PF_LANES(bin_fn(B_GT, a[i], b[i]));
          case B_LE: PF_LANES(bin_fn(B_LE, a[i], b[i]));
          case B_GE: PF_LANES(bin_fn(B_GE, a[i], b[i]));
          case B_EQ: PF_LANES(bin_fn(B_EQ, a[i], b[i]));
          case B_NE: PF_LANES(bin_fn(B_NE, a[i], b[i]));
          case B_AND: PF_LANES(bin_fn(B_AND, a[i], b[i]));
          default: PF_LANES(bin_fn(B_OR, a[i], b[i]));
        }
        break;
      }
      case PLANE_BLEND: {
        const auto& plane = p.planes[I.at];
        const double *a = vr(I.a), *x = vr(I.b), *y = vr(I.c);
        double* d = vr(I.d);
        // Preserve operation order, including the two separately rounded products.
        for (int i = 0; i < n; ++i) {
          const double b = x[i]*plane.x + y[i]*plane.y + plane.bias;
          d[i] = I.sub == T_SMAX ? smax2(a[i], b, plane.radius) : smin2(a[i], b, plane.radius);
        }
        break;
      }
      case TER: {
        double* d = vr(I.d);
        const double *a = vr(I.a), *b = vr(I.b), *e = vr(I.c);
        switch (I.sub) {
          case T_CLAMP: PF_LANES(ter_fn(T_CLAMP, a[i], b[i], e[i]));
          case T_MIX: PF_LANES(ter_fn(T_MIX, a[i], b[i], e[i]));
          case T_SMOOTHSTEP: PF_LANES(ter_fn(T_SMOOTHSTEP, a[i], b[i], e[i]));
          case T_SMIN: PF_LANES(ter_fn(T_SMIN, a[i], b[i], e[i]));
          case T_SMAX: PF_LANES(ter_fn(T_SMAX, a[i], b[i], e[i]));
          default: PF_LANES(ter_fn(T_SELECT, a[i], b[i], e[i]));
        }
        break;
      }
#undef PF_LANES
      case TEX: {
        double* d = vr(I.d);
        const Texture& t = s.textures[(size_t)I.sub];
        const double *u = vr(I.a), *v = vr(I.b);
        for (int i = 0; i < n; i++) d[i] = sample_texture(t, u[i], v[i]);
        break;
      }
      case MESH: {
        double* d = vr(I.d);
        const MeshField& f = *s.meshes[(size_t)I.sub];
        const double *sx = px(I.a), *sy = py(I.a), *sz = pz(I.a);
        for (int i = 0; i < n; i++) d[i] = mesh_distance(f, sx[i], sy[i], sz[i]);
        break;
      }
      case CALL: {
        const Program& f = s.formulas[(size_t)I.sub];
        if (f.compiled) f.compiled(px(I.a), py(I.a), pz(I.a), f.consts.data(), n, vr(I.d));
        else run_at(s, f, px(I.a), py(I.a), pz(I.a), n, vr(I.d), nullptr, 0, nullptr, px(p.nP), py(p.nP), pz(p.nP), vr(p.nV));
        break;
      }
      default: return;   // unreachable for a validated program
    }
  }
}
}  // namespace

namespace {

// Which of `from`'s ops can matter at points within r of (x, y, z): interval.js's rules, on the
// decoded program. Every value is 1-Lipschitz, so at the centre value v it lies in v +- r there.
// A union's operand is dropped when it stays further above the union's least upper bound than the
// blend reaches; and an operand of a nested union also when it stays above every value of that
// union its parent can use (interval.js's `limit`). A dropped operand would have changed no bit
// of the result, so a run over the rest gives what the whole program gives. The margin (NARROW_REL,
// interval.js's FIRM_REL) is far above the rounding of these bounds. Returns the primitives left.
constexpr double NARROW_REL = 1e-9;
int narrow(Session& s, const Program& p, const Focus* from, double x, double y, double z, double r, Focus& to) {
  const double* c = p.code.data();
  double *px = s.npx.data(), *py = s.npy.data(), *pz = s.npz.data(), *lo = s.nlo.data(), *hi = s.nhi.data(), *cut = s.ncut.data();
  px[0] = x; py[0] = y; pz[0] = z;
  const double slack = NARROW_REL * (r + std::fabs(x) + std::fabs(y) + std::fabs(z));
  const size_t steps = from ? from->insts.size() : p.insts.size();
  auto at = [&](size_t i) -> const Inst& { return p.insts[from ? (size_t)from->insts[i] : i]; };
  auto idx = [&](size_t i) { return from ? from->insts[i] : (int32_t)i; };
  auto live = [&](int32_t v) { return !from || from->alive[v]; };
  // Up: each value's bounds. For a union, `cut` holds the limit its own operands set.
  for (size_t i = 0; i < steps; i++) {
    const Inst& I = at(i);
    if (I.op == XFORM) {
      const double* M = c + I.at;
      const double a = px[I.a], b = py[I.a], d = pz[I.a];
      px[I.d] = M[0] * a + M[1] * b + M[2] * d + M[9];
      py[I.d] = M[3] * a + M[4] * b + M[5] * d + M[10];
      pz[I.d] = M[6] * a + M[7] * b + M[8] * d + M[11];
    } else if (I.op == PRIM) {
      const double v = prim_at(I.sub, c + I.at, px[I.a], py[I.a], pz[I.a]);
      lo[I.d] = v - r; hi[I.d] = v + r;
    } else if (I.op != END) {
      const double k = c[I.at], w = I.op == UNION_D ? k * DAMPED_WIDTH : k;
      double H = INFINITY, L = INFINITY;
      for (int j = 0; j < I.cnt; j++) { const int32_t v = (int32_t)c[I.at + 2 + j]; if (live(v) && hi[v] < H) H = hi[v]; }
      const double T = H + w + slack + NARROW_REL * (std::fabs(H) + w);
      int kept = 0;
      for (int j = 0; j < I.cnt; j++) {
        const int32_t v = (int32_t)c[I.at + 2 + j];
        if (!live(v) || lo[v] > T) continue;
        kept++;
        if (lo[v] < L) L = lo[v];
      }
      // The blend's largest sink with `kept` operands tied: every operand's share of k/4, or the damped blend's whole width.
      const double sink = kept < 2 || !(k > 0) ? 0 : I.op == UNION_D ? w : (kept - 1) * k / 4;
      lo[I.d] = L - sink; hi[I.d] = H;
      cut[I.d] = T; s.npx[(size_t)p.nP + I.d] = sink + w;
    }
  }
  // Down: from the result, which operands are still wanted.
  to.alive.assign((size_t)p.nV, 0);
  to.insts.clear();
  int prims = 0;
  for (size_t i = steps; i-- > 0;) {
    const Inst& I = at(i);
    if (I.op == END) { to.alive[I.a] = 1; s.fOut[(size_t)I.a] = INFINITY; to.insts.push_back(idx(i)); continue; }
    if (I.op == XFORM) { to.insts.push_back(idx(i)); continue; }
    if (!to.alive[I.d]) continue;
    to.insts.push_back(idx(i));
    if (I.op == PRIM) { prims++; continue; }
    const double most = s.fOut[(size_t)I.d], reach = s.npx[(size_t)p.nP + I.d];   // the largest value of this union its parent can use
    const double limit = most + reach + slack + NARROW_REL * (std::fabs(most) + reach);
    const double T = limit < cut[I.d] ? limit : cut[I.d];
    for (int j = 0; j < I.cnt; j++) {
      const int32_t v = (int32_t)c[I.at + 2 + j];
      if (!live(v) || lo[v] > T) continue;
      to.alive[v] = 1;
      s.fOut[(size_t)v] = T;
    }
  }
  std::reverse(to.insts.begin(), to.insts.end());
  return prims;
}

// eval over the lanes named in L[0..n): narrow the program to their ball, then split them in two
// along their longest side while that can still drop primitives. Each lane's value is the whole
// program's, bit for bit, whatever the clusters.
void eval_cluster(Session& s, const Program& p, const Focus* from, const double* X, const double* Y, const double* Z, int32_t* L, int n, double* out, int depth) {
  double a[3] = {INFINITY, INFINITY, INFINITY}, b[3] = {-INFINITY, -INFINITY, -INFINITY};
  for (int i = 0; i < n; i++) {
    const double q[3] = {X[L[i]], Y[L[i]], Z[L[i]]};
    for (int k = 0; k < 3; k++) { if (q[k] < a[k]) a[k] = q[k]; if (q[k] > b[k]) b[k] = q[k]; }
  }
  const double m[3] = {(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2};
  double r2 = 0;
  for (int i = 0; i < n; i++) {
    const double dx = X[L[i]] - m[0], dy = Y[L[i]] - m[1], dz = Z[L[i]] - m[2], d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > r2) r2 = d2;
  }
  Focus& f = s.focus[(size_t)depth];
  const int prims = narrow(s, p, from, m[0], m[1], m[2], std::sqrt(r2), f);
  if (n > NARROW_LANES && prims > NARROW_ENOUGH && depth + 1 < (int)s.focus.size()) {
    const int k = b[0] - a[0] >= b[1] - a[1] ? (b[0] - a[0] >= b[2] - a[2] ? 0 : 2) : (b[1] - a[1] >= b[2] - a[2] ? 1 : 2);
    const double* Q = k == 0 ? X : k == 1 ? Y : Z;
    int32_t* mid = std::partition(L, L + n, [&](int32_t i) { return Q[i] < m[k]; });
    const int h = (int)(mid - L);
    if (h > 0 && h < n) {
      eval_cluster(s, p, &f, X, Y, Z, L, h, out, depth + 1);
      eval_cluster(s, p, &f, X, Y, Z, mid, n - h, out, depth + 1);
      return;
    }
  }
  double *bx = s.nbuf.data(), *by = bx + BATCH, *bz = by + BATCH, *bo = bz + BATCH;   // not on the stack: it is small, and this recurses
  for (int at = 0; at < n; at += BATCH) {
    const int g = n - at < BATCH ? n - at : BATCH;
    for (int i = 0; i < g; i++) { const int32_t q = L[at + i]; bx[i] = X[q]; by[i] = Y[q]; bz[i] = Z[q]; }
    run(s, p, bx, by, bz, g, bo, nullptr, 0, &f);
    for (int i = 0; i < g; i++) out[L[at + i]] = bo[i];
  }
}

}  // namespace

int eval(Session& s, const Program& p, const double* X, const double* Y, const double* Z, int n, double* out) {
  if (!runnable(s, p) || n < 0) return 1;
  if (p.narrows && n > 1) {
    const size_t nP = (size_t)p.nP, nV = (size_t)p.nV;
    if (s.npx.size() < nP + nV) s.npx.resize(nP + nV);
    if (s.npy.size() < nP) { s.npy.resize(nP); s.npz.resize(nP); }
    if (s.nlo.size() < nV) { s.nlo.resize(nV); s.nhi.resize(nV); s.ncut.resize(nV); s.fOut.resize(nV); }
    if (s.focus.empty()) { s.focus.resize(12); s.nbuf.resize(4 * BATCH); }
    s.lanes.resize((size_t)n);
    for (int i = 0; i < n; i++) s.lanes[(size_t)i] = i;
    eval_cluster(s, p, nullptr, X, Y, Z, s.lanes.data(), n, out, 0);
    return 0;
  }
  for (int at = 0; at < n; at += BATCH) {
    const int m = n - at < BATCH ? n - at : BATCH;
    run(s, p, X + at, Y + at, Z + at, m, out + at);
  }
  return 0;
}

int eval_contact(Session& s, const Program& p, const double* X, const double* Y, const double* Z, int n, double* out,
                 const Capture& cap) {
  if (!runnable(s, p) || n < 0) return 1;
  if (cap.K < 1 || cap.K > MAX_OWNER_K || p.maxKid >= cap.K) return 3;
  const size_t nk = (size_t)n * (size_t)cap.K;
  for (int i = 0; i < n; i++) {
    if (cap.owner) cap.owner[i] = -1;
    if (cap.piece) cap.piece[i] = -1;
  }
  for (size_t i = 0; i < nk; i++) {
    if (cap.cuts) cap.cuts[i] = INFINITY;
    if (cap.shares) cap.shares[i] = INFINITY;
  }
  for (int at = 0; at < n; at += BATCH) {
    const int m = n - at < BATCH ? n - at : BATCH;
    run(s, p, X + at, Y + at, Z + at, m, out + at, &cap, at);
  }
  return 0;
}

Session* session(int id) {
  if (id < 1 || (size_t)id > g_sessions.size()) return nullptr;
  return g_sessions[id - 1];
}

}  // namespace ipe

extern "C" {

int ip_session_create() {
  ipe::Session* s = new ipe::Session();
  for (size_t i = 0; i < ipe::g_sessions.size(); i++) {
    if (!ipe::g_sessions[i]) { ipe::g_sessions[i] = s; return (int)i + 1; }
  }
  ipe::g_sessions.push_back(s);
  return (int)ipe::g_sessions.size();
}

void ip_session_destroy(int id) {
  ipe::Session* s = ipe::session(id);
  if (!s) return;
  delete s;
  ipe::g_sessions[id - 1] = nullptr;
}

// Copies width*height float32 texels; returns the slot, or -1 (unknown session,
// empty image).
int ip_tex_add(int id, int width, int height, const float* data) {
  ipe::Session* s = ipe::session(id);
  if (!s || width < 1 || height < 1) return -1;
  ipe::Texture t;
  t.width = width;
  t.height = height;
  t.data.assign(data, data + (size_t)width * (size_t)height);
  s->textures.push_back(std::move(t));
  return (int)s->textures.size() - 1;
}

// mesh-field.js's field (see MeshField): copies `tris` triangles' 9 vertex doubles and 21
// pseudonormal doubles and builds the BVH; returns the slot, or -1 (unknown session, no
// triangles, a null array). Slots are the add order, which must be compiled.meshes'.
int ip_mesh_field_add(int id, const double* verts9, int tris, const double* normals21) {
  ipe::Session* s = ipe::session(id);
  if (!s || tris < 1 || !verts9 || !normals21) return -1;
  std::unique_ptr<ipe::MeshField> f(new ipe::MeshField());
  f->tris = tris;
  f->verts.assign(verts9, verts9 + (size_t)tris * 9);
  f->normals.assign(normals21, normals21 + (size_t)tris * ipe::NORMALS_PER_TRI);
  // bvh_build only reads the source (adopt 0): it copies the triangles into leaf order.
  f->bvh = bvh_build(f->verts.data(), (uint32_t)tris, 1, 0);
  s->meshes.push_back(std::move(f));
  return (int)s->meshes.size() - 1;
}

// Copies a shared formula (emitExprProgram's output) and validates it; returns its slot, or -1 for
// an unknown session or a formula no CALL may run: malformed, more than one point register, a CALL
// or MESH of its own, or a texture the session does not hold yet. Formulas go in after the textures.
int ip_formula_add(int id, const double* prog, int len) {
  ipe::Session* s = ipe::session(id);
  if (!s || len < 0) return -1;
  ipe::Program p;
  p.code.assign(prog, prog + len);
  ipe::validate(p);
  if (!p.ok || p.nP != 1 || p.maxFormula >= 0 || p.maxMesh >= 0 || !ipe::runnable(*s, p)) return -1;
  if (p.nV > s->formulaV) s->formulaV = p.nV;
  s->formulas.push_back(std::move(p));
  return (int)s->formulas.size() - 1;
}

// Gives formula `slot` its compiled twin: a function-table index (formula-jit.js) and the
// constants it reads. 0 ok; nonzero for an unknown session or slot, or index 0 (never a function).
int ip_formula_compiled(int id, int slot, int fn, const double* consts, int count) {
  ipe::Session* s = ipe::session(id);
  if (!s || slot < 0 || (size_t)slot >= s->formulas.size() || fn < 1 || count < 0) return 1;
  ipe::Program& f = s->formulas[(size_t)slot];
  f.consts.assign(consts, consts + count);
  f.compiled = reinterpret_cast<ipe::Compiled>((uintptr_t)fn);
  return 0;
}

// Copies the program and validates it; returns its index, or -1 for an
// unknown session. A malformed program still gets an index (ip_eval refuses it).
int ip_prog_add(int id, const double* prog, int len) {
  ipe::Session* s = ipe::session(id);
  if (!s || len < 0) return -1;
  ipe::Program p;
  p.code.assign(prog, prog + len);
  ipe::validate(p);
  s->programs.push_back(std::move(p));
  return (int)s->programs.size() - 1;
}

// evalBatchContact: as ip_eval, also capturing the contact op into whichever of
// owner / piece (n int32 each) and cuts / shares (n x K doubles each) is not null.
// Nonzero (nothing written) as ip_eval, or for K outside 1..127 or below a child
// index the program names.
int ip_eval_contact(int id, int prog, const double* X, const double* Y, const double* Z, int n, double* out, int K,
                    int32_t* owner, int32_t* piece, double* cuts, double* shares) {
  ipe::Session* s = ipe::session(id);
  if (!s || prog < 0 || (size_t)prog >= s->programs.size()) return 2;
  ipe::Capture cap;
  cap.K = K; cap.owner = owner; cap.piece = piece; cap.cuts = cuts; cap.shares = shares;
  return ipe::eval_contact(*s, s->programs[prog], X, Y, Z, n, out, cap);
}

// evalBatch: 0 ok; nonzero for an unknown session/program, a malformed program
// or a texture slot the session does not have.
int ip_eval(int id, int prog, const double* X, const double* Y, const double* Z, int n, double* out) {
  ipe::Session* s = ipe::session(id);
  if (!s || prog < 0 || (size_t)prog >= s->programs.size()) return 2;
  return ipe::eval(*s, s->programs[prog], X, Y, Z, n, out);
}

}

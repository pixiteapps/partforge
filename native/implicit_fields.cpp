// Optional anchored preview pass. The caller owns one NaN-initialized double
// grid per world-space formula across sessions. Only interior leaves are
// eligible. The ordinary sampler still handles the boundary and zero nudges.
#include "implicit_mesh.h"
#include <cmath>

namespace {
using namespace ipm_mesh;
struct Grid {
  double* data;
  int offset, size, program;
};
struct Input { int grid, dst; };
struct Blend { int program; std::vector<Input> inputs; };
constexpr int N = 4096;
}

// Metadata (int32): grid count, [pointer, offset, size, program] per grid,
// blend count, [program, input count, (grid, register)...] per original
// program. Like ip_sample_cached, the arrays are supplied by the host.
extern "C" int ip_field_preload(int id, const int32_t* leaves, int count,
    const int32_t* base, double edge, int nx, int plane, const int32_t* meta,
    uint8_t* skip, float* vals, int32_t* stats) {
  using namespace ipm_mesh;
  auto* s = ipe::session(id);
  if (!s || !base || !skip || !vals || !meta || !stats || count < 0) return 1;
  auto valid = [&](int p) {
    return (size_t)p < s->programs.size() && ipe::runnable(*s, s->programs[p]);
  };
  std::vector<Grid> grids(*meta++);
  for (auto& g : grids) {
    g = {reinterpret_cast<double*>((uintptr_t)(uint32_t)meta[0]), meta[1], meta[2], meta[3]};
    meta += 4;
    if (!valid(g.program) || (!g.data && g.size)) return 1;
  }
  std::vector<Blend> blends(*meta++);
  for (auto& b : blends) {
    b.program = *meta++;
    b.inputs.resize(*meta++);
    if (b.inputs.empty()) continue;
    if (!valid(b.program)) return 1;
    for (auto& in : b.inputs) {
      in = {meta[0], meta[1]};
      meta += 2;
      if ((size_t)in.grid >= grids.size() || (unsigned)in.dst >= (unsigned)s->programs[b.program].nV) return 1;
    }
  }
  std::vector<double> buf(4 * N);
  double *x = buf.data(), *y = x + N, *z = y + N, *out = z + N;
  std::vector<int> pending(N);
  int evaluated = 0, reused = 0;
  for (size_t g = 0; g < grids.size(); ++g) {
    const Grid& grid = grids[g];
    int len = 0;
    auto flush = [&]() {
      if (!len) return;
      ipe::eval(*s, s->programs[grid.program], x, y, z, len, out);
      for (int t = 0; t < len; ++t) grid.data[pending[t]] = out[t];
      evaluated += len;
      len = 0;
    };
    for (int k = 0; k < count; ++k) {
      if (skip[k]) continue;
      const int32_t* leaf = leaves + 4*k;
      if ((size_t)leaf[3] >= blends.size()) return 1;
      bool used = false;
      for (auto in : blends[leaf[3]].inputs) if ((size_t)in.grid == g) used = true;
      if (!used) continue;
      const int start = leaf[2]*plane + leaf[1]*nx + leaf[0] - grid.offset;
      if (start < 0 || start + LEAF*(plane + nx + 1) >= grid.size) return 1;
      for (int l = 0; l < S; ++l) for (int j = 0; j < S; ++j) for (int i = 0; i < S; ++i) {
        const int at = start + l*plane + j*nx + i;
        if (!std::isnan(grid.data[at])) { ++reused; continue; }
        grid.data[at] = 0; // reserve shared points until flush
        pending[len] = at;
        x[len] = (base[0] + leaf[0] + i)*edge;
        y[len] = (base[1] + leaf[1] + j)*edge;
        z[len] = (base[2] + leaf[2] + l)*edge;
        if (++len == N) flush();
      }
    }
    flush();
  }
  static_assert(S3 <= ipe::BATCH);
  for (int k = 0; k < count; ++k) {
    if (skip[k]) continue;
    const int32_t* leaf = leaves + 4*k;
    const Blend& b = blends[leaf[3]];
    if (b.inputs.empty()) continue;
    const auto& prog = s->programs[b.program];
    const size_t need = (size_t)prog.nV * ipe::BATCH;
    if (s->V.size() < need) s->V.resize(need);
    int q = 0;
    for (int l = 0; l < S; ++l) for (int j = 0; j < S; ++j) for (int i = 0; i < S; ++i, ++q) {
      x[q] = (base[0] + leaf[0] + i)*edge;
      y[q] = (base[1] + leaf[1] + j)*edge;
      z[q] = (base[2] + leaf[2] + l)*edge;
      const int at = (leaf[2]+l)*plane + (leaf[1]+j)*nx + leaf[0]+i;
      for (auto in : b.inputs) {
        const Grid& grid = grids[in.grid];
        s->V[(size_t)in.dst*ipe::BATCH + q] = grid.data[at - grid.offset];
      }
    }
    ipe::run(*s, prog, x, y, z, S3, out);
    bool ok = true;
    for (int t = 0; t < S3; ++t) {
      const float f = (float)out[t];
      if (!f || !std::isfinite(f)) { ok = false; break; }
      vals[(size_t)k*S3 + t] = f;
    }
    if (ok) skip[k] = 2;
  }
  stats[0] = evaluated;
  stats[1] = reused;
  return 0;
}

// The octree planner probes the same scalar expression at many block centres.
// Decode once per immutable lowered expression. SSA constants never need to be
// reloaded, and every non-constant register is written before it is read.
// This scratch space stays inside the synchronous planner. No generated JS.
import { UN, BIN, TER } from "./expr-lower.js";
import { sampleTexture } from "./textures.js";

const probes = new WeakMap();
const ADD = 0, SUB = 1, MUL = 2, DIV = 3, NEG = 4, SMIN = 5, SMAX = 6;
const UNARY = 7, BINARY = 8, TERNARY = 9, TEXTURE = 10;
const common = new Map([
  [BIN.add, ADD], [BIN.sub, SUB], [BIN.mul, MUL], [BIN.div, DIV],
  [UN.neg, NEG], [TER.smin, SMIN], [TER.smax, SMAX],
]);

function prepare(expr) {
  const regs = new Float64Array(expr.nregs);
  const code = [], functions = [], coords = [];
  for (const op of expr.ops) {
    const { dst, a, b, c } = op;
    if (op.op === "const") regs[dst] = op.val;
    else if (op.op === "get") coords[op.comp] = dst;
    else if (op.op === "tex") code.push(TEXTURE, dst, op.u, op.v, op.slot);
    else {
      const kind = op.op === "un" ? UNARY : op.op === "bin" ? BINARY : TERNARY;
      const fn = (kind === UNARY ? UN : kind === BINARY ? BIN : TER)[op.fn];
      functions[dst] = fn;
      code.push(common.get(fn) ?? kind, dst, a, b ?? 0, c ?? 0);
    }
  }
  const probe = { regs, code: Int32Array.from(code), functions, coords };
  probes.set(expr, probe);
  return probe;
}

export function probeExpr(expr, x, y, z, textures) {
  const { regs: r, code, functions, coords } = probes.get(expr) ?? prepare(expr);
  r[coords[0]] = x;
  r[coords[1]] = y;
  r[coords[2]] = z;
  for (let i = 0; i < code.length; i += 5) {
    const d = code[i+1], a = r[code[i+2]], b = r[code[i+3]], c = code[i+4];
    switch (code[i]) {
      case ADD: r[d] = a + b; break;
      case SUB: r[d] = a - b; break;
      case MUL: r[d] = a * b; break;
      case DIV: r[d] = a / b; break;
      case NEG: r[d] = -a; break;
      case SMIN: r[d] = TER.smin(a, b, r[c]); break;
      case SMAX: r[d] = TER.smax(a, b, r[c]); break;
      case UNARY: r[d] = functions[d](a); break;
      case BINARY: r[d] = functions[d](a, b); break;
      case TERNARY: r[d] = functions[d](a, b, r[c]); break;
      case TEXTURE: r[d] = sampleTexture(textures[c], a, b); break;
    }
  }
  return r[expr.result];
}

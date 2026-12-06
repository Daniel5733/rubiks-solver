// Rubik's Cube solver for the make.fun bounty rubiks-cube-solver-01.
// Two-phase search (Kociemba's idea) over six views of each cube (three axis rotations, each plain and inverted),
// continuing after the first solution to look for shorter ones until a fixed node budget is spent.
// Deterministic: the work is bounded by counted search nodes, never by the clock.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------------------------------------ cubie model
// Corners URF UFL ULB UBR DFR DLF DBL DRB, edges UR UF UL UB DR DF DL DB FR FL BL BR.
// A state stores, for each position, which cubie sits there and its twist / flip.

interface State { cp: number[]; co: number[]; ep: number[]; eo: number[] }

const solvedState = (): State => ({
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
});

// Clockwise quarter turns of U R F D L B.
const FACE_TURNS: State[] = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

/** a followed by b. */
function mul(a: State, b: State): State {
  const r = solvedState();
  for (let i = 0; i < 8; i++) { r.cp[i] = a.cp[b.cp[i]]; r.co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { r.ep[i] = a.ep[b.ep[i]]; r.eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return r;
}

function inverse(a: State): State {
  const r = solvedState();
  for (let i = 0; i < 8; i++) { r.cp[a.cp[i]] = i; r.co[a.cp[i]] = (3 - a.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { r.ep[a.ep[i]] = i; r.eo[a.ep[i]] = a.eo[i]; }
  return r;
}

// Move m = face * 3 + power (0 quarter, 1 half, 2 counter-quarter): the checker's numbering.
const MOVES: State[] = [];
for (let f = 0; f < 6; f++) {
  let s = FACE_TURNS[f];
  for (let p = 0; p < 3; p++) { MOVES.push(s); s = mul(s, FACE_TURNS[f]); }
}
const FACE_NAMES = 'URFDLB';
const moveName = (m: number) => FACE_NAMES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const applyMoves = (s: State, ms: number[]) => { for (const m of ms) s = mul(s, MOVES[m]); return s; };
const isSolved = (s: State) => s.cp.every((v, i) => v === i) && s.co.every((v) => v === 0) && s.ep.every((v, i) => v === i) && s.eo.every((v) => v === 0);

// ------------------------------------------------------------------------------------------------ facelets
// Kociemba's facelet order (U R F D L B, nine each, row by row). Positions are derived from 3D geometry so the
// whole-cube rotations used for the alternative views come for free.

type Vec = [number, number, number];
const FACE_NORMAL: Vec[] = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
/** 3D position (x right, y up, z front) of facelet `face*9 + r*3 + c`. */
function faceletPos(face: number, r: number, c: number): Vec {
  switch (face) {
    case 0: return [c - 1, 1, r - 1];
    case 1: return [1, 1 - r, 1 - c];
    case 2: return [c - 1, 1 - r, 1];
    case 3: return [c - 1, -1, 1 - r];
    case 4: return [-1, 1 - r, c - 1];
    default: return [1 - c, 1 - r, -1];
  }
}
const vkey = (p: Vec, n: Vec) => p.join(',') + '|' + n.join(',');
const FACELET_INDEX = new Map<string, number>();
for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) FACELET_INDEX.set(vkey(faceletPos(f, r, c), FACE_NORMAL[f]), f * 9 + r * 3 + c);
const faceOfNormal = (n: Vec) => FACE_NORMAL.findIndex((v) => v[0] === n[0] && v[1] === n[1] && v[2] === n[2]);

/** The rotation (x, y, z) -> (y, z, x): it carries U to R, R to F, F to U (and D to L, L to B, B to D). */
const rot = (v: Vec): Vec => [v[1], v[2], v[0]];
const ROT_FACE = FACE_NORMAL.map((n) => faceOfNormal(rot(n))); // face f moves to face ROT_FACE[f]

/** The facelet string of the cube turned bodily by `rot`, recoloured so that its centres read U R F D L B again. */
function rotateFacelets(s: string): string {
  const out = new Array<string>(54);
  for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    const to = FACELET_INDEX.get(vkey(rot(faceletPos(f, r, c)), rot(FACE_NORMAL[f])))!;
    out[to] = FACE_NAMES[ROT_FACE[FACE_NAMES.indexOf(s[f * 9 + r * 3 + c])]];
  }
  return out.join('');
}

const fl = (face: string, n: number) => 9 * FACE_NAMES.indexOf(face) + n - 1;
const CORNER_FACELETS = [
  [fl('U', 9), fl('R', 1), fl('F', 3)], [fl('U', 7), fl('F', 1), fl('L', 3)], [fl('U', 1), fl('L', 1), fl('B', 3)], [fl('U', 3), fl('B', 1), fl('R', 3)],
  [fl('D', 3), fl('F', 9), fl('R', 7)], [fl('D', 1), fl('L', 9), fl('F', 7)], [fl('D', 7), fl('B', 9), fl('L', 7)], [fl('D', 9), fl('R', 9), fl('B', 7)],
];
const EDGE_FACELETS = [
  [fl('U', 6), fl('R', 2)], [fl('U', 8), fl('F', 2)], [fl('U', 4), fl('L', 2)], [fl('U', 2), fl('B', 2)],
  [fl('D', 6), fl('R', 8)], [fl('D', 2), fl('F', 8)], [fl('D', 4), fl('L', 8)], [fl('D', 8), fl('B', 8)],
  [fl('F', 6), fl('R', 4)], [fl('F', 4), fl('L', 6)], [fl('B', 6), fl('L', 4)], [fl('B', 4), fl('R', 6)],
];
const CORNER_COLOURS = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOURS = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function stateFromFacelets(s: string): State | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  const st = solvedState();
  for (let i = 0; i < 8; i++) {
    const cols = CORNER_FACELETS[i].map((k) => s[k]);
    const ori = cols.findIndex((c) => c === 'U' || c === 'D');
    if (ori < 0) return null;
    const name = cols[ori] + cols[(ori + 1) % 3] + cols[(ori + 2) % 3];
    const j = CORNER_COLOURS.indexOf(name);
    if (j < 0) return null;
    st.cp[i] = j; st.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELETS[i][0]], b = s[EDGE_FACELETS[i][1]];
    let j = EDGE_COLOURS.indexOf(a + b), o = 0;
    if (j < 0) { j = EDGE_COLOURS.indexOf(b + a); o = 1; }
    if (j < 0) return null;
    st.ep[i] = j; st.eo[i] = o;
  }
  if (new Set(st.cp).size !== 8 || new Set(st.ep).size !== 12) return null;
  return st;
}

// ------------------------------------------------------------------------------------------------ coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function binom(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
function permIndex(p: number[]): number {
  let idx = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}
const twistOf = (s: State) => { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + s.co[i]; return t; };
const flipOf = (s: State) => { let t = 0; for (let i = 0; i < 11; i++) t = t * 2 + s.eo[i]; return t; };
/** Positions and order of the four middle-slice edges FR FL BL BR: 495 x 24, 0 to 23 when they are home. */
function sliceOf(s: State): number {
  let a = 0, x = 0;
  const four: number[] = [];
  for (let j = 11; j >= 0; j--) {
    if (s.ep[j] >= 8) { a += binom(11 - j, x + 1); four.unshift(s.ep[j]); x++; }
  }
  return a * 24 + permIndex(four);
}
const cornerPermOf = (s: State) => permIndex(s.cp);
const udEdgePermOf = (s: State) => permIndex(s.ep.slice(0, 8));

const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 11880, N_SPOS = 495, N_PERM = 40320, N_SPERM = 24;
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const IN_PHASE2 = new Uint8Array(18);
for (const m of PHASE2_MOVES) IN_PHASE2[m] = 1;

/** Move table for a coordinate, filled by walking the states reachable with `moves` from solved. */
function moveTable(size: number, coord: (s: State) => number, moves: number[]): Int32Array {
  const table = new Int32Array(size * 18).fill(-1);
  const reps: (State | undefined)[] = new Array(size);
  const queue: number[] = [];
  const c0 = coord(solvedState());
  reps[c0] = solvedState();
  queue.push(c0);
  for (let qi = 0; qi < queue.length; qi++) {
    const c = queue[qi];
    const s = reps[c]!;
    for (const m of moves) {
      const t = mul(s, MOVES[m]);
      const k = coord(t);
      table[c * 18 + m] = k;
      if (reps[k] === undefined) { reps[k] = t; queue.push(k); }
    }
  }
  if (queue.length !== size) throw new Error('coordinate not covered: ' + queue.length + '/' + size);
  return table;
}

/** Distance table for the pair (a, b) of coordinates, by breadth-first search from the goal a = a0, b = b0. */
function pruneTable(nA: number, mvA: Int32Array, nB: number, mvB: Int32Array, moves: number[], goals: number[]): Int8Array {
  const n = nA * nB;
  const t = new Int8Array(n).fill(-1);
  let filled = 0;
  for (const g of goals) { t[g] = 0; filled++; }
  for (let d = 0; filled < n; d++) {
    const backward = filled > n / 3;
    let added = 0;
    for (let i = 0; i < n; i++) {
      if (backward ? t[i] !== -1 : t[i] !== d) continue;
      const a = (i / nB) | 0, b = i - a * nB;
      for (const m of moves) {
        const j = mvA[a * 18 + m] * nB + mvB[b * 18 + m];
        if (backward) {
          if (t[j] === d) { t[i] = d + 1; added++; break; }
        } else if (t[j] === -1) { t[j] = d + 1; added++; }
      }
    }
    filled += added;
    if (added === 0) throw new Error('prune table stuck');
  }
  return t;
}

const ALL_MOVES = Array.from({ length: 18 }, (_, i) => i);
const MV_TWIST = moveTable(N_TWIST, twistOf, ALL_MOVES);
const MV_FLIP = moveTable(N_FLIP, flipOf, ALL_MOVES);
const MV_SLICE = moveTable(N_SLICE, sliceOf, ALL_MOVES);
const MV_SPOS = new Int32Array(N_SPOS * 18);
for (let p = 0; p < N_SPOS; p++) for (let m = 0; m < 18; m++) MV_SPOS[p * 18 + m] = (MV_SLICE[p * 24 * 18 + m] / 24) | 0;
const MV_CPERM = moveTable(N_PERM, cornerPermOf, ALL_MOVES);
const MV_EPERM = moveTable(N_PERM, udEdgePermOf, PHASE2_MOVES);
const MV_SPERM = new Int32Array(N_SPERM * 18).fill(-1);
for (let p = 0; p < 24; p++) for (const m of PHASE2_MOVES) MV_SPERM[p * 18 + m] = MV_SLICE[p * 18 + m];

const PR_TWIST_SLICE = pruneTable(N_TWIST, MV_TWIST, N_SPOS, MV_SPOS, ALL_MOVES, [0]);
const PR_FLIP_SLICE = pruneTable(N_FLIP, MV_FLIP, N_SPOS, MV_SPOS, ALL_MOVES, [0]);
const PR_TWIST_FLIP = pruneTable(N_TWIST, MV_TWIST, N_FLIP, MV_FLIP, ALL_MOVES, [0]);
const PR_CPERM_SPERM = pruneTable(N_PERM, MV_CPERM, N_SPERM, MV_SPERM, PHASE2_MOVES, [0]);
const PR_EPERM_SPERM = pruneTable(N_PERM, MV_EPERM, N_SPERM, MV_SPERM, PHASE2_MOVES, [0]);

// ------------------------------------------------------------------------------------------------ search
const MOVE_FACE = new Int32Array(18);
for (let m = 0; m < 18; m++) MOVE_FACE[m] = (m / 3) | 0;

let nodes = 0;
let nodeLimit = 0;
let bestLen = 0;
let bestMoves: number[] | null = null;
let current: State = solvedState();
const path = new Int32Array(64);

function h1(tw: number, fl: number, sp: number): number {
  const a = PR_TWIST_SLICE[tw * N_SPOS + sp], b = PR_FLIP_SLICE[fl * N_SPOS + sp], c = PR_TWIST_FLIP[tw * N_FLIP + fl];
  return a > b ? (a > c ? a : c) : (b > c ? b : c);
}
function h2(cp: number, ep: number, sp: number): number {
  const a = PR_CPERM_SPERM[cp * 24 + sp], b = PR_EPERM_SPERM[ep * 24 + sp];
  return a > b ? a : b;
}

/** Phase 1: exactly `togo` more moves to the subgroup <U, D, R2, L2, F2, B2>. Returns true to stop everything. */
function phase1(tw: number, fl: number, sp: number, depth: number, togo: number, last: number): boolean {
  if (togo === 0) return startPhase2(depth);
  const inH = tw === 0 && fl === 0 && sp === 0;
  for (let m = 0; m < 18; m++) {
    const f = MOVE_FACE[m];
    if (f === last || f + 3 === last) { m += 2; continue; }
    if (inH && IN_PHASE2[m]) continue;
    const t2 = MV_TWIST[tw * 18 + m], f2 = MV_FLIP[fl * 18 + m], s2 = MV_SPOS[sp * 18 + m];
    nodes++;
    if (h1(t2, f2, s2) >= togo) continue;
    path[depth] = m;
    if (phase1(t2, f2, s2, depth + 1, togo - 1, f)) return true;
    if (depth + togo >= bestLen) return false; // a shorter solution was found below: this phase-1 length is done
  }
  return nodes > nodeLimit;
}

function startPhase2(len1: number): boolean {
  const maxLen2 = bestLen - 1 - len1;
  if (maxLen2 < 0) return false;
  let s = current;
  for (let i = 0; i < len1; i++) s = mul(s, MOVES[path[i]]);
  const cp = cornerPermOf(s), sp = sliceOf(s);
  if (PR_CPERM_SPERM[cp * 24 + sp] > maxLen2) return false;
  const ep = udEdgePermOf(s);
  const h = h2(cp, ep, sp);
  if (h > maxLen2) return false;
  const last = len1 > 0 ? MOVE_FACE[path[len1 - 1]] : -1;
  for (let len2 = h; len2 <= maxLen2; len2++) {
    if (phase2(cp, ep, sp, len1, len2, last)) {
      bestLen = len1 + len2;
      bestMoves = Array.from(path.subarray(0, bestLen));
      return false;
    }
    if (nodes > nodeLimit) return true;
  }
  return false;
}

function phase2(cp: number, ep: number, sp: number, depth: number, togo: number, last: number): boolean {
  if (togo === 0) return cp === 0 && ep === 0 && sp === 0;
  for (let i = 0; i < 10; i++) {
    const m = PHASE2_MOVES[i];
    const f = MOVE_FACE[m];
    if (f === last || f + 3 === last) continue;
    const c2 = MV_CPERM[cp * 18 + m], e2 = MV_EPERM[ep * 18 + m], s2 = MV_SPERM[sp * 18 + m];
    nodes++;
    if (h2(c2, e2, s2) >= togo) continue;
    path[depth] = m;
    if (phase2(c2, e2, s2, depth + 1, togo - 1, f)) return true;
  }
  return false;
}

// ------------------------------------------------------------------------------------------------ views and driver
interface View { state: State; rotations: number; inverted: boolean }

function viewsOf(facelets: string): View[] {
  const views: View[] = [];
  let s = facelets;
  for (let k = 0; k < 3; k++) {
    const st = stateFromFacelets(s);
    if (st === null) throw new Error('bad rotated cube');
    views.push({ state: st, rotations: k, inverted: false });
    views.push({ state: inverse(st), rotations: k, inverted: true });
    s = rotateFacelets(s);
  }
  return views;
}

/** A view's solution as moves on the original cube. */
function mapBack(v: View, ms: number[]): number[] {
  let out = ms.slice();
  if (v.inverted) out = out.reverse().map((m) => m - (m % 3) + (2 - (m % 3)));
  return out.map((m) => {
    let f = MOVE_FACE[m];
    for (let k = 0; k < v.rotations; k++) f = ROT_FACE.indexOf(f);
    return f * 3 + (m % 3);
  });
}

/** Two-phase search over all views, phase-1 length increasing, until `limit` nodes are spent. */
function solve(cube: State, facelets: string, limit: number): number[] {
  if (isSolved(cube)) return [];
  const views = viewsOf(facelets);
  let best: number[] | null = null;
  bestLen = 23;
  nodes = 0;
  nodeLimit = limit;
  let stop = false;
  for (let d = 0; d < bestLen && !stop; d++) {
    for (const v of views) {
      current = v.state;
      const tw = twistOf(current), fl = flipOf(current), sp = (sliceOf(current) / 24) | 0;
      if (h1(tw, fl, sp) > d) continue;
      bestMoves = null;
      const halted = phase1(tw, fl, sp, 0, d, -1);
      if (bestMoves !== null) {
        const mapped = mapBack(v, bestMoves);
        if (isSolved(applyMoves(cube, mapped))) best = mapped;
        else throw new Error('internal: mapped solution does not solve');
      }
      if (halted || d >= bestLen) { stop = halted; break; }
    }
    if (nodes > nodeLimit && best !== null) break;
  }
  if (best === null) throw new Error('no solution found');
  return best;
}

// ------------------------------------------------------------------------------------------------ main
const NODE_BUDGET = Number(process.env.SOLVER_NODES ?? 20_000_000);
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = stateFromFacelets(facelets);
  let text = '';
  if (cube !== null) {
    const sol = solve(cube, facelets, NODE_BUDGET);
    text = sol.map(moveName).join(' ');
    if (process.env.SOLVER_LOG) process.stderr.write(`${id} ${sol.length} nodes=${nodes}\n`);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), text + '\n');
}

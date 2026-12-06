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

function faceletsOf(st: State): string {
  const out = new Array<string>(54);
  for (let f = 0; f < 6; f++) out[f * 9 + 4] = FACE_NAMES[f];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELETS[i][(n + st.co[i]) % 3]] = CORNER_COLOURS[st.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELETS[i][(n + st.eo[i]) % 2]] = EDGE_COLOURS[st.ep[i]][n];
  return out.join('');
}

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

/**
 * Move table for a coordinate that can be decoded: each value is decoded to the part of the cube it describes, turned
 * by each move (`step`) and encoded again. Unlike moveTable it keeps no cube states, which keeps the heap small.
 */
function decodedMoveTable(size: number, decode: (c: number) => number[], step: (a: number[], mv: State) => number[],
  encode: (a: number[]) => number, moves: number[]): Int32Array {
  const table = new Int32Array(size * 18).fill(-1);
  for (let c = 0; c < size; c++) {
    const a = decode(c);
    for (const m of moves) table[c * 18 + m] = encode(step(a, MOVES[m]));
  }
  return table;
}
const digitsOf = (v: number, base: number, n: number) => {
  const d = new Array(n).fill(0);
  let sum = 0;
  for (let i = n - 2; i >= 0; i--) { d[i] = v % base; sum += d[i]; v = Math.floor(v / base); }
  d[n - 1] = (base - (sum % base)) % base;
  return d;
};
const encodeDigits = (d: number[], base: number) => { let v = 0; for (let i = 0; i < d.length - 1; i++) v = v * base + d[i]; return v; };

const ALL_MOVES = Array.from({ length: 18 }, (_, i) => i);
const MV_TWIST = decodedMoveTable(N_TWIST, (c) => digitsOf(c, 3, 8), (co, mv) => co.map((_, i) => (co[mv.cp[i]] + mv.co[i]) % 3),
  (co) => encodeDigits(co, 3), ALL_MOVES);
const MV_FLIP = decodedMoveTable(N_FLIP, (c) => digitsOf(c, 2, 12), (eo, mv) => eo.map((_, i) => (eo[mv.ep[i]] + mv.eo[i]) % 2),
  (eo) => encodeDigits(eo, 2), ALL_MOVES);
const MV_SLICE = moveTable(N_SLICE, sliceOf, ALL_MOVES);
const MV_SPOS = new Int32Array(N_SPOS * 18);
for (let p = 0; p < N_SPOS; p++) for (let m = 0; m < 18; m++) MV_SPOS[p * 18 + m] = (MV_SLICE[p * 24 * 18 + m] / 24) | 0;
const MV_CPERM = decodedMoveTable(N_PERM, (c) => permFromIndex(c, 8), (p, mv) => p.map((_, i) => p[mv.cp[i]]), permIndex, ALL_MOVES);
const MV_EPERM = decodedMoveTable(N_PERM, (c) => permFromIndex(c, 8).concat([8, 9, 10, 11]), (p, mv) => p.map((_, i) => p[mv.ep[i]]),
  (p) => permIndex(p.slice(0, 8)), PHASE2_MOVES);
const MV_SPERM = new Int32Array(N_SPERM * 18).fill(-1);
for (let p = 0; p < 24; p++) for (const m of PHASE2_MOVES) MV_SPERM[p * 18 + m] = MV_SLICE[p * 18 + m];

const PR_CPERM_SPERM = pruneTable(N_PERM, MV_CPERM, N_SPERM, MV_SPERM, PHASE2_MOVES, [0]);
const PR_EPERM_SPERM = pruneTable(N_PERM, MV_EPERM, N_SPERM, MV_SPERM, PHASE2_MOVES, [0]);

// ------------------------------------------------------------------------------------------------ corner database
// Exact distance of the corners alone (permutation x twist, 88M states), stored once per class of corner permutations
// under the 16 symmetries that keep the U-D axis (rotations about it, the half turn about F-B, and their mirror
// images): about 2768 classes x 2187 twists. Conjugating by such a symmetry keeps a corner's U/D sticker on U/D, so
// the twist conjugates on its own (a mirror image reverses the twist).

/**
 * For each of the 16 symmetries: where each corner and edge position goes, whether it is a mirror image, and for each
 * edge position whether the symmetry carries its reference sticker (the first of EDGE_FACELETS) off the reference
 * sticker of the position it lands on (then the edge's flip changes).
 */
const SYMS: { pos: number[]; epos: number[]; eref: number[]; mirror: boolean }[] = [];
{
  const sumNormals = (fs: number[]) => {
    const v: Vec = [0, 0, 0];
    for (const k of fs) { const n = FACE_NORMAL[(k / 9) | 0]; v[0] += n[0]; v[1] += n[1]; v[2] += n[2]; }
    return v;
  };
  const same = (a: Vec, b: Vec) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
  const cornerVec = CORNER_FACELETS.map(sumNormals);
  const edgeVec = EDGE_FACELETS.map(sumNormals);
  for (const swap of [false, true]) for (let signs = 0; signs < 8; signs++) {
    const sx = signs & 1 ? -1 : 1, sy = signs & 2 ? -1 : 1, sz = signs & 4 ? -1 : 1;
    const apply = (v: Vec): Vec => swap ? [sx * v[2], sy * v[1], sz * v[0]] : [sx * v[0], sy * v[1], sz * v[2]];
    const det = sx * sy * sz * (swap ? -1 : 1);
    const epos = edgeVec.map((v) => edgeVec.findIndex((w) => same(w, apply(v))));
    const eref = EDGE_FACELETS.map((fs, i) => {
      const k = fs[0], face = (k / 9) | 0, r = ((k % 9) / 3) | 0, c = k % 3;
      const to = FACELET_INDEX.get(vkey(apply(faceletPos(face, r, c)), apply(FACE_NORMAL[face])));
      return to === EDGE_FACELETS[epos[i]][0] ? 0 : 1;
    });
    SYMS.push({ pos: cornerVec.map((v) => cornerVec.findIndex((w) => same(w, apply(v)))), epos, eref, mirror: det < 0 });
  }
}
const N_SYM = 16;

function permFromIndex(idx: number, n: number): number[] {
  const left = Array.from({ length: n }, (_, i) => i);
  const p: number[] = [];
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const k = Math.floor(idx / f);
    idx -= k * f;
    p.push(left.splice(k, 1)[0]);
  }
  return p;
}
function twistDigits(t: number): number[] {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}

/** CP_CONJ[cp * 16 + k], TWIST_CONJ[tw * 16 + k]: the coordinates of the cube conjugated by symmetry k. */
const CP_CONJ = new Int32Array(N_PERM * N_SYM);
const TWIST_CONJ = new Uint16Array(N_TWIST * N_SYM);
for (let c = 0; c < N_PERM; c++) {
  const p = permFromIndex(c, 8);
  for (let k = 0; k < N_SYM; k++) {
    const s = SYMS[k].pos, q = new Array(8);
    for (let i = 0; i < 8; i++) q[s[i]] = s[p[i]];
    CP_CONJ[c * N_SYM + k] = permIndex(q);
  }
}
for (let t = 0; t < N_TWIST; t++) {
  const co = twistDigits(t);
  for (let k = 0; k < N_SYM; k++) {
    const s = SYMS[k], q = new Array(8);
    for (let i = 0; i < 8; i++) q[s.pos[i]] = s.mirror ? (3 - co[i]) % 3 : co[i];
    let v = 0;
    for (let i = 0; i < 7; i++) v = v * 3 + q[i];
    TWIST_CONJ[t * N_SYM + k] = v;
  }
}
/** Each corner permutation's class, and a symmetry carrying it to its class's representative. */
const CP_CLASS = new Int32Array(N_PERM).fill(-1);
const CP_SYM = new Int32Array(N_PERM);
const CLASS_REP: number[] = [];
const CLASS_STAB: number[][] = []; // the symmetries (other than identity) fixing the representative
for (let c = 0; c < N_PERM; c++) {
  if (CP_CLASS[c] !== -1) continue;
  const cls = CLASS_REP.length;
  CLASS_REP.push(c);
  const stab: number[] = [];
  for (let k = 0; k < N_SYM; k++) {
    const d = CP_CONJ[c * N_SYM + k];
    if (d === c && k !== 0) stab.push(k);
    if (CP_CLASS[d] === -1) { CP_CLASS[d] = cls; CP_SYM[d] = inverseSym(k); }
  }
  CLASS_STAB.push(stab);
}
/** The symmetry undoing k (each of these 16 is its own inverse or found by search). */
function inverseSym(k: number): number {
  for (let j = 0; j < N_SYM; j++) {
    let ok = true;
    for (let i = 0; i < 8 && ok; i++) if (SYMS[j].pos[SYMS[k].pos[i]] !== i) ok = false;
    if (ok) return j;
  }
  throw new Error('no inverse symmetry');
}
const N_CLASS = CLASS_REP.length;

const CORNER_DIST = (() => {
  const n = N_CLASS * N_TWIST;
  const t = new Int8Array(n).fill(-1);
  let filled = 0;
  const mark = (cls: number, tw: number, d: number) => {
    const i = cls * N_TWIST + tw;
    if (t[i] === -1) { t[i] = d; filled++; }
    for (const k of CLASS_STAB[cls]) {
      const j = cls * N_TWIST + TWIST_CONJ[tw * N_SYM + k];
      if (t[j] === -1) { t[j] = d; filled++; }
    }
  };
  mark(0, 0, 0);
  for (let d = 0; filled < n; d++) {
    const before = filled;
    const backward = filled > n / 4;
    for (let i = 0; i < n; i++) {
      if (backward ? t[i] !== -1 : t[i] !== d) continue;
      const cls = (i / N_TWIST) | 0, tw = i - cls * N_TWIST, cp = CLASS_REP[cls];
      for (let m = 0; m < 18; m++) {
        const cp2 = MV_CPERM[cp * 18 + m], tw2 = MV_TWIST[tw * 18 + m];
        const k = CP_SYM[cp2];
        const cls2 = CP_CLASS[cp2], tw3 = TWIST_CONJ[tw2 * N_SYM + k];
        if (backward) {
          if (t[cls2 * N_TWIST + tw3] === d) { mark(cls, tw, d + 1); break; }
        } else if (t[cls2 * N_TWIST + tw3] === -1) mark(cls2, tw3, d + 1);
      }
    }
    if (filled === before) throw new Error('corner table stuck');
  }
  return t;
})();
const cornerDist = (cp: number, tw: number) => CORNER_DIST[CP_CLASS[cp] * N_TWIST + TWIST_CONJ[tw * N_SYM + CP_SYM[cp]]];

// ------------------------------------------------------------------------------------------------ phase-1 database
// Distance to the subgroup <U, D, R2, L2, F2, B2> for the whole phase-1 coordinate (twist x flip x slice positions,
// 2.2G states), stored once per class of (slice positions, flip) under the 16 symmetries: 64430 classes x 2187 twists.
// The table is filled breadth-first up to P1_CAP - 1 moves; every state it did not reach is at least P1_CAP away.
// The cap trades table strength for start-up time: cap 9 builds in about a second, cap 10 takes ten times longer.
const P1_CAP = Number(process.env.SOLVER_P1CAP ?? 9);
const N_FS = N_SPOS * N_FLIP;

/** The four positions of the slice edges for each slice-position index (sliceOf's combination). */
const SLICE_SETS: number[][] = new Array(N_SPOS);
for (let a = 0; a < 4096; a++) {
  const bits: number[] = [];
  for (let j = 0; j < 12; j++) if (a & (1 << j)) bits.push(j);
  if (bits.length !== 4) continue;
  let idx = 0, x = 0;
  for (let j = 11; j >= 0; j--) if (a & (1 << j)) { idx += binom(11 - j, x + 1); x++; }
  SLICE_SETS[idx] = bits;
}
/** (slice positions, flip) of the cube conjugated by symmetry k. */
function conjFlipSlice(fs: number, k: number): number {
  const sp = (fs / N_FLIP) | 0;
  let fl = fs - sp * N_FLIP;
  const eo = new Array(12).fill(0);
  let par = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = fl & 1; par ^= eo[i]; fl >>= 1; }
  eo[11] = par;
  const isSlice = new Array(12).fill(false);
  for (const j of SLICE_SETS[sp]) isSlice[j] = true;
  const s = SYMS[k];
  const slice2 = new Array(12).fill(false), eo2 = new Array(12).fill(0);
  for (let i = 0; i < 12; i++) {
    // The cubie at i is a slice edge exactly when i holds one; its own reference-sticker change is that of its kind.
    const own = isSlice[i] ? s.eref[8] : s.eref[0];
    slice2[s.epos[i]] = isSlice[i];
    eo2[s.epos[i]] = eo[i] ^ s.eref[i] ^ own;
  }
  let a = 0, x = 0, f2 = 0;
  for (let j = 11; j >= 0; j--) if (slice2[j]) { a += binom(11 - j, x + 1); x++; }
  for (let i = 0; i < 11; i++) f2 = f2 * 2 + eo2[i];
  return a * N_FLIP + f2;
}
for (const s of SYMS) {
  for (let i = 9; i < 12; i++) if (s.eref[i] !== s.eref[8]) throw new Error('slice edge stickers disagree');
  for (let i = 1; i < 8; i++) if (s.eref[i] !== s.eref[0]) throw new Error('layer edge stickers disagree');
}

const FS_CLASS = new Int32Array(N_FS).fill(-1);
const FS_SYM = new Uint8Array(N_FS);
const FS_REP: number[] = [];
const FS_STAB: number[][] = [];
for (let fs = 0; fs < N_FS; fs++) {
  if (FS_CLASS[fs] !== -1) continue;
  const cls = FS_REP.length;
  FS_REP.push(fs);
  const stab: number[] = [];
  for (let k = 0; k < N_SYM; k++) {
    const d = conjFlipSlice(fs, k);
    if (d === fs && k !== 0) stab.push(k);
    if (FS_CLASS[d] === -1) { FS_CLASS[d] = cls; FS_SYM[d] = inverseSym(k); }
  }
  FS_STAB.push(stab);
}
const N_FS_CLASS = FS_REP.length;

const P1_DIST = (() => {
  const n = N_FS_CLASS * N_TWIST;
  const t = new Uint8Array(n).fill(255);
  const HAS_STAB = new Uint8Array(N_FS_CLASS);
  for (let c = 0; c < N_FS_CLASS; c++) HAS_STAB[c] = FS_STAB[c].length > 0 ? 1 : 0;
  // Breadth-first, one frontier list per distance (the depth-8 list holds about 7.8M entries).
  let frontier = new Int32Array(1);
  let size = 1;
  const start = FS_CLASS[0] * N_TWIST;
  t[start] = 0;
  frontier[0] = start;
  for (let d = 0; d < P1_CAP - 1; d++) {
    const lastLayer = d + 1 === P1_CAP - 1; // the deepest layer is marked but never expanded: keep no list of it
    let next = new Int32Array(lastLayer ? 0 : Math.max(1024, size * 16));
    let nsize = 0;
    const push = (i: number) => {
      if (nsize === next.length) { const g = new Int32Array(next.length * 2); g.set(next); next = g; }
      next[nsize++] = i;
    };
    for (let q = 0; q < size; q++) {
      const i = frontier[q];
      const cls = (i / N_TWIST) | 0, tw = i - cls * N_TWIST, fs = FS_REP[cls];
      const sp = (fs / N_FLIP) | 0, fl = fs - sp * N_FLIP;
      for (let m = 0; m < 18; m++) {
        const fs2 = MV_SPOS[sp * 18 + m] * N_FLIP + MV_FLIP[fl * 18 + m];
        const cls2 = FS_CLASS[fs2];
        const tw2 = TWIST_CONJ[MV_TWIST[tw * 18 + m] * N_SYM + FS_SYM[fs2]];
        const j = cls2 * N_TWIST + tw2;
        if (t[j] === 255) { t[j] = d + 1; if (!lastLayer) push(j); }
        if (HAS_STAB[cls2]) {
          for (const k of FS_STAB[cls2]) {
            const j2 = cls2 * N_TWIST + TWIST_CONJ[tw2 * N_SYM + k];
            if (t[j2] === 255) { t[j2] = d + 1; if (!lastLayer) push(j2); }
          }
        }
      }
    }
    frontier = next;
    size = nsize;
  }
  for (let i = 0; i < n; i++) if (t[i] === 255) t[i] = P1_CAP;
  return t;
})();
/** Lower bound (exact below P1_CAP) on the phase-1 distance. */
/** Per (slice positions, flip): its class's row offset in P1_DIST times 16, plus the symmetry to apply to the twist. */
const FS_ROW_SYM = new Uint32Array(N_FS);
for (let fs = 0; fs < N_FS; fs++) FS_ROW_SYM[fs] = FS_CLASS[fs] * N_TWIST * 16 + FS_SYM[fs];
function p1dist(tw: number, fl: number, sp: number): number {
  const x = FS_ROW_SYM[sp * N_FLIP + fl];
  return P1_DIST[(x >>> 4) + TWIST_CONJ[tw * N_SYM + (x & 15)]];
}

if (process.env.SOLVER_SELFTEST) {
  // The phase-1 distances 0 to 9 of all 2,217,093,120 states, as published; farther ones read as the cap.
  const known = [1, 4, 50, 592, 7156, 87236, 1043817, 12070278, 124946368, 821605960];
  const hist = new Array(P1_CAP + 1).fill(0);
  for (let sp = 0; sp < N_SPOS; sp++) for (let fl = 0; fl < N_FLIP; fl++) for (let tw = 0; tw < N_TWIST; tw++) hist[p1dist(tw, fl, sp)]++;
  for (let d = 0; d < P1_CAP; d++) if (hist[d] !== known[d]) throw new Error('phase-1 table wrong: ' + hist.join(' '));
  process.stderr.write('flip-slice classes ' + N_FS_CLASS + ', phase-1 table ok\n');
}

if (process.env.SOLVER_SELFTEST) {
  // Exact counts over all 88,179,840 corner states (distances 0 to 11), as published for the corner database.
  const hist = new Array(12).fill(0);
  for (let cp = 0; cp < N_PERM; cp++) for (let tw = 0; tw < N_TWIST; tw++) hist[cornerDist(cp, tw)]++;
  const known = [1, 18, 243, 2874, 28000, 205416, 1168516, 5402628, 20776176, 45391616, 15139616, 64736];
  if (hist.some((h, i) => h !== known[i])) throw new Error('corner table wrong: ' + hist.join(' '));
  process.stderr.write('classes ' + N_CLASS + ' corner table ok' + '\n');
}

// ------------------------------------------------------------------------------------------------ search
const MOVE_FACE = new Int32Array(18);
for (let m = 0; m < 18; m++) MOVE_FACE[m] = (m / 3) | 0;

let nodes = 0;
let nodeLimit = 0;
let bestLen = 0;
let bestMoves: number[] | null = null;
let haveSolution = false;
/** Move m of a cube, as seen in the cube turned bodily once / twice by `rot`. */
const MOVE_ROT1 = new Int32Array(18), MOVE_ROT2 = new Int32Array(18);
for (let m = 0; m < 18; m++) {
  MOVE_ROT1[m] = ROT_FACE[MOVE_FACE[m]] * 3 + (m % 3);
  MOVE_ROT2[m] = ROT_FACE[ROT_FACE[MOVE_FACE[m]]] * 3 + (m % 3);
}
let current: State = solvedState();
const path = new Int32Array(64);

function h2(cp: number, ep: number, sp: number): number {
  const a = PR_CPERM_SPERM[cp * 24 + sp], b = PR_EPERM_SPERM[ep * 24 + sp];
  return a > b ? a : b;
}

/**
 * Phase 1: exactly `togo` more moves to the subgroup <U, D, R2, L2, F2, B2>. Besides the view's own axis (t0, f0, s0)
 * it follows the phase-1 coordinates of the cube seen along the two other axes (t1.., t2..): the distance to solved
 * is at least the phase-1 distance along any axis, which prunes branches that cannot beat the best length so far.
 * Returns true to stop everything.
 */
function phase1(t0: number, f0: number, s0: number, t1: number, f1: number, s1: number, t2: number, f2: number, s2: number,
  cp: number, depth: number, togo: number, last: number): boolean {
  if (togo === 0) return startPhase2(depth);
  const inH = t0 === 0 && f0 === 0 && s0 === 0;
  const room = bestLen - 1 - depth; // moves left for a strictly shorter solution
  for (let m = 0; m < 18; m++) {
    const f = MOVE_FACE[m];
    if (f === last || f + 3 === last) { m += 2; continue; }
    if (inH && IN_PHASE2[m]) continue;
    nodes++;
    const a0 = MV_TWIST[t0 * 18 + m], b0 = MV_FLIP[f0 * 18 + m], c0 = MV_SPOS[s0 * 18 + m];
    if (togo === 1) { if (a0 !== 0 || b0 !== 0 || c0 !== 0) continue; } // the last move must reach the subgroup
    else if (p1dist(a0, b0, c0) >= togo) continue;
    // The other bounds can only prune when the room left is within their range (p1dist <= P1_CAP, corners <= 11).
    const m1 = MOVE_ROT1[m], m2 = MOVE_ROT2[m];
    const a1 = MV_TWIST[t1 * 18 + m1], b1 = MV_FLIP[f1 * 18 + m1], c1 = MV_SPOS[s1 * 18 + m1];
    const a2 = MV_TWIST[t2 * 18 + m2], b2 = MV_FLIP[f2 * 18 + m2], c2 = MV_SPOS[s2 * 18 + m2];
    const cp2 = MV_CPERM[cp * 18 + m];
    if (room <= 11 && cornerDist(cp2, a0) >= room) continue;
    if (room <= P1_CAP && (p1dist(a1, b1, c1) >= room || p1dist(a2, b2, c2) >= room)) continue;
    path[depth] = m;
    if (phase1(a0, b0, c0, a1, b1, c1, a2, b2, c2, cp2, depth + 1, togo - 1, f)) return true;
    if (depth + togo >= bestLen) return false; // a shorter solution was found below: this phase-1 length is done
  }
  return haveSolution && nodes > nodeLimit;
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
      haveSolution = true;
      return false;
    }
    if (haveSolution && nodes > nodeLimit) return true;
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

/**
 * One cube's search, resumable between tasks. A task is one phase-1 length d on one view; tasks run d = 0, 1, ...
 * over the six views in turn. When d reaches the best length the search is complete: nothing shorter exists.
 */
interface Job {
  id: string; cube: State; views: View[]; coords: number[][];
  best: number[] | null; bestLen: number; d: number; vi: number; spent: number; done: boolean;
}

function newJob(id: string, cube: State, facelets: string): Job {
  const views = viewsOf(facelets);
  // Phase-1 coordinates of each view along its own axis and the two others.
  const coords = views.map((v) => {
    const c: number[] = [];
    let f = faceletsOf(v.state);
    for (let k = 0; k < 3; k++) {
      const s = stateFromFacelets(f)!;
      c.push(twistOf(s), flipOf(s), (sliceOf(s) / 24) | 0);
      f = rotateFacelets(f);
    }
    c.push(cornerPermOf(v.state));
    return c;
  });
  const solved = isSolved(cube);
  return { id, cube, views, coords, best: solved ? [] : null, bestLen: solved ? 0 : 23, d: 0, vi: 0, spent: 0, done: solved };
}

/**
 * Runs the job's next task. It may stop inside the task once `limit` nodes are spent and a solution is known; the
 * task is then left to be run again from its start. Returns the nodes spent.
 */
function runTask(job: Job, limit: number): number {
  const v = job.views[job.vi], c = job.coords[job.vi];
  bestLen = job.bestLen;
  haveSolution = job.best !== null;
  nodes = 0;
  nodeLimit = limit;
  bestMoves = null;
  current = v.state;
  let halted = false;
  if (p1dist(c[0], c[1], c[2]) <= job.d) halted = phase1(c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7], c[8], c[9], 0, job.d, -1);
  if (bestMoves !== null) {
    const mapped = mapBack(v, bestMoves);
    if (!isSolved(applyMoves(job.cube, mapped))) throw new Error('internal: mapped solution does not solve');
    job.best = mapped;
    job.bestLen = mapped.length;
    if (LOG) process.stderr.write(`${job.id} d=${job.d} v=${job.vi} len=${job.bestLen} at ${((job.spent + nodes) / 1e6).toFixed(1)}M\n`);
  }
  job.spent += nodes;
  if (!halted) {
    if (++job.vi === job.views.length) { job.vi = 0; job.d++; }
    if (job.d >= job.bestLen) job.done = true;
  }
  return nodes;
}

// ------------------------------------------------------------------------------------------------ main
// The work is counted in search nodes, never timed: every cube first gets FIRST_SHARE nodes, then the rest of the
// budget goes, one task at a time, to the cube whose best solution is longest (ties: the one with the cheapest next
// task, then the earliest). Each scramble has at most 18 moves, so a cube whose best is longer surely has a shorter one.
const LOG = !!process.env.SOLVER_LOG;
const TOTAL_NODES = Number(process.env.SOLVER_NODES ?? 230_000_000);
const FIRST_SHARE = Number(process.env.SOLVER_FIRST ?? 0.3);
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

function writeAnswer(id: string, moves: number[] | null) {
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}

const jobs: Job[] = [];
for (const id of readdirSync(I).sort()) {
  let job: Job | null = null;
  try {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube = stateFromFacelets(facelets);
    if (cube !== null) job = newJob(id, cube, facelets);
  } catch (e) {
    if (LOG) process.stderr.write(`${id}: ${e}\n`);
  }
  if (job === null) writeAnswer(id, null);
  else jobs.push(job);
}

let total = 0;
const firstShare = (TOTAL_NODES * FIRST_SHARE) / Math.max(1, jobs.length);
for (const job of jobs) {
  while (!job.done && (job.best === null || job.spent < firstShare)) total += runTask(job, firstShare - job.spent);
  writeAnswer(job.id, job.best);
}
for (;;) {
  let pick: Job | null = null;
  for (const job of jobs) {
    if (job.done) continue;
    if (pick === null || job.bestLen > pick.bestLen || (job.bestLen === pick.bestLen && job.d < pick.d)) pick = job;
  }
  if (pick === null || total >= TOTAL_NODES) break;
  total += runTask(pick, TOTAL_NODES - total);
}
for (const job of jobs) {
  writeAnswer(job.id, job.best);
  if (LOG) process.stderr.write(` => ${job.id} ${job.bestLen} (d=${job.d}, ${(job.spent / 1e6).toFixed(1)}M nodes)\n`);
}

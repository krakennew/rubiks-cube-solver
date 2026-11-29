// Rubik's Cube solver — Kociemba two-phase search, authored fresh for
// rubiks-cube-solver-01-run-20261129. One program answers all 10 cubes in
// one run. Deterministic: the search is budgeted by node count, never by
// the wall clock (no Date, no Math.random anywhere).
//
// Method: cubie model (cp/co/ep/eo). Phase 1 reaches the G1 subgroup
// (corners oriented, edges oriented, middle-slice edges in the slice) with
// iterative deepening, guided by two combined pruning tables
// (flip+slice, twist+slice). Phase 2 solves inside G1 with the ten G1
// moves, guided by two combined pruning tables (corner-perm+slice-perm+
// parity, edge-perm+slice-perm+parity). Several phase-1 solutions are
// tried and the shortest total is kept. All tables are generated
// deterministically at startup by breadth-first search.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cubie model
const FACES = 'URFDLB';
// The six face turns, as cubie permutations / orientation deltas.
// (Standard cube model: cp/co for the 8 corners, ep/eo for the 12 edges.)
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

function mul(a, b) {
  const cp = new Array(8); const co = new Array(8);
  for (let t = 0; t < 8; t++) { const f = b.cp[t]; cp[t] = a.cp[f]; co[t] = (a.co[f] + b.co[t]) % 3; }
  const ep = new Array(12); const eo = new Array(12);
  for (let t = 0; t < 12; t++) { const f = b.ep[t]; ep[t] = a.ep[f]; eo[t] = (a.eo[f] + b.eo[t]) % 2; }
  return { cp, co, ep, eo };
}
const IDENT = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };

// The 18 moves: face*3 + power (0 = quarter, 1 = half, 2 = counter-quarter).
const MOVES = [];
for (let f = 0; f < 6; f++) {
  let cur = IDENT;
  for (let p = 0; p < 3; p++) { cur = mul(cur, BASIC[f]); MOVES.push(cur); }
}
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) for (const s of ['', '2', "'"]) MOVE_NAMES.push(FACES[f] + s);
// G1 moves (phase 2): U U2 U' D D2 D' R2 L2 F2 B2, as 18-move indices.
const G1 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// Facelet tables (Kociemba order U,R,F,D,L,B), for parsing cube.txt.
const CF = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const CC = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EF = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const EC = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  const cp = new Array(8); const co = new Array(8);
  for (let i = 0; i < 8; i++) {
    const a = s[CF[i][0]]; const b = s[CF[i][1]]; const c = s[CF[i][2]];
    let cub = -1;
    for (let k = 0; k < 8; k++) {
      const col = CC[k];
      if ((a === col[0] || a === col[1] || a === col[2]) && (b === col[0] || b === col[1] || b === col[2]) && (c === col[0] || c === col[1] || c === col[2]) && a !== b && b !== c && a !== c) { cub = k; break; }
    }
    if (cub < 0) throw new Error('bad corner facelets');
    cp[i] = cub;
    const prim = CC[cub][0];
    co[i] = a === prim ? 0 : b === prim ? 1 : 2;
  }
  const ep = new Array(12); const eo = new Array(12);
  for (let i = 0; i < 12; i++) {
    const a = s[EF[i][0]]; const b = s[EF[i][1]];
    let cub = -1;
    for (let k = 0; k < 12; k++) {
      const col = EC[k];
      if (a !== b && ((a === col[0] && b === col[1]) || (a === col[1] && b === col[0]))) { cub = k; break; }
    }
    if (cub < 0) throw new Error('bad edge facelets');
    ep[i] = cub;
    eo[i] = a === EC[cub][0] ? 0 : 1;
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) { BINOM.push(new Array(13).fill(0)); BINOM[n][0] = 1; for (let k = 1; k <= n; k++) BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k]; }

function permIndex(p) {
  let idx = 0;
  for (let i = 0; i < p.length; i++) {
    let c = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[p.length - 1 - i];
  }
  return idx;
}
function permFromIndex(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) { const f = FACT[n - 1 - i]; const q = (idx / f) | 0; idx -= q * f; p[i] = avail.splice(q, 1)[0]; }
  return p;
}
function parityOf(p) {
  let inv = 0;
  for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) inv++;
  return inv & 1;
}

const twistOf = (co) => { let t = 0; for (let i = 6; i >= 0; i--) t = t * 3 + co[i]; return t; };
const flipOf = (eo) => { let f = 0; for (let i = 10; i >= 0; i--) f = f * 2 + eo[i]; return f; };
// Slice: colex rank of the 4 positions holding middle edges (FR,FL,BL,BR = ep 8..11).
// Solved slice (positions 8,9,10,11) has rank 494.
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return BINOM[pos[0]][1] + BINOM[pos[1]][2] + BINOM[pos[2]][3] + BINOM[pos[3]][4];
}
function slicePositions(rank) {
  const pos = new Array(4);
  let r = rank;
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (BINOM[p + 1][k + 1] <= r) p++;
    pos[k] = p; r -= BINOM[p][k + 1];
  }
  return pos;
}
const SLICE_SOLVED = 494;

// ---------------------------------------------------------------- move tables
function buildMoveTables() {
  const twistMove = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = new Array(8); let s = 0; let v = t;
    for (let i = 0; i < 7; i++) { co[i] = v % 3; s += co[i]; v = (v / 3) | 0; }
    co[7] = (3 - (s % 3)) % 3;
    const cube = { cp: IDENT.cp.slice(), co, ep: IDENT.ep.slice(), eo: IDENT.eo.slice() };
    for (let m = 0; m < 18; m++) twistMove[t * 18 + m] = twistOf(mul(cube, MOVES[m]).co);
  }
  const flipMove = new Uint16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const eo = new Array(12); let s = 0; let v = f;
    for (let i = 0; i < 11; i++) { eo[i] = v & 1; s += eo[i]; v >>= 1; }
    eo[11] = s & 1;
    const cube = { cp: IDENT.cp.slice(), co: IDENT.co.slice(), ep: IDENT.ep.slice(), eo };
    for (let m = 0; m < 18; m++) flipMove[f * 18 + m] = flipOf(mul(cube, MOVES[m]).eo);
  }
  const sliceMove = new Uint16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const pos = slicePositions(s);
    const ep = new Array(12); let mid = 0; let ud = 0;
    for (let i = 0; i < 12; i++) {
      if (pos.includes(i)) { ep[i] = 8 + mid; mid++; } else { ep[i] = ud; ud++; }
    }
    const cube = { cp: IDENT.cp.slice(), co: IDENT.co.slice(), ep, eo: IDENT.eo.slice() };
    for (let m = 0; m < 18; m++) sliceMove[s * 18 + m] = sliceOf(mul(cube, MOVES[m]).ep);
  }
  const cpMove = new Uint16Array(40320 * 10);
  const epMove = new Uint16Array(40320 * 10);
  const spMove = new Uint8Array(24 * 10);
  for (let i = 0; i < 40320; i++) {
    const cp = permFromIndex(i, 8);
    const cube = { cp: cp.slice(), co: IDENT.co.slice(), ep: IDENT.ep.slice(), eo: IDENT.eo.slice() };
    for (let g = 0; g < 10; g++) cpMove[i * 10 + g] = permIndex(mul(cube, MOVES[G1[g]]).cp);
  }
  for (let i = 0; i < 40320; i++) {
    const p = permFromIndex(i, 8);
    const ep = p.concat([8, 9, 10, 11]);
    const cube = { cp: IDENT.cp.slice(), co: IDENT.co.slice(), ep: ep.slice(), eo: IDENT.eo.slice() };
    for (let g = 0; g < 10; g++) {
      const r = mul(cube, MOVES[G1[g]]).ep;
      epMove[i * 10 + g] = permIndex(r.slice(0, 8));
    }
  }
  for (let i = 0; i < 24; i++) {
    const p = permFromIndex(i, 4);
    const ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(p.map((x) => x + 8));
    const cube = { cp: IDENT.cp.slice(), co: IDENT.co.slice(), ep: ep.slice(), eo: IDENT.eo.slice() };
    for (let g = 0; g < 10; g++) {
      const r = mul(cube, MOVES[G1[g]]).ep;
      spMove[i * 10 + g] = permIndex(r.slice(8, 12).map((x) => x - 8));
    }
  }
  const parMove = new Uint8Array(10);
  for (let g = 0; g < 10; g++) parMove[g] = parityOf(MOVES[G1[g]].cp);
  return { twistMove, flipMove, sliceMove, cpMove, epMove, spMove, parMove };
}

// ---------------------------------------------------------------- pruning BFS
function bfs(size, start, nMoves, decode, step) {
  const dist = new Uint8Array(size); dist.fill(255);
  const q = new Int32Array(size);
  let head = 0; let tail = 0;
  dist[start] = 0; q[tail++] = start;
  const comp = new Array(4);
  while (head < tail) {
    const s = q[head++];
    const d = dist[s];
    decode(s, comp);
    for (let m = 0; m < nMoves; m++) {
      const ns = step(comp, m);
      if (dist[ns] === 255) { dist[ns] = d + 1; q[tail++] = ns; }
    }
  }
  return dist;
}

function buildPruning(t) {
  // Phase 1: (flip, slice) and (twist, slice); solved state is flip=0, twist=0, slice=494.
  const sf = bfs(2048 * 495, 0 * 495 + SLICE_SOLVED, 18,
    (s, c) => { c[0] = (s / 495) | 0; c[1] = s % 495; },
    (c, m) => t.flipMove[c[0] * 18 + m] * 495 + t.sliceMove[c[1] * 18 + m]);
  const st = bfs(2187 * 495, 0 * 495 + SLICE_SOLVED, 18,
    (s, c) => { c[0] = (s / 495) | 0; c[1] = s % 495; },
    (c, m) => t.twistMove[c[0] * 18 + m] * 495 + t.sliceMove[c[1] * 18 + m]);
  // Phase 2: (corner perm, slice perm, parity) and (UD edge perm, slice perm, parity).
  const pa = bfs(40320 * 24 * 2, 0, 10,
    (s, c) => { c[3] = s & 1; const r = s >> 1; c[2] = r % 24; c[0] = (r / 24) | 0; },
    (c, g) => (t.cpMove[c[0] * 10 + g] * 24 + t.spMove[c[2] * 10 + g]) * 2 + (c[3] ^ t.parMove[g]));
  const pb = bfs(40320 * 24 * 2, 0, 10,
    (s, c) => { c[3] = s & 1; const r = s >> 1; c[2] = r % 24; c[1] = (r / 24) | 0; },
    (c, g) => (t.epMove[c[1] * 10 + g] * 24 + t.spMove[c[2] * 10 + g]) * 2 + (c[3] ^ t.parMove[g]));
  return { sf, st, pa, pb };
}

// ---------------------------------------------------------------- search
const TABLES = buildMoveTables();
const PRUN = buildPruning(TABLES);
const { twistMove, flipMove, sliceMove, cpMove, epMove, spMove, parMove } = TABLES;
const { sf, st, pa, pb } = PRUN;

// Opposite-face canonical order: after U, no D; after R, no L; after F, no B
// (those pairs commute, so any solution has a canonical form of the same length).
function forbiddenAfter(prevFace, face) {
  return (prevFace === 0 && face === 3) || (prevFace === 1 && face === 4) || (prevFace === 2 && face === 5);
}

let nodes = 0;        // nodes spent in the current searchTotal call
let nodeCap = 0;      // node cap for the current searchTotal call
let aborted = false;  // node cap hit inside the current call

function h1(tw, fl, sl) {
  const a = sf[fl * 495 + sl]; const b = st[tw * 495 + sl];
  return Math.max(a === 255 ? 20 : a, b === 255 ? 20 : b);
}
function h2(cp, ep, sp, par) {
  const a = pa[(cp * 24 + sp) * 2 + par]; const b = pb[(ep * 24 + sp) * 2 + par];
  return Math.max(a === 255 ? 20 : a, b === 255 ? 20 : b);
}

function p2Coords(cube, p1) {
  let c = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
  for (const m of p1) c = mul(c, MOVES[m]);
  return {
    cp: permIndex(c.cp),
    ep: permIndex(c.ep.slice(0, 8)),
    sp: permIndex(c.ep.slice(8, 12).map((x) => x - 8)),
    par: parityOf(c.cp),
  };
}

// Phase-2 DFS: 1 = solution found (any length up to `limit`, in `out`),
// 0 = none within `limit`, -1 = node cap hit (per-attempt or global).
// `cap2` bounds this one attempt, so one bad G1 state cannot eat the budget.
function dfs2(depth, limit, cp, ep, sp, par, prevFace, path, out, cap2, n2) {
  if (cp === 0 && ep === 0 && sp === 0 && par === 0) { out.push(...path); return 1; }
  if (aborted) return -1;
  nodes++; n2.n++;
  if (n2.n > cap2 || nodes > nodeCap) { if (nodes > nodeCap) aborted = true; return -1; }
  if (depth + h2(cp, ep, sp, par) > limit) return 0;
  if (depth === limit) return 0;
  const cand = [];
  for (let g = 0; g < 10; g++) {
    const mv = G1[g]; const f = (mv / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && forbiddenAfter(prevFace, f)) continue;
    const ncp = cpMove[cp * 10 + g]; const nep = epMove[ep * 10 + g]; const nsp = spMove[sp * 10 + g]; const npar = par ^ parMove[g];
    cand.push([h2(ncp, nep, nsp, npar), g, ncp, nep, nsp, npar, f]);
  }
  cand.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
  for (const c of cand) {
    path.push(G1[c[1]]);
    const r = dfs2(depth + 1, limit, c[2], c[3], c[4], c[5], c[6], path, out, cap2, n2);
    path.pop();
    if (r !== 0) return r;
  }
  return 0;
}

// Combined two-phase search for a solution of at most `totalLimit` moves:
// a phase-1 DFS in fixed move order enumerates G1 states (phase-1 depth at
// most 12); at each one the phase-2 DFS is tried with the remaining budget,
// each attempt node-capped so many states get tried. First hit wins.
function searchTotal(cube, totalLimit, cap) {
  nodes = 0; nodeCap = cap; aborted = false;
  const failMemo = new Map();
  const tw0 = twistOf(cube.co); const fl0 = flipOf(cube.eo); const sl0 = sliceOf(cube.ep);
  const maxD1 = Math.min(12, totalLimit);
  let result = null;
  const p1 = (depth, tw, fl, sl, prevFace, path) => {
    if (result || aborted) return;
    nodes++;
    if (nodes > nodeCap) { aborted = true; return; }
    if (depth + h1(tw, fl, sl) > maxD1) return;
    if (tw === 0 && fl === 0 && sl === SLICE_SOLVED) {
      const rem = totalLimit - depth;
      const q = p2Coords(cube, path);
      if (rem >= 0 && h2(q.cp, q.ep, q.sp, q.par) <= rem) {
        const idx = ((q.cp * 40320 + q.ep) * 24 + q.sp) * 2 + q.par;
        if ((failMemo.get(idx) ?? -1) < rem) {
          const out = [];
          const r = dfs2(0, rem, q.cp, q.ep, q.sp, q.par, -1, [], out, 15000, { n: 0 });
          if (r === 1) { result = path.concat(out); return; }
          if (r === 0) failMemo.set(idx, rem);
        }
      }
    }
    if (depth === maxD1) return;
    for (let m = 0; m < 18; m++) {
      const f = (m / 3) | 0;
      if (f === prevFace) continue;
      if (prevFace >= 0 && forbiddenAfter(prevFace, f)) continue;
      path.push(m);
      p1(depth + 1, twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], f, path);
      path.pop();
      if (result || aborted) return;
    }
  };
  p1(0, tw0, fl0, sl0, -1, []);
  return result;
}

// Try total lengths from short to long; the first hit is the answer.
// Per-length node caps grow with the length (short lengths are cheap to
// rule out, long ones need room to find a solution). Deterministic: every
// cap is a fixed node count, never a clock reading.
// Tail-risk guard: nodes are also counted across the whole run; once the
// cumulative count passes 250M, remaining cubes use a cheap L=22-only
// search, so a harder-than-practice scored set cannot blow the 60 s wall.
let totalNodes = 0;
function solveCube(cube) {
  const cheap = totalNodes > 250000000;
  const budgets = cheap
    ? { 22: 3000000 }
    : { 16: 1800000, 17: 3000000, 18: 4200000, 19: 6000000, 20: 9000000, 21: 15000000, 22: 18000000 };
  for (let L = 16; L <= 22; L++) {
    if (budgets[L] === undefined) continue;
    const res = searchTotal(cube, L, budgets[L]);
    totalNodes += nodes;
    if (res) return res;
  }
  const res = searchTotal(cube, 24, 3000000);
  totalNodes += nodes;
  if (res) return res;
  return [];
}

// ---------------------------------------------------------------- main
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(facelets);
  const moves = solveCube(cube);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}

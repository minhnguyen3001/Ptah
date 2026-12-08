import * as THREE from 'three';
import type { Area, Rail, Road, Vec2 } from '../geo/types';
import { signedArea } from '../geo/util';
import { roadWidth } from '../sim/graph';
import { densify, offsetLine, trimLine } from './geometry';

/**
 * Street surfaces as one geometry per chunk with the attributes the street shader (surfaces.ts) reads:
 * aUV = metres along / across the strip, aJunc = distance to the junction (or crossing) behind and ahead plus its
 * kind, aLane = half width, lanes per direction, one-way, surface. Markings, crosswalks and stop lines are painted
 * in the shader from these, so they follow the street, never z-fight and stop at junctions.
 */

/** Surface kinds (aLane.w). */
export const SURF = { asphalt: 0, sidewalk: 1, kerb: 2, bike: 3, path: 4, ballast: 5, deck: 6, steel: 7, tram: 8, stone: 9, grass: 10 } as const;

/** Junction markings: 0 none, 1 junction (no paint inside), 2 junction with crosswalks and stop lines, 3 mid-block crossing. */
export interface Junction {
  /** Half size of the junction box along each street (widest crossing street). */
  gap: number;
  code: 0 | 1 | 2 | 3;
  /** How far sidewalks stop short of the node (0 = they run through). */
  walk: number;
}

const CAR = (k: string) => k !== 'footway' && k !== 'cycleway';
const MARKED = new Set(['highway', 'primary', 'secondary', 'tertiary']);
export const SIDEWALK = new Set(['primary', 'secondary', 'tertiary', 'residential']);

/** Classify every shared node: how many street legs meet there, signals, footway crossings and corners. */
export function junctions(roads: Road[], signalNodes: Iterable<string>): Map<string, Junction> {
  const signals = new Set(signalNodes);
  const info = new Map<string, { legs: number; major: number; hw: number; dirs: Vec2[]; foot: boolean }>();
  const get = (n: string) => info.get(n) ?? info.set(n, { legs: 0, major: 0, hw: 0, dirs: [], foot: false }).get(n)!;
  for (const r of roads) {
    if (r.tunnel || !CAR(r.kind)) continue;
    const hw = roadWidth(r) / 2;
    const last = r.nodes.length - 1;
    r.nodes.forEach((n, i) => {
      const e = get(n);
      e.hw = Math.max(e.hw, hw);
      for (const j of [i - 1, i + 1]) {
        if (j < 0 || j > last) continue;
        e.legs++;
        if (MARKED.has(r.kind)) e.major++;
        const d = [r.points[j][0] - r.points[i][0], r.points[j][1] - r.points[i][1]];
        const l = Math.hypot(d[0], d[1]) || 1;
        e.dirs.push([d[0] / l, d[1] / l]);
      }
    });
  }
  // footways touching a street after all streets are known (order of ways is arbitrary)
  for (const r of roads) if (!r.tunnel && !CAR(r.kind)) for (const n of r.nodes) if (info.has(n)) info.get(n)!.foot = true;
  const out = new Map<string, Junction>();
  for (const [n, e] of info) {
    if (e.legs >= 3) {
      out.set(n, { gap: e.hw, code: signals.has(n) || e.major >= 2 ? 2 : 1, walk: e.hw + 3.5 });
    } else if (e.legs === 2) {
      const turn = e.dirs[0][0] * e.dirs[1][0] + e.dirs[0][1] * e.dirs[1][1] > -0.8; // legs not opposite: a corner
      const crossing = signals.has(n) || e.foot;
      if (turn || crossing) out.set(n, { gap: 0, code: crossing && !turn ? 3 : 0, walk: turn ? e.hw + 3.5 : 0 });
    }
  }
  return out;
}

export interface Ev {
  u: number;
  gap: number;
  code: number;
}

const FAR = 1e4;

/** Non-indexed triangles with the street attributes. */
export class Soup {
  pos: number[] = [];
  nrm: number[] = [];
  col: number[] = [];
  uv: number[] = [];
  junc: number[] = [];
  lane: number[] = [];

  vert(x: number, y: number, z: number, n: number[], c: THREE.Color, u: number, v: number, j: number[], lane: number[]) {
    this.pos.push(x, y, z);
    this.nrm.push(n[0], n[1], n[2]);
    this.col.push(c.r, c.g, c.b);
    this.uv.push(u, v);
    this.junc.push(j[0], j[1], j[2], j[3]);
    this.lane.push(lane[0], lane[1], lane[2], lane[3]);
  }

  get empty() {
    return this.pos.length === 0;
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aUV', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aJunc', new THREE.Float32BufferAttribute(this.junc, 4));
    g.setAttribute('aLane', new THREE.Float32BufferAttribute(this.lane, 4));
    return g;
  }
}

const UP = [0, 1, 0];
const DOWN = [0, -1, 0];
const NOJ = [FAR, FAR, 0, 0];

/** Distance along a polyline at every vertex. */
export function cumulative(pts: Vec2[]): number[] {
  const c = [0];
  for (let i = 1; i < pts.length; i++) c.push(c[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return c;
}

/** Junction attribute (dPrev, dNext, codePrev, codeNext) at distance u, for a quad whose middle is at `mid`. */
export function juncAt(events: Ev[], mid: number, u: number): number[] {
  let prev: Ev | undefined;
  let next: Ev | undefined;
  for (const e of events) {
    if (e.u <= mid) prev = e;
    else if (!next) next = e;
  }
  return [prev ? u - prev.u - prev.gap : FAR, next ? next.u - u - next.gap : FAR, prev?.code ?? 0, next?.code ?? 0];
}

/**
 * A flat strip along a polyline (mitered like ribbonGeometry), `width` wide, its centre `shift` metres left of the
 * line. v runs from -width/2 (right) to +width/2 (left). `faceDown` makes the underside of a deck.
 */
export function strip(S: Soup, points: Vec2[], width: number, y: (p: Vec2) => number, c: THREE.Color, lane: number[], events: Ev[] = [], faceDown = false) {
  if (points.length < 2) return;
  const pts = densify(points, 12);
  const cum = cumulative(pts);
  const hw = width / 2;
  const rows: { l: Vec2; r: Vec2; u: number }[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const n1 = normal(pts[Math.max(0, i - 1)], p) ?? normal(p, pts[Math.min(pts.length - 1, i + 1)]);
    const n2 = normal(p, pts[Math.min(pts.length - 1, i + 1)]) ?? n1;
    if (!n1 || !n2) continue;
    let mx = n1[0] + n2[0];
    let my = n1[1] + n2[1];
    const ml = Math.hypot(mx, my) || 1;
    mx /= ml;
    my /= ml;
    const k = Math.min(3, 1 / Math.max(0.3, mx * n1[0] + my * n1[1]));
    rows.push({ l: [p[0] + mx * hw * k, p[1] + my * hw * k], r: [p[0] - mx * hw * k, p[1] - my * hw * k], u: cum[i] });
  }
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1];
    const b = rows[i];
    if (b.u - a.u < 1e-4) continue;
    const mid = (a.u + b.u) / 2;
    const ja = juncAt(events, mid, a.u);
    const jb = juncAt(events, mid, b.u);
    const quad: [Vec2, number, number, number[]][] = [[a.l, a.u, hw, ja], [a.r, a.u, -hw, ja], [b.r, b.u, -hw, jb], [a.l, a.u, hw, ja], [b.r, b.u, -hw, jb], [b.l, b.u, hw, jb]];
    if (faceDown) {
      [quad[1], quad[2]] = [quad[2], quad[1]];
      [quad[4], quad[5]] = [quad[5], quad[4]];
    }
    for (const [q, u, v, j] of quad) S.vert(q[0], y(q), -q[1], faceDown ? DOWN : UP, c, u, v, j, lane);
  }
}

/** A vertical face along a polyline between two heights (kerbs, girders, parapets, quay walls). */
export function wall(S: Soup, points: Vec2[], top: (p: Vec2) => number, bottom: (p: Vec2) => number, c: THREE.Color, style: number) {
  const pts = densify(points, 12);
  const lane = [0, 0, 0, style];
  let u = 0;
  for (let i = 1; i < pts.length; i++) {
    const [p, q] = [pts[i - 1], pts[i]];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (len < 1e-3) continue;
    // faces the right of travel (the winding below agrees, so double-sided lighting flips it correctly)
    const n = [(q[1] - p[1]) / len, 0, (q[0] - p[0]) / len];
    const [pb, pt, qb, qt] = [bottom(p), top(p), bottom(q), top(q)];
    const A = [p[0], pb, -p[1], u, 0];
    const B = [q[0], qb, -q[1], u + len, 0];
    const C = [q[0], qt, -q[1], u + len, qt - qb];
    const D = [p[0], pt, -p[1], u, pt - pb];
    for (const V of [A, B, C, A, C, D]) S.vert(V[0], V[1], V[2], n, c, V[3], V[4], NOJ, lane);
    u += len;
  }
}

function normal(a: Vec2, b: Vec2): Vec2 | null {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l = Math.hypot(dx, dy);
  return l < 1e-6 ? null : [-dy / l, dx / l];
}

/** Junction events along a street (by distance from its first point). */
export function roadEvents(road: Road, cum: number[], js: Map<string, Junction>): Ev[] {
  const ev: Ev[] = [];
  road.nodes.forEach((n, i) => {
    const j = js.get(n);
    if (j && j.code) ev.push({ u: cum[i], gap: j.code === 3 ? 0 : j.gap, code: j.code });
  });
  return ev;
}

// 3D street palette (the 2D plan keeps palette.ts): neutral weathered asphalt and concrete
const ASPHALT: Record<string, number> = { highway: 0x5e5f60, primary: 0x656564, secondary: 0x676766, tertiary: 0x696968, residential: 0x6c6b69, service: 0x72706c, footway: 0xb3aa98, cycleway: 0x8c5b4e };
const PAVING = new THREE.Color(0xb4afa6);
const KERB = new THREE.Color(0x9d9a94);
const STONE = new THREE.Color(0x8d877d);
const BRICK = new THREE.Color(0x8a5a48);
const BIKE_RED = new Set(['nl', 'be', 'de', 'dk']);
const BRICK_BRIDGES = new Set(['nl', 'be', 'gb']);

export interface StreetCtx {
  /** Street surface height at p (ground or bridge deck, already lifted for this street kind). */
  y: (road: Road) => (p: Vec2) => number;
  /** Plain ground at p (for bridge piers). */
  ground: (p: Vec2) => number;
  js: Map<string, Junction>;
  region?: string;
}

/** Everything a street draws besides lamps: carriageway, bike lanes, kerbs and sidewalks, bridge parapets and piers. */
export function streetGeometry(road: Road, ctx: StreetCtx): { geom: THREE.BufferGeometry | null; deco: THREE.BufferGeometry | null; piers: THREE.Matrix4[] } {
  const S = new Soup();
  const D = new Soup(); // decorations ('#m' pick ids: never recoloured by the traffic layer)
  const piers: THREE.Matrix4[] = [];
  const y = ctx.y(road);
  const w = roadWidth(road);
  const hw = w / 2;
  const car = CAR(road.kind);
  const color = new THREE.Color(ASPHALT[road.kind] ?? ASPHALT.residential);
  if (road.origin === 'proposed') color.lerp(new THREE.Color(0x3fd3c3), 0.45);
  const pts = road.points;
  const cum = cumulative(pts);
  const events = car ? roadEvents(road, cum, ctx.js) : [];
  const marked = car && (MARKED.has(road.kind) || road.lanes >= 3);
  const nDir = road.oneway ? road.lanes : Math.max(1, Math.floor(road.lanes / 2));
  const style = !car ? (road.kind === 'footway' ? SURF.path : SURF.asphalt) : SURF.asphalt;
  strip(S, pts, w, y, color, [hw, marked ? nDir : 0, road.oneway ? 1 : 0, style], events);

  if (road.bikeLane && car) {
    const bike = new THREE.Color(BIKE_RED.has(ctx.region ?? '') ? 0x9a4d40 : 0x4d8a58);
    for (const side of [-1, 1]) strip(D, offsetLine(pts, side * (hw - 0.8)), 1.3, (p) => y(p) + 0.012, bike, [0.65, -side, 0, SURF.bike]);
  }

  // raised sidewalks with a kerb, split at junctions and corners so they meet at the corner instead of crossing the street
  let edge = hw; // outer edge of the paved width (for bridge parapets)
  if (SIDEWALK.has(road.kind)) {
    const off = hw + 1.15;
    edge = hw + 2.3;
    const cuts = [0];
    road.nodes.forEach((n, i) => i > 0 && i < road.nodes.length - 1 && (ctx.js.get(n)?.walk ?? 0) > 0 && cuts.push(i));
    cuts.push(pts.length - 1);
    const top = (p: Vec2) => y(p) + 0.14;
    for (let c = 1; c < cuts.length; c++) {
      const [i0, i1] = [cuts[c - 1], cuts[c]];
      const gapA = ctx.js.get(road.nodes[i0])?.walk ?? 0;
      const gapB = ctx.js.get(road.nodes[i1])?.walk ?? 0;
      const seg = pts.slice(i0, i1 + 1);
      for (const side of [-1, 1]) {
        const line = trimLine(offsetLine(seg, side * off), gapA, gapB);
        if (line) strip(D, line, 2.3, top, PAVING, [1.15, side, 0, SURF.sidewalk]);
        const kerb = trimLine(offsetLine(seg, side * hw), gapA, gapB);
        if (kerb) wall(D, side > 0 ? kerb : [...kerb].reverse(), top, (p) => y(p) - 0.02, KERB, SURF.kerb);
      }
    }
  }

  if (road.bridge && car) {
    const bc = BRICK_BRIDGES.has(ctx.region ?? '') ? BRICK : STONE;
    const out = edge + 0.3;
    for (const side of [-1, 1]) {
      // parapet: a low wall on the deck edge, and the deck's side face below it
      const inner = offsetLine(pts, side * edge);
      const outer = offsetLine(pts, side * out);
      const mid = offsetLine(pts, side * (edge + 0.15));
      const cap = (p: Vec2) => y(p) + 1.05;
      wall(D, side > 0 ? inner : [...inner].reverse(), cap, y, bc, SURF.stone);
      wall(D, side > 0 ? [...outer].reverse() : outer, cap, (p) => y(p) - 1.1, bc, SURF.stone);
      strip(D, mid, 0.3, cap, STONE, [0.15, 0, 0, SURF.stone]);
      if (!SIDEWALK.has(road.kind)) strip(D, offsetLine(pts, side * (hw + (edge - hw) / 2)), Math.max(0.05, edge - hw), (p) => y(p) + 0.01, PAVING, [0.15, side, 0, SURF.sidewalk]);
    }
    strip(D, pts, 2 * out, (p) => y(p) - 1.1, bc, [out, 0, 0, SURF.stone], [], true);
    // piers where the deck clears the ground: every ~22 m, never at the abutments
    const total = cum[cum.length - 1];
    for (let s = 11; s < total - 6; s += 22) {
      let i = 1;
      while (i < cum.length - 1 && cum[i] < s) i++;
      const f = (s - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
      const p: Vec2 = [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f];
      const g = ctx.ground(p);
      const top = y(p) - 1.1;
      if (top - g < 2.5) continue;
      const ang = Math.atan2(pts[i][1] - pts[i - 1][1], pts[i][0] - pts[i - 1][0]);
      piers.push(new THREE.Matrix4().makeRotationY(ang).scale(new THREE.Vector3(1.4, top - g + 0.5, Math.max(2, w * 0.7))).setPosition(p[0], g - 0.5, -p[1]));
    }
  }
  return { geom: S.empty ? null : S.geometry(), deco: D.empty ? null : D.geometry(), piers };
}

/** Paved corner under a junction, so the corners between sidewalks are paved too (drawn below the streets). */
export function junctionPlates(roads: Road[], js: Map<string, Junction>, y: (p: Vec2) => number, done = new Set<string>()): { id: string; geom: THREE.BufferGeometry }[] {
  const out: { id: string; geom: THREE.BufferGeometry }[] = [];
  for (const r of roads) {
    if (!SIDEWALK.has(r.kind) || r.bridge || r.tunnel) continue;
    const S = new Soup();
    r.nodes.forEach((n, i) => {
      const j = js.get(n);
      if (!j || !j.walk || done.has(n)) return;
      done.add(n);
      const c = r.points[i];
      const R = j.walk * 1.32;
      const k = 12;
      for (let s = 0; s < k; s++) {
        const a0 = (s / k) * Math.PI * 2;
        const a1 = ((s + 1) / k) * Math.PI * 2;
        const ring: Vec2[] = [c, [c[0] + Math.cos(a0) * R, c[1] + Math.sin(a0) * R], [c[0] + Math.cos(a1) * R, c[1] + Math.sin(a1) * R]];
        for (const q of ring) S.vert(q[0], y(c) - 0.035, -q[1], UP, PAVING, 0, 0, NOJ, [FAR, 0, 0, SURF.sidewalk]);
      }
    });
    if (!S.empty) out.push({ id: `${r.id}#m`, geom: S.geometry() });
  }
  return out;
}

/**
 * Tracks: ballast with sleepers and rails painted by the shader; trams run on rails set into the street; the
 * elevated lines (Chicago L) get a steel deck with girders and column bents.
 */
export function railGeometry(rails: Rail[], ground: (p: Vec2) => number, lift: number): { geom: THREE.BufferGeometry | null; elevated: THREE.BufferGeometry | null; columns: THREE.Matrix4[]; beams: THREE.Matrix4[] } {
  const S = new Soup(); // on the ground
  const H = new Soup(); // elevated structures (they cast shadows)
  const columns: THREE.Matrix4[] = [];
  const beams: THREE.Matrix4[] = [];
  const BALLAST = new THREE.Color(0x7a7166);
  const STEEL = new THREE.Color(0x4a524c);
  const TRAM = new THREE.Color(ASPHALT.secondary);
  const ELEV = 7;
  for (const rail of rails) {
    if (rail.tunnel || rail.points.length < 2) continue;
    if (rail.elevated) {
      const top = (p: Vec2) => ground(p) + ELEV;
      const under = (p: Vec2) => ground(p) + ELEV - 1.5;
      strip(H, rail.points, 3.6, top, STEEL, [1.8, 0, 0, SURF.deck]);
      for (const side of [-1, 1]) {
        const line = offsetLine(rail.points, side * 1.8);
        wall(H, side > 0 ? [...line].reverse() : line, (p) => top(p) + 0.25, under, STEEL, SURF.steel);
      }
      strip(H, rail.points, 3.6, under, STEEL, [1.8, 0, 0, SURF.steel], [], true);
      // a bent (two columns and a cross beam) every ~15 m
      const cum = cumulative(rail.points);
      const total = cum[cum.length - 1];
      for (let s = 4; s < total; s += 15) {
        let i = 1;
        while (i < cum.length - 1 && cum[i] < s) i++;
        const f = (s - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
        const a = rail.points[i - 1];
        const b = rail.points[i];
        const p: Vec2 = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
        const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
        const nx = -Math.sin(ang);
        const ny = Math.cos(ang);
        for (const side of [-1, 1]) {
          const q: Vec2 = [p[0] + nx * side * 1.5, p[1] + ny * side * 1.5];
          const g = ground(q);
          columns.push(new THREE.Matrix4().makeRotationY(ang).scale(new THREE.Vector3(0.45, under(p) - g, 0.45)).setPosition(q[0], g, -q[1]));
        }
        beams.push(new THREE.Matrix4().makeRotationY(ang).scale(new THREE.Vector3(0.6, 0.6, 3.9)).setPosition(p[0], under(p) - 0.6, -p[1]));
      }
    } else if (rail.kind === 'tram') {
      strip(S, rail.points, 2.4, (p) => ground(p) + lift + 0.145, TRAM, [1.2, 0, 0, SURF.tram]);
    } else {
      strip(S, rail.points, 3.4, (p) => ground(p) + lift + 0.15, BALLAST, [1.7, 0, 0, SURF.ballast]);
    }
  }
  return { geom: S.empty ? null : S.geometry(), elevated: H.empty ? null : H.geometry(), columns, beams };
}

/**
 * Water edges: a shallow-water band just inside the shore (v = metres from the edge, for the shore shader) and a
 * stone edging on the bank. Edges on the world box (where the sea was clipped) are not shores.
 */
export function shoreGeometry(a: Area, y: number, E: number, groundY: (p: Vec2) => number): { band: THREE.BufferGeometry | null; edge: THREE.BufferGeometry | null } {
  const B = new Soup();
  const K = new Soup();
  const shoreCol = new THREE.Color(0xffffff);
  const onBox = (p: Vec2) => a.sea && (Math.abs(Math.abs(p[0]) - E) < 1 || Math.abs(Math.abs(p[1]) - E) < 1);
  const rings = [a.polygon, ...(a.holes ?? [])];
  rings.forEach((ring, k) => {
    if (ring.length < 3) return;
    // walk each ring with the water on its left
    const ccw = signedArea(ring) > 0;
    let loop = (k === 0) === ccw ? ring : [...ring].reverse();
    // start a closed shore mid-edge, so the strip's unmitred ends lie on a straight edge
    if (!loop.some(onBox)) {
      const a = loop[loop.length - 1];
      const m: Vec2 = [(a[0] + loop[0][0]) / 2, (a[1] + loop[0][1]) / 2];
      loop = [m, ...loop];
    }
    // split into runs of real shore
    let run: Vec2[] = [];
    const flush = () => {
      if (run.length >= 2) {
        strip(B, run, 12, () => y + 0.01, shoreCol, [6, 0, 0, 0]); // the land half is transparent
        const bank = offsetLine(run, -0.4);
        strip(K, bank, 0.8, (p) => Math.max(y, groundY(p)) + 0.09, STONE, [0.4, 0, 0, SURF.stone]);
        wall(K, [...run].reverse(), (p) => Math.max(y, groundY(p)) + 0.09, () => y - 0.2, STONE, SURF.stone);
      }
      run = [];
    };
    for (let i = 0; i <= loop.length; i++) {
      const p = loop[i % loop.length];
      const q = loop[(i + 1) % loop.length];
      if (onBox(p) && onBox(q)) {
        run.push(p);
        flush();
        continue;
      }
      run.push(p);
    }
    flush();
  });
  return { band: B.empty ? null : B.geometry(), edge: K.empty ? null : K.geometry() };
}

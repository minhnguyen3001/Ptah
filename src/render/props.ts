import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Road, Vec2 } from '../geo/types';

/** Street furniture on the sidewalk: hydrants and bins at the kerb, benches at the building edge. */
export type PropKind = 'bench' | 'bin' | 'hydrant';
/** angle is a rotation about y; the model's front (+z) faces the road, like the street lamps. */
export interface Prop { kind: PropKind; x: number; y: number; angle: number }

/** Distance from the road's centreline to each prop, beyond the half width. Pedestrians walk at 1.4, lamps stand at 1.75. */
const OFFSET: Record<PropKind, number> = { hydrant: 0.5, bin: 0.55, bench: 2.0 };
const STEP = 9; // metres between candidate spots on each side
const CHANCE = { hydrant: 0.03, bin: 0.05, bench: 0.04 }; // per candidate, so about one prop every 75 m of each side

/** Small deterministic hash of a string and a number into [0, 1). */
function hash(s: string, n: number): number {
  let h = 2166136261 ^ n;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/**
 * Where the props of one street go. Nothing within a junction's sidewalk gap (plus a margin) and nothing near a lamp:
 * lamps stand every 38 m from 19 m along the street, alternating sides (engine.ts).
 */
export function propsAlong(road: Road, hw: number, junctionWalk: (node: string) => number): Prop[] {
  const pts = road.points;
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const len = cum[cum.length - 1];
  const zones: [number, number][] = [];
  road.nodes.forEach((n, i) => {
    const walk = junctionWalk(n);
    if (walk > 0) zones.push([cum[i] - walk - 3, cum[i] + walk + 3]);
  });
  const out: Prop[] = [];
  let seg = 1;
  for (let d = STEP; d < len - STEP; d += STEP) {
    if (zones.some(([a, b]) => d > a && d < b)) continue;
    const lampGap = Math.abs(((d - 19) % 38 + 38) % 38);
    if (Math.min(lampGap, 38 - lampGap) < 3) continue;
    while (seg < pts.length - 1 && cum[seg] < d) seg++;
    const [a, b] = [pts[seg - 1], pts[seg]];
    const sl = cum[seg] - cum[seg - 1] || 1;
    const t = (d - cum[seg - 1]) / sl;
    const dir: Vec2 = [(b[0] - a[0]) / sl, (b[1] - a[1]) / sl];
    for (const side of [-1, 1]) {
      const r = hash(road.id, Math.round(d) * 2 + (side > 0 ? 1 : 0));
      const kind: PropKind | undefined = r < CHANCE.hydrant ? 'hydrant' : r < CHANCE.hydrant + CHANCE.bin ? 'bin' : r < CHANCE.hydrant + CHANCE.bin + CHANCE.bench ? 'bench' : undefined;
      if (!kind) continue;
      const off = hw + OFFSET[kind];
      const nx = dir[1] * side; // from the centreline towards this sidewalk
      const ny = -dir[0] * side;
      out.push({ kind, x: a[0] + (b[0] - a[0]) * t + nx * off, y: a[1] + (b[1] - a[1]) * t + ny * off, angle: Math.atan2(-nx, ny) });
    }
  }
  return out;
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.toNonIndexed();
  g.dispose();
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const col = new Float32Array(n.attributes.position.count * 3);
  for (let i = 0; i < col.length; i += 3) col.set([c.r, c.g, c.b], i);
  n.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return n;
}
const box = (w: number, h: number, l: number, x: number, y: number, z: number, hex: number) => tint(new THREE.BoxGeometry(w, h, l).translate(x, y, z), hex);
const cyl = (r0: number, r1: number, h: number, y: number, hex: number, seg = 8) => tint(new THREE.CylinderGeometry(r0, r1, h, seg).translate(0, y + h / 2, 0), hex);

/** Merged, vertex-coloured models, origin on the ground, front (+z) facing the road. Shared by every chunk; never disposed. */
export function propGeometry(kind: PropKind): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] =
    kind === 'bench'
      ? [
          box(1.6, 0.06, 0.45, 0, 0.45, 0.02, 0x8a5a33), // seat
          box(1.6, 0.42, 0.05, 0, 0.78, -0.2, 0x8a5a33), // back
          ...[-0.7, 0.7].map((x) => box(0.06, 0.45, 0.42, x, 0.225, 0, 0x30343a)),
        ]
      : kind === 'bin'
        ? [cyl(0.24, 0.21, 0.88, 0, 0x2f4a3a), cyl(0.27, 0.27, 0.08, 0.88, 0x55595e), cyl(0.04, 0.04, 0.1, 0.96, 0x2a2d31, 5)]
        : [cyl(0.12, 0.13, 0.5, 0, 0xc02a22), cyl(0.15, 0.15, 0.07, 0.5, 0xc02a22), cyl(0.06, 0.1, 0.1, 0.57, 0xa8231c), box(0.34, 0.09, 0.09, 0, 0.32, 0, 0xb8bcc0)];
  const g = mergeGeometries(parts)!;
  parts.forEach((p) => p.dispose());
  return g;
}

export const PROP_KINDS: PropKind[] = ['bench', 'bin', 'hydrant'];

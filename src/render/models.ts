import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { AgentKind } from '../sim/simulation';

/**
 * Detailed procedural agent models for the near level of detail (origin at ground, facing +z, +x = left side).
 * Every part carries the same attributes so one model merges into one instanced draw:
 *   color   base colour (linear)
 *   aMat    x colour group (0 fixed, 1 instance colour, 2 trousers/jacket, 3 hair, 4 skin), y roughness, z metalness,
 *           w light (0 none, 1 headlight, 2 tail light, 3 sign, 4 flashing beacon)
 *   aSwing  x swing amplitude (radians, sign = phase), y pivot height: walking limbs, animated in the vertex shader
 *   uv      only used by the soft contact-shadow quad (geometry group 1)
 */
export type ModelKey = 'pedestrian' | 'bicycle' | 'motorcycle' | 'hatchback' | 'sedan' | 'suv' | 'taxi' | 'van' | 'truck' | 'bus' | 'emergency' | 'police' | 'fire' | 'garbage';

/** Which detailed models each agent kind can show; the variant is fixed per agent id. */
export const NEAR_MODELS: Record<AgentKind, ModelKey[]> = {
  pedestrian: ['pedestrian'], bicycle: ['bicycle'], motorcycle: ['motorcycle'], car: ['hatchback', 'sedan', 'suv', 'sedan'],
  taxi: ['taxi'], truck: ['van', 'truck', 'van', 'truck', 'garbage'], bus: ['bus'], emergency: ['emergency', 'police', 'fire'], // 'emergency' is the ambulance
};

/** Stable small hash of an agent id in [0, 1). */
export function idHash(id: number): number {
  return (Math.imul(id | 0, 2654435761) >>> 0) / 4294967296;
}

export function variantIndex(kind: AgentKind, id: number): number {
  return Math.floor(idHash(id) * NEAR_MODELS[kind].length);
}

interface Mat { g?: number; r?: number; m?: number; e?: number; swing?: number; pivot?: number; uv?: boolean }
const PAINT: Mat = { g: 1, r: 0.28, m: 0.35 };
const GLASS: Mat = { r: 0.06, m: 0.6 };
const TYRE: Mat = { r: 0.92 };
const CHROME: Mat = { r: 0.25, m: 0.9 };
const PLASTIC: Mat = { r: 0.7 };
const C = { glass: 0x16202a, tyre: 0x161616, hub: 0xb9bec4, plastic: 0x23262a, head: 0xf4f1e2, tail: 0xc0141a, plate: 0xe9e7de, amber: 0xffb020 };

function part(geo: THREE.BufferGeometry, hex: number, mat: Mat = {}): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.clearGroups();
  const keepUv = mat.uv ? g.attributes.uv : undefined;
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
  const n = g.attributes.position.count;
  const c = new THREE.Color(hex);
  const col = new Float32Array(n * 3);
  const m = new Float32Array(n * 4);
  const s = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    col.set([c.r, c.g, c.b], i * 3);
    m.set([mat.g ?? 0, mat.r ?? 0.6, mat.m ?? 0, mat.e ?? 0], i * 4);
    s.set([mat.swing ?? 0, mat.pivot ?? 0], i * 2);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aMat', new THREE.BufferAttribute(m, 4));
  g.setAttribute('aSwing', new THREE.BufferAttribute(s, 2));
  // parts without their own uvs sample the opaque centre of a texture (tree trunks under the leaf texture)
  g.setAttribute('uv', keepUv ?? new THREE.BufferAttribute(new Float32Array(n * 2).fill(0.5), 2));
  return g;
}

/** Body paint: the instance colour by default, or a fixed livery colour (police, fire, refuse trucks). */
const paintOf = (body?: number) => (g: THREE.BufferGeometry) => (body === undefined ? part(g, 0xffffff, PAINT) : part(g, body, { ...PAINT, g: 0 }));

const box = (w: number, h: number, l: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, l).translate(x, y, z);

/** A side profile (z forward, y up) extruded across the width, with rounded edges. */
function side(pts: [number, number][], width: number, bevel = 0.06): THREE.BufferGeometry {
  const shape = new THREE.Shape(pts.map(([z, y]) => new THREE.Vector2(z, y)));
  const depth = Math.max(0.01, width - 2 * bevel);
  const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: 2, curveSegments: 4 });
  return g.translate(0, 0, -depth / 2).rotateY(-Math.PI / 2);
}

/** Bottom edge with a wheel arch cut around each wheel (z positions), ordered rear to front. */
function sill(zs: number[], r: number, yb: number, z0: number, z1: number): [number, number][] {
  const ra = r + 0.07;
  const out: [number, number][] = [[z0, yb]];
  for (const cz of [...zs].sort((a, b) => a - b)) {
    out.push([cz - ra, yb]);
    for (let i = 0; i <= 6; i++) {
      const a = Math.PI - (Math.PI * i) / 6;
      out.push([cz + ra * Math.cos(a), r + ra * Math.sin(a)]);
    }
    out.push([cz + ra, yb]);
  }
  out.push([z1, yb]);
  return out;
}

function wheels(zs: number[], halfTrack: number, r: number, w: number, segs = 12): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = [];
  for (const z of zs)
    for (const sx of [-1, 1]) {
      out.push(part(new THREE.CylinderGeometry(r, r, w, segs).rotateZ(Math.PI / 2).translate(sx * halfTrack, r, z), C.tyre, TYRE));
      out.push(part(new THREE.CylinderGeometry(r * 0.62, r * 0.62, w + 0.03, 8).rotateZ(Math.PI / 2).translate(sx * halfTrack, r, z), C.hub, CHROME));
    }
  return out;
}

/** Soft contact shadow under the model (rendered by a second, transparent material). */
function contactShadow(w: number, l: number): THREE.BufferGeometry {
  const p = part(new THREE.PlaneGeometry(w, l).rotateX(-Math.PI / 2).translate(0, 0.03, 0), 0x000000);
  const pos = p.attributes.position;
  const uv = p.attributes.uv;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / w + 0.5, pos.getZ(i) / l + 0.5);
  return p;
}

/** Headlight spill on the road ahead (geometry group 2, additive, only visible after dark). */
function beam(w: number, z0: number, len = 10): THREE.BufferGeometry {
  const p = part(new THREE.PlaneGeometry(w, len).rotateX(-Math.PI / 2).translate(0, 0.04, z0 + len / 2), 0xffffff);
  const pos = p.attributes.position;
  const uv = p.attributes.uv;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / w + 0.5, (pos.getZ(i) - z0) / len);
  return p;
}

function finish(body: THREE.BufferGeometry[], shadowW: number, shadowL: number, lights?: THREE.BufferGeometry): THREE.BufferGeometry {
  const solid = mergeGeometries(body)!;
  const g = mergeGeometries(lights ? [solid, contactShadow(shadowW, shadowL), lights] : [solid, contactShadow(shadowW, shadowL)], true)!;
  for (const b of body) b.dispose();
  solid.dispose();
  return g;
}

interface CarSpec { L: number; W: number; wb: number; r: number; yb: number; nose: number; belt: number; tail: number; hood: number; deck: number; rf: number; rr: number; roof: number }
const CARS: Record<'hatchback' | 'sedan' | 'suv', CarSpec> = {
  sedan: { L: 4.6, W: 1.82, wb: 2.7, r: 0.32, yb: 0.3, nose: 0.68, belt: 0.92, tail: 0.92, hood: 1.0, deck: -1.42, rf: 0.18, rr: -0.92, roof: 1.42 },
  hatchback: { L: 3.95, W: 1.74, wb: 2.45, r: 0.3, yb: 0.28, nose: 0.66, belt: 0.9, tail: 0.95, hood: 0.92, deck: -1.85, rf: 0.08, rr: -1.62, roof: 1.47 },
  suv: { L: 4.7, W: 1.9, wb: 2.8, r: 0.38, yb: 0.4, nose: 0.92, belt: 1.12, tail: 1.1, hood: 1.18, deck: -2.18, rf: 0.42, rr: -2.02, roof: 1.76 },
};

function car(s: CarSpec, extra: THREE.BufferGeometry[] = [], body?: number): THREE.BufferGeometry {
  const paint = paintOf(body);
  const hl = s.L / 2;
  const zw = [s.wb / 2, -s.wb / 2];
  const lower: [number, number][] = [
    ...sill(zw, s.r, s.yb, -hl + 0.12, hl - 0.12),
    [hl, s.yb + 0.14], [hl, s.nose], [hl - 0.12, s.nose + 0.06], [hl - 0.45, s.nose + (s.belt - s.nose) * 0.75], [s.hood, s.belt],
    [s.deck, s.belt], [-hl + 0.3, s.tail + 0.02], [-hl + 0.04, s.tail - 0.06], [-hl, s.tail - 0.14], [-hl, s.yb + 0.14],
  ];
  // glass sits just outside the cabin on the screens and just outside its flanks, below a painted roof rim
  const yt = s.roof - 0.08;
  const fz = s.hood + ((s.rf - s.hood) * (yt - s.belt)) / (s.roof - s.belt);
  const rz = s.deck + ((s.rr - s.deck) * (yt - s.belt)) / (s.roof - s.belt);
  const parts = [
    paint(side(lower, s.W, 0.08)),
    paint(side([[s.deck, s.belt - 0.06], [s.hood, s.belt - 0.06], [s.hood, s.belt], [s.rf, s.roof], [s.rr, s.roof], [s.deck, s.belt]], s.W - 0.2, 0.07)),
    part(side([[s.deck - 0.03, s.belt + 0.02], [s.hood + 0.03, s.belt + 0.02], [fz + 0.03, yt], [rz - 0.03, yt]], s.W - 0.17, 0), C.glass, GLASS),
    paint(box(s.W - 0.15, yt - s.belt, 0.1, 0, (yt + s.belt) / 2, (s.rf + s.rr) / 2 + 0.05)), // B pillar
    part(box(s.W * 0.46, 0.15, 0.05, 0, s.nose - 0.2, hl), C.plastic, PLASTIC), // grille
    part(box(s.W - 0.04, 0.17, 0.12, 0, s.yb + 0.1, hl - 0.03), C.plastic, PLASTIC), // bumpers
    part(box(s.W - 0.04, 0.17, 0.12, 0, s.yb + 0.1, -hl + 0.03), C.plastic, PLASTIC),
    part(box(0.48, 0.11, 0.02, 0, s.yb + 0.28, hl + 0.005), C.plate, PLASTIC),
    part(box(0.48, 0.11, 0.02, 0, s.yb + 0.3, -hl - 0.005), C.plate, PLASTIC),
    ...[-1, 1].flatMap((sx) => [
      part(box(0.34, 0.1, 0.06, sx * (s.W / 2 - 0.24), s.nose - 0.07, hl - 0.01), C.head, { r: 0.1, m: 0.2, e: 1 }),
      part(box(0.3, 0.12, 0.06, sx * (s.W / 2 - 0.2), s.tail - 0.22, -hl + 0.01), C.tail, { r: 0.2, e: 2 }),
      paint(box(0.18, 0.11, 0.08, sx * (s.W / 2 + 0.05), s.belt + 0.08, s.hood - 0.12)), // mirrors
    ]),
    ...wheels(zw, s.W / 2 - 0.13, s.r, 0.24),
    ...extra,
  ];
  return finish(parts, s.W + 0.5, s.L + 0.6, beam(s.W * 2.4, hl - 0.2));
}

/** One-box van / ambulance: tall body, short sloped nose. */
function van(L: number, W: number, H: number, extra: THREE.BufferGeometry[] = [], body?: number): THREE.BufferGeometry {
  const paint = paintOf(body);
  const hl = L / 2;
  const r = 0.34;
  const zw = [hl - 0.85, -hl + 0.95];
  const belt = 1.05;
  const prof: [number, number][] = [
    ...sill(zw, r, 0.32, -hl + 0.1, hl - 0.1),
    [hl, 0.46], [hl, 0.92], [hl - 0.35, belt], [hl - 0.95, H - 0.08], [hl - 1.1, H], [-hl + 0.08, H], [-hl, H - 0.1], [-hl, 0.46],
  ];
  return finish([
    paint(side(prof, W, 0.09)),
    // cab glass: windscreen + front side windows (cargo area stays blank)
    part(side([[hl - 1.75, belt + 0.06], [hl - 0.33, belt + 0.06], [hl - 0.9, H - 0.14], [hl - 1.75, H - 0.14]], W + 0.02, 0), C.glass, GLASS),
    part(box(W * 0.5, 0.2, 0.05, 0, 0.75, hl), C.plastic, PLASTIC),
    part(box(W - 0.02, 0.2, 0.12, 0, 0.42, hl - 0.02), C.plastic, PLASTIC),
    part(box(W - 0.02, 0.2, 0.12, 0, 0.42, -hl + 0.02), C.plastic, PLASTIC),
    part(box(0.04, H - 0.75, 0.03, 0, (H + 0.55) / 2, -hl - 0.005), C.plastic, PLASTIC), // rear door seam
    ...[-1, 1].flatMap((sx) => [
      part(box(0.32, 0.13, 0.06, sx * (W / 2 - 0.24), 0.95, hl - 0.03), C.head, { r: 0.1, m: 0.2, e: 1 }),
      part(box(0.14, 0.34, 0.06, sx * (W / 2 - 0.12), 0.95, -hl + 0.01), C.tail, { r: 0.2, e: 2 }),
      part(box(0.08, 0.24, 0.16, sx * (W / 2 + 0.07), belt + 0.25, hl - 1.0), C.plastic, PLASTIC),
    ]),
    ...wheels(zw, W / 2 - 0.15, r, 0.26),
    ...extra,
  ], W + 0.5, L + 0.6, beam(W * 2.4, hl - 0.2));
}

/** Cab-over truck. Defaults: instance-coloured cab and band, white box. Options give a fixed livery. */
function truck(o: { cab?: number; box?: number; band?: number; extra?: THREE.BufferGeometry[] } = {}): THREE.BufferGeometry {
  const paint = paintOf(o.cab);
  // cab over engine at the front, white box body behind (old model footprint: z -4.2 .. 4.25)
  const W = 2.4;
  const cab: [number, number][] = [[2.2, 0.75], [4.25, 0.75], [4.25, 2.5], [4.05, 2.95], [2.2, 2.95]];
  const zw = [3.35, -1.9, -3.1];
  return finish([
    paint(side(cab, W, 0.1)),
    part(side([[2.6, 1.75], [4.29, 1.75], [4.29, 2.5], [4.1, 2.82], [2.6, 2.82]], W + 0.02, 0), C.glass, GLASS),
    part(box(W + 0.04, 0.3, 0.06, 0, 1.55, 4.26), C.plastic, PLASTIC),
    part(side([[-4.2, 0.95], [2.05, 0.95], [2.05, 3.6], [-4.2, 3.6]], 2.5, 0.05), o.box ?? 0xeeeeea, { r: 0.55, m: 0.05 }),
    o.band === undefined ? paint(box(2.52, 0.28, 6.1, 0, 3.25, -1.07)) : part(box(2.52, 0.28, 6.1, 0, 3.25, -1.07), o.band, { r: 0.5 }), // livery band
    part(box(1.9, 0.35, 8.2, 0, 0.75, 0), C.plastic, PLASTIC), // chassis
    part(box(W, 0.3, 0.15, 0, 0.62, 4.25), C.plastic, PLASTIC),
    ...[-1, 1].flatMap((sx) => [
      part(box(0.34, 0.16, 0.06, sx * (W / 2 - 0.3), 1.05, 4.28), C.head, { r: 0.1, e: 1 }),
      part(box(0.22, 0.14, 0.06, sx * 1.0, 1.0, -4.23), C.tail, { r: 0.2, e: 2 }),
      part(box(0.07, 0.35, 0.2, sx * (W / 2 + 0.12), 2.3, 3.9), C.plastic, PLASTIC),
    ]),
    ...wheels(zw, 1.0, 0.5, 0.38),
    ...(o.extra ?? []),
  ], 3.0, 9.2, beam(5.5, 4.1, 12));
}

function bus(): THREE.BufferGeometry {
  const W = 2.55;
  const H = 3.05;
  const zw = [4.0, -3.6];
  const prof: [number, number][] = [...sill(zw, 0.5, 0.36, -5.95, 5.95), [6, 0.5], [6, 2.75], [5.85, H], [-5.9, H], [-6, 2.9], [-6, 0.5]];
  const parts = [
    part(side(prof, W, 0.1), 0xffffff, PAINT),
    part(box(W + 0.02, 1.15, 10.9, 0, 1.95, -0.35), C.glass, GLASS), // window band
    part(box(2.34, 1.9, 0.06, 0, 1.8, 6.0), C.glass, GLASS), // windscreen
    part(box(1.9, 0.26, 0.05, 0, 2.86, 6.02), C.amber, { r: 0.3, e: 3 }), // destination sign
    part(box(W - 0.06, 0.24, 0.14, 0, 0.42, 5.97), C.plastic, PLASTIC),
    part(box(W - 0.06, 0.24, 0.14, 0, 0.42, -5.97), C.plastic, PLASTIC),
    part(box(1.4, 0.32, 2.6, 0, H + 0.14, -1.2), 0xc8ccd0, { r: 0.5, m: 0.2 }), // roof AC unit
    ...[4.8, 0.3].map((z) => part(box(0.04, 2.1, 1.2, -W / 2 - 0.005, 1.4, z), C.glass, GLASS)), // doors, kerb side
    ...[-1, 1].flatMap((sx) => [
      part(box(0.36, 0.16, 0.06, sx * (W / 2 - 0.32), 0.8, 6.0), C.head, { r: 0.1, e: 1 }),
      part(box(0.18, 0.4, 0.06, sx * (W / 2 - 0.15), 1.0, -6.0), C.tail, { r: 0.2, e: 2 }),
    ]),
    ...wheels(zw, W / 2 - 0.2, 0.5, 0.34),
  ];
  for (let z = -5.2; z < 5.3; z += 1.45) parts.push(part(box(W + 0.05, 1.15, 0.12, 0, 1.95, z), 0xffffff, PAINT)); // window pillars
  return finish(parts, W + 0.5, 12.6, beam(5.8, 5.8, 12));
}

// People: legs swing from the hip, arms from the shoulder, in opposite phase.
const LEG = 0.42;
const ARM = 0.5;
function person(seated = false): THREE.BufferGeometry[] {
  const skin = { g: 4, r: 0.75 };
  const cloth = { g: 1, r: 0.85 };
  const legs = { g: 2, r: 0.85 };
  const out: THREE.BufferGeometry[] = [];
  if (!seated) {
    for (const sx of [-1, 1]) {
      const sw = { swing: sx * LEG, pivot: 0.9 };
      out.push(part(new THREE.CylinderGeometry(0.075, 0.058, 0.84, 6).translate(sx * 0.095, 0.5, 0), 0, { ...legs, ...sw }));
      out.push(part(box(0.1, 0.08, 0.25, sx * 0.095, 0.04, 0.04), 0x24211f, { r: 0.6, ...sw }));
    }
    out.push(part(box(0.32, 0.16, 0.2, 0, 0.92, 0), 0, legs));
  }
  out.push(part(new THREE.CylinderGeometry(0.19, 0.15, 0.56, 8).scale(1, 1, 0.62).translate(0, 1.22, 0), 0xffffff, cloth));
  for (const sx of [-1, 1]) {
    const sw = seated ? {} : { swing: -sx * ARM, pivot: 1.45 };
    // seated riders reach forward to the handlebar
    const reach = (g: THREE.BufferGeometry) => (seated ? g.translate(0, -1.45, 0).rotateX(-1.15).translate(0, 1.45, 0) : g);
    out.push(part(reach(new THREE.CylinderGeometry(0.055, 0.042, 0.6, 5).translate(sx * 0.215, 1.18, 0)), 0xffffff, { ...cloth, ...sw }));
    out.push(part(reach(new THREE.SphereGeometry(0.075, 6, 4).scale(1, 0.8, 1).translate(sx * 0.19, 1.47, 0)), 0xffffff, { ...cloth, ...sw }));
    out.push(part(reach(new THREE.SphereGeometry(0.048, 5, 3).translate(sx * 0.215, 0.86, 0.01)), 0, { ...skin, ...sw }));
  }
  out.push(part(new THREE.CylinderGeometry(0.05, 0.055, 0.1, 5).translate(0, 1.54, 0), 0, skin));
  out.push(part(new THREE.SphereGeometry(0.11, 8, 6).scale(0.9, 1.1, 1).translate(0, 1.66, 0), 0, skin));
  out.push(part(new THREE.SphereGeometry(0.118, 8, 4, 0, Math.PI * 2, 0, Math.PI * 0.55).scale(0.92, 1.08, 1.05).translate(0, 1.675, -0.012), 0, { g: 3, r: 0.9 }));
  return out;
}

function pedestrian(): THREE.BufferGeometry {
  return finish(person(), 0.9, 0.9);
}

function bicycle(): THREE.BufferGeometry {
  const frame = { g: 1, r: 0.35, m: 0.5 };
  const tube = (a: [number, number], b: [number, number], t = 0.045) => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return part(new THREE.BoxGeometry(t, t, len).rotateX(-Math.atan2(b[1] - a[1], b[0] - a[0])).translate(0, (a[1] + b[1]) / 2, (a[0] + b[0]) / 2), 0xffffff, frame);
  };
  const out: THREE.BufferGeometry[] = [];
  for (const z of [0.55, -0.55]) {
    out.push(part(new THREE.TorusGeometry(0.31, 0.03, 4, 16).rotateY(Math.PI / 2).translate(0, 0.34, z), C.tyre, TYRE));
    out.push(part(new THREE.CylinderGeometry(0.05, 0.05, 0.08, 6).rotateZ(Math.PI / 2).translate(0, 0.34, z), C.hub, CHROME));
  }
  out.push(tube([-0.55, 0.34], [-0.1, 0.4]), tube([-0.1, 0.4], [0.4, 0.82]), tube([-0.1, 0.4], [-0.2, 0.9]), tube([-0.2, 0.86], [0.4, 0.82]), tube([0.55, 0.34], [0.42, 0.98]), tube([-0.55, 0.34], [-0.2, 0.86]));
  out.push(part(box(0.5, 0.035, 0.035, 0, 1.0, 0.4), C.plastic, PLASTIC)); // handlebar
  out.push(part(box(0.12, 0.05, 0.24, 0, 0.94, -0.22), C.plastic, PLASTIC)); // saddle
  // rider: seated, leaning forward, hands on the bar, legs down to the pedals (legs pedal with the swing)
  const rider = person(true).map((g) => g.rotateX(0.32).translate(0, 0.09, -0.52));
  out.push(...rider);
  for (const sx of [-1, 1]) {
    out.push(part(new THREE.CylinderGeometry(0.07, 0.055, 0.74, 6).rotateX(-0.14).translate(sx * 0.11, 0.62, -0.15), 0, { g: 2, r: 0.85, swing: sx * 0.3, pivot: 0.98 }));
  }
  return finish(out, 0.8, 2.0);
}

function motorcycle(): THREE.BufferGeometry {
  const out: THREE.BufferGeometry[] = [];
  for (const z of [0.72, -0.68]) {
    out.push(part(new THREE.TorusGeometry(0.27, 0.075, 6, 16).rotateY(Math.PI / 2).translate(0, 0.33, z), C.tyre, TYRE));
    out.push(part(new THREE.CylinderGeometry(0.2, 0.2, 0.06, 10).rotateZ(Math.PI / 2).translate(0, 0.33, z), C.hub, CHROME));
  }
  out.push(part(side([[-0.35, 0.62], [0.25, 0.62], [0.5, 0.82], [0.32, 0.98], [-0.2, 0.92]], 0.34, 0.06), 0xffffff, PAINT)); // tank and cowl
  out.push(part(side([[-0.85, 0.82], [-0.2, 0.86], [-0.2, 0.96], [-0.75, 0.93]], 0.3, 0.05), 0x1c1c1c, { r: 0.6 })); // seat
  out.push(part(box(0.3, 0.32, 0.45, 0, 0.5, 0.05), 0x55585c, { r: 0.4, m: 0.7 })); // engine
  out.push(part(new THREE.CylinderGeometry(0.045, 0.05, 0.75, 6).rotateX(Math.PI / 2).translate(0.2, 0.36, -0.45), C.hub, CHROME)); // exhaust
  out.push(part(box(0.06, 0.6, 0.06, 0, 0.62, 0.62), C.hub, CHROME)); // fork
  out.push(part(box(0.6, 0.04, 0.04, 0, 1.08, 0.5), C.plastic, PLASTIC));
  out.push(part(box(0.16, 0.12, 0.06, 0, 0.92, 0.74), C.head, { r: 0.1, e: 1 }));
  out.push(part(box(0.14, 0.06, 0.05, 0, 0.88, -0.86), C.tail, { r: 0.2, e: 2 }));
  // rider in a jacket and a helmet the colour of the bike
  const rider = person(true).map((g) => g.rotateX(0.25).translate(0, 0.07, -0.68));
  out.push(...rider);
  out.push(part(new THREE.SphereGeometry(0.15, 8, 6).translate(0, 1.69, -0.27), 0xffffff, PAINT));
  for (const sx of [-1, 1]) out.push(part(new THREE.CylinderGeometry(0.075, 0.06, 0.64, 6).rotateX(-0.59).translate(sx * 0.19, 0.72, -0.28), 0, { g: 2, r: 0.85 }));
  return finish(out, 0.9, 2.3, beam(2.4, 0.8, 7));
}

/** Metro / tram car, 1 m long (scaled along z by the car length), so details are fractions of the length. */
export function trainGeometry(): THREE.BufferGeometry {
  const W = 2.9;
  const s = new THREE.Shape();
  s.moveTo(-W / 2, 0.5);
  s.lineTo(W / 2, 0.5);
  s.lineTo(W / 2, 3.25);
  s.absarc(W / 2 - 0.45, 3.25, 0.45, 0, Math.PI / 2, false);
  s.lineTo(-W / 2 + 0.45, 3.7);
  s.absarc(-W / 2 + 0.45, 3.25, 0.45, Math.PI / 2, Math.PI, false);
  s.lineTo(-W / 2, 0.5);
  const body = new THREE.ExtrudeGeometry(s, { depth: 0.98, bevelEnabled: false, curveSegments: 3 }).translate(0, 0, -0.49);
  const parts = [
    part(body, 0xffffff, { g: 1, r: 0.3, m: 0.45 }),
    part(box(W + 0.03, 1.0, 0.9, 0, 2.35, 0), C.glass, GLASS),
    part(box(W - 0.4, 0.3, 0.98, 0, 0.35, 0), C.plastic, PLASTIC),
    part(box(1.2, 0.2, 0.5, 0, 3.78, 0), 0x8a8f96, { r: 0.6, m: 0.5 }),
    part(box(W + 0.02, 0.12, 0.98, 0, 1.45, 0), 0xd9dde2, { r: 0.4, m: 0.4 }),
  ];
  for (const z of [-0.3, 0.3]) parts.push(part(box(W + 0.05, 2.3, 0.075, 0, 1.75, z), 0x3a4048, { r: 0.4, m: 0.5 })); // doors
  for (const z of [-0.45, -0.15, 0.15, 0.45]) parts.push(part(box(W + 0.04, 1.0, 0.018, 0, 2.35, z), 0xffffff, { g: 1, r: 0.3, m: 0.45 })); // pillars
  const g = mergeGeometries(parts)!;
  parts.forEach((p) => p.dispose());
  return g;
}

export function nearGeometry(key: ModelKey): THREE.BufferGeometry {
  switch (key) {
    case 'pedestrian': return pedestrian();
    case 'bicycle': return bicycle();
    case 'motorcycle': return motorcycle();
    case 'hatchback': case 'sedan': case 'suv': return car(CARS[key]);
    case 'taxi': {
      const s = CARS.sedan;
      return car(s, [part(box(0.7, 0.2, 0.3, 0, s.roof + 0.12, (s.rf + s.rr) / 2), 0xfff4c8, { r: 0.4, e: 3 })]);
    }
    case 'van': return van(5.2, 1.98, 2.25);
    case 'emergency': return van(5.6, 2.08, 2.5, [
      part(box(2.1, 0.26, 3.6, 0, 1.25, -0.9), 0xd8342c, { r: 0.4 }), // stripe
      ...[-1, 1].map((sx) => part(box(0.62, 0.16, 0.3, sx * 0.34, 2.58, 1.6), sx > 0 ? 0xff2020 : 0x2060ff, { r: 0.2, e: 4 })),
    ], 0xf6f6f2);
    case 'truck': return truck();
    case 'police': {
      const s = CARS.sedan, mid = (s.rf + s.rr) / 2, W = s.W;
      return car(s, [
        part(box(W + 0.03, 0.3, 2.3, 0, 0.66, -0.1), 0x1d3f8a, { r: 0.4 }), // door stripe
        part(box(0.95, 0.07, 0.3, 0, s.roof + 0.03, mid), C.plastic, PLASTIC), // light bar base
        part(box(0.42, 0.09, 0.26, -0.24, s.roof + 0.1, mid), 0xff2020, { r: 0.2, e: 4 }),
        part(box(0.42, 0.09, 0.26, 0.24, s.roof + 0.1, mid), 0x2060ff, { r: 0.2, e: 4 }),
      ], 0xf2f2f0);
    }
    case 'fire': return truck({
      cab: 0xc4221d, box: 0xc4221d, band: 0xf2f2f0,
      extra: [
        ...[-1, 1].map((sx) => part(box(0.09, 0.12, 6.2, sx * 0.36, 3.74, -1.1), 0xb8bcc0, { r: 0.4, m: 0.7 })), // ladder rails
        ...Array.from({ length: 11 }, (_, i) => part(box(0.8, 0.05, 0.06, 0, 3.75, -4.0 + i * 0.58), 0xb8bcc0, { r: 0.4, m: 0.7 })), // rungs
        part(box(0.5, 0.12, 0.3, -0.55, 3.0, 3.3), 0xff2020, { r: 0.2, e: 4 }),
        part(box(0.5, 0.12, 0.3, 0.55, 3.0, 3.3), 0xffffff, { r: 0.2, e: 4 }),
      ],
    });
    case 'garbage': return truck({
      cab: 0x2f6f45, box: 0x3c8a55, band: 0x2a2f33,
      extra: [
        part(box(2.3, 0.9, 0.7, 0, 1.45, -3.9), 0x4a4f55, { r: 0.6, m: 0.3 }), // rear hopper
        part(box(0.3, 0.14, 0.2, 0, 3.02, 3.3), C.amber, { r: 0.3, e: 4 }),
      ],
    });
    case 'bus': return bus();
  }
}

/** Deterministic displacement along the normal, keyed by position so shared corners stay welded. */
function lumpy(g: THREE.BufferGeometry, amount: number, seed: number): THREE.BufferGeometry {
  const p = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const h = Math.sin(Math.round(v.x * 100) * 12.9898 + Math.round(v.y * 100) * 78.233 + Math.round(v.z * 100) * 37.719 + seed) * 43758.5453;
    v.multiplyScalar(1 + (h - Math.floor(h) - 0.5) * amount);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

/**
 * Near-camera trees (same size as the cheap far ones): a trunk with branches and a canopy of lumpy leaf clusters.
 * Canopy parts take the instance green; the leaf texture is alpha-tested so edges read as foliage.
 */
export function treeGeometry(kind: 'leafy' | 'conifer'): THREE.BufferGeometry {
  const bark = { r: 0.95 };
  const leaf = { g: 1, r: 0.85, uv: true };
  const out: THREE.BufferGeometry[] = [];
  if (kind === 'leafy') {
    out.push(part(new THREE.CylinderGeometry(0.1, 0.19, 3.4, 7).translate(0, 1.7, 0), 0x75675a, bark));
    for (let i = 0; i < 3; i++) out.push(part(new THREE.CylinderGeometry(0.04, 0.09, 1.7, 5).translate(0, 0.85, 0).rotateZ(0.65).rotateY(i * 2.1).translate(0, 2.5, 0), 0x75675a, bark));
    out.push(part(lumpy(new THREE.IcosahedronGeometry(1.75, 0), 0.2, 7).translate(0, 4.3, 0), 0x7c8c74, { g: 1, r: 0.95 })); // dense core
    const blobs: [number, number, number, number][] = [[0, 4.5, 0, 2.0], [1.0, 4.0, 0.5, 1.45], [-0.9, 4.1, -0.5, 1.5], [0.2, 5.5, -0.2, 1.45], [-0.5, 3.7, 1.0, 1.25], [0.6, 4.7, -1.1, 1.3], [-1.0, 5.0, 0.7, 1.2]];
    blobs.forEach(([x, y, z, r], i) => out.push(part(lumpy(new THREE.IcosahedronGeometry(r, 1), 0.28, i).translate(x, y, z), 0xffffff, leaf)));
  } else {
    out.push(part(new THREE.CylinderGeometry(0.12, 0.2, 2.2, 6).translate(0, 1.1, 0), 0x5a4232, bark));
    out.push(part(new THREE.ConeGeometry(1.2, 4.6, 7).translate(0, 3.9, 0), 0x7c8c74, { g: 1, r: 0.95 }));
    [[1.9, 2.2, 2.2], [1.6, 2.0, 3.3], [1.25, 1.8, 4.3], [0.85, 1.6, 5.2]].forEach(([r, h, y], i) =>
      out.push(part(lumpy(new THREE.ConeGeometry(r, h, 9, 2, true), 0.22, i).rotateY(i).translate(0, y, 0), 0xe6eee6, leaf)));
  }
  const g = mergeGeometries(out)!;
  out.forEach((p) => p.dispose());
  return g;
}

let leafTex: THREE.Texture | undefined;
/** Canvas leaf texture: pale leaves on transparency (tinted per tree), opaque in the middle for trunks. */
export function leafTexture(): THREE.Texture {
  if (leafTex) return leafTex;
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const x = c.getContext('2d')!;
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 1400; i++) {
    const v = 150 + Math.floor(rnd() * 105);
    x.fillStyle = `rgb(${v - 10 + Math.floor(rnd() * 20)},${v},${v - 25})`;
    x.beginPath();
    x.ellipse(rnd() * 256, rnd() * 256, 3 + rnd() * 5, 1.6 + rnd() * 2.2, rnd() * Math.PI, 0, Math.PI * 2);
    x.fill();
  }
  x.fillStyle = '#f2f2f2';
  x.fillRect(118, 118, 20, 20);
  leafTex = new THREE.CanvasTexture(c);
  leafTex.colorSpace = THREE.SRGBColorSpace;
  leafTex.wrapS = leafTex.wrapT = THREE.RepeatWrapping;
  leafTex.anisotropy = 4;
  return leafTex;
}

/** Street lamp with a curved arm (pole + arm, and the head as a separate glowing part); road is towards +z. */
export function lampGeometry(): { pole: THREE.BufferGeometry; head: THREE.BufferGeometry } {
  const arm = new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, 6.6, 0), new THREE.Vector3(0, 7.6, 0.15), new THREE.Vector3(0, 7.35, 1.75)), 8, 0.05, 5);
  const pole = mergeGeometries([
    new THREE.CylinderGeometry(0.075, 0.13, 6.7, 7).translate(0, 3.35, 0),
    new THREE.CylinderGeometry(0.2, 0.24, 0.55, 7).translate(0, 0.27, 0),
    arm,
  ])!;
  const head = new THREE.CylinderGeometry(0.16, 0.26, 0.16, 8).scale(1, 1, 1.8).translate(0, 7.28, 1.85);
  return { pole, head };
}

/** Traffic signal: dark housing with three hooded lenses facing oncoming traffic (-z); the lit lens is a separate part. */
export function signalHousingGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    box(0.36, 1.02, 0.26, 0, 4.9, 0),
    box(0.5, 1.2, 0.03, 0, 4.9, 0.14), // backplate
  ];
  for (const y of [5.22, 4.9, 4.58]) {
    parts.push(new THREE.CylinderGeometry(0.11, 0.11, 0.03, 10).rotateX(Math.PI / 2).translate(0, y, -0.135));
    parts.push(new THREE.CylinderGeometry(0.14, 0.14, 0.16, 10, 1, true, Math.PI / 2, Math.PI).rotateX(Math.PI / 2).translate(0, y + 0.01, -0.2)); // hood
  }
  const g = mergeGeometries(parts.map((p) => p.toNonIndexed()))!;
  parts.forEach((p) => p.dispose());
  return g;
}
export const SIGNAL_LENS_Y = { red: 0.32, yellow: 0, green: -0.32 } as const;
export function signalLensGeometry(): THREE.BufferGeometry {
  return new THREE.CylinderGeometry(0.115, 0.115, 0.04, 12).rotateX(Math.PI / 2).translate(0, 4.9, -0.15);
}

// Clothing, hair and skin tones per person come from a hash of their shirt (instance) colour, in linear RGB.
const PANTS = [0x2b2f3a, 0x3b4a6b, 0x50565f, 0x6b5a45, 0x1f1f22, 0x8a7b62, 0x2f4a3a];
const HAIR = [0x1a1410, 0x3b2a1e, 0x6a4a2e, 0xb08a55, 0x8c8c8c, 0x2a1d14, 0x4a3020];
const SKIN = [0xf1c7a5, 0xe0ac85, 0xc68e66, 0x9c6b4a, 0x6e4a33, 0xf5d5b8, 0xd9a27a];
const glslList = (name: string, hexes: number[]) => {
  const v = hexes.map((h) => {
    const c = new THREE.Color(h);
    return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`;
  });
  return `const vec3 ${name}[${v.length}] = vec3[${v.length}](${v.join(', ')});`;
};

/** Instance matrices of people and cyclists stretch their x axis by 1 + STRIDE_SCALE × pace (m/s), invisible but enough for the shader to read. */
export const STRIDE_SCALE = 1e-3;

/**
 * Material for detailed agents: per-vertex roughness/metalness, colour groups, lights that glow after dark,
 * and walking limbs swung in the vertex shader from the distance travelled along the heading (no CPU cost).
 */
export function makeAgentMaterial(u: { night: { value: number }; time: { value: number } }, envMap: THREE.Texture | null = null): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, envMap });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = u.night;
    shader.uniforms.uTime = u.time;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec4 aMat;
        attribute vec2 aSwing;
        varying vec4 vMat;
        ${glslList('PANTS', PANTS)}
        ${glslList('HAIR', HAIR)}
        ${glslList('SKIN', SKIN)}`)
      .replace('#include <color_vertex>', `
        vColor = color;
        vMat = vec4(aMat.yzw, sign(position.x));
        #ifdef USE_INSTANCING_COLOR
          vec3 ic = instanceColor.rgb;
          float hs = fract(sin(dot(ic, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
          int gi = int(aMat.x + 0.5);
          if (gi == 1) vColor *= ic;
          else if (gi == 2) vColor = PANTS[int(hs * 7.0)];
          else if (gi == 3) vColor = HAIR[int(fract(hs * 7.13) * 7.0)];
          else if (gi == 4) vColor = SKIN[int(fract(hs * 3.71) * 7.0)];
        #endif`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          if (aSwing.x != 0.0) {
            // stride phase = metres travelled along the heading (one stride ~1.4 m); the swing fades out as the
            // agent stops (pace is encoded in the length of the x axis, see STRIDE_SCALE)
            float ph = dot(instanceMatrix[3].xyz, instanceMatrix[2].xyz) * 4.5;
            float pace = (length(instanceMatrix[0].xyz) - 1.0) / ${STRIDE_SCALE.toExponential()};
            float a = aSwing.x * sin(ph) * clamp(pace / 0.8, 0.0, 1.0);
            float c = cos(a), s = sin(a);
            float y = transformed.y - aSwing.y;
            transformed.yz = vec2(y * c - transformed.z * s + aSwing.y, y * s + transformed.z * c);
          }
        #endif`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;\nuniform float uTime;\nvarying vec4 vMat;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vMat.x;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vMat.y;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        if (vMat.z > 0.5) {
          float k = vMat.z < 1.5 ? 0.12 + 2.6 * uNight
            : vMat.z < 2.5 ? 0.08 + 1.8 * uNight
            : vMat.z < 3.5 ? 0.35 + 1.2 * uNight
            : step(0.5, fract(uTime * 2.2 + vMat.w * 0.25)) * 3.0;
          totalEmissiveRadiance += diffuseColor.rgb * k;
        }`);
  };
  return mat;
}

let beamTex: THREE.Texture | undefined;
/** Warm additive fan of headlight on the road; the caller sets opacity from darkness. */
export function makeBeamMaterial(): THREE.MeshBasicMaterial {
  if (!beamTex) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const x = c.getContext('2d')!;
    x.fillStyle = '#000';
    x.fillRect(0, 0, 64, 64);
    x.translate(32, 64);
    x.scale(0.8, 1.6);
    const g = x.createRadialGradient(0, 0, 2, 0, 0, 40);
    g.addColorStop(0, 'rgb(230,230,230)');
    g.addColorStop(0.35, 'rgb(115,115,115)');
    g.addColorStop(1, 'rgb(0,0,0)');
    x.fillStyle = g;
    x.fillRect(-60, -60, 120, 60);
    beamTex = new THREE.CanvasTexture(c);
  }
  return new THREE.MeshBasicMaterial({ color: 0xfff0d0, alphaMap: beamTex, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6 });
}

let shadowTex: THREE.Texture | undefined;
/** Soft dark blob under detailed agents, so they sit on the road instead of floating. */
export function makeContactShadowMaterial(): THREE.MeshBasicMaterial {
  if (!shadowTex) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const x = c.getContext('2d')!;
    x.fillStyle = '#000';
    x.fillRect(0, 0, 64, 64);
    const g = x.createRadialGradient(32, 32, 4, 32, 32, 32);
    g.addColorStop(0, 'rgb(255,255,255)');
    g.addColorStop(0.55, 'rgb(191,191,191)');
    g.addColorStop(1, 'rgb(0,0,0)');
    x.fillStyle = g;
    x.fillRect(0, 0, 64, 64);
    shadowTex = new THREE.CanvasTexture(c);
  }
  return new THREE.MeshBasicMaterial({ color: 0x000000, alphaMap: shadowTex, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
}

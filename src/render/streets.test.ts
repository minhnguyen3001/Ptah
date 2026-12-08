import { describe, expect, it } from 'vitest';
import type { Area, Road, Vec2 } from '../geo/types';
import { cumulative, juncAt, junctions, railGeometry, roadEvents, shoreGeometry, Soup, strip, streetGeometry, wall } from './streets';
import * as THREE from 'three';

const road = (id: string, nodes: string[], points: Vec2[], kind: Road['kind'] = 'secondary', lanes = 2): Road => ({ id, nodes, points, kind, lanes, oneway: false, maxspeedKmh: 50, origin: 'real' });

describe('junctions', () => {
  // a crossroads at the origin: one street runs through it, two others end there; a footway crosses mid-block
  const ew = road('ew', ['w', 'o', 'e'], [[-100, 0], [0, 0], [100, 0]]);
  const n = road('n', ['o', 'n1'], [[0, 0], [0, 100]], 'residential');
  const s = road('s', ['s1', 'o'], [[0, -100], [0, 0]], 'tertiary', 4);
  const mid = road('mid', ['m', 'x', 'e'], [[50, 0], [80, 0], [100, 0]]);
  const foot = road('f', ['x', 'fx'], [[80, 0], [80, 20]], 'footway', 1);

  it('marks a 4-leg junction with major legs for crosswalks, gap = widest half width', () => {
    const js = junctions([ew, n, s], []);
    const o = js.get('o')!;
    expect(o.code).toBe(2);
    expect(o.gap).toBeCloseTo(6.4); // the 4-lane street is 12.8 m wide
    expect(o.walk).toBeCloseTo(6.4 + 3.5);
    expect(js.has('w')).toBe(false); // dead ends are not junctions
  });

  it('marks a junction of minor streets only by its signal', () => {
    const a = road('a', ['p', 'q', 'r'], [[0, 0], [10, 0], [20, 0]], 'residential');
    const b = road('b', ['q', 't'], [[10, 0], [10, 10]], 'residential');
    expect(junctions([a, b], []).get('q')!.code).toBe(1);
    expect(junctions([a, b], ['q']).get('q')!.code).toBe(2);
  });

  it('finds mid-block crossings where a footway meets a street, and corners where a street turns', () => {
    const js = junctions([mid, foot], []);
    expect(js.get('x')).toEqual({ gap: 0, code: 3, walk: 0 });
    const bendA = road('ba', ['a', 'c'], [[0, 0], [10, 0]]);
    const bendB = road('bb', ['c', 'd'], [[10, 0], [10, 10]]);
    const straightB = road('sb', ['c', 'd'], [[10, 0], [20, 0]]);
    expect(junctions([bendA, bendB], []).get('c')!.walk).toBeGreaterThan(0);
    expect(junctions([bendA, straightB], []).has('c')).toBe(false); // a way split on a straight street is no junction
  });

  it('puts junction events at the node distance along each street', () => {
    const js = junctions([ew, n, s], []);
    const ev = roadEvents(ew, cumulative(ew.points), js);
    expect(ev).toEqual([{ u: 100, gap: js.get('o')!.gap, code: 2 }]);
  });
});

describe('juncAt', () => {
  const ev = [{ u: 0, gap: 5, code: 2 }, { u: 100, gap: 4, code: 1 }];
  it('measures from the junction edges behind and ahead', () => {
    expect(juncAt(ev, 50, 40)).toEqual([35, 56, 2, 1]);
  });
  it('is negative inside the junction box', () => {
    expect(juncAt(ev, 2, 2)[0]).toBeLessThan(0);
  });
  it('reports nothing where there is no junction', () => {
    expect(juncAt([], 10, 10)).toEqual([1e4, 1e4, 0, 0]);
  });
});

describe('strip and wall', () => {
  it('maps u along and v across the strip', () => {
    const S = new Soup();
    strip(S, [[0, 0], [10, 0]], 4, () => 0, new THREE.Color(), [2, 1, 0, 0]);
    const g = S.geometry();
    const uv = g.getAttribute('aUV');
    const pos = g.getAttribute('position');
    expect(pos.count).toBe(6);
    for (let i = 0; i < uv.count; i++) {
      expect(uv.getX(i)).toBeCloseTo(pos.getX(i)); // u = metres along (the line runs east from 0)
      expect(uv.getY(i)).toBeCloseTo(-pos.getZ(i)); // v = metres left of travel (north)
    }
  });

  it('winds walls to match their normal (facing right of travel)', () => {
    const S = new Soup();
    wall(S, [[0, 0], [10, 0]], () => 1, () => 0, new THREE.Color(), 2);
    const p = S.pos;
    const a = new THREE.Vector3(p[0], p[1], p[2]);
    const b = new THREE.Vector3(p[3], p[4], p[5]);
    const c = new THREE.Vector3(p[6], p[7], p[8]);
    const n = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
    expect(n.toArray().map((x) => Math.round(x))).toEqual(S.nrm.slice(0, 3).map((x) => Math.round(x)));
    expect(S.nrm.slice(0, 3)).toEqual([0, 0, 1]); // travelling east, right is south (+z in three.js)
  });
});

describe('streetGeometry', () => {
  const ctx = { y: () => () => 0, ground: () => 0, js: new Map(), region: 'us' };
  it('gives every piece the same attributes so a chunk can merge them', () => {
    const r = { ...road('a', ['p', 'q'], [[0, 0], [50, 0]]), bikeLane: true, bridge: true };
    const s = streetGeometry(r, ctx);
    const names = (g: THREE.BufferGeometry | null) => Object.keys(g!.attributes).sort();
    expect(names(s.geom)).toEqual(names(s.deco));
    expect(names(s.geom)).toContain('aJunc');
  });

  it('puts piers under high bridge decks only', () => {
    const r = { ...road('a', ['p', 'q'], [[0, 0], [100, 0]]), bridge: true };
    expect(streetGeometry(r, ctx).piers.length).toBe(0);
    const high = streetGeometry(r, { ...ctx, y: () => () => 12 });
    expect(high.piers.length).toBe(4);
  });
});

describe('railGeometry', () => {
  it('builds column bents every 15 m under elevated track', () => {
    const r = railGeometry([{ id: 'l', nodes: [], points: [[0, 0], [60, 0]], kind: 'subway', elevated: true, tunnel: false }], () => 0, 0);
    expect(r.beams.length).toBe(4);
    expect(r.columns.length).toBe(8);
    expect(r.elevated).not.toBeNull();
    expect(r.geom).toBeNull(); // nothing on the ground
  });
  it('skips tunnels', () => {
    expect(railGeometry([{ id: 't', nodes: [], points: [[0, 0], [60, 0]], kind: 'subway', elevated: false, tunnel: true }], () => 0, 0).geom).toBeNull();
  });
});

describe('shoreGeometry', () => {
  it('draws no bank where the sea was clipped at the world box', () => {
    const E = 100;
    const sea: Area = { id: 's', kind: 'water', sea: true, polygon: [[-E, -E], [E, -E], [E, E], [-E, E]] };
    const { band, edge } = shoreGeometry(sea, 0, E, () => 0);
    expect(band).toBeNull();
    expect(edge).toBeNull();
    const lake: Area = { id: 'l', kind: 'water', polygon: [[-10, -10], [10, -10], [10, 10], [-10, 10]] };
    expect(shoreGeometry(lake, 0, E, () => 0).band).not.toBeNull();
  });

  it('puts the shallows inside the water (on the left of the shore walk)', () => {
    const lake: Area = { id: 'l', kind: 'water', polygon: [[-10, -10], [10, -10], [10, 10], [-10, 10]] };
    const band = shoreGeometry(lake, 0, 1000, () => 0).band!;
    const pos = band.getAttribute('position');
    const uv = band.getAttribute('aUV');
    let inside = 0;
    for (let i = 0; i < pos.count; i++) {
      // v > 0 (the visible half) is water: inside the square, by as much as v
      if (uv.getY(i) <= 0) continue;
      inside++;
      const fromEdge = 10 - Math.max(Math.abs(pos.getX(i)), Math.abs(pos.getZ(i)));
      expect(fromEdge).toBeCloseTo(uv.getY(i), 3);
    }
    expect(inside).toBeGreaterThan(0);
  });
});

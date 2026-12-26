import { describe, expect, it } from 'vitest';
import type { Road } from '../geo/types';
import { propGeometry, propsAlong, PROP_KINDS } from './props';

const road = (id: string, points: [number, number][], nodes = points.map((_, i) => `${id}-n${i}`)): Road =>
  ({ id, nodes, points, kind: 'residential', lanes: 2, oneway: false, maxspeedKmh: 30, origin: 'real' }) as Road;

describe('street props', () => {
  const long = road('a', [[0, 0], [400, 0]]);
  const none = () => 0;

  it('are placed deterministically on both sidewalks, beyond the carriageway', () => {
    const p = propsAlong(long, 3.2, none);
    expect(p.length).toBeGreaterThan(4);
    expect(propsAlong(long, 3.2, none)).toEqual(p);
    expect(new Set(p.map((q) => Math.sign(q.y)))).toEqual(new Set([-1, 1]));
    for (const q of p) expect(Math.abs(q.y)).toBeGreaterThan(3.2 + 0.4);
    expect(new Set(p.map((q) => q.kind)).size).toBeGreaterThan(1);
  });

  it('face the road', () => {
    for (const q of propsAlong(long, 3.2, none)) {
      // the model's front (+z) maps to (sin a, -cos a) in map coordinates: it must point back at the centreline
      const toRoad = Math.sign(-q.y);
      expect(Math.sign(-Math.cos(q.angle))).toBe(toRoad);
    }
  });

  it('keep clear of junction gaps and street lamps', () => {
    const junction = (n: string) => (n === 'a-n1' ? 20 : 0);
    const r = road('a', [[0, 0], [200, 0], [400, 0]]);
    for (const q of propsAlong(r, 3.2, junction)) expect(Math.abs(q.x - 200)).toBeGreaterThan(20 + 3);
    for (const q of propsAlong(long, 3.2, none)) {
      const m = (((q.x - 19) % 38) + 38) % 38;
      expect(Math.min(m, 38 - m)).toBeGreaterThanOrEqual(3);
    }
  });

  it('skip streets too short to hold any', () => {
    expect(propsAlong(road('s', [[0, 0], [15, 0]]), 3.2, none)).toEqual([]);
  });

  it('models are small, coloured, stand on the ground and stay cheap', () => {
    for (const k of PROP_KINDS) {
      const g = propGeometry(k);
      expect(g.getAttribute('color')).toBeTruthy();
      expect(g.getAttribute('normal')).toBeTruthy();
      expect(g.getAttribute('position').count / 3).toBeLessThan(200);
      g.computeBoundingBox();
      expect(g.boundingBox!.min.y).toBeGreaterThanOrEqual(-0.001);
      expect(g.boundingBox!.max.y).toBeLessThan(1.2);
    }
  });
});

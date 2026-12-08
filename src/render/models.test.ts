import { describe, expect, it } from 'vitest';
import { AGENT_KINDS } from '../sim/simulation';
import { NEAR_MODELS, nearGeometry, trainGeometry, variantIndex, type ModelKey } from './models';

const keys = [...new Set(Object.values(NEAR_MODELS).flat())] as ModelKey[];

describe('detailed agent models', () => {
  it('every agent kind has at least one model and a stable variant in range', () => {
    for (const k of AGENT_KINDS) {
      expect(NEAR_MODELS[k].length).toBeGreaterThan(0);
      for (let id = 0; id < 200; id++) {
        const v = variantIndex(k, id);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThan(NEAR_MODELS[k].length);
        expect(variantIndex(k, id)).toBe(v);
      }
    }
    // cars spread over all body styles
    const seen = new Set(Array.from({ length: 400 }, (_, id) => NEAR_MODELS.car[variantIndex('car', id)]));
    expect(seen).toEqual(new Set(['hatchback', 'sedan', 'suv']));
  });

  it('models merge into one body group plus a two-triangle contact shadow, within the triangle budget', () => {
    for (const key of keys) {
      const g = nearGeometry(key);
      for (const a of ['position', 'normal', 'color', 'aMat', 'aSwing', 'uv']) expect(g.getAttribute(a), `${key} ${a}`).toBeTruthy();
      expect(g.groups.length).toBe(2);
      expect(g.groups[1].count).toBe(6);
      const tris = g.getAttribute('position').count / 3;
      expect(tris, key).toBeGreaterThan(60);
      expect(tris, key).toBeLessThan(2200); // up to ~1500 near agents on High
      g.computeBoundingBox();
      expect(g.boundingBox!.min.y).toBeGreaterThan(-0.03); // stands on the ground
    }
  });

  it('pedestrians swing legs and arms in opposite phase; vehicles are rigid', () => {
    const sw = nearGeometry('pedestrian').getAttribute('aSwing');
    const amps = new Set<number>();
    for (let i = 0; i < sw.count; i++) amps.add(Math.sign(sw.getX(i)));
    expect(amps).toEqual(new Set([-1, 0, 1]));
    const car = nearGeometry('sedan').getAttribute('aSwing');
    for (let i = 0; i < car.count; i++) expect(car.getX(i)).toBe(0);
  });

  it('train car is one metre long so the instance scale sets its length', () => {
    const g = trainGeometry();
    g.computeBoundingBox();
    expect(g.boundingBox!.max.z - g.boundingBox!.min.z).toBeLessThanOrEqual(1.0001);
  });
});

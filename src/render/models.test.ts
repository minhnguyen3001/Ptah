import { describe, expect, it } from 'vitest';
import { AGENT_KINDS } from '../sim/simulation';
import { NEAR_MODELS, nearGeometry, trainGeometry, treeGeometry, variantIndex, type ModelKey } from './models';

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

  it('emergency vehicles and refuse trucks are varied, with fixed liveries that ignore the instance colour', () => {
    expect(new Set(NEAR_MODELS.emergency)).toEqual(new Set(['emergency', 'police', 'fire']));
    expect(NEAR_MODELS.truck).toContain('garbage');
    for (const key of ['emergency', 'police', 'fire', 'garbage'] as const) {
      const m = nearGeometry(key).getAttribute('aMat'); // x = colour group: 1 takes the instance colour
      let instanceColoured = 0;
      for (let i = 0; i < m.count; i++) if (m.getX(i) === 1) instanceColoured++;
      // the garbage and fire cabs/bodies are fixed; only mirrors/etc. on them must not use the instance colour either
      expect(instanceColoured, key).toBe(0);
    }
  });

  it('models merge into one body group plus two-triangle shadow and headlight quads, within the triangle budget', () => {
    for (const key of keys) {
      const g = nearGeometry(key);
      for (const a of ['position', 'normal', 'color', 'aMat', 'aSwing', 'uv']) expect(g.getAttribute(a), `${key} ${a}`).toBeTruthy();
      // body, contact shadow, and for motor vehicles a headlight spill quad
      expect(g.groups.length).toBe(key === 'pedestrian' || key === 'bicycle' ? 2 : 3);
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

  it('detailed trees stay within budget and their lumpy canopies stay closed (no cracks between faces)', () => {
    for (const k of ['leafy', 'conifer'] as const) {
      const g = treeGeometry(k);
      const tris = g.getAttribute('position').count / 3;
      expect(tris, k).toBeLessThan(1400);
      // every canopy vertex position appears in more than one triangle: displacement is keyed by position
      const pos = g.getAttribute('position');
      const seen = new Map<string, number>();
      for (let i = 0; i < pos.count; i++) {
        const key = `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`;
        seen.set(key, (seen.get(key) ?? 0) + 1);
      }
      const lonely = [...seen.values()].filter((n) => n === 1).length;
      expect(lonely / seen.size).toBeLessThan(0.05);
    }
  });
});

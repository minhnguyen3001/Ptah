import { describe, expect, it } from 'vitest';
import { analyseBackground, skyBlend } from './sky';

describe('sky', () => {
  it('blends night → dusk → day with the sun, and uses the overcast sky in bad weather', () => {
    expect(skyBlend(0.8, false)).toMatchObject({ a: 'day', b: 'day' });
    expect(skyBlend(0.15, false)).toMatchObject({ a: 'dusk', b: 'day' });
    expect(skyBlend(-0.05, false)).toMatchObject({ a: 'night', b: 'dusk' });
    expect(skyBlend(-0.6, false)).toMatchObject({ a: 'night', b: 'night' });
    const noon = skyBlend(0.8, true);
    expect(noon).toMatchObject({ b: 'overcast', t: 1 });
    expect(skyBlend(0.02, true).gainB).toBeLessThan(noon.gainB);
    // continuous across the dusk/day switch
    expect(skyBlend(0.0401, false).t).toBeLessThan(0.01);
    expect(skyBlend(0.0399, false).t).toBeGreaterThan(0.99);
  });

  it('finds the sun and the horizon colour in a sky photo', () => {
    const w = 64;
    const h = 32;
    const px = new Uint8ClampedArray(w * h * 4).fill(100);
    const k = (5 * w + 48) * 4; // bright spot high in the sky
    px[k] = px[k + 1] = px[k + 2] = 255;
    const r = analyseBackground(px, w, h);
    expect(r.sunU).toBeCloseTo(48.5 / w, 5);
    expect(r.horizon.r).toBeCloseTo(r.horizon.g, 5);
    expect(r.horizon.r).toBeGreaterThan(0.1);
  });
});

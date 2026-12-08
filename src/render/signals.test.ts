import { describe, expect, it } from 'vitest';
import type { SignalHead } from '../sim/simulation';
import { armLength, armSide } from './signals';

const head = (side: 1 | -1): SignalHead => {
  // approach heading north (+y) into a junction at the origin; pole on the right (east) for right-hand traffic
  const off = 6 * side;
  return { x: off, y: -4, cx: 0, cy: 0, hw: 5, hx: 0, hy: 1, offset: 0, group: 0 };
};

describe('signals', () => {
  it('points the mast arm from the kerb towards the road centre', () => {
    expect(armSide(head(1))).toBe(1); // pole right of travel → arm reaches left (+x local)
    expect(armSide(head(-1))).toBe(-1); // left-hand traffic: pole on the left, arm mirrored
  });

  it('reaches over the approach lanes without crossing the whole street', () => {
    expect(armLength(1)).toBe(2.2);
    expect(armLength(5)).toBeCloseTo(4.3);
    expect(armLength(30)).toBe(8.5);
  });
});

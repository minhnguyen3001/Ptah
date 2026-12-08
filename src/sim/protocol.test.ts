import { describe, expect, it } from 'vitest';
import { continueFrom, interpolate, type AgentView } from './protocol';

const view = (id: number, x: number, y: number, hx: number, hy: number, v: number, kind: AgentView['kind'] = 'car'): AgentView =>
  ({ id, kind, x, y, hx, hy, under: false, v, fx: x, fy: y, fhx: hx, fhy: hy, tx: x, ty: y, thx: hx, thy: hy, pitch: 0, roll: 0, stride: v });

describe('frame interpolation', () => {
  it('places agents between the previous and the latest frame', () => {
    const prev = [view(1, 0, 0, 1, 0, 10), view(3, 5, 5, 0, 1, 1)];
    prev[0].x = 0.4; // where it happened to be drawn does not matter: frames are exact states
    const next = [view(1, 1, 0, 0, 1, 10), view(2, 9, 9, 1, 0, 0), view(3, 500, 5, 0, 1, 1)];
    continueFrom(next, prev, 0.1);
    interpolate(next, 0.5);
    expect(next[0].x).toBeCloseTo(0.5);
    expect(Math.hypot(next[0].hx, next[0].hy)).toBeCloseTo(1); // heading stays a unit vector mid-turn
    expect(next[0].hy).toBeGreaterThan(0);
    expect(next[1].x).toBe(9); // new agent: placed at once
    expect(next[2].x).toBe(500); // a jump is not dragged across the map
    interpolate(next, 1);
    expect([next[0].x, next[0].y]).toEqual([1, 0]);
  });

  it('pitches the body under braking and rolls it in turns', () => {
    const shown = [view(1, 0, 0, 1, 0, 10), view(2, 0, 0, 1, 0, 6, 'motorcycle')];
    const brake = [view(1, 1, 0, 1, 0, 9.5), view(2, 0.6, 0, 0.995, 0.0998, 6, 'motorcycle')];
    continueFrom(brake, shown, 0.1);
    expect(brake[0].pitch).toBeGreaterThan(0); // nose down
    expect(brake[1].roll).toBeLessThan(0); // leans into a left turn
    const car = [view(1, 0, 0, 1, 0, 10)];
    const turn = [view(1, 1, 0, 0.995, 0.0998, 10)];
    continueFrom(turn, car, 0.1);
    expect(turn[0].roll).toBeGreaterThan(0); // a car leans out of a left turn
    // a walker who stops at a crossing slows her stride to a stand over a fraction of a second
    const walk = [view(1, 0, 0, 1, 0, 1.4, 'pedestrian')];
    const stop = [view(1, 0.1, 0, 1, 0, 0, 'pedestrian')];
    continueFrom(stop, walk, 0.1);
    expect(stop[0].stride).toBeGreaterThan(0.5);
    expect(stop[0].stride).toBeLessThan(1.4);
  });
});

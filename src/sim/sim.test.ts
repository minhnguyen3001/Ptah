import { describe, expect, it } from 'vitest';
import { parseOverpass, classifyUse, parseHeight } from '../geo/osm';
import { makeProjection, signedArea } from '../geo/util';
import { parseCoordinates } from '../geo/geocode';
import { applyEdits, pushEdit, redo, undo, type History } from '../project/edits';
import { RoadGraph } from './graph';
import { DEMAND_PROFILES } from './demandProfiles';
import { profileFor } from './region';
import { cornerOf, demandAt, laneOf, pathsCross, safeSpeed, Simulation, simSignature, turnOf, turnSpeed, type Agent } from './simulation';
import type { LatLon } from '../geo/types';

const C: LatLon = { lat: 41.88, lon: -87.63 };
const M = 1 / 110574; // ~1 m in degrees latitude
const LON_M = 1 / (111320 * Math.cos((C.lat * Math.PI) / 180));

/** A 5x5 street grid (100 m blocks) with one building per block, built as raw Overpass JSON. */
function gridFixture(block = 100) {
  const elements: unknown[] = [];
  const node = (i: number, j: number) => i * 10 + j + 1;
  const ll = (i: number, j: number) => ({ lat: C.lat + (j - 2) * block * M, lon: C.lon + (i - 2) * block * LON_M });
  let wid = 1000;
  for (let i = 0; i < 5; i++) {
    const ids = [0, 1, 2, 3, 4].map((j) => node(i, j));
    elements.push({ type: 'way', id: wid++, nodes: ids, geometry: [0, 1, 2, 3, 4].map((j) => ll(i, j)), tags: { highway: i === 2 ? 'primary' : 'residential' } });
    const ids2 = [0, 1, 2, 3, 4].map((j) => node(j, i));
    elements.push({ type: 'way', id: wid++, nodes: ids2, geometry: [0, 1, 2, 3, 4].map((j) => ll(j, i)), tags: { highway: i === 2 ? 'secondary' : 'residential' } });
  }
  let nid = 5000;
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 4; j++) {
      const corners = [[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]].map(([a, b]) => ll(i + a, j + b));
      const ids = [nid, nid + 1, nid + 2, nid + 3];
      nid += 4;
      const use = (i + j) % 2 ? 'apartments' : 'office';
      elements.push({ type: 'way', id: wid++, nodes: [...ids, ids[0]], geometry: [...corners, corners[0]], tags: { building: use, 'building:levels': '6' } });
    }
  elements.push({ type: 'node', id: node(2, 2), tags: { highway: 'traffic_signals' } });
  return parseOverpass({ elements } as never, C, block * 3);
}

describe('geo', () => {
  it('projects round-trip within centimeters', () => {
    const p = makeProjection(C);
    const local = p.toLocal(C.lat + 0.005, C.lon - 0.004);
    const back = p.toLatLon(local);
    expect(back.lat).toBeCloseTo(C.lat + 0.005, 7);
    expect(back.lon).toBeCloseTo(C.lon - 0.004, 7);
  });

  it('parses coordinates in search', () => {
    expect(parseCoordinates('41.88, -87.63')?.lat).toBe(41.88);
    expect(parseCoordinates('Chicago')).toBeNull();
    expect(parseCoordinates('95, 10')).toBeNull();
  });

  it('labels heights by source and never invents an observed height', () => {
    expect(parseHeight({ building: 'yes', height: '42' }, 'unknown', 'a').source).toBe('osm-height');
    expect(parseHeight({ building: 'yes', 'building:levels': '10' }, 'unknown', 'a')).toEqual({ height: 33, source: 'osm-levels' });
    expect(parseHeight({ building: 'yes' }, 'unknown', 'a').source).toBe('estimated');
    expect(classifyUse({ building: 'yes', shop: 'bakery' }).use).toBe('commercial');
    expect(classifyUse({ building: 'yes' })).toEqual({ use: 'unknown', source: 'estimated' });
  });

  it('parses an Overpass response into buildings, roads and signals', () => {
    const w = gridFixture();
    expect(w.roads).toHaveLength(10);
    expect(w.buildings).toHaveLength(16);
    expect(w.signalNodes).toEqual(['n23']);
    expect(Math.abs(signedArea(w.buildings[0].footprint))).toBeGreaterThan(3000);
  });
});

describe('road graph', () => {
  it('routes across the grid and respects one-way streets', () => {
    const w = gridFixture();
    const g = RoadGraph.build(w.roads);
    const a = g.index.get('n1')!;
    const b = g.index.get('n45')!;
    const path = g.route(a, b, 'car')!;
    expect(path.length).toBeGreaterThanOrEqual(8);
    expect(g.edges[path[0]].from).toBe(a);
    expect(g.edges[path[path.length - 1]].to).toBe(b);

    const oneway = RoadGraph.build([{ ...w.roads[0], oneway: true }]);
    const s = oneway.index.get(w.roads[0].nodes[0])!;
    const t = oneway.index.get(w.roads[0].nodes[4])!;
    expect(oneway.route(s, t, 'car')).not.toBeNull();
    expect(oneway.route(t, s, 'car')).toBeNull();
    expect(oneway.route(t, s, 'walk')).not.toBeNull();
  });

  it('finds the nearest node', () => {
    const g = RoadGraph.build(gridFixture().roads);
    const n = g.nearestNode([3, -4], 'car');
    expect(g.nodes[n].id).toBe('n23');
  });
});

describe('scenario edits', () => {
  it('applies edits without mutating the base and supports undo/redo', () => {
    const base = gridFixture();
    const id = base.buildings[0].id;
    let h: History = { edits: [], redo: [] };
    h = pushEdit(h, { kind: 'setHeight', id, height: 120 });
    h = pushEdit(h, { kind: 'demolish', id: base.buildings[1].id });
    const proposed = applyEdits(base, h.edits);
    expect(proposed.buildings.find((b) => b.id === id)!.height).toBe(120);
    expect(proposed.buildings.find((b) => b.id === id)!.heightSource).toBe('user');
    expect(proposed.buildings).toHaveLength(15);
    expect(base.buildings).toHaveLength(16);
    h = undo(h);
    expect(applyEdits(base, h.edits).buildings).toHaveLength(16);
    h = redo(h);
    expect(h.edits).toHaveLength(2);
  });
});

describe('proposed roads join the network', () => {
  it('creates an intersection where a new road crosses a street, and a T-junction at its end', () => {
    const base = gridFixture();
    // Runs north–south between grid columns (x = -50), crossing every east–west street, ending on the y=200 street.
    const road = { id: 'u-r-1', nodes: ['u-n-1-a', 'u-n-1-b'], points: [[-50, -230], [-50, 200]] as [number, number][], kind: 'tertiary' as const, lanes: 2, oneway: false, maxspeedKmh: 40, origin: 'proposed' as const };
    const w = applyEdits(base, [{ kind: 'addRoad', road }]);
    const added = w.roads.find((r) => r.id === 'u-r-1')!;
    expect(added.points.length).toBe(2 + 4); // 4 crossings (y = -200..100); end on y=200 street is a T
    expect(added.nodes[added.nodes.length - 1]).toMatch(/^t-/);
    const g = RoadGraph.build(w.roads);
    const from = g.index.get('u-n-1-a')!;
    const to = g.index.get('n45')!;
    expect(g.route(from, to, 'car')).not.toBeNull();
    // base data untouched
    expect(base.roads.every((r) => !r.nodes.some((n) => n.startsWith('x-')))).toBe(true);
  });
});

describe('simulation', () => {
  it('has rush-hour peaks on weekdays and a midday peak on weekends', () => {
    expect(demandAt(8.2)).toBeGreaterThan(0.9);
    expect(demandAt(3)).toBeLessThan(0.2);
    expect(demandAt(8.2, 'weekend')).toBeLessThan(demandAt(14.5, 'weekend'));
    expect(demandAt(8.2, 'weekend')).toBeLessThan(demandAt(8.2));
    expect(demandAt(14.5, 'holiday')).toBeLessThan(demandAt(14.5, 'weekend'));
  });

  it('uses calibrated hourly shapes only near cities with counts', () => {
    for (const d of DEMAND_PROFILES) {
      for (const v of [d.weekday, d.weekend]) {
        expect(v).toHaveLength(24);
        expect(v.every((x) => x > 0 && x <= 1)).toBe(true);
      }
      expect(Math.max(...d.weekday, ...d.weekend)).toBe(1);
      expect(profileFor('us', d).demand).toBe(d);
    }
    expect(profileFor('us', C).demand).toBeUndefined(); // Chicago keeps the assumed curve
    const d = DEMAND_PROFILES[0];
    expect(demandAt(8.5, 'weekday', d)).toBeCloseTo(d.weekday[8]);
    expect(demandAt(0, 'weekend', d)).toBeCloseTo((d.weekend[23] + d.weekend[0]) / 2); // wraps at midnight
    expect(demandAt(8.5, 'holiday', d)).toBe(demandAt(8.5, 'holiday'));
  });

  it('scales demand for timeline projections', () => {
    const run = (scale: number) => {
      const sim = new Simulation(gridFixture(), profileFor('us'), 150, 5);
      sim.demandScale = scale;
      sim.step(60);
      return sim.agents.filter((a) => !a.bus).length;
    };
    expect(run(1.5)).toBeGreaterThan(run(1) * 1.2);
  });

  it('picks regional profiles and driving side', () => {
    expect(profileFor('vn').motorcycleFiltering).toBe(true);
    expect(profileFor('jp').driveSide).toBe('left');
    expect(profileFor('ph').driveSide).toBe('right');
    expect(profileFor('').id).toBe('default');
  });

  it('spawns origin-destination trips and moves agents along the network', () => {
    const w = gridFixture();
    const sim = new Simulation(w, profileFor('us'), 120, 7);
    expect(sim.totals.residents).toBeGreaterThan(100);
    expect(sim.totals.jobs).toBeGreaterThan(100);
    sim.step(0.1);
    expect(sim.agents.length).toBeGreaterThan(50);
    const before = new Map(sim.agents.map((a) => [a.id, [a.x, a.y]]));
    sim.step(5);
    const moved = sim.agents.filter((a) => {
      const p = before.get(a.id);
      return p && Math.hypot(a.x - p[0], a.y - p[1]) > 1;
    });
    expect(moved.length).toBeGreaterThan(10);
    for (const a of sim.agents) {
      expect(Math.abs(a.x)).toBeLessThan(400);
      expect(Math.abs(a.y)).toBeLessThan(400);
    }
    sim.step(600);
    expect(sim.stats().tripsCompleted).toBeGreaterThan(20);
  });

  it('rounds corners: leaves one lane and joins the next tangent to both', () => {
    // east along y=0 into a right turn heading south, 2 m right of each centreline
    const e1 = { dir: [1, 0] as [number, number], len: 50 };
    const e2 = { dir: [0, -1] as [number, number], len: 50 };
    const c = { r: 0, ax: 0, ay: 0, c1x: 0, c1y: 0, c2x: 0, c2y: 0, bx: 0, by: 0 };
    expect(cornerOf([0, 0], e1, 2, [50, 0], e2, 2, 8, c)).toBe(true);
    expect(c.r).toBe(8);
    expect([c.ax, c.ay]).toEqual([42, -2]); // 8 m before the node, in the lane
    expect([c.bx, c.by]).toEqual([48, -8]); // 8 m after it, in the next lane
    expect(c.c1y).toBe(-2); // handles along each lane: no kink where the curve meets it
    expect(c.c2x).toBe(48);
    // a sidewalk 10 m inside the turn meets its continuation 10 m before the node: the corner grows to reach it
    expect(cornerOf([0, 0], e1, 10, [50, 0], e2, 10, 2.5, c)).toBe(true);
    expect(c.r).toBe(11);
    expect(c.ax).toBeLessThan(c.bx);
    // no room on a 0.6 m stub
    expect(cornerOf([0, 0], e1, 2, [50, 0], { dir: [0, -1], len: 0.6 }, 2, 8, c)).toBe(false);
  });

  it('slows for turns and brakes early and gently for a stopped queue', () => {
    expect(turnSpeed({ dir: [1, 0] }, { dir: [1, 0] })).toBe(Infinity);
    const right = turnSpeed({ dir: [1, 0] }, { dir: [0, -1] });
    expect(right).toBeGreaterThan(4);
    expect(right).toBeCloseTo(6); // ~22 km/h round a street corner
    expect(turnSpeed({ dir: [1, 0] }, { dir: [-1, 0] })).toBe(2.5); // U-turn
    // following at the same speed keeps the 1.1 s headway it always had
    expect(safeSpeed(1.5 + 11 * 1.1, 11, 11, 3)).toBeCloseTo(11, 6);
    // 40 m from a stopped queue at 14 m/s: already slowing, but at no more than ~3 m/s² over the next second
    const v = safeSpeed(40, 0, 14, 3);
    expect(v).toBeLessThan(14);
    expect(v).toBeGreaterThan(10);
    // a car approaching a stop line at 14 m/s comes to rest without ever braking harder than ~4 m/s²
    let s = 0;
    let sp = 14;
    let worst = 0;
    for (let i = 0; i < 400 && sp > 0.01; i++) {
      const next = Math.min(sp + 2.5 * 0.1, safeSpeed(80 - s, 0, sp, 3));
      worst = Math.max(worst, (sp - next) / 0.1);
      sp = Math.max(0, next);
      s += sp * 0.1;
    }
    expect(s).toBeLessThan(80);
    expect(80 - s).toBeLessThan(3);
    expect(worst).toBeLessThan(4.5);
  });

  it('moves agents continuously: no sideways jumps, pivots at corners or dead stops', () => {
    const sim = new Simulation(gridFixture(), profileFor('us'), 150, 3);
    sim.step(0.1);
    for (let i = 0; i < 100; i++) sim.step(0.25); // let mid-trip spawns settle
    let prev = new Map(sim.agents.map((a) => [a.id, { x: a.x, y: a.y, hx: a.hx, hy: a.hy, path: a.path, pi: a.pi, v: a.v }]));
    let checked = 0;
    let deadStops = 0;
    for (let i = 0; i < 400; i++) {
      sim.step(0.1);
      for (const a of sim.agents) {
        const p = prev.get(a.id);
        if (!p) continue;
        const d = Math.hypot(a.x - p.x, a.y - p.y);
        if (p.path !== a.path && p.pi >= p.path.length - 1) continue; // trip begun on its last street: parking decided on arrival
        checked++;
        // never faster than its speed allows (a corner curve is shorter than the path, never longer)
        expect(d).toBeLessThan(Math.max(a.v, 3) * 0.1 * 1.6 + 0.05);
        // heading turns smoothly: a car at 14 m/s turning a 90° corner takes over half a second
        const turn = Math.acos(Math.max(-1, Math.min(1, a.hx * p.hx + a.hy * p.hy)));
        expect(turn).toBeLessThan(0.6);
        // vehicles brake; they do not stop dead from 18 km/h in a tenth of a second (they did whenever the car
        // ahead turned off into the next street)
        if (p.v > 5 && a.v < 0.5 && a.dwell <= 0) deadStops++;
      }
      prev = new Map(sim.agents.map((a) => [a.id, { x: a.x, y: a.y, hx: a.hx, hy: a.hy, path: a.path, pi: a.pi, v: a.v }]));
    }
    expect(checked).toBeGreaterThan(10000);
    expect(deadStops).toBeLessThanOrEqual(2); // (45 before; two cars merging into one street can still force one)
  });

  it('re-seeds traffic when the clock jumps to another hour', () => {
    const sim = new Simulation(gridFixture(), profileFor('us'), 300, 3);
    sim.jumpTo(8 * 3600);
    sim.step(20);
    const rush = sim.agents.filter((a) => !a.bus).length;
    sim.jumpTo(3 * 3600);
    expect(sim.time).toBe(3 * 3600);
    sim.step(1);
    expect(sim.agents.filter((a) => !a.bus).length).toBeLessThan(rush * 0.6);
  });

  it('warms up in bounded batches so no single tick stalls', () => {
    const sim = new Simulation(gridFixture(), profileFor('us'), 900, 2);
    const buses = sim.agents.length;
    sim.step(0.25);
    expect(sim.agents.length - buses).toBeLessThanOrEqual(60);
    sim.step(5);
    expect(sim.agents.length - buses).toBeGreaterThan(100);
  });

  it('exposes signal heads and per-road speed ratios', () => {
    const sim = new Simulation(gridFixture(), profileFor('us'), 150, 4);
    expect(sim.signalApproaches().length).toBeGreaterThanOrEqual(3);
    sim.step(30);
    const { ids, ratio } = sim.roadSpeeds();
    expect(ids.length).toBeGreaterThan(0);
    for (const r of ratio) expect(r).toBeGreaterThanOrEqual(0), expect(r).toBeLessThanOrEqual(1);
  });

  it('carries riders on user-drawn bus and metro lines', () => {
    const base = gridFixture();
    const world = applyEdits(base, [
      { kind: 'addLine', line: { id: 'u-l-bus', name: 'Bus A', mode: 'bus', stops: [[-200, -200], [0, -200], [200, -200], [200, 0], [200, 200]], color: 0xe5484d } },
      { kind: 'addLine', line: { id: 'u-l-metro', name: 'Metro B', mode: 'metro', stops: [[-200, 200], [0, 0], [200, -200]], color: 0x8e44ad } },
    ]);
    // Transit-heavy profile so plenty of trips consider the lines.
    const region = { ...profileFor('us'), modeShare: { car: 0.1, taxi: 0, motorcycle: 0, bicycle: 0, bus: 0.8, walk: 0.1 } };
    const sim = new Simulation(world, region, 200, 11);
    const lines = () => sim.stats().lines.filter((l) => !l.generated);
    expect(lines().map((l) => l.name)).toEqual(['Bus A', 'Metro B']);
    sim.step(1800);
    const [bus, metro] = lines();
    expect(bus.vehicles).toBeGreaterThan(0);
    expect(metro.vehicles).toBeGreaterThanOrEqual(2);
    expect(bus.boardings + metro.boardings).toBeGreaterThan(5);
    expect(sim.trainCars().some((c) => c.color === 0x8e44ad)).toBe(true);
  });

  it('changes lanes to pass slow traffic, without adding overlaps', () => {
    const w = gridFixture(150);
    for (const r of w.roads) if (r.kind === 'primary' || r.kind === 'secondary') r.lanes = 4; // two lanes each way
    const run = (lanesOn: boolean) => {
      const sim = new Simulation(w, profileFor('us'), 400, 9);
      if (!lanesOn) (sim as unknown as { changeLanes: () => void }).changeLanes = () => {};
      sim.jumpTo(8.2 * 3600);
      let worst = 0;
      for (let i = 0; i < 240; i++) {
        sim.step(0.5);
        const byLane = new Map<string, { s: number; len: number }[]>();
        for (const a of sim.agents) {
          if (a.kind === 'pedestrian' || a.kind === 'bicycle' || a.kind === 'motorcycle') continue;
          const k = `${a.path[a.pi]}:${laneOf(a, sim.graph.edges[a.path[a.pi]].lanes)}`;
          (byLane.get(k) ?? byLane.set(k, []).get(k)!).push(a);
        }
        for (const list of byLane.values()) {
          list.sort((x, y) => y.s - x.s);
          for (let j = 1; j < list.length; j++) worst = Math.max(worst, -(list[j - 1].s - list[j - 1].len - list[j].s));
        }
      }
      return { worst, changes: sim.laneChanges };
    };
    const on = run(true);
    const off = run(false);
    expect(on.changes).toBeGreaterThan(0);
    // vehicles merging from different streets can already overlap briefly; lane changes must not make it worse
    expect(on.worst).toBeLessThanOrEqual(off.worst + 1);
  });

  it('classifies turns and crossing paths for either driving side', () => {
    const N = { dir: [0, 1] as [number, number] }, S = { dir: [0, -1] as [number, number] };
    const E = { dir: [1, 0] as [number, number] }, W = { dir: [-1, 0] as [number, number] };
    expect([turnOf(N, W, 1), turnOf(N, E, 1), turnOf(N, N, 1), turnOf(N, S, 1)]).toEqual([0, 1, 2, 0]);
    expect([turnOf(N, W, -1), turnOf(N, E, -1)]).toEqual([1, 0]);
    // right-hand traffic: northbound left turn crosses southbound straight; opposing left turns pass each other
    expect(pathsCross(N, W, S, S, 1)).toBe(true);
    expect(pathsCross(N, W, S, E, 1)).toBe(false);
    expect(pathsCross(N, E, S, S, 1)).toBe(false);
    // left-hand traffic mirrors it: the right turn is the one across oncoming traffic
    expect(pathsCross(N, E, S, S, -1)).toBe(true);
    expect(pathsCross(N, W, S, S, -1)).toBe(false);
  });

  /** An empty simulation on the grid, with helpers to place vehicles on given node sequences (local metres). */
  function junctionSim(w = gridFixture()) {
    const sim = new Simulation(w, profileFor('us'), 0, 1);
    sim.agents = [];
    const g = sim.graph;
    const at = (x: number, y: number) => g.nearestNode([x, y], 'car');
    const put = (pts: [number, number][], s: number, v: number) => {
      const ns = pts.map(([x, y]) => at(x, y));
      const path = ns.slice(1).map((n, i) => g.nodes[ns[i]].out.find((k) => g.edges[k].to === n)!);
      const a = (sim as unknown as { newAgent: (k: string, p: string, path: number[]) => Agent }).newAgent('car', 'delivery', path);
      Object.assign(a, { s, v });
      sim.agents.push(a);
      return a;
    };
    return { sim, put };
  }

  it('a left turn yields to oncoming traffic at an unsignalled junction', () => {
    const { sim, put } = junctionSim();
    const turner = put([[-100, -200], [-100, -100], [-200, -100]], 88, 6); // northbound, turning left
    const oncoming = put([[-100, 0], [-100, -100], [-100, -200]], 80, 8); // southbound, straight on
    let turnerFirst = false;
    for (let i = 0; i < 80 && (turner.pi === 0 || oncoming.pi === 0); i++) {
      sim.step(0.25);
      if (turner.pi > 0 && oncoming.pi === 0) turnerFirst = true;
    }
    expect(turnerFirst).toBe(false);
    expect(turner.pi).toBe(1); // and then it goes
  });

  it('gives up yielding after a while so junctions cannot deadlock', () => {
    const { sim, put } = junctionSim();
    (sim as unknown as { mustYield: () => boolean }).mustYield = () => true;
    const a = put([[-100, -200], [-100, -100], [-200, -100]], 80, 5);
    sim.step(5);
    expect(a.pi).toBe(0); // held at the line
    sim.step(10);
    expect(a.pi).toBe(1);
  });

  it('does not jump a very short street onto a queued car', () => {
    // split the x=-100 street 1 m past the junction at y=-100, so a fast car can cross that stub in one tick
    for (let k = 0; k < 12; k++) {
      const w = gridFixture();
      const r = w.roads.find((r) => r.points.every((p) => Math.abs(p[0] + 100) < 1))!;
      const j = r.points.findIndex((p) => Math.abs(p[1] + 100) < 1);
      r.points.splice(j + 1, 0, [r.points[j][0], r.points[j][1] + 1]);
      r.nodes.splice(j + 1, 0, 'stub');
      r.maxspeedKmh = 60;
      const { sim, put } = junctionSim(w);
      const parked = put([[-100, -99], [-100, 0]], 4.8, 0);
      parked.dwell = 1e9;
      const a = put([[-100, -200], [-100, -100], [-100, -99], [-100, 0]], 40 + k * 0.37, 16);
      for (let i = 0; i < 40; i++) {
        sim.step(0.25);
        if (a.pi === 2) expect(a.s).toBeLessThanOrEqual(parked.s - parked.len + 0.01);
      }
    }
  });

  it('restarts for edits that change trips, not for notes', () => {
    const base = gridFixture();
    const sig = (w: typeof base) => simSignature(w, 'us');
    const b = base.buildings[0];
    expect(sig(applyEdits(base, [{ kind: 'setHeight', id: b.id, height: b.height + 30 }]))).not.toBe(sig(base));
    expect(sig(applyEdits(base, [{ kind: 'setUse', id: b.id, use: b.use === 'office' ? 'residential' : 'office' }]))).not.toBe(sig(base));
    expect(sig(applyEdits(base, [{ kind: 'demolish', id: b.id }]))).not.toBe(sig(base));
    expect(sig(applyEdits(base, [{ kind: 'addNote', note: { id: 'n', p: [0, 0], text: 'hi' } }]))).toBe(sig(base));
  });

  it('runs a line at the chosen headway and keeps trains apart', () => {
    const base = gridFixture(700);
    const stops: [number, number][] = [[-1400, -1400], [-700, -1400], [0, -1400], [700, -1400], [1400, -1400]];
    const line = (headwayMin?: number) => applyEdits(base, [{ kind: 'addLine', line: { id: 'a', name: 'A', mode: 'metro', stops, color: 1, headwayMin } }]);
    const vehicles = (w: ReturnType<typeof line>) => new Simulation(w, profileFor('us'), 50, 2).stats().lines.find((l) => l.id === 'a')!.vehicles;
    const frequent = applyEdits(line(), [{ kind: 'setLine', id: 'a', patch: { headwayMin: 2 } }]);
    expect(vehicles(frequent)).toBeGreaterThan(vehicles(line(15)));
    const sim = new Simulation(frequent, profileFor('us'), 50, 2);
    let closest = Infinity;
    for (let i = 0; i < 600; i++) {
      sim.step(1);
      const ms = (sim as unknown as { metros: { s: number; dir: number; dwell: number }[] }).metros;
      for (const a of ms) for (const b of ms) if (a !== b && a.dir === b.dir && a.dwell <= 0 && b.dwell <= 0) closest = Math.min(closest, Math.abs(a.s - b.s));
    }
    expect(closest).toBeGreaterThan(200);
  });

  it('riders transfer between two lines that meet', () => {
    const base = gridFixture(700); // a 2.8 km grid, so riding two lines beats walking
    // Line A runs along the south street west→east; line B runs up the east street. They meet in the SE corner.
    const world = applyEdits(base, [
      { kind: 'addLine', line: { id: 'a', name: 'A', mode: 'metro', stops: [[-1400, -1400], [-700, -1400], [0, -1400], [700, -1400], [1400, -1400]], color: 1 } },
      { kind: 'addLine', line: { id: 'b', name: 'B', mode: 'metro', stops: [[1400, -1400], [1400, -700], [1400, 0], [1400, 700], [1400, 1400]], color: 2 } },
    ]);
    const region = { ...profileFor('us'), modeShare: { car: 0, taxi: 0, motorcycle: 0, bicycle: 0, bus: 1, walk: 0.01 } };
    const sim = new Simulation(world, region, 250, 21);
    sim.step(3600);
    expect(sim.stats().transfers).toBeGreaterThan(0);
  });

  it('turns mapped rail with stations into a working line', () => {
    const w = gridFixture(300);
    w.rails = [{ id: 'r1', nodes: ['a', 'b', 'c'], points: [[-700, -650], [0, -650], [700, -650]], kind: 'subway', elevated: false, tunnel: true }];
    w.stations = [{ p: [-600, -640], name: 'West' }, { p: [0, -655], name: 'Central' }, { p: [600, -660], name: 'East' }];
    const sim = new Simulation(w, profileFor('us'), 100, 3);
    const line = sim.stats().lines.find((l) => l.id === 'osm-rail-0')!;
    expect(line.name).toBe('Subway: West – East');
    expect(line.vehicles).toBeGreaterThanOrEqual(2);
    expect(sim.trainCars().some((c) => c.level === 'under')).toBe(true);
    // without stations it stays a decorative shuttle
    const plain = new Simulation({ ...w, stations: [] }, profileFor('us'), 100, 3);
    expect(plain.stats().lines.some((l) => l.id === 'osm-rail-0')).toBe(false);
  });

  it('uses the official line colour and ref from OSM route relations', async () => {
    const { parseColour, slimElements } = await import('../geo/osm');
    expect(parseColour('#0098D4')).toBe(0x0098d4);
    expect(parseColour(' #f00 ')).toBe(0xff0000);
    expect(parseColour('Sienna')).toBe(0xa0522d);
    for (const bad of [undefined, '', 'constructor', 'red;blue', '#12345', '#ggg', '#fff;x', '0098D4']) expect(parseColour(bad)).toBeUndefined();
    const at = (x: number) => ({ lat: C.lat, lon: C.lon + x * M });
    const way = (id: number, a: number, b: number) => ({ type: 'way', id, nodes: [a, b], geometry: [at(a), at(b)], tags: { railway: 'subway' } });
    const route = (id: number, colour: string, ref: string, ways: number[]) => ({
      type: 'relation', id, tags: { type: 'route', route: 'subway', colour, ref, name: 'long name' },
      members: [...ways, 99].map((w) => ({ type: 'way', ref: w, role: '' })),
    });
    // way 1 is shared; way 2 belongs to the Brown line alone, so Brown wins the chain
    const elements = slimElements([way(1, -700, 0), way(2, 0, 700), route(5, '#f9461c', 'Orange', [1]), route(6, '#62361b', 'Brown', [1, 2]), route(7, 'bogus', 'X', [2])]);
    expect(elements.find((e) => e.id === 5)).toEqual({ type: 'relation', id: 5, tags: { type: 'route', route: 'subway', colour: '#f9461c', ref: 'Orange' }, members: [{ type: 'way', ref: 1 }] });
    const w = gridFixture(300);
    w.rails = parseOverpass({ elements }, C, 2000).rails;
    expect(w.rails[1].routes).toEqual([{ colour: 0x62361b, ref: 'Brown' }]);
    w.stations = [{ p: w.rails[0].points[0], name: 'West' }, { p: w.rails[1].points[1], name: 'East' }];
    const line = new Simulation(w, profileFor('us'), 100, 3).stats().lines.find((l) => l.id === 'osm-rail-0')!;
    expect(line.color).toBe(0x62361b);
    expect(line.name).toBe('Subway Brown: West – East');
  });

  it('bad weather slows traffic and moves trips off foot and bike', () => {
    const run = (weather: 'clear' | 'snow') => {
      const sim = new Simulation(gridFixture(600), profileFor('nl'), 300, 13);
      sim.weather = weather;
      sim.step(300);
      const st = sim.stats();
      return { walkBike: st.active.pedestrian + st.active.bicycle, speed: st.avgVehicleSpeedKmh };
    };
    const clear = run('clear');
    const snow = run('snow');
    expect(snow.walkBike).toBeLessThan(clear.walkBike);
    expect(snow.speed).toBeLessThan(clear.speed);
  });

  it('events draw crowds before they start and send them home after', () => {
    const sim = new Simulation(gridFixture(), profileFor('us'), 200, 4);
    sim.time = 18 * 3600;
    sim.setParams({ day: 'weekday', demandScale: 1, weather: 'clear', events: [{ id: 'e', p: [0, 0], start: 19 * 3600, attendance: 20000, name: 'Concert' }] });
    sim.step(600);
    const going = sim.agents.filter((a) => a.purpose === 'event' && a.to === 'Concert').length;
    expect(going).toBeGreaterThan(10);
    sim.time = 21.2 * 3600;
    sim.step(600);
    expect(sim.agents.some((a) => a.purpose === 'event' && a.from === 'Concert')).toBe(true);
  });

  it('taxis pick up passengers and drivers cruise for parking downtown', () => {
    const w = gridFixture(200);
    const sim = new Simulation(w, { ...profileFor('us'), modeShare: { car: 0.5, taxi: 0.5, motorcycle: 0, bicycle: 0, bus: 0, walk: 0 } }, 200, 6);
    let pickups = 0;
    let cruising = 0;
    for (let i = 0; i < 40; i++) {
      sim.step(15);
      pickups += sim.agents.filter((a) => a.purpose === 'to pickup').length;
      cruising += sim.stats().cruising;
    }
    expect(pickups).toBeGreaterThan(0);
    expect(cruising).toBeGreaterThan(0);
  });

  it('dispatches emergency vehicles from hospitals and civic buildings', () => {
    const w = gridFixture();
    w.buildings[0] = { ...w.buildings[0], use: 'health', name: 'General Hospital' };
    const sim = new Simulation(w, profileFor('us'), 300, 9);
    sim.step(10);
    const em = sim.agents.filter((a) => a.kind === 'emergency');
    expect(em.length).toBe(1);
    expect(em[0].from).toBe('General Hospital');
    expect(sim.stats().active.emergency).toBe(1);
  });

  it('stops cars at red lights', () => {
    const w = gridFixture();
    const sim = new Simulation(w, profileFor('us'), 10, 3);
    const g = sim.graph;
    const sig = g.index.get('n23')!;
    const inc = g.edges.filter((e) => e.to === sig && e.car);
    const t = [...Array(64).keys()].find((t) => sim.signalState(inc[0], t) === 'red')!;
    const t2 = [...Array(64).keys()].find((t) => sim.signalState(inc[0], t) === 'green')!;
    expect(t).toBeDefined();
    expect(t2).toBeDefined();
    // perpendicular approaches never both green
    const perp = inc.find((e) => Math.abs(e.dir[0] * inc[0].dir[0] + e.dir[1] * inc[0].dir[1]) < 0.3)!;
    for (let s = 0; s < 64; s++) expect(sim.signalState(inc[0], s) === 'green' && sim.signalState(perp, s) === 'green').toBe(false);
  });
});

describe('road editing and access metrics', () => {
  it('edits road properties and the network follows', () => {
    const base = gridFixture();
    const id = base.roads[0].id;
    const w = applyEdits(base, [{ kind: 'setRoad', id, patch: { kind: 'footway', oneway: false } }]);
    const g = RoadGraph.build(w.roads);
    const ped = g.edges.filter((e) => e.roadId === id);
    expect(ped.every((e) => !e.car && e.walk)).toBe(true);
  });

  it('a drawn transit line raises transit access', async () => {
    const { cityMetricsSync: cityMetrics } = await import('../ui/metrics');
    const base = gridFixture();
    const before = cityMetrics(base).transitAccess;
    const w = applyEdits(base, [{ kind: 'addLine', line: { id: 'l', name: 'A', mode: 'bus', stops: [[-150, -150], [150, 150], [-150, 150]], color: 1 } }]);
    expect(cityMetrics(w).transitAccess).toBeGreaterThan(before);
  });
});

describe('bike lanes', () => {
  it('cyclists prefer bike lanes and more bike network grows cycling', () => {
    const base = gridFixture();
    const g0 = RoadGraph.build(base.roads);
    const from = g0.index.get('n11')!;
    const to = g0.index.get('n15')!;
    // give a parallel street a bike lane; the bike route should use it even if slightly longer
    const laned = applyEdits(base, base.roads.filter((r) => r.points.every((p) => Math.abs(p[0] + 100) < 1)).map((r) => ({ kind: 'setRoad' as const, id: r.id, patch: { bikeLane: true } })));
    const g1 = RoadGraph.build(laned.roads);
    const path = g1.route(g1.index.get('n11')!, g1.index.get('n15')!, 'bike')!;
    expect(path.some((e) => laned.roads.find((r) => r.id === g1.edges[e].roadId)?.bikeLane)).toBe(true);
    expect(g0.route(from, to, 'bike')).not.toBeNull();
    const s0 = new Simulation(base, profileFor('nl'), 100, 1);
    const s1 = new Simulation(applyEdits(base, base.roads.map((r) => ({ kind: 'setRoad' as const, id: r.id, patch: { bikeLane: true } }))), profileFor('nl'), 100, 1);
    expect(s1.bikeShare).toBeGreaterThan(s0.bikeShare);
  });
});

describe('road tunnels', () => {
  it('carry traffic but never serve as trip endpoints', () => {
    const w = gridFixture();
    w.roads.push({ id: 'tun', nodes: ['n1', 'tmid', 'n45'], points: [[-200, -200], [0, -250], [200, 200]], kind: 'primary', lanes: 2, oneway: false, maxspeedKmh: 50, tunnel: true, origin: 'real' });
    const g = RoadGraph.build(w.roads);
    const mid = g.index.get('tmid')!;
    expect(g.nearestNode([0, -250], 'car')).not.toBe(mid);
    expect(g.edges.some((e) => e.tunnel && e.car)).toBe(true);
    expect(g.edges.filter((e) => e.tunnel).every((e) => !e.walk)).toBe(true);
  });
});

describe('zoning', () => {
  it('fills a zone with buildings clear of streets, and makes parks', () => {
    const base = gridFixture();
    // One whole block interior between streets x∈[-200,-100], y∈[-200,-100] (with the fixture building inside).
    const block: [number, number][] = [[-195, -195], [-105, -195], [-105, -105], [-195, -105]];
    const w = applyEdits(base, [{ kind: 'zone', zone: { id: 'z1', polygon: block, use: 'residential', density: 'low', replace: true } }]);
    const zoned = w.buildings.filter((b) => b.id.startsWith('z1-'));
    expect(zoned.length).toBeGreaterThan(0);
    for (const b of zoned) {
      expect(b.origin).toBe('proposed');
      expect(b.use).toBe('residential');
      for (const [x, y] of b.footprint) expect(x > -200 && x < -100 && y > -200 && y < -100).toBe(true);
    }
    // the original building in that block was replaced
    expect(w.buildings.length).toBe(base.buildings.length - 1 + zoned.length);
    const parked = applyEdits(base, [{ kind: 'zone', zone: { id: 'z2', polygon: block, use: 'park', density: 'low', replace: true } }]);
    expect(parked.areas.some((a) => a.id === 'zone-z2' && a.kind === 'park')).toBe(true);
    expect(parked.buildings.length).toBe(base.buildings.length - 1);
    // deterministic
    expect(applyEdits(base, [{ kind: 'zone', zone: { id: 'z1', polygon: block, use: 'residential', density: 'low', replace: true } }]).buildings).toEqual(w.buildings);
  });
});

describe('challenges', () => {
  it('evaluates goals against metrics', async () => {
    const { CHALLENGES, evaluate, suggested } = await import('../ui/challenges');
    const { cityMetricsSync: cityMetrics } = await import('../ui/metrics');
    const base = gridFixture();
    const o = cityMetrics(base);
    const housing = CHALLENGES.find((c) => c.id === 'housing')!;
    expect(evaluate(housing, o, o, null).done).toBe(false);
    const block: [number, number][] = [[-195, -195], [-105, -195], [-105, -105], [-195, -105]];
    const grown = cityMetrics(applyEdits(base, [{ kind: 'zone', zone: { id: 'z', polygon: block, use: 'residential', density: 'high', replace: true } }]));
    expect(evaluate(housing, grown, o, null).results[0].met).toBe(true);
    expect(suggested('Chicago Loop', 'us')?.id).toBe('unjam');
  });
});

describe('advisor', () => {
  it('flags transit gaps with a location and clears them when served', async () => {
    const { advise } = await import('../ui/advisor');
    const { cityMetricsSync: cityMetrics } = await import('../ui/metrics');
    const base = gridFixture();
    const m = cityMetrics(base);
    const tips = advise(base, m, m, null, new Map());
    const gap = tips.find((t) => t.id === 'transit-gap');
    expect(gap?.at).toBeDefined();
    const served = applyEdits(base, [{ kind: 'addLine', line: { id: 'l', name: 'A', mode: 'metro', stops: [[-150, -150], [150, -150], [150, 150], [-150, 150], [-150, -150]], color: 1 } }]);
    const m2 = cityMetrics(served);
    expect(advise(served, m2, m, null, new Map()).some((t) => t.id === 'transit-gap')).toBe(false);
  });
});

describe('map tiles', () => {
  it('merges tiles without duplicating features that cross tile edges', async () => {
    const { mergeWorld, loadedRadius } = await import('../geo/tiles');
    const a = gridFixture();
    const b = { ...gridFixture(), buildings: [...gridFixture().buildings, { ...a.buildings[0], id: 'new-b' }] };
    const m = mergeWorld(a, b);
    expect(m.roads).toHaveLength(a.roads.length);
    expect(m.buildings).toHaveLength(a.buildings.length + 1);
    expect(loadedRadius(['0,0', '2,-1'], 850)).toBe(2500);
  });

  it('builds one combined bbox query per tile and parses within its bounds', async () => {
    const { buildOverpassQuery, tileBounds } = await import('../geo/osm');
    const q = buildOverpassQuery(C, 0, 'all', [41.87, -87.64, 41.88, -87.62]);
    expect(q).toContain('way["building"](41.870000,-87.640000,41.880000,-87.620000)');
    expect(q).toContain('node["railway"');
    expect(q).toContain('way["natural"="water"]');
    expect(q.match(/out geom;/g)).toHaveLength(1);
    expect(q).toContain('rel(bw)["type"="route"]');
    expect(q).toContain('node["highway"="traffic_signals"]');
    expect(tileBounds(1, -1)).toEqual({ x0: 500, y0: -1500, x1: 1500, y1: -500 });
    const w = parseOverpass({ elements: [] } as never, C, 1000, tileBounds(0, 0), '@0,0');
    expect(w.buildings).toEqual([]);
  });
});

describe('city-ring buildings', () => {
  it('are view-only: editing tools explain instead of editing', async () => {
    const { ToolController } = await import('../render/tools');
    const edits: unknown[] = [];
    const hints: (string | null)[] = [];
    const tc = new ToolController({
      onEdit: (e) => edits.push(e), onHint: (m) => hints.push(m), select: () => undefined, follow: () => undefined,
      preselect: () => undefined, clearPreview: () => undefined, drawDraft: () => undefined, placeEvent: () => undefined,
    });
    tc.set('bulldoze');
    tc.click({ kind: 'building', id: 'ring:1/2:10:20', p: [0, 0] }, gridFixture());
    expect(edits).toHaveLength(0);
    expect(hints.at(-1)).toMatch(/Load detail here/);
    tc.click({ kind: 'building', id: 'w1', p: [0, 0] }, gridFixture());
    expect(edits).toHaveLength(1);
  });
});

describe('trees', () => {
  it('keeps every mapped tree and plants illustrative trees only inside parks', async () => {
    const { treePoints } = await import('../geo/trees');
    const w = gridFixture();
    w.trees = [[1, 1], [2, 2]];
    w.areas = [{ id: 'park1', kind: 'park', polygon: [[0, 0], [100, 0], [100, 100], [0, 100]] }];
    const t = treePoints(w, 1000);
    expect(t.filter((x) => x.mapped)).toHaveLength(2);
    const planted = t.filter((x) => !x.mapped);
    expect(planted.length).toBeGreaterThan(20);
    for (const x of planted) expect(x.p[0] >= 0 && x.p[0] <= 100 && x.p[1] >= 0 && x.p[1] <= 100).toBe(true);
    expect(treePoints(w, 1000)).toEqual(t); // deterministic
  });
});

describe('terrain', () => {
  it('decodes Terrarium pixels and maps tiles', async () => {
    const { decodeTerrarium, lonLatToTile } = await import('../geo/terrain');
    expect(decodeTerrarium(128, 0, 0)).toBe(0);
    expect(decodeTerrarium(128, 100, 128)).toBe(100.5);
    const [x, y] = lonLatToTile(0, 0, 1);
    expect([x, y]).toEqual([1, 1]);
  });

  it('builds a heightfield re-based at the origin and samples it bilinearly', async () => {
    const { buildTerrain, sampleTerrain } = await import('../geo/terrain');
    const proj = makeProjection(C);
    // A plane rising 10 m per 100 m to the east, 50 m above sea level at the origin.
    const t = buildTerrain(C, 500, 21, (lat, lon) => 50 + proj.toLocal(lat, lon)[0] * 0.1);
    expect(sampleTerrain(t, 0, 0)).toBeCloseTo(0, 3);
    expect(sampleTerrain(t, 200, -130)).toBeCloseTo(20, 1);
    expect(sampleTerrain(t, 9999, 0)).toBeCloseTo(50, 1); // clamped at grid edge
    expect(sampleTerrain(undefined, 5, 5)).toBe(0);
  });

  it('removes single-pixel spikes but keeps real slopes', async () => {
    const { buildTerrain, sampleTerrain } = await import('../geo/terrain');
    const proj = makeProjection(C);
    // a steady 10% slope with one bad +256 m sample (the classic colour-shift artefact)
    const t = buildTerrain(C, 500, 21, (lat, lon) => {
      const [x, y] = proj.toLocal(lat, lon);
      return Math.abs(x - 100) < 1 && Math.abs(y - 100) < 1 ? 256 + x * 0.1 : x * 0.1;
    });
    expect(sampleTerrain(t, 100, 100)).toBeCloseTo(10, 0);
    expect(sampleTerrain(t, 300, 0)).toBeCloseTo(30, 0);
  });
});

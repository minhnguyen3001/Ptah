/// <reference lib="webworker" />
import type { WorldData } from '../geo/types';
import type { RegionProfile } from './region';
import { Simulation } from './simulation';
import { encodeFrame, infoOf, type ToWorker } from './protocol';

let sim: Simulation | null = null;
let watched: number | null = null;
let frames = 0;
let parts: Record<string, unknown> | null = null; // world being assembled from 'part' messages

self.onmessage = (e: MessageEvent<ToWorker>) => {
  try {
    handle(e.data);
  } catch (err) {
    self.postMessage({ t: 'error', message: (err as Error)?.stack ?? String(err) });
  }
};

function handle(m: ToWorker) {
  if (m.t === 'part') {
    const v = JSON.parse(m.json);
    if (!m.key) parts = v;
    else (parts![m.key] as unknown[]).push(...(v as unknown[]));
    return;
  }
  if (m.t === 'init') {
    const world = (m.world ?? parts) as WorldData;
    parts = null;
    sim = new Simulation(world, m.region as RegionProfile, m.maxAgents, m.seed);
    sim.time = m.time;
    sim.step(0);
    self.postMessage(infoOf(sim));
  } else if (!sim) return;
  else if (m.t === 'step') sim.step(m.dt);
  else if (m.t === 'time') sim.jumpTo(m.time);
  else if (m.t === 'watch') watched = m.id;
  else if (m.t === 'params') sim.setParams(m.params);
  const frame = encodeFrame(sim, watched, frames++ % 15 === 0);
  self.postMessage(frame, [frame.buf.buffer]);
}

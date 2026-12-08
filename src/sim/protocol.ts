import type { Vec2 } from '../geo/types';
import { AGENT_KINDS, type AgentInfo, type AgentKind, type SimParams, type SignalHead, type SimStats, type Simulation, type TrainCar, type TransitLineView } from './simulation';

export type ToWorker =
  | { t: 'init'; world: unknown; region: unknown; maxAgents: number; seed: number; time: number }
  /** The world arrives in JSON slices before an `init` with world: null, so the main thread never stalls on one big copy. */
  | { t: 'part'; key: string; json: string }
  | { t: 'step'; dt: number }
  | { t: 'time'; time: number }
  | { t: 'watch'; id: number | null }
  | { t: 'params'; params: SimParams };

export interface Frame {
  t: 'frame';
  time: number;
  buf: Float32Array; // per agent: id, kind index, x, y, hx, hy, in-tunnel flag, speed
  trains: TrainCar[];
  stats: SimStats;
  watched: AgentInfo | null;
  speeds?: { ids: string[]; ratio: number[] };
}

export interface Info {
  t: 'info';
  lines: TransitLineView[];
  stops: Vec2[];
  signals: SignalHead[];
}

export const infoOf = (sim: Simulation): Info => ({ t: 'info', lines: sim.transitLines(), stops: sim.stopPositions(), signals: sim.signalApproaches() });

/** An agent as drawn: x, y, hx, hy are where it is shown now, between the previous frame (fx, fy, fhx, fhy) and the latest (tx, ty, thx, thy). */
export interface AgentView {
  id: number;
  kind: AgentKind;
  x: number;
  y: number;
  hx: number;
  hy: number;
  under: boolean;
  v: number; // m/s in the latest frame
  fx: number;
  fy: number;
  fhx: number;
  fhy: number;
  tx: number;
  ty: number;
  thx: number;
  thy: number;
  /** Body attitude in radians: nose down under braking (pitch), sideways in turns (roll: + raises the left side). */
  pitch: number;
  roll: number;
  /** Walking or pedalling pace (m/s, eased): limbs swing with it and come to rest when the agent stops. */
  stride: number;
}

export const STRIDE = 8;

export function encodeFrame(sim: Simulation, watched: number | null, withSpeeds = false): Frame {
  const buf = new Float32Array(sim.agents.length * STRIDE);
  sim.agents.forEach((a, i) => {
    const o = i * STRIDE;
    buf[o] = a.id;
    buf[o + 1] = AGENT_KINDS.indexOf(a.kind);
    buf[o + 2] = a.x;
    buf[o + 3] = a.y;
    buf[o + 4] = a.hx;
    buf[o + 5] = a.hy;
    buf[o + 6] = a.under ? 1 : 0;
    buf[o + 7] = a.v;
  });
  return { t: 'frame', time: sim.time, buf, trains: sim.trainCars(), stats: sim.stats(), watched: watched === null ? null : sim.describe(watched), speeds: withSpeeds ? sim.roadSpeeds() : undefined };
}

export function decodeAgents(buf: Float32Array): AgentView[] {
  const out: AgentView[] = [];
  for (let o = 0; o < buf.length; o += STRIDE) {
    const x = buf[o + 2];
    const y = buf[o + 3];
    const hx = buf[o + 4];
    const hy = buf[o + 5];
    out.push({ id: buf[o], kind: AGENT_KINDS[buf[o + 1]], x, y, hx, hy, under: buf[o + 6] > 0, v: buf[o + 7], fx: x, fy: y, fhx: hx, fhy: hy, tx: x, ty: y, thx: hx, thy: hy, pitch: 0, roll: 0, stride: buf[o + 7] });
  }
  return out;
}

const SUSPENSION = 0.35; // seconds for the body to settle into a new pitch or roll

/**
 * A new frame arrived, `dt` simulated seconds after the previous one (`prev`): remember where each agent was then,
 * so it can be drawn anywhere in between, and pitch and roll its body with how it accelerated and turned.
 * Both lists are in spawn order (ascending id), so matching is one merge walk.
 */
export function continueFrom(next: AgentView[], prev: AgentView[], dt: number) {
  const k = dt > 0 ? 1 - Math.exp(-dt / SUSPENSION) : 0;
  let j = 0;
  for (const a of next) {
    while (j < prev.length && prev[j].id < a.id) j++;
    const o = prev[j];
    if (!o || o.id !== a.id || Math.abs(o.tx - a.x) + Math.abs(o.ty - a.y) > 40) continue; // new, or a jump: no glide across the map
    a.fx = o.tx;
    a.fy = o.ty;
    a.fhx = o.thx;
    a.fhy = o.thy;
    a.stride = dt > 0 ? o.stride + (a.v - o.stride) * (1 - Math.exp(-dt / 0.25)) : o.stride;
    if (!(dt > 0) || a.kind === 'pedestrian') continue;
    const acc = (a.v - o.v) / dt;
    const yawRate = (o.thx * a.thy - o.thy * a.thx) / dt; // + turning left
    const lat = Math.max(-6, Math.min(6, a.v * yawRate));
    // cars dive under braking and lean out of turns; two-wheelers lean into them
    const pitch = a.kind === 'bicycle' ? 0 : Math.max(-0.035, Math.min(0.05, -acc * 0.011));
    const roll = a.kind === 'bicycle' || a.kind === 'motorcycle' ? -Math.atan(lat / 9.8) : Math.max(-0.05, Math.min(0.05, lat * 0.012));
    a.pitch = o.pitch + (pitch - o.pitch) * k;
    a.roll = o.roll + (roll - o.roll) * k;
  }
}

/** Place every agent `alpha` (0..1) of the way from where it was shown to the latest frame. */
export function interpolate(list: AgentView[], alpha: number) {
  for (const a of list) {
    a.x = a.fx + (a.tx - a.fx) * alpha;
    a.y = a.fy + (a.ty - a.fy) * alpha;
    const hx = a.fhx + (a.thx - a.fhx) * alpha;
    const hy = a.fhy + (a.thy - a.fhy) * alpha;
    const l = Math.hypot(hx, hy);
    if (l > 1e-3) {
      a.hx = hx / l;
      a.hy = hy / l;
    }
  }
}

import type { Vec2, WorldData } from '../geo/types';
import { continueFrom, decodeAgents, encodeFrame, infoOf, interpolate, type AgentView, type Frame, type Info, type ToWorker } from './protocol';
import type { RegionProfile } from './region';
import { Simulation, type AgentInfo, type SimParams, type SignalHead, type SimStats, type TrainCar, type TransitLineView } from './simulation';

/**
 * Runs the simulation off the main thread (Web Worker) when possible, inline otherwise.
 * The renderer only ever reads the latest frame, so a slow simulation can't stall rendering.
 */
export class SimClient {
  time: number;
  agents: AgentView[] = [];
  trains: TrainCar[] = [];
  stats: SimStats | null = null;
  info: { lines: TransitLineView[]; stops: Vec2[]; signals: SignalHead[] } = { lines: [], stops: [], signals: [] };
  /** Smoothed speed ratio per road id (1 = free flow), for the traffic layer. */
  roadSpeed = new Map<string, number>();
  /** Bumped when transit info / road speeds change, so views can cache static layers. */
  infoVersion = 0;
  speedVersion = 0;
  private frameNo = 0;
  onInfo?: () => void;
  private worker: Worker | null = null;
  private inline: Simulation | null = null;
  private inflight = false;
  private pendingDt = 0;
  private watched: number | null = null;
  private watchedInfo: AgentInfo | null = null;
  // Frames arrive at their own pace (every display frame at 1×, less often when the city is busy or time runs
  // fast). Drawing runs on its own clock of simulated time, a little behind the latest frame, and places
  // everything between the two frames around it, so motion is as smooth as the display whatever the frame rate.
  private t0 = 0; // simulated seconds (unwrapped) of the previous and the latest frame
  private t1 = 0;
  private shown = 0; // simulated time being drawn
  private span = 1 / 60; // usual simulated time between frames
  private trainFrom: TrainCar[] = [];
  private trainTo: TrainCar[] = [];

  constructor(world: WorldData, region: RegionProfile, maxAgents: number, seed = 1, time = 7.5 * 3600) {
    this.time = time;
    const plain = { ...world, terrain: undefined }; // terrain isn't needed by the simulation
    if (typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
        this.worker.onmessage = (e: MessageEvent<Frame | Info | { t: 'error'; message: string }>) => {
          const m = e.data;
          if (m.t !== 'error') return this.receive(m);
          // Never leave the city frozen: report, then continue on the main thread.
          console.error('Simulation worker failed, continuing on the main thread:', m.message);
          this.dispose();
          this.startInline(plain, region, maxAgents, seed, this.time);
        };
        this.worker.onerror = (e) => {
          console.error('Simulation worker could not start:', e.message);
          this.dispose();
          this.startInline(plain, region, maxAgents, seed, this.time);
        };
        this.inflight = true;
        void this.sendWorld(plain, region, maxAgents, seed);
        return;
      } catch {
        this.worker = null;
      }
    }
    this.startInline(plain, region, maxAgents, seed, time);
  }

  /**
   * Copying a dense city to the worker in one message took 50–100 ms on the main thread. Send it as JSON slices of
   * about 4 ms each, yielding between them, then start the simulation with the clock as it is by then.
   */
  private async sendWorld(world: WorldData, region: RegionProfile, maxAgents: number, seed: number) {
    const big = ['buildings', 'roads', 'areas', 'rails'] as const;
    const rest: Record<string, unknown> = { ...world, trees: undefined };
    for (const k of big) rest[k] = [];
    this.post({ t: 'part', key: '', json: JSON.stringify(rest) });
    for (const k of big) {
      const list = world[k] as unknown[];
      let i = 0;
      while (i < list.length) {
        const t0 = performance.now();
        let j = i;
        while (j < list.length && performance.now() - t0 < 4) j = Math.min(list.length, j + 200);
        this.post({ t: 'part', key: k, json: JSON.stringify(list.slice(i, j)) });
        i = j;
        await new Promise((r) => setTimeout(r, 0));
        if (!this.worker) return; // disposed meanwhile
      }
    }
    this.post({ t: 'init', world: null, region, maxAgents, seed, time: this.time });
  }

  private startInline(world: WorldData, region: RegionProfile, maxAgents: number, seed: number, time: number) {
    this.inline = new Simulation(world, region, maxAgents, seed);
    this.inline.time = time;
    this.inline.step(0);
    this.receive(infoOf(this.inline));
    this.receive(encodeFrame(this.inline, this.watched));
  }

  private post(m: ToWorker) {
    this.worker?.postMessage(m);
  }

  private receive(m: Frame | Info) {
    if (m.t === 'info') {
      this.info = { lines: m.lines, stops: m.stops, signals: m.signals };
      this.infoVersion++;
      this.onInfo?.();
      return;
    }
    this.inflight = false;
    let dt = (m.time - this.time + 86400) % 86400;
    if (dt > 600) dt = 0; // the clock was set: no gliding
    this.time = m.time;
    this.t0 = this.t1;
    this.t1 += dt;
    if (dt > 0) this.span += (Math.min(dt, 2) - this.span) * 0.25;
    else this.shown = this.t1;
    const agents = decodeAgents(m.buf);
    continueFrom(agents, this.agents, dt);
    this.agents = agents;
    this.trainFrom = m.trains.length === this.trainTo.length ? this.trainTo : m.trains;
    this.trainTo = m.trains;
    this.trains = m.trains.map((c) => ({ ...c }));
    this.stats = m.stats;
    this.watchedInfo = m.watched;
    if (m.speeds) {
      this.speedVersion++;
      const seen = new Set(m.speeds.ids);
      m.speeds.ids.forEach((id, i) => this.roadSpeed.set(id, 0.6 * (this.roadSpeed.get(id) ?? m.speeds!.ratio[i]) + 0.4 * m.speeds!.ratio[i]));
      // roads that emptied drift back toward free flow
      for (const [id, v] of this.roadSpeed) if (!seen.has(id)) this.roadSpeed.set(id, v + (1 - v) * 0.2);
    }
  }

  /** Advance what is drawn by `dt` simulated seconds (what was just asked of the simulation), between the last two frames. */
  frameAt(dt: number) {
    // stay about two frames behind the latest, easing back gently if frames come early or late
    this.shown += dt;
    this.shown += (this.t1 - 2 * this.span - this.shown) * 0.05;
    this.shown = Math.min(this.t1, Math.max(this.t0, this.shown));
    const alpha = this.t1 > this.t0 ? (this.shown - this.t0) / (this.t1 - this.t0) : 1;
    interpolate(this.agents, alpha);
    for (let i = 0; i < this.trains.length; i++) {
      const f = this.trainFrom[i];
      const t = this.trainTo[i];
      const c = this.trains[i];
      if (Math.abs(f.x - t.x) + Math.abs(f.y - t.y) > 60) continue; // a train turning back re-uses car slots
      c.x = f.x + (t.x - f.x) * alpha;
      c.y = f.y + (t.y - f.y) * alpha;
      const hx = f.hx + (t.hx - f.hx) * alpha;
      const hy = f.hy + (t.hy - f.hy) * alpha;
      const l = Math.hypot(hx, hy) || 1;
      c.hx = hx / l;
      c.hy = hy / l;
    }
  }

  /** Advance by dt simulated seconds. In worker mode, time accumulates while the previous step is in flight. */
  step(dt: number) {
    if (this.inline) {
      this.inline.step(dt);
      this.receive(encodeFrame(this.inline, this.watched, this.frameNo++ % 15 === 0));
      return;
    }
    this.pendingDt += dt;
    if (this.inflight || !this.worker) return;
    this.inflight = true;
    this.post({ t: 'step', dt: this.pendingDt });
    this.pendingDt = 0;
  }

  setTime(t: number) {
    this.time = t;
    if (this.inline) {
      this.inline.jumpTo(t);
      this.receive(encodeFrame(this.inline, this.watched));
    } else this.post({ t: 'time', time: t });
  }

  setParams(p: SimParams) {
    if (this.inline) this.inline.setParams(p);
    else this.post({ t: 'params', params: p });
  }

  watch(id: number | null) {
    // re-watching the same agent must not discard the info that already arrived (it showed 0 km/h)
    if (id === this.watched) return;
    this.watched = id;
    this.watchedInfo = null;
    this.post({ t: 'watch', id });
  }

  describe(id: number): AgentInfo | null {
    if (this.inline) return this.inline.describe(id);
    return this.watchedInfo?.id === id ? this.watchedInfo : null;
  }

  dispose() {
    this.worker?.terminate();
    this.worker = null;
  }
}

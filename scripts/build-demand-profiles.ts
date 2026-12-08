/**
 * Derive hour-of-day demand shapes from open traffic counts (no key or account) into src/sim/demandProfiles.ts.
 *
 *   npx tsx scripts/build-demand-profiles.ts
 *
 * Downloads about 1 GB and needs the system `unzip`. Both day types are divided by the same peak, so each profile
 * keeps the measured shape and weekend/weekday ratio but says nothing about absolute volume.
 */
import { spawn } from 'node:child_process';
import { createWriteStream, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { FEATURED } from '../src/geo/geocode';

type Kind = 'weekday' | 'weekend';

/** Mean count per sample, by day type and hour. Holidays are left out of both. */
function tally(holidays: string) {
  const off = new Set(holidays.split(' '));
  const sum = { weekday: Array<number>(24).fill(0), weekend: Array<number>(24).fill(0) };
  const n = { weekday: Array<number>(24).fill(0), weekend: Array<number>(24).fill(0) };
  return {
    isHoliday: (date: string) => off.has(date),
    add(date: string, hour: number, volume: number) {
      if (off.has(date)) return;
      const k: Kind = new Date(`${date}T00:00:00Z`).getUTCDay() % 6 === 0 ? 'weekend' : 'weekday';
      sum[k][hour] += volume;
      n[k][hour]++;
    },
    profile() {
      const mean = (k: Kind) => sum[k].map((s, h) => {
        if (n[k][h] < 8) throw new Error(`too few ${k} samples at ${h}:00 (${n[k][h]})`);
        return s / n[k][h];
      });
      const weekday = mean('weekday');
      const weekend = mean('weekend');
      const peak = Math.max(...weekday, ...weekend);
      const norm = (v: number[]) => v.map((x) => +(x / peak).toFixed(3));
      console.log('samples per hour (min)', Math.min(...n.weekday), 'weekday', Math.min(...n.weekend), 'weekend');
      return { weekday: norm(weekday), weekend: norm(weekend) };
    },
  };
}

async function get(url: string): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(url, { signal: AbortSignal.timeout(600_000) }).catch((e: Error) => e);
    if (r instanceof Response && r.ok) return r;
    if (attempt === 4 || (r instanceof Response && r.status === 404)) throw new Error(`${r instanceof Response ? r.status : r.message} ${url}`);
    await new Promise((res) => setTimeout(res, 5000 * attempt));
  }
}

/** NYC DOT 15-minute counts, Manhattan. Only site-days with all 24 hours, so every hour sees the same sites. */
async function manhattan() {
  const q = new URLSearchParams({
    $select: 'segmentid,direction,yr,m,d,hh,sum(vol) AS v',
    $where: "boro='Manhattan' AND yr>=2022 AND yr<=2025",
    $group: 'segmentid,direction,yr,m,d,hh',
    $limit: '500000',
  });
  const rows = (await (await get(`https://data.cityofnewyork.us/resource/7ym2-wayt.json?${q}`)).json()) as Record<string, string>[];
  if (rows.length >= 500_000) throw new Error('NYC result truncated');
  const days = new Map<string, Record<string, string>[]>();
  for (const r of rows) {
    const key = `${r.segmentid} ${r.direction} ${r.yr}-${r.m.padStart(2, '0')}-${r.d.padStart(2, '0')}`;
    (days.get(key) ?? days.set(key, []).get(key)!).push(r);
  }
  const t = tally(
    '2022-01-17 2022-02-21 2022-05-30 2022-06-20 2022-07-04 2022-09-05 2022-10-10 2022-11-11 2022-11-24 2022-12-26 ' +
    '2023-01-02 2023-01-16 2023-02-20 2023-05-29 2023-06-19 2023-07-04 2023-09-04 2023-10-09 2023-11-10 2023-11-23 2023-12-25 ' +
    '2024-01-01 2024-01-15 2024-02-19 2024-05-27 2024-06-19 2024-07-04 2024-09-02 2024-10-14 2024-11-11 2024-11-28 2024-12-25 ' +
    '2025-01-01 2025-01-20 2025-02-17 2025-05-26 2025-06-19 2025-07-04 2025-09-01 2025-10-13 2025-11-11 2025-11-27 2025-12-25',
  );
  let used = 0;
  for (const [key, list] of days) {
    if (list.length !== 24 || t.isHoliday(key.slice(-10))) continue;
    used++;
    for (const r of list) t.add(key.slice(-10), +r.hh, +r.v);
  }
  return { ...t.profile(), period: `2022–2025, ${used} full site-days` };
}

/** JARTIC 5-minute cross-section counts (Metropolitan Police detectors), the two map meshes around Shibuya and Shinjuku. */
async function tokyo() {
  const base = 'https://www.jartic.or.jp/d/opendata';
  const index = (await (await get(`${base}/opendata.json`)).json()) as { type: string; targetList: { link: string }[] }[];
  const link = index.find((x) => x.type === 'typeB')?.targetList.find((x) => x.link.includes('tokyo'))?.link;
  // JARTIC only keeps the latest month online; its holidays must be listed here
  if (!link?.includes('2026_10')) throw new Error(`Tokyo: add the holidays for the month now published (${link}), then update this check`);
  const dir = mkdtempSync(join(tmpdir(), 'demand-'));
  try {
    const zip = join(dir, 'tokyo.zip');
    await pipeline(Readable.fromWeb((await get(base + link)).body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(zip));
    const unzip = spawn('unzip', ['-p', zip], { stdio: ['ignore', 'pipe', 'inherit'] });
    const exit = new Promise((res) => unzip.on('close', res));
    const t = tally('2026-10-12');
    // only ASCII columns are read, so the Shift_JIS station names don't need decoding
    for await (const line of createInterface({ input: unzip.stdout, crlfDelay: Infinity })) {
      const c = line.split(',');
      if ((c[4] !== '533935' && c[4] !== '533945') || !c[7]) continue;
      const [date, time] = c[0].split(' ');
      t.add(date.replaceAll('/', '-'), +time.split(':')[0], +c[7]);
    }
    if ((await exit) !== 0) throw new Error('unzip failed');
    return { ...t.profile(), period: 'October 2026' };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const SOURCES = [
  {
    city: 'Midtown Manhattan', build: manhattan,
    source: 'NYC DOT Automated Traffic Volume Counts (Manhattan), NYC Open Data',
    url: 'https://data.cityofnewyork.us/d/7ym2-wayt',
    licence: 'NYC Open Data, no use restrictions (Admin. Code §23-502)',
  },
  {
    city: 'Shibuya', build: tokyo,
    source: '「断面交通量情報」(Japan Road Traffic Information Center), meshes 533935 and 533945',
    url: 'https://www.jartic.or.jp/service/opendata/',
    licence: 'CC BY 4.0 compatible JARTIC terms',
  },
];

const out = [];
for (const { city, build, ...meta } of SOURCES) {
  const { lat, lon } = FEATURED.find((p) => p.name === city)!;
  console.log(city);
  out.push({ city, lat, lon, ...meta, ...(await build()) });
}
writeFileSync(
  'src/sim/demandProfiles.ts',
  `// Generated by scripts/build-demand-profiles.ts on ${new Date().toISOString().slice(0, 10)}. Do not edit.
// Derived (averaged by hour, scaled to a shared peak) from the sources below; not published or endorsed by them.
import type { DemandProfile } from './region';

export const DEMAND_PROFILES: DemandProfile[] = [
${out.map((p) => `  ${JSON.stringify(p)},`).join('\n')}
];
`,
);

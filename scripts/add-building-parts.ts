/**
 * Adds OSM Simple 3D Buildings data (building:part shapes, masts/antennas with a height) to the
 * existing city packs, and optionally their pre-built tiles, without rebuilding them.
 * Resumable: finished packs (partsAt) and tiles that already hold parts are skipped.
 *
 *   npx tsx scripts/add-building-parts.ts           # packs
 *   npx tsx scripts/add-building-parts.ts --tiles   # packs, then tiles
 *   npx tsx scripts/add-building-parts.ts --tiles "Chicago Loop"   # tiles of one city
 *
 * Data © OpenStreetMap contributors (ODbL).
 */
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { addElements, OVERPASS_MIRRORS, packFile, parseOverpass, partsQuery, slimElements, tileBounds, type PackIndexEntry } from '../src/geo/osm';
import { makeProjection } from '../src/geo/util';

const UA = 'Ptah-building-parts/0.1 (open-source city planning sim)';
const pause = (ms: number) => new Promise((res) => setTimeout(res, ms));
type El = { type: string; id: number; tags?: Record<string, string> };
const isPartData = (e: El) => !!(e.tags?.['building:part'] && !e.tags.building) || (e.type === 'node' && !!e.tags?.man_made);

async function query(q: string): Promise<unknown[]> {
  for (let round = 1; round <= 3; round++) {
    for (const m of OVERPASS_MIRRORS) {
      try {
        const r = await fetch(`${m}?data=${encodeURIComponent(q)}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(120_000) });
        if (r.ok) {
          const json = (await r.json()) as { elements: unknown[]; remark?: string };
          if (!json.remark) return json.elements; // a remark means the result may be partial
          console.warn(`  ${m} → ${json.remark}`);
        } else console.warn(`  ${m} → ${r.status}`);
      } catch (e) {
        console.warn(`  ${m} → ${(e as Error).message}`);
      }
      await pause(5_000);
    }
    if (round < 3) await pause(30_000 * round);
  }
  throw new Error('all mirrors failed after 3 rounds');
}

const fetchParts = async (area: string) => slimElements(await query(`[out:json][timeout:90];\n(\n${partsQuery(area)}\n);\nout geom;`));
const save = (path: string, data: unknown) => {
  writeFileSync(`${path}.tmp`, JSON.stringify(data));
  renameSync(`${path}.tmp`, path);
};

const index: PackIndexEntry[] = JSON.parse(readFileSync('public/packs/index.json', 'utf8'));
for (const entry of index) {
  const path = `public/packs/${entry.file}`;
  const pack = JSON.parse(readFileSync(path, 'utf8'));
  if (!pack.partsAt) {
    try {
      const found = await fetchParts(`(around:${pack.radius},${entry.lat},${entry.lon})`);
      pack.core = addElements(pack.core.filter((e: El) => !isPartData(e)), found);
      pack.partsAt = new Date().toISOString();
      save(path, pack);
      console.log(`${entry.name}: ${found.length} parts/masts, +${(JSON.stringify(found).length / 1e3).toFixed(1)} kB`);
    } catch (e) {
      console.log(`${entry.name}: FAILED ${(e as Error).message}`);
      process.exitCode = 1;
      continue;
    }
    await pause(10_000);
  }
  const w = parseOverpass({ elements: pack.core }, pack.center, pack.radius);
  console.log(`${entry.name}: ${w.buildings.filter((b) => b.parts).length} buildings with parts, ${w.buildings.filter((b) => b.masts).length} with masts`);
}

if (process.argv.includes('--tiles')) {
  const only = process.argv.slice(2).find((a) => !a.startsWith('--'));
  for (const entry of index.filter((e) => !only || e.name === only)) {
    const center = { lat: entry.lat, lon: entry.lon };
    const dir = `public/tiles/${packFile(center).replace('.json', '')}`;
    if (!existsSync(dir)) continue;
    const proj = makeProjection(center);
    for (const f of readdirSync(dir).filter((n) => /^-?\d+_-?\d+\.json$/.test(n))) {
      const tile: El[] = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'));
      if (tile.some(isPartData)) continue;
      const [i, j] = f.replace('.json', '').split('_').map(Number);
      const b = tileBounds(i, j);
      const sw = proj.toLatLon([b.x0, b.y0]);
      const ne = proj.toLatLon([b.x1, b.y1]);
      try {
        // ways tagged both building and building:part are in the tile already: addElements keeps one copy
        const found = await fetchParts(`(${[sw.lat, sw.lon, ne.lat, ne.lon].map((v) => v.toFixed(6)).join(',')})`);
        if (found.length) save(`${dir}/${f}`, addElements(tile, found));
        console.log(`${entry.name} ${f}: ${found.length} parts/masts, +${(JSON.stringify(found).length / 1e3).toFixed(1)} kB`);
      } catch (e) {
        console.log(`${entry.name} ${f}: FAILED ${(e as Error).message}`);
        process.exitCode = 1;
      }
      await pause(5_000);
    }
  }
}

/**
 * Adds official transit line colours (OSM route relations: tags and member way ids, no geometry)
 * to the existing city packs without rebuilding them. Resumable: finished packs are skipped.
 *
 *   npx tsx scripts/add-route-colours.ts
 *
 * Data © OpenStreetMap contributors (ODbL).
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { OVERPASS_MIRRORS, routeQuery, slimElements, type PackIndexEntry } from '../src/geo/osm';

const UA = 'Ptah-route-colours/0.1 (open-source city planning sim)';
const pause = (ms: number) => new Promise((res) => setTimeout(res, ms));
const isRoute = (e: { tags?: Record<string, string> }) => e.tags?.type === 'route';

async function query(q: string): Promise<unknown[]> {
  for (let round = 1; round <= 3; round++) {
    for (const m of OVERPASS_MIRRORS) {
      try {
        const r = await fetch(`${m}?data=${encodeURIComponent(q)}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(90_000) });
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

const index: PackIndexEntry[] = JSON.parse(readFileSync('public/packs/index.json', 'utf8'));
for (const entry of index) {
  const path = `public/packs/${entry.file}`;
  const pack = JSON.parse(readFileSync(path, 'utf8'));
  if (pack.routesAt) continue;
  try {
    const found = await query(`[out:json][timeout:60];\n${routeQuery(`(around:${pack.radius},${entry.lat},${entry.lon})`)}`);
    const routes = slimElements([...pack.core, ...found]).filter(isRoute);
    pack.core = [...pack.core.filter((e: { tags?: Record<string, string> }) => !isRoute(e)), ...routes];
    pack.routesAt = new Date().toISOString();
    writeFileSync(`${path}.tmp`, JSON.stringify(pack));
    renameSync(`${path}.tmp`, path);
    console.log(`${entry.name}: ${routes.length} coloured routes, +${(JSON.stringify(routes).length / 1e3).toFixed(1)} kB`);
  } catch (e) {
    console.log(`${entry.name}: FAILED ${(e as Error).message}`);
    process.exitCode = 1;
  }
  await pause(10_000);
}

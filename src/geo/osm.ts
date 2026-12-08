import type { Venue, Area, Building, BuildingPart, Vec2, BuildingUse, LatLon, Rail, RailKind, RoofShape, Road, RoadKind, WorldData } from './types';
import { clipPolygonRect, coastlineWater, isClosed, joinWays } from './polygons';
import { centroid, hash01, makeProjection, pointInPolygon, signedArea } from './util';
import { offThread } from './offthread';

/**
 * OpenStreetMap provider (via Overpass API). Data © OpenStreetMap contributors, ODbL.
 * shortcut: uses the public Overpass endpoint, which is fine for development but not production
 * traffic; swap for a self-hosted Overpass or a preprocessed tile pipeline before launch (see docs/decisions.md).
 */
export const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

/** 'core' = what the city needs to be playable; 'extras' = water/parks/coastline, loaded afterwards. */
export type QueryPart = 'core' | 'extras' | 'stations' | 'all';

/** Local-metre rectangle a parse is limited to (a map tile). */
export interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const ROUTE_KINDS = /^(subway|light_rail|train|tram)$/;
const isRoute = (e: OsmElement) => e.type === 'relation' && e.tags?.type === 'route' && ROUTE_KINDS.test(e.tags.route ?? '');

/** Coloured route relations using the rail ways matched by `area`: tags and member ids only, no geometry. */
export const routeQuery = (area: string) => `way["railway"~"^(rail|subway|tram|light_rail)$"]${area};
rel(bw)["type"="route"]["route"~"^(subway|light_rail|train|tram)$"]["colour"];
out body;`;

/** CSS colour names that mappers use instead of hex. */
const COLOUR_NAMES = new Map(Object.entries({
  black: 0x000000, white: 0xffffff, gray: 0x808080, grey: 0x808080, silver: 0xc0c0c0, red: 0xff0000, maroon: 0x800000,
  orange: 0xffa500, yellow: 0xffff00, olive: 0x808000, lime: 0x00ff00, green: 0x008000, teal: 0x008080, aqua: 0x00ffff,
  blue: 0x0000ff, navy: 0x000080, purple: 0x800080, fuchsia: 0xff00ff, pink: 0xffc0cb, brown: 0xa52a2a,
  sienna: 0xa0522d, chocolate: 0xd2691e, beige: 0xf5f5dc, tan: 0xd2b48c, ivory: 0xfffff0, khaki: 0xf0e68c, gold: 0xffd700,
  lightgrey: 0xd3d3d3, lightgray: 0xd3d3d3, darkgrey: 0xa9a9a9, darkgray: 0xa9a9a9, cream: 0xfffdd0,
}));

/** Typical colour of an OSM building:material, used when no building:colour is mapped. */
const MATERIAL_COLOURS = new Map(Object.entries({
  glass: 0x6f8799, mirror: 0x7d93a6, brick: 0x9a5a3c, concrete: 0xbdbab3, stone: 0xc8bfae, sandstone: 0xd8c29a,
  limestone: 0xe0d8c4, marble: 0xe8e6e0, granite: 0xa09a94, metal: 0xaab0b6, steel: 0xaab0b6, aluminium: 0xc4c8cc,
  wood: 0x9a7350, timber_framing: 0xd9cbb0, plaster: 0xe6dfd2, stucco: 0xe6dfd2,
}));

/** OSM length in metres: "12", "12.5 m", "40 ft", "40'"; anything else (ranges, notes, absurd values) is rejected. */
export function parseMetres(v: string | undefined): number | undefined {
  const m = /^\s*(\d{1,4}(?:\.\d+)?)\s*(m|ft|')?\s*$/i.exec(v ?? '');
  if (!m) return undefined;
  const n = +m[1] * (m[2] && m[2].toLowerCase() !== 'm' ? 0.3048 : 1);
  return n <= 1000 ? n : undefined;
}

const LEVEL_M = 3.2;
const parseLevels = (v: string | undefined) => (/^\s*\d{1,3}(\.\d+)?\s*$/.test(v ?? '') ? +v! * LEVEL_M : undefined);

/** Facade colour from building:colour, else from building:material. */
const facadeColour = (tags: Record<string, string>) => parseColour(tags['building:colour']) ?? MATERIAL_COLOURS.get(tags['building:material']?.trim().toLowerCase() ?? '');

const ROOF_SHAPES = new Map<string, RoofShape>(Object.entries({ pyramidal: 'pyramidal', cone: 'pyramidal', dome: 'dome', onion: 'dome', gabled: 'gabled', hipped: 'hipped' }));

/** One building:part from Simple 3D Buildings tags; undefined if its heights make no sense. */
export function parsePart(tags: Record<string, string>, footprint: Vec2[], fallbackHeight: number): BuildingPart | undefined {
  const roof = ROOF_SHAPES.get(tags['roof:shape']?.trim() ?? '') ?? 'flat';
  const size = Math.sqrt(Math.abs(signedArea(footprint)));
  const mappedRoof = parseMetres(tags['roof:height']) ?? parseLevels(tags['roof:levels']);
  let roofHeight = roof === 'flat' ? 0 : mappedRoof ?? (roof === 'dome' ? size * 0.56 : Math.min(size * 0.4, 12));
  const levels = parseLevels(tags['building:levels']);
  const height = parseMetres(tags.height) ?? (levels !== undefined ? levels + roofHeight : fallbackHeight);
  const minHeight = parseMetres(tags.min_height) ?? parseLevels(tags['building:min_level']) ?? 0;
  if (!(height > minHeight + 0.5)) return undefined;
  roofHeight = Math.min(roofHeight, height - minHeight);
  const material = tags['building:material']?.trim().toLowerCase();
  return {
    footprint, minHeight, height, roof, roofHeight,
    colour: facadeColour(tags), roofColour: parseColour(tags['roof:colour']), glass: material === 'glass' || material === 'mirror' || undefined,
  };
}

/**
 * Give each building its building:parts (by the part's centre, smallest enclosing outline) and the
 * masts that rise above it. Parts are only used when they cover most of the outline at ground level,
 * so a half-loaded set at a tile edge never leaves a hole where the outline was.
 */
export function attachParts(buildings: Building[], parts: { tags: Record<string, string>; footprint: Vec2[] }[], masts: { p: Vec2; top: number }[]) {
  if (!parts.length && !masts.length) return;
  const CELL = 100;
  const grid = new Map<string, Building[]>();
  const area = new Map<Building, number>();
  for (const b of buildings) {
    area.set(b, Math.abs(signedArea(b.footprint)));
    const xs = b.footprint.map((p) => p[0]);
    const ys = b.footprint.map((p) => p[1]);
    for (let i = Math.floor(Math.min(...xs) / CELL); i <= Math.floor(Math.max(...xs) / CELL); i++) {
      for (let j = Math.floor(Math.min(...ys) / CELL); j <= Math.floor(Math.max(...ys) / CELL); j++) {
        const k = `${i},${j}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k)!.push(b);
      }
    }
  }
  const owner = (p: Vec2) => {
    let best: Building | undefined;
    for (const b of grid.get(`${Math.floor(p[0] / CELL)},${Math.floor(p[1] / CELL)}`) ?? []) {
      if (pointInPolygon(p, b.footprint) && (!best || area.get(b)! < area.get(best)!)) best = b;
    }
    return best;
  };
  const found = new Map<Building, BuildingPart[]>();
  for (const { tags, footprint } of parts) {
    const b = owner(centroid(footprint));
    const part = b && parsePart(tags, footprint, b.height); // a part without heights takes the outline's
    if (part) found.set(b, [...(found.get(b) ?? []), part]);
  }
  for (const [b, list] of found) {
    const ground = list.filter((p) => p.minHeight < 3).reduce((s, p) => s + Math.abs(signedArea(p.footprint)), 0);
    if (ground < area.get(b)! * 0.6) continue;
    b.parts = list;
    // an untagged outline takes its height from the parts' walls (spires and antennas don't add floors)
    if (b.heightSource === 'estimated') {
      b.height = Math.max(...list.map((p) => p.height - p.roofHeight));
      b.heightSource = 'osm-height';
    }
  }
  // a mast's `height` is its own: on a roof we can only trust it as a top when it clears the roof
  for (const m of masts) {
    const b = owner(m.p);
    const top = b && Math.max(b.height, ...(b.parts ?? []).map((p) => p.height));
    if (b && top !== undefined && m.top > top + 2) (b.masts ??= []).push(m);
  }
}

/** OSM `colour` is free text: only #rgb, #rrggbb and the names above are accepted. */
export function parseColour(v: string | undefined): number | undefined {
  const s = v?.trim().toLowerCase() ?? '';
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(s)?.[1];
  return hex === undefined ? COLOUR_NAMES.get(s) : parseInt(hex.length === 3 ? hex.replace(/./g, '$&$&') : hex, 16);
}

/** Simple 3D Buildings: building:part shapes and masts/antennas with a mapped height (union members). */
export const partsQuery = (area: string) => `  way["building:part"]${area};
  relation["type"="multipolygon"]["building:part"]${area}(if:count_members() < 200);
  node["man_made"~"^(mast|antenna)$"]["height"]${area};`;

export function buildOverpassQuery(c: LatLon, radius: number, part: QueryPart = 'core', bbox?: [number, number, number, number]): string {
  const ll = `${c.lat.toFixed(6)},${c.lon.toFixed(6)}`;
  const f = (v: number) => v.toFixed(6);
  const a = bbox ? `(${bbox.map(f).join(',')})` : `(around:${Math.round(radius)},${ll})`;
  if (part === 'all') {
    const body = (q: string) => q.slice(q.indexOf('(\n') + 2, q.indexOf('\n);') + 1);
    return `[out:json][timeout:60];\n(\n${body(buildOverpassQuery(c, radius, 'core', bbox))}${body(buildOverpassQuery(c, radius, 'extras', bbox))}${body(buildOverpassQuery(c, radius, 'stations', bbox))});\nout geom;\n${routeQuery(a)}`;
  }
  if (part === 'stations') {
    return `[out:json][timeout:25];
(
  node["railway"~"^(station|halt)$"]${a};
  node["public_transport"="station"]["station"]${a};
);
out;`;
  }
  if (part === 'core') {
    return `[out:json][timeout:30];
(
  way["building"]${a};
  way["highway"]${a};
  way["railway"~"^(rail|subway|tram|light_rail)$"]${a};
  relation["type"="multipolygon"]["building"]${a}(if:count_members() < 200);
${partsQuery(a)}
  node["highway"="traffic_signals"]${a};
);
out geom;
${routeQuery(a)}`;
  }
  return `[out:json][timeout:30];
(
  way["natural"="water"]${a};
  way["waterway"="riverbank"]${a};
  way["landuse"~"^(reservoir|basin|grass|forest|recreation_ground|meadow|village_green)$"]${a};
  way["leisure"~"^(park|garden|pitch|playground)$"]${a};
  way["natural"="wood"]${a};
  way["natural"="coastline"]${bbox ? `(${[bbox[0] - 0.01, bbox[1] - 0.01, bbox[2] + 0.01, bbox[3] + 0.01].map(f).join(',')})` : `(around:${Math.round(radius * 2)},${ll})`};
  node["natural"="tree"]${a};
  relation["type"="multipolygon"]["natural"~"^(water|wood)$"]${a}(if:count_members() < 500);
  relation["type"="multipolygon"]["waterway"="riverbank"]${a}(if:count_members() < 500);
  relation["type"="multipolygon"]["leisure"~"^(park|garden)$"]${a}(if:count_members() < 500);
  relation["type"="multipolygon"]["landuse"~"^(grass|forest|recreation_ground|reservoir|basin)$"]${a}(if:count_members() < 500);
);
out geom;`;
}

interface OsmElement {
  type: 'way' | 'node' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  members?: { type: string; ref?: number; role?: string; geometry?: { lat: number; lon: number }[] }[];
  nodes?: number[];
  geometry?: { lat: number; lon: number }[];
  tags?: Record<string, string>;
}

const ROAD_KINDS: Record<string, RoadKind> = {
  motorway: 'highway',
  motorway_link: 'highway',
  trunk: 'highway',
  trunk_link: 'highway',
  primary: 'primary',
  primary_link: 'primary',
  secondary: 'secondary',
  secondary_link: 'secondary',
  tertiary: 'tertiary',
  tertiary_link: 'tertiary',
  residential: 'residential',
  unclassified: 'residential',
  living_street: 'residential',
  service: 'service',
  pedestrian: 'footway',
  footway: 'footway',
  path: 'footway',
  steps: 'footway',
  cycleway: 'cycleway',
};

const DEFAULT_LANES: Record<RoadKind, number> = {
  highway: 4,
  primary: 4,
  secondary: 2,
  tertiary: 2,
  residential: 2,
  service: 1,
  footway: 1,
  cycleway: 1,
};

const DEFAULT_SPEED: Record<RoadKind, number> = {
  highway: 90,
  primary: 50,
  secondary: 50,
  tertiary: 40,
  residential: 30,
  service: 15,
  footway: 5,
  cycleway: 18,
};

export function classifyUse(tags: Record<string, string>): { use: BuildingUse; source: 'osm' | 'estimated' } {
  const b = tags.building;
  const amenity = tags.amenity ?? '';
  const map: Record<string, BuildingUse> = {
    apartments: 'residential', house: 'residential', residential: 'residential', detached: 'residential',
    semidetached_house: 'residential', terrace: 'residential', dormitory: 'residential', bungalow: 'residential',
    commercial: 'commercial', retail: 'commercial', supermarket: 'commercial', kiosk: 'commercial', hotel: 'commercial',
    office: 'office',
    industrial: 'industrial', warehouse: 'industrial', factory: 'industrial', manufacture: 'industrial',
    school: 'education', university: 'education', college: 'education', kindergarten: 'education',
    hospital: 'health', clinic: 'health',
    civic: 'civic', public: 'civic', government: 'civic', train_station: 'civic', transportation: 'civic', fire_station: 'civic',
    church: 'religious', cathedral: 'religious', mosque: 'religious', temple: 'religious', synagogue: 'religious', chapel: 'religious',
    parking: 'parking', garage: 'parking', garages: 'parking',
  };
  if (map[b]) return { use: map[b], source: 'osm' };
  if (['school', 'university', 'college', 'kindergarten'].includes(amenity)) return { use: 'education', source: 'osm' };
  if (['hospital', 'clinic'].includes(amenity)) return { use: 'health', source: 'osm' };
  if (amenity === 'place_of_worship') return { use: 'religious', source: 'osm' };
  if (amenity === 'parking') return { use: 'parking', source: 'osm' };
  if (tags.shop || ['restaurant', 'cafe', 'bar', 'fast_food', 'bank'].includes(amenity)) return { use: 'commercial', source: 'osm' };
  if (tags.office) return { use: 'office', source: 'osm' };
  return { use: 'unknown', source: 'estimated' };
}

const BASE_HEIGHT: Record<BuildingUse, number> = {
  residential: 11, commercial: 13, office: 28, industrial: 9, education: 13, health: 18,
  civic: 14, religious: 16, parking: 10, unknown: 10,
};

export function parseHeight(tags: Record<string, string>, use: BuildingUse, id: string) {
  const h = parseFloat(tags.height ?? '');
  if (Number.isFinite(h) && h > 0) return { height: h, source: 'osm-height' as const };
  const lv = parseFloat(tags['building:levels'] ?? '');
  if (Number.isFinite(lv) && lv > 0) return { height: lv * 3.2 + 1, source: 'osm-levels' as const };
  const smallHouse = ['house', 'detached', 'bungalow', 'garage', 'shed', 'hut'].includes(tags.building);
  const base = smallHouse ? 7 : BASE_HEIGHT[use];
  return { height: base * (0.75 + hash01(id) * 0.6), source: 'estimated' as const };
}

function parseSpeed(v: string | undefined, kind: RoadKind): number {
  const n = parseFloat(v ?? '');
  if (!Number.isFinite(n)) return DEFAULT_SPEED[kind];
  return v!.includes('mph') ? n * 1.609 : n;
}

/** Venue from OSM tags. Seats come from `capacity` when mapped, else a rough estimate from the footprint. */
export function venueOf(tags: Record<string, string>, footprint: Vec2[]): Venue | undefined {
  const b = tags.building ?? '';
  const a = tags.amenity ?? '';
  const kind: Venue['kind'] | null =
    tags.leisure === 'stadium' || b === 'stadium' ? 'stadium'
      : b === 'arena' || b === 'sports_hall' || tags.leisure === 'sports_centre' ? 'arena'
        : a === 'theatre' || b === 'theatre' || a === 'cinema' ? 'theatre'
          : a === 'concert_hall' || a === 'events_venue' || a === 'arts_centre' || a === 'conference_centre' ? 'hall'
            : null;
  if (!kind) return undefined;
  const mapped = Number.parseInt((tags.capacity ?? '').replace(/[^0-9]/g, ''), 10);
  if (mapped > 50) return { kind, capacity: Math.min(120_000, mapped), estimated: false };
  // seats per m² of footprint: stands fill most of a stadium; a theatre is mostly stage, lobby and backstage
  const perM2 = { stadium: 1.6, arena: 1.0, theatre: 0.5, hall: 0.6 }[kind];
  const area = Math.abs(signedArea(footprint));
  return { kind, capacity: Math.round(Math.max(150, Math.min(90_000, area * perM2)) / 50) * 50, estimated: true };
}

const colours = (tags: Record<string, string>) => {
  const colour = facadeColour(tags);
  const roofColour = parseColour(tags['roof:colour']);
  return { ...(colour !== undefined && { colour }), ...(roofColour !== undefined && { roofColour }) };
};

export function parseOverpass(json: { elements: OsmElement[] }, center: LatLon, radius: number, bounds?: Bounds, tag = ''): WorldData {
  const proj = makeProjection(center);
  const buildings: Building[] = [];
  const roads: Road[] = [];
  const areas: Area[] = [];
  const rails: Rail[] = [];
  const signalNodes: string[] = [];
  const trees: Vec2[] = [];
  const stations: { p: Vec2; name?: string }[] = [];
  const coast: Vec2[][] = [];
  const parts: { tags: Record<string, string>; footprint: Vec2[] }[] = [];
  const masts: { p: Vec2; top: number }[] = [];
  const isPart = (tags: Record<string, string>) => !tags.building && !!tags['building:part'] && tags['building:part'] !== 'no';
  const E = radius * 1.3; // without bounds, area-like features are clipped to this square (matches the terrain extent)
  const B: Bounds = bounds ?? { x0: -E, y0: -E, x1: E, y1: E };
  const inside = (p: Vec2) => (bounds ? p[0] >= B.x0 - 40 && p[0] <= B.x1 + 40 && p[1] >= B.y0 - 40 && p[1] <= B.y1 + 40 : p[0] * p[0] + p[1] * p[1] < (radius * 1.08) ** 2);

  const pushArea = (id: string, kind: 'water' | 'park', outer: Vec2[], holes: Vec2[][] = []) => {
    const polygon = clipPolygonRect(outer, B.x0, B.y0, B.x1, B.y1);
    if (polygon.length < 3 || Math.abs(signedArea(polygon)) < 20) return;
    const hs = holes.map((h) => clipPolygonRect(h, B.x0, B.y0, B.x1, B.y1)).filter((h) => h.length >= 3);
    areas.push({ id: id + tag, kind, polygon, holes: hs.length ? hs : undefined });
  };
  const areaKind = (tags: Record<string, string>): 'water' | 'park' | null => {
    if (tags.natural === 'water' || tags.waterway === 'riverbank' || ['reservoir', 'basin'].includes(tags.landuse)) return 'water';
    if (['park', 'garden', 'pitch', 'playground'].includes(tags.leisure) || ['grass', 'forest', 'recreation_ground', 'meadow', 'village_green'].includes(tags.landuse) || tags.natural === 'wood') return 'park';
    return null;
  };

  // official line colours, by member way (route relations come after the ways they colour)
  const routesByWay = new Map<number, NonNullable<Rail['routes']>>();
  for (const el of json.elements) {
    const colour = isRoute(el) ? parseColour(el.tags!.colour) : undefined;
    if (colour === undefined) continue;
    const ref = el.tags!.ref?.trim().slice(0, 20) || undefined;
    for (const m of el.members ?? []) {
      if (m.type !== 'way') continue;
      const list = routesByWay.get(m.ref!) ?? [];
      // both directions of a line are separate relations: count it once
      if (!list.some((r) => r.colour === colour && r.ref === ref)) routesByWay.set(m.ref!, [...list, { colour, ref }]);
    }
  }

  // an element listed twice (e.g. a building also tagged building:part) must not become two buildings with one id
  const seen = new Set<string>();
  for (const el of json.elements) {
    const key = `${el.type}${el.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const tags = el.tags ?? {};
    if (el.type === 'node') {
      if (tags.highway === 'traffic_signals') signalNodes.push(`n${el.id}`);
      else if (tags.natural === 'tree' && el.lat !== undefined && el.lon !== undefined) trees.push(proj.toLocal(el.lat, el.lon));
      else if ((tags.man_made === 'mast' || tags.man_made === 'antenna') && el.lat !== undefined && el.lon !== undefined) {
        const top = parseMetres(tags.height);
        if (top) masts.push({ p: proj.toLocal(el.lat, el.lon), top });
      } else if ((tags.railway === 'station' || tags.railway === 'halt' || tags.public_transport === 'station') && el.lat !== undefined && el.lon !== undefined && tags.station !== 'bus') stations.push({ p: proj.toLocal(el.lat, el.lon), name: tags.name });
      continue;
    }
    if (el.type === 'relation') {
      const rings = (role: string) =>
        joinWays((el.members ?? []).filter((m) => m.type === 'way' && m.role === role && m.geometry?.length).map((m) => m.geometry!.map((g) => proj.toLocal(g.lat, g.lon))))
          .filter(isClosed)
          .map((r) => r.slice(0, -1));
      const outers = rings('outer');
      const inners = rings('inner');
      const rid = `r${el.id}`;
      if (tags.building) {
        const { use, source } = classifyUse(tags);
        outers.forEach((footprint, k) => {
          if (Math.abs(signedArea(footprint)) < 6) return;
          const { height, source: heightSource } = parseHeight(tags, use, rid);
          buildings.push({ id: `${rid}-${k}`, footprint, height, heightSource, use, useSource: source, name: tags.name, origin: 'real', venue: venueOf(tags, footprint), ...colours(tags) });
        });
        continue;
      }
      if (isPart(tags)) {
        for (const footprint of outers) parts.push({ tags, footprint });
        continue;
      }
      const kind = areaKind(tags);
      if (kind) outers.forEach((o, k) => pushArea(`${rid}-${k}`, kind, o, inners.filter((h) => pointInPolygon(h[0], o))));
      continue;
    }
    if (el.type !== 'way' || !el.geometry || !el.nodes || el.geometry.length < 2) continue;
    const pts = el.geometry.map((g) => proj.toLocal(g.lat, g.lon));
    // Packs may cover more than requested: keep only features reaching into the requested circle.
    const near = pts.some(inside);
    if (!near && (tags.building || tags['building:part'] || tags.highway || tags.railway)) continue;
    const nodeIds = el.nodes.map((n) => `n${n}`);
    const closed = el.nodes.length >= 4 && el.nodes[0] === el.nodes[el.nodes.length - 1];
    const id = `w${el.id}`;

    if (tags.building && tags.building !== 'no') {
      if (!closed) continue;
      const footprint = pts.slice(0, -1);
      if (Math.abs(signedArea(footprint)) < 6) continue;
      const { use, source } = classifyUse(tags);
      const { height, source: heightSource } = parseHeight(tags, use, id);
      buildings.push({ id, footprint, height, heightSource, use, useSource: source, name: tags.name, origin: 'real', venue: venueOf(tags, footprint), ...colours(tags) });
      continue;
    }
    if (isPart(tags)) {
      if (closed) parts.push({ tags, footprint: pts.slice(0, -1) });
      continue;
    }

    const kind = tags.highway ? ROAD_KINDS[tags.highway] : undefined;
    if (kind) {
      if (tags.area === 'yes') continue;
      let points = pts;
      let nodes = nodeIds;
      const ow = tags.oneway;
      if (ow === '-1') {
        points = [...pts].reverse();
        nodes = [...nodeIds].reverse();
      }
      const oneway = ow === 'yes' || ow === '1' || ow === 'true' || ow === '-1' || tags.junction === 'roundabout' || tags.highway === 'motorway';
      const lanes = Math.max(1, parseInt(tags.lanes ?? '', 10) || DEFAULT_LANES[kind] / (oneway && DEFAULT_LANES[kind] > 1 ? 2 : 1));
      roads.push({
        id, nodes, points, kind, lanes, oneway,
        maxspeedKmh: parseSpeed(tags.maxspeed, kind),
        name: tags.name,
        bridge: tags.bridge !== undefined && tags.bridge !== 'no',
        tunnel: tags.tunnel !== undefined && tags.tunnel !== 'no',
        bikeLane: ['cycleway', 'cycleway:left', 'cycleway:right', 'cycleway:both'].some((k) => ['lane', 'track', 'opposite_lane', 'opposite_track'].includes(tags[k])) || undefined,
        origin: 'real',
      });
      continue;
    }

    if (tags.natural === 'coastline') {
      coast.push(pts);
      continue;
    }
    const aKind = areaKind(tags);
    if (aKind && closed) {
      pushArea(id, aKind, pts.slice(0, -1));
      continue;
    }

    if (tags.railway && ['rail', 'subway', 'tram', 'light_rail'].includes(tags.railway)) {
      const layer = parseInt(tags.layer ?? '0', 10) || 0;
      const elevated = (tags.bridge !== undefined && tags.bridge !== 'no') || layer > 0;
      const tunnel = (tags.tunnel !== undefined && tags.tunnel !== 'no') || layer < 0 || (tags.railway === 'subway' && !elevated);
      rails.push({ id, nodes: nodeIds, points: pts, kind: tags.railway as RailKind, elevated, tunnel, routes: routesByWay.get(el.id) });
    }
  }

  attachParts(buildings, parts, masts);

  if (coast.length) {
    // coastlineWater works on a square centred at 0: shift into the tile's frame and back
    const cx = (B.x0 + B.x1) / 2;
    const cy = (B.y0 + B.y1) / 2;
    const half = Math.max(B.x1 - B.x0, B.y1 - B.y0) / 2;
    const shift = (l: Vec2[], s: number) => l.map(([x, y]) => [x + s * cx, y + s * cy] as Vec2);
    const { water, islands } = coastlineWater(coast.map((l) => shift(l, -1)), half);
    // Sea first so lakes/parks/islands draw on top of it.
    areas.unshift(
      ...water.map((polygon, k) => ({ id: `sea-${k}${tag}`, kind: 'water' as const, polygon: shift(polygon, 1), sea: true })),
      ...islands.map((polygon, k) => ({ id: `island-${k}${tag}`, kind: 'land' as const, polygon: shift(polygon, 1) })),
    );
  }

  return {
    center, radius, buildings, roads, areas, rails, signalNodes, trees, stations,
    fetchedAt: new Date().toISOString(),
    source: 'OpenStreetMap (Overpass API)',
  };
}

const MIRROR_TIMEOUT_MS = 60_000;

// ---------- static city packs (pre-built by scripts/build-city-packs.ts) ----------

export const PACK_RADIUS = 850;
export interface PackIndexEntry {
  name: string;
  lat: number;
  lon: number;
  radius: number;
  file: string;
  builtAt: string;
}
interface Pack {
  center: LatLon;
  radius: number;
  core: OsmElement[];
  extras: OsmElement[];
  stations?: OsmElement[];
}

export const packFile = (c: LatLon) => `${c.lat.toFixed(4)}_${c.lon.toFixed(4)}.json`;

const KEEP_TAGS = new Set([
  'building', 'building:levels', 'height', 'amenity', 'capacity', 'shop', 'office', 'name', 'highway', 'oneway', 'junction', 'lanes',
  'maxspeed', 'bridge', 'tunnel', 'layer', 'area', 'railway', 'natural', 'waterway', 'landuse', 'leisure', 'type',
  'public_transport', 'station', 'cycleway', 'cycleway:left', 'cycleway:right', 'cycleway:both',
  'building:part', 'min_height', 'building:min_level', 'roof:shape', 'roof:height', 'roof:levels',
  'building:colour', 'building:material', 'roof:colour', 'man_made',
]);
const r6 = (g: { lat: number; lon: number }) => ({ lat: Math.round(g.lat * 1e6) / 1e6, lon: Math.round(g.lon * 1e6) / 1e6 });

function slimNodes(e: OsmElement): number[] {
  const n = e.nodes!;
  const network = !!(e.tags?.highway || e.tags?.railway || e.tags?.natural === 'coastline');
  const closed = n.length >= 4 && n[0] === n[n.length - 1];
  return network || !closed ? n : closedStub(n.length, n[0]);
}

/** For closed non-network ways only closure matters: keep the length and the repeated first/last id. */
function closedStub(n: number, first: number): number[] {
  return Array.from({ length: n }, (_, k) => (k === 0 || k === n - 1 ? first : -k));
}

/** Drop unused tags and round coordinates to ~10 cm so packs stay small. */
/** `base` then `extra`, each element (type and id) kept once, first copy wins. */
export function addElements<T extends { type: string; id: number }>(base: T[], extra: T[]): T[] {
  const have = new Set<string>();
  return [...base, ...extra].filter((e) => {
    const k = `${e.type}${e.id}`;
    if (have.has(k)) return false;
    have.add(k);
    return true;
  });
}

export function slimElements(elements: unknown[]): OsmElement[] {
  const all = elements as OsmElement[];
  const rail = new Set(all.filter((e) => e.type === 'way' && e.tags?.railway).map((e) => e.id));
  // routes only colour the rail ways we keep: those member ids and a few tags, nothing else
  const slimRoute = (e: OsmElement): OsmElement[] => {
    const members = (e.members ?? []).filter((m) => m.type === 'way' && rail.has(m.ref!)).map(({ type, ref }) => ({ type, ref }));
    const tags = Object.fromEntries(Object.entries(e.tags!).filter(([k]) => ['type', 'route', 'colour', 'ref'].includes(k)));
    return members.length ? [{ type: e.type, id: e.id, members, tags }] : [];
  };
  return all.flatMap((e) => isRoute(e) ? slimRoute(e) : [{
    type: e.type,
    id: e.id,
    // node ids only matter for network topology (roads, rail, coastline); other closed ways just need closure
    ...(e.nodes ? { nodes: slimNodes(e) } : {}),
    ...(e.geometry ? { geometry: e.geometry.map(r6) } : {}),
    ...(e.lat !== undefined && e.lon !== undefined ? r6({ lat: e.lat, lon: e.lon }) : {}),
    ...(e.members ? { members: e.members.filter((m) => m.type === 'way').map((m) => ({ type: m.type, role: m.role, geometry: m.geometry?.map(r6) })) } : {}),
    ...(e.tags ? { tags: Object.fromEntries(Object.entries(e.tags).filter(([k]) => KEEP_TAGS.has(k))) } : {}),
  }]);
}

const baseUrl = () => ((import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/');
let packIndex: Promise<PackIndexEntry[]> | null = null;
const packs = new Map<string, Promise<Pack | null>>();

async function loadPack(c: LatLon, radius: number): Promise<Pack | null> {
  if (typeof fetch === 'undefined') return null;
  packIndex ??= fetch(`${baseUrl()}packs/index.json`).then((r) => (r.ok ? r.json() : [])).catch(() => []);
  const entry = (await packIndex).find((e) => Math.abs(e.lat - c.lat) < 1e-4 && Math.abs(e.lon - c.lon) < 1e-4 && e.radius >= radius);
  if (!entry) return null;
  if (!packs.has(entry.file)) {
    packs.set(entry.file, fetch(`${baseUrl()}packs/${entry.file}`).then((r) => (r.ok ? r.json() : null)).catch(() => null));
  }
  return packs.get(entry.file)!;
}


async function overpass(query: string, signal?: AbortSignal): Promise<{ elements: OsmElement[] }> {
  const q = encodeURIComponent(query);
  const key = `${OVERPASS_MIRRORS[0]}?data=${q}`; // cache key independent of which mirror answered
  const cache = typeof caches !== 'undefined' ? await caches.open('gcs-osm-v2').catch(() => null) : null;
  const hit = cache ? await cache.match(key) : undefined;
  if (hit) return hit.json();
  let lastError = '';
  for (const mirror of OVERPASS_MIRRORS) {
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    signal?.addEventListener('abort', onAbort);
    const timer = setTimeout(() => ctrl.abort(), MIRROR_TIMEOUT_MS);
    try {
      const r = await fetch(`${mirror}?data=${q}`, { signal: ctrl.signal });
      if (r.ok) {
        const body = await r.text(); // read fully inside the timeout window
        const json = JSON.parse(body);
        await cache?.put(key, new Response(body, { headers: { 'Content-Type': 'application/json' } })).catch(() => undefined);
        return json;
      }
      lastError = `Map data servers are busy (${r.status}).`;
    } catch (e) {
      if (signal?.aborted) throw e;
      lastError = 'Map data servers are slow or unreachable.';
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
  throw new Error(`${lastError} Try again in a moment.`);
}

/** Load the playable city: buildings, roads, rail, signals. Cached with the Cache API; tries several free mirrors. */
export async function fetchWorld(center: LatLon, radius: number, signal?: AbortSignal): Promise<WorldData> {
  const pack = await loadPack(center, radius);
  if (pack) return { ...parseOverpass({ elements: pack.core }, center, radius), source: 'OpenStreetMap (pre-built city pack)' };
  return parseOverpass(await overpass(buildOverpassQuery(center, radius, 'core'), signal), center, radius);
}

/** Load water, parks and coastline-derived sea. Optional: callers should keep going if this fails. */
export async function fetchAreas(center: LatLon, radius: number, signal?: AbortSignal): Promise<Pick<WorldData, 'areas' | 'trees'>> {
  const pack = await loadPack(center, radius);
  if (pack) {
    const w = parseOverpass({ elements: pack.extras }, center, radius);
    return { areas: w.areas, trees: w.trees };
  }
  const w = parseOverpass(await overpass(buildOverpassQuery(center, radius, 'extras'), signal), center, radius);
  return { areas: w.areas, trees: w.trees };
}

/** Rail/subway stations (small, fast query). Packs built after stations support carry them too. */
export async function fetchStations(center: LatLon, radius: number, signal?: AbortSignal): Promise<WorldData['stations']> {
  const pack = await loadPack(center, radius);
  if (pack?.stations) return parseOverpass({ elements: pack.stations }, center, radius).stations;
  return parseOverpass(await overpass(buildOverpassQuery(center, radius, 'stations'), signal), center, radius).stations;
}

export const TILE = 1000; // metres

/** Local bounds of map tile (i, j); tile (0, 0) is centred on the project origin. */
export const tileBounds = (i: number, j: number): Bounds => ({ x0: i * TILE - TILE / 2, y0: j * TILE - TILE / 2, x1: i * TILE + TILE / 2, y1: j * TILE + TILE / 2 });

/** Everything for one 1 km tile in a single Overpass request (cached like other queries). */
export async function fetchTile(center: LatLon, i: number, j: number, signal?: AbortSignal): Promise<WorldData> {
  const proj = makeProjection(center);
  const b = tileBounds(i, j);
  // Pre-built tiles for featured cities are static files: instant, and no load on public servers.
  try {
    const r = await fetch(`${baseUrl()}tiles/${packFile(center).replace('.json', '')}/${i}_${j}.json`, { signal });
    if (r.ok && (r.headers.get('content-type') ?? '').includes('json')) {
      const buf = await r.arrayBuffer();
      const tag = `@${i},${j}`;
      return await offThread({ kind: 'overpass', buf, center, radius: TILE, bounds: b, tag }, () => parseOverpass({ elements: JSON.parse(new TextDecoder().decode(buf)) }, center, TILE, b, tag));
    }
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
  }
  const sw = proj.toLatLon([b.x0, b.y0]);
  const ne = proj.toLatLon([b.x1, b.y1]);
  const q = buildOverpassQuery(center, 0, 'all', [sw.lat, sw.lon, ne.lat, ne.lon]);
  return parseOverpass(await overpass(q, signal), center, TILE, b, `@${i},${j}`);
}

import { describe, expect, it } from 'vitest';
import { addElements, buildOverpassQuery, parseMetres, parseOverpass, parsePart, slimElements } from './osm';
import { buildingGeometry } from '../render/geometry';
import { applyEdits } from '../project/edits';
import * as THREE from 'three';

const C = { lat: 41.88, lon: -87.63 };
const M = 1 / 110574;
const LON_M = 1 / (111320 * Math.cos((C.lat * Math.PI) / 180));
const ll = (x: number, y: number) => ({ lat: C.lat + y * M, lon: C.lon + x * LON_M });
let nid = 1;
const way = (id: number, x0: number, y0: number, x1: number, y1: number, tags: Record<string, string>) => {
  const g = [ll(x0, y0), ll(x1, y0), ll(x1, y1), ll(x0, y1)];
  const n = g.map(() => nid++);
  return { type: 'way', id, nodes: [...n, n[0]], geometry: [...g, g[0]], tags };
};

describe('building parts (Simple 3D Buildings)', () => {
  it('is in the live, pack and tile queries', () => {
    for (const part of ['core', 'all'] as const) {
      const q = buildOverpassQuery(C, 500, part, part === 'all' ? [41.87, -87.64, 41.88, -87.62] : undefined);
      expect(q).toContain('way["building:part"]');
      expect(q).toContain('node["man_made"~"^(mast|antenna)$"]["height"]');
    }
  });

  it('validates lengths', () => {
    expect(parseMetres('120')).toBe(120);
    expect(parseMetres(' 12.5 m')).toBe(12.5);
    expect(parseMetres("100'")).toBeCloseTo(30.48);
    expect(parseMetres('100 ft')).toBeCloseTo(30.48);
    for (const bad of [undefined, '', 'tall', '10;12', '-5', '1e3', '5000', '10-12 m', 'constructor']) expect(parseMetres(bad)).toBeUndefined();
    const sq: [number, number][] = [[0, 0], [10, 0], [10, 10], [0, 10]];
    expect(parsePart({ 'roof:shape': 'constructor', 'building:levels': '3', 'building:colour': 'toString' }, sq, 5)).toMatchObject({ roof: 'flat', height: expect.closeTo(9.6), colour: undefined });
  });

  const tower = () => [
    way(1, -20, -20, 20, 20, { building: 'office', name: 'Tower' }), // outline without height
    way(2, -20, -20, 0, 20, { 'building:part': 'yes', height: '100', 'building:colour': 'black', 'building:material': 'glass' }),
    way(3, 0, -20, 20, 20, { 'building:part': 'yes', height: '220', 'roof:shape': 'pyramidal', 'roof:height': '20', 'roof:colour': 'nonsense;#fff' }),
    way(4, -5, -5, 5, 5, { 'building:part': 'yes', min_height: '230', height: '200' }), // min above top: dropped
    { type: 'node', id: 9, ...ll(-10, 0), tags: { man_made: 'mast', height: '160' } }, // hidden below the top: dropped
    { type: 'node', id: 10, ...ll(10, 0), tags: { man_made: 'mast', height: '260' } },
  ];

  it('attaches parts and masts to one building, taking its height from the parts', () => {
    // through the pack slimming too, so packs keep everything the parser needs
    const w = parseOverpass({ elements: slimElements(tower()) }, C, 500);
    expect(w.buildings).toHaveLength(1);
    const b = w.buildings[0];
    expect(b.parts).toHaveLength(2);
    expect(b.height).toBe(200); // walls of the tallest part, not its spire
    expect(b.heightSource).toBe('osm-height');
    expect(b.parts![0]).toMatchObject({ minHeight: 0, height: 100, roof: 'flat', colour: 0x000000, glass: true });
    expect(b.parts![1]).toMatchObject({ height: 220, roof: 'pyramidal', roofHeight: 20, roofColour: undefined });
    expect(b.masts).toEqual([{ p: expect.any(Array), top: 260 }]);
  });

  it('ignores parts that cover too little of the outline (a half-loaded set at a tile edge)', () => {
    const w = parseOverpass({ elements: [way(1, -20, -20, 20, 20, { building: 'yes', height: '30' }), way(2, -20, -20, -10, 20, { 'building:part': 'yes', height: '90' })] } as never, C, 500);
    expect(w.buildings[0].parts).toBeUndefined();
    expect(w.buildings[0].height).toBe(30);
  });

  it('draws the parts instead of the outline, and stretches them with a height edit', () => {
    const w = parseOverpass({ elements: tower() } as never, C, 500);
    const top = (g: THREE.BufferGeometry) => {
      g.computeBoundingBox();
      return g.boundingBox!.max.y;
    };
    expect(top(buildingGeometry(w.buildings[0], new THREE.Color(), 0))).toBeCloseTo(260); // the mast
    const edited = applyEdits(w, [{ kind: 'setHeight', id: w.buildings[0].id, height: 100 }]).buildings[0];
    expect(edited.parts![1].height).toBeCloseTo(110);
    expect(top(buildingGeometry({ ...edited, masts: undefined }, new THREE.Color(), 0))).toBeCloseTo(110);
  });

  it('a way listed twice (tagged building and building:part) stays one building, so a placed building counts +1', () => {
    const both = way(20, -20, -20, 20, 20, { building: 'office', 'building:part': 'yes', height: '50' });
    const other = way(21, 30, 30, 50, 50, { building: 'yes' });
    const elements = slimElements([both, other, both]);
    expect(addElements(elements, slimElements([both]))).toHaveLength(2);
    const w = parseOverpass({ elements }, C, 500);
    expect(w.buildings.map((b) => b.id)).toEqual(['w20', 'w21']);
    const placed = { ...w.buildings[1], id: 'u-b-1', footprint: w.buildings[1].footprint.map(([x, y]) => [x + 40, y] as [number, number]) };
    expect(applyEdits(w, [{ kind: 'addBuilding', building: placed }]).buildings).toHaveLength(w.buildings.length + 1);
  });
});

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { Building } from '../geo/types';
import { facadeCode, L, LAYERS, roofLayer, tone, wallLayer } from './facades';

const b = (over: Partial<Building> = {}): Building => ({
  id: 'b1', footprint: [[0, 0], [10, 0], [10, 10], [0, 10]], height: 12, heightSource: 'osm-height', use: 'residential', useSource: 'osm', origin: 'real', ...over,
});

describe('facades', () => {
  it('reads material families from colours', () => {
    expect(tone(new THREE.Color(0x9a5a3c))).toBe('brick');
    expect(tone(new THREE.Color(0x6f8799))).toBe('glass');
    expect(tone(new THREE.Color(0x202020))).toBe('dark');
    expect(tone(new THREE.Color(0xbdbab3))).toBe('grey');
    expect(tone(new THREE.Color(0xf2f2f0))).toBe('light');
    expect(tone(new THREE.Color(0xd8c29a))).toBe('stone');
  });

  it('picks wall textures by style, height and colour', () => {
    const brick = new THREE.Color(0x9a5a3c);
    expect(wallLayer(b(), 12, 1, brick)).toBe(L.brickWindows);
    expect(wallLayer(b(), 6, 1, brick)).toBe(L.brickRed);
    expect(wallLayer(b(), 120, 2, new THREE.Color(0x30343a), true)).toBe(L.glassCurtain);
    expect(wallLayer(b(), 120, 2, new THREE.Color(0x101010))).toBe(L.darkTower);
    expect(wallLayer(b({ use: 'industrial' }), 8, 3, new THREE.Color(0xcac3b3))).toBeLessThan(4);
    // deterministic per building
    expect(wallLayer(b({ id: 'x' }), 30, 2, new THREE.Color(0xb8c8d9))).toBe(wallLayer(b({ id: 'x' }), 30, 2, new THREE.Color(0xb8c8d9)));
  });

  it('roofs: gravel when flat, tiles when pitched', () => {
    expect(roofLayer(b(), false, new THREE.Color(0x888888))).toBe(L.gravel);
    expect(roofLayer(b(), true, new THREE.Color(0x9c5a44))).toBe(L.terracotta);
    expect(roofLayer(b(), true, new THREE.Color(0x6b6f78))).toBe(L.slate);
  });

  it('packs style, layer and tint flag so the shader can unpack them', () => {
    for (const style of [0, 1, 2, 3, 4])
      for (let layer = 0; layer < LAYERS.length; layer++)
        for (const strong of [false, true]) {
          const c = facadeCode(style, layer, strong);
          expect(c & 7).toBe(style);
          expect((c >> 3) & 15).toBe(layer);
          expect(c >= 128).toBe(strong);
        }
    // baked facades all carry a window grid for night lights
    expect(LAYERS.slice(4, 9).every((l) => l.grid && l.lights)).toBe(true);
  });
});

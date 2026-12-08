import * as THREE from 'three';
import type { Building } from '../geo/types';
import { hash01 } from '../geo/util';
import { loadImage, pixels } from './assets';

/**
 * Building surfaces: which CC0 texture each wall and roof uses, and the building material that draws them.
 *
 * Geometry packs the choice into the aWall vertex attribute: style + 8 × layer (+ 128 when the building colour
 * must dominate: proposed buildings and "highlight estimated data"). Styles: 0 roof, 1 punched windows,
 * 2 glass tower, 3 blank (industrial, parking), 4 shops on the ground floor.
 */
interface Layer {
  dir: string;
  /** tile size in metres (width, height); roofs use width for both */
  tile: [number, number];
  /** how much the building colour (land use, mapped colour) tints the texture */
  tint: number;
  /** whole-facade textures with baked windows: window columns and storeys per tile */
  grid?: [number, number];
  /** night window light: 'map' = the lights-on emissive map, 'dark' / 'light' = windows are the darker / lighter pixels */
  lights?: 'map' | 'dark' | 'light';
}

export const LAYERS: Layer[] = [
  { dir: 'brick_red', tile: [2.4, 1.2], tint: 0.15 },
  { dir: 'brick_white', tile: [1.6, 1.6], tint: 1 },
  { dir: 'concrete', tile: [3.2, 1.6], tint: 1 },
  { dir: 'plaster', tile: [4, 4], tint: 1 },
  // storeys ~3.1 m (homes) and ~3.6-3.8 m (offices), keeping each texture's own proportions
  { dir: 'facade_brick_windows', tile: [16, 18.6], tint: 0.12, grid: [6, 6], lights: 'map' },
  { dir: 'facade_dark_tower', tile: [43.2, 43.2], tint: 0.15, grid: [8, 12], lights: 'map' },
  { dir: 'facade_glass_curtain', tile: [38, 38], tint: 0.35, grid: [16, 10], lights: 'light' },
  { dir: 'facade_office_grid', tile: [30.4, 30.4], tint: 0.2, grid: [14, 8], lights: 'dark' },
  { dir: 'facade_stone_mullion', tile: [43.2, 43.2], tint: 0.15, grid: [16, 12], lights: 'map' },
  { dir: 'roof_gravel', tile: [3, 3], tint: 0.6 },
  { dir: 'roof_tiles_slate', tile: [2.9, 2.9], tint: 0.3 },
  { dir: 'roof_tiles_terracotta', tile: [2.9, 2.9], tint: 0.2 },
];
export const L = { brickRed: 0, brickWhite: 1, concrete: 2, plaster: 3, brickWindows: 4, darkTower: 5, glassCurtain: 6, officeGrid: 7, stoneMullion: 8, gravel: 9, slate: 10, terracotta: 11 } as const;
/** first layer with baked windows; layers FIRST_FACADE..FIRST_FACADE+4 have a window-light layer each */
const FIRST_FACADE = 4;

type Tone = 'brick' | 'glass' | 'dark' | 'stone' | 'light' | 'grey' | 'other';
/** Rough material family of a facade colour (mapped building:colour / material, or the land-use colour). */
export function tone(c: THREE.Color): Tone {
  const hsl = c.getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace); // judged as seen, not in linear light
  const h = hsl.h * 360;
  if (hsl.l < 0.22) return 'dark';
  if (hsl.s < 0.1) return hsl.l > 0.8 ? 'light' : 'grey';
  if (h >= 185 && h <= 235 && hsl.l < 0.65) return 'glass';
  if ((h < 35 || h > 340) && hsl.s > 0.25 && hsl.l < 0.7) return 'brick';
  if (h >= 25 && h <= 60 && hsl.l >= 0.55) return 'stone';
  if (hsl.l > 0.72) return 'light';
  return 'other';
}

const pick = <T>(id: string, salt: string, list: T[]) => list[Math.floor(hash01(id + salt) * list.length)];

/** Wall texture layer for a building (or one of its mapped parts). */
export function wallLayer(b: Building, height: number, style: number, color: THREE.Color, glass?: boolean): number {
  const t = glass ? 'glass' : tone(color);
  if (style === 2) {
    if (t === 'glass') return L.glassCurtain;
    if (t === 'dark') return L.darkTower;
    if (t === 'brick' || t === 'stone') return L.stoneMullion;
    return pick(b.id, 't', [L.glassCurtain, L.officeGrid, L.darkTower, L.officeGrid, L.stoneMullion, L.glassCurtain]);
  }
  if (style === 3) return t === 'brick' ? L.brickRed : pick(b.id, 'i', [L.concrete, L.concrete, L.plaster]);
  // homes and mid-rise blocks: brick apartment fronts from about three storeys, plain walls with drawn windows below
  if (t === 'brick') return height >= 9 ? L.brickWindows : L.brickRed;
  if (t === 'grey' || t === 'dark') return L.concrete;
  if (height > 30) return pick(b.id, 'm', [L.officeGrid, L.brickWindows, L.stoneMullion, L.brickWindows]);
  if (height >= 12) return pick(b.id, 'm', [L.brickWindows, L.plaster, L.brickWhite, L.brickWindows, L.concrete]);
  return pick(b.id, 'w', t === 'light' || t === 'stone' ? [L.plaster, L.plaster, L.brickWhite] : [L.plaster, L.brickWhite, L.concrete]);
}

/** Roof texture layer: gravel on flat roofs, slate or terracotta tiles on pitched ones. */
export function roofLayer(b: Building, pitched: boolean, roof: THREE.Color): number {
  if (!pitched) return L.gravel;
  const t = tone(roof);
  return t === 'brick' ? L.terracotta : t === 'grey' || t === 'dark' ? L.slate : pick(b.id, 'r', [L.slate, L.terracotta]);
}

export const facadeCode = (style: number, layer: number, strong: boolean) => style + 8 * layer + (strong ? 128 : 0);

// ---------- textures ----------

export interface FacadeTextures {
  color: THREE.DataArrayTexture;
  lights: THREE.DataArrayTexture;
  /** mean linear luminance of each colour layer, so tinting can keep the building colour's brightness */
  mean: number[];
}

const N = 512;

/**
 * All facade and roof textures in two texture arrays (one draw call keeps sampling any of them):
 * colour (rgb, ambient occlusion baked in) with roughness in alpha, and night window light for the baked facades.
 */
export async function loadFacadeTextures(): Promise<FacadeTextures> {
  const color = new Uint8Array(N * N * 4 * LAYERS.length);
  const lights = new Uint8Array(N * N * 4 * 5);
  const mean = LAYERS.map(() => 0);
  const lin = Array.from({ length: 256 }, (_, v) => new THREE.Color().setRGB(v / 255, 0, 0, THREE.SRGBColorSpace).r);
  await Promise.all(LAYERS.map(async (layer, i) => {
    const base = `textures/${layer.dir}/`;
    const [c, orm, em] = await Promise.all([loadImage(`${base}color.webp`), loadImage(`${base}orm.webp`), layer.lights === 'map' ? loadImage(`${base}emissive.webp`) : null]);
    const cp = pixels(c, N, N);
    const op = pixels(orm, N, N);
    const ep = em ? pixels(em, N, N) : null;
    const li = i - FIRST_FACADE;
    for (let y = 0; y < N; y++) {
      // canvas rows are top first, texture rows bottom first
      const src = (N - 1 - y) * N * 4;
      const dst = i * N * N * 4 + y * N * 4;
      for (let x = 0; x < N * 4; x += 4) {
        const ao = 0.35 + 0.65 * (op[src + x] / 255);
        color[dst + x] = cp[src + x] * ao;
        color[dst + x + 1] = cp[src + x + 1] * ao;
        color[dst + x + 2] = cp[src + x + 2] * ao;
        color[dst + x + 3] = op[src + x + 1];
        mean[i] += (0.299 * lin[color[dst + x] | 0] + 0.587 * lin[color[dst + x + 1] | 0] + 0.114 * lin[color[dst + x + 2] | 0]) / (N * N);
        if (!layer.lights) continue;
        const o = li * N * N * 4 + y * N * 4 + x;
        if (ep) {
          lights[o] = ep[src + x];
          lights[o + 1] = ep[src + x + 1];
          lights[o + 2] = ep[src + x + 2];
        } else {
          // windows are the darker (or lighter) pixels of the daytime facade
          const l = (cp[src + x] * 0.3 + cp[src + x + 1] * 0.59 + cp[src + x + 2] * 0.11) / 255;
          const m = layer.lights === 'dark' ? 1 - smooth(l, 0.55, 0.68) : smooth(l, 0.12, 0.22);
          lights[o] = lights[o + 1] = lights[o + 2] = 175 * m;
        }
        lights[o + 3] = 255;
      }
    }
  }));
  const arr = (data: Uint8Array, depth: number, srgb: boolean) => {
    const t = new THREE.DataArrayTexture(data, N, N, depth);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = 4;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.needsUpdate = true;
    return t;
  };
  return { color: arr(color, LAYERS.length, true), lights: arr(lights, 5, true), mean };
}

const smooth = (x: number, a: number, b: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// ---------- material ----------

const glslFloats = (v: number[]) => `float[${v.length}](${v.map((x) => x.toFixed(3)).join(', ')})`;

/**
 * The building material shared by detailed and city-ring buildings. Without textures (Low, or until they load,
 * or if they fail) it draws the procedural facades; `textured` builds the texture path in, switched on by
 * setFacadeTextures without recompiling.
 */
export function makeBuildingMaterial(u: { night: { value: number }; lit: { value: number } }, textured: boolean): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0.04 });
  const blank = new THREE.DataArrayTexture(new Uint8Array(4), 1, 1, 1);
  blank.needsUpdate = true;
  const tex = { tFacade: { value: blank }, tLights: { value: blank }, uTex: { value: 0 }, uMean: { value: LAYERS.map(() => 0.5) } };
  mat.userData.facade = tex;
  if (textured) mat.defines = { FACADE_TEX: 1 };
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = u.night;
    shader.uniforms.uLit = u.lit;
    Object.assign(shader.uniforms, tex);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aWall;\nattribute vec2 aFacade;\nvarying float vWall;\nvarying vec2 vFacade;\nvarying vec3 vWorldP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWall = aWall;\nvFacade = aFacade;\nvWorldP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uNight;
        uniform float uLit;
        varying float vWall;
        varying vec2 vFacade;
        varying vec3 vWorldP;
        float gLit;
        vec3 gLitCol;
        float gRough;
        float gMetal;
        #ifdef FACADE_TEX
          uniform highp sampler2DArray tFacade;
          uniform highp sampler2DArray tLights;
          uniform float uTex;
          uniform float uMean[${LAYERS.length}];
          const float TILE_W[${LAYERS.length}] = ${glslFloats(LAYERS.map((l) => l.tile[0]))};
          const float TILE_H[${LAYERS.length}] = ${glslFloats(LAYERS.map((l) => l.tile[1]))};
          const float TINT[${LAYERS.length}] = ${glslFloats(LAYERS.map((l) => l.tint))};
          const float GRID_X[5] = ${glslFloats(LAYERS.slice(FIRST_FACADE, FIRST_FACADE + 5).map((l) => l.grid![0]))};
          const float GRID_Y[5] = ${glslFloats(LAYERS.slice(FIRST_FACADE, FIRST_FACADE + 5).map((l) => l.grid![1]))};
        #endif
        float hash12(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        // warm incandescent, neutral, cool office light, and the odd blue television glow
        vec3 roomLight(float r) {
          return r < 0.42 ? vec3(1.0, 0.68, 0.38) : r < 0.72 ? vec3(1.0, 0.83, 0.6) : r < 0.94 ? vec3(0.8, 0.88, 1.0) : vec3(0.3, 0.38, 0.75);
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        gLit = 0.0;
        gLitCol = vec3(1.0, 0.8, 0.48);
        gRough = roughness;
        gMetal = metalness;
        int code = int(vWall + 0.5);
        int style = code & 7;
        float seed = fract(dot(vColor.rgb, vec3(13.1, 71.7, 7.3)) * 43.7);
        bool done = false;
        #ifdef FACADE_TEX
        if (uTex > 0.5) {
          done = true;
          int layer = (code >> 3) & 15;
          bool strong = code >= 128;
          vec2 uv = style == 0 ? vec2(vWorldP.x, -vWorldP.z) / TILE_W[layer] : vec2(vFacade.x / TILE_W[layer] + seed * 7.0, vFacade.y / TILE_H[layer]);
          vec4 tx = texture(tFacade, vec3(uv, float(layer)));
          // the building colour tints the texture: a lot on plain render, a little on brick and glass,
          // and strongly for proposed buildings and highlighted estimates so they stay readable. The texture's
          // light and dark are taken relative to its mean, so tinted walls keep the building colour (brick, tan,
          // the region's palette) instead of the pale texture's near-white
          // (a little more saturated than mapped, as the blue sky light would otherwise grey it out)
          float tl = dot(tx.rgb, vec3(0.299, 0.587, 0.114));
          vec3 paint = strong ? diffuseColor.rgb : max(mix(vec3(dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114))), diffuseColor.rgb, 1.4), 0.0);
          diffuseColor.rgb = mix(tx.rgb, paint * (tl / uMean[layer]), strong ? 0.8 : TINT[layer]) * (style == 0 ? 0.56 : 1.0);
          gRough = tx.a;
          bool baked = layer >= ${FIRST_FACADE} && layer < ${FIRST_FACADE + 5} && style != 0;
          bool shop = (style == 4 || style == 2) && vFacade.y < 4.4;
          if (baked) {
            // glass in the facade photos reflects the sky
            gMetal = (1.0 - tx.a) * 0.35;
            int li = layer - ${FIRST_FACADE};
            vec2 grid = vec2(GRID_X[li], GRID_Y[li]);
            vec2 cell = floor(uv * grid);
            float fade = 1.0 - smoothstep(0.35, 0.9, max(fwidth(uv.x * grid.x), fwidth(uv.y * grid.y)));
            // offices empty out at night faster than homes
            float share = uLit * (layer == ${L.brickWindows} ? 1.0 : 0.62);
            // offices light up in runs of windows (one open-plan floor area), homes window by window
            float run = layer == ${L.brickWindows} ? 0.0 : 0.7;
            vec2 room = vec2(floor(cell.x / 4.0), cell.y);
            float r = mix(hash12(cell + seed * 91.7), hash12(room + seed * 37.1), run);
            float on = step(r, share) * (0.4 + 0.7 * hash12(mix(cell, room, run) + 5.3));
            vec3 win = uNight > 0.01 ? texture(tLights, vec3(uv, float(li))).rgb : vec3(0.0);
            // masks drawn from the daytime facade have no room inside: brighter towards the ceiling lights
            float inside = layer == ${L.glassCurtain} || layer == ${L.officeGrid} ? mix(0.4, 1.0, smoothstep(0.05, 0.95, fract(uv.y * grid.y))) : 1.0;
            gLit = mix(share * 0.7, on * inside, fade);
            gLitCol = win * mix(vec3(1.0), roomLight(hash12(mix(cell, room, run) + 2.1)) * 1.3, 0.55 * fade);
          } else if (style != 0 && style != 3 && !shop && vFacade.y > 2.8) {
            // plain walls: punched windows (1.5 m x 1.9 m) on a 3.4 m x 3.2 m storey grid, with frame, mullion and sill
            vec2 cell = vec2(vFacade.x / 3.4, (vFacade.y - 0.8) / 3.2);
            vec2 f = fract(cell);
            vec2 id = floor(cell);
            float fade = 1.0 - smoothstep(0.2, 0.55, max(fwidth(cell.x), fwidth(cell.y)));
            float opening = step(0.28, f.x) * step(f.x, 0.72) * step(0.24, f.y) * step(f.y, 0.84);
            float pane = step(0.3, f.x) * step(f.x, 0.7) * step(0.265, f.y) * step(f.y, 0.82) * (1.0 - step(abs(f.x - 0.5), 0.008));
            float sill = step(0.26, f.x) * step(f.x, 0.74) * step(0.2, f.y) * step(f.y, 0.24);
            float g = hash12(id + seed);
            // glass: dark room behind, some curtains; the top of the opening sits in the reveal's shadow
            vec3 glass = mix(vec3(0.035, 0.045, 0.055), vec3(0.32, 0.3, 0.27), step(0.78, g) * 0.6) * mix(0.55, 1.0, smoothstep(0.84, 0.76, f.y));
            diffuseColor.rgb *= 1.0 - 0.35 * (opening - pane) * fade; // frame and reveal
            diffuseColor.rgb = mix(diffuseColor.rgb, glass, pane * fade);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.55), sill * fade * 0.5);
            gRough = mix(gRough, 0.05 + 0.15 * g, pane * fade);
            gMetal = mix(gMetal, 0.45, pane * fade);
            float r = hash12(id + seed * 91.7);
            // lit rooms: brighter towards the ceiling, curtains dim some to a glow
            float room = (0.3 + 0.55 * hash12(id + 5.3)) * mix(0.45, 1.0, smoothstep(0.3, 0.8, f.y)) * (g > 0.78 ? 0.5 : 1.0);
            gLit = mix(uLit * 0.25, pane * step(r, uLit) * room, fade);
            gLitCol = roomLight(hash12(id + 2.1));
          }
          if (shop && style != 0) {
            // ground floor: shop windows or lobby glass in thin frames, lit warm after dark
            float bay = vFacade.x / 4.2 + seed * 3.0;
            float frame = step(0.94, fract(bay)) * (1.0 - smoothstep(0.3, 0.7, fwidth(bay)));
            float band = step(0.3, vFacade.y) * step(vFacade.y, 3.5);
            float fascia = step(3.5, vFacade.y) * step(vFacade.y, 4.4);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.06, 0.07, 0.075), band * (1.0 - frame));
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16), band * frame + fascia * 0.6);
            gRough = mix(gRough, 0.06, band * (1.0 - frame));
            gMetal = mix(gMetal, 0.55, band * (1.0 - frame));
            // some shops closed; lit ones dimmer near the floor (counters, shelves) and varied from bay to bay
            float open = step(0.35, hash12(vec2(floor(bay), seed * 17.0)));
            gLit = band * (1.0 - frame) * open * (0.2 + 0.4 * hash12(vec2(floor(bay), seed + 4.0))) * mix(0.35, 1.0, smoothstep(0.4, 3.2, vFacade.y));
            gLitCol = mix(vec3(1.0, 0.78, 0.5), vec3(0.9, 0.95, 1.0), step(0.7, hash12(vec2(floor(bay), 3.0))));
          }
        }
        #endif
        if (!done) {
          if (style == 2) {
            // glass curtain wall: tinted glass, thin mullions, floor bands
            vec2 cell = vec2(vFacade.x / 1.6, vFacade.y / 3.6);
            vec2 f = fract(cell);
            float fade = 1.0 - smoothstep(0.25, 0.7, max(fwidth(cell.x), fwidth(cell.y)));
            float mull = max(step(0.92, f.x), step(0.9, f.y)) * fade;
            // dark mapped facades (OSM building:colour) get dark glass; the land-use palette is all light, so it is unchanged
            vec3 glass = mix(vec3(0.32, 0.44, 0.56), vec3(0.62, 0.74, 0.84), smoothstep(0.0, 140.0, vFacade.y)) * mix(0.3, 1.0, smoothstep(0.1, 0.55, dot(diffuseColor.rgb, vec3(0.3333))));
            diffuseColor.rgb = mix(mix(diffuseColor.rgb, glass, 0.72), vec3(0.82, 0.85, 0.88), mull * 0.6);
            float r = fract(sin(dot(floor(cell * vec2(0.5, 1.0)) + vColor.rg * 97.0, vec2(12.9898, 78.233))) * 43758.5453);
            // far away, single windows alias into static; blend to their average glow instead
            gLit = mix(uLit * 0.3, (1.0 - mull) * step(1.0 - uLit, r) * 0.8, fade);
          } else if (style == 4 && vFacade.y < 4.2) {
            // ground-floor shopfront: tall glass bays with thin frames, warm light after dark
            vec2 cell = vec2(vFacade.x / 4.0, 0.0);
            float fx = fract(cell.x);
            float frame = step(0.94, fx) * (1.0 - smoothstep(0.3, 0.7, fwidth(cell.x)));
            float glassBand = step(0.35, vFacade.y) * step(vFacade.y, 3.6);
            diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.22, 0.28, 0.33), vec3(0.15), frame), glassBand * 0.85);
            gLit = glassBand * (1.0 - frame) * 0.9;
          } else if (style != 0 && style != 3 && vFacade.y > 2.8) {
            vec2 cell = vec2(vFacade.x / 3.4, (vFacade.y - 0.8) / 3.2);
            vec2 f = fract(cell);
            float rawWin = step(0.2, f.x) * step(f.x, 0.8) * step(0.3, f.y) * step(f.y, 0.85);
            // fade the daytime window grid where it would alias into noise; lit windows stay as city lights
            float fade = 1.0 - smoothstep(0.2, 0.55, max(fwidth(cell.x), fwidth(cell.y)));
            float win = rawWin * fade;
            float r = fract(sin(dot(floor(cell) + vColor.rg * 97.0, vec2(12.9898, 78.233))) * 43758.5453);
            gLit = mix(uLit * 0.25, rawWin * step(1.0 - uLit, r), fade);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.17, 0.21, 0.28), win * 0.45);
          }
        }`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = gMetal;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += gLitCol * gLit * uNight * (done ? 0.85 : 1.1);');
  };
  return mat;
}

/** Switch a building material to its textured facades (no recompile: the texture path is already built in). */
export function setFacadeTextures(mat: THREE.Material, t: FacadeTextures) {
  const u = mat.userData.facade as { tFacade: { value: THREE.Texture }; tLights: { value: THREE.Texture }; uTex: { value: number }; uMean: { value: number[] } } | undefined;
  if (!u || !(mat as THREE.MeshStandardMaterial).defines?.FACADE_TEX) return;
  u.tFacade.value = t.color;
  u.tLights.value = t.lights;
  u.uMean.value = t.mean;
  u.uTex.value = 1;
}

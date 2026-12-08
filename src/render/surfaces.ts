import * as THREE from 'three';
import { LANE_WIDTH } from '../sim/graph';
import { noiseTexture } from './materials';

/**
 * Ground surfaces: streets (asphalt, paint, paving, kerbs, tracks, bridge stone), grass and water.
 * Photo textures (CC0, public/assets/textures) load after the map is up; until then, or if they fail, the
 * shaders sample a 1×1 neutral texture and the surfaces keep their flat colours. Textures are mapped in world
 * metres so neighbouring strips line up seamlessly.
 */

const base = () => ((import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/');

interface Tex {
  map: { value: THREE.Texture };
  /** Average colour of `map`, so the photo only adds detail and the vertex colour keeps the tone. */
  mean: { value: THREE.Vector3 };
  nrm: { value: THREE.Texture };
}

const flat = (r: number, g: number, b: number) => {
  const t = new THREE.DataTexture(new Uint8Array([r, g, b, 255]), 1, 1);
  t.needsUpdate = true;
  return t;
};
const WHITE = flat(255, 255, 255);
const FLAT_N = flat(128, 128, 255);
const tex = (): Tex => ({ map: { value: WHITE }, mean: { value: new THREE.Vector3(1, 1, 1) }, nrm: { value: FLAT_N } });

export interface SurfaceUniforms {
  wet: { value: number };
  time: { value: number };
}

/** Region rules for paint: yellow centre lines (North America), driving side, dash period. */
export function paintRules(region?: string, driveLeft = false): THREE.Vector4 {
  const yellow = region === 'us' || region === 'ca' ? 1 : 0;
  return new THREE.Vector4(yellow, driveLeft ? 1 : 0, yellow ? 12 : 9, 0);
}

export class Surfaces {
  readonly street: THREE.MeshStandardMaterial;
  readonly grass: THREE.MeshStandardMaterial;
  readonly water: THREE.MeshStandardMaterial;
  readonly shore: THREE.MeshStandardMaterial;
  readonly paved: THREE.MeshStandardMaterial;
  readonly paint = { value: paintRules() };
  private plaza = tex();
  private asphalt = tex();
  private slabs = tex();
  private grassT = tex();
  private loading = false;

  constructor(private u: SurfaceUniforms, private detail: 'low' | 'medium' | 'high') {
    this.street = this.makeStreet();
    this.grass = this.makeGrass();
    this.water = this.makeWater();
    this.shore = this.makeShore();
    this.paved = this.makePaved();
  }

  /** Fetch the photo textures (once). Low quality keeps flat colours. */
  load(renderer: THREE.WebGLRenderer) {
    if (this.loading || this.detail === 'low') return;
    this.loading = true;
    const loader = new THREE.TextureLoader();
    const aniso = Math.min(renderer.capabilities.getMaxAnisotropy(), this.detail === 'high' ? 4 : 2);
    const one = (path: string, color: boolean) =>
      new Promise<THREE.Texture>((res, rej) =>
        loader.load(`${base()}assets/textures/${path}`, (t) => {
          t.wrapS = t.wrapT = THREE.RepeatWrapping;
          t.anisotropy = aniso;
          if (color) t.colorSpace = THREE.SRGBColorSpace;
          res(t);
        }, undefined, rej),
      );
    const set = async (dst: Tex, dir: string, normal: boolean) => {
      try {
        const [m, n] = await Promise.all([one(`${dir}/color.webp`, true), normal ? one(`${dir}/normal.webp`, false) : Promise.resolve(FLAT_N)]);
        dst.mean.value.copy(meanColor(m.image as CanvasImageSource));
        dst.map.value = m;
        dst.nrm.value = n;
      } catch {
        // keep the flat colours
      }
    };
    const nrm = this.detail === 'high';
    void set(this.asphalt, 'asphalt', nrm);
    void set(this.slabs, 'sidewalk_slabs', nrm);
    void set(this.grassT, 'grass', false);
    void set(this.plaza, 'plaza_paving', false);
  }

  private makeStreet() {
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, {
        uWet: this.u.wet, tNoise: { value: noiseTexture() }, uPaint: this.paint,
        tAsph: this.asphalt.map, uAsphMean: this.asphalt.mean, tAsphN: this.asphalt.nrm,
        tSlab: this.slabs.map, uSlabMean: this.slabs.mean, tSlabN: this.slabs.nrm,
      });
      s.vertexShader = s.vertexShader
        .replace('#include <common>', `#include <common>
          attribute vec2 aUV; attribute vec4 aJunc; attribute vec4 aLane;
          varying vec2 vUV2; varying vec4 vJunc; varying vec4 vLane; varying vec3 vWPos; varying float vUp;`)
        .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
          vUV2 = aUV; vJunc = aJunc; vLane = aLane; vUp = normal.y;
          vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', `#include <common>
          ${STREET_FUNCS}`)
        .replace('#include <color_fragment>', `#include <color_fragment>
          ${STREET_COLOR}`)
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;')
        .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = gMetal;')
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
          ${DETAIL_NORMAL}`);
    };
    m.customProgramCacheKey = () => 'street1';
    return m;
  }

  private makeGrass() {
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, { tNoise: { value: noiseTexture() }, tGrass: this.grassT.map, uGrassMean: this.grassT.mean, uWet: this.u.wet });
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
        .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', `#include <common>
          uniform sampler2D tNoise; uniform sampler2D tGrass; uniform vec3 uGrassMean; uniform float uWet; varying vec3 vWPos;`)
        .replace('#include <color_fragment>', `#include <color_fragment>
          {
            vec2 p = vWPos.xz;
            // two scales of the photo, the larger one turned, so the repeat never lines up
            vec3 g1 = texture2D(tGrass, p / 1.6).rgb / uGrassMean;
            vec3 g2 = texture2D(tGrass, mat2(0.8, -0.6, 0.6, 0.8) * p / 5.3).rgb / uGrassMean;
            vec3 g = mix(g1, g2, 0.45);
            // large patches: drier, lusher and worn areas
            float n1 = texture2D(tNoise, p * 0.012).r;
            float n2 = texture2D(tNoise, p * 0.045 + 0.31).r;
            vec3 dry = vec3(1.12, 1.04, 0.78);
            vec3 lush = vec3(0.86, 0.98, 0.84);
            vec3 tint = mix(lush, dry, smoothstep(0.35, 0.75, n1 * 0.7 + n2 * 0.3));
            diffuseColor.rgb *= g * tint * (0.9 + 0.2 * n2);
            diffuseColor.rgb *= mix(1.0, 0.72, uWet);
          }`);
    };
    m.customProgramCacheKey = () => 'grass1';
    return m;
  }

  /** The open ground between streets and blocks (squares, yards, lots): worn paving that fades out with distance. */
  private makePaved() {
    const m = new THREE.MeshStandardMaterial({ color: 0xcfc8bb, roughness: 0.95 });
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, { tNoise: { value: noiseTexture() }, tPlaza: this.plaza.map, uPlazaMean: this.plaza.mean, uWet: this.u.wet });
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
        .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', `#include <common>
          uniform sampler2D tNoise; uniform sampler2D tPlaza; uniform vec3 uPlazaMean; uniform float uWet; varying vec3 vWPos;`)
        .replace('#include <color_fragment>', `#include <color_fragment>
          {
            vec2 p = vWPos.xz;
            vec3 t = texture2D(tPlaza, p / 3.5).rgb / uPlazaMean;
            t = mix(vec3(dot(t, vec3(0.3, 0.59, 0.11))), t, 0.5);
            // the photo fades into broad weathering where its repeat would show
            float far = smoothstep(0.01, 0.06, length(fwidth(p / 3.5)));
            float n = texture2D(tNoise, p * 0.017).r;
            diffuseColor.rgb *= mix(t, vec3(1.0), 0.55 + far * 0.35) * (0.9 + 0.2 * n);
            diffuseColor.rgb *= mix(1.0, 0.6, uWet);
          }`);
    };
    m.customProgramCacheKey = () => 'paved1';
    return m;
  }

  private makeWater() {
    const m = new THREE.MeshStandardMaterial({ color: 0x14282c, roughness: 0.06, metalness: 0, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, { tWaves: { value: waveNormals() }, uTime: this.u.time, uWet: this.u.wet });
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
        .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', `#include <common>
          uniform sampler2D tWaves; uniform float uTime; uniform float uWet; varying vec3 vWPos;
          vec2 hash2(vec2 p) { p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3))); return fract(sin(p) * 43758.5453); }`)
        .replace('#include <color_fragment>', `#include <color_fragment>
          {
            // a touch of silt colour in the deep body, darker straight down, lighter at grazing angles
            float n = texture2D(tWaves, vWPos.xz * 0.004).b;
            diffuseColor.rgb *= 0.85 + 0.3 * n;
          }`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
          {
            vec2 p = vWPos.xz;
            float t = uTime;
            vec2 a = texture2D(tWaves, p / 13.0 + vec2(t * 0.011, t * 0.007)).xy * 2.0 - 1.0;
            vec2 b = texture2D(tWaves, mat2(0.8, -0.6, 0.6, 0.8) * p / 31.0 - vec2(t * 0.006, -t * 0.009)).xy * 2.0 - 1.0;
            vec2 slope = (a * 0.55 + b * 0.45) * 0.32;
            // rain: expanding rings in a jittered grid
            if (uWet > 0.01) {
              vec2 cell = floor(p / 1.3);
              for (int k = 0; k < 4; k++) {
                vec2 c = cell + vec2(k % 2, k / 2);
                vec2 h = hash2(c);
                vec2 o = (c + h) * 1.3;
                float ph = fract(t * 0.9 + h.x * 7.0);
                vec2 d = p - o;
                float r = length(d);
                float ring = sin((r - ph * 0.9) * 28.0) * smoothstep(0.25, 0.0, abs(r - ph * 0.9)) * (1.0 - ph);
                slope += (d / max(r, 1e-3)) * ring * 0.35 * uWet;
              }
            }
            // fade the ripples with distance (pixel footprint), so far water reads as a calm mirror
            float fw = clamp(length(fwidth(p)) * 0.08, 0.0, 1.0);
            slope *= 1.0 - fw * 0.85;
            vec3 nW = normalize(vec3(slope.x, 1.0, slope.y));
            normal = normalize((viewMatrix * vec4(nW, 0.0)).xyz);
          }`);
    };
    m.customProgramCacheKey = () => 'water1';
    return m;
  }

  /** Lighter, greener water near the shore (shallows), fading out a few metres from the bank. */
  private makeShore() {
    const m = new THREE.MeshStandardMaterial({ color: 0x5d7a6a, roughness: 0.3, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6 });
    m.onBeforeCompile = (s) => {
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec2 aUV; varying float vEdge;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvEdge = aUV.y;');
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vEdge;')
        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= step(0.0, vEdge) * 0.55 * pow(1.0 - clamp(vEdge / 6.0, 0.0, 1.0), 1.6);');
    };
    m.customProgramCacheKey = () => 'shore1';
    return m;
  }
}

/** Average colour of an image (sampled down to 64×64), in linear RGB. */
function meanColor(img: CanvasImageSource): THREE.Vector3 {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const x = c.getContext('2d', { willReadFrequently: true })!;
    x.drawImage(img, 0, 0, 64, 64);
    const d = x.getImageData(0, 0, 64, 64).data;
    const s = new THREE.Vector3();
    const c3 = new THREE.Color();
    for (let i = 0; i < d.length; i += 4) {
      c3.setRGB(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255, THREE.SRGBColorSpace); // to linear
      s.x += c3.r / 4096;
      s.y += c3.g / 4096;
      s.z += c3.b / 4096;
    }
    return s.max(new THREE.Vector3(0.02, 0.02, 0.02));
  } catch {
    return new THREE.Vector3(1, 1, 1);
  }
}

let waves: THREE.Texture | undefined;
/** Tileable wave slopes (xy) from the shared value noise, plus a broad mottling channel (b). */
function waveNormals(): THREE.Texture {
  if (waves) return waves;
  const src = noiseTexture().image as HTMLCanvasElement;
  const N = src.width;
  const d = src.getContext('2d')!.getImageData(0, 0, N, N).data;
  const h = (i: number, j: number) => d[((((j + N) % N) * N + ((i + N) % N)) * 4) + 1] / 255;
  const out = new Uint8Array(N * N * 4);
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const dx = (h(i + 1, j) - h(i - 1, j)) * 4;
      const dy = (h(i, j + 1) - h(i, j - 1)) * 4;
      const k = (j * N + i) * 4;
      out[k] = Math.max(0, Math.min(255, 128 + dx * 127));
      out[k + 1] = Math.max(0, Math.min(255, 128 + dy * 127));
      out[k + 2] = d[(j * N + i) * 4];
      out[k + 3] = 255;
    }
  waves = new THREE.DataTexture(out, N, N);
  waves.wrapS = waves.wrapT = THREE.RepeatWrapping;
  waves.magFilter = THREE.LinearFilter;
  waves.minFilter = THREE.LinearMipmapLinearFilter;
  waves.generateMipmaps = true;
  waves.needsUpdate = true;
  return waves;
}

const LW = LANE_WIDTH.toFixed(2);

/** Shared helpers and varyings of the street shader. */
const STREET_FUNCS = `
uniform float uWet; uniform sampler2D tNoise; uniform vec4 uPaint;
uniform sampler2D tAsph; uniform vec3 uAsphMean; uniform sampler2D tAsphN;
uniform sampler2D tSlab; uniform vec3 uSlabMean; uniform sampler2D tSlabN;
varying vec2 vUV2; varying vec4 vJunc; varying vec4 vLane; varying vec3 vWPos; varying float vUp;
float gRough; float gMetal; float gPaint; float gPuddle; vec2 gNrm;
// antialiased band |x| < hw, fading to its average coverage once it is thinner than a pixel
float band(float x, float hw, float fw) {
  float w = max(fw, 1e-4);
  float c = clamp((hw - abs(x)) / w + 0.5, 0.0, 1.0);
  return mix(c, min(1.0, 2.0 * hw / w) * 0.5, smoothstep(0.5, 2.0, w / (2.0 * hw)));
}
// dashes along u: on for len of every period
float dash(float u, float period, float len, float fw) {
  float x = mod(u, period);
  float c = clamp(min(x, len - x) / max(fw, 1e-4) + 0.5, 0.0, 1.0);
  return mix(c, len / period, smoothstep(0.1, 0.6, fw / len));
}
// a straight-ahead arrow in a lane, pointing toward y = 0 (x across, y along, metres)
float arrow(vec2 q, vec2 fw) {
  float head = step(0.0, q.y) * step(q.y, 1.8) * step(abs(q.x), 0.5 * (q.y / 1.8));
  float shaft = step(1.8, q.y) * step(q.y, 5.0) * step(abs(q.x), 0.09);
  return clamp(head + shaft, 0.0, 1.0);
}
`;

/** Per-surface albedo, roughness and paint; runs after the vertex colour. */
const STREET_COLOR = `
{
  vec2 p = vWPos.xz;
  float style = floor(vLane.w + 0.5);
  float u = vUV2.x;
  float v = vUV2.y;
  float hw = vLane.x;
  // derivatives in uniform control flow
  float fu = fwidth(u);
  float fv = fwidth(v);
  float grain = texture2D(tNoise, p * 0.35).g;
  float patches = texture2D(tNoise, p * 0.021).r;
  gRough = 0.88; gMetal = 0.0; gPaint = 0.0; gNrm = vec2(0.0);
  vec3 col = diffuseColor.rgb;
  float top = step(0.5, abs(vUp));
  // photos are sampled only where they are used (style is constant across each strip)
  if (style < 0.5 || style == 3.0 || style == 8.0) {
    // asphalt: photo detail (the macro noise hides its repeat), repair patches, darker wheel paths
    float macro = texture2D(tNoise, p * 0.0043 + 0.17).r;
    vec3 asph = texture2D(tAsph, p / 2.4).rgb / uAsphMean;
    asph = mix(vec3(dot(asph, vec3(0.3, 0.59, 0.11))), asph, 0.25); // the photo's brown cast would tint every street
    col *= asph * (0.92 + 0.12 * (patches - 0.5) + 0.14 * (macro - 0.5));
    float lane = abs(fract(v / ${LW}) - 0.5) * ${LW};
    col *= 1.0 - 0.06 * smoothstep(0.9, 0.0, abs(lane - 0.0)) * step(0.5, vLane.y);
  } else if (style == 1.0 || style == 4.0) {
    // paving slabs; sidewalks get a granite kerb stone along their street edge
    vec3 slab = texture2D(tSlab, p / 1.8).rgb / uSlabMean;
    col *= mix(slab, vec3(1.0), 0.4) * (0.95 + 0.1 * (patches - 0.5));
    gRough = 0.8;
    float fromKerb = hw + vLane.y * v;
    float kerb = (1.0 - smoothstep(0.26, 0.3, fromKerb)) * step(0.5, abs(vLane.y));
    col = mix(col, vec3(0.62, 0.61, 0.59) * (0.9 + 0.2 * grain), kerb);
  } else if (style == 2.0 || style == 9.0) {
    col *= 0.88 + 0.24 * grain * (0.6 + 0.4 * patches);
    // stone courses on walls
    if (top < 0.5 && style == 9.0) col *= 1.0 - 0.12 * (1.0 - band(fract(v / 0.45) - 0.5, 0.47, fv / 0.45));
    gRough = 0.85;
  } else if (style == 5.0 || style == 6.0) {
    // track: gravel ballast (or the open steel deck of an elevated line), sleepers and two rails
    vec3 gravel = col * (0.6 + 0.8 * texture2D(tNoise, p * 3.1).g) * (0.9 + 0.2 * patches);
    if (style == 6.0) gravel = col * 0.45;
    float sl = band(fract(u / 0.62) - 0.5, 0.17, fu / 0.62) * band(v, 1.3, fv);
    vec3 sleeper = style == 6.0 ? vec3(0.17, 0.13, 0.1) : vec3(0.42, 0.4, 0.37);
    col = mix(gravel, sleeper * (0.85 + 0.3 * grain), sl);
    float rail = band(abs(v) - 0.7175, 0.045, fv);
    col = mix(col, vec3(0.42, 0.4, 0.38), rail);
    gRough = mix(0.95, 0.3, rail);
    gMetal = rail * 0.7;
  } else if (style == 7.0) {
    // painted steel girders: stiffeners every 1.6 m, a lit top flange
    float stiff = band(fract(u / 1.6) - 0.5, 0.06, fu / 1.6);
    col *= (1.0 - 0.3 * stiff) * (0.92 + 0.12 * grain);
    if (top < 0.5) col *= 1.0 + 0.25 * smoothstep(0.15, 0.0, abs(v - 1.6));
    gRough = 0.7;
  }
  if (style == 3.0) {
    // bike lane: white line on its traffic side
    float fromEdge = hw + vLane.y * v;
    gPaint = band(fromEdge - 0.08, 0.08, fv);
  }
  if (style == 8.0) {
    // tram rails set into the street: a dark groove beside a polished head
    float g = band(abs(v) - 0.7175, 0.05, fv);
    float groove = band(abs(v) - 0.7975, 0.03, fv);
    col = mix(col, vec3(0.5, 0.49, 0.47), g);
    col *= 1.0 - 0.6 * groove;
    gRough = mix(gRough, 0.3, g);
    gMetal = g * 0.7;
  }
  if (style < 0.5 && top > 0.5) {
    float dP = vJunc.x, dN = vJunc.y, cP = vJunc.z, cN = vJunc.w;
    float inside = max(step(0.5, cP) * step(cP, 2.5) * step(dP, 0.0), step(0.5, cN) * step(cN, 2.5) * step(dN, 0.0));
    float nDir = vLane.y;
    float oneway = vLane.z;
    float yellow = uPaint.x;
    float side = uPaint.y > 0.5 ? -1.0 : 1.0; // + when traffic keeps right
    float period = uPaint.z;
    float white = 0.0;
    float gold = 0.0;
    // lines stop before the crosswalk and stop line
    float clearP = cP > 1.5 && cP < 2.5 ? 3.9 : 0.0;
    float clearN = cN > 1.5 && cN < 2.5 ? 3.9 : 0.0;
    float run = step(clearP, dP) * step(clearN, dN);
    if (nDir > 0.5) {
      if (oneway > 0.5) {
        float x = (v + hw) / ${LW};
        float k = floor(x + 0.5);
        float div = step(0.5, k) * step(k, nDir - 0.5);
        white += div * band((x - k) * ${LW}, 0.07, fv) * dash(u, period, 3.0, fu);
      } else {
        float centre = yellow > 0.5 ? max(band(abs(v) - 0.13, 0.055, fv), 0.0) : band(v, 0.07, fv) * dash(u, period, 3.0, fu);
        if (yellow > 0.5) gold += centre; else white += centre;
        float x = abs(v) / ${LW};
        float k = floor(x + 0.5);
        float div = step(0.5, k) * step(k, nDir - 0.5);
        white += div * band((x - k) * ${LW}, 0.07, fv) * dash(u, period, 3.0, fu);
      }
      white *= run;
      gold *= run;
    }
    // crosswalks (bars parallel to the street) and stop lines at marked junctions; zebras at mid-block crossings
    float wide = band(v, hw - 0.35, fv);
    float bars = band(fract((v + hw) / 1.2) - 0.5, 0.25, fv / 1.2) * wide;
    float zebraP = (cP > 1.5 && cP < 2.5) ? band(dP - 1.7, 1.35, fu) : (cP > 2.5 ? band(dP, 1.5, fu) : 0.0);
    float zebraN = (cN > 1.5 && cN < 2.5) ? band(dN - 1.7, 1.35, fu) : (cN > 2.5 ? band(dN, 1.5, fu) : 0.0);
    white += max(zebraP, zebraN) * bars;
    // stop line across the lanes that approach the junction (all lanes on a one-way street)
    float inP = oneway > 0.5 ? 0.0 : step(0.0, side * v) * wide;
    float inN = oneway > 0.5 ? wide : step(0.0, -side * v) * wide;
    float stopP = (cP > 1.5 && cP < 2.5) ? band(dP - 3.65, 0.2, fu) * inP : 0.0;
    float stopN = (cN > 1.5 && cN < 2.5) ? band(dN - 3.65, 0.2, fu) * inN : 0.0;
    white += stopP + stopN;
    // straight-ahead arrows in the approach lanes, ~6 m before the stop line
    if (nDir > 0.5) {
      float lanePos = oneway > 0.5 ? (v + hw) / ${LW} : abs(v) / ${LW};
      float lx = (fract(lanePos) - 0.5) * ${LW};
      float arP = (cP > 1.5 && cP < 2.5 && oneway < 0.5) ? arrow(vec2(lx, dP - 7.5), vec2(fv, fu)) * step(0.0, side * v) : 0.0;
      float arN = (cN > 1.5 && cN < 2.5) ? arrow(vec2(lx, dN - 7.5), vec2(fv, fu)) * (oneway > 0.5 ? 1.0 : step(0.0, -side * v)) : 0.0;
      white += (arP + arN) * (1.0 - smoothstep(0.03, 0.12, max(fu, fv)));
    }
    white = clamp(white, 0.0, 1.0) * (1.0 - inside);
    gold = clamp(gold, 0.0, 1.0) * (1.0 - inside);
    // worn paint
    float wear = 0.72 + 0.28 * smoothstep(0.25, 0.65, grain * 0.6 + patches * 0.4);
    gPaint = max(gPaint, max(white, gold) * wear);
    vec3 paintCol = mix(vec3(0.82, 0.82, 0.8), vec3(0.85, 0.62, 0.12), gold / max(white + gold, 1e-3));
    col = mix(col, paintCol, max(white, gold) * wear);
  } else if (style == 3.0) {
    col = mix(col, vec3(0.82, 0.82, 0.8), gPaint);
  }
  gRough = mix(gRough, 0.6, gPaint);
  // rain: darker, glossy surfaces with puddles in the dips (not on walls)
  gPuddle = 0.0;
  if (uWet > 0.0) gPuddle = smoothstep(0.58, 0.64, texture2D(tNoise, p * 0.045 + 0.37).r * 0.85 + patches * 0.15) * uWet * top * (1.0 - gPaint);
  col *= mix(1.0, 0.55, uWet) * (1.0 - 0.3 * gPuddle);
  gRough = mix(gRough, mix(0.32, 0.04, gPuddle / max(uWet, 0.001)), uWet);
  diffuseColor.rgb = col;
}
`;

/** Photo normal detail on flat ground surfaces (High only; flat 1×1 texture otherwise), calmed in puddles. */
const DETAIL_NORMAL = `
{
  float style = floor(vLane.w + 0.5);
  if (abs(vUp) > 0.5 && style < 5.0 && gPaint < 0.5) {
    vec2 p = vWPos.xz;
    vec3 tn = (style == 1.0 || style == 4.0) ? texture2D(tSlabN, p / 1.8).xyz : texture2D(tAsphN, p / 2.4).xyz;
    vec2 d = (tn.xy * 2.0 - 1.0) * 0.6 * (1.0 - gPuddle);
    vec3 nW = normalize(vec3(d.x, 1.0, -d.y));
    normal = normalize((viewMatrix * vec4(nW, 0.0)).xyz);
  }
}
`;

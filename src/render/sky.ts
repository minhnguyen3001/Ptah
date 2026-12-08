import * as THREE from 'three';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { assetUrl, loadImage, pixels } from './assets';

export type SkyId = 'day' | 'overcast' | 'dusk' | 'night';
const FILE: Record<SkyId, string> = { day: 'day_partly_cloudy', overcast: 'overcast', dusk: 'dusk', night: 'night' };
/** Mean sky radiance each HDRI is normalised to before lighting: keeps the four skies in a believable proportion. */
const LEVEL: Record<SkyId, number> = { day: 1, overcast: 1.15, dusk: 0.75, night: 0.3 };
/** Visible sky brightness (the backgrounds are display-referred photos; the night one is far brighter than a city night). */
const BG_GAIN: Record<SkyId, number> = { day: 1, overcast: 0.92, dusk: 0.95, night: 0.3 };
const ORDER: SkyId[] = ['day', 'overcast', 'dusk', 'night'];

export interface Blend {
  a: SkyId;
  b: SkyId;
  /** 0 = all a, 1 = all b */
  t: number;
  /** brightness of b (an overcast sky dims as the sun sets) */
  gainB: number;
}

const smooth = (x: number, a: number, b: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Which two HDRI skies to show and how far between them, from the sun's elevation (sine) and the weather. */
export function skyBlend(elev: number, overcast: boolean): Blend {
  if (overcast) return { a: 'night', b: 'overcast', t: smooth(elev, -0.16, 0.12), gainB: 0.3 + 0.7 * smooth(elev, 0, 0.45) };
  if (elev >= 0.3) return { a: 'day', b: 'day', t: 0, gainB: 1 };
  if (elev >= 0.04) return { a: 'dusk', b: 'day', t: smooth(elev, 0.04, 0.3), gainB: 1 };
  if (elev >= -0.16) return { a: 'night', b: 'dusk', t: smooth(elev, -0.16, 0.04), gainB: 1 };
  return { a: 'night', b: 'night', t: 0, gainB: 1 };
}

interface Sky {
  hdr: THREE.DataTexture;
  bg: THREE.Texture;
  /** equirect u of the sun (0..1) in the photo, 0.5 where there is no clear sun */
  sunU: number;
  /** linear colour just above the horizon (fog colour) */
  horizon: THREE.Color;
  /** factor that brings the HDR to its LEVEL */
  norm: number;
}

const COMMON = `
  uniform sampler2D tA;
  uniform sampler2D tB;
  uniform float uMix;
  uniform vec2 uRot; // u offset of each sky so its sun sits at the scene's sun azimuth
  uniform vec2 uGain;
  vec2 equiUv(vec3 d, float rot) {
    return vec2(atan(d.z, d.x) * 0.15915494 + 0.5 + rot, asin(clamp(d.y, -1.0, 1.0)) * 0.31830989 + 0.5);
  }
  vec3 skyAt(vec3 d) {
    // the photos below the horizon mirror the sky (pure-sky HDRIs); light and haze come from above it
    vec3 du = vec3(d.x, abs(d.y), d.z);
    vec3 a = texture2D(tA, equiUv(du, uRot.x)).rgb * uGain.x;
    vec3 b = texture2D(tB, equiUv(du, uRot.y)).rgb * uGain.y;
    return mix(a, b, uMix);
  }`;

/**
 * Photographed skies (CC0 HDRIs): the visible sky dome and the image-based light that matches it, by time
 * of day and weather. Each sky is turned so its sun sits where the scene's sun is. The light is a PMREM
 * re-made from the two blended HDRIs only when the blend or the sun azimuth moves noticeably.
 * Nothing changes until the first sky is loaded; if loading fails the caller's procedural sky stays.
 */
export class SkyLook {
  env: THREE.Texture | null = null;
  readonly fog = new THREE.Color();
  private skies = new Map<SkyId, Sky>();
  private loading = new Set<SkyId>();
  private failed = false;
  private started = false;
  private dome: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  private quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private quadScene = new THREE.Scene();
  private quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private equi = new THREE.WebGLRenderTarget(1024, 512, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false });
  private pmrem: THREE.PMREMGenerator;
  private envRT?: THREE.WebGLRenderTarget;
  private last = { a: '', b: '', t: -1, rot: 99, gainB: -1, at: 0 };

  constructor(private renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.equi.texture.mapping = THREE.EquirectangularReflectionMapping;
    const blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    const uniforms = () => ({ tA: { value: blank as THREE.Texture }, tB: { value: blank as THREE.Texture }, uMix: { value: 0 }, uRot: { value: new THREE.Vector2() }, uGain: { value: new THREE.Vector2(1, 1) } });
    this.dome = new THREE.Mesh(
      new THREE.SphereGeometry(1, 48, 24),
      new THREE.ShaderMaterial({
        uniforms: { ...uniforms(), uFog: { value: this.fog } },
        vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: `${COMMON}
          uniform vec3 uFog;
          varying vec3 vDir;
          void main() {
            vec3 d = normalize(vDir);
            vec3 c = skyAt(d);
            // haze into the fog colour at the horizon so distant blocks melt into the sky, and below it
            c = mix(c, uFog, (1.0 - smoothstep(-0.01, 0.1, d.y)) * 0.85);
            gl_FragColor = vec4(c, 1.0);
            #include <colorspace_fragment>
          }`,
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: true, // drawn after the city: only pixels where sky shows are shaded
        fog: false,
        toneMapped: false,
      }),
    );
    this.dome.frustumCulled = false;
    this.dome.renderOrder = 1000;
    this.dome.visible = false;
    this.dome.onBeforeRender = (_r, _s, cam) => {
      this.dome.position.copy(cam.position);
      this.dome.scale.setScalar((cam as THREE.PerspectiveCamera).far * 0.9);
      this.dome.updateMatrixWorld();
    };
    scene.add(this.dome);
    this.quad = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        uniforms: uniforms(),
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: `${COMMON}
          varying vec2 vUv;
          void main() {
            float lon = (vUv.x - 0.5) * 6.2831853;
            float lat = (vUv.y - 0.5) * 3.1415927;
            vec3 d = vec3(cos(lon) * cos(lat), sin(lat), sin(lon) * cos(lat));
            vec3 c = skyAt(d);
            // the scene's sun is a directional light: clip the photographed sun so it is not counted twice
            c = min(c, vec3(6.0));
            // below the horizon: dim ground bounce instead of the photo's mirrored sky
            vec3 ground = skyAt(vec3(d.x, 0.15, d.z)) * 0.28;
            gl_FragColor = vec4(mix(c, ground, smoothstep(0.0, -0.06, d.y)), 1.0);
          }`,
        depthTest: false,
        depthWrite: false,
      }),
    );
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
  }

  /** Begin fetching skies (call once the map is on screen). */
  start() {
    this.started = true;
  }

  get ready() {
    return !!this.env;
  }

  private request(id: SkyId) {
    if (this.skies.has(id) || this.loading.has(id) || this.failed) return;
    this.loading.add(id);
    loadSky(id).then(
      (s) => {
        this.loading.delete(id);
        this.skies.set(id, s);
      },
      () => {
        this.failed = true; // keep the procedural sky rather than a half-photographed one
      },
    );
  }

  /**
   * Per frame. elev = sine of the sun's elevation, az = its azimuth (scene x→z). Returns true while the
   * photographed sky is shown (the caller should then leave background and fog to it).
   */
  update(elev: number, az: number, overcast: boolean, now: number): boolean {
    if (!this.started) return false;
    const bl = skyBlend(elev, overcast);
    this.request(bl.a);
    this.request(bl.b);
    const A = this.skies.get(bl.a);
    const B = this.skies.get(bl.b);
    if (!A || !B) {
      // keep showing the last good sky while the next one streams in
      return this.dome.visible;
    }
    if (!this.loading.size) for (const id of ORDER) if (!this.skies.has(id)) {
      this.request(id); // preload the rest one at a time so later transitions are seamless
      break;
    }
    const turn = (s: Sky) => s.sunU - 0.5 - az / (Math.PI * 2);
    const rotA = turn(A);
    const rotB = turn(B);
    const fog = this.fog.copy(A.horizon).multiplyScalar(BG_GAIN[bl.a]).lerp(this.tmp.copy(B.horizon).multiplyScalar(BG_GAIN[bl.b] * bl.gainB), bl.t);
    const du = this.dome.material.uniforms;
    du.tA.value = A.bg;
    du.tB.value = B.bg;
    du.uMix.value = bl.t;
    du.uRot.value.set(rotA, rotB);
    du.uGain.value.set(BG_GAIN[bl.a], BG_GAIN[bl.b] * bl.gainB);
    du.uFog.value = fog;
    this.dome.visible = true;

    const L = this.last;
    const changed = L.a !== bl.a || L.b !== bl.b || Math.abs(L.t - bl.t) > 0.03 || Math.abs(L.gainB - bl.gainB) > 0.03 || Math.abs(wrap(L.rot - rotA)) > 0.006;
    if (changed && (now - L.at > 250 || !this.env)) {
      const qu = this.quad.material.uniforms;
      qu.tA.value = A.hdr;
      qu.tB.value = B.hdr;
      qu.uMix.value = bl.t;
      qu.uRot.value.set(rotA, rotB);
      qu.uGain.value.set(A.norm, B.norm * bl.gainB);
      const prev = this.renderer.getRenderTarget();
      this.renderer.setRenderTarget(this.equi);
      this.renderer.render(this.quadScene, this.quadCam);
      this.renderer.setRenderTarget(prev);
      this.envRT = this.pmrem.fromEquirectangular(this.equi.texture, this.envRT ?? null);
      this.env = this.envRT.texture;
      Object.assign(L, { a: bl.a, b: bl.b, t: bl.t, rot: rotA, gainB: bl.gainB, at: now });
    }
    return true;
  }
  private tmp = new THREE.Color();

  dispose() {
    this.dome.removeFromParent();
    this.dome.geometry.dispose();
    this.dome.material.dispose();
    this.quad.geometry.dispose();
    this.quad.material.dispose();
    this.equi.dispose();
    this.envRT?.dispose();
    this.pmrem.dispose();
    for (const s of this.skies.values()) {
      s.hdr.dispose();
      s.bg.dispose();
    }
    this.skies.clear();
  }
}

const wrap = (u: number) => u - Math.round(u);

/** Hand background, fog colour and ambient light over to the photographed sky (after the procedural sky has set them). */
export function lightWithSky(scene: THREE.Scene, hemi: THREE.HemisphereLight, look: SkyLook, env: THREE.Texture, day: number) {
  scene.background = null;
  if (scene.fog) (scene.fog as THREE.Fog).color.copy(look.fog);
  scene.environment = env;
  // ground, roads and trees face the bright zenith: a full-strength sky turns pavement white
  scene.environmentIntensity = 0.3;
  // by day the sky light fills shadows; after dark the photographed night sky is too dim, so keep the moonlit fill
  hemi.intensity *= 1 - 0.5 * day;
}

async function loadSky(id: SkyId): Promise<Sky> {
  const [hdr, img] = await Promise.all([new RGBELoader().setDataType(THREE.HalfFloatType).loadAsync(assetUrl(`hdri/${FILE[id]}.hdr`)), loadImage(`hdri/${FILE[id]}_bg.jpg`)]);
  hdr.mapping = THREE.EquirectangularReflectionMapping;
  hdr.minFilter = hdr.magFilter = THREE.LinearFilter;
  hdr.generateMipmaps = false;
  hdr.wrapS = THREE.RepeatWrapping;
  const bg = new THREE.Texture(img);
  bg.colorSpace = THREE.SRGBColorSpace;
  bg.wrapS = THREE.RepeatWrapping;
  bg.minFilter = THREE.LinearFilter; // no mipmaps: the sky is magnified, and mips would draw a seam where atan wraps
  bg.generateMipmaps = false;
  bg.needsUpdate = true;
  const { sunU, horizon } = analyseBackground(pixels(img, 256, 128), 256, 128);
  const mean = meanSkyRadiance(hdr.image.data as unknown as Uint16Array, hdr.image.width, hdr.image.height);
  return { hdr, bg, sunU: id === 'day' || id === 'dusk' ? sunU : 0.5, horizon, norm: LEVEL[id] / Math.max(1e-4, mean) };
}

/** Sun position (brightest spot of the upper half) and the mean linear colour of the band just above the horizon. */
export function analyseBackground(px: ArrayLike<number>, w: number, h: number): { sunU: number; horizon: THREE.Color } {
  let best = -1;
  let sunU = 0.5;
  for (let y = 0; y < h / 2; y++)
    for (let x = 0; x < w; x++) {
      const k = (y * w + x) * 4;
      const l = px[k] + px[k + 1] + px[k + 2];
      if (l > best) {
        best = l;
        sunU = (x + 0.5) / w;
      }
    }
  const c = new THREE.Color();
  const acc = [0, 0, 0];
  let n = 0;
  // rows 2°..8° above the horizon (row 0 = zenith)
  for (let y = Math.floor(h * (0.5 - 8 / 180)); y <= Math.floor(h * (0.5 - 2 / 180)); y++)
    for (let x = 0; x < w; x++) {
      const k = (y * w + x) * 4;
      c.setRGB(px[k] / 255, px[k + 1] / 255, px[k + 2] / 255, THREE.SRGBColorSpace);
      acc[0] += c.r;
      acc[1] += c.g;
      acc[2] += c.b;
      n++;
    }
  return { sunU, horizon: new THREE.Color(acc[0] / n, acc[1] / n, acc[2] / n) };
}

/** Solid-angle weighted mean radiance of the upper hemisphere (sun clipped), from half-float RGBA data. */
export function meanSkyRadiance(data: Uint16Array, w: number, h: number): number {
  let sum = 0;
  let wsum = 0;
  for (let y = 0; y < h / 2; y += 4) {
    const wgt = Math.cos(((h / 2 - y - 0.5) / h) * Math.PI);
    for (let x = 0; x < w; x += 4) {
      const k = (y * w + x) * 4;
      const l = 0.2126 * THREE.DataUtils.fromHalfFloat(data[k]) + 0.7152 * THREE.DataUtils.fromHalfFloat(data[k + 1]) + 0.0722 * THREE.DataUtils.fromHalfFloat(data[k + 2]);
      sum += Math.min(l, 20) * wgt;
      wsum += wgt;
    }
  }
  return sum / wsum;
}

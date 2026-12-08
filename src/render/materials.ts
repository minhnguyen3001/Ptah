import * as THREE from 'three';

let noiseTex: THREE.Texture | undefined;
/** Tileable value noise (canvas, grayscale), for asphalt grain and puddle shapes. */
export function noiseTexture(): THREE.Texture {
  if (noiseTex) return noiseTex;
  const N = 256;
  const c = document.createElement('canvas');
  c.width = c.height = N;
  const x = c.getContext('2d')!;
  const img = x.createImageData(N, N);
  // sum of octaves of smoothly interpolated lattice noise, wrapped so the texture tiles
  const lattice = (g: number, seed: number) => {
    const v = new Float32Array(g * g);
    let s = seed;
    for (let i = 0; i < v.length; i++) v[i] = (s = (s * 16807) % 2147483647) / 2147483647;
    return (u: number, w: number) => {
      const fx = (u / N) * g;
      const fy = (w / N) * g;
      const ix = Math.floor(fx);
      const iy = Math.floor(fy);
      const tx = fx - ix;
      const ty = fy - iy;
      const sx = tx * tx * (3 - 2 * tx);
      const sy = ty * ty * (3 - 2 * ty);
      const at = (a: number, b: number) => v[((b % g) * g) + (a % g)];
      return (at(ix, iy) * (1 - sx) + at(ix + 1, iy) * sx) * (1 - sy) + (at(ix, iy + 1) * (1 - sx) + at(ix + 1, iy + 1) * sx) * sy;
    };
  };
  const oct = [lattice(4, 11), lattice(8, 23), lattice(32, 37), lattice(128, 41)];
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      // r: low-frequency blobs (puddles), g: fine grain
      const lo = oct[0](i, j) * 0.6 + oct[1](i, j) * 0.4;
      const hi = oct[2](i, j) * 0.4 + oct[3](i, j) * 0.6;
      const k = (j * N + i) * 4;
      img.data[k] = lo * 255;
      img.data[k + 1] = hi * 255;
      img.data[k + 2] = 0;
      img.data[k + 3] = 255;
    }
  x.putImageData(img, 0, 0);
  noiseTex = new THREE.CanvasTexture(c);
  noiseTex.wrapS = noiseTex.wrapT = THREE.RepeatWrapping;
  return noiseTex;
}

let poolTex: THREE.Texture | undefined;
/** Additive pool of warm light on the ground under street lamps (opacity follows darkness). */
export function makeLightPoolMaterial(): THREE.MeshBasicMaterial {
  if (!poolTex) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const x = c.getContext('2d')!;
    x.fillStyle = '#000';
    x.fillRect(0, 0, 64, 64);
    const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgb(255,255,255)');
    g.addColorStop(0.4, 'rgb(115,115,115)');
    g.addColorStop(1, 'rgb(0,0,0)');
    x.fillStyle = g;
    x.fillRect(0, 0, 64, 64);
    poolTex = new THREE.CanvasTexture(c);
  }
  return new THREE.MeshBasicMaterial({ color: 0xffc27a, alphaMap: poolTex, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 });
}

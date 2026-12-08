import * as THREE from 'three';

/**
 * A small prefiltered environment for reflections on paint, glass and wet roads: a sky gradient over a hazy
 * horizon with a ring of city blocks, so windows and car bodies reflect a skyline rather than a flat colour.
 * Built once per renderer (one PMREM pass, a few ms); the caller scales envMapIntensity with daylight.
 */
export function makeEnvironment(renderer: THREE.WebGLRenderer, overcast = false): THREE.Texture {
  const scene = new THREE.Scene();
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(100, 32, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      vertexShader: 'varying vec3 vDir; void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      defines: overcast ? { OVERCAST: 1 } : {},
      fragmentShader: `varying vec3 vDir;
        void main() {
          float y = vDir.y;
          #ifdef OVERCAST
            vec3 zenith = vec3(0.42, 0.45, 0.49);
            vec3 horizon = vec3(0.58, 0.60, 0.62);
          #else
            vec3 zenith = vec3(0.20, 0.38, 0.72);
            vec3 horizon = vec3(0.80, 0.86, 0.92);
          #endif
          vec3 ground = vec3(0.16, 0.16, 0.17);
          vec3 c = y > 0.0 ? mix(horizon, zenith, pow(y, 0.6)) : mix(horizon * 0.55, ground, pow(-y, 0.4));
          // sun glow, high in the south-west
          #ifndef OVERCAST
            vec3 sd = normalize(vec3(0.5, 0.65, 0.55));
            c += vec3(1.0, 0.9, 0.75) * (pow(max(dot(vDir, sd), 0.0), 400.0) * 12.0 + pow(max(dot(vDir, sd), 0.0), 8.0) * 0.35);
          #endif
          gl_FragColor = vec4(c, 1.0);
        }`,
    }),
  );
  scene.add(sky);
  // skyline: deterministic ring of blocks, dark glass and pale stone
  const blocks = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new THREE.MeshBasicMaterial(), 48);
  const m = new THREE.Matrix4();
  const c = new THREE.Color();
  for (let i = 0; i < 48; i++) {
    const a = (i / 48) * Math.PI * 2;
    const r = 34 + ((i * 7) % 5) * 4;
    const h = 6 + ((i * 13) % 9) * 3.2;
    const w = 7 + ((i * 5) % 4) * 2;
    m.makeRotationY(-a).scale(new THREE.Vector3(w, h, 6)).setPosition(Math.cos(a) * r, -4, Math.sin(a) * r);
    blocks.setMatrixAt(i, m);
    blocks.setColorAt(i, c.setHex(i % 3 ? 0x5d6670 : 0xb9b1a3));
  }
  scene.add(blocks);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(scene, 0.02);
  pmrem.dispose();
  sky.geometry.dispose();
  (sky.material as THREE.Material).dispose();
  blocks.geometry.dispose();
  blocks.dispose();
  return rt.texture;
}

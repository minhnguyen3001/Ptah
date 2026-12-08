import * as THREE from 'three';

/** Unit quad for camera-facing glow sprites (instanced: one per light). */
export const GLOW_GEO = new THREE.PlaneGeometry(1, 1);

/**
 * Soft additive halo around small bright lights (street lamps, signal lenses), drawn as instanced
 * camera-facing quads: instance matrix = where the light is, instance colour = its colour.
 * `size` is the halo diameter in metres; `strength` (0..) fades it in after dark.
 */
export function makeGlowMaterial(size: number, strength: { value: number }): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uSize: { value: size }, uStrength: strength },
    vertexShader: `
      uniform float uSize;
      varying vec2 vUv;
      varying vec3 vCol;
      void main() {
        vUv = uv - 0.5;
        #ifdef USE_INSTANCING_COLOR
          vCol = instanceColor;
        #else
          vCol = vec3(1.0);
        #endif
        vec4 c = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        // nudge towards the camera so the halo is not cut by the fitting it belongs to
        c.xyz += normalize(-c.xyz) * uSize * 0.3;
        c.xy += position.xy * uSize;
        gl_Position = projectionMatrix * c;
      }`,
    fragmentShader: `
      uniform float uStrength;
      varying vec2 vUv;
      varying vec3 vCol;
      void main() {
        float r = length(vUv) * 2.0;
        float a = exp(-r * r * 9.0) * 1.4 + exp(-r * r * 2.6) * 0.35;
        a *= 1.0 - smoothstep(0.8, 1.0, r);
        gl_FragColor = vec4(vCol * a * uStrength, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
}

/** Instanced glows at each matrix of `src` moved by `offset` (in the source's local frame). */
export function glowsAt(src: THREE.InstancedMesh, offset: THREE.Vector3, mat: THREE.Material, color: THREE.Color): THREE.InstancedMesh {
  const g = new THREE.InstancedMesh(GLOW_GEO, mat, src.count);
  const m = new THREE.Matrix4();
  const t = new THREE.Matrix4().makeTranslation(offset.x, offset.y, offset.z);
  for (let i = 0; i < src.count; i++) {
    src.getMatrixAt(i, m);
    g.setMatrixAt(i, m.multiply(t));
    g.setColorAt(i, color);
  }
  g.renderOrder = 3;
  return g;
}

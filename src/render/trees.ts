import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { assetUrl } from './assets';

/** Height (m) of the near-camera leafy tree at instance scale 1: impostors are sized to match so both share matrices. */
export const LEAFY_HEIGHT = 6.9;

/** A photographed broadleaf species as a crossed-quad impostor: base at 0, LEAFY_HEIGHT tall, its own atlas. */
export interface TreeSpecies {
  geo: THREE.BufferGeometry;
  mat: THREE.MeshStandardMaterial;
}

/** Inverse of the mean linear colour of the opaque texels in the impostor atlases (both about sRGB 59, 66, 40), a little under so crowns keep some depth. */
export const ATLAS_GAIN = new THREE.Color(0.85 / 0.044, 0.85 / 0.055, 0.85 / 0.021);

const FILES = ['models/trees/tree_small_02_impostor.glb', 'models/trees/jacaranda_tree_impostor.glb'];

/** Load the CC0 tree impostors (GLTFLoader is fetched on demand so the first load stays light). */
export async function loadTreeArt(): Promise<TreeSpecies[]> {
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  const loader = new GLTFLoader();
  const scenes = await Promise.all(FILES.map((f) => loader.loadAsync(assetUrl(f))));
  return scenes.map((gltf) => {
    const parts: THREE.BufferGeometry[] = [];
    let map: THREE.Texture | null = null;
    gltf.scene.updateMatrixWorld(true);
    gltf.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const g = m.geometry.clone().applyMatrix4(m.matrixWorld);
      parts.push(g.index ? g.toNonIndexed() : g);
      map ??= (m.material as THREE.MeshStandardMaterial).map;
    });
    // sides and top share one atlas: one geometry, one draw per species
    const geo = mergeGeometries(parts)!;
    parts.forEach((p) => p.dispose());
    geo.computeBoundingBox();
    const s = LEAFY_HEIGHT / (geo.boundingBox!.max.y || 1);
    geo.scale(s, s, s);
    geo.computeBoundingSphere();
    // light the crossed quads like a canopy (mostly from above), not like flat cards
    const n = geo.attributes.normal;
    const v = new THREE.Vector3();
    for (let i = 0; i < n.count; i++) {
      v.fromBufferAttribute(n, i).multiplyScalar(0.45);
      v.y += 1;
      v.normalize();
      n.setXYZ(i, v.x, v.y, v.z);
    }
    if (!map) throw new Error('tree impostor has no texture');
    const mat = new THREE.MeshStandardMaterial({ map, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.92 });
    return { geo, mat };
  });
}

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { signalPhase, type SignalHead } from '../sim/simulation';
import { makeGlowMaterial, GLOW_GEO } from './lights';

/** Lens centres relative to the head (red on top). */
const LENS_Y = { red: 0.32, yellow: 0, green: -0.32 } as const;
const HEAD_Y = 5.3; // head centre under the mast arm
const ARM_Y = 6.05;
const LENS = { red: new THREE.Color(0xff2a1a).multiplyScalar(2.6), yellow: new THREE.Color(0xffa812).multiplyScalar(2.6), green: new THREE.Color(0x19e07a).multiplyScalar(2.4) };

/** How far the mast arm reaches from the kerb pole over the approach lanes (m). */
export function armLength(halfWidth: number): number {
  return Math.min(8.5, Math.max(2.2, halfWidth * 0.7 + 0.8));
}

/** Which way the arm points in the head's local frame (+x = left of travel): towards the road centre. */
export function armSide(h: SignalHead): 1 | -1 {
  // pole to the right of the travel direction → the road is to its left (+x)
  return (h.x - h.cx) * -h.hy + (h.y - h.cy) * h.hx < 0 ? 1 : -1;
}

function headGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    new THREE.BoxGeometry(0.36, 1.02, 0.26).translate(0, HEAD_Y, 0),
    new THREE.BoxGeometry(0.52, 1.2, 0.03).translate(0, HEAD_Y, 0.14), // backplate
    new THREE.CylinderGeometry(0.025, 0.025, ARM_Y - HEAD_Y - 0.5, 5).translate(0, (ARM_Y + HEAD_Y + 0.5) / 2, 0), // hanger
  ];
  for (const y of Object.values(LENS_Y)) {
    parts.push(new THREE.CylinderGeometry(0.11, 0.11, 0.03, 12).rotateX(Math.PI / 2).translate(0, HEAD_Y + y, -0.135)); // dark lens
    parts.push(new THREE.CylinderGeometry(0.14, 0.14, 0.18, 12, 1, true, Math.PI / 2, Math.PI).rotateX(Math.PI / 2).translate(0, HEAD_Y + y + 0.01, -0.21)); // visor
  }
  const g = mergeGeometries(parts.map((p) => p.toNonIndexed()))!;
  parts.forEach((p) => p.dispose());
  return g;
}

/**
 * Traffic signals: a kerb pole with a mast arm over the approach lanes and a three-lens head hanging from it,
 * the lit lens following the signal state with a glow that grows after dark. Low quality keeps a short pole
 * with one coloured box (as before).
 */
export class Signals {
  readonly group = new THREE.Group();
  private heads: SignalHead[] = [];
  private lens?: THREE.InstancedMesh;
  private glow?: THREE.InstancedMesh;
  private detail: THREE.Object3D[] = [];
  private headBase: THREE.Matrix4[] = [];
  private strength = { value: 0.3 };
  private glowMat = makeGlowMaterial(1.1, this.strength);
  private poleMat = new THREE.MeshStandardMaterial({ color: 0x3a3f46, roughness: 0.55, metalness: 0.4, side: THREE.DoubleSide });
  private headMat = new THREE.MeshStandardMaterial({ color: 0x1e2226, roughness: 0.6, side: THREE.DoubleSide });
  private lensMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  private ahead = new THREE.Matrix4().makeTranslation(0, 0, -0.2); // glow just in front of the lens
  private m = new THREE.Matrix4();
  private c = new THREE.Color();

  constructor(private detailed: boolean) {}

  build(heads: SignalHead[], ground: (x: number, y: number) => number) {
    this.clear();
    this.heads = heads;
    if (!heads.length) return;
    const n = heads.length;
    const base = heads.map((h) => {
      const m = new THREE.Matrix4().makeRotationY(Math.atan2(h.hx, -h.hy)).setPosition(h.x, ground(h.x, h.y), -h.y);
      // left-hand traffic: mirror so the arm still reaches over the road (double-sided materials keep it lit)
      if (this.detailed && armSide(h) < 0) m.multiply(new THREE.Matrix4().makeScale(-1, 1, 1));
      return m;
    });
    if (!this.detailed) {
      const poles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.1, 0.12, 4.6, 6).translate(0, 2.3, 0), this.poleMat, n);
      this.lens = new THREE.InstancedMesh(new THREE.BoxGeometry(0.45, 1.1, 0.35).translate(0, 4.9, 0), this.lensMat, n);
      base.forEach((m, i) => {
        poles.setMatrixAt(i, m);
        this.lens!.setMatrixAt(i, m);
        this.lens!.setColorAt(i, this.c.setHex(0x22dd66));
      });
      this.group.add(poles, this.lens);
      return;
    }
    const poles = new THREE.InstancedMesh(
      mergeGeometries([new THREE.CylinderGeometry(0.1, 0.14, ARM_Y + 0.35, 8).translate(0, (ARM_Y + 0.35) / 2, 0), new THREE.CylinderGeometry(0.2, 0.24, 0.5, 8).translate(0, 0.25, 0)])!,
      this.poleMat, n,
    );
    // unit arm along +x, stretched per signal; a thin tie rod above it like a real mast arm
    const arms = new THREE.InstancedMesh(
      mergeGeometries([new THREE.CylinderGeometry(0.06, 0.085, 1, 6).rotateZ(-Math.PI / 2).translate(0.5, ARM_Y, 0), new THREE.CylinderGeometry(0.015, 0.015, 1, 4).rotateZ(-Math.PI / 2 + 0.12).translate(0.5, ARM_Y + 0.3, 0)])!,
      this.poleMat, n,
    );
    const housings = new THREE.InstancedMesh(headGeometry(), this.headMat, n);
    this.lens = new THREE.InstancedMesh(new THREE.CircleGeometry(0.105, 14).rotateY(Math.PI).translate(0, 0, -0.152), this.lensMat, n);
    this.glow = new THREE.InstancedMesh(GLOW_GEO, this.glowMat, n);
    this.glow.renderOrder = 3;
    this.headBase = [];
    heads.forEach((h, i) => {
      const L = armLength(h.hw);
      poles.setMatrixAt(i, base[i]);
      arms.setMatrixAt(i, this.m.copy(base[i]).multiply(new THREE.Matrix4().makeScale(L, 1, 1)));
      const hb = base[i].clone().multiply(new THREE.Matrix4().makeTranslation(L - 0.35, HEAD_Y, 0));
      this.headBase.push(hb);
      housings.setMatrixAt(i, this.m.copy(base[i]).multiply(new THREE.Matrix4().makeTranslation(L - 0.35, 0, 0)));
    });
    for (const m of [poles, arms, housings, this.lens, this.glow]) m.frustumCulled = false; // spread over the whole city
    poles.castShadow = arms.castShadow = true;
    this.detail = [arms, housings];
    this.group.add(poles, arms, housings, this.lens, this.glow);
    this.update(0, 0);
  }

  /** Per frame: light the lens for each head's phase at sim time t; night (0..1) grows the glow. */
  update(t: number, night: number) {
    const lens = this.lens;
    if (!lens) return;
    this.strength.value = 0.35 + 1.1 * night;
    this.heads.forEach((h, i) => {
      const st = signalPhase(t, h.offset, h.group);
      lens.setColorAt(i, this.detailed ? LENS[st] : this.c.setHex(st === 'green' ? 0x22dd66 : st === 'yellow' ? 0xffc21a : 0xff3b30));
      const hb = this.headBase[i];
      if (!hb) return;
      this.m.makeTranslation(0, LENS_Y[st], 0).premultiply(hb);
      lens.setMatrixAt(i, this.m);
      this.glow!.setMatrixAt(i, this.m.multiply(this.ahead));
      this.glow!.setColorAt(i, this.c.copy(LENS[st]).multiplyScalar(0.5));
    });
    lens.instanceColor!.needsUpdate = true;
    if (this.headBase.length) {
      lens.instanceMatrix.needsUpdate = true;
      this.glow!.instanceMatrix.needsUpdate = true;
      this.glow!.instanceColor!.needsUpdate = true;
    }
  }

  /** Arms and housings are street furniture: hide them in overview zooms. */
  setDetail(visible: boolean) {
    for (const o of this.detail) o.visible = visible;
  }

  private clear() {
    for (const o of this.group.children) (o as THREE.InstancedMesh).geometry !== GLOW_GEO && (o as THREE.InstancedMesh).geometry.dispose();
    for (const o of this.group.children) (o as THREE.InstancedMesh).dispose();
    this.group.clear();
    this.lens = this.glow = undefined;
    this.detail = [];
    this.headBase = [];
  }

  dispose() {
    this.clear();
    for (const m of [this.glowMat, this.poleMat, this.headMat, this.lensMat]) m.dispose();
  }
}

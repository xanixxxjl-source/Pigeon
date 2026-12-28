// Table d'iridescence du cortex de kératine → texture demi-flottante filtrable.
// 64 × 96 valeurs au pas de 10 nm : à 0,004 près, sauf en lumière rasante, celles d'une table cinq fois plus longue à calculer.
import * as THREE from 'three/webgpu';
import { buildIridescenceLUT, toHalfFloat } from './iridescence-lut.js';

export function lutIris({ largeur = 64, hauteur = 96, ...options } = {}) {
  const d = toHalfFloat(buildIridescenceLUT({ width: largeur, height: hauteur, thicknessMin: 480, thicknessMax: 680, thicknessSigma: 0.03, airFraction: 1, lambdaStep: 10, ...options }));
  const t = new THREE.DataTexture(d, largeur, hauteur, THREE.RGBAFormat, THREE.HalfFloatType);
  t.name = 'Iridescence';
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.colorSpace = THREE.LinearSRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

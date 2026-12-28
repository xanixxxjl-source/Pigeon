// ─────────────────────────────────────────────────────────────────────────────
// Ombre du soleil à pénombre variable : nette au contact, floue au loin (PCSS),
// et cadrage au plus juste de la carte d'ombre sur l'oiseau.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import { Fn, If, Loop, float, int, ivec2, uniform, texture, textureLoad, interleavedGradientNoise, vogelDiskSample, screenCoordinate, max, min, clamp } from 'three/tsl';

/** @param {THREE.DirectionalLight} lumiere  @param {{rayonDeg?:number, phase?:object}} o  demi-angle apparent de la source (soleil nu 0,27° ; voilé 1 à 2°) */
export function penombre(lumiere, { rayonDeg = 0.6, bloqueurs = 12, prises = 20, phase = float(0) } = {}) {
  const p = {
    tan: uniform(Math.tan(THREE.MathUtils.degToRad(rayonDeg))),
    largeur: uniform(1), portee: uniform(1), // dimensions du champ de la carte (unités du monde)
    rechercheMax: uniform(0.12), rayonMin: uniform(1.4), // unités du monde ; texels
  };
  const filtre = Fn(({ depthTexture, shadowCoord, shadow }, builder) => {
    const inv = builder.renderer.reversedDepthBuffer === true, taille = shadow.mapSize.width;
    const phi = interleavedGradientNoise(screenCoordinate.xy.add(phase.mul(5.588238))).mul(6.28318530718).toVar();
    const uv0 = shadowCoord.xy.toVar(), z = shadowCoord.z.toVar();
    const dMax = (inv ? z.oneMinus() : z).mul(p.portee); // distance au plan proche : borne la recherche
    const rR = min(dMax.mul(p.tan), p.rechercheMax).div(p.largeur).max(1.5 / taille).toVar();
    const somme = float(0).toVar(), nb = float(0).toVar();
    Loop({ start: int(0), end: int(bloqueurs), type: 'int' }, ({ i }) => {
      const uvS = uv0.add(vogelDiskSample(i, int(bloqueurs), phi).mul(rR));
      const prof = textureLoad(depthTexture, ivec2(clamp(uvS, 0, 0.9999).mul(taille))).r;
      const d = (inv ? prof.sub(z) : z.sub(prof)).mul(p.portee).toVar();
      If(d.greaterThan(0), () => { somme.addAssign(d); nb.addAssign(1); });
    });
    const res = float(1).toVar();
    If(nb.greaterThan(0), () => {
      const r = max(somme.div(nb).mul(p.tan).div(p.largeur), p.rayonMin.div(taille)).toVar(), s = float(0).toVar();
      Loop({ start: int(0), end: int(prises), type: 'int' }, ({ i }) => {
        s.addAssign(texture(depthTexture, uv0.add(vogelDiskSample(i, int(prises), phi.add(2.4)).mul(r))).compare(z));
      });
      res.assign(s.div(prises));
    });
    return res;
  });
  const maj = () => { const c = lumiere.shadow.camera; p.largeur.value = c.right - c.left; p.portee.value = c.far - c.near; };
  maj();
  return { filtre, p, maj };
}

/**
 * Cadre la caméra d'ombre sur les projeteurs (boîte monde). Les points hors cadre sont éclairés, mais la
 * profondeur doit couvrir tout ce qui reçoit l'ombre.
 */
export function cadrerOmbre(lumiere, boite, { marge = 0.03, solY = -0.6, direction = null } = {}) {
  const c = boite.getCenter(new THREE.Vector3()), dir = (direction ?? lumiere.position.clone().sub(lumiere.target.position)).clone().normalize();
  const R = boite.getSize(new THREE.Vector3()).length() / 2, dist = R + 1;
  lumiere.target.position.copy(c); lumiere.position.copy(c).addScaledVector(dir, dist);
  lumiere.target.updateMatrixWorld(); lumiere.updateMatrixWorld();
  const m = new THREE.Matrix4().lookAt(lumiere.position, c, new THREE.Vector3(0, 1, 0)).setPosition(lumiere.position).invert();
  const b = new THREE.Box3(), v = new THREE.Vector3();
  let loin = 0;
  for (let i = 0; i < 8; i++) {
    v.set(i & 1 ? boite.max.x : boite.min.x, i & 2 ? boite.max.y : boite.min.y, i & 4 ? boite.max.z : boite.min.z);
    loin = Math.max(loin, dist + R + Math.max(0, v.y - solY) / Math.max(dir.y, 0.05)); // le rayon atteint le sol
    b.expandByPoint(v.applyMatrix4(m));
  }
  const cam = lumiere.shadow.camera, d = Math.max(b.max.x - b.min.x, b.max.y - b.min.y) / 2 + marge; // carré : texels isotropes
  const cx = (b.max.x + b.min.x) / 2, cy = (b.max.y + b.min.y) / 2;
  Object.assign(cam, { left: cx - d, right: cx + d, bottom: cy - d, top: cy + d, near: 0.1, far: loin });
  cam.updateProjectionMatrix();
  return { texel: 2 * d / lumiere.shadow.mapSize.x, cote: 2 * d, portee: cam.far - cam.near };
}

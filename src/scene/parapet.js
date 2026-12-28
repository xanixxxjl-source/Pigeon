// ─────────────────────────────────────────────────────────────────────────────
// Le parapet de pierre : un quai de Seine à l'heure dorée.
// Blocs de calcaire lutétien usés, joints moussus, lichens, et quelques menus objets.
//
//   parapet-pierre.js   la recette de la pierre (WGSL)     parapet-objets.js   les menus objets
//   parapet-cuisson.js  ses cartes, et la loupe            parapet-ombre.js    leur ombre portée
//   parapet-peau.js     le maillage, qui suit la caméra    parapet-matiere.js  leur matière
//   parapet-surface.js  la matière de la pierre
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import { uniform } from 'three/tsl';
import { cuirePierre } from './parapet-cuisson.js';
import { PROFIL } from './parapet-pierre.js';
import { Peau, AXE_L, AXE_D } from './parapet-peau.js';
import { materiauPierre } from './parapet-surface.js';
import { modelerObjets, poserObjets } from './parapet-objets.js';
import { materiauObjets } from './parapet-matiere.js';

/**
 * @param {THREE.WebGPURenderer} renderer
 * @param {{graine?:number, qualite?:number, dirSoleil?:THREE.Vector3}} [o]
 * @returns {Promise<{groupe:THREE.Group, hauteur:(x:number, z:number)=>number, reglages:object, obstacles:{x:number, z:number, rayon:number}[], cartes:object, eclairer:(dir:THREE.Vector3)=>void}>}
 *   Tout est en unités du monde. `obstacles` : les objets que l'oiseau doit contourner. `eclairer` : à appeler quand le soleil tourne, si `reglages.suivreSoleil` est faux.
 */
export async function creerParapet(renderer, { graine = 5, qualite = 1, dirSoleil = new THREE.Vector3(0.62, 0.55, 0.62) } = {}) {
  const groupe = new THREE.Group(); groupe.name = 'Parapet';
  const reglages = { relief: uniform(1), grain: uniform(1), ombrePropre: uniform(1), clarte: uniform(1), rugositeDiffuse: uniform(0.55), suivreCamera: true, suivreSoleil: true };
  const cuisson = cuirePierre(renderer, { graine, qualite }), objets = modelerObjets({ graine, qualite }); // les objets se modèlent pendant que la carte graphique compile
  const cartes = await cuisson, { geometrie, boite, obstacles } = poserObjets(objets, cartes, { qualite });
  cartes.ombre.attacher(geometrie, boite);

  // ── soleil : l'ombre propre de la pierre est cuite pour une direction donnée
  const dirCuite = new THREE.Vector3(), soleil = uniform(new THREE.Vector3()), _d = new THREE.Vector3(), _a = new THREE.Vector3();
  const change = dir => _d.copy(dir).normalize().distanceToSquared(dirCuite) > 3e-4; // un écart d'un degré ne se voit pas : le tremblé du disque solaire, en mode photo, ne relance rien
  const eclairer = dir => {
    if (!change(dir)) return;
    dirCuite.copy(_d); cartes.eclairer(soleil.value.set(_d.dot(AXE_L), _d.dot(AXE_D), _d.y));
  };
  eclairer(dirSoleil);

  // ── maillages : la pierre, dont les nœuds suivent la caméra et dont la loupe suit le regard, et tous les objets en un seul
  const peau = new Peau(qualite >= 1 ? 396 : 300, qualite >= 1 ? 222 : 170);
  let lumiere = null, demande = false;
  peau.S.onRenderUpdate(({ camera, scene }) => { // on est au milieu d'un rendu : ce qui touche aux cartes attend qu'il s'achève
    if (reglages.suivreCamera && camera?.isPerspectiveCamera) {
      peau.suivre(camera);
      if (!demande) { demande = true; queueMicrotask(() => { demande = false; cartes.approcher(peau.regard); }); }
    }
    if (!reglages.suivreSoleil || !scene) return;
    if (!lumiere?.parent) { lumiere = null; scene.traverse(o => { if (!lumiere && o.isDirectionalLight) lumiere = o; }); }
    if (lumiere && change(_a.setFromMatrixPosition(lumiere.matrixWorld).sub(_d.setFromMatrixPosition(lumiere.target.matrixWorld)))) queueMicrotask(() => eclairer(_a));
  });
  for (const [nom, forme, matiere] of [['Pierre', peau.geometrie, materiauPierre(peau, cartes, soleil, reglages)], ['Menus objets', geometrie, materiauObjets(cartes, soleil)]]) {
    const maillage = new THREE.Mesh(forme, matiere);
    maillage.name = nom; maillage.frustumCulled = false; maillage.castShadow = maillage.receiveShadow = true; groupe.add(maillage);
  }

  /** Hauteur du dessus au point (x, z) du monde ; suit l'arrondi des arêtes, −9 hors du parapet. */
  const hauteur = (x, z) => {
    const s = x * AXE_L.x + z * AXE_L.z, t = x * AXE_D.x + z * AXE_D.z - PROFIL.axe, a = Math.abs(t), { plat, rayon } = PROFIL;
    if (a >= plat + rayon) return -PROFIL.bas;
    const f = Math.asin(THREE.MathUtils.clamp((a - plat) / rayon, 0, 1)), w = Math.sign(t) * (Math.min(a, plat) + rayon * f);
    return -rayon * (1 - Math.cos(f)) + cartes.hauteur(s, w) * Math.cos(f);
  };

  return { groupe, hauteur, reglages, obstacles, cartes, eclairer };
}

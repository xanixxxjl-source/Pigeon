// ─────────────────────────────────────────────────────────────────────────────
// Passe plein écran : un nœud peint dans sa propre cible, seulement quand on le demande.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';

/** Une cible sans tampon de profondeur : une passe plein écran n'en a pas l'usage. */
export const A_PLAT = { depthBuffer: false };

export class Passe {
  /** @param {number} o.part  taille de la cible, en fraction de l'image ; le reste de `o` règle la cible (HDR par défaut) */
  constructor(nom, noeud, { part = 1, ...o } = {}) {
    const m = new THREE.NodeMaterial(); m.name = nom; m.fragmentNode = noeud;
    this.quad = new THREE.QuadMesh(m); this.part = part;
    this.cible = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, ...A_PLAT, ...o }); this.cible.texture.name = nom;
  }
  /** @param {THREE.Vector2} taille  de l'image, en pixels */
  tailler({ x, y }) { this.cible.setSize(Math.ceil(x * this.part), Math.ceil(y * this.part)); }
  /** @param {THREE.Vector2} taille  de l'image, en pixels   @returns {THREE.Texture} */
  rendre(renderer, taille) {
    const { cible } = this, avant = renderer.getRenderTarget(); this.tailler(taille);
    renderer.setRenderTarget(cible); this.quad.render(renderer); renderer.setRenderTarget(avant);
    return cible.texture;
  }
}

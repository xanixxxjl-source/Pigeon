// ─────────────────────────────────────────────────────────────────────────────
// Fondu du décor : quand on promène le soleil, le ciel repeint prend peu à peu la place de l'ancien.
//
// Juste avant le repeint, le décor est pris seul, sans l'oiseau ni la pierre, à demi-taille : il est
// flou. Il reste ensuite derrière eux, de plus en plus pâle, dans la direction où il a été vu, si
// bien que l'appareil peut tourner pendant ce temps.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import { Fn, If, mix, positionWorldDirection, texture, uniform, vec2, vec4 } from 'three/tsl';
import { A_PLAT } from './passe.js';

const DUREE = 300, PAS = 40; // ms ; une image qui se fait attendre, comme celle du repeint, n'avance pas le fondu davantage

export class Fondu {
  avance = null; vue = 0; // où en est le fondu (ms), nul hors d'un fondu ; instant de sa dernière image
  tenu = false; // l'ancien décor reste entier, le temps que le nouveau se peigne
  /** @param {{scene:THREE.Scene, camera:THREE.Camera, eclats:THREE.Mesh}} o  le décor : l'arrière-plan de la scène, et les éclats additifs posés devant lui */
  constructor(renderer, { scene, camera, eclats }) {
    const neuf = scene.backgroundNode, m = eclats.material, cible = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, ...A_PLAT }), ancien = texture(cible.texture);
    const part = uniform(0), vers = uniform(new THREE.Matrix4()); // part de l'ancien décor ; du monde à l'image où il a été pris
    cible.texture.name = 'Décor d’avant'; m.fragmentNode = m.fragmentNode.mul(part.oneMinus());
    scene.backgroundNode = Fn(() => {
      const c = vec4(neuf).toVar();
      If(part.greaterThan(0), () => {
        const q = vers.mul(vec4(positionWorldDirection, 0)).toVar();
        c.assign(mix(c, ancien.sample(q.xy.div(q.w).mul(vec2(0.5, -0.5)).add(0.5)).level(0), part));
      });
      return c;
    })();
    const decor = new THREE.Scene(), jumeaux = new THREE.Mesh(eclats.geometry, m); decor.backgroundNode = neuf; jumeaux.frustumCulled = false; decor.add(jumeaux);
    Object.assign(this, { renderer, camera, eclats, jumeaux, cible, part, vers, decor });
  }
  get enCours() { return this.avance !== null; }

  /** Retient le décor tel qu'il se montre. À appeler juste avant de le repeindre ; le fondu part une fois la peinture finie, à `lacher()`. */
  prendre({ x, y }) {
    const { renderer: r, camera, cible } = this, avant = r.getRenderTarget(); cible.setSize(Math.ceil(x / 2), Math.ceil(y / 2));
    this.part.value = 0; this.avance = 0; this.tenu = true; this.jumeaux.visible = this.eclats.visible;
    r.setRenderTarget(cible); r.render(this.decor, camera); r.setRenderTarget(avant); this.vers.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  }
  /** À chaque image. */
  maj() {
    if (this.avance === null) return;
    if (this.tenu) { this.part.value = 1; return; }
    const t = performance.now(); this.avance += Math.min(PAS, Math.max(0, t - this.vue)); this.vue = t;
    const x = Math.min(1, this.avance / DUREE); this.part.value = 1 - x * x * (3 - 2 * x); if (x === 1) this.avance = null;
  }
  lacher() { this.tenu = false; this.vue = Infinity; }
  /** Le nouveau décor se montre d'un coup. */
  couper() { this.part.value = 0; this.avance = null; this.tenu = false; }
}

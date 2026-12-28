// ─────────────────────────────────────────────────────────────────────────────
// Environnement préfiltré (PMREM) : le panorama tel que le voient des surfaces de plus en
// plus mates, un niveau de cube par rugosité. Même disposition et même loi que le
// générateur de Three, mais lu directement dans le panorama et par une boucle que le
// compilateur ne déroule pas : une demi-seconde de compilation en moins au démarrage.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import { Fn, If, Loop, positionWorldDirection, uniform, float, int, vec3, vec4, abs, cos, sin, cross, log2, max, normalize, select, sqrt } from 'three/tsl';
import { uvPanorama } from './lointain-outils.js';

const COTE = 256, PRISES = [1, 96, 192, 512, 1024, 2048]; // un niveau par entrée : de moins en moins de texels, de plus en plus de lumière à réunir

export class Prefiltre {
  /** @param {TextureNode} source  panorama équirectangulaire (monde) avec ses niveaux de détail */
  constructor(source, largeur) {
    const c = this.cible = new THREE.CubeRenderTarget(COTE, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false, minFilter: THREE.LinearMipmapLinearFilter });
    PRISES.forEach((_, i) => c.texture.mipmaps.push({ width: COTE >> i, height: COTE >> i }));
    c.texture.isPMREMTexture = true; c.texture.name = 'Environnement préfiltré'; // Three le lit tel quel
    this.rugosite = uniform(0); this.prises = uniform(1, 'int');

    const m = new THREE.NodeMaterial(); m.name = 'Préfiltrage'; m.side = THREE.BackSide; m.blending = THREE.NoBlending; m.depthTest = m.depthWrite = false;
    const lire = (d, niveau) => source.sample(uvPanorama(d, -Math.PI / 2, Math.PI / 2)).level(niveau).rgb;
    m.fragmentNode = Fn(() => {
      const N = normalize(positionWorldDirection).toVar(), somme = vec3(0).toVar(), poids = float(0).toVar();
      If(this.prises.lessThan(2), () => { somme.assign(lire(N, Math.log2(largeur / (4 * COTE)))); poids.assign(1); }).Else(() => {
        // lobe GGX échantillonné selon son importance, en spirale ; chaque prise lit le niveau de détail qui couvre son angle solide
        const a2 = this.rugosite.pow(4).toVar(), n = float(this.prises).toVar();
        const e1 = normalize(cross(select(abs(N.y).lessThan(0.99), vec3(0, 1, 0), vec3(1, 0, 0)), N)).toVar(), e2 = cross(N, e1).toVar();
        Loop({ start: int(0), end: this.prises, type: 'int' }, ({ i }) => {
          const x = float(i).add(0.5).div(n), q = float(1).div(x.oneMinus().add(a2.mul(x))).toVar(), nl = x.oneMinus().sub(a2.mul(x)).mul(q).toVar(), t = float(i).mul(2.39996323);
          If(nl.greaterThan(0), () => {
            const L = N.mul(nl).add(e1.mul(cos(t)).add(e2.mul(sin(t))).mul(sqrt(max(nl.mul(nl).oneMinus(), 0)))).toVar();
            const angle = a2.mul(q).mul(q).mul(4 * Math.PI).div(n), texel = sqrt(L.y.mul(L.y).oneMinus().max(0.05)).mul(4 * Math.PI * Math.PI / (largeur * largeur));
            somme.addAssign(lire(L, max(log2(angle.div(texel)).mul(0.5).add(0.5), 0)).mul(nl)); poids.addAssign(nl);
          });
        });
      });
      return vec4(somme.div(poids), 1);
    })();
    this.camera = new THREE.CubeCamera(1, 10, c); this.boite = new THREE.Mesh(new THREE.BoxGeometry(5, 5, 5), m);
  }
  get texture() { return this.cible.texture; }

  rendre(renderer) {
    const fin = PRISES.length - 1;
    PRISES.forEach((n, i) => {
      this.rugosite.value = 1 - Math.sqrt(1 - i / fin); this.prises.value = n; // correspondance niveau ↔ rugosité de PMREMGenerator
      this.camera.activeMipmapLevel = i; this.camera.update(renderer, this.boite);
    });
  }
}

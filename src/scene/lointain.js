// ─────────────────────────────────────────────────────────────────────────────
// Le lointain et la lumière : tout ce qui entoure l'oiseau, un quai de Seine.
//
// Chaîne, parcourue une fois (initialisation, changement de soleil ou d'ambiance) :
//   atmosphère → ciel et nuages → ville éclairée → fleuve et quai → panorama net
//     → panorama défocalisé (arrière-plan) · panorama pour l'œil · environnement PMREM
// Ensuite l'arrière-plan ne coûte plus que quelques lectures de texture par pixel. S'y
// ajoutent à chaque image ce qui bouge ou change avec le point de vue : l'eau qui ondule, les
// éclats du soleil, et le parapet prolongé par le calcul au-delà de la vraie pierre.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import { Fn, uv, texture, uniform, vec2, vec4, screenCoordinate, ivec2, mix } from 'three/tsl';
import { LARGEUR, DECALAGE, PARAPET, textureBlanche, bruits, versVille, Ombre, directionPanorama } from './lointain-outils.js';
import { Atmosphere, radianceCiel, lireCiel } from './lointain-ciel.js';
import { Ville, creerEclairage, NB_CIEL } from './lointain-ville.js';
import { composition } from './lointain-composition.js';
import { reglagesEau } from './lointain-eau.js';
import { dessusDuParapet } from './lointain-parapet.js';
import { defocaliser, reglagesFlou, noeudFond } from './lointain-flou.js';
import { Eclats } from './lointain-eclats.js';
import { Prefiltre } from './lointain-reflets.js';

/**
 * Air : masse, aerosols, angstrom, brume. Ciel : cumulus, cirrus, voile, graine (disposition des nuages). Arbres : jaune.
 * Fleuve : agitation (pente des vagues), corps (couleur propre de l'eau, tirée vers le bleu : la vraie Seine est plus verte, et le plumage gris s'y détacherait moins).
 */
export const AMBIANCES = {
  doree: { nom: 'Heure dorée', masse: 1.0, aerosols: 0.10, angstrom: 1.3, cumulus: 0.30, cirrus: 0.30, voile: 0, brume: 0.00055, agitation: 0.17, corps: [0.035, 0.100, 0.180], jaune: 0.36, graine: 19.3 },
  matin: { nom: 'Matin clair', masse: 0.75, aerosols: 0.06, angstrom: 1.2, cumulus: 0.25, cirrus: 0.25, voile: 0, brume: 0.0009, agitation: 0.14, corps: [0.028, 0.110, 0.210], jaune: 0.14, graine: 15.8 },
  couvert: { nom: 'Ciel couvert', masse: 1.0, aerosols: 0.25, angstrom: 1.0, cumulus: 0, cirrus: 0, voile: 1, brume: 0.0006, agitation: 0.10, corps: [0.026, 0.044, 0.044], jaune: 0.24, graine: 3.1 },
};

/** Peint un nœud plein cadre dans une cible. */
class Passe {
  constructor(nom, noeud, additif = false) {
    const m = new THREE.NodeMaterial(); m.name = nom; m.fragmentNode = noeud; m.depthTest = m.depthWrite = false;
    m.vertexNode = vec4(uv().mul(vec2(2, -2)).add(vec2(-1, 1)), 0, 1); // QuadMesh.render() en poserait un autre, que la compilation anticipée ne connaîtrait pas
    if (additif) { m.transparent = true; m.blending = THREE.CustomBlending; m.blendSrc = m.blendDst = m.blendSrcAlpha = m.blendDstAlpha = THREE.OneFactor; }
    this.quad = new THREE.QuadMesh(m);
  }
  /** `bandes` répartit le travail en plusieurs envois : une carte graphique modeste n'est jamais prise plus de deux secondes d'affilée, délai au-delà duquel Windows la croit figée et la redémarre. */
  bande(renderer, cible, i, bandes) {
    const auto = renderer.autoClear, h = cible.height / bandes; renderer.setRenderTarget(cible); cible.scissorTest = bandes > 1;
    cible.scissor.set(0, i * h, cible.width, h); renderer.autoClear = auto && i === 0; renderer.render(this.quad, this.quad.camera);
    renderer.autoClear = auto;
  }
  rendre(renderer, cible) { this.bande(renderer, cible, 0, 1); }
}
const cibleHDR = (l, h, nom, o = {}) => {
  const c = new THREE.RenderTarget(l, h, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false, ...o });
  c.texture.wrapS = THREE.RepeatWrapping; c.texture.name = nom; return c;
};
const textureVide = () => {
  const t = new THREE.DataTexture(new Uint16Array(4), 1, 1, THREE.RGBAFormat, THREE.HalfFloatType);
  t.minFilter = t.magFilter = THREE.LinearFilter; t.wrapS = THREE.RepeatWrapping; t.needsUpdate = true; return t;
};

export class Lointain {
  constructor(renderer, { dirSoleil = new THREE.Vector3(0.85, 0.45, -0.12), ambiance = 'doree' } = {}) {
    this.renderer = renderer;
    this.dirSoleil = dirSoleil.clone().normalize();
    this.ambiance = ambiance;
    this.conserver = false; // garder les images intermédiaires (200 Mo) : pages de contrôle seulement
    this.soleil = { couleur: new THREE.Color(1, 1, 1), intensite: 1 };
    this.temps = uniform(0);
    // Le plumage et la pierre renvoient moitié moins de lumière que les vrais : l'image est exposée en conséquence, et le lointain, juste lui, serait délavé.
    this.luminosite = uniform(0.62); // du fond et des éclats à l'image ; sans effet sur la lumière qu'ils donnent
    // Place de l'appareil et décentrement de la vue, relevés par `animer`. Le mode photo les fait varier à chaque pose pour simuler l'ouverture ; le lointain, déjà flouté, le serait deux fois.
    this.appareil = uniform(new THREE.Vector3()); this.centre = uniform(new THREE.Vector2());
    this.flou = reglagesFlou(); this.eau = reglagesEau();

    const B = bruits(textureBlanche()), ecl = this.ecl = creerEclairage();
    const n = this.n = {}; for (const k of ['table', 'ciel', 'terre', 'image', 'net', 'flou', 'panorama']) n[k] = texture(textureVide());
    this.cCiel = { S: ecl.S, echelle: uniform(1), Ehaut: uniform(new THREE.Vector3()), nuages: uniform(new THREE.Vector4()), voileCouleur: uniform(new THREE.Vector3()) };
    const peindreCiel = radianceCiel(this.cCiel, n.table, B), ciel = lireCiel(n.ciel);
    this.ombre = new Ombre(renderer, 4096, 'Ombres du soleil');
    this.ville = new Ville(renderer, { B, ciel, ombre: this.ombre, ecl });
    this.part = uniform(1 / NB_CIEL);

    this.passes = {
      ciel: new Passe('Ciel', vec4(peindreCiel(directionPanorama(uv(), 0, Math.PI / 2)), 1)),
      cumul: new Passe('Cumul de la ville', n.image.load(ivec2(screenCoordinate.xy)).mul(this.part), true),
      net: new Passe('Panorama net', composition({ B, ciel, terre: n.terre, ombre: this.ombre, ecl, eau: this.eau })),
      flou: new Passe('Défocalisation', defocaliser(n.net, this.flou)),
      reduit: new Passe('Panorama réduit', this.#reduire(B)),
    };
    this.cibles = {
      flou: cibleHDR(LARGEUR, LARGEUR / 2, 'Lointain défocalisé'),
      panorama: cibleHDR(LARGEUR / 2, LARGEUR / 4, 'Panorama', { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter }),
    };
    n.flou.value = this.cibles.flou.texture;
    n.panorama.value = this.panorama = this.cibles.panorama.texture;
    this.panorama.mapping = THREE.EquirectangularReflectionMapping;
    this.prefiltre = new Prefiltre(n.panorama, LARGEUR / 2);
    this.env = this.prefiltre.texture;
    this.vie = uniform(1); // ampleur des mouvements de l'eau dans l'arrière-plan
    this.fond = noeudFond({ flou: n.flou, reglages: this.flou, temps: this.temps, B, ecl, vie: this.vie, luminosite: this.luminosite, appareil: this.appareil, centre: this.centre });
    this.disques = new Eclats({ flou: this.flou, temps: this.temps, luminosite: this.luminosite, appareil: this.appareil, centre: this.centre });
    this.eclats = this.disques.objet;
  }

  /** Moyenne de quatre texels ; la pierre toute proche, que le vrai parapet cache à l'image, n'est peinte que pour l'éclairage et les reflets. */
  #reduire(B) {
    return Fn(() => {
      const pierre = dessusDuParapet({ B, ecl: this.ecl }, directionPanorama(vec2(uv().x.sub(DECALAGE / LARGEUR), uv().y), -Math.PI / 2, Math.PI / 2));
      return vec4(mix(this.n.net.sample(uv()).level(0).rgb, pierre.rgb, pierre.a), 1);
    })();
  }

  /** Lumière du jour : atmosphère, table du ciel, éclairement ambiant, exposition. */
  #lumiere() {
    const a = AMBIANCES[this.ambiance] ?? AMBIANCES.doree, { ecl } = this, S = versVille(this.dirSoleil).normalize();
    const cle = JSON.stringify([a, S]); if (cle === this.cle) return S; this.cle = cle;
    const atm = new Atmosphere({ dirSoleil: S, masse: a.masse, aerosols: a.aerosols, angstrom: a.angstrom });
    const s = atm.soleil, gris = [0.93, 1.0, 1.10];
    const axes = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]], cube = axes.map(() => [0, 0, 0]), d = new THREE.Vector3(), nz = 14, na = 40;
    // éclairement du ciel sur les six directions, nuages blancs compris
    const part = 0.45 * a.cumulus;
    for (let j = 0; j < nz; j++) for (let i = 0; i < na; i++) {
      const y = (j + 0.5) / nz, h = Math.sqrt(1 - y * y), t = (i + 0.5) / na * 2 * Math.PI; d.set(h * Math.cos(t), y, h * Math.sin(t));
      const L = atm.radiance(d), w = 2 * Math.PI / (nz * na);
      for (let c = 0; c < 3; c++) { const l = L[c] * (1 - part) + part * 0.17 * s[c]; axes.forEach((x, k) => { cube[k][c] += l * w * Math.max(0, d.x * x[0] + d.y * x[1] + d.z * x[2]); }); }
    }
    // exposition : une surface face au soleil reçoit 6,6 (soleil ≈ 5,5, ciel et nuages ≈ 1,1)
    const face = [0, 1, 2].map(c => s[c] + cube[2][c] * S.y + (S.x > 0 ? cube[0][c] : cube[1][c]) * Math.abs(S.x) * 0.6), lum = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const K = 6.6 / lum(face); let Es = s.map(x => x * K), E6 = cube.map(e => e.map(x => x * K));
    this.cCiel.echelle.value = K; this.cCiel.Ehaut.value.set(...atm.versSoleil(1.8).map(x => x * K)); // au-dessus des brumes, le soleil est plus blanc
    this.voile = a.voile > 0;
    const voile = gris.map(g => g * (a.voile ? 1.85 : 0.37));
    if (a.voile) { // ciel couvert : le soleil ne perce qu'en lueur
      Es = [0.74, 0.72, 0.68]; E6 = axes.map(x => gris.map(g => g * 1.85 * Math.PI * (x[1] > 0 ? 0.78 : x[1] < 0 ? 0 : 0.32)));
    }
    ecl.S.value.copy(S); ecl.Esoleil.value.set(...Es);
    E6.forEach((e, i) => ecl.cube.array[i].set(...e, 0));
    const horiz = [0, 1, 2].map(c => Es[c] * S.y + E6[2][c]); ecl.sol.value.set(...horiz.map((e, c) => e * [0.20, 0.185, 0.165][c]));
    ecl.pierre.value.set(...horiz.map((e, c) => e * PARAPET.teinte[c] / Math.PI));
    this.cCiel.nuages.value.set(a.cumulus, a.cirrus, a.voile, a.graine); this.cCiel.voileCouleur.value.set(...voile);
    ecl.voile.value = a.brume; ecl.feuillage.value.set(a.jaune, 1.65); this.eau.agitation.value = a.agitation; this.eau.corps.value.setRGB(...a.corps);
    // directions du ciel, une par sous-image, pondérées par leur luminance
    const brut = Array.from({ length: NB_CIEL }, (_, i) => {
      const y = Math.max(0.07, (i + 0.5) / NB_CIEL), h = Math.sqrt(1 - y * y), t = i * 2.399963; d.set(h * Math.cos(t), y, h * Math.sin(t));
      return [d.x, d.y, d.z, a.voile ? 1 + 2 * y : lum(atm.radiance(d))];
    });
    const moy = brut.reduce((m, b) => m + b[3], 0) / NB_CIEL; brut.forEach((b, i) => ecl.dirs.array[i].set(b[0], b[1], b[2], Math.min(b[3] / moy, 4)));
    const M = Math.max(...Es); this.soleil.couleur.setRGB(Es[0] / M, Es[1] / M, Es[2] / M); this.soleil.intensite = M;
    this.atmosphere = atm;
    this.n.table.value.dispose(); this.n.table.value = atm.texture();
    return S;
  }

  /** Images intermédiaires d'une peinture ; `k` les réduit quand il ne s'agit que de compiler. */
  #intermediaires(k = 1) {
    const L = LARGEUR / k, t = { ciel: cibleHDR(L / 2, L / 8, 'Ciel'), image: cibleHDR(L, L / 4, 'Ville, sous-image', { depthBuffer: true }), terre: cibleHDR(L, L / 4, 'Ville'), net: cibleHDR(L, L / 2, 'Panorama net') };
    t.image.depthTexture = new THREE.DepthTexture(L, L / 4, THREE.FloatType);
    for (const nom in t) this.n[nom].value = t[nom].texture;
    this.ombre.allouer(this.ombre.taille / k); this.ville.ombreCiel.allouer(this.ville.ombreCiel.taille / k);
    return t;
  }
  #liberer(t) { for (const nom in t) t[nom].dispose(); this.ombre.liberer(); this.ville.ombreCiel.liberer(); }

  /** Isole une suite de rendus de l'état courant du moteur. */
  #aPart(travail) {
    const r = this.renderer, cible = r.getRenderTarget(), face = r.getActiveCubeFace(), niveau = r.getActiveMipmapLevel(), mrt = r.getMRT(), auto = r.autoClear, prof = r.depth, coul = r.getClearColor(new THREE.Color()), alpha = r.getClearAlpha();
    r.setMRT(null); r.autoClear = true; r.setClearColor(0x000000, 0);
    try { return travail(r); } finally { r.setRenderTarget(cible, face, niveau); r.setMRT(mrt); r.autoClear = auto; r.depth = prof; r.setClearColor(coul, alpha); }
  }

  /**
   * Compile les shaders en parallèle, sans bloquer la page. Facultatif, à attendre avant le premier
   * `actualiser()` : sans cela il les compile lui-même, l'un après l'autre.
   */
  async preparer() {
    const { passes, ville, cibles, prefiltre } = this, S = this.#lumiere(), t = this.#intermediaires(256);
    const compilation = Promise.all(this.#aPart(r => {
      // compileAsync suppose à toute cible la profondeur de l'écran : on lui dit la vérité
      const compiler = (cible, objet, camera = objet.camera) => { r.setRenderTarget(cible); r.depth = cible.depthBuffer; return r.compileAsync(objet, camera); };
      return [
        compiler(t.image, ville.vue, ville.camera), compiler(ville.ombreCiel.cible, ville.vueOmbre, ville.camera), compiler(t.net, passes.net.quad), compiler(t.ciel, passes.ciel.quad),
        compiler(t.terre, passes.cumul.quad), compiler(cibles.flou, passes.flou.quad), compiler(cibles.panorama, passes.reduit.quad), compiler(prefiltre.cible, prefiltre.boite, prefiltre.camera.children[0]),
      ];
    }));
    ville.implanter(S); // la ville se bâtit pendant que la carte graphique compile
    await compilation; this.#liberer(t);
    return this;
  }

  /** Repeint tout, d'un coup. À appeler hors d'une passe de rendu. */
  actualiser() { for (const _ of this.repeindre()); return this; }
  /**
   * Même travail, par petites touches : chaque `next()` en fait une et dit si la carte graphique y a pris part (1) ou non (0).
   * L'arrière-plan et la lumière sur l'oiseau ne changent qu'aux dernières ; en attendant, il faut montrer l'ancien décor (voir rendu/fondu.js).
   * @param {{bati?:boolean}} [o]  `bati` faux : la ville garde la trouée d'un soleil voisin, le temps d'un geste
   */
  *repeindre({ bati = true } = {}) {
    const { passes, cibles, ville } = this, S = this.#lumiere(); yield 0;
    if (bati || !ville.pour) for (const _ of ville.batir(S)) yield 0;
    const t = this.#intermediaires();
    try {
      this.#aPart(r => passes.ciel.rendre(r, t.ciel)); yield 1;
      this.#aPart(r => { r.setRenderTarget(t.terre); r.clear(); ville.ombrerSoleil(); }); yield 1;
      for (let i = 0; i < NB_CIEL; i++) { this.#aPart(r => { ville.peindre(t.image, i); r.autoClear = false; passes.cumul.rendre(r, t.terre); }); yield 1; }
      for (let i = 0; i < 8; i++) { this.#aPart(r => passes.net.bande(r, t.net, i, 8)); yield 1; }
      for (let i = 0; i < 16; i++) { this.#aPart(r => passes.flou.bande(r, cibles.flou, i, 16)); yield 1; }
      this.#aPart(r => passes.reduit.rendre(r, cibles.panorama)); yield 1;
      this.#aPart(r => this.prefiltre.rendre(r));
    } finally { if (!this.conserver) this.#liberer(t); }
    this.disques.semer({ S, Esoleil: this.ecl.Esoleil.value.toArray(), sources: this.voile ? [] : ville.sources, auSoleil: ville.auSoleil, variance: 2 * this.eau.agitation.value ** 2 + 0.004, rayon: this.flou.rayon.value });
  }

  /** À chaque image, une fois la caméra réglée (jamais pendant les poses du mode photo). Les éclats se placent en deçà de son plan lointain. */
  animer(temps, camera) {
    this.temps.value = temps; if (!camera) return;
    const p = camera.projectionMatrix.elements;
    this.appareil.value.copy(camera.position); this.centre.value.set(p[8], p[9]); this.disques.portee.value = Math.min(camera.far * 0.8, 200);
  }
}

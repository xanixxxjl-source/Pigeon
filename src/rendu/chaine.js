// ─────────────────────────────────────────────────────────────────────────────
// Chaîne de rendu en temps réel.
//
//   1. pré-passe sans éclairage (normales, profondeur) ;
//   2. occlusion ambiante à deux échelles et ombres de contact, injectées dans l'éclairage
//      — l'occlusion n'assombrit que la lumière du ciel, jamais le soleil ;
//   3. image principale : MSAA ×4, alpha → couverture, suréchantillonnée ;
//   4. profondeur de champ, flou de mouvement, halo, vignettage, rendu des tons, netteté, grain.
//
// Pas d'anticrénelage temporel : la tête d'un pigeon bouge par saccades, elle laisserait
// des traînées. Les barbes sont résolues par les échantillons de chaque image.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import {
  Fn, float, uint, vec2, vec3, vec4, uniform, texture, textureSize, pass, mrt, normalView, normalWorldGeometry, faceDirection, positionWorld, smoothstep, context, builtinAOContext, builtinShadowContext, rtt, uv,
  screenUV, screenCoordinate, screenSize, toneMapping, workingToColorSpace, luminance, mix, dot, pow, max, exp, hash, frameId, perspectiveDepthToViewZ,
} from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { sss } from 'three/addons/tsl/display/SSSNode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { sharpen } from 'three/addons/tsl/display/SharpenNode.js';
import { penombre, cadrerOmbre } from './penombre.js';
import { profondeurDeChamp } from './flou.js';
import { Mouvement } from './mouvement.js';
import { Fondu } from './fondu.js';
import { Passe, A_PLAT } from './passe.js';
import { repeter } from './repetition.js';

export const REGLAGES = {
  echelle: 2, echantillons: 4,
  aoFin: { rayon: 0.07, ech: 16, force: 0.30 }, aoLarge: { rayon: 1.6, ech: 16, force: 0.60, res: 0.5 }, abri: 0.55,
  contact: { actif: true, distance: 0.10, epaisseur: 0.02, qualite: 0.7 },
  ombre: { carte: 4096, rayonDeg: 0.5, normalBias: 0, bias: -0.0002 },
  flou: { actif: true, distance: 9.6, ouverture: 0.035, prises: 64 }, // ouverture : rayon de la lentille
  tons: THREE.AgXToneMapping, exposition: 3.2, contraste: 1.9, saturation: 1.2,
  halo: 0.035, vignette: 0.22, nettete: 0.7, grain: 0.010,
};

const _taille = new THREE.Vector2();
/** Accentuation du direct (0 : au plus fort, 2 : aucune) : plus légère que celle de la photo, et d'autant plus que l'image est peu suréchantillonnée. Le contour des barbes se mettrait à grener. */
const accentuer = ({ nettete, echelle }) => Math.min(2, nettete + 0.35 + 0.5 * Math.min(1, Math.max(0, 1.8 - echelle)));

export class Chaine {
  /** @param {{scene, camera, soleil:THREE.DirectionalLight, boite:THREE.Box3, reglages?:object, phase?:object, oiseau?:{groupe, squelette}, eclats?:THREE.Mesh}} o  `oiseau` : ce qui bouge, pour le flou de mouvement ; `eclats` : ceux du décor, pour le fondre quand il est repeint */
  constructor(renderer, { scene, camera, soleil, boite, reglages = {}, phase, radiance = null, oiseau = null, eclats = null }) {
    Object.assign(this, { renderer, scene, camera, soleil, boite, phase, radiance, modePhoto: false });
    const g = this.g = structuredClone(REGLAGES);
    for (const [k, v] of Object.entries(reglages)) g[k] = v && typeof v === 'object' ? { ...g[k], ...v } : v;

    // ── ombre du soleil ──
    const sh = soleil.shadow;
    soleil.castShadow = true; sh.mapSize.setScalar(g.ombre.carte); sh.normalBias = g.ombre.normalBias; sh.bias = g.ombre.bias;
    this.dirSoleil = soleil.position.clone().sub(soleil.target.position).normalize();
    this.penombre = penombre(soleil, { rayonDeg: g.ombre.rayonDeg, phase });
    sh.filterNode = this.penombre.filtre;
    this.recadrer();

    // ── 1. pré-passe ──
    const pre = this.pre = pass(scene, camera, { samples: 0 });
    pre.name = 'Pré-passe'; pre.transparent = false; pre.lighting = new THREE.Lighting(); pre.lighting.enabled = false;
    const marque = uniform(0).onObjectUpdate(({ object: o }) => { while (o && o !== oiseau?.groupe) o = o.parent; return o ? 1 : 0; }); // l'oiseau, distingué du décor
    pre.setMRT(mrt({ output: vec4(normalView, marque) }));
    pre.contextNode = context({ decoupe: 'nette' });
    const N = pre.getTextureNode('output'), P = pre.getTextureNode('depth');

    // ── 2. occlusion et contact ──
    const occ = p => { const a = ao(P, N, camera); a.radius.value = p.rayon; a.samples.value = p.ech; a.scale.value = p.force; a.resolutionScale = p.res ?? 1; return a; };
    this.aoFin = occ(g.aoFin); this.aoLarge = occ(g.aoLarge);
    const proche = uniform(camera.near), loin = uniform(camera.far); proche.onRenderUpdate(() => camera.near); loin.onRenderUpdate(() => camera.far);
    const zVue = (t, q) => perspectiveDepthToViewZ(t.sample(q).r, proche, loin);
    const large = rtt(vec4(vec3(this.#apaiser(this.aoLarge.getTextureNode(), q => zVue(P, q))), 1), null, null, { ...A_PLAT, resolutionScale: g.aoLarge.res });
    // le minimum et non le produit : pas de double occlusion au contact
    this.occlusion = rtt(vec4(vec3(this.aoFin.getTextureNode().sample(uv()).r.min(large.sample(uv()).r)), 1), null, null, A_PLAT);
    const AO = this.lisse(this.occlusion);
    // l'oiseau se cache le ciel à lui-même et fait de l'ombre à la pierre qui l'éclaire par-dessous : l'un et l'autre dépassent de l'écran. Mesuré sur la photo, qui les calcule
    const dessous = normalWorldGeometry.y.oneMinus().mul(0.5), abri = dessous.pow3().mul(g.abri).mul(smoothstep(0.1, 0.5, positionWorld.y)).oneMinus();
    let ctx = builtinAOContext(AO.mul(abri));
    if (g.contact.actif) {
      const S = this.contact = sss(P, camera, soleil);
      S.maxDistance.value = g.contact.distance; S.thickness.value = g.contact.epaisseur; S.quality.value = g.contact.qualite;
      const versSoleil = normalWorldGeometry.mul(faceDirection).dot(uniform(this.dirSoleil)); // une face qui lui tourne le dos ne reçoit que ce qui traverse la matière : feuille et mousse ne se font pas écran à elles-mêmes
      ctx = builtinShadowContext(max(this.lisse(S.getTextureNode()), smoothstep(0.1, -0.1, versSoleil)), soleil, ctx);
    }

    // ── 3. image principale ──
    const im = this.principale = pass(scene, camera, { samples: g.echantillons });
    im.name = 'Image'; im.setResolutionScale(g.echelle); im.contextNode = ctx;

    // ── 4. optique et tirage ──
    this.u = {
      exposition: uniform(g.exposition), contraste: uniform(g.contraste), saturation: uniform(g.saturation), vignette: uniform(g.vignette), grain: uniform(g.grain), halo: uniform(g.halo), nettete: uniform(accentuer(g)),
    };
    // l'image, suréchantillonnée, est d'abord ramenée à la taille de l'écran
    const Pi = im.getTextureNode('depth');
    this.flou = profondeurDeChamp(im.getTextureNode(), q => zVue(Pi, q), g.flou);
    // l'image sort de l'objectif par cette cible : en direct, la profondeur de champ la peint ; en photo, les poses accumulées. Le tirage est le même
    // sans flou, l'image passe quand même par une cible à elle : au même niveau que celle de la photo, elle partagerait son contexte dans Three.js, qui referait leurs programmes sans fin
    this.spirale = new Passe('Optique, spirale', g.flou.actif ? this.flou.noeud : vec4(rtt(vec4(im.rgb, 1), null, null, A_PLAT).rgb, 0));
    this.optique = new Passe('Optique', this.flou.lisser(texture(this.spirale.cible.texture)));
    this.entree = texture(this.optique.cible.texture); this.image = this.pipeline(this.entree);
    this.mouvement = oiseau && new Mouvement({ squelette: oiseau.squelette, camera, profondeur: P, normales: N, entree: this.entree.value });
    this.fondu = eclats && new Fondu(renderer, { scene, camera, eclats });
    this.allure = { budget: 6, front: 4 }; // préparation de la photo : discrète, tant que personne n'attend
  }

  /** L'occlusion large tire ses directions au hasard, pixel par pixel : moyenne 5 × 5 de ses propres pixels, sans déborder d'une surface sur une autre plus lointaine. */
  #apaiser(t, z) {
    return Fn(() => {
      const px = vec2(1).div(vec2(textureSize(t, 0))).toVar(), z0 = z(uv()).toVar(), s = vec2(0).toVar();
      for (let x = -2; x <= 2; x++) for (let y = -2; y <= 2; y++) { const q = uv().add(px.mul(vec2(x, y))).toVar(); s.addAssign(vec2(t.sample(q).r, 1).mul(exp(z(q).sub(z0).abs().mul(-12)))); }
      return s.x.div(s.y);
    })();
  }

  /** Moyenne 4 × 4 : efface la trame de bruit fixe des effets en espace écran. */
  lisse(t) {
    return Fn(() => {
      const px = vec2(1).div(vec2(this.tailleCss ??= uniform(new THREE.Vector2(1, 1)))).toVar(), s = float(0).toVar();
      for (const x of [-1.5, -0.5, 0.5, 1.5]) for (const y of [-1.5, -0.5, 0.5, 1.5]) s.addAssign(t.sample(screenUV.add(px.mul(vec2(x, y)))).r);
      return s.div(16);
    })();
  }

  recadrer(direction = this.dirSoleil) {
    this.dirSoleil.copy(direction);
    cadrerOmbre(this.soleil, this.boite, { direction: this.dirSoleil });
    this.penombre.maj();
  }

  pipeline(couleur) {
    const p = new THREE.RenderPipeline(this.renderer);
    p.outputColorTransform = false; p.outputNode = this.tirage(couleur);
    return p;
  }

  /** Du HDR linéaire à l'écran. Commun au temps réel et à la photo : passer de l'un à l'autre ne change ni exposition ni teinte. */
  tirage(hdr) {
    const { u, g } = this;
    const halo = bloom(hdr, 1, 0.7, 0);
    const c = mix(hdr.rgb, halo.rgb.div(3), u.halo); // diffusion de l'objectif, à énergie constante (les cinq poids de BloomNode somment à 3)
    const image = Fn(() => {
      const d = screenUV.sub(0.5).mul(vec2(screenSize.x.div(screenSize.y), 1)), v = float(1).div(dot(d, d).mul(u.vignette).add(1).pow(2));
      const t = toneMapping(g.tons, u.exposition, vec4(c.mul(v), 1)).rgb.toVar();
      t.assign(pow(max(t, 0), vec3(u.contraste)));
      t.assign(max(mix(vec3(luminance(t)), t, u.saturation), 0));
      return workingToColorSpace(vec4(t.clamp(0, 1), 1), THREE.SRGBColorSpace);
    })();
    const net = g.nettete < 2 ? sharpen(rtt(image, null, null, A_PLAT), u.nettete) : image;
    return Fn(() => {
      const f = float(frameId.mod(uint(97)));
      const a = hash(screenCoordinate.x.add(screenCoordinate.y.mul(4099)).add(f.mul(7919))), b = hash(screenCoordinate.y.add(screenCoordinate.x.mul(5021)).add(f.mul(104729)));
      const s = net.rgb.toVar(), l = luminance(s);
      return vec4(s.add(a.add(b).sub(1).mul(u.grain.mul(l.mul(l.oneMinus()).mul(2.4).add(0.35)).add(1 / 255))), 1); // triangulaire, de moyenne nulle
    })();
  }

  /** Suréchantillonnage de l'image principale (1 = une valeur par pixel d'écran et par axe). */
  get echelle() { return this.g.echelle; }
  set echelle(e) { if (e !== this.g.echelle) { this.g.echelle = e; this.principale.setResolutionScale(e); this.u.nettete.value = accentuer(this.g); } }

  /** Prépare tous les shaders de l'image sans bloquer la page ; `progres(x)` reçoit la part faite, de 0 à 1. */
  compiler(progres) { return repeter(this.renderer, () => this.rendre(true), { budget: 80, progres }); } // personne n'agit encore : de grands pas

  /** `tout` : même les passes dont cette image n'a pas besoin, pour les préparer. */
  rendre(tout = false) {
    const r = this.renderer, t = r.getDrawingBufferSize(_taille), { optique, mouvement, fondu } = this; let image = optique.cible.texture;
    if (tout && fondu) { fondu.prendre(t); fondu.couper(); }
    if (this.modePhoto) this.#poser();
    else { fondu?.maj(); this.tailleCss?.value.copy(t); this.flou.maj(this.camera, t); this.spirale.rendre(r, t); optique.rendre(r, t); if (mouvement) image = mouvement.rendre(r, t, tout); }
    this.entree.value = image; this.image.render();
  }

  // ── Photo ──────────────────────────────────────────────────────────────────
  /** Prépare la photo pendant que l'image en direct continue : module, shaders, lecture du ciel. Sans frais une fois fait. `presser` : quelqu'un attend. */
  async preparerPhoto(reglages = {}, presser = false) {
    if (presser) Object.assign(this.allure, { budget: 24, front: 16 });
    await (this.repetition ??= this.#repeterPhoto(reglages).catch(e => { this.repetition = null; throw e; }));
    await this.photo.lireCiel();
  }
  async #repeterPhoto(reglages) {
    const { ModePhoto } = await import('./photo.js');
    const p = this.photo = new ModePhoto(this.renderer, { scene: this.scene, camera: this.camera, soleil: this.soleil, boite: this.boite, phase: this.phase, radiance: this.radiance, reglages: { dome: !!this.radiance, ...reglages } });
    await p.lireCiel(); await repeter(this.renderer, () => p.essayer(this.optique.cible), this.allure); p.liberer(); this.repetee = true;
  }
  /** La pose peut commencer : shaders prêts, ciel relu, décor en place. */
  get photoPrete() { return !!this.repetee && this.photo.aJour && !this.fondu?.enCours; }
  /** La pose commence, sur-le-champ : l'image se construit sur place, puis reste affichée jusqu'à `arreterPhoto`. À n'appeler que si `photoPrete`. */
  poserPhoto(reglages = {}) {
    const { ouverture, distance } = this.flou.u, { p } = this.penombre;
    this.photo.demarrer({ ouverture: ouverture.value, distance: distance.value, rayonSoleilDeg: this.g.ombre.rayonDeg, ...reglages });
    this.tanSoleil = p.tan.value; p.tan.value = 0; // la pénombre vient désormais du disque solaire
    this.optique.tailler(this.renderer.getDrawingBufferSize(_taille)); // c'est là que l'image se construit ; l'écran a pu changer de taille entre-temps
    this.principale.setSize(1, 1); // la grande image du direct cède sa mémoire aux poses ; elle se reforme à la reprise
    this.u.nettete.value = this.g.nettete; this.modePhoto = true; this.cadence = 0; this.vue = performance.now();
  }
  /** Autant de poses par image affichée que la carte en rend sans que la page se fasse attendre. */
  #poser() {
    const r = this.renderer, t0 = performance.now(), ecart = t0 - this.vue; this.vue = t0;
    this.cadence = Math.min(12, Math.max(1, this.cadence + (ecart > 45 ? -1 : ecart < 30 ? 1 : 0)));
    for (let k = 0; k < this.cadence && this.photo.actif && (!k || performance.now() - t0 < 12); k++) { r.updateFrame(1 / 60); this.photo.echantillon(); }
    r.updateFrame(1 / 60); this.photo.verser(this.optique.cible);
  }
  arreterPhoto() {
    if (!this.modePhoto) return;
    this.photo.arreter(); this.photo.liberer(); this.penombre.p.tan.value = this.tanSoleil; this.u.nettete.value = accentuer(this.g); this.modePhoto = false;
  }
}

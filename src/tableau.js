// ─────────────────────────────────────────────────────────────────────────────
// Le tableau vivant : moteur, lumière, quai, pierre, oiseau, image.
// Il ne sait rien de la page ; celle-ci lui parle par quelques verbes :
// `voir`, `demander`, `eclairer`, `photographier`.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import { texture, equirectUV } from 'three/tsl';
import { creerMoteur } from './rendu/moteur.js';
import { Chaine } from './rendu/chaine.js';
import { POSE } from './rendu/mouvement.js';
import { Qualite } from './rendu/qualite.js';
import { souffler } from './rendu/repetition.js';
import { Lointain } from './scene/lointain.js';
import { PARAPET } from './scene/lointain-outils.js';
import { creerParapet } from './scene/parapet.js';
import { Pigeon } from './oiseau/pigeon.js';
import { creerComportement } from './vie/comportement.js';
import { Cadrage, VUES } from './cadrage.js';
import { MM } from './oiseau/anatomie.js';

/** Lumières proposées : position du soleil en degrés (azimut depuis l'avant de l'oiseau, vers sa droite ; hauteur). */
export const LUMIERES = {
  doree: { nom: 'Dorée', azimut: 24, hauteur: 24, exposition: 3.4, pupille: 0.6 },
  matin: { nom: 'Matinale', azimut: -20, hauteur: 27, exposition: 3.0, pupille: 0.8 },
  couvert: { nom: 'Voilée', azimut: 60, hauteur: 48, exposition: 3.8, pupille: 0.3 },
  contre: { nom: 'Contre-jour', azimut: -150, hauteur: 29, exposition: 3.1, pupille: 0.5, ambiance: 'doree' },
};
const SOL_ALBEDO = new THREE.Color(...PARAPET.teinte); // en photo, le quai renvoie à l'oiseau la même lumière qu'en direct

export function direction(azimut, hauteur, v = new THREE.Vector3()) {
  const a = THREE.MathUtils.degToRad(azimut), h = THREE.MathUtils.degToRad(hauteur);
  return v.set(Math.cos(h) * Math.cos(a), Math.sin(h), Math.cos(h) * Math.sin(a));
}
const PHOTO = { solAlbedo: SOL_ALBEDO, solY: 0 };
const OEIL_CLOS = ['ebrouement', 'bailler']; // gestes qui ferment l'œil : la photo le garde ainsi
/** Azimut (degrés, repère du soleil) d'où l'on regarde, à partir de l'écart entre l'appareil et ce qu'il vise. */
const azimutVu = ecart => 90 - THREE.MathUtils.radToDeg(_s.setFromVector3(ecart).theta);

export class Tableau {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{progres?:(part:number, quoi:string)=>void, surEvenement?:(nom:string, d:object)=>void}} o
   */
  static async creer(canvas, { progres = () => {}, surEvenement = () => {} } = {}) {
    const t = new Tableau(); t.canvas = canvas;
    const etape = async (part, quoi) => { progres(part, quoi); await souffler(); };

    await etape(0.02, 'Je réveille la carte graphique');
    const renderer = t.renderer = await creerMoteur({ canvas });
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2)); renderer.setSize(innerWidth, innerHeight, false);
    const scene = t.scene = new THREE.Scene(), camera = t.camera = new THREE.PerspectiveCamera(18, innerWidth / innerHeight, 0.2, 120);
    t.lumiere = 'doree'; t.azimut = LUMIERES.doree.azimut; t.hauteur = LUMIERES.doree.hauteur; t.dirSoleil = direction(t.azimut, t.hauteur);

    await etape(0.05, 'Je peins le ciel et le quai');
    const lointain = t.lointain = new Lointain(renderer, { dirSoleil: t.dirSoleil, ambiance: t.lumiere });
    await lointain.preparer?.(); await etape(0.2, 'Je peins le ciel et le quai'); await lointain.actualiser(); t.cielPeint = t.#ciel;
    scene.environment = lointain.env; scene.backgroundNode = lointain.fond; scene.add(lointain.eclats);
    const soleil = t.soleil = new THREE.DirectionalLight(lointain.soleil.couleur.clone(), lointain.soleil.intensite);
    soleil.position.copy(t.dirSoleil).multiplyScalar(6); scene.add(soleil, soleil.target);

    await etape(0.26, 'Je taille la pierre du parapet');
    const modeste = matchMedia('(pointer: coarse)').matches || navigator.deviceMemory < 4; // téléphone, petite mémoire : des cartes de pierre deux fois moins fines
    const parapet = t.parapet = await creerParapet(renderer, { dirSoleil: t.dirSoleil, qualite: modeste ? 0.5 : 1 });
    parapet.reglages.suivreSoleil = false; scene.add(parapet.groupe);

    await etape(0.34, 'Je modèle l’œil, le bec et les pattes');
    const pigeon = t.pigeon = new Pigeon(renderer, { env: lointain.env, panorama: lointain.panorama, dirSoleil: t.dirSoleil });
    await pigeon.modelerEnDouceur(souffler, x => progres(0.34 + 0.12 * x));
    scene.add(pigeon.groupe);

    t.vie = creerComportement({
      graine: (Math.random() * 1e9) | 0, automatique: true, surEvenement,
      territoire: { axe: [-0.63, 0.777], long: 170, large: 60, cap: [-39, 105], evite: (parapet.obstacles ?? []).map(o => [o.x / MM, o.z / MM, o.rayon / MM + 45]) },
      sol: (x, z) => parapet.hauteur(x * MM, z * MM) / MM,
      coteVu: () => (t.cadrage.azimut < 0 ? 1 : -1), // les gestes à faire voir se font du côté de l'appareil
    });
    t.cadrage = new Cadrage(camera, canvas, pigeon, t.vie);

    t.boite = new THREE.Box3(); t.#cadrerOmbre(true);
    const chaine = t.chaine = new Chaine(renderer, {
      scene, camera, soleil, boite: t.boite, oiseau: pigeon, eclats: lointain.eclats, phase: pigeon.reglages.phase, radiance: d => texture(lointain.panorama, equirectUV(d)).level(0).rgb,
      reglages: { exposition: LUMIERES.doree.exposition, echelle: 1.5 },
    });
    t.qualite = new Qualite(renderer, chaine);

    // la carte graphique prépare la pierre, l'œil et les pattes pendant que le processeur implante les plumes
    const nues = chaine.compiler();
    await etape(0.46, 'J’implante les plumes, une par une');
    await pigeon.emplumerEnDouceur(souffler, x => progres(0.46 + 0.22 * x));
    t.vie.maj(1 / 60, pigeon.pose); pigeon.actualiser(1 / 60);
    await etape(0.68, 'Je règle les matières');
    await nues; await chaine.compiler(x => progres(0.68 + 0.26 * x, 'Je règle les matières'));
    await etape(0.95, 'Je fais la mise au point');
    // premières images, jamais montrées ; une carte occupée ailleurs ne retient pas l'ouverture
    for (let k = 0, ms = Infinity; k < 9; k++) {
      t.#vivre(1 / 60); const duree = await Promise.race([t.qualite.mesurer(() => chaine.rendre()), new Promise(r => setTimeout(r, 700))]); await souffler();
      if (k > 1 && duree > 0) ms = Math.min(ms, duree);
      if (k === 6) t.qualite.amorcer(ms); // la finesse que cette carte permet
    }
    progres(1, '');
    return t;
  }

  /** Lance la boucle d'images. `surImage(dt)` est appelée après chaque image. */
  demarrer(surImage = () => {}) {
    let prec = performance.now();
    this.renderer.setAnimationLoop(t => {
      const dt = Math.min(Math.max(t - prec, 0) / 1000, 0.05); prec = t;
      this.#retailler();
      if (this.chaine.modePhoto) this.#exposer(dt); else { this.#vivre(dt); this.#repeindre(dt); this.#declencher(); }
      this.qualite.image(() => this.chaine.rendre(), this.chaine.modePhoto);
      surImage(dt);
    });
    setTimeout(() => this.chaine.preparerPhoto(PHOTO).catch(() => {}), 3000); // pendant qu'on regarde l'oiseau, la première photo se prépare
  }

  #vivre(dt) {
    const { vie, pigeon, cadrage, chaine, lointain, camera } = this;
    // l'image garde la trace des derniers centièmes de seconde : l'oiseau les vit à part
    const pose = Math.min(dt, POSE), jabot = this.jabot ? 0.1 * this.jabot() : 0, vivre = d => { vie.maj(d, pigeon.pose); if (jabot) pigeon.pose.jabot = Math.min(1, pigeon.pose.jabot + jabot); };
    if (dt > pose) { vivre(dt - pose); pigeon.squelette.resoudre(); }
    chaine.mouvement.ouvrir(pose); vivre(pose); this.#degagerOeil(dt);
    if (VUES[cadrage.vue].regard && !cadrage.libre) this.#soutenirLeRegard(dt);
    pigeon.actualiser(dt, { luminosite: LUMIERES[this.lumiere].pupille });
    cadrage.maj(dt); this.#cadrerOmbre();
    lointain.animer(this.sobre ? 0 : pigeon.temps, camera);
    // de face au soleil, l'appareil ouvre un peu : une demi-valeur au plus fort du contre-jour
    const vx = camera.position.x - cadrage.controles.target.x, vz = camera.position.z - cadrage.controles.target.z, s = this.dirSoleil;
    const face = (vx * s.x + vz * s.z) / Math.max(1e-6, Math.hypot(vx, vz) * Math.hypot(s.x, s.z)); this.expositionVisee = LUMIERES[this.lumiere].exposition * (1 + (this.lumiere === 'couvert' ? 0.15 : 0.5) * THREE.MathUtils.smoothstep(-face, -0.25, 0.8));
    this.#exposer(dt);
    const u = chaine.flou.u; u.distance.value = cadrage.distanceNette;
    u.ouverture.value = this.ouverture * Math.min(1.1, cadrage.distanceNette / 9.8); // de près, un photographe ferme le diaphragme
    if (this.rideau) {
      const t = performance.now(), k = 1 - Math.min(1, (t - (this.rideau.debut ??= t)) / this.rideau.duree), e = k * k * (3 - 2 * k); if (!k) this.rideau = null;
      u.distance.value *= 1 - 0.5 * e; u.rayonMax.value = 18 + 14 * e; u.ouverture.value *= 1 + 1.6 * e;
    }
  }
  /** L'exposition rejoint doucement sa valeur, pendant la pose aussi : une photo demandée juste après un changement de lumière finit bien exposée. */
  #exposer(dt) { const { exposition } = this.chaine.u; exposition.value += (this.expositionVisee - exposition.value) * (1 - Math.exp(-dt / 0.45)); }
  /** Pour la photo, la troisième paupière, que la toilette garde tirée, se retire. */
  #degagerOeil(dt) {
    const { prise, vie, pigeon: { pose } } = this, voulu = prise?.prete && !vie.gestes.some(g => OEIL_CLOS.includes(g));
    this.degage = THREE.MathUtils.clamp(this.degage + (voulu ? dt : -dt) / 0.12, 0, 1); pose.nictitanteD *= 1 - this.degage; pose.nictitanteG *= 1 - this.degage;
  }
  degage = 0;    // part de l'œil déjà dégagée
  ouverture = 0.035;
  sobre = false; // vrai : l'oiseau ne fait un geste que si on le lui demande, et l'eau ne bouge pas
  prise = null;  // la photo demandée, en préparation ou en pose
  echeance = null; // instant où le ciel doit être repeint
  peinture = null; // le ciel en train de se peindre, à petites touches
  franc = false; // le ciel à repeindre est celui d'une autre lumière : il change d'un coup, comme elle

  // ── Ce que la page peut demander ───────────────────────────────────────────
  voir(vue, duree) {
    this.cadrage.aller(vue, duree); this.qualite.relancer();
    this.vie.automatique = !this.sobre && !VUES[vue].regard; // de près, l'oiseau reste calme et garde l'œil sur l'appareil
    if (VUES[vue].regard) { this.vie.entrer('veille'); this.prochainRegard = 0; }
  }
  #soutenirLeRegard(dt) {
    this.prochainRegard = (this.prochainRegard ?? 0) - dt;
    if (this.prochainRegard > 0 || this.vie.occupe) return;
    this.vie.regarder(this.cadrage.azimut, { delai: 0.1, duree: 4 }); this.prochainRegard = 2.6 + 2.4 * Math.random();
  }
  /** Direction, vue de l'oiseau (degrés, positif à sa gauche), d'un point de l'écran pris à mi-chemin entre l'appareil et lui. */
  azimutDe(x, y) {
    const { camera, vie: { racine } } = this, r = this.canvas.getBoundingClientRect();
    _p.set((x - r.left) / r.width * 2 - 1, 1 - (y - r.top) / r.height * 2, 0.5).unproject(camera).sub(camera.position).normalize();
    const d = camera.position.distanceTo(this.cadrage.controles.target) * 0.55, px = camera.position.x + _p.x * d - racine.x * MM, pz = camera.position.z + _p.z * d - racine.z * MM;
    const a = THREE.MathUtils.radToDeg(Math.atan2(-pz, px) - racine.lacet); return a - 360 * Math.round(a / 360);
  }
  /** Mise au point tirée du flou, à l'ouverture du rideau. */
  faireLePoint(duree = 1.5) { this.rideau = { duree: 1000 * duree }; } // au temps réel : une carte lente ne prolonge pas le flou

  /** Un geste : 'ebrouement', 'lisser', 'chanter'… */
  demander(geste, options) { this.vie.declencher(geste, this.cadrage.azimut < 0 ? 1 : -1, options); }

  /**
   * Change la lumière, ou déplace seulement le soleil. Une `lumiere` sans azimut prend la place réglée pour elle ; « Contre-jour » se règle par rapport
   * à l'appareil : la valeur du tableau vaut pour la vue « Entier », et l'écart est gardé d'où que l'on regarde.
   * Le soleil tourne sur-le-champ. Une nouvelle lumière repeint aussitôt le ciel. Quand seul le soleil a bougé, le nouveau ciel se peint à petites touches,
   * sans retenir l'oiseau, puis se fond dans l'ancien ; pour un azimut définitif, une fois les appuis finis depuis 200 ms.
   */
  eclairer({ lumiere, azimut, hauteur, provisoire = false } = {}) {
    const place = lumiere ? LUMIERES[lumiere] : this, { cadrage: { trajet, controles }, camera } = this;
    if (lumiere === 'contre') azimut ??= Math.round(place.azimut - AZIMUT_ENTIER + azimutVu(trajet ? _p.setFromSpherical(trajet.arrivee) : _p.copy(camera.position).sub(controles.target)));
    azimut ??= place.azimut; this.lumiere = lumiere ?? this.lumiere; this.hauteur = hauteur ?? place.hauteur;
    this.azimut = Math.abs(azimut) > 180 ? azimut - 360 * Math.round(azimut / 360) : azimut;
    direction(this.azimut, this.hauteur, this.dirSoleil); if (!this.chaine.modePhoto) this.#orienter();
    this.provisoire = provisoire; this.echeance = performance.now() + (lumiere || provisoire ? 0 : 200); this.franc ||= !!lumiere;
  }
  /** Le soleil, ses ombres et ses reflets prennent la direction demandée. */
  #orienter() {
    this.pigeon.reglages.dirSoleil.value.copy(this.dirSoleil); this.parapet.eclairer(this.dirSoleil);
    this.#cadrerOmbre(true); this.chaine.recadrer(this.dirSoleil);
  }
  /** Ce que le ciel doit montrer. */
  get #ciel() { return [LUMIERES[this.lumiere].ambiance ?? this.lumiere, this.azimut, this.hauteur].join(); }
  /** Repeint le ciel quand vient l'échéance, s'il a changé. */
  #repeindre(dt) {
    const { lointain, franc, provisoire, chaine: { fondu } } = this, t = performance.now();
    if (franc && this.peinture) { this.peinture.return(); this.peinture = this.cielPeint = null; } // une autre lumière : la peinture en cours ne sert plus
    if (this.peinture) return this.#avancer(t, dt > 0.012 ? 2 : 1);
    if (this.echeance === null || t < this.echeance || (fondu.enCours && !franc)) return;
    const ciel = this.#ciel + (provisoire ? ' provisoire' : ''); this.echeance = null; this.franc = false; if (ciel === this.cielPeint) return; this.cielPeint = ciel;
    lointain.ambiance = LUMIERES[this.lumiere].ambiance ?? this.lumiere; lointain.dirSoleil.copy(this.dirSoleil);
    if (franc) { fondu.couper(); lointain.actualiser(); this.#eclairerComme(lointain); } else { fondu.prendre(this.renderer.getDrawingBufferSize(_t)); this.peinture = lointain.repeindre({ bati: !provisoire }); }
  }
  /** Quelques touches par image : trois millièmes de seconde du processeur, un ou deux envois à la carte graphique. */
  #avancer(debut, max) {
    let envois = 0, touche; do { touche = this.peinture.next(); envois += touche.value ?? 0; } while (!touche.done && envois < max && performance.now() - debut < 3);
    if (touche.done) { this.peinture = null; this.#eclairerComme(this.lointain); this.chaine.fondu.lacher(); }
  }
  /** Le soleil prend la couleur du ciel qui vient d'être peint. */
  #eclairerComme({ soleil: { couleur, intensite } }) { this.soleil.color.copy(couleur); this.soleil.intensity = intensite; this.chaine.photo?.relireCiel(); }

  /**
   * Pose longue : l'oiseau s'immobilise et l'image s'affine sur place. Elle part entre deux images, dès que tout est prêt et que l'oiseau a l'œil ouvert.
   * @returns {Promise<boolean>} vrai si la pose a commencé, faux si `reprendre` l'a annulée avant
   */
  photographier(n = 384) {
    if (this.prise) return this.prise.promesse;
    const prise = this.prise = { n }; prise.promesse = new Promise((oui, non) => Object.assign(prise, { oui, non }));
    this.cadrage.controles.enabled = false; // l'appareil est sur pied
    if (this.vie.etat === 'repos') this.vie.entrer('veille');
    if (this.echeance !== null) { this.echeance = 0; this.provisoire = false; } // le bon ciel, sans attendre
    this.chaine.preparerPhoto(PHOTO, true).catch(e => { if (this.prise === prise) { prise.non(e); this.reprendre(); } });
    return prise.promesse;
  }
  #declencher() {
    const { prise, chaine, vie: { racine }, pigeon: { pose } } = this, t = performance.now();
    if (!prise || !chaine.photoPrete || this.echeance !== null || this.peinture || this.rideau || this.cadrage.trajet) return;
    if (Math.max(pose.nictitanteD, pose.nictitanteG, pose.paupiereD, pose.paupiereG) > 0.05 && t - (prise.prete ??= t) < 600) return; // il cligne
    const c = Math.cos(racine.lacet), s = Math.sin(racine.lacet);
    chaine.poserPhoto({ ...PHOTO, n: prise.n, corps: new THREE.Vector4(0.1 * c + racine.x * MM, 1.45, racine.z * MM - 0.1 * s, 0.72) }); prise.oui(true);
  }
  /** Retour au direct. Valable à tout moment, même avant que la pose ait commencé. */
  reprendre() {
    const { prise } = this; if (!prise) return; this.prise = null; prise.oui(false);
    this.chaine.arreterPhoto(); this.cadrage.controles.enabled = true; this.#orienter();
  }
  /** L'image en JPEG. Un canevas WebGPU ne se relit que dans la tâche qui vient de le dessiner. */
  tirer(qualite = 0.95) {
    return new Promise((oui, non) => { this.chaine.rendre(); this.canvas.toBlob(b => (b ? oui(b) : non(new Error('image illisible'))), 'image/jpeg', qualite); });
  }
  /** Où en est la photo ; nul hors photo. */
  get pose() {
    const { prise, chaine: { modePhoto, photo } } = this; if (!prise) return null;
    return modePhoto ? { etape: 'pose', faites: photo.i, total: prise.n, finie: !photo.actif } : { etape: 'preparation', faites: 0, total: prise.n, finie: false };
  }

  /** Pris en compte juste avant l'image suivante : changer la taille du canevas efface ce qu'il montre. */
  redimensionner(l, h, marge) { this.format = { l, h, marge }; }
  #retailler() {
    const { format: f, renderer: r, chaine } = this; if (!f) return;
    const densite = Math.min(devicePixelRatio || 1, 2), { x, y } = r.getSize(_t), neuf = f.l !== x || f.h !== y || densite !== r.getPixelRatio();
    if (chaine.modePhoto) { if (!neuf) return; chaine.arreterPhoto(); } // une autre taille recommence la pose ; une autre marge attend le retour au direct
    this.format = null; if (neuf) { r.setPixelRatio(densite); r.setSize(f.l, f.h, false); }
    this.cadrage.redimensionner(f.l, f.h, f.marge); if (neuf) this.qualite.redimensionner();
  }

  /** La carte d'ombre suit l'oiseau, tourné comme lui. */
  #cadrerOmbre(force = false) {
    const { x, z, lacet } = this.vie.racine, cle = `${x.toFixed(1)}|${z.toFixed(1)}|${lacet.toFixed(3)}`;
    if (cle === this.cleOmbre && !force) return; this.cleOmbre = cle;
    const c = Math.cos(lacet), s = Math.sin(lacet), b = this.boite.makeEmpty();
    for (const px of [-1.9, 1.75]) for (const pz of [-0.8, 0.8]) for (const y of [-0.05, 2.85]) b.expandByPoint(_p.set(px * c + pz * s + x * MM, y, -px * s + pz * c + z * MM));
    this.chaine?.recadrer();
  }
}
const _p = new THREE.Vector3(), _s = new THREE.Spherical(), _t = new THREE.Vector2();
const AZIMUT_ENTIER = azimutVu(_p.fromArray(VUES.entier.camera).sub(new THREE.Vector3(...VUES.entier.cible)));

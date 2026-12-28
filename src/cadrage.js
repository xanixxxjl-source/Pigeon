// ─────────────────────────────────────────────────────────────────────────────
// Le photographe : points de vue, mise au point, suivi de l'oiseau.
//
// Chaque vue vise un point de l'anatomie, attaché à un os ; l'appareil suit ce point
// avec un léger retard, comme on suit un oiseau à la main. Le visiteur peut à tout
// moment tourner autour et s'approcher ; la mise au point cherche alors toute seule
// la partie de l'oiseau qu'il regarde.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { MM } from './oiseau/anatomie.js';
import { OS } from './oiseau/squelette.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);

/**
 * cible : point visé, sur l'oiseau au repos, porté par l'os `os` ('racine' : l'oiseau entier, sans ses mouvements) ;
 * camera : position de l'appareil, l'oiseau regardant vers +x ; cadre : largeur et hauteur à faire tenir dans l'image, au plan de la cible ; net : point de netteté ;
 * sous : 1 si, sur un écran étroit, la hauteur en trop va sous le sujet, le haut du cadre restant à sa place ;
 * jeu : écart permis (degrés) avec l'angle écrit. La vue suit l'oiseau s'il s'est tourné, au besoin de l'autre flanc ; dans cet écart, elle glisse du côté
 * où la lumière et le fond sont les plus beaux (BEAU), même s'il n'a pas bougé. 180 : angle exact, l'appareil ne tourne pas avec lui.
 */
export const VUES = {
  entier: { nom: 'Entier', cible: [-0.02, 1.36, 0], camera: [7.6, 2.4, 6.2], cadre: [2.75, 3.1], os: 'racine', net: 'oeil', jeu: 180 },
  portrait: { nom: 'Portrait', cible: [0.52, 2.15, 0], camera: [5.6, 2.84, 4.6], cadre: [1.15, 1.22], os: 'tete', net: 'oeil', jeu: 60, regard: true },
  oeil: { nom: 'Œil', cible: [0.63, 2.45, 0.1], camera: [1.55, 2.62, 3.0], cadre: [0.34, 0.27], os: 'tete', net: 'oeil', jeu: 40, regard: true },
  cou: { nom: 'Cou', cible: [0.46, 1.47, 0], camera: [5.42, 2.08, 4.2], cadre: [0.62, 0.72], os: 'torse', net: 'cou', jeu: 45, sous: 1 },
  aile: { nom: 'Aile', cible: [-0.36, 1.16, 0.3], camera: [0.4, 1.75, 6.2], cadre: [1.75, 1.2], os: 'torse', net: 'aile', jeu: 22 },
  queue: { nom: 'Queue', cible: [-1.10, 0.68, 0.02], camera: [-4.7, 2.6, 4.7], cadre: [1.95, 1.45], os: 'torse', net: 'queue', jeu: 25 },
  pattes: { nom: 'Pattes', cible: [0.07, 0.19, 0.03], camera: [2.2, 0.85, 3.4], cadre: [0.98, 0.70], os: 'racine', net: 'pattes', jeu: 45 },
};

/** Secteur d'où l'on photographie le mieux : azimut central et demi-largeur (degrés). */
const BEAU = [-75, 55];

/** Points où l'appareil peut faire la mise au point, sur l'oiseau au repos ; `vers` : côté d'où le point est visible. */
const POINTS = {
  oeilD: { p: V(0.6, 2.465, 0.12), os: 'tete', vers: V(0.35, 0, 1) }, oeilG: { p: V(0.6, 2.465, -0.12), os: 'tete', vers: V(0.35, 0, -1) },
  cou: { p: V(0.58, 1.8, 0.1), os: 'torse', vers: V(1, 0.2, 0.3) }, couG: { p: V(0.58, 1.8, -0.1), os: 'torse', vers: V(1, 0.2, -0.3) },
  aileD: { p: V(-0.3, 1.2, 0.5), os: 'torse', vers: V(0, 0.2, 1) }, aileG: { p: V(-0.3, 1.2, -0.5), os: 'torse', vers: V(0, 0.2, -1) },
  dos: { p: V(-0.2, 1.46, 0), os: 'torse', vers: V(-0.3, 1, 0) }, queue: { p: V(-1.05, 0.5, 0), os: 'queue', vers: V(-0.7, 0.7, 0) },
  pattes: { p: V(0.12, 0.12, 0), os: 'racine', vers: V(1, 0, 0.6) },
};
/** Choix nommés par les vues : le premier point visible de la liste. */
const NET = { oeil: ['oeilD', 'oeilG'], cou: ['cou', 'couG'], aile: ['aileD', 'aileG'], queue: ['queue'], pattes: ['pattes'] };

/** L'oiseau en volumes : os, d'un bout à l'autre, rayon. De quoi savoir où il est dans l'image, et ne pas entrer dedans. */
const CORPS = [
  ['torse', V(0.32, 1.32, 0), V(-0.55, 0.85, 0), 0.45], ['torse', V(0.30, 1.50, 0), V(0.47, 2.10, 0), 0.25], ['tete', V(0.50, 2.40, 0), V(0.72, 2.38, 0), 0.17],
  ['queue', V(-0.72, 0.60, 0), V(-1.40, 0.20, 0), 0.13], ['racine', V(0.08, 0.70, 0), V(0.08, 0.08, 0), 0.14],
];
const ENTIER = 3.2, GARDE = 1.4; // ce que l'image doit montrer pour que l'oiseau y tienne en entier ; l'objectif ne l'approche pas de plus près

const doux = x => x * x * x * (x * (x * 6 - 15) + 10);
const approche = (dt, tau) => 1 - Math.exp(-dt / tau);
const angleCourt = a => ((a + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
const endroit = e => ({ x: e.clientX / innerWidth * 2 - 1, y: 1 - e.clientY / innerHeight * 2 }); // l'image remplit la fenêtre
const _s = new THREE.Spherical();
const _v = V(), _w = V(), _d = V(), _e = V(), _r = V(), _x = V(), _a = V(), _b = V(), _y = V(0, 1, 0);

export class Cadrage {
  /** @param {import('./oiseau/pigeon.js').Pigeon} pigeon  @param {{racine:{x:number, z:number, lacet:number}, arrivee:{x:number, z:number, lacet:number}}} vie  déplacement de l'oiseau (mm) : maintenant, et une fois arrêté */
  constructor(camera, element, pigeon, vie) {
    Object.assign(this, { camera, pigeon, vie, racine: vie.racine, flanc: 1, tourne: 0 });          // flanc : 1 si la vue prend l'oiseau du côté droit, -1 du gauche
    const o = this.controles = new OrbitControls(camera, element);
    Object.assign(o, { enableDamping: true, enablePan: false, rotateSpeed: 0.55, zoomToCursor: true, minDistance: 1.6, maxDistance: 16 }); // au pincement, ce qui est sous les doigts y reste
    this.vue = 'entier'; this.libre = false;     // libre : le visiteur a repris la main
    this.marge = this.margeVisee = 0; this.trajet = null; // marge : hauteur (px) masquée en bas de l'écran, et celle vers laquelle elle glisse
    this.calme = false;                          // vrai : l'appareil ne bouge que si on le lui demande, et sans glisser
    this.elan = { theta: 0, phi: 0, zoom: 0 };   // pas demandés au clavier ou à la molette, encore à parcourir
    this.ancre = V(); this.distanceNette = 9.8; this.pointNet = 'oeilD';
    // en main libre
    this.pres = 0;                               // 0 : l'oiseau tient en entier dans l'image ; 1 : on est sur un détail
    this.vers = null; this.rayon = null;         // point approché à la molette ; distance de la cible à l'image précédente
    this.tenu = null; this.ancreTenue = V();     // détail que l'appareil accompagne, et où il en est
    this.mire = null; this.choix = 0;            // endroit de l'image (de -1 à 1) que l'on montre, le milieu à défaut ; temps qui reste (s) pour changer de point net
    this.nu = false;                             // vrai : aucun point d'anatomie près de ce que l'on regarde ; la mise au point se fait sur les plumes qui sont là
    // un simple clic s'adresse à l'oiseau ; seuls un glisser ou la molette prennent l'appareil en main
    const appuis = new Map();
    element.addEventListener('pointerdown', e => appuis.set(e.pointerId, { x: e.clientX, y: e.clientY, ici: endroit(e) }));
    for (const fin of ['pointerup', 'pointercancel']) addEventListener(fin, e => appuis.delete(e.pointerId));
    element.addEventListener('pointermove', e => {
      const a = appuis.get(e.pointerId); if (!a || !this.controles.enabled) return; a.ici = endroit(e);
      if (appuis.size < 2 && !this.libre && Math.hypot(e.clientX - a.x, e.clientY - a.y) < 5) return;
      const [p, q] = [...appuis.values()].map(a => a.ici); this.mire = q ? { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 } : null; this.vers = null; this.choix = 0.6; this.#prendre();
    });
    element.addEventListener('wheel', e => this.#approcher(e), { passive: false, capture: true });
    this.aller('entier', 0);
  }

  /** Le visiteur prend l'appareil en main. */
  #prendre() { if (this.libre || !this.controles.enabled) return; this.trajet = null; this.libre = true; this.surPrise?.(); }
  /** Au clavier : un pas autour de l'oiseau (radians), ou vers lui (logarithme de la distance). */
  avancer(theta, phi, zoom = 0) {
    if (!this.controles.enabled) return;
    this.#prendre(); this.vers = this.mire = null; this.choix = 0.6; this.elan.theta += theta; this.elan.phi += phi; this.elan.zoom += zoom;
  }
  /** À la molette : on va vers ce que montre le pointeur, sans jamais viser à côté de l'oiseau, et l'on recule tout droit. */
  #approcher(e) {
    e.preventDefault(); e.stopImmediatePropagation(); if (!this.controles.enabled || !e.deltaY) return; this.#prendre();
    const pas = e.deltaY * [1, 32, 400][e.deltaMode] * (e.ctrlKey ? 10 : 1); this.elan.zoom += THREE.MathUtils.clamp(pas, -200, 200) * 0.0011; // ctrl : pincement d'un pavé tactile
    this.vers = null; if (pas > 0) return;
    const { x, y } = endroit(e), { nom, nu } = this.#choisir(Object.keys(POINTS), x, y); this.vers = this.#surLui(x, y).point; this.pointNet = nom; this.nu = nu; this.choix = 0;
  }
  #glisser(dt) {
    const { elan: e, camera, controles } = this; if (!e.theta && !e.phi && !e.zoom) return;
    const k = Math.abs(e.theta) + Math.abs(e.phi) + Math.abs(e.zoom) < 1e-4 ? 1 : approche(dt, 0.13), s = _s.setFromVector3(_v.copy(camera.position).sub(controles.target)), r = s.radius;
    s.theta += e.theta * k; s.phi = THREE.MathUtils.clamp(s.phi + e.phi * k, 0.12, controles.maxPolarAngle - 0.01); s.radius = THREE.MathUtils.clamp(s.radius * Math.exp(e.zoom * k), controles.minDistance, controles.maxDistance);
    if (this.vers) controles.target.sub(this.vers).multiplyScalar(s.radius / r).add(this.vers); // ce que l'on montre ne quitte pas le pointeur
    camera.position.setFromSpherical(s).add(controles.target);
    for (const c in e) e[c] *= 1 - k;
  }
  /** En main libre : on tourne autour de ce que l'on voit de près, et l'on revient à l'oiseau entier en reculant. */
  #recentrer(dt) {
    const { camera, controles: { target, minDistance } } = this, axe = camera.getWorldDirection(_x), centre = this.#ancreDe('entier', _d), fond = _e.copy(centre).sub(camera.position).dot(axe);
    const r = camera.position.distanceTo(target), recul = r / (this.rayon ?? r), large = fond * this.ampleur, reste = ENTIER - large; this.pres = THREE.MathUtils.clamp((3 - large) / 1.4, 0, 1);
    if (recul > 1 || reste < 0) {
      const ecart = centre.sub(target); ecart.addScaledVector(axe, -ecart.dot(axe)).multiplyScalar(reste > 0 ? 1 - reste / (ENTIER - large / recul) : approche(dt, 0.2));
      target.add(ecart); camera.position.add(ecart);
    }
    const glisse = (Math.max(minDistance, fond + (this.distanceNette - fond) * this.pres) - r) * approche(dt, 0.3);
    target.addScaledVector(axe, glisse); this.rayon = r + glisse;  // le long de l'axe : l'image n'en change pas
  }
  /** Le point de l'oiseau le plus proche d'un endroit de l'image. `manque` : ce qui sépare de lui cette ligne de visée, nul si elle le touche ; `loin` : sa distance ; `libre` : celle de l'oiseau à l'objectif. */
  #surLui(x, y) {
    const { camera } = this, o = camera.position, d = _x.set(x, y, 0.5).applyMatrix4(camera.projectionMatrixInverse).transformDirection(camera.matrixWorld);
    let choix = { reste: Infinity }, libre = Infinity;
    for (const [os, a, b, rayon] of CORPS) {
      const A = this.#suivre(_a.copy(a), os, _a), u = this.#suivre(_b.copy(b), os, _b).sub(A), w = _w.copy(o).sub(A), c = u.lengthSq(), e = d.dot(u), wu = w.dot(u);
      libre = Math.min(libre, _e.copy(w).addScaledVector(u, -THREE.MathUtils.clamp(wu / c, 0, 1)).length() - rayon);
      const q = A.addScaledVector(u, THREE.MathUtils.clamp((wu - e * d.dot(w)) / Math.max(1e-6, c - e * e), 0, 1)), loin = Math.max(0.2, _e.copy(q).sub(o).dot(d)), ligne = _e.copy(o).addScaledVector(d, loin), l = ligne.distanceTo(q), reste = l - rayon;
      if (reste < choix.reste) choix = { reste, loin, point: reste > 0 ? q.clone().lerp(ligne, rayon / l) : ligne.clone().addScaledVector(d, -Math.sqrt(rayon * rayon - l * l)), manque: q.clone().sub(ligne).multiplyScalar(Math.max(0, reste) / l) };
    }
    return { ...choix, libre };
  }
  /** En main libre, l'oiseau ne quitte jamais l'image, et l'objectif ne lui rentre pas dans les plumes. */
  #retenir(dt) {
    const { camera, controles: { target } } = this, { reste, loin, manque, libre } = this.#surLui(0, this.marge / this.#format.y), trop = reste - 0.17 * this.ampleur * loin;
    if (trop > 0) { manque.multiplyScalar(trop / reste * approche(dt, 0.2)); target.add(manque); camera.position.add(manque); }
    if (libre < GARDE) camera.position.addScaledVector(camera.getWorldDirection(_x), (libre - GARDE) * approche(dt, 0.08));
  }
  /** En main libre et de près, l'appareil suit le détail qu'il montre plutôt que l'oiseau entier : la tête reste dans l'image quand elle va picorer. */
  #tenir(dt, pas) {
    const { p, os } = POINTS[this.pointNet], ici = this.#suivre(_w.copy(p), os, _d);
    if (this.tenu !== this.pointNet) { this.tenu = this.pointNet; this.ancreTenue.copy(ici); }
    ici.sub(this.ancreTenue).multiplyScalar(approche(dt, 0.22)); this.ancreTenue.add(ici); pas.lerp(ici, this.pres);
  }

  /** Position actuelle du point visé par une vue. */
  #ancreDe(vue, sortie) { const v = VUES[vue]; _w.fromArray(v.cible).z *= this.flanc; return this.#suivre(_w, v.os, sortie); }
  /** Place de l'appareil autour de la cible : le flanc et l'azimut qui montrent ce que la vue promet, sous la plus belle lumière possible. */
  #placer({ camera: [x, y, z], cible: [a, b, c], jeu }, lacet) {
    const X = x - a, Z = z - c, h = Math.hypot(X, Z), origine = THREE.MathUtils.radToDeg(Math.atan2(-Z, X)), cap = THREE.MathUtils.radToDeg(lacet);
    let choix = { prix: Infinity, flanc: 1, azimut: origine };
    if (jeu < 180) for (const flanc of [1, -1]) for (let e = -jeu; e <= jeu; e++) {
      const azimut = cap + flanc * origine + e, d = azimut - BEAU[0], prix = Math.max(0, Math.abs(d - 360 * Math.round(d / 360)) - BEAU[1]) + 0.35 * Math.abs(e) + (flanc < 0 ? 1 : 0);
      if (prix < choix.prix) choix = { prix, flanc, azimut };
    }
    const t = THREE.MathUtils.degToRad(choix.azimut); this.flanc = choix.flanc;
    return new THREE.Spherical().setFromVector3(_v.set(h * Math.cos(t), y - b, -h * Math.sin(t)));
  }
  /** L'oiseau a-t-il tourné au point que la vue ne montre plus ce qu'elle promet ? */
  #perdu() {
    const { camera: [x, , z], cible: [a, , c], jeu } = VUES[this.vue]; if (jeu >= 180) return false;
    const p = this.camera.position, o = this.controles.target, vu = Math.atan2(-(p.z - o.z), p.x - o.x) - this.vie.arrivee.lacet;
    return Math.abs(angleCourt(vu - this.flanc * Math.atan2(-(z - c), x - a))) > THREE.MathUtils.degToRad(jeu + 8);
  }
  #suivre(p, os, sortie) {
    if (os !== 'racine') return this.pigeon.suivre(p, os, sortie);
    const { x, z, lacet } = this.racine, c = Math.cos(lacet), s = Math.sin(lacet);
    return sortie.set(p.x * c + p.z * s + x * MM, p.y, -p.x * s + p.z * c + z * MM);
  }

  /** Change de point de vue ; `duree` en secondes, 0 pour une coupe franche. */
  aller(nom, duree = 1.7) {
    const v = VUES[nom], { camera, controles } = this;
    this.vue = nom; this.libre = false; this.tourne = 0; this.elan = { theta: 0, phi: 0, zoom: 0 }; this.vers = this.rayon = this.tenu = this.mire = null;
    const arrivee = this.#placer(v, this.vie.arrivee.lacet); this.#ancreDe(nom, this.ancre);
    if (!duree) {
      controles.target.copy(this.ancre); camera.position.setFromSpherical(arrivee).add(this.ancre);
      this.cadre = [...v.cadre]; this.sous = v.sous ?? 0; this.trajet = null; this.#optique(); controles.update(); this.#viser(1e3); return;
    }
    this.trajet = {
      t: 0, duree, depart: new THREE.Spherical().setFromVector3(_v.copy(camera.position).sub(controles.target)), arrivee,
      ecart: controles.target.clone().sub(this.ancre), cadre: [...this.cadre], sous: this.sous,
    };
    this.trajet.dTheta = angleCourt(arrivee.theta - this.trajet.depart.theta);
  }

  /** Focale : le cadre demandé tient en entier dans la partie visible de l'image, quelle qu'en soit la forme. */
  #optique() {
    const d = this.recul = this.trajet?.d ?? (this.libre ? this.recul : _v.fromArray(VUES[this.vue].camera).distanceTo(_w.fromArray(VUES[this.vue].cible))); // une vue interrompue garde sa focale
    this.ampleur = this.#cadrer(this.camera, this.cadre, this.sous, d); this.controles.maxDistance = Math.max(16, 3.6 / this.ampleur); // on peut toujours reculer jusqu'à voir l'oiseau entier
  }
  /** Taille de l'image (px), jamais nulle : la page peut s'ouvrir dans un cadre encore fermé. */
  get #format() { const { x, y } = this.taille ?? { x: innerWidth, y: innerHeight }; return { x: Math.max(1, x), y: Math.max(1, y) }; }
  /** Rend la plus petite dimension visible, par unité de distance. */
  #cadrer(camera, [l, h], sous, d) {
    const { marge } = this, { x: L, y: H } = this.#format, visible = Math.max(H - marge, 100), haut = Math.max(h, l * visible / L);
    camera.aspect = L / H;
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(haut * (H / visible) / 2 / d));
    camera.setViewOffset(L, H, 0, (marge + sous * visible * (1 - h / haut)) / 2, L, H);
    camera.updateProjectionMatrix(); return haut * Math.min(1, L / visible) / d;
  }
  redimensionner(l, h, marge = this.margeVisee) {
    const glisse = this.taille?.x === l && this.taille.y === h && !this.calme; this.taille = { x: l, y: h }; this.margeVisee = marge; // le bandeau seul a bougé : l'image l'accompagne
    if (!glisse) this.marge = marge; this.#optique();
  }
  /** Ces points de l'oiseau sont-ils tous dans l'image, hors du bandeau ? Pendant un changement de vue, on juge celle où l'on arrive. */
  voit(...noms) {
    const { trajet, ancre } = this, { cadre, sous = 0 } = VUES[this.vue], camera = trajet ? new THREE.PerspectiveCamera() : this.camera, bas = 2 * this.margeVisee / this.#format.y - 1;
    if (trajet) { this.#cadrer(camera, cadre, sous, trajet.arrivee.radius); camera.position.setFromSpherical(trajet.arrivee).add(ancre); camera.lookAt(ancre); camera.updateMatrixWorld(); }
    return noms.every(nom => { const { x, y } = this.#suivre(_w.copy(POINTS[nom].p), POINTS[nom].os, _d).project(camera); return Math.abs(x) < 0.97 && y < 0.97 && y > bas + 0.03; });
  }

  /** À chaque image, après la mise à jour de l'oiseau. */
  maj(dt) {
    const { camera, controles, trajet } = this;
    // suivi : la cible et l'appareil se déplacent ensemble
    const ici = this.#ancreDe(this.vue, _d), k = approche(dt, VUES[this.vue].os === 'tete' ? 0.22 : 0.5);
    _e.copy(ici).sub(this.ancre).multiplyScalar(k); this.ancre.add(_e); if (this.libre) this.#tenir(dt, _e); this.vers?.add(_e);
    if (this.marge !== this.margeVisee) { const reste = this.margeVisee - this.marge; this.marge = Math.abs(reste) < 0.3 ? this.margeVisee : this.marge + reste * approche(dt, 0.12); if (!trajet) this.#optique(); }
    if (trajet) {
      trajet.t = Math.min(trajet.duree, trajet.t + dt);
      const s = doux(trajet.t / trajet.duree), { depart: a, arrivee: b } = trajet;
      const r = trajet.d = Math.exp(Math.log(a.radius) * (1 - s) + Math.log(b.radius) * s);
      this.cadre = trajet.cadre.map((c, i) => Math.exp(Math.log(c) * (1 - s) + Math.log(VUES[this.vue].cadre[i]) * s));
      this.sous = trajet.sous + ((VUES[this.vue].sous ?? 0) - trajet.sous) * s;
      controles.target.copy(this.ancre).addScaledVector(trajet.ecart, 1 - s);
      camera.position.setFromSphericalCoords(r, a.phi + (b.phi - a.phi) * s, a.theta + trajet.dTheta * s).add(controles.target);
      this.#optique(); camera.lookAt(controles.target);
      if (trajet.t >= trajet.duree) { this.trajet = null; this.#optique(); controles.update(); }
    } else {
      controles.target.add(_e); camera.position.add(_e); if (this.libre) this.#recentrer(dt); this.#glisser(dt); if (this.libre) this.#retenir(dt);
      this.tourne = !this.libre && this.#perdu() ? this.tourne + dt : 0;                             // il s'est tourné : le photographe se replace
      if (this.tourne > 0.35) { this.aller(this.vue, this.calme ? 0 : 2.2); return this.maj(0); }
      const d = camera.position.distanceTo(controles.target); // l'appareil ne passe pas sous la pierre
      controles.maxPolarAngle = Math.acos(THREE.MathUtils.clamp((0.22 - controles.target.y) / d, -0.98, 0.98));
      controles.dampingFactor = approche(dt, 0.15); controles.update(dt);                             // même inertie à toute cadence
    }
    camera.updateMatrixWorld();
    this.#viser(dt);
  }

  /** Mise au point automatique, sur le plan qui passe par le point choisi. En main libre, elle ne le quitte que si le visiteur bouge l'appareil. */
  #viser(dt) {
    const { libre, mire, pointNet, camera } = this, x = mire?.x ?? 0, y = mire?.y ?? this.marge / this.#format.y; // à défaut, le milieu de ce que le bandeau laisse voir
    const noms = !libre ? NET[VUES[this.vue].net] : this.choix > 0 ? Object.keys(POINTS) : Object.values(NET).find(l => l.includes(pointNet)) ?? [pointNet], { nom, d, nu } = this.#choisir(noms, x, y, libre ? 1 : 0);
    this.nu = libre && (this.choix > 0 ? nu : this.nu); this.choix -= dt; this.pointNet = nom;
    const loin = this.nu ? _d.copy(this.vers ?? this.#surLui(x, y).point).sub(camera.position).dot(camera.getWorldDirection(_x)) : d; this.distanceNette += (loin - this.distanceNette) * approche(dt, 0.16);
  }
  /** Parmi ces points, le plus proche d'un endroit de l'image et tourné vers l'appareil. L'œil l'emporte, d'autant plus que l'on voit l'oiseau en entier. */
  #choisir(noms, x, y, poids = 1) {
    const { camera } = this, axe = camera.getWorldDirection(_x);
    let choix = null, meilleur = Infinity;
    for (const nom of noms) {
      const { p, os, vers } = POINTS[nom], ici = this.#suivre(_w.copy(p), os, _d);
      const cache = _e.copy(ici).sub(camera.position).normalize().dot(this.#tourner(vers, os)); // > 0 : le point est de l'autre côté
      const proj = _e.copy(ici).project(camera), h = poids * Math.hypot((proj.x - x) * camera.aspect, proj.y - y);
      const note = h * (nom.startsWith('oeil') ? 0.1 + 0.45 * this.pres : 1) + Math.max(0, cache + 0.1) * 6 + (nom === this.pointNet ? -0.12 : 0);
      if (note < meilleur) { meilleur = note; choix = { nom, d: ici.sub(camera.position).dot(axe), nu: note > 0.3 }; }
    }
    return choix;
  }
  #tourner(v, os) {
    const m = os === 'racine' ? null : this.pigeon.squelette.matrices[OS[os]];
    const r = _r.copy(v).normalize(); return m ? r.transformDirection(m) : r.applyAxisAngle(_y, this.racine.lacet);
  }

  /** Azimut de l'appareil, vu de l'oiseau (degrés, positif à sa gauche). */
  get azimut() { const { camera, racine } = this, x = camera.position.x - racine.x * MM, z = camera.position.z - racine.z * MM; return THREE.MathUtils.radToDeg(angleCourt(Math.atan2(-z, x) - racine.lacet)); }
}

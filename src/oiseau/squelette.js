// ─────────────────────────────────────────────────────────────────────────────
// Squelette du pigeon.
//
// Le cou est une spline de Bézier tendue entre la racine du cou (solidaire du
// torse) et l'atlas (solidaire de la tête). On y pose NC vertèbres virtuelles :
// la torsion et la flexion se répartissent, aucune ne plie seule.
// La tête est pilotée en position ET orientation monde : c'est ce qui permet le
// regard stabilisé si caractéristique des oiseaux.
//
// Toutes les matrices d'os sont « absolues » : M = pose · repos⁻¹. Au repos elles
// valent l'identité, donc la forme sculptée est exactement préservée.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import { P, MM, SQUELETTE } from './anatomie.js';
import { section, uSection, clamp } from './surface.js';

export const NC = 7; // vertèbres virtuelles

const NOMS = [
  'torse',
  ...Array.from({ length: NC }, (_, i) => `cou${i + 1}`),
  'tete', 'mandibule', 'queue', 'aileD', 'aileG',
  'tibiaD', 'tarseD', 'piedD', 'tibiaG', 'tarseG', 'piedG',
  // doigts : D/G × (II, III, IV, hallux) × (proximal, distal)
  ...['D', 'G'].flatMap(c => ['2', '3', '4', '1'].flatMap(d => [`doigt${d}${c}a`, `doigt${d}${c}b`])),
];
export const OS = Object.fromEntries(NOMS.map((n, i) => [n, i]));

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const P3 = ([u, v], z = 0) => { const [x, y] = P(u, v); return V(x, y, z * MM); };

// ── Repos ────────────────────────────────────────────────────────────────────
const RACINE = P3([450, 334]);
const DIR_RACINE = V(28, 52, 0).normalize();
const ATLAS = P3([503, 112]);
const DIR_ATLAS = V(9, 36, 0).normalize();
export const REPOS = {
  racine: RACINE, dirRacine: DIR_RACINE, atlas: ATLAS, dirAtlas: DIR_ATLAS,
  bassin: P3([392, 452]), // centre de rotation du corps, entre les hanches
  queue: P3([205, 512]),
  epaule: { D: P3([452, 300], 30), G: P3([452, 300], -30) },
  mandibule: P3([556, 92]),
  genou: { D: P3([432, 478], 20), G: P3([412, 474], -20) },
  cheville: { D: P3([403, 564], 17), G: P3([376, 548], -17) },
  pied: { D: P3([415, 619], 17.5), G: P3([381, 619], -17.5) },
};

const N_ECH = 64;
class CourbeCou {
  constructor(repos = null) {
    this.repos = repos;
    this.p = Array.from({ length: N_ECH + 1 }, () => V());
    this.t = Array.from({ length: N_ECH + 1 }, () => V());
    this.n = Array.from({ length: N_ECH + 1 }, () => V());
    this.longueur = 0;
  }
  /** Bézier cubique. Ses repères passent peu à peu de l'orientation `debut` (le corps) à l'orientation `fin` (la tête), couchés sur la courbe : la torsion se répartit et ne se retourne jamais d'une image à l'autre. Plus courte que `minimum`, elle s'arque : ses poignées s'allongent. */
  resoudre(a, da, b, db, debut, fin, minimum = 0) {
    const d = a.distanceTo(b) * (minimum ? poignees(a, da, b, db, minimum) : 0.36);
    const c0 = a, c1 = _v1.copy(a).addScaledVector(da, d), c2 = _v2.copy(b).addScaledVector(db, -d), c3 = b;
    this.longueur = 0;
    for (let i = 0; i <= N_ECH; i++) {
      const t = i / N_ECH, s = 1 - t;
      this.p[i].set(0, 0, 0).addScaledVector(c0, s * s * s).addScaledVector(c1, 3 * s * s * t).addScaledVector(c2, 3 * s * t * t).addScaledVector(c3, t * t * t);
      this.t[i].set(0, 0, 0).addScaledVector(c0, -3 * s * s).addScaledVector(c1, 3 * s * s - 6 * s * t).addScaledVector(c2, 6 * s * t - 3 * t * t).addScaledVector(c3, 3 * t * t).normalize();
      if (i) this.longueur += this.p[i].distanceTo(this.p[i - 1]);
    }
    const repos = this.repos, tour = _q3; let sinus = 0, demi = 0;
    if (repos) { tour.copy(debut).invert().multiply(fin); sinus = Math.hypot(tour.x, tour.y, tour.z) * (tour.w < 0 ? -1 : 1); demi = Math.atan2(Math.abs(sinus), Math.abs(tour.w)); } // par le plus court
    for (let i = 0; i <= N_ECH; i++) {
      if (!repos) { this.n[i].set(-this.t[i].y, this.t[i].x, 0); continue; } // au repos, le cou reste dans le plan du corps
      const t = i / N_ECH, w = t * t * (3 - 2 * t) * 0.6 + t * 0.4, k = demi > 1e-9 ? Math.sin(demi * w) / sinus : 0;
      _q4.set(tour.x * k, tour.y * k, tour.z * k, Math.cos(demi * w)).premultiply(debut);
      this.n[i].copy(repos.n[i]).applyQuaternion(_q4).applyQuaternion(_q5.setFromUnitVectors(_v3.copy(repos.t[i]).applyQuaternion(_q4), this.t[i]));
    }
    return this;
  }
  /** Repère (matrice de rotation : colonnes tangente, normale, binormale) au paramètre t. */
  repere(t, matrice, position) {
    const x = clamp(t) * N_ECH, i = Math.min(N_ECH - 1, Math.floor(x)), f = x - i;
    position.lerpVectors(this.p[i], this.p[i + 1], f);
    const ta = _v7.lerpVectors(this.t[i], this.t[i + 1], f).normalize();
    const no = _v8.lerpVectors(this.n[i], this.n[i + 1], f);
    no.addScaledVector(ta, -no.dot(ta)).normalize();
    const bi = _v9.crossVectors(ta, no);
    matrice.makeBasis(ta, no, bi);
  }
}
const _v1 = V(), _v2 = V(), _v3 = V(), _v4 = V(), _v5 = V(), _v7 = V(), _v8 = V(), _v9 = V(), _q3 = new THREE.Quaternion(), _q4 = new THREE.Quaternion(), _q5 = new THREE.Quaternion();
/** Longueur des poignées, en part de la corde, qui donne à la courbe la longueur `minimum` ; au-delà de 0,6 elle se plierait en épingle. */
function poignees(a, da, b, db, minimum) {
  const corde = _v3.subVectors(b, a), d = corde.length(), longueur = k => {
    let l = 0; _v4.set(0, 0, 0);
    for (let i = 1; i <= 16; i++) {
      const t = i / 16, s = 1 - t;
      _v5.copy(corde).multiplyScalar(t * t * (3 - 2 * t)).addScaledVector(da, 3 * s * s * t * k * d).addScaledVector(db, -3 * s * t * t * k * d);
      l += _v5.distanceTo(_v4); _v4.copy(_v5);
    }
    return l;
  };
  if (longueur(0.36) >= minimum) return 0.36;
  let bas = 0.36, haut = 0.6; if (longueur(haut) < minimum) return haut;
  for (let i = 0; i < 9; i++) { const k = (bas + haut) / 2; if (longueur(k) < minimum) bas = k; else haut = k; }
  return haut;
}

// ── Coordonnée de chaîne : position d'une section le long de torse → cou → tête ─
const courbeRepos = new CourbeCou().resoudre(RACINE, DIR_RACINE, ATLAS, DIR_ATLAS);
const CORDE = ATLAS.clone().sub(RACINE).normalize();
const I_TORSE = 24, I_TETE = 8.2; // au-delà, rigidité complète
const uTorse = uSection(I_TORSE), uTete = uSection(I_TETE), uMenton = uSection(10.5), uGorge = uSection(17), uPoitrine = uSection(31);

/** Coordonnée continue c(u) : −1 = torse rigide … NC + 2 = tête rigide (bornes de la B-spline). */
export function chaine(u) {
  if (u >= uTorse) return -1;
  if (u <= uTete) return NC + 2;
  if (u !== dernierU) { // la peau est parcourue rang par rang
    const s = section(u);
    const m = _m.set((s.T[0] + s.B[0]) / 2, (s.T[1] + s.B[1]) / 2, 0);
    let bd = Infinity; dernierU = u;
    for (let i = 0; i <= N_ECH; i++) { const d = m.distanceToSquared(courbeRepos.p[i]); if (d < bd) { bd = d; dernierRang = i; } }
  }
  let c = (dernierRang / N_ECH) * (NC + 1);
  // raccords doux vers les extrémités rigides
  const kt = clamp((uTorse - u) / (uTorse - uSection(17.5)));
  c = -1 + (c + 1) * kt * kt * (3 - 2 * kt);
  const kh = clamp((uSection(11) - u) / (uSection(11) - uTete));
  c += (NC + 2 - c) * kh * kh * (3 - 2 * kh);
  return c;
}
const _m = V(); let dernierU = -1, dernierRang = 0; const C_GORGE = chaine(uGorge);

/** Même coordonnée en un point (u, φ) de la peau : sur le dos, entre les épaules, elle tient au torse et le cou coulisse contre elle ; la poitrine, plus lâche, accompagne le cou bien plus bas, et son pli s'y répartit. */
export function chaineCorps(u, phi) {
  const a = Math.abs(phi > Math.PI ? phi - 2 * Math.PI : phi) / Math.PI, v = clamp((a - 0.44) / 0.35);
  const devant = v * v * (3 - 2 * v), bas = clamp((u - uMenton) / (uGorge - uMenton));
  let c = chaine(u); if (u > uGorge && u < uPoitrine) c += ((C_GORGE + 1) * ((uPoitrine - u) / (uPoitrine - uGorge)) ** 3.4 - 1 - c) * devant;
  c = -1 + (c + 1) * (1 - 0.2 * devant * bas * bas * (3 - 2 * bas)); // quand il se lisse l'épaule, le collier reste ainsi au haut de la poitrine au lieu de filer derrière avec la tête
  if (c <= -1) return c;
  const x = clamp((u - U_EPAULE[0]) / (U_EPAULE[1] - U_EPAULE[0])), y = clamp((a - 0.42) / 0.26);
  const w = x * x * (3 - 2 * x) * (1 - y * y * (3 - 2 * y));
  return -1 + (c + 1) * (1 - 0.2 * w);
}
const U_EPAULE = [uSection(17.0), uSection(19.4)];

/** Part du mouvement du cou que la peau suit dans son propre plan : tout au cou et sur la poitrine, presque rien sur l'épaule, qui tient au torse. */
export function suitCou(u, phi) {
  const a = Math.abs(phi > Math.PI ? phi - 2 * Math.PI : phi) / Math.PI, x = clamp((u - U_COLLIER[0]) / (U_COLLIER[1] - U_COLLIER[0])), y = clamp((a - 0.55) / 0.40);
  return 1 - 0.85 * x * x * (3 - 2 * x) * (1 - y * y * (3 - 2 * y));
}
const U_COLLIER = [uSection(15.4), uSection(22.2)];

/** Quatre influences (B-spline cubique) pour la coordonnée de chaîne c. */
export function influences(c) {
  const i = Math.floor(c), f = c - i, g = 1 - f;
  const w = [g * g * g / 6, (3 * f * f * f - 6 * f * f + 4) / 6, (-3 * f * f * f + 3 * f * f + 3 * f + 1) / 6, f * f * f / 6];
  const os = [i - 1, i, i + 1, i + 2].map(k => clamp(k, 0, NC + 1)); // torse = 0, cou1..NC, tete = NC + 1
  // fusion des doublons (extrémités) puis complément à quatre
  const m = new Map();
  os.forEach((o, k) => m.set(o, (m.get(o) || 0) + w[k]));
  const r = [...m].sort((a, b) => b[1] - a[1]);
  while (r.length < 4) r.push([0, 0]);
  return { os: r.map(e => e[0]), poids: r.map(e => e[1]) };
}

/** Influences d'un point de la surface du corps à l'abscisse u (mélange progressif vers la queue). */
export function influencesCorps(u, phi = Math.PI) {
  const r = influences(chaineCorps(u, phi));
  const q = clamp((u - uSection(27.5)) / (1 - uSection(27.5)));
  if (q > 0) {
    const wq = q * q * (3 - 2 * q);
    return { os: [OS.torse, OS.queue, 0, 0], poids: [1 - wq, wq, 0, 0] };
  }
  return r;
}

// ── Pose ─────────────────────────────────────────────────────────────────────
export function poseNeutre() {
  const pose = {
    // décalages en mm, angles en radians, relatifs au repos
    corps: { x: 0, y: 0, z: 0, tangage: 0, lacet: 0, roulis: 0 },
    tete: { x: 0, y: 0, z: 0, tangage: 0, lacet: 0, roulis: 0 }, // en MONDE (regard stabilisé)
    queue: { tangage: 0, lacet: 0, eventail: 0 },
    aileD: { tangage: 0, lacet: 0, roulis: 0, ecart: 0 },
    aileG: { tangage: 0, lacet: 0, roulis: 0, ecart: 0 },
    bec: 0, // ouverture 0–1, jusqu'à 2 pour bâiller
    paupiereD: 0, paupiereG: 0, // fermeture 0–1
    nictitanteD: 0, nictitanteG: 0,
    gonflementCou: 0, gonflementCorps: 0, // 0–1 : redressement des plumes
    jabot: 0, // 0–1 : cou gonflé d'air (roucoulement)
    souffle: 0, // −1…1 : respiration
    piedD: { x: 0, y: 0, z: 0, tangage: 0, lacet: 0, flexion: 0 },
    piedG: { x: 0, y: 0, z: 0, tangage: 0, lacet: 0, flexion: 0 },
  };
  // l'aile qui s'ouvre : x, y, déplacement (mm) dans le repère du torse, comme ecart ; ouverture, 0 pliée … 1 étendue (voir deploiement.js) ;
  // leve : angle dont elle tourne, vers le dehors puis vers le haut, autour de sa base restée couchée le long du dos (voir DOS)
  for (const aile of [pose.aileD, pose.aileG]) Object.assign(aile, { x: 0, y: 0, ouverture: 0, leve: 0 });
  return pose;
}

/** Sens du dos, de l'épaule vers la queue : la base d'une aile y reste couchée quand l'aile se lève. */
const DOS = V(Math.cos(216 * Math.PI / 180), Math.sin(216 * Math.PI / 180), 0);
const EULER = new THREE.Euler();
// Convention : lacet autour de Y (positif = vers la gauche de l'oiseau), tangage
// positif = bec vers le HAUT (autour de Z), roulis positif = penche vers la droite (autour de X).
function rotation(q, tangage, lacet, roulis) {
  return q.setFromEuler(EULER.set(roulis, lacet, tangage, 'YZX'));
}

export class Squelette {
  constructor() {
    this.bones = NOMS.map(n => { const b = new THREE.Bone(); b.name = n; b.matrixAutoUpdate = false; b.matrixWorldAutoUpdate = false; return b; });
    this.skeleton = new THREE.Skeleton(this.bones, NOMS.map(() => new THREE.Matrix4()));
    this.matrices = this.bones.map(b => b.matrixWorld);
    this.pose = poseNeutre();
    this.courbe = new CourbeCou(courbeRepos);
    this.longueurRepos = courbeRepos.longueur;
    // repères de repos des vertèbres
    this.reposInv = [];
    for (let k = 1; k <= NC; k++) {
      const m = new THREE.Matrix4(), p = V();
      courbeRepos.repere(k / (NC + 1), m, p);
      m.setPosition(p);
      this.reposInv.push(m.clone().invert());
    }
    this.etirement = 1;
    this.resoudre();
  }

  /** Recalcule toutes les matrices d'os à partir de `this.pose`. */
  resoudre() {
    const { pose, matrices: M } = this;
    const q = _q, m = _mat, p = _p1;

    // Torse : rotation autour du bassin
    const c = pose.corps;
    rotation(_qc, c.tangage, c.lacet, c.roulis);
    pivot(M[OS.torse], REPOS.bassin, _qc, p.set(c.x, c.y, c.z).multiplyScalar(MM));
    const torse = M[OS.torse];

    // Tête : pose monde autour de l'atlas
    const t = pose.tete;
    rotation(_qt, t.tangage, t.lacet, t.roulis);
    pivot(M[OS.tete], REPOS.atlas, _qt, p.set(t.x, t.y, t.z).multiplyScalar(MM));
    const tete = M[OS.tete];

    // Cou
    const a = _a.copy(REPOS.racine).applyMatrix4(torse);
    const da = _da.copy(REPOS.dirRacine).transformDirection(torse);
    const b = _b.copy(REPOS.atlas).applyMatrix4(tete);
    const db = _db.copy(REPOS.dirAtlas).applyQuaternion(_qt);
    const pli = clamp((Math.acos(clamp(da.dot(db), -1, 1)) - 0.70) / 0.60); // rentré, il se tasse sous ses plumes ; retourné vers le dos ou la poitrine, il garde sa longueur
    // les articulations des deux bouts cèdent : la base du cou et la nuque se tournent en partie vers la corde
    const corde = _x.subVectors(b, a).normalize();
    q.setFromUnitVectors(_y.copy(CORDE).transformDirection(torse), corde); _q2.identity().slerp(q, 0.35); da.applyQuaternion(_q2);
    q.setFromUnitVectors(_y.copy(CORDE).applyQuaternion(_qt), corde); _q2.identity().slerp(q, 0.4); db.applyQuaternion(_q2);
    this.courbe.resoudre(a, da, b, db, _qc, _qt, this.longueurRepos * 0.85 * pli * pli * (3 - 2 * pli));
    const etir = clamp(this.courbe.longueur / this.longueurRepos, 0.55, 1.6);
    this.etirement = etir;
    for (let k = 1; k <= NC; k++) {
      const tt = k / (NC + 1);
      this.courbe.repere(tt, m, p);
      m.setPosition(p);
      // conservation du volume : le cou s'amincit en s'étirant, se gonfle en se tassant
      const w = Math.sin(Math.PI * clamp(tt * 1.05));
      const gonfle = 1 + 0.62 * pose.jabot * Math.exp(-(((tt - 0.72) / 0.42) ** 2)); // un manchon, de la poitrine au menton
      const r = Math.pow(etir, -0.42 * w) * gonfle;
      _s.makeScale(Math.pow(etir, w), r, r);
      M[k].copy(m).multiply(_s).multiply(this.reposInv[k - 1]);
    }

    // Mandibule inférieure : charnière à la commissure
    q.setFromAxisAngle(_axe.set(0, 0, 1), -pose.bec * 0.42);
    pivot(_mat2, REPOS.mandibule, q, _zero);
    M[OS.mandibule].multiplyMatrices(tete, _mat2);

    // Queue
    rotation(q, -pose.queue.tangage, pose.queue.lacet, 0);
    pivot(_mat2, REPOS.queue, q, _zero);
    M[OS.queue].multiplyMatrices(torse, _mat2);

    // Ailes : autour de l'épaule ; leur ouverture est l'affaire du plumage
    for (const [nom, cote, sg] of [['aileD', 'D', 1], ['aileG', 'G', -1]]) {
      const w = pose[nom];
      rotation(q, w.tangage, sg * w.lacet, sg * w.roulis);
      if (w.leve) q.premultiply(_q2.setFromAxisAngle(DOS, sg * w.leve));
      pivot(_mat2, REPOS.epaule[cote], q, p.set(w.x * MM, w.y * MM, sg * w.ecart * MM));
      M[OS[nom]].multiplyMatrices(torse, _mat2);
    }

    // Pattes : pied posé en monde, hanche solidaire du torse ; le fémur, caché dans le corps, accompagne le pied
    for (const cote of ['D', 'G']) {
      const f = pose['pied' + cote];
      rotation(q, f.tangage, f.lacet, 0);
      const pied = M[OS['pied' + cote]];
      pivot(pied, REPOS.pied[cote], q, p.set(f.x, f.y, f.z).multiplyScalar(MM));
      const cheville0 = REPOS.cheville[cote], pied0 = REPOS.pied[cote], genou0 = REPOS.genou[cote];
      const bas = _f.copy(pied0).applyMatrix4(pied);
      // Cheville : intersection des deux segments (longueurs de repos), pliée vers l'arrière
      const L1 = genou0.distanceTo(cheville0), L2 = cheville0.distanceTo(pied0);
      const genou = plier(_g, cote, bas, torse, (L1 + L2) * 0.995);
      const cheville = articuler(_c, genou, bas, L1, L2, _arr.copy(PLI[cote]).transformDirection(torse));
      segment(M[OS['tibia' + cote]], genou0, cheville0, genou, cheville, pose.corps.lacet);
      segment(M[OS['tarse' + cote]], cheville0, pied0, cheville, bas, f.lacet);
      // Doigts : flexion autour de l'axe transversal ; en se fermant, II et IV se rangent contre III
      const serre = 0.75 * clamp(f.flexion / 0.6);
      for (const d of ['2', '3', '4', '1']) {
        const o = DOIGTS[cote][d];
        q.setFromAxisAngle(o.axe, f.flexion * (d === '1' ? -0.9 : -0.8));
        if (serre > 0 && d !== '1') q.premultiply(_q2.setFromAxisAngle(_axe.set(0, 1, 0), (cote === 'D' ? serre : -serre) * (ANGLES_DOIGTS[3] - ANGLES_DOIGTS[d]) * Math.PI / 180));
        pivot(_mat2, o.base, q, _zero);
        const ma = M[OS[`doigt${d}${cote}a`]].multiplyMatrices(pied, _mat2);
        q.setFromAxisAngle(o.axe, f.flexion * (d === '1' ? -0.7 : -1.0));
        pivot(_mat2, o.milieu, q, _zero);
        M[OS[`doigt${d}${cote}b`]].multiplyMatrices(ma, _mat2);
      }
    }
    for (const bone of this.bones) bone.matrix.copy(bone.matrixWorld);
    this.skeleton.update();
    return this;
  }

  /** Fait suivre un objet rigide (œil, bec…) modelé dans le repère de repos. */
  attacher(objet, os) {
    objet.matrixAutoUpdate = false;
    (this.suiveurs ||= []).push([objet, OS[os]]);
    return objet;
  }
  appliquerSuiveurs() {
    if (this.suiveurs) for (const [o, i] of this.suiveurs) { o.matrix.copy(this.matrices[i]); o.matrixWorldNeedsUpdate = true; }
  }
}

// Direction de pliure de la cheville au repos (perpendiculaire à l'axe genou → pied)
const PLI = {};
for (const cote of ['D', 'G']) {
  const g = REPOS.genou[cote], c = REPOS.cheville[cote], p = REPOS.pied[cote];
  const axe = p.clone().sub(g).normalize(), d = c.clone().sub(g);
  PLI[cote] = d.addScaledVector(axe, -d.dot(axe)).normalize();
}

// Doigts : angles d'écartement vus de dessus (degrés, 0 = avant), longueurs en mm.
export const ANGLES_DOIGTS = { 2: 34, 3: 2, 4: -38, 1: 176 }; // vers l'intérieur de l'oiseau = positif
export const LONGUEURS_DOIGTS = { 2: 24, 3: 32, 4: 25, 1: 17 }; // griffe comprise
export const DOIGTS = { D: {}, G: {} };
for (const cote of ['D', 'G']) {
  const sg = cote === 'D' ? 1 : -1;
  for (const d of ['2', '3', '4', '1']) {
    const a = THREE.MathUtils.degToRad(ANGLES_DOIGTS[d]);
    const dir = V(Math.cos(a), 0, -sg * Math.sin(a)); // doigt II côté interne
    const base = REPOS.pied[cote].clone().addScaledVector(dir, 0.035);
    base.y = 0.045;
    const milieu = base.clone().addScaledVector(dir, LONGUEURS_DOIGTS[d] * MM * 0.42);
    DOIGTS[cote][d] = { dir, base, milieu, axe: V(dir.z, 0, -dir.x).normalize().multiplyScalar(-1).normalize() };
  }
}

const _q = new THREE.Quaternion(), _qt = new THREE.Quaternion(), _qc = new THREE.Quaternion();
const _mat = new THREE.Matrix4(), _mat2 = new THREE.Matrix4(), _s = new THREE.Matrix4(), _tr = new THREE.Matrix4();
const _p1 = V(), _a = V(), _da = V(), _b = V(), _db = V(), _axe = V(), _zero = V();
const _g = V(), _f = V(), _c = V(), _arr = V(), _x = V(), _y = V(), _w1 = V(), _w2 = V();

/** M = T(pivot + décalage) · R · T(−pivot) */
function pivot(m, centre, q, decalage) {
  m.makeRotationFromQuaternion(q);
  _x.copy(centre).applyQuaternion(q);
  m.setPosition(centre.x + decalage.x - _x.x, centre.y + decalage.y - _x.y, centre.z + decalage.z - _x.z);
  return m;
}

const HANCHE = { D: P3(SQUELETTE.hanche.point, SQUELETTE.hanche.z), G: P3(SQUELETTE.hanche.point, -SQUELETTE.hanche.z) }, _inv = new THREE.Matrix4(), _h = V();
/** Genou : le fémur tourne autour de la hanche dans le plan du corps. Il suit en partie la direction du pied et se relève quand la patte se ramasse ; `portee` : longueur de la jambe tendue. */
function plier(out, cote, pied, torse, portee) {
  const h = HANCHE[cote], g = REPOS.genou[cote], f = REPOS.pied[cote], x0 = f.x - h.x, y0 = f.y - h.y;
  out.copy(pied).applyMatrix4(_inv.copy(torse).invert()); const x = out.x - h.x, y = out.y - h.y;
  const a = clamp(0.45 * Math.atan2(x0 * y - y0 * x, x0 * x + y0 * y) + 0.6 * (1 - Math.hypot(x, y) / Math.hypot(x0, y0)), -0.9, 0.8), c = Math.cos(a), s = Math.sin(a), u = g.x - h.x, v = g.y - h.y;
  out.set(h.x + u * c - v * s, h.y + u * s + v * c, g.z).applyMatrix4(torse);
  return out.distanceTo(pied) > portee ? articuler(out, _h.copy(h).applyMatrix4(torse), pied, h.distanceTo(g), portee, _arr.set(1, 0, 0).transformDirection(torse)) : out; // jambe tendue : c'est le genou qui cède
}

/** Position de l'articulation intermédiaire d'une chaîne à deux segments. */
function articuler(out, a, b, L1, L2, versArriere) {
  const d = Math.min(a.distanceTo(b), (L1 + L2) * 0.9995);
  const x = (d * d + L1 * L1 - L2 * L2) / (2 * d);
  const h = Math.sqrt(Math.max(0, L1 * L1 - x * x));
  _w1.subVectors(b, a).normalize();
  _w2.copy(versArriere).addScaledVector(_w1, -versArriere.dot(_w1)).normalize();
  return out.copy(a).addScaledVector(_w1, x).addScaledVector(_w2, h);
}

const _q2 = new THREE.Quaternion(), _cap = new THREE.Quaternion();
/** Matrice qui amène le segment de repos (a0, b0) sur (a, b), avec étirement axial. L'os se tourne d'abord de `cap` (lacet) : sans quoi il garderait sa face vers l'avant du monde. */
function segment(m, a0, b0, a, b, cap) {
  _cap.setFromAxisAngle(_axe.set(0, 1, 0), cap);
  _w1.subVectors(b0, a0).applyQuaternion(_cap); _w2.subVectors(b, a);
  const l0 = _w1.length(), l = _w2.length();
  _w1.divideScalar(l0); _w2.divideScalar(l);
  _q2.setFromUnitVectors(_w1, _w2).multiply(_cap);
  m.makeRotationFromQuaternion(_q2);
  _x.copy(a0).applyQuaternion(_q2);
  m.setPosition(a.x - _x.x, a.y - _x.y, a.z - _x.z);
  const k = l / l0;
  if (Math.abs(k - 1) > 1e-4) { // étirement le long de l'os
    _tr.makeTranslation(-a.x, -a.y, -a.z); m.premultiply(_tr);
    const { x, y, z } = _w2, e = k - 1;
    _tr.set(1 + e * x * x, e * x * y, e * x * z, 0, e * x * y, 1 + e * y * y, e * y * z, 0, e * x * z, e * y * z, 1 + e * z * z, 0, 0, 0, 0, 1);
    m.premultiply(_tr);
    _tr.makeTranslation(a.x, a.y, a.z); m.premultiply(_tr);
  }
  return m;
}

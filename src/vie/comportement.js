// ─────────────────────────────────────────────────────────────────────────────
// Moteur de vie du pigeon : regard, clignements, souffle, posture, gestes, oisiveté.
// Aucune dépendance et aucun rendu : il remplit, à chaque image, une pose au format
// de `poseNeutre()` (src/oiseau/squelette.js) : décalages en mm, angles en radians.
//
//   const vie = creerComportement({ graine: 7 });
//   vie.maj(dt, squelette.pose);  squelette.resoudre();
//
// L'oiseau marche : son déplacement (vie.racine : x, z en mm, lacet en radians) est déjà fondu dans la pose,
// il n'y a aucun groupe à bouger. Avec racineDansPose = false, la pose reste centrée et c'est à l'appelant
// d'appliquer vie.racine à un groupe parent.
//
// Signes : lacet + = vers la GAUCHE de l'oiseau, tangage + = bec vers le HAUT, roulis + = penche à DROITE.
// Tout est écrit en ms, mm et degrés dans les tables ; la conversion en radians se fait à la sortie.
// Les tables « à côté » (cote = +1 droite, -1 gauche) sont écrites pour le côté DROIT, le miroir est automatique.
// ─────────────────────────────────────────────────────────────────────────────

const RAD = Math.PI / 180, TAU = Math.PI * 2;
const borne = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const mel = (a, b, t) => a + (b - a) * t;

/** Courbes d'accélération (0 -> 1). `mj` = minimum de secousse : c'est la courbe des vrais mouvements rapides. */
export const COURBES = {
  mj: u => (u = borne(u), u * u * u * (10 - 15 * u + 6 * u * u)),
  doux: u => (u = borne(u), u * u * (3 - 2 * u)),   // un peu plus franche : poussée de tête pendant la marche
  lin: u => borne(u),
  vif: u => 1 - (1 - borne(u)) ** 3,          // part d'un coup, se pose doucement (relâchement, retour de plume)
  sec: u => borne(u) ** 2.2,                  // part doucement, arrive en frappant (coup de bec)
  cran: u => (u >= 1 ? 1 : 0),
};

/** Valeur d'une piste [[t ms, valeur, courbe du segment qui ARRIVE ici], …] à la date t. */
export function lire(piste, t) {
  if (t <= piste[0][0]) return piste[0][1];
  for (let i = 1; i < piste.length; i++) {
    const [t1, v1, c] = piste[i];
    if (t < t1) { const [t0, v0] = piste[i - 1]; return mel(v0, v1, COURBES[c || 'mj']((t - t0) / (t1 - t0))); }
  }
  return piste[piste.length - 1][1];
}

// ── Géométrie ───────────────────────────────────────────────────────────────
/** Points de repos (mm), recopiés de REPOS (src/oiseau/squelette.js), et `bec`, la pointe du bec ; à reprendre si le modèle change. */
export const REPERES = {
  bassin: [-3.5, 79.6, 0], racineCou: [22, 131.6, 0], atlas: [45.3, 229.2, 0], bec: [90.7, 222.6, 0],
  piedD: [6.6, 6.2, 17.5], piedG: [-8.4, 6.2, -17.5],
};
/** R = Ry(lacet) · Rz(tangage) · Rx(roulis), l'ordre 'YZX' du squelette. Angles en degrés, lignes. */
function matrice(l, t, r) {
  const a = l * RAD, b = t * RAD, c = r * RAD;
  const cl = Math.cos(a), sl = Math.sin(a), ct = Math.cos(b), st = Math.sin(b), cr = Math.cos(c), sr = Math.sin(c);
  return [cl * ct, -cl * st * cr + sl * sr, cl * st * sr + sl * cr, st, ct * cr, -ct * sr, -sl * ct, sl * st * cr + cl * sr, -sl * st * sr + cl * cr];
}
const appliquer = (m, v) => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
function produit(a, b) {
  const o = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  return o;
}
const angles = m => ({ lacet: Math.atan2(-m[6], m[0]) / RAD, tangage: Math.asin(borne(m[3], -1, 1)) / RAD, roulis: Math.atan2(-m[5], m[4]) / RAD });

/** Tête exprimée dans le repère du CORPS -> tête en monde (ce qu'attend le squelette). */
export function corpsVersMonde(corps, tete, R = REPERES) {
  const Rc = matrice(corps.lacet, corps.tangage, corps.roulis);
  const p = appliquer(Rc, [0, 1, 2].map(i => R.atlas[i] - R.bassin[i] + [tete.x, tete.y, tete.z][i]));
  return { x: p[0] + R.bassin[0] + corps.x - R.atlas[0], y: p[1] + R.bassin[1] + corps.y - R.atlas[1], z: p[2] + R.bassin[2] + corps.z - R.atlas[2], ...angles(produit(Rc, matrice(tete.lacet, tete.tangage, tete.roulis))) };
}
/** Orientation donnée en monde -> dans le repère du corps, lacet au plus près de l'écart des deux caps. */
function mondeVersCorps(corps, tete) {
  const m = matrice(corps.lacet, corps.tangage, corps.roulis), a = angles(produit([m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]], matrice(tete.lacet, tete.tangage, tete.roulis)));
  a.lacet += 360 * Math.round((tete.lacet - corps.lacet - a.lacet) / 360); return a;
}
/** Décalage de tête qui amène la POINTE DU BEC sur un point (mm, même repère) avec l'orientation voulue. */
export function becSur(point, lacet, tangage, roulis = 0, R = REPERES) {
  const b = appliquer(matrice(lacet, tangage, roulis), [0, 1, 2].map(i => R.bec[i] - R.atlas[i]));
  return { x: point[0] - b[0] - R.atlas[0], y: point[1] - b[1] - R.atlas[1], z: point[2] - b[2] - R.atlas[2], lacet, tangage, roulis };
}

// ── Humeurs : posture de fond et statistiques du regard ─────────────────────
// inter = [médiane, sigma log, min, max] de l'intervalle entre saccades (s) ; clign = clignements spontanés par minute.
export const HUMEURS = {
  calme:  { tete: { x: -18, y: -30, tangage: 5 }, corps: { x: 0, y: -6, tangage: -13 }, plumesCou: 0.3, plumesCorps: 0.22,
            inter: [1.7, 0.58, 0.4, 5], retouche: 0.5, lateral: [48, 10], clign: 8, couplage: 0.45, souffle: 0.46, hauteur: 5 },
  alerte: { tete: { x: 4, y: 3, tangage: 9 }, corps: { x: 0, y: 1, tangage: 1 }, plumesCou: 0, plumesCorps: 0,
            inter: [0.82, 0.33, 0.45, 1.5], retouche: 0.14, lateral: [50, 13], clign: 4, couplage: 0.15, souffle: 0.58, hauteur: 9 },
  marche: { tete: { x: 0, y: -13, tangage: 7 }, corps: { x: 0, y: 0, tangage: -2 }, plumesCou: 0.06, plumesCorps: 0.04,
            inter: [0.82, 0.33, 0.45, 1.5], retouche: 0.14, lateral: [50, 13], clign: 4, couplage: 0.15, souffle: 0.58, hauteur: 7 },
  repos:  { tete: { x: -21, y: -48, tangage: 0 }, corps: { x: -2, y: -17, tangage: -19 }, plumesCou: 0.5, plumesCorps: 0.5,
            inter: [2.8, 0.55, 0.9, 9], retouche: 0.72, lateral: [40, 10], clign: 10, couplage: 0.6, souffle: 0.42, hauteur: 3 },
};

// ── Gestes à pistes fixes ───────────────────────────────────────────────────
// `tete` : repère des pistes tete.* : 'relatif' (ajouté au regard), 'corps' ou 'monde'. `prise` : part du geste (0–1) sur la tête ; en 'monde', le corps quitte d'autant sa posture de fond pour `ASSISE`, d'où partent alors ses pistes.
// `vibration` : [amplitude, phase °] par canal, multipliée par l'enveloppe. `fige` : le regard ne change pas (pendant tout le geste, ou jusqu'à la seconde date).
const ASSISE = { x: 0, y: -2, z: 0, lacet: 0, tangage: -6, roulis: 0 };
export const GESTES = {
  // Secousse de tête isolée : un aller-retour en 95 ms (mesuré : 66–100 ms, plus de 2 700 °/s).
  secousse: { duree: 130, fige: true, tete: 'relatif', cligner: [0, 60], pistes: {
    'tete.lacet': [[0, 0], [24, -52], [58, 48], [95, 0]], 'tete.roulis': [[0, 0], [30, 14], [64, -12], [100, 0]] } },

  // Ébrouement : gonflement, tête qui se relève, 0,8 s d'oscillation à 13 Hz, puis les plumes retombent.
  ebrouement: { duree: 3300, fige: [0, 1350], tete: 'relatif', cligner: [330, 860], vibration: { f: 13, enveloppe: [[360, 0], [470, 1], [850, 0.85], [1180, 0]], canaux: {
    'tete.lacet': [58, 0], 'tete.roulis': [40, 95], 'corps.roulis': [12, -70], 'corps.lacet': [4, -40], 'queue.lacet': [22, -160], 'queue.tangage': [5, 40],
    'aileD.roulis': [3.5, -100], 'aileG.roulis': [3.5, 80], 'aileD.tangage': [2.5, 0], 'aileG.tangage': [2.5, 180], 'gonflementCorps': [0.1, 0] } },
    pistes: {
      gonflementCorps: [[0, 0], [340, 0.95], [1180, 1], [1700, 0.5, 'vif'], [3300, 0, 'vif']], gonflementCou: [[0, 0], [300, 1], [1200, 1], [1650, 0.45, 'vif'], [3000, 0, 'vif']],
      'corps.y': [[0, 0], [320, -5], [1180, -4], [1500, 0]], 'corps.tangage': [[0, 0], [330, -5], [1180, -4], [1520, 0]],
      'tete.y': [[0, 0], [220, -4], [390, 7], [1150, 5], [1500, 0]], 'tete.tangage': [[0, 0], [220, -8], [400, 6], [1150, 4], [1450, 0]],
      'aileD.ecart': [[0, 0], [330, 7], [1180, 7], [1420, 2], [1700, 0]], 'aileG.ecart': [[0, 0], [330, 7], [1180, 7], [1460, 2], [1760, 0]],
      'aileD.tangage': [[0, 0], [330, -6.5], [1180, -6.5], [1420, 0]], 'aileG.tangage': [[0, 0], [330, -6.5], [1180, -6.5], [1460, 0]],                    // les pointes se soulèvent : la queue bat dessous sans les traverser
      'queue.eventail': [[200, 0], [420, 0.4], [1200, 0.35], [1600, 0]] },
    enchaine: [[1450, 'reajusterAile', 1], [1690, 'reajusterAile', -1], [1980, 'remuerQueue', 1]] },

  // Aile qu'on soulève et qu'on range (mesuré : 160 ms levée-repliée, puis 160 ms de recalage de la queue et des pointes).
  reajusterAile: { duree: 420, pistes: {
    'aileD.tangage': [[0, 0], [70, -13], [165, 4], [250, -1], [340, 0]], 'aileD.ecart': [[0, 0], [60, 8], [170, 0]], 'aileD.roulis': [[0, 0], [70, 9], [170, -2], [260, 0]],
    'aileD.lacet': [[0, 0], [75, 7], [170, 0]], 'corps.roulis': [[0, 0], [90, -1.6], [240, 0]],
    'queue.lacet': [[120, 0], [200, 6], [285, -4], [380, 0]], 'queue.eventail': [[120, 0], [210, 0.14], [400, 0]] } },

  // Queue remuée latéralement, amortie (entre deux séances de lissage).
  remuerQueue: { duree: 520, pistes: {
    'queue.lacet': [[0, 0], [55, 11], [125, -13], [195, 11], [265, -8], [335, 5], [400, -2], [470, 0]], 'queue.eventail': [[0, 0], [90, 0.22], [330, 0.16], [520, 0]],
    'queue.tangage': [[0, 0], [50, -4], [280, -3.5], [470, 0]], 'corps.roulis': [[0, 0], [70, -0.7], [140, 0.8], [210, -0.6], [300, 0]] } },

  // Étirement de l'aile et de la patte du même côté : l'aile s'ouvre bien au-delà de la queue, qui s'étale ; le corps se couche, la nuque contre l'aile.
  etirerAilePatte: { duree: 3000, tete: 'monde', vibration: { f: 11, enveloppe: [[1000, 0], [1300, 1], [1850, 1], [2050, 0]], canaux: { 'aileD.tangage': [0.45, 0], 'aileD.ouverture': [0.007, 60], 'piedD.y': [0.5, 90] } }, pistes: {
    prise: [[0, 0], [1000, 1], [2050, 1], [2700, 0]],
    'corps.z': [[0, 0], [420, -9], [2150, -9], [2700, 0]], 'corps.y': [[0, 0], [1000, -23], [2050, -23], [2700, 0]], 'corps.roulis': [[0, 0], [520, -4], [2000, -5], [2650, 0]], 'corps.tangage': [[0, 0], [1050, -37], [2000, -37], [2700, 0]],
    'aileD.ouverture': [[180, 0], [1250, 1], [1950, 1], [2500, 0]], 'aileD.tangage': [[180, 0], [1200, 17], [1950, 17], [2500, 0]], 'aileD.roulis': [[180, 0], [1200, -42], [1950, -42], [2500, 0]], 'aileD.lacet': [[180, 0], [1200, 6], [1950, 6], [2500, 0]],
    'piedD.x': [[250, 0], [1200, -92], [2000, -93], [2650, 0]], 'piedD.y': [[250, 0], [700, 30], [1200, 37], [2000, 38], [2350, 26], [2650, 0]], 'piedD.tangage': [[250, 0], [1200, -104], [2000, -106], [2600, 0]],
    'piedD.flexion': [[250, 0], [600, 0.6], [1200, 0.76], [2000, 0.76], [2600, 0]],
    'queue.eventail': [[350, 0], [1200, 0.9], [1950, 0.85], [2600, 0]], 'queue.lacet': [[350, 0], [1200, 12], [1950, 12], [2600, 0]],
    'tete.x': [[0, -7]], 'tete.y': [[0, -87]], 'tete.tangage': [[0, 5]], 'tete.lacet': [[0, 8], [1540, 8], [1610, -14]] },
    enchaine: [[2560, 'reajusterAile', 1]] },

  // Les deux ailes levées au-dessus du dos, à demi ouvertes (au plus 2–3 s) : le corps se penche, elles tournent autour de leur base, qui reste couchée sur le dos (d'où 80° de tangage par unité d'ouverture).
  etirerAiles: { duree: 2950, tete: 'monde', vibration: { f: 11, enveloppe: [[1150, 0], [1400, 1], [1800, 1], [2000, 0]], canaux: { 'aileD.leve': [0.5, 0], 'aileG.leve': [0.5, 35], 'aileD.ouverture': [0.006, 70], 'aileG.ouverture': [0.006, 105] } }, pistes: {
    prise: [[0, 0], [800, 1], [2100, 1], [2850, 0]],
    'corps.tangage': [[0, 0], [750, -12], [2050, -12], [2800, 0]], 'corps.y': [[0, 0], [750, -2], [2050, -2], [2800, 0]], 'queue.tangage': [[0, 0], [900, 4], [2050, 4], [2700, 0]], 'queue.eventail': [[300, 0], [1200, 0.22], [1950, 0.22], [2650, 0]],
    'aileD.leve': [[150, 0], [1300, 163], [1900, 166], [2750, 0]], 'aileD.ouverture': [[240, 0], [1350, 0.62], [1900, 0.66], [2620, 0]], 'aileD.tangage': [[240, 0], [1350, 49.6], [1900, 52.8], [2620, 0]],
    'aileG.leve': [[150, 0], [1300, 163], [1900, 166], [2750, 0]], 'aileG.ouverture': [[240, 0], [1350, 0.62], [1900, 0.66], [2620, 0]], 'aileG.tangage': [[240, 0], [1350, 49.6], [1900, 52.8], [2620, 0]],
    'tete.x': [[0, 28]], 'tete.y': [[0, -30]], 'tete.tangage': [[0, 5]], 'tete.lacet': [[0, 8], [1520, 8], [1590, -14]] },
    enchaine: [[2780, 'reajusterAile', -1]] },

  // Bâillement : cou étiré vers le haut et l'arrière, bec grand ouvert, refermé quand la tête revient.
  bailler: { duree: 1700, fige: true, tete: 'relatif', cligner: [420, 620], pistes: {
    'tete.tangage': [[0, 0], [520, 35], [900, 40], [1350, 0]], 'tete.x': [[0, 0], [520, -11], [900, -13], [1350, 0]], 'tete.y': [[0, 0], [520, 22], [900, 25], [1350, 0]], 'corps.tangage': [[0, 0], [560, 4], [900, 4], [1450, 0]],
    bec: [[180, 0], [560, 1.75], [880, 1.85], [1180, 0], [1290, 0.14], [1360, 0], [1450, 0.1], [1520, 0]], gonflementCou: [[200, 0], [650, 0.25], [1500, 0]] } },

  // Salut de parade, un cycle de 2 570 ms : bas 900, remontée 550 PAR PALIERS (l'appel s'y place), dressé 350, descente 700.
  // À lancer par 'parader' (cycles enchaînés) ; tête en repère monde.
  salut: { duree: 2570, tete: 'monde', son: [[860, 'salut']], pistes: {
    prise: [[0, 0], [260, 1], [2300, 1], [2570, 0]],
    'corps.tangage': [[0, -9], [420, -18], [880, -19], [1040, -10], [1100, -9], [1250, 2], [1310, 3], [1470, 13], [1830, 14], [2570, -9]],
    'corps.y': [[0, -8], [420, -14], [900, -14], [1470, 3], [1830, 3], [2570, -8]],
    'tete.x': [[0, 36], [420, 60], [880, 62], [1000, 46], [1080, 45], [1200, 22], [1290, 21], [1430, -4], [1830, -5], [2570, 36]],
    'tete.y': [[0, -66], [420, -108], [880, -112], [1000, -78], [1080, -77], [1200, -34], [1290, -33], [1430, 14], [1830, 15], [2570, -66]],
    'tete.tangage': [[0, -6], [420, -10], [880, -12], [1430, -4], [1830, -2], [2570, -6]],
    jabot: [[0, 0.8], [600, 1], [1850, 1], [2570, 0.8]], gonflementCou: [[0, 0.75], [600, 0.95], [2000, 0.9], [2570, 0.75]],
    'queue.eventail': [[0, 0.1], [900, 0.05], [1450, 0.5], [1830, 1], [2200, 0.6], [2570, 0.1]], 'queue.tangage': [[0, -8], [420, -12], [900, -12], [1250, 0], [1470, 6.5], [1900, 6.5], [2570, -8]],        // dressé, l'éventail effleure la pierre
    'aileD.tangage': [[0, -5], [420, -8], [900, -8], [1400, 0], [1900, 0], [2570, -5]], 'aileG.tangage': [[0, -5], [420, -8], [900, -8], [1400, 0], [1900, 0], [2570, -5]] } },   // en bas, les pointes se décollent de la queue

  // Sursaut : tassement réflexe, puis cou tendu, plumes plaquées, immobilité.
  sursaut: { duree: 900, fige: [0, 80], tete: 'relatif', pistes: {
    'corps.y': [[0, 0], [70, -7], [190, 2], [500, 0]], 'corps.tangage': [[0, 0], [80, -4], [220, 3], [900, 0]],
    'aileD.leve': [[10, 0], [120, 36], [400, 0]], 'aileD.ouverture': [[20, 0], [120, 0.08], [380, 0]], 'aileG.leve': [[10, 0], [120, 36], [400, 0]], 'aileG.ouverture': [[20, 0], [120, 0.08], [380, 0]], // prêtes au vol
    'tete.y': [[0, 0], [75, -8], [200, 10], [900, 0]], 'queue.eventail': [[0, 0], [80, 0.3], [320, 0]] } },
};

// Zones de lissage (côté droit) : point touché par la pointe du bec, orientation de la tête, sens de la plume ; `normale` au plumage, le long de laquelle le bec ne s'écarte pas ; `detour` : la tête passe d'autant plus haut (mm) pour contourner l'épaule.
export const ZONES = {
  poitrine: { point: [69, 142, 12], lacet: -10, tangage: -92, sens: [-0.25, -0.95, 0.1], normale: [0.95, 0.12, 0.29], corps: { y: 4, tangage: 11 }, poids: 0.36 },
  jabot:    { point: [61.5, 168, 8], lacet: -8, tangage: -90, sens: [0.1, -0.98, 0.1], normale: [0.95, 0.25, 0.21], corps: { y: 4, tangage: 12 }, poids: 0.2 },
  epaule:   { point: [-29, 107, 32], lacet: -120, tangage: -85, sens: [-0.75, -0.6, 0.15], normale: [-0.47, 0.28, 0.84], corps: { y: 3, tangage: -3, roulis: -2, lacet: -4 }, detour: 100, poids: 0.32 },
  dos:      { point: [-46, 110, 15], lacet: -150, tangage: -77, sens: [-0.85, -0.5, 0], normale: [-0.77, 0.55, 0.33], corps: { y: 3, tangage: 0, lacet: -5 }, detour: 100, poids: 0.12 },
};

// ── Moteur ──────────────────────────────────────────────────────────────────
const CLES = ['x', 'y', 'z', 'lacet', 'tangage', 'roulis'];
const vide = () => ({ x: 0, y: 0, z: 0, lacet: 0, tangage: 0, roulis: 0 });

/**
 * @param {object}   [o]
 * @param {number}   [o.graine]          même graine, même vie
 * @param {string}   [o.etat]            état initial : 'veille', 'alerte', 'repos'…
 * @param {number}   [o.rythme]          1 = durées naturelles ; 1,5 = états plus courts et gestes plus fréquents (vitesse des gestes inchangée)
 * @param {boolean}  [o.automatique]     false : seuls le regard, les yeux et le souffle vivent, les gestes sont déclenchés de l'extérieur
 * @param {string[]} [o.sans]            états qu'il ne choisit pas de lui-même, par exemple ['promenade', 'chant'] ; on peut encore les demander
 * @param {object}   [o.territoire]      rectangle où l'oiseau peut marcher : axe [x, z] du muret, demi-longueur et demi-largeur (mm), `cap` : cap moyen et écart permis (°), et `evite` : objets [x, z, rayon] à contourner (mm)
 * @param {boolean}  [o.racineDansPose]  voir l'en-tête
 * @param {(x:number, z:number)=>number} [o.sol]  hauteur du sol (mm) sous un pied, en monde
 * @param {()=>number} [o.coteVu]        flanc tourné vers le spectateur (+1 droit, -1 gauche), où il se soigne plus souvent ; à défaut, déduit du cap moyen
 * @param {(nom:string, d:object)=>void} [o.surEvenement]  'saccade', 'geste' (`enchaine` : lancé par un geste plus long qui continue), 'etat', 'son' ({ type: 'trille' | 'salut', appels })
 */
export function creerComportement({ graine = 1, etat = 'veille', rythme = 1, automatique = true, sans = [], reperes = REPERES,
  territoire = { axe: [1, 0], long: 120, large: 40, cap: [0, 180] }, racineDansPose = true, sol = null, coteVu = null, surEvenement = () => {} } = {}) {
  let s = graine >>> 0;
  const r = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const entre = (a, b) => a + (b - a) * r();
  const normale = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(TAU * r());
  const logn = ([m, sig, a, b]) => borne(m * Math.exp(sig * normale()), a, b);
  const choisir = poids => { const e = Object.entries(poids); let x = r() * e.reduce((q, [, p]) => q + p, 0); for (const [k, p] of e) if ((x -= p) < 0) return k; return e[0][0]; };

  const longueurCou = Math.hypot(...[0, 1, 2].map(i => reperes.atlas[i] - reperes.racineCou[i]));
  let T = 0;                                                // horloge, ms
  let humeur, alarme = 0;                                   // posture et rythme du moment (voir HUMEURS) ; date jusqu'à laquelle il s'y met d'un coup
  const fond = { corps: vide(), tete: vide(), plumesCou: 0, plumesCorps: 0 };   // posture de fond courante
  const racine = { x: 0, z: 0, lacet: 0 };                  // déplacement de l'oiseau entier (marche)
  const regard = { actuel: vide(), de: vide(), vers: vide(), t0: -1e9, duree: 1, prochaine: 300, ancre: 'face', impose: null };
  let clignements = [], prochainClignement = 1500, somnolence = 0;          // battements en cours ou programmés : { t0, tenue, force }
  const gestes = [];                                        // gestes en cours
  const queue = { a: 0, v: 0 };                             // ressort latéral de la queue
  const poids = { de: vide(), vers: vide(), t0: -1e9, duree: 1, prochain: 6000 };
  let phase = r(), fSouffle = 0.46, corpsAvant = null, dernierCote = 1, serre = null;
  const repos = {};                                         // date à laquelle un geste redevient possible

  // ── Regard : saccader puis tenir, dans le repère du MONDE ──
  function saccader(cible, dureeForcee) {
    regard.de = { ...regard.actuel }; regard.vers = cible; regard.t0 = T;
    const A = Math.hypot(cible.lacet - regard.de.lacet, cible.tangage - regard.de.tangage, cible.roulis - regard.de.roulis);
    const d = Math.hypot(cible.x - regard.de.x, cible.y - regard.de.y, cible.z - regard.de.z);
    regard.duree = dureeForcee ?? borne(Math.max(40 + 1.2 * A, 45 + 3.2 * d), 45, 170);
    if (A > 6 && !clignements.length && r() < humeur.couplage) cligner();
    surEvenement('saccade', { amplitude: A, duree: regard.duree });
  }
  function ciblePour(psi, tangage, roulis, hauteur = 0, f = T < alarme ? humeur : fond) {          // effrayé, il porte d'un trait la tête où elle sera, corps dressé
    const c = corpsActuel(f), tour = borne(214 + 3 * f.tete.y, 70, 125); psi = borne(psi, -tour, tour);                     // le cou rentré dans les épaules, il ne tourne pas la tête jusqu'au dos
    const a = psi * RAD, m = corpsVersMonde(c, { ...vide(), ...f.tete, lacet: 0, roulis: 0 }, reperes);
    // les yeux restent à l'horizontale : tangage et roulis sont donnés en monde, pas ajoutés à ceux du corps
    return { x: m.x - 5 * (1 - Math.cos(a)), y: m.y + hauteur - 2 * (1 - Math.cos(a)), z: m.z - 4 * Math.sin(a), lacet: c.lacet + psi, tangage: f.tete.tangage + tangage, roulis };
  }
  function nouveauRegard() {
    const psi0 = regard.vers.lacet - fond.corps.lacet;
    let psi, tan = borne(4.5 * normale(), -14, 11), rou = borne(3.5 * normale(), -9, 9);
    if (regard.impose && T < regard.impose.fin) { ({ psi, tan, rou } = regard.impose); psi += 4 * normale(); }
    else if (r() < humeur.retouche) psi = borne(psi0 + (r() < 0.5 ? -1 : 1) * logn([11, 0.5, 5, 30]), -85, 85);     // petite retouche
    else {                                                  // changement de champ : fovéa latérale ou champ frontal
      const suites = regard.ancre === 'face' ? { gauche: 0.48, droite: 0.48, arriere: 0.04 } : { face: 0.74, gauche: 0.13, droite: 0.13, arriere: 0.02 };
      delete suites[regard.ancre]; regard.ancre = choisir(suites);                                                    // on repasse presque toujours par la face
      const [m, e] = humeur.lateral, cote = regard.ancre === 'droite' ? -1 : 1;
      psi = regard.ancre === 'face' ? 6 * normale() : regard.ancre === 'arriere' ? (psi0 < 0 ? -1 : 1) * entre(95, 125) : cote * borne(m + e * normale(), 30, 80);
      if (r() < 0.16) { rou = (r() < 0.5 ? -1 : 1) * entre(16, 34); tan -= entre(4, 12); }                            // incliner la tête : un œil vers le sol ou le ciel
    }
    saccader(ciblePour(psi, tan, rou, humeur.hauteur * normale() * 0.6));
    regard.prochaine = T + regard.duree + 1000 * logn(humeur.inter);
  }

  // ── Clignement : nictitante (rapide) et paupière inférieure (suit, se relâche lentement) ──
  function cligner(tenue = entre(40, 100), force = 1, delai = 0) { clignements.push({ t0: T + delai, tenue, force }); }
  /** Le plus fermé des battements l'emporte : deux clignements rapprochés s'enchaînent sans saut. */
  function paupieres(yeux) {
    for (const { t0, tenue, force } of clignements) {
      const t = T - t0; if (t <= 0) continue;
      const nict = t < 40 + tenue ? COURBES.mj(t / 40) : 1 - COURBES.mj((t - 40 - tenue) / 70);
      const paup = t < 45 + tenue ? COURBES.mj(t / 45) : 1 - COURBES.mj((t - 45 - tenue) / 240);
      yeux.nictitante = Math.max(yeux.nictitante, nict * force); yeux.paupiere = Math.max(yeux.paupiere, 0.35 * paup * force);
    }
    clignements = clignements.filter(c => T < c.t0 + c.tenue + 285);
  }

  // ── Gestes ──
  /** Un geste n'est jamais refait à l'identique : un peu plus lent ou plus vif, un peu plus ample ou plus retenu. */
  function varier(g) {
    const e = entre(0.92, 1.12), a = entre(0.82, 1.08), date = t => t * e;
    const piste = (p, ampleur) => p.map(([t, v, c]) => [date(t), v * ampleur, c]);
    return { ...g, duree: date(g.duree), fige: Array.isArray(g.fige) ? g.fige.map(date) : g.fige, cligner: g.cligner?.map(date),
      enchaine: g.enchaine?.map(([t, ...suite]) => [date(t), ...suite]),
      vibration: g.vibration && { ...g.vibration, f: g.vibration.f * entre(0.95, 1.05), enveloppe: piste(g.vibration.enveloppe, a) },
      pistes: Object.fromEntries(Object.entries(g.pistes).map(([k, p]) => [k, piste(p, /^(gonflement|bec|prise|jabot)/.test(k) ? 1 : a)])) };
  }
  function lancer(nom, cote = 1, opt = {}, enchaine = false) {
    const g = GESTES[nom] ? varier(GESTES[nom]) : PROCEDURES[nom]?.(cote, opt);
    if (!g) throw new Error(`Geste inconnu : ${nom}`);
    Object.assign(g, { nom, cote, t0: T, faits: new Set() });
    gestes.push(g); repos[nom] = T; dernierCote = cote;
    if (g.cligner) cligner(g.cligner[1], 1, g.cligner[0]);
    surEvenement('geste', { nom, cote, duree: g.duree, enchaine });
    return g;
  }
  const occupe = () => gestes.some(g => g.majeur || g.duree > 1000);

  const PROCEDURES = {
    // Séance de lissage : prises successives de 0,3–0,5 s, bec qui mordille, tête relevée entre deux contacts.
    lisser(cote, { zone = choisir(Object.fromEntries(Object.entries(ZONES).map(([k, z]) => [k, z.poids]))), contact = logn([2100, 0.45, 900, 5200]) } = {}) {
      const z = ZONES[zone], arrivee = z.detour ? 360 : 280, p = Object.fromEntries(['tete.x', 'tete.y', 'tete.z', 'tete.lacet', 'tete.tangage', 'tete.roulis', 'bec'].map(k => [k, []]));
      const pose = (t, dl, dt, avance, c = 'mj', leve = 0) => {       // un point de passage du bec
        const e = decal.map((v, i) => v + z.sens[i] * avance), hors = e.reduce((h, v, i) => h + v * z.normale[i], 0), q = z.point.map((v, i) => v + e[i] - hors * z.normale[i]);
        const b = becSur(q, z.lacet + dl, Math.max(-110, z.tangage + dt), rou, reperes);
        for (const k of CLES) p[`tete.${k}`].push([t, b[k] + (k === 'y' ? leve : 0), c]);
      };
      let decal = [0, 0, 0], rou = 0, t = arrivee;
      pose(0, 0, 0, 0, 'mj', z.detour); pose(t, 0, 0, 0);
      p.bec.push([0, 0], [t - 60, 0], [t, 0.22]);
      while (t < arrivee + contact) {
        const L = entre(9, 17), D = entre(300, 470), n = Math.round(D / 100), dl = 5 * normale(), dt = 4 * normale();
        for (let i = 1; i <= n; i++) p.bec.push([t + (i - 0.5) * D / n, 0.06], [t + i * D / n, entre(0.16, 0.3)]);  // mordillement voisin de 10 Hz
        pose(t + D, dl, dt, L, 'lin'); t += D;
        decal = [6, 7, 5].map(e => e * borne(normale(), -1.2, 1.2)); rou = borne(9 * normale(), -20, 20);
        const saut = entre(70, 100); pose(t + saut, dl * 0.5, dt * 0.5, 0); p.bec.push([t + saut, 0.2]); t += saut;
      }
      p.bec.push([t + 60, 0]);
      const fin = t + (z.detour ? 320 : 230), w = [[0, 0], [arrivee, 1], [t, 1], [fin, 0]];
      if (z.detour) pose(fin, 0, 0, 0, 'mj', z.detour);
      const g = { duree: fin, majeur: true, zone, tete: 'corps', pistes: { ...p, prise: w,
        gonflementCorps: [[0, 0], [400, 0.5], [t, 0.5], [fin + 60, 0]],
        nictitante: [[120, 0], [260, 0.8], [t - 60, 0.75], [t + 120, 0]], paupiere: [[120, 0], [260, 0.45], [t - 60, 0.45], [t + 160, 0]] } };
      for (const k in z.corps) g.pistes[`corps.${k}`] = [[0, 0], [380, z.corps[k]], [t, z.corps[k]], [fin + 60, 0]];
      return g;
    },

    // Picorage : descente, arrêt F1, arrêt F2, frappe, saisie, remontée courte ; puis série à environ 2 coups par seconde.
    picorer(cote, { coups = 3 + Math.floor(r() * 4) } = {}) {
      const p = { 'tete.x': [[0, 0]], 'tete.y': [[0, 0]], 'tete.tangage': [[0, 0]], 'tete.lacet': [[0, 0]], 'tete.roulis': [[0, 0]], 'corps.tangage': [[0, 0], [330, -23]], bec: [[0, 0]], nictitante: [[0, 0]], prise: [[0, 0], [300, 1]] };
      const tete = (t, x, y, a, c) => { p['tete.x'].push([t, x, c]); p['tete.y'].push([t, y, c]); p['tete.tangage'].push([t, a, c]); };
      const SOL = -187;                                     // la pointe du bec, penchée de 58°, touche le sol à cette hauteur de tête
      let t = 340, x = 78;
      tete(t, x - 8, SOL + 52, -46);
      for (let i = 0; i < coups; i++) {
        const F1 = i ? entre(70, 130) : entre(210, 270), F2 = entre(95, 135), dx = entre(-9, 9), lat = entre(-7, 7);
        tete(t += F1, x - 8, SOL + 52, -46); tete(t += 70, x - 4 + dx, SOL + 36, -51);
        p['tete.lacet'].push([t, lat]); p['tete.roulis'].push([t, entre(-9, 9)]);
        tete(t += F2, x - 4 + dx, SOL + 36, -51);           // F2 tenu
        const f = t; tete(t += 78, x + 9 + dx, SOL + 3, -70, 'sec');  // frappe
        p['corps.tangage'].push([f, -23], [f + 90, -28], [f + 230, -23]);                                             // tout le corps l'accompagne
        p.bec.push([f + 26, 0], [f + 70, 0.55], [f + 80, 0.55], [f + 102, 0.12, 'vif']);
        p.nictitante.push([f + 34, 0], [f + 70, 1], [f + 104, 1], [f + 150, 0]);
        tete(t += 20, x + 9 + dx, SOL + 3, -70);
        tete(t += 115, x - 6, SOL + 46, -47, 'vif');
        for (let k = 0; k < 2; k++) p.bec.push([t - 60 + k * 80, 0.24], [t - 20 + k * 80, 0.06]);                     // la langue fait passer la graine
        p.bec.push([t + 150, 0]);
      }
      const fin = t + 420; tete(t + 60, x - 6, SOL + 46, -47); tete(fin, 0, 0, 0);
      p['tete.lacet'].push([fin, 0]); p['tete.roulis'].push([fin, 0]); p.prise.push([t + 60, 1], [fin, 0]);
      p['corps.tangage'].push([t + 40, -23], [fin, 0]); p['corps.y'] = [[0, 0], [330, -14], [t + 40, -14], [fin, 0]];
      p['queue.tangage'] = [[0, 0], [330, -4], [t, -4], [fin, 0]]; p.jabot = [[t, 0], [t + 200, 0.08], [fin + 200, 0]];
      return { duree: fin + 200, majeur: true, tete: 'monde', pistes: p };
    },

    // Roucoulement d'annonce, oiseau posé : bec FERMÉ, cou gonflé, tête légèrement baissée, une impulsion par appel.
    chanter(cote, { appels = 3, periode = 1100 } = {}) {
      const p = { prise: [[0, 0], [380, 1]], 'tete.x': [[0, 3]], 'tete.y': [[0, -26]], 'tete.tangage': [[0, -16]], jabot: [[0, 0], [420, 0.72]], gonflementCou: [[0, 0], [420, 0.55]] };
      let t = 420;
      for (let i = 0; i < appels; i++, t += periode) {
        p.jabot.push([t + 180, 0.82], [t + 560, 1], [t + 820, 0.86], [t + periode - 40, 0.72]);
        p['tete.tangage'].push([t + 60, -16], [t + 420, -22], [t + 900, -17]); p['tete.y'].push([t + 60, -26], [t + 520, -30], [t + 900, -27]);
      }
      const fin = t + 520;
      p.jabot.push([fin, 0, 'vif']); p.gonflementCou.push([t, 0.55], [fin, 0.1]); p.prise.push([t, 1], [t + 260, 0]);
      p['corps.tangage'] = [[0, 0], [420, 10], [t, 10], [fin, 0]]; p['corps.y'] = [[0, 0], [420, 4], [t, 4], [fin, 0]];      // il se redresse pour chanter
      return { duree: fin, majeur: true, tete: 'corps', son: [[420, 'trille', appels]], pistes: p };
    },

    // Parade : saluts enchaînés, l'oiseau tourne d'environ `tour` degrés par cycle pendant qu'il est dressé puis redescend. Il tourne sur place :
    // s'il avançait, si peu que ce soit, des parades demandées coup sur coup finiraient par le mener hors de la pierre.
    parader(cote, { cycles = 3, tour = 110 } = {}) {
      const D = GESTES.salut.duree, pistes = {}, son = [], enchaine = [];
      let a = ecartDeCap(racine.lacet / RAD), sens = cote;
      for (let i = 0; i < cycles; i++) {
        for (const k in GESTES.salut.pistes) (pistes[k] ||= []).push(...GESTES.salut.pistes[k].map(([t, v, c]) => [t + i * D, v, c]));
        son.push([i * D + 860, 'salut']);
        if (Math.abs(a + sens * tour) > Math.max(DEMI_CAP, Math.abs(a - sens * tour))) sens = -sens;     // il continue de tourner, ou repart dans l'autre sens plutôt que de montrer son dos
        a += sens * tour;
        if (tour) enchaine.push([i * D + 1430, 'marcher', sens * cote, { n: 4, pas: 0, tour: sens * tour / 4, periode: 225, penche: 3 }]);
      }
      const fin = cycles * D + 300;
      Object.assign(pistes, { prise: [[0, 0], [300, 1], [fin - 600, 1], [fin, 0]] });
      for (const k of ['corps.tangage', 'corps.y', 'queue.tangage', 'aileD.tangage', 'aileG.tangage']) { pistes[k][0] = [0, 0]; pistes[k].push([fin, 0]); }
      for (const [k, v] of [['jabot', 0], ['gonflementCou', 0.1], ['queue.eventail', 0]]) { pistes[k].unshift([-1, 0]); pistes[k][1] = [320, pistes[k][1][1]]; pistes[k].push([fin + 500, v]); }
      return { duree: fin + 500, majeur: true, tete: 'monde', son, enchaine, pistes };
    },

    // Marche ou demi-tour : n pas de `pas` mm et `tour` degrés, ou une `suite` de pas [mm, degrés]. Rien ne glisse : pieds et tête sont fixés dans le monde.
    marcher(cote, { n = 2 + Math.floor(r() * 3), pas = 60, tour = 0, periode = 270, penche = 12, suite = Array.from({ length: n }, () => [pas, tour]) } = {}) {
      const n_ = suite.length, D = n_ * periode + 200, rampe = Math.min(0.32, 0.45 / n_) * D;      // départ et arrêt progressifs, de `rampe` ms
      return { duree: D + 20, majeur: true, marche: { n: n_, trace: tracer(suite), pied: cote, penche, rampe, vitesse: n_ / (D - rampe) }, pistes: {} };
    },
  };

  /** Chemin de la racine, en `FINESSE` points par pas. Longueur et virage passent d'un pas au suivant sans cassure. */
  function tracer(suite) {
    const lu = (q, i) => { const u = borne(q - 0.5, 0, suite.length - 1), k = Math.min(Math.floor(u), suite.length - 2); return k < 0 ? suite[0][i] : mel(suite[k][i], suite[k + 1][i], u - k); };
    const p = { ...racine }, trace = [{ ...p }];
    for (let i = 0; i < suite.length * FINESSE; i++) {
      const q = (i + 0.5) / FINESSE, da = lu(q, 1) * RAD / FINESSE, L = lu(q, 0) / FINESSE, a = p.lacet + da / 2;
      p.x += L * Math.cos(a); p.z -= L * Math.sin(a); p.lacet += da; trace.push({ ...p });      // avant = (cos a, -sin a) dans le plan (x, z)
    }
    return trace;
  }
  /** Racine après q pas. */
  function chemin(m, q) {
    const u = borne(q, 0, m.n) * FINESSE, i = Math.min(Math.floor(u), m.n * FINESSE - 1), a = m.trace[i], b = m.trace[i + 1], k = u - i;
    return { x: mel(a.x, b.x, k), z: mel(a.z, b.z, k), lacet: mel(a.lacet, b.lacet, k) };
  }
  const FINESSE = 24;                                       // points de tracé par pas
  const [CAP, DEMI_CAP] = Array.isArray(territoire.cap) ? territoire.cap : [0, territoire.cap];
  const ecartDeCap = a => { const e = a - CAP; return e - 360 * Math.round(e / 360); };       // degrés, de −180 à 180
  const poser = (g, p) => { const c = Math.cos(g.lacet), sn = Math.sin(g.lacet); return [g.x + p[0] * c + p[2] * sn, p[1], g.z - p[0] * sn + p[2] * c]; };
  const ramener = (g, w) => { const c = Math.cos(g.lacet), sn = Math.sin(g.lacet), x = w[0] - g.x, z = w[2] - g.z; return [x * c - z * sn, w[1], x * sn + z * c]; };

  /** Hauteur (mm) à donner au pied pour que ses doigts pendants ou refermés, ou son pouce s'il les relève, ne touchent pas la pierre. */
  const garde = (tangage, flexion) => { const a = -tangage * RAD; return Math.max(21 * Math.sin(Math.abs(a)), 16 * Math.sin(a + 0.8 * flexion) + 22 * Math.sin(a + 2 * flexion)); };
  /** Nombre de pas faits à la date t. */
  function avance({ duree, marche: { n, rampe: R, vitesse: v } }, t) {
    const D = duree - 20, u = borne(t, 0, D); return u < R ? v * u * u / (2 * R) : u > D - R ? n - v * (D - u) ** 2 / (2 * R) : v * (u - R / 2);
  }
  /** Il s'arrête dès que ses deux pieds le permettent : le pied en l'air se pose, l'autre le rejoint. */
  function ecourter(g) {
    const m = g.marche, n = Math.ceil(avance(g, T - g.t0) + 1.44) + 1; if (n >= m.n) return;
    m.n = n; g.duree = n / m.vitesse + m.rampe + 20;
  }
  function marche(g, t, plus) {
    const m = g.marche, q = avance(g, t);
    const ici = chemin(m, q);
    Object.assign(racine, ici);
    for (const [nom, sg] of [['piedD', 1], ['piedG', -1]]) {
      const premier = sg === m.pied, p0 = reperes[nom];
      const appuis = [0]; for (let c = premier ? 1 : 2; c < m.n; c += 2) appuis.push(c); appuis.push(m.n);
      let av = 0, ap = 0, vol = 0, ample = 1;
      for (let i = 1; i < appuis.length; i++) {
        const cloture = i === appuis.length - 1 && (m.n % 2 === 1) !== premier;      // dernier pas : l'autre pied vient se ranger
        const leve = i === 1 && premier ? 0.02 : appuis[i - 1] + 0.56, pose_ = cloture ? m.n - 0.02 : appuis[i] - 0.56;
        if (q >= pose_) av = ap = appuis[i];
        else if (q > leve) { av = appuis[i - 1]; ap = appuis[i]; vol = (q - leve) / (pose_ - leve); ample = Math.min(1, (pose_ - leve) / m.vitesse / 215); break; } else break;     // un demi-pas, au départ ou à l'arrêt, se lève moins haut
      }
      const k = COURBES.mj(vol ** 1.45), W0 = poser(chemin(m, av), p0), W1 = poser(chemin(m, ap), p0);
      const w = ramener(ici, [mel(W0[0], W1[0], k), p0[1], mel(W0[2], W1[2], k)]), h = Math.sin(Math.PI * vol);
      plus(`${nom}.x`, w[0] - p0[0]); plus(`${nom}.z`, w[2] - p0[2]); 
      plus(`${nom}.lacet`, (mel(chemin(m, av).lacet, chemin(m, ap).lacet, k) - ici.lacet) / RAD);
      if (!vol) continue;
      const arche = x => Math.sin(Math.PI * borne(x)) ** 2;     // départ et arrivée à vitesse nulle : le pied se décolle sans à-coup
      const plie = ample ** 2.4, tangage = plie * (21 * arche(vol * 2 - 0.9) + 9 * arche((vol - 0.03) / 0.65)), flexion = plie * 0.66 * arche((vol - 0.02) / 0.8);   // le pied traîne, doigts en faisceau à demi refermés, qui se rouvrent en passant sous le corps et se relèvent avant la pose
      const haut = 22.5 * ample * COURBES.mj(vol / 0.36) * (1 - COURBES.mj((vol - 0.44) / 0.56));                       // il rase la pierre : plus haut, la cheville passerait le genou et la patte disparaîtrait dans le ventre
      plus(`${nom}.tangage`, tangage); plus(`${nom}.flexion`, flexion); plus(`${nom}.y`, haut);
      plus('corps.roulis', -2.4 * sg * h); plus('corps.z', -2.6 * sg * h);                     // le poids passe sur l'autre patte
    }
    const elan = COURBES.mj(borne(t / 320)) * COURBES.mj(borne((g.duree - 20 - t) / 320));       // il se penche en partant, se redresse en s'arrêtant
    plus('corps.y', -1.8 * (1 - Math.cos(TAU * q)) * elan); plus('corps.tangage', -m.penche * elan);
    plus('queue.lacet', 3 * Math.sin(Math.PI * q));
    // Hochement : tête fixe dans le monde 53 % du pas, poussée de 47 % centrée sur le double appui (q = k + 0,5).
    const k = Math.floor(q + 0.5 - 1e-9), f = q - (k - 0.5), h = k - 1 + COURBES.doux((f + 0.235) / 0.47) + COURBES.doux((f - 0.765) / 0.47);
    return borne(h, 0, m.n);                                // position de la tête, en nombre de pas
  }

  /** Où aller : un endroit libre du muret, rejoint en courbe. Il évite les objets, ne quitte pas la pierre et ne tourne pas le dos. Rend la suite des pas [mm, degrés]. */
  function itineraire() {
    const { axe: [ax, az], long, large, evite = [] } = territoire;
    const debord = ({ x, z }) => {                           // mm hors du territoire ou trop près d'un objet
      const l = x * ax + z * az, t = x * az - z * ax; let d = Math.max(0, Math.abs(l) - long, Math.abs(t) - large);
      for (const [ox, oz, rayon] of evite) d = Math.max(d, rayon - Math.hypot(x - ox, z - oz)); return d;
    }, ici = debord(racine);
    const gene = suite => {                                 // 0 : le trajet est libre de bout en bout, ou ramène l'oiseau dans son territoire
      const P = tracer(suite), f = P.at(-1); let g = Math.max(0, Math.abs(ecartDeCap(f.lacet / RAD)) - DEMI_CAP) + debord(f);
      for (let i = FINESSE / 2; i < P.length; i += FINESSE / 2) g += Math.max(0, debord(P[i]) - ici - 12);
      return g;
    };
    let meilleur = null;
    for (let k = 0; k < 60; k++) {
      const l = entre(-long, long), t = entre(-large, large), but = [l * ax + t * az, l * az - t * ax], D = Math.hypot(but[0] - racine.x, but[1] - racine.z);
      if (D < 95 || D > 330) continue;
      let { x, z } = racine, a = racine.lacet / RAD; const suite = [];
      while (suite.length < 12) {                            // il s'oriente d'abord sur place, puis allonge le pas
        const dx = but[0] - x, dz = but[1] - z, d = Math.hypot(dx, dz); if (d < 34) break;
        const e = ecartDeCap(Math.atan2(-dz, dx) / RAD) - ecartDeCap(a), tour = borne(e, -36, 36) + 2.5 * normale();        // toujours par l'avant : jamais dos au photographe
        const L = Math.min(d, entre(54, 64)) * (1 - borne((Math.abs(e) - 12) / 50));
        suite.push([L, tour]); a += tour; x += L * Math.cos((a - tour / 2) * RAD); z -= L * Math.sin((a - tour / 2) * RAD);
      }
      if (suite.length < 2 || suite.length > 11) continue;
      for (let i = 0; i < 2 && Math.abs(ecartDeCap(a)) > 60 && r() < 0.75; i++) { const tour = -Math.sign(ecartDeCap(a)) * entre(20, 34); suite.push([0, tour]); a += tour; }   // arrivé, il se tourne un peu vers qui le regarde
      const g = gene(suite); if (!meilleur || g < meilleur.g) meilleur = { suite, g }; if (!g) break;
    }
    if (meilleur && meilleur.g < 8) return meilleur.suite;
    const sens = ecartDeCap(racine.lacet / RAD) > 0 ? -1 : 1;                                     // nulle part où aller : il se tourne seulement
    return Array.from({ length: 2 + Math.floor(r() * 2) }, () => [0, sens * entre(20, 32)]);
  }

  // ── Oisiveté : machine à états ──
  // duree = [médiane s, sigma log, min, max] ; suite = probabilités de l'état suivant.
  const ETATS = {
    veille:   { humeur: 'calme', duree: [9, 0.55, 3.5, 32], suite: { alerte: 0.27, toilette: 0.14, repos: 0.15, confort: 0.2, chant: 0.1, promenade: 0.2 } },
    alerte:   { humeur: 'alerte', duree: [4.6, 0.45, 2, 12], suite: { veille: 0.66, promenade: 0.24, confort: 0.1 } },
    repos:    { humeur: 'repos', duree: [24, 0.5, 9, 75], suite: { veille: 0.5, confort: 0.32, toilette: 0.18 } },
    toilette: { humeur: 'calme', suite: { veille: 0.5, confort: 0.42, repos: 0.08 } },
    confort:  { humeur: 'calme', suite: { veille: 0.78, toilette: 0.14, repos: 0.08 } },
    chant:    { humeur: 'calme', suite: { veille: 0.75, alerte: 0.25 } },
    promenade:{ humeur: 'marche', suite: { veille: 0.7, alerte: 0.3 } },
  };
  const REPOS_MIN = { ebrouement: 40e3, etirerAilePatte: 80e3, etirerAiles: 110e3, bailler: 120e3, chanter: 35e3, secousse: 5e3 };
  const libre = nom => T - (repos[nom] ?? -1e9) > (REPOS_MIN[nom] ?? 0) / rythme;
  const machine = { etat, fin: 0, precedent: null, file: 0, lancee: false };

  // Posture initiale : déjà installée, pour que la première image soit juste.
  humeur = HUMEURS[ETATS[etat].humeur];
  Object.assign(fond.corps, humeur.corps); Object.assign(fond.tete, humeur.tete); fond.plumesCou = humeur.plumesCou; fond.plumesCorps = humeur.plumesCorps;
  Object.assign(regard.actuel, corpsVersMonde(fond.corps, fond.tete, reperes)); regard.vers = { ...regard.actuel };

  /** Flanc (±1) tourné vers qui le regarde. */
  const flanc = () => coteVu?.() ?? (ecartDeCap(racine.lacet / RAD) < 0 ? -1 : 1);
  /** Un pigeon a un côté préféré du moment ; il en change moins volontiers quand c'est celui qui se voit. */
  const coteSuivant = cote => (r() < (cote === flanc() ? 0.12 : 0.65) ? -cote : cote);
  function entrer(nom) {
    const pas = gestes.find(g => g.marche);
    if (nom === 'promenade' && pas) { ecourter(pas); pas.enchaine = undefined; pas.encore = true; return; }      // il finit d'abord le pas commencé, puis repart
    machine.precedent = machine.etat; machine.etat = nom; humeur = HUMEURS[ETATS[nom].humeur];
    machine.somme = undefined;
    const d = ETATS[nom].duree; machine.fin = d ? T + 1000 * logn(d) / rythme : Infinity;
    const cote = coteSuivant(dernierCote);
    if (nom === 'toilette') { machine.file = 2 + Math.floor(r() * 4); machine.zone = undefined; machine.cote = cote; machine.pause = 0; }
    if (nom === 'chant') lancer('chanter', 1, { appels: 2 + Math.floor(r() * 3) });
    if (nom === 'promenade') { const g = lancer('marcher', r() < 0.5 ? 1 : -1, { suite: itineraire() }); saccader(ciblePour(9 * normale(), 0, 0, 0, humeur)); if (r() < 0.45) g.enchaine = [[g.duree - 20, 'picorer', 1, { coups: 1 + Math.floor(r() * 4) }]]; }   // il lève la tête et regarde où il va ; arrivé, il goûte souvent la pierre
    if (nom === 'confort') {
      const apresSoin = machine.precedent === 'toilette' || machine.precedent === 'repos';
      const c = { ebrouement: apresSoin ? 4 : 1.2, etirerAilePatte: machine.precedent === 'repos' ? 3 : 0.8, etirerAiles: machine.precedent === 'repos' ? 0.8 : 0.2, bailler: machine.precedent === 'repos' ? 1 : 0.2, remuerQueue: 1, reajusterAile: 1.4 };
      for (const k in c) if (!libre(k)) delete c[k];
      lancer(choisir(c), cote);
    }
    surEvenement('etat', { nom });
  }
  function suivant() {
    const p = { ...ETATS[machine.etat].suite };
    for (const k of sans) delete p[k];
    if (!libre('chanter')) delete p.chant;
    entrer(Object.keys(p).length ? choisir(p) : 'veille');
  }

  function penser(ms) {
    if (!automatique) { if (machine.etat === 'alerte' && T >= machine.fin && !occupe()) entrer('veille'); return; }      // surpris, il se rassure de lui-même
    if (!machine.lancee) { machine.lancee = true; entrer(machine.etat); }
    const chance = secondes => r() < 1 - Math.exp(-ms * rythme / (1000 * secondes));   // événement survenant en moyenne toutes les n secondes
    if (machine.etat === 'toilette') {                      // contacts de 1–5 s séparés par des coups d'œil de 0,3–2 s
      if (occupe() || T < machine.pause) return;
      if (machine.file-- <= 0) return suivant();
      machine.cote = coteSuivant(machine.cote);
      const cache = machine.cote !== flanc();               // de ce côté-là, sa tête disparaîtrait derrière le corps : il n'y soigne que l'avant
      const g = lancer('lisser', machine.cote, { zone: cache ? (r() < 0.65 ? 'poitrine' : 'jabot') : r() < 0.6 ? machine.zone : undefined }); machine.zone = g.zone;
      machine.pause = T + g.duree + 1000 * logn([0.75, 0.55, 0.3, 2.4]);
      if (r() < 0.2) g.enchaine = [[g.duree - 40, 'remuerQueue', 1]];
      return;
    }
    if (occupe() || (machine.fin === Infinity && gestes.length)) return;
    if (T >= machine.fin) return suivant();
    if (machine.fin === Infinity) return suivant();
    if (libre('secousse') && chance(machine.etat === 'alerte' ? 7 : 22)) lancer('secousse', r() < 0.5 ? 1 : -1);
    else if (machine.etat !== 'alerte' && chance(38)) lancer(r() < 0.5 ? 'reajusterAile' : 'remuerQueue', r() < 0.5 ? 1 : -1);
  }

  // ── Posture de fond et transferts d'appui ──
  function posture(dt) {
    const vif = T < alarme && T > alarme - 430, k = 1 - Math.exp(-dt / (vif ? 110 : 420));
    if (T > poids.prochain && !occupe()) {                  // changement de jambe d'appui, toutes les 7 à 40 s
      poids.de = { ...poids.vers }; poids.t0 = T; poids.duree = entre(380, 720);
      const sg = r() < 0.7 ? -Math.sign(poids.vers.z || 1) : Math.sign(poids.vers.z || 1);
      poids.vers = { ...vide(), x: 1.5 * normale(), y: -Math.abs(1.2 * normale()), z: sg * entre(2, 6), roulis: -sg * entre(0.6, 2.4), lacet: 1.6 * normale(), tangage: 1.3 * normale() };
      poids.prochain = T + 1000 * logn([16, 0.5, 7, 40]);
    }
    const u = COURBES.mj((T - poids.t0) / poids.duree);
    for (const c of CLES) {
      fond.corps[c] += ((humeur.corps[c] || 0) - fond.corps[c]) * k;
      fond.tete[c] += ((humeur.tete[c] || 0) - fond.tete[c]) * k;
    }
    fond.appui = Object.fromEntries(CLES.map(c => [c, mel(poids.de[c], poids.vers[c], u)]));
    fond.plumesCou += (humeur.plumesCou - fond.plumesCou) * (1 - Math.exp(-dt / (vif ? 130 : 900))); fond.plumesCorps += (humeur.plumesCorps - fond.plumesCorps) * (1 - Math.exp(-dt / (vif ? 130 : 1200)));
  }
  const corpsActuel = (f = fond) => Object.fromEntries(CLES.map(c => [c, (f.corps[c] || 0) + (fond.appui?.[c] || 0)]));

  // ── Sollicitations extérieures ──
  /** Attire le regard : azimut (° ; + = gauche) relatif au corps. Un objet LOINTAIN est regardé d'un œil (fovéa à 70–75°), un objet PROCHE des deux. */
  function regarder(azimut, { proche = false, bas = 0, delai = 0.22, duree = 3 } = {}) {
    const psi = proche ? borne(azimut, -85, 85) : borne(azimut + (azimut >= 0 ? -70 : 70), -85, 85);
    regard.impose = { psi, tan: -bas, rou: 0, fin: T + 1000 * (delai + duree) };
    regard.prochaine = T + delai * 1000;
  }
  /** Bruit ou geste brusque du visiteur : sursaut, puis état d'alerte. Les gestes en cours sont abandonnés, la marche s'arrête au pas suivant. */
  function surprendre(azimut = 0) {
    if (gestes.some(g => g.nom === 'sursaut')) return;
    abandonner(); lancer('sursaut'); entrer('alerte'); alarme = T + 500; regarder(azimut, { delai: 0.09, duree: 2 });
  }
  /** Referme en 160 ms les gestes interrompus : chaque piste, et la secousse avec, rejoint zéro depuis sa valeur du moment ; l'œil se rouvre, les battements prévus n'ont plus lieu. */
  function abandonner() {
    clignements = clignements.filter(c => c.t0 <= T).map(c => ({ ...c, tenue: Math.min(c.tenue, Math.max(0, T - c.t0 - 40)) }));
    for (const g of gestes) {
      if (g.marche) { ecourter(g); g.enchaine = undefined; g.encore = false; continue; }
      const t = T - g.t0;
      g.pistes = Object.fromEntries(Object.entries(g.pistes).map(([k, p]) => {                 // rien ne s'arrête net : chaque piste part de son élan
        const v = lire(p, t), elan = (v - lire(p, t - 8)) / 8;
        if (k.startsWith('tete.') && g.pistes.prise) return [k, [[t, v], [t + 110, v + elan * 110 / 3, 'vif']]];
        return [k, Array.from({ length: 17 }, (_, i) => { const u = i / 16; return [t + 160 * u, (1 - u) ** 2 * (v * (1 + 2 * u) + elan * 160 * u), 'lin']; })];
      }));
      if (g.vibration) g.vibration = { ...g.vibration, enveloppe: [[t, lire(g.vibration.enveloppe, t)], [t + 160, 0]] };      // la secousse s'amortit, elle ne s'arrête pas net
      g.duree = t + 170; g.son = undefined; g.enchaine = undefined; g.majeur = false; g.fige = undefined;
    }
  }

  // ── Mise à jour ──
  const PAIRES = ['aile', 'pied'];
  function maj(dt, pose) {                                  // dt en secondes
    const ms = Math.min(dt, 0.1) * 1000; T += ms;
    posture(ms); penser(ms);
    const o = {}, plus = (canal, v) => { o[canal] = (o[canal] ?? 0) + v; };                  // canaux additionnés
    const c = corpsActuel(); for (const k of CLES) o[`corps.${k}`] = c[k];
    o.gonflementCou = fond.plumesCou; o.gonflementCorps = fond.plumesCorps;

    // Gestes
    const teteGestes = []; let hochement = null;
    for (const g of [...gestes]) {
      const t = T - g.t0, sg = g.cote, local = {};
      for (const canal in g.pistes) local[canal] = lire(g.pistes[canal], t);
      if (g.vibration) { const e = lire(g.vibration.enveloppe, t), w = TAU * g.vibration.f * t / 1000; if (e > 0) for (const k in g.vibration.canaux) { const [A, ph] = g.vibration.canaux[k]; local[k] = (local[k] || 0) + A * e * Math.sin(w + ph * RAD); } }
      if (g.marche) hochement = { g, h: marche(g, t, plus) };
      if (g.tete === 'monde') for (const k of CLES) plus(`corps.${k}`, (ASSISE[k] - fond.corps[k]) * local.prise);
      const tete = vide();
      for (let canal in local) {
        const v = local[canal], [objet, champ] = canal.split('.');
        const miroir = champ === 'z' || ((champ === 'lacet' || champ === 'roulis') && !objet.startsWith('aile')) ? sg : 1;   // l'aile est déjà symétrique dans le squelette
        if (objet === 'tete') { tete[champ] = v * miroir; continue; }
        if (canal === 'prise') continue;
        if (sg < 0 && PAIRES.some(p => objet.startsWith(p))) canal = canal.replace(/([DG])\./, (_, x) => (x === 'D' ? 'G.' : 'D.'));
        if (canal.startsWith('gonflement') || canal === 'jabot') o[canal] = Math.max(o[canal] ?? 0, v); else plus(canal, v * miroir);
      }
      if (g.tete) teteGestes.push({ mode: g.tete, tete, prise: g.pistes.prise ? local.prise : 1 });
      for (const [i, [quand, type, appels = 1]] of (g.son || []).entries()) if (t >= quand && !g.faits.has(`son${i}`)) { g.faits.add(`son${i}`); surEvenement('son', { type, appels }); }
      for (const [i, [quand, nom, cote, options]] of (g.enchaine || []).entries()) if (t >= quand && !g.faits.has(i)) { g.faits.add(i); lancer(nom, cote * sg, options, g.duree - quand > 100); }
      if (t >= g.duree) {
        gestes.splice(gestes.indexOf(g), 1);
        if (g.marche) { Object.assign(racine, chemin(g.marche, g.marche.n)); hochement = null; regard.prochaine = T + entre(120, 400); if (g.encore) entrer('promenade'); }
      }
    }

    for (const f of ['piedD', 'piedG']) o[`${f}.y`] = Math.max(o[`${f}.y`] ?? 0, garde(o[`${f}.tangage`] ?? 0, o[`${f}.flexion`] ?? 0));      // aucun geste n'enfonce les doigts dans la pierre

    // Regard
    const corps = Object.fromEntries(CLES.map(k => [k, o[`corps.${k}`] ?? 0]));
    const prise = Math.max(0, ...teteGestes.filter(g => g.mode !== 'relatif').map(g => g.prise));
    const fige = gestes.some(g => g.fige === true || (g.fige && T - g.t0 < g.fige[1]));      // le regard attend la fin des gestes de tête
    if (T >= regard.prochaine && !hochement) { if (prise > 0.05 || fige) regard.prochaine = T + 60; else nouveauRegard(); }
    const u = COURBES.mj((T - regard.t0) / regard.duree);
    for (const k of CLES) regard.actuel[k] = mel(regard.de[k], regard.vers[k], u);
    if (!hochement && !fige && prise < 0.05 && T - regard.t0 > regard.duree + 160) {             // le corps s'est éloigné : la tête se recale d'un coup, jamais en glissant
      const v = ciblePour(regard.vers.lacet - fond.corps.lacet, 0, 0);
      if (Math.hypot(v.x - regard.vers.x, v.y - regard.vers.y, v.z - regard.vers.z) > 13) { saccader({ ...regard.vers, x: v.x, y: v.y, z: v.z }); regard.prochaine = Math.max(regard.prochaine, T + 350); }
    }
    let tete = { ...regard.actuel };
    if (hochement) {                                        // la tête avance par bonds, en repère monde, puis on revient au repère de la racine
      const { g: { marche: m }, h } = hochement, W = poser(chemin(m, h), [reperes.atlas[0] + tete.x, 0, reperes.atlas[2] + tete.z]), w = ramener(racine, W);
      tete.x = w[0] - reperes.atlas[0]; tete.z = w[2] - reperes.atlas[2]; tete.lacet += (chemin(m, h).lacet - racine.lacet) / RAD;
    }
    for (const g of teteGestes) if (g.mode === 'relatif') for (const k of CLES) tete[k] += g.tete[k] * g.prise;
    if (prise > 0) {                                        // les orientations se mêlent dans le repère du corps : en monde, une tête qui pique à la verticale ferait sauter les angles
      const o = mondeVersCorps(corps, tete);
      for (const g of teteGestes) if (g.mode !== 'relatif') {
        const m = g.mode === 'corps' ? corpsVersMonde(corps, g.tete, reperes) : g.tete, a = g.mode === 'corps' ? g.tete : mondeVersCorps(corps, g.tete);
        for (const k of CLES) if (k in o) o[k] = mel(o[k], a[k], g.prise); else tete[k] = mel(tete[k], m[k], g.prise);
      }
      const { lacet, tangage, roulis } = corpsVersMonde(corps, { ...tete, ...o }, reperes); Object.assign(tete, { lacet, tangage, roulis });
    }

    // Cou rentré : l'avant de l'aile se serre contre le corps et passe SOUS les plumes du cou, au lieu de les percer.
    // Suivi avec 180 ms de retard, sinon l'aile battrait à chaque hochement de la marche.
    const rc = appliquer(matrice(corps.lacet, corps.tangage, corps.roulis), [0, 1, 2].map(i => reperes.racineCou[i] - reperes.bassin[i]));
    const cou = Math.hypot(...['x', 'y', 'z'].map((k, i) => reperes.atlas[i] + tete[k] - reperes.bassin[i] - corps[k] - rc[i])) / longueurCou;
    const vise = borne((1 - cou) / 0.22, 0, 1.7); serre ??= vise; serre = mel(serre, vise, 1 - Math.exp(-ms / 180));
    for (const a of ['aileD', 'aileG']) { plus(`${a}.ecart`, -2.4 * Math.min(serre, 1.25)); plus(`${a}.roulis`, -2.2 * serre * serre); }

    // Clignements spontanés et somnolence
    if (T > prochainClignement) {
      if (prise < 0.05) { if (r() < 0.4) cligner(entre(0, 40), entre(0.4, 0.75)); else cligner(); }                  // quatre sur dix ne couvrent pas tout l'œil
      prochainClignement = T + 1000 * borne(-Math.log(1 - r()) * 60 / humeur.clign, 0.4, 14);
    }
    const yeux = { nictitante: o.nictitante ?? 0, paupiere: o.paupiere ?? 0 };
    paupieres(yeux);
    let ferme = 0;                                          // au repos, les yeux se ferment lentement 1 à 2 s par moments
    if (humeur === HUMEURS.repos) {
      machine.somme ??= T + 1000 * entre(4, 9);
      const t = T - machine.somme;
      if (t > 0) ferme = lire([[0, 0], [260, 0.85], [1500, 0.95], [1950, 0]], t);
      if (t > 2000) machine.somme = T + 1000 * logn([6, 0.6, 2, 20]);
    }
    somnolence += borne(ferme - somnolence, -ms / 140, ms / 140);                              // un réveil brusque rouvre l'œil en 140 ms, pas en une image
    yeux.paupiere = Math.max(yeux.paupiere, somnolence); yeux.nictitante = Math.max(yeux.nictitante, somnolence * 0.6);

    // Souffle : cycle asymétrique, un peu irrégulier
    phase += (ms / 1000) * fSouffle;
    if (phase >= 1) { phase -= 1; fSouffle = humeur.souffle * entre(0.9, 1.12); }
    const souffle = phase < 0.45 ? -1 + 2 * COURBES.mj(phase / 0.45) : 1 - 2 * COURBES.mj((phase - 0.45) / 0.55);
    plus('queue.tangage', -0.55 * souffle);                 // la queue s'abaisse à l'inspiration

    // Queue : ressort latéral entraîné par le corps (5 Hz, peu amorti)
    const vz = corpsAvant ? (corps.lacet + 0.8 * corps.roulis - corpsAvant) / (ms || 1) * 1000 : 0; corpsAvant = corps.lacet + 0.8 * corps.roulis;
    const h = Math.min(ms, 33) / 1000, w0 = TAU * 5;
    queue.v += (-w0 * w0 * queue.a - 2 * 0.3 * w0 * queue.v - 9 * vz) * h; queue.a = borne(queue.a + queue.v * h, -12, 12);
    plus('queue.lacet', queue.a);

    return ecrire(pose, o, tete, yeux, souffle);
  }

  function ecrire(p, o, tete, yeux, souffle) {
    const v = canal => o[canal] ?? 0;
    for (const k of ['x', 'y', 'z']) { p.corps[k] = v(`corps.${k}`); p.tete[k] = tete[k]; }
    for (const k of ['lacet', 'tangage', 'roulis']) { p.corps[k] = v(`corps.${k}`) * RAD; p.tete[k] = tete[k] * RAD; }
    p.queue.tangage = v('queue.tangage') * RAD; p.queue.lacet = v('queue.lacet') * RAD; p.queue.eventail = borne(v('queue.eventail'));
    for (const a of ['aileD', 'aileG']) { for (const k of ['tangage', 'lacet', 'roulis', 'leve']) p[a][k] = v(`${a}.${k}`) * RAD; for (const k of ['ecart', 'x', 'y', 'ouverture']) p[a][k] = v(`${a}.${k}`); }
    for (const f of ['piedD', 'piedG']) { for (const k of ['x', 'y', 'z', 'flexion']) p[f][k] = v(`${f}.${k}`); for (const k of ['tangage', 'lacet']) p[f][k] = v(`${f}.${k}`) * RAD; }
    for (const k of ['jabot', 'gonflementCou', 'gonflementCorps']) p[k] = borne(v(k));
    p.bec = borne(v('bec'), 0, 2);                          // au-delà de 1 : le bâillement
    p.souffle = souffle; p.paupiereD = p.paupiereG = borne(yeux.paupiere); p.nictitanteD = p.nictitanteG = borne(yeux.nictitante);
    if (!racineDansPose) return p;
    for (const [cle, pivot] of [['corps', 'bassin'], ['tete', 'atlas'], ['piedD', 'piedD'], ['piedG', 'piedG']]) {
      const q = p[cle], R = reperes[pivot], w = poser(racine, [R[0] + q.x, 0, R[2] + q.z]);
      q.x = w[0] - R[0]; q.z = w[2] - R[2]; q.lacet += racine.lacet;
      if (sol && cle.startsWith('pied')) q.y += sol(w[0], w[2]);
    }
    return p;
  }

  return {
    maj, racine, ETATS,
    /** Où il sera une fois arrêté. */
    get arrivee() { const m = gestes.findLast(g => g.marche)?.marche; return m ? chemin(m, m.n) : racine; },
    get etat() { return machine.etat; }, get automatique() { return automatique; }, set automatique(v) { automatique = v; }, get temps() { return T / 1000; }, get gestes() { return gestes.map(g => g.nom); }, get occupe() { return occupe(); },
    /** Lance un geste : clé de GESTES (sauf 'salut', qui est un cycle de 'parader'), 'lisser', 'picorer', 'chanter', 'parader' ou 'marcher' (une promenade, à moins de donner les pas). Un grand geste interrompt celui en cours ; s'il marchait, il s'arrête d'abord. */
    declencher(nom, cote = 1, options) {
      if (GESTES[nom]?.duree < 1000) return lancer(nom, cote, options);
      abandonner(); if (nom === 'marcher' && !options) return entrer('promenade');
      const pas = gestes.find(g => g.marche); if (!pas) return lancer(nom, cote, options);
      pas.enchaine = [[pas.duree - 20, nom, cote * pas.cote, options]]; return pas;
    },
    entrer, regarder, surprendre,
  };
}

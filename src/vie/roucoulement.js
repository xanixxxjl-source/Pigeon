// Roucoulement du pigeon biset (Columba livia), synthèse additive WebAudio : aucun échantillon importé.
// Les courbes (fondamentale, enveloppe, harmoniques) suivent des mesures faites sur des enregistrements
// libres de Wikimedia Commons.
//
//   import { roucouler } from './roucoulement.js';
//   const ctx = new AudioContext();                       // à créer ou reprendre après un geste de l'utilisateur
//   const chant = roucouler(ctx, ctx.destination);        // une phrase complète, tout de suite
//   gorge = chant.amplitude(ctx.currentTime);             // 0–1, à lire à chaque image pour animer le cou
//
// Le pigeon roucoule BEC FERMÉ : ne pas ouvrir le bec pendant l'appel, c'est le cou qui bouge.

const PAS = 0.004;                                         // s, pas des courbes d'automation
const LN2 = Math.LN2;

// Trois appels :
//   'trille' (défaut) appel d'annonce « roo-c'too-coo », oiseau posé ; phrase de 3 appels qui s'enfle, environ 3,2 s ;
//   'salut'           appel de parade, à caler sur la remontée du corps après la révérence ;
//   'nid'             « aoo » grave et répété, oiseau posé au calme.

/** Période d'un appel à l'autre (s) et nombre d'appels d'une phrase. */
export const PERIODE = { trille: 1.10, salut: 2.57, nid: 0.95 };
const REPETITIONS = { trille: 3, salut: 1, nid: 5 };

// Niveau de l'harmonique 2 par rapport à la fondamentale (dB) selon la fondamentale (Hz). Le jabot gonflé
// favorise la région de 400 Hz : sous 230 Hz environ, c'est l'harmonique 2 que l'on entend.
const H2_DB = [[160, 11], [172, 11], [186, 5], [202, 7], [217, 7], [226, 1.5], [234, -4], [240, -8], [248, -18], [256, -23], [300, -26], [450, -28]];

// ---------------------------------------------------------------------------------------------- outils

/** Générateur pseudo-aléatoire déterministe (mulberry32). */
function hasard(graine) {
  let a = graine >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Interpolation linéaire dans une table [[x, y], …] triée, bornée aux extrémités. */
function interpole(table, x) {
  if (x <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    const [x1, y1] = table[i];
    if (x <= x1) { const [x0, y0] = table[i - 1]; return y0 + (y1 - y0) * (x - x0) / (x1 - x0); }
  }
  return table[table.length - 1][1];
}

/** Bosse asymétrique : 1 au sommet, 1/2 à -montee et à +descente (mêmes unités que dt). */
const bosse = (dt, montee, descente) => Math.exp(-LN2 * (dt / (dt < 0 ? montee : descente)) ** 2);
const sigmoide = x => 1 / (1 + Math.exp(-x));
const gain = dB => 10 ** (dB / 20);

/** Bruit lent (interpolation cosinus de valeurs aléatoires -1…1), pour les micro-variations. */
function bruitLent(r, periode) {
  const v = Array.from({ length: 512 }, () => r() * 2 - 1);
  return t => {
    const x = t / periode, i = Math.floor(x), u = (1 - Math.cos(Math.PI * (x - i))) / 2;
    return v[i & 511] * (1 - u) + v[(i + 1) & 511] * u;
  };
}

/** Somme douce de bosses (norme 4 : pas d'arête entre deux impulsions). */
const enveloppe = (pics, t) => pics.reduce((s, p) => s + (p.a * bosse(t - p.t, p.m, p.d)) ** 4, 0) ** 0.25;

// ------------------------------------------------------------------------- gabarits (temps en millisecondes)

// « roo-c'too-coo » : pré-note, trille de 4 à 6 impulsions qui ralentit, puis note glissée 440 -> 217 Hz et rebond.
function trille(r) {
  const v = (a, b) => a + (b - a) * r();
  const n = 4 + Math.floor(r() * 2.5);
  const pics = [{ t: 60, a: v(0.38, 0.52), m: 12, d: 14 }], chocs = [];
  const fPre = v(350, 372), T = [], bas = [];
  let t = 60 + v(128, 150);
  for (let i = 0; i < n; i++) {
    const k = i / (n - 1);
    T.push(t); bas.push(i === 0 ? v(330, 392) : 294 + 16 * k + v(-4, 4));  // la première impulsion est plus aiguë
    const a = Math.min(1, 0.5 + 0.95 * k - 0.45 * k * k) * v(0.94, 1);
    pics.push({ t, a, m: 7, d: 7.5 }, { t: t + 21, a: a * v(0.38, 0.54), m: 7, d: 9 });   // chaque impulsion a un petit rebond à +21 ms
    chocs.push({ t, a, m: 7, d: 9 });
    t += (43 + 33 * k) * v(0.94, 1.06);
  }
  const g = T[n - 1] + v(118, 172);                        // sommet de la note glissée
  const plateau = v(213, 221), rb = g + v(142, 156);       // plateau grave, puis rebond
  pics.push({ t: g, a: v(0.88, 0.96), m: 15, d: 19 }, { t: g + 80, a: v(0.46, 0.58), m: 30, d: 28 },
    { t: rb, a: v(0.6, 0.74), m: 10, d: 13 }, { t: rb + 58, a: v(0.2, 0.46), m: 12, d: 16 });
  const reprise = rb + v(118, 142), aReprise = v(0.2, 0.42), fin = rb + 250;   // bouffée d'air qui suit la note
  const f0 = x => {
    if (x < T[0] - 45) return fPre + 10 * (60 - x) / 60;
    if (x < g - 34) {                                      // chaque impulsion est un creux de fréquence d'environ 70 Hz
      let f = 372;
      for (let i = 0; i < n; i++) f = Math.min(f, 372 - (372 - bas[i]) * bosse(x - T[i] - 5, 13, 16));
      return f;
    }
    const glisse = plateau + 225 * Math.exp(-((Math.max(0, x - g + 18) / 18) ** 1.3));
    return glisse + 168 * sigmoide((x - rb) / 6);
  };
  chocs.push({ t: g - 6, a: 0.7, m: 8, d: 9 }, { t: rb, a: 0.5, m: 7, d: 8 });
  const bruits = [
    { f: 1020, Q: 2.6, dB: -13, env: x => enveloppe(chocs, x) },                // grain des impulsions
    { f: 430, Q: 1.1, dB: -15, env: x => enveloppe(pics, x) },                  // souffle grave
    { f: 560, Q: 1.8, dB: -3, env: x => aReprise * bosse(x - reprise, 24, 34) }, // bouffée d'air
  ];
  return { fin, pics, f0, h3: () => -23, bruits, reperes: { prenote: 60, impulsions: T, glissade: g, rebond: rb, reprise } };
}

// Appel du salut (parade) : une impulsion isolée, puis un trille qui ACCÉLÈRE (intervalles 45 -> 20 ms) et se fond
// en une note tenue vers 380 Hz, qui retombe à 250 Hz.
function salut(r) {
  const v = (a, b) => a + (b - a) * r();
  const d = 40 + v(88, 118), e = v(0.84, 1);               // e : étirement de la note (0,5 à 0,6 s)
  const corps = [[0, 0.58], [120, 0.66], [230, 0.74], [320, 0.95], [355, 1], [395, 0.9], [440, 0.56], [500, 0.36], [560, 0.14], [600, 0]];
  const pics = [{ t: 40, a: v(0.3, 0.46), m: 8, d: 10 }], T = [];
  for (let y = 0, i = 0; y < 430 * e; i++) {
    T.push(d + y);
    pics.push({ t: d + y, a: interpole(corps, y / e) * v(0.88, 1), m: 6.5, d: 7 });
    y += (19.5 + 26 * Math.exp(-((i / 3.2) ** 1.6))) * v(0.95, 1.05);
  }
  const env = x => interpole(corps, (x - d) / e) * sigmoide(((x - d) / e - 335) / 24) * 0.9;   // le crénelage s'efface en fin de note
  const f0 = x => interpole([[-40, 352], [-20, 370], [60, 380], [240, 384], [310, 375], [370, 354], [430, 326], [500, 288], [600, 246]], (x - d) / e);
  const bruits = [{ f: 430, Q: 0.9, dB: -20, env: x => enveloppe(pics, x) }, { f: 1000, Q: 1.9, dB: -27, env: x => enveloppe(pics, x) }];
  return { fin: d + 620 * e, pics, env, f0, h3: () => -32, bruits, reperes: { prenote: 40, impulsions: T, sommet: d + 355 * e, glissade: d + 370 * e } };
}

// « aoo » d'appel au nid : tenue à 200 Hz, arche jusqu'à 250 Hz, retour à 200 Hz ; l'harmonique 2 porte les deux bouts.
function nid(r) {
  const v = (a, b) => a + (b - a) * r();
  const L = v(500, 620), sommet = v(247, 256);
  const env = x => interpole([[0, 0], [28, 0.8], [62, 1], [98, 0.92], [135, 0.62], [L * 0.5, 0.6], [L * 0.78, 0.56], [L * 0.9, 0.86], [L - 26, 0.6], [L, 0]], x);
  const f0 = x => interpole([[0, 188], [40, 199], [98, 203], [132, 232], [L * 0.45, sommet - 2], [L * 0.62, sommet], [L * 0.8, 240], [L * 0.9, 208], [L, 194]], x);
  const bouts = x => env(x) * Math.max(bosse(x - 50, 40, 40), 0.35, bosse(x - L * 0.92, 25, 30));
  const bruits = [{ f: 430, Q: 0.9, dB: -22, env }, { f: 1080, Q: 1.7, dB: -26, env: bouts }];
  return { fin: L + 40, pics: [], env, f0, h3: x => (x < 105 ? -22 : -34), bruits, reperes: { note: 0, sommet: L * 0.58 } };
}

const GABARITS = { trille, salut, nid };

/**
 * Courbes d'un appel, sans WebAudio (utilisable aussi pour animer la gorge quand le son est coupé).
 * @returns {{pas:number, duree:number, f0:Float32Array, amp:Float32Array, h:Float32Array[], bruits:object[], reperes:object}}
 *   durées et repères en secondes ; h = gains des harmoniques 1, 2 et 3 ; bruits = bandes de bruit et leurs courbes.
 */
export function courbesAppel(type = 'trille', graine = 1, force = 1) {
  if (!GABARITS[type]) throw new Error(`Appel inconnu : ${type}`);
  const r = hasard(graine * 7919 + 17), g = GABARITS[type](r);
  const nf = bruitLent(r, 0.031), na = bruitLent(r, 0.027);
  const N = Math.ceil(g.fin / 1000 / PAS) + 1;
  const f0 = new Float32Array(N), amp = new Float32Array(N);
  const h = [new Float32Array(N), new Float32Array(N), new Float32Array(N)];
  const bruits = g.bruits.map(b => ({ f: b.f, Q: b.Q, courbe: new Float32Array(N) }));
  for (let i = 0; i < N; i++) {
    const s = i * PAS, x = s * 1000;
    const f = g.f0(x) * (1 + 0.006 * nf(s));
    const bords = force * Math.min(1, x / 8, Math.max(0, (g.fin - x) / 40));      // bords à zéro : aucun clic
    const e = Math.max(g.env ? g.env(x) : 0, enveloppe(g.pics, x)) * (1 + 0.05 * na(s)) * bords;
    const r2 = gain(interpole(H2_DB, f)), r3 = gain(g.h3(x));
    const a = e / Math.sqrt(1 + r2 * r2 + r3 * r3);
    f0[i] = f; amp[i] = e; h[0][i] = a; h[1][i] = a * r2; h[2][i] = a * r3;
    g.bruits.forEach((b, k) => { bruits[k].courbe[i] = b.env(x) * gain(b.dB) * bords; });
  }
  const reperes = {};
  for (const k in g.reperes) reperes[k] = Array.isArray(g.reperes[k]) ? g.reperes[k].map(q => q / 1000) : g.reperes[k] / 1000;
  return { pas: PAS, duree: (N - 1) * PAS, f0, amp, h, bruits, reperes };
}

// --------------------------------------------------------------------------------------------- WebAudio

const memoire = new WeakMap();                             // un seul tampon de bruit et une seule réverbération par contexte

function ressources(ctx) {
  let m = memoire.get(ctx);
  if (m) return m;
  const r = hasard(4242), n = Math.round(ctx.sampleRate * 1.3);
  const bruit = ctx.createBuffer(1, n, ctx.sampleRate), x = bruit.getChannelData(0);
  for (let i = 0; i < n; i++) x[i] = r() * 2 - 1;
  // Réponse d'une petite cour minérale : 0,45 s, de plus en plus sourde.
  const L = Math.round(ctx.sampleRate * 0.45), cour = ctx.createBuffer(2, L, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const y = cour.getChannelData(c);
    let bas = 0;
    for (let i = 0; i < L; i++) {
      const t = i / L;
      bas += ((r() * 2 - 1) - bas) * (0.5 - 0.42 * t);
      y[i] = t < 0.018 ? 0 : bas * Math.exp(-6.2 * t);
    }
  }
  m = { bruit, cour };
  memoire.set(ctx, m);
  return m;
}

/**
 * Planifie un roucoulement complet (une phrase de plusieurs appels).
 * @param {BaseAudioContext} audioCtx
 * @param {AudioNode} destination  nœud d'arrivée (audioCtx.destination, PannerNode, analyseur…)
 * @param {number} t0              date de début sur l'horloge du contexte (s) ; une date passée vaut « maintenant »
 * @param {object} [options]       type 'trille' | 'salut' | 'nid', repetitions, periode (s), niveau (0,55 au plus pour ne pas
 *                                 saturer), graine (change les micro-variations), espace 0–1 (réverbération)
 * @returns {{debut:number, fin:number, duree:number, appels:object[], amplitude:(t:number)=>number, arreter:(quand?:number)=>void}}
 */
export function roucouler(audioCtx, destination, t0 = 0, options = {}) {
  const type = options.type ?? 'trille';
  const { repetitions = REPETITIONS[type], periode = PERIODE[type], niveau = 0.42, graine = 1, espace = 0.12 } = options;
  const { bruit, cour } = ressources(audioCtx);
  const r = hasard(graine * 104729 + 3);
  const debut = Math.max(t0, audioCtx.currentTime);

  const sortie = audioCtx.createGain();
  sortie.gain.value = niveau;
  sortie.connect(destination);
  if (espace > 0) {                                        // petite réverbération ajoutée en parallèle
    const conv = audioCtx.createConvolver(), envoi = audioCtx.createGain();
    conv.buffer = cour; envoi.gain.value = espace;
    sortie.connect(envoi).connect(conv).connect(destination);
  }

  const appels = [], sources = [];
  let t = debut;
  for (let i = 0; i < repetitions; i++) {
    const force = repetitions > 1 ? Math.min(1, 0.72 + 0.2 * i) : 1;               // la phrase s'enfle
    const c = courbesAppel(type, graine * 31 + i, force);
    const planifie = (param, courbe) => param.setValueCurveAtTime(courbe, t, c.duree);

    for (let k = 1; k <= 3; k++) {                         // trois sinus accordés sur k·f0(t), donc en phase entre eux
      const osc = audioCtx.createOscillator(), g = audioCtx.createGain();
      osc.frequency.value = k * c.f0[0];
      planifie(osc.frequency, c.f0.map(f => k * f));
      g.gain.value = 0;
      planifie(g.gain, c.h[k - 1]);
      osc.connect(g).connect(sortie);
      osc.start(t); osc.stop(t + c.duree + 0.02);
      sources.push(osc);
    }
    for (const b of c.bruits) {
      const src = audioCtx.createBufferSource(), g = audioCtx.createGain();
      const [f1, f2] = [0, 1].map(() => new BiquadFilterNode(audioCtx, { type: 'bandpass', frequency: b.f, Q: b.Q }));
      src.buffer = bruit; src.loop = true;
      // Un bruit uniforme filtré perd de l'énergie : on ramène sa valeur efficace à 1 quel que soit l'échantillonnage.
      const calage = 1 / (0.577 * Math.sqrt(Math.PI * b.f / b.Q / (2 * audioCtx.sampleRate)));
      g.gain.value = 0;
      planifie(g.gain, b.courbe.map(a => a * calage));
      src.connect(f1).connect(f2).connect(g).connect(sortie);
      src.start(t, r() * 1.2); src.stop(t + c.duree + 0.02);
      sources.push(src);
    }
    appels.push({ t0: t, fin: t + c.duree, courbes: c, reperes: c.reperes });
    t += Math.max(c.duree + 0.03, periode * (0.96 + 0.09 * r()));
  }
  const fin = appels[appels.length - 1].fin;

  return {
    debut, fin, duree: fin - debut, appels,
    /** Amplitude instantanée 0–1 à la date t de l'horloge audio (nulle hors des appels). */
    amplitude(date) {
      const a = appels.find(q => date >= q.t0 && date < q.fin);
      if (!a) return 0;
      const x = (date - a.t0) / PAS, i = Math.floor(x), y = a.courbes.amp;
      return y[i] + ((y[i + 1] ?? 0) - y[i]) * (x - i);
    },
    /** Interrompt l'appel en 40 ms (oiseau dérangé). */
    arreter(quand = audioCtx.currentTime) {
      sortie.gain.setTargetAtTime(0, quand, 0.012);
      for (const s of sources) { try { s.stop(quand + 0.06); } catch { /* déjà arrêtée */ } }
    },
  };
}

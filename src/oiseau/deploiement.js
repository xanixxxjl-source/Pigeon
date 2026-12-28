// ─────────────────────────────────────────────────────────────────────────────
// L'aile qui s'ouvre.
//
// Repliée, l'aile est la nappe d'ailes.js, et rien ici n'y touche. Mais chaque plume a une
// seconde place, celle de l'aile étendue : les tertiaires, les secondaires et les couvertures
// sur l'avant-bras, les primaires et leurs couvertures sur la main. Pour y aller, elle tourne
// dans le plan de l'aile d'un angle qui lui est propre, pendant que sa base suit le bras qui
// s'allonge. Sa « fiche » décrit ce chemin ; le moteur de plumage la parcourt (plumage.js).
//
// S'y ajoutent les plumes que l'aile pliée ne laisse jamais voir : sous-alaires pâles,
// couvertures de la main, plumes du flanc sous l'épaule. Au repos, leur largeur est nulle.
//
// Relevé de l'aile ouverte : millimètres depuis l'épaule, x vers le bec, y vers le haut, aile
// droite vue du dehors. Le bord d'attaque descend vers l'arrière de 22° ; les angles sont ceux
// des plumes, 180° = vers la queue, 90° = vers le haut.
// ─────────────────────────────────────────────────────────────────────────────
import { ECHELLE, MM } from './anatomie.js';
import { clamp, lerp, lissage, spline, repere, uSection } from './surface.js';
import { alea, avancer, plumeCorps, rabattre } from './plumes-corps.js';
import { habillerCorps, TEINTES as T, lin, melanger, echelle } from './livree.js';
import { pointAile, sousAile } from './ailes.js';
import { OS, REPOS } from './squelette.js';

const RAD = Math.PI / 180, S = REPOS.epaule.D;
const PENTE = 16 * RAD; // pendant l'étirement, le corps pique du nez : l'aile, elle, reste dans son axe
/** Rotation d'ensemble du bras, de l'aile pliée à l'aile ouverte. */
export const BALAYAGE = -80 * RAD;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const croix = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normer = a => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };
const moins = (a, b) => a.map((v, i) => v - b[i]);
const plus = (a, b, k = 1) => a.map((v, i) => v + b[i] * k);
const vers = a => [Math.cos(a * RAD), Math.sin(a * RAD)];
const tourner = ([x, y], a) => { const c = Math.cos(a), s = Math.sin(a); return [x * c - y * s, x * s + y * c]; };
const ligne = (xs, pts) => { const f = [0, 1].map(d => spline(xs, pts.map(p => p[d]))); return x => f.map(g => g(x)); };

// ── Relevé de l'aile ouverte ─────────────────────────────────────────────────
const RIVE = [[2, 10], [-24, -6], [-53, -24], [-81, -41], [-97, -48], [-112, -54]], BORD = ligne([0, 0.25, 0.5, 0.72, 0.86, 1], RIVE); // bord d'attaque, de l'épaule à la main
const rive = spline(...[0, 1].map(d => RIVE.map(p => p[d]).reverse())); // le même, y selon x
/** Longueur (mm) dont dispose, à partir du bord d'attaque, une plume de pointe q et d'axe d. */
const depuisBord = (q, d) => { let l = 0; while (l < 60 && q[1] - d[1] * l > rive(q[0] - d[0] * l)) l += 0.5; return l; };
const CUBITUS = ligne([0, 0.4, 0.8, 1], [[-38, 12], [-58, -10], [-79, -32], [-93, -40]]); // naissance des grandes couvertures
const ANGLE_BRAS = spline([0, 0.5, 0.8, 1], [118, 126, 137, 147]);
const ANGLES_PRIMAIRES = [148, 154.5, 161, 167, 173, 179, 184.5, 190, 195.5, 200.5];
const AXE = vers(202), TRAVERS = vers(112); // le long du bord d'attaque ; vers le bord de fuite

/** Écart (mm) de l'aile ouverte au plan sagittal : elle contourne le flanc et se creuse vers le corps. */
function voile(x, y) {
  const long = x * AXE[0] + y * AXE[1], large = x * TRAVERS[0] + y * TRAVERS[1];
  const creux = large < 38 ? -5 * ((38 - Math.max(large, -10)) / 38) ** 2 : -7 * ((large - 38) / 75) ** 2;
  return 40 + 11 * lissage(0, 45, long) - lerp(0.22, 0.08, lissage(30, 130, long)) * Math.max(large, 0) + creux;
}
/** Point de la voile, à la hauteur h (mm) le long de sa normale, dans le repère de repos. */
function sur(q, h) {
  const z = voile(...q), n = normer([voile(q[0] - 1, q[1]) - z, voile(q[0], q[1] - 1) - z, 1]);
  const [x, y] = tourner([q[0] + n[0] * h, q[1] + n[1] * h], PENTE), [nx, ny] = tourner(n, PENTE);
  return { p: [S.x + x * MM, S.y + y * MM, (z + n[2] * h) * MM], n: [nx, ny, n[2]] };
}

/** Une aile gauche se lit comme une droite dans un miroir ; le latéral y change de sens (voir ailes.js). */
const pt = (v, g) => (g ? [v[0], v[1], -v[2]] : v), lat = (v, g) => (g ? [-v[0], -v[1], v[2]] : v);

/**
 * Écrit la fiche d'une plume de l'aile : `base` et `angle` du relevé, longueur et demi-largeur (mm), hauteurs (mm) de sa
 * base, de son milieu et de sa pointe ; `biais` de sa pointe et de son `motif` ; `creux` (mm) dont elle s'écarte en chemin, pour ne pas couper ses voisines. La nervure garde sa courbure, ou une part `arc` ; `envers` : plume du dessous, tournée vers le corps ; `tranche` : à cheval sur le bord.
 */
function ouvrir(p, { base, angle, L, W, h, roulis = 0.04, biais = 0, motif = 0, cambrure = 0.05, creux = 0, arc = 1, envers = false, tranche = false, ...teinte }) {
  const g = p.os === OS.aileG, [p0, p1, p2] = [p.p0, p.p1, p.p2].map(v => pt(v, g)), s0 = lat(p.s0, g), s1 = lat(p.s1, g);
  const a0 = Math.atan2(p2[1] - p0[1], p2[0] - p0[0]), corde = Math.hypot(...moins(p2, p0)) * L / p.longueur;
  const [avance, fleche] = tourner(moins(p1, p0), -a0), d = vers(angle), e = [-d[1], d[0]], pas = (k, m) => [base[0] + d[0] * k + e[0] * m, base[1] + d[1] * k + e[1] * m];
  const b0 = sur(base, h[0]), bm = sur(pas(corde * (2 * avance / Math.hypot(...moins(p2, p0)) + 1) / 4, arc * fleche / MM / 2), h[1]), b2 = sur(pas(corde, 0), h[2]);
  const q1 = bm.p.map((v, k) => 2 * v - (b0.p[k] + b2.p[k]) / 2);
  const cote = (t, n) => { if (tranche) return normer(plus(n, t, -dot(n, t))); if (envers) n = n.map(v => -v); const s = normer(croix(t, n)), nn = croix(s, t); return plus(s.map(v => v * Math.cos(roulis)), nn, -Math.sin(roulis)); };
  const phi = Math.atan2(Math.sin(angle * RAD + PENTE - a0), Math.cos(angle * RAD + PENTE - a0)), defaire = v => [...tourner(v, -phi), v[2]];
  const bras = tourner([b0.p[0] - S.x, b0.p[1] - S.y], -BALAYAGE);
  p.fiche = {
    base: pt([bras[0] - (p0[0] - S.x), bras[1] - (p0[1] - S.y), b0.p[2] - p0[2]], g), angle: phi, biais: g ? -biais : biais, motif: g ? -motif : motif,
    d1: pt(moins(defaire(moins(q1, b0.p)), moins(p1, p0)), g), d2: pt(moins(defaire(moins(b2.p, b0.p)), moins(p2, p0)), g),
    s0: lat(moins(defaire(cote(normer(moins(q1, b0.p)), b0.n)), s0), g), s1: lat(moins(defaire(cote(normer(moins(b2.p, q1)), b2.n)), s1), g),
    largeur: W * MM, levee: p.largeur, longueur: L * MM, cambrure, creux: (g ? -creux : creux) * MM, gauche: g, ...teinte,
  };
  p.ouverte = { base, angle, L };
  return p;
}

/** Biais, pour la plume k d'axe `angle`, d'un trait qui passe de plume en plume par les points P : la file des pointes, le bord d'une barre. */
function biaisTrait(P, k, angle) {
  const D = moins(P[Math.min(k + 1, P.length - 1)], P[Math.max(k - 1, 0)]), [x, y] = vers(angle);
  return clamp((D[0] * x + D[1] * y) / (D[0] * y - D[1] * x), -1, 1);
}
/** Le vexille est déjà cisaillé vers la pointe : à la part t de la plume, le motif ne rattrape que le reste. */
const reste = (m, biais, t) => (m - biais * t * t) / Math.max(1 - t * t, 0.06);

const finManteau = p => p.zone === 'scapulaire' && p.i > 22.2;
/**
 * Une plume du corps drapée sur l'aile, ou pressée dessous, reprend sa place sur le corps quand l'aile s'en va : l'une après l'autre, des
 * scapulaires au jabot, et vite, pour ne pas la traverser à moitié. Celles du collier, sombres sur l'aile claire, se rentrent d'abord jusqu'à
 * son bord ; les dernières du manteau, qui feraient une tache sombre sur le croupion pâle, s'effacent.
 */
function liberer(p) {
  const { p1, p2, s1 } = p.nue?.bout === p.p2 ? p.nue : p, [u, v] = releve(p.p2), seuil = 0.1 + 0.2 * clamp((u - 280) / 150) + 0.25 * clamp((v - 255) / 110), d1 = moins(p1, p.p1), d2 = moins(p2, p.p2);
  let t = 1; if (!p.dessous && p.zone !== 'scapulaire' && v < 320) while (t > 0.2 && Math.hypot(...d1.map((d, k) => 2 * t * (1 - t) * d + t * t * d2[k])) > 0.8 * MM) t -= 0.05; // jusqu'où ses deux places se confondent
  p.fiche = { corps: true, base: [seuil, (1 - t) * lissage(320, 290, v), 0], angle: 0, d1, d2, s0: [0, 0, 0], s1: moins(s1, p.s1), largeur: p.largeur, longueur: p.longueur, biais: p.biais ?? 0, gauche: p.os === OS.aileG || p.os !== OS.aileD && p.p2[2] < 0 }; // posée sur une aile, elle suit celle-là, même si sa pointe passe le milieu du dos
  if (finManteau(p)) Object.assign(p.fiche, { largeur: 0, levee: 2 * p.largeur });
}
/** Glissée sous l'aile, une plume y passe pour une couverture. Dès que l'aile s'écarte, une plume du flanc, née au même point, prend le relais ; pâle jusqu'au bord du collier : sombres, ses pointes feraient des taches. */
function relayer(p, r) {
  const q = { ...habillerCorps({ ...p, i: Math.max(p.i, 19.2) }, r), zone: 'flancCache', largeur: 0 }, levee = 2 * p.largeur; q.fiche = { ...p.fiche, levee }; Object.assign(p.fiche, { largeur: 0, levee });
  return q;
}

// ── Plumes nouvelles ─────────────────────────────────────────────────────────
const MATIERE = { type: 'couverture', iris: 0, epaisseur: 600, rugosite: 0.62, debutPointe: 0.8, frange: 0.4, voisinage: 0.03, cambrure: 0.05, visible: 0.6, raideur: 34, vent: 0.03, gonfleCorps: 0, ombre: -0.76, contraste: 0.55, relief: 0.5 };
const teindre = (c, r, o = {}) => { const k = 1 + clamp(0.03 * r.normale(), -0.08, 0.08); return { ...MATIERE, couleur: echelle(c, k), pointe: echelle(c, k * 1.05), graine: r(), miroir: r() < 0.5, ...o }; };
const SOUS_ALAIRE = lin(0xc9cdd1), SOUS_MAIN = lin(0xaeb3b9);

/** Plume repliée contre une autre, décalée de h (mm) vers le dehors ; elle n'en couvre que la base si sa longueur L (mm) est moindre. */
function jumelle(p, [h0, h1, h2], o, L = p.longueur / MM) {
  const n = normer(croix(p.s0, moins(p.p2, p.p0))), d = (v, h) => plus(v, n, h * MM), k = L * MM / p.longueur, entre = (a, b) => a.map((v, i) => lerp(v, b[i], k)), p1 = entre(p.p0, p.p1);
  return { p0: d(p.p0, h0), p1: d(p1, h1), p2: d(entre(p1, entre(p.p1, p.p2)), h2), s0: p.s0, s1: entre(p.s0, p.s1), os: p.os, rigide: [1, 1, 1], longueur: L * MM, largeur: 0, ...o };
}
/** Sa doublure : la sous-alaire qui tapisse l'autre face de l'aile à la même place, et qui se redresse vers le corps comme l'autre vers le dehors. Vue de son côté, la pile s'inverse : une `avance` (mm) la fait passer devant les rémiges. */
function doublure(p, h, avance, recul, o) {
  const q = jumelle(p, h, o), inv = v => v.map(x => -x), d = normer(moins(q.p2, q.p0)), k = -recul * MM;
  return { ...q, p0: plus(q.p0, d, k), p1: plus(q.p1, d, k), p2: plus(q.p2, d, k), s0: inv(q.s0), s1: inv(q.s1), cambrure: -p.cambrure, ...(p.galbe && { aile: p.aile, avance: [avance * MM, avance * MM, avance * MM, 0], galbe: p.galbe.map((v, i) => (i % 3 === 1 ? v : -v)) }) };
}

const IMMOBILE = { corps: true, base: [0, 0, 0], angle: 0, d1: [0, 0, 0], d2: [0, 0, 0], s0: [0, 0, 0], s1: [0, 0, 0] };
/**
 * Donne à chaque plume sa place dans l'aile ouverte et renvoie les plumes à ajouter.
 * @param {object[]} plumes  plumage complet, déjà habillé
 */
export function deployer(plumes) {
  if (plumes.some(p => p.fiche) || !plumes.some(p => p.zone === 'primaire')) return []; // déjà fait, ou plumage sans ailes
  const r = alea(71), ajouts = [], N = s => s * r.normale();
  for (const p of plumes) if (p.dessous || finManteau(p) || p.nue && p.p2 === p.nue.bout) { liberer(p); if (p.dessous) ajouts.push(relayer(p, r)); } // celles du ventre que la cuisse a reprises depuis gardent leur place
  for (const p of plumes) if (p.zone === 'croupion' && Math.abs(p.phi) > 0.85) p.fiche = { ...IMMOBILE, largeur: 0, levee: 2 * p.largeur, longueur: p.longueur, biais: p.biais ?? 0, gauche: p.p2[2] < 0 };
  for (const os of [OS.aileD, OS.aileG]) {
    const aile = plumes.filter(p => p.zone && p.os === os), de = z => aile.filter(p => p.zone === z), rangees = z => de(z).sort((a, b) => a.rang - b.rang);

    // Rémiges cubitales : les tertiaires contre le corps, puis S7 … S1 jusqu'au poignet
    const cubitales = [...rangees('tertiaire'), ...rangees('secondaire')], nT = de('tertiaire').length, nC = cubitales.length - 1;
    const places = cubitales.map((p, j) => { const u = j / nC, clair = p.clair ?? 0; return { base: [lerp(-36, -80, u), lerp(14, -31, u)], angle: lerp(118, 141, u ** 1.3), clair, noir: clair + 19.5, L: j < nT ? lerp(68, 81, Math.sin(Math.PI / 2 * j / (nT - 1))) : lerp(80, 84, (j - nT) / (nC - nT)) }; }); // noir : de la pointe au début de la barre arrière
    const trait = de => places.map(q => plus(q.base, vers(q.angle), q.L - de(q))), franges = trait(() => 0), barreArriere = trait(q => q.clair);
    cubitales.forEach((p, j) => {
      const { base, angle, L, clair, noir } = places[j], biais = 0.7 * biaisTrait(franges, j, angle);
      ouvrir(p, { base, angle, L: L * p.longueur / Math.hypot(...moins(p.p2, p.p0)), W: p.largeur / MM, h: [-3.9, -3.5, -2.0].map(h => h - 0.08 * j), roulis: lerp(0.07, 0.12, j / nC), creux: -2.2 - 1.4 * lissage(0.5, 1, j / nC), biais, motif: reste(biaisTrait(barreArriere, j, angle), biais, 1 - (clair ? clair + 10 : noir) * MM / p.longueur), couleur: echelle(T.aileClaire, 0.96), bande: 1 - noir * MM / p.longueur });
    });
    // Primaires : l'éventail de la main
    const primaires = rangees('primaire'), fond = -Math.min(...primaires.map(p => hauteur(p.p0, os === OS.aileG))); // épaisseur de l'aile pliée
    primaires.forEach((p, k) => { const u = k / 9; ouvrir(p, { base: [lerp(-85, -129, u), lerp(-36, -54, u)], angle: ANGLES_PRIMAIRES[k], L: p.longueur / MM, W: p.largeur / MM, h: [-4.9 - 0.08 * k, -4.5 - 0.08 * k, -3.0 - 0.15 * k], roulis: 0.12, creux: -4, couleur: melanger(lin(0x6b7480), lin(0x565e68), u), pointe: lin(0x2c2e32), debut: 0.24, retrait: 0.12 }); });

    // Grandes et moyennes couvertures : les moyennes laissent paraître la même largeur de barre qu'au repos
    const grandes = de('grande').sort((a, b) => a.w - b.w), bouts = ligne(grandes.map(p => p.w), grandes.map(p => p.p2));
    const longueur = w => lerp(50, 44, w), bout = (w, recul = 0) => plus(CUBITUS(w), vers(ANGLE_BRAS(w)), longueur(w) - recul);
    const bords = grandes.map(p => bout(p.w)), barreAvant = grandes.map(p => bout(p.w, p.clair));
    grandes.forEach((p, k) => { const angle = ANGLE_BRAS(p.w), biais = biaisTrait(bords, k, angle); ouvrir(p, { base: CUBITUS(p.w), angle, L: longueur(p.w), W: lerp(10.6, 8.8, p.w), h: [-3.3, -2.5, -2.0], roulis: 0.08, creux: k ? 0 : -0.8, biais, motif: reste(biaisTrait(barreAvant, k, angle), biais, 1 - p.clair * MM / p.longueur) }); });
    const barre = w => Math.hypot(...moins(bouts(w), de('moyenne').reduce((a, b) => (Math.abs(b.w - w) < Math.abs(a.w - w) ? b : a)).p2.slice(0, 2))) / MM;
    // Petites couvertures : au bord d'attaque elles filent presque dans son axe, puis se redressent rang après rang
    for (const p of [...de('petite'), ...de('moyenne')]) {
      const { w, rang: f } = p, angle = lerp(176, ANGLE_BRAS(w), f ** 0.7) + N(1.5), b = plus(BORD(w), vers(140), 10), m = bout(w, barre(w)), d = vers(angle);
      const pointe = [lerp(b[0], m[0], f) + N(0.6), lerp(b[1], m[1], f) + N(0.6)], L = Math.min(p.longueur / MM, Math.max(9, depuisBord(pointe, d) - 1.5)), e = lissage(0, 0.3, f);
      ouvrir(p, { base: plus(pointe, d, -L), angle, L, W: lerp(1.22, 1.12, e) * p.largeur / MM, h: [lerp(-1.4, -2.9, f), lerp(-0.7, -1.6, f), lerp(0.1, -1.0, f)], roulis: 0.04, creux: f < 1 ? 0 : -2.2 * lissage(0.5, 0.85, w), couleur: echelle(T.aile, 0.97 + 0.06 * r()), pointe: echelle(T.aile, 1.04), vite: 1, revers: lissage(0.05, 0.2, f), retrait: retrait(p) }); // au bord d'attaque, plus de teinte de poitrine dès que l'aile s'écarte, et le même gris sur les deux faces
    }

    // Main : couvertures primaires et alule
    const couvertures = rangees('couverturePrimaire'), alule = de('alule').sort((a, b) => a.longueur - b.longueur);
    couvertures.forEach((p, k) => { const u = k / (couvertures.length - 1); ouvrir(p, { base: [lerp(-84, -126, u), lerp(-36.5, -54.5, u)], angle: lerp(159, 201, u) + N(1), L: lerp(33, 46, u), W: lerp(8.5, 6.5, u), h: [-3.6, -3.3, -3.0], roulis: 0.05, creux: -1.5 }); });
    alule.forEach((p, k) => { const u = k / (alule.length - 1); ouvrir(p, { base: [lerp(-84.5, -87.5, u), lerp(-36, -39.5, u)], angle: lerp(191, 199, u), L: lerp(24, 38, u), W: 5.4, h: [-2.0, -1.5 - 0.15 * k, -1.1 - 0.15 * k], roulis: 0.05 }); });
    const bord = bordAttaque(os, fond, r); ajouts.push(...bord);
    // Moyennes couvertures de la main : à chaque instant à mi-chemin du bord et des primaires, elles ferment le jour qui s'ouvrirait là quand le poignet tourne
    for (let k = -1; k < 7; k++) {
      const u = Math.max(k, 0) / 6, a = couvertures[Math.round(u * (couvertures.length - 1))], b = bord[20 + 2 * k], W = lerp(7.5, 4.5, u), e = moins(b.p0, a.p0), q = { ...jumelle(a, [1, 1, 1], teindre(b.fiche.couleur, r), 26), zone: 'couvertureMain' };
      for (const p of ['p0', 'p1', 'p2']) q[p] = plus(q[p], e, lerp(0.75, 0.4, u));
      ajouts.push(ouvrir(q, { base: a.ouverte.base.map((v, i) => lerp(v, b.ouverte.base[i], lerp(0.6, 0.2, u))), angle: a.ouverte.angle - 3 * u, L: 26, W, levee: W * MM, h: [-2.9, -2.5, -2.3], roulis: 0.05, creux: 1.4 }));
    }

    // Dessous : chaque couverture a sa doublure pâle, sauf celles du premier rang, que le bord d'attaque double déjà
    for (const p of [...aile.filter(q => ['petite', 'moyenne', 'grande'].includes(q.zone) && q.rang !== 0), ...couvertures]) {
      const { base, angle, L } = p.ouverte, main = p.zone === 'couverturePrimaire', grande = main || p.zone === 'grande', f = grande ? 1 : p.rang, e = lissage(0, 0.3, f), d = main ? fond + hauteur(p.p0, os === OS.aileG) + 1.4 : lerp(3, fond + 2, lissage(0, 0.45, f));
      const q = { ...doublure(p, main ? [-d, -d - 0.6, -d - 1.1] : [3.4 - d, -0.3 - d, -0.8 - d], lerp(5, 13, lissage(0.05, 0.4, f)), main ? 9 : 0, teindre(main ? SOUS_MAIN : melanger(T.aileClaire, SOUS_ALAIRE, lissage(0, 0.12, f)), r, { voisinage: main ? 0.01 : -0.09, ombre: -0.92, frange: 0, contraste: 0.25, relief: 0.3 })), zone: 'sousAlaire' }; // duveteuses : des bords bruns et des barbes contrastées feraient des hachures sur le dessous pâle
      ajouts.push(ouvrir(q, { base: main ? plus(base, TRAVERS, 2 + 10 * p.w) : base, angle, L, W: (main ? 0.8 : lerp(0.85, 1.1, e)) * p.fiche.largeur / MM, levee: -(main ? 1.4 - 0.8 * p.w : 1.1) * p.largeur, h: main ? [-6.4, -7.3, -8] : grande ? [-5.6, -6.2, -5.6] : [-2.4 - 2.2 * e, -3.4 - 3 * e, -4.2 - 3 * e], envers: true, creux: main ? -4.5 : -3.2 * e, revers: -1, retrait: main ? 0.4 : p.fiche.retrait, double: (os === OS.aileG ? -d : d) * MM }));
    }
    rentrer([...aile, ...ajouts].filter(p => p.os === os && ['petite', 'moyenne', 'alule', 'couverturePrimaire', 'couvertureMain', 'sousAlaire'].includes(p.zone)), bord, primaires[9]);
  }
  return ajouts.concat(flanc(plumes.filter(p => p.aile === 3 && p.i && !p.zone)));
}

// Contour de l'aile pliée (relevé), de l'épaule au poignet puis le long de la main : la poitrine le cache, sauf quand l'aile se lève
const CONTOUR = [[424, 250], [452, 249], [480, 260], [500, 282], [511, 311], [513, 337], [505, 360], [487, 381], [464, 407], [438, 433], [406, 459], [362, 483]];
const contour = ligne(CONTOUR.map((_, i) => i / 11), CONTOUR), releve = v => [v[0] / ECHELLE + 400, 633 - v[1] / ECHELLE];
/** Hauteur (mm) d'un point au-dessus de la nappe de l'aile pliée. */
const hauteur = (v, g) => { v = pt(v, g); const { p, n } = pointAile(...releve(v)); return dot(moins(v, p), n) / MM; };
/** Part de la nervure d'une couverture qui naît au-delà de ce contour. */
function retrait(p) {
  const de = v => { const q = releve(v); let m = Infinity, s = 1; for (let i = 0; i < 110; i++) { const a = contour(i / 110), b = contour((i + 1) / 110), d = Math.hypot(...moins(q, a)); if (d < m) { m = d; s = (b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]); } } return Math.sign(s) * m * ECHELLE / MM; };
  const a = de(p.p0) - 1, b = de(p.p2); // positif à l'intérieur de l'aile
  return a >= 0 ? 0 : clamp(a / (a - b), 0, 0.8);
}

/**
 * Bord d'attaque : des marginales couchées dans son axe, à cheval sur les deux faces, de l'épaule à la dernière primaire. Pliée, l'aile
 * cache ce bord sous les plumes de la poitrine ; levée ou étendue, elle montrerait sans elles la naissance des couvertures.
 */
function bordAttaque(os, fond, r) {
  const g = os === OS.aileG, nb = 40, ouvert = s => plus(s < 0.62 ? BORD(s / 0.62) : plus([-112, -54], vers(200.5), (s - 0.62) / 0.38 * 50), TRAVERS, lerp(-2.9, -1, lissage(0.6, 0.8, s))), au = s => pointAile(...contour(s / 0.9), -lerp(2.5, fond + 0.3, lissage(0.55, 0.8, s))).p;
  const file = Array.from({ length: nb }, (_, k) => {
    const s = lerp(0, 0.88, k / (nb - 1)), L = 14.5 + 0.8 * r.normale(), a = au(s), e = Math.min(0.08, 0.9 - s), long = L * MM / Math.hypot(...moins(au(s + e), a)), en = t => plus(a, moins(au(s + t * e), a), long), z = en(1), hors = normer([a[1] - z[1], z[0] - a[0], 0]), b = ouvert(s), c = ouvert(s + 0.07);
    const p = { ...teindre(T.aile, r, { cambrure: 1.15, visible: 0.5 }), zone: 'bordAttaque', os, rigide: [1, 1, 1], longueur: L * MM, largeur: 0, s0: [0, 0, 1], s1: [0, 0, 1], p0: plus(a, hors, -0.8 * MM), p2: z };
    p.p1 = plus(plus(en(0.5), hors, -0.3 * MM).map(v => 2 * v), plus(p.p0, z), -0.5); // chacune épouse la courbe du bord ; ouverte, elle relève un peu la pointe et recouvre la suivante, comme une tuile : à plat, elles se croiseraient
    for (const q of ['p0', 'p1', 'p2']) p[q] = pt(p[q], g);
    const W = lerp(4.4, 2.2, lissage(0.6, 0.9, s));
    return ouvrir(p, { base: b, angle: Math.atan2(c[1] - b[1], c[0] - b[0]) / RAD + 5.5, L, W, levee: W * lissage(0.04, 0.22, s) * MM, revers: 0, h: [-2.9, -2.6, -2.3], cambrure: 1.5, arc: 0, tranche: true, couleur: melanger(T.aile, lin(0x767c84), lissage(0.55, 0.85, s)) });
  });
  // en chemin aussi, chacune reste couchée le long de la file : leurs pointes ne font pas de dents
  const naissance = (j, k) => tourner([file[j].p0[0] - S.x + k * file[j].fiche.base[0], file[j].p0[1] - S.y + k * file[j].fiche.base[1]], BALAYAGE * k);
  const ecart = (j, k) => { const { p0, p2, fiche: f } = file[j], i = Math.min(j, nb - 5), [x, y] = moins(naissance(i + 4, k), naissance(i, k)), [u, v] = tourner([p2[0] - p0[0] + k * f.d2[0], p2[1] - p0[1] + k * f.d2[1]], f.angle * k); return Math.atan2(u * y - v * x, u * x + v * y); };
  file.forEach((p, j) => { p.fiche.virage = ecart(j, 0.5) - (ecart(j, 0) + ecart(j, 1)) / 2; });
  return file;
}

/** Place, vue dans le plan de l'aile, d'une plume à l'ouverture k, tournée à mi-chemin de `virage` en plus : le chemin que lui fait suivre plumage.js. */
function place({ p0, p1, p2, s0, s1, fiche: f }, k, virage) {
  const e = (a, b, t) => a.map((v, i) => lerp(v, b[i], t)), r = (f.retrait ?? 0) * (1 - lissage(0.1, 1, k)), m = e(p1, p2, r), a = e(e(p0, p1, r), m, r), angle = f.angle * k + 4 * k * (1 - k) * virage;
  const o = tourner([a[0] - S.x + k * f.base[0], a[1] - S.y + k * f.base[1]], BALAYAGE * k), propre = (v, d) => tourner([v[0] + k * d[0], v[1] + k * d[1]], angle);
  return { o, v1: propre(moins(m, a), f.d1), v2: propre(moins(p2, a), f.d2), s0: propre(s0, f.s0), s1: propre(s1, f.s1), l: lerp(Math.abs(f.levee ?? f.largeur), f.largeur, k) };
}
/** En chemin, les couvertures du poignet dépasseraient du bord d'attaque de quelques millimètres : elles tournent alors un peu plus vite que l'aile, juste assez pour rester derrière lui, puis derrière la dernière primaire qui le prolonge. */
function rentrer(couvertures, bord, derniere) {
  const etapes = [0.3, 0.45, 0.6, 0.7, 0.8].map(k => { const { o, v2 } = place(derniere, k, 0); return { k, file: [...bord.map(p => place(p, k, 0).o), plus(o, v2, 0.5), plus(o, v2)] }; });
  const dehors = (p, { k, file }, virage) => { // plus grande distance au-delà du bord
    const { o, v1, v2, s0, s1, l } = place(p, k, virage); let pire = -1;
    for (const [t, w] of [[0.25, 1], [0.5, 1], [0.75, 0.85], [0.9, 0.55], [1, 0]]) for (const c of [-w, w]) {
      const q = [0, 1].map(i => o[i] + 2 * t * (1 - t) * v1[i] + t * t * v2[i] + c * l * lerp(s0[i], s1[i], t)); let d = Infinity, e = 0;
      for (let j = 0; j < file.length - 1; j++) { const [x, y] = moins(file[j + 1], file[j]), [u, v] = moins(q, file[j]), n = Math.hypot(x, y), a = (u * x + v * y) / n; if (a >= 0 && a <= n && Math.abs(x * v - y * u) / n < d) { d = Math.abs(x * v - y * u) / n; e = (x * v - y * u) / n; } }
      pire = Math.max(pire, e);
    }
    return pire;
  };
  for (const p of couvertures) for (const e of etapes) { let v = p.fiche.virage ?? 0; while (v > -0.6 && dehors(p, e, v) > 0.2 * MM) v -= 0.02; if (v > -0.6) p.fiche.virage = v; }
}

/**
 * Ce que l'aile pliée cache du corps : ces plumes-là ne l'habillent que lorsqu'elle s'en va. Sous l'épaule, le semis n'a rien mis. Au croupion
 * et à l'arrière du flanc, les plumes suivent la queue tout d'une pièce : quand elle bouge, elles s'écartent. Une seconde couche, un peu plus
 * basse, y épouse la peau point par point ; elle sort pour l'une ou l'autre aile et passe au tracé derrière les rémiges, comme ses `voisines`.
 */
function flanc(voisines) {
  const r = alea(72), out = [];
  for (let u = uSection(16.5), j = 0; u < uSection(31); j++) {
    const { du } = repere(u, 1.2, 0), loin = u > uSection(26), maille = loin ? 0.065 : 0.044;
    for (let phi = 0.2 + 0.05 * (j % 2); phi < (loin ? 2.65 : 2.9);) {
      const { p, dp } = repere(u, phi, 0), pas = maille / Math.hypot(...dp);
      if (loin ? phi > 1.25 || u > uSection(28.6) : sousAile(p)) for (const f of [phi, 2 * Math.PI - phi]) for (const gauche of loin ? [false, true] : [f > Math.PI]) {
        const q = habillerCorps(rabattre(plumeCorps({ u: u + 0.0008 * r.normale(), phi: f + 0.15 * pas * r.normale() }, r, { enfoncement: loin ? 0.01 : 0.02 })), r);
        q.fiche = { corps: true, base: [0, 0, 0], angle: 0, d1: [0, 0, 0], d2: [0, 0, 0], s0: [0, 0, 0], s1: [0, 0, 0], largeur: q.largeur, longueur: q.longueur, biais: 0, gauche };
        if (loin) Object.assign(q, { os: OS.queue, rigide: [0, 0.5, 1].map(t => lissage(uSection(27.5), 1, avancer(q.u, q.phi, t * q.longueur, 4)[0])) });
        if (loin && voisines.length) { const e = p => Math.hypot(p.i - q.i, 8 * (p.a - q.a)), v = voisines.reduce((a, b) => (e(b) < e(a) ? b : a)); if (e(v) < 1) Object.assign(q, { aile: 3, avance: v.avance }); }
        out.push(Object.assign(q, { largeur: 0, zone: 'flancCache' }));
      }
      phi += pas;
    }
    u += (maille + 0.006) / Math.hypot(...du);
  }
  return out;
}

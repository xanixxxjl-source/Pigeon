// ─────────────────────────────────────────────────────────────────────────────
// Ailes repliées, scapulaires, queue et culottes de plumes.
//
// L'aile repliée est une nappe drapée sur le flanc, z = f(x, y), tendue entre ses
// bords dorsal et ventral relevés sur photographie. Chaque plume y est posée à sa
// place anatomique (petites, moyennes et grandes couvertures, tertiaires,
// secondaires, primaires), avec un décalage de hauteur qui reproduit l'ordre réel
// des recouvrements. L'aile gauche est l'image miroir de la droite.
// ─────────────────────────────────────────────────────────────────────────────
import { largeurBarbes } from '../plumes/atlas.js';
import { AILE, ECHELLE, MM, P } from './anatomie.js';
import { clamp, lerp, lissage, section, spline, repere, point, uSection } from './surface.js';
import { alea, auCroupion, avancer, flux, indice, plumeCorps, region, resoudre2 } from './plumes-corps.js';
import { OS, REPOS, chaineCorps, suitCou } from './squelette.js';

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const croix = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normer = a => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };
const moins = (a, b) => a.map((v, i) => v - b[i]);
const plus = (a, b, k = 1) => a.map((v, i) => v + b[i] * k);

// ── Courbes du relevé ────────────────────────────────────────────────────────
/** Courbe passant par des points (dimension quelconque), paramètre 0…1 en longueur d'arc. */
export function courbe(pts) {
  const s = [0];
  for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + Math.hypot(...moins(pts[i], pts[i - 1])));
  const L = s[s.length - 1], xs = s.map(v => v / L);
  const f = pts[0].map((_, d) => spline(xs, pts.map(p => p[d])));
  const c = t => f.map(g => g(clamp(t)));
  c.longueur = L;
  return c;
}
const bord = pts => { // paramètre uniforme par nœud : les deux bords se correspondent nœud à nœud
  const xs = pts.map((_, i) => i / (pts.length - 1)), q = pts.map(([u, v, z]) => [...P(u, v), z * MM]);
  const f = [0, 1, 2].map(d => spline(xs, q.map(p => p[d])));
  return s => f.map(g => g(clamp(s)));
};
const HAUT = bord(AILE.haut), BAS = bord(AILE.bas);

/** Cherche le segment [A(s), B(s)] qui passe par (x, y) ; renvoie s et la position t sur le segment. */
function inverser(A, B, n, x, y) {
  let prec = null, meilleur = null, bd = Infinity;
  for (let i = 0; i <= n; i++) {
    const s = i / n, a = A[i], b = B[i];
    const ex = b[0] - a[0], ey = b[1] - a[1], l2 = ex * ex + ey * ey || 1e-9;
    const c = (ex * (y - a[1]) - ey * (x - a[0])) / Math.sqrt(l2); // distance signée à la droite
    const t = (ex * (x - a[0]) + ey * (y - a[1])) / l2;
    if (prec && prec.c * c <= 0) {
      const k = prec.c / (prec.c - c || 1e-9), tt = lerp(prec.t, t, k), d = Math.max(0, -tt, tt - 1);
      if (d < bd) { bd = d; meilleur = { s: lerp(prec.s, s, k), t: tt }; }
    }
    prec = { c, t, s };
  }
  if (!meilleur) { // hors du faisceau : extrémité la plus proche
    for (const i of [0, n]) {
      const a = A[i], b = B[i], ex = b[0] - a[0], ey = b[1] - a[1], l2 = ex * ex + ey * ey || 1e-9;
      const t = (ex * (x - a[0]) + ey * (y - a[1])) / l2, tc = clamp(t);
      const d = Math.hypot(x - a[0] - ex * tc, y - a[1] - ey * tc);
      if (d < bd) { bd = d; meilleur = { s: i / n, t, d }; }
    }
  }
  return meilleur;
}
const NA = 260, tabH = [], tabB = [];
for (let i = 0; i <= NA; i++) { tabH.push(HAUT(i / NA)); tabB.push(BAS(i / NA)); }
const NT = 300, U0 = uSection(13), torT = [], torB = [], torS = [];
for (let i = 0; i <= NT; i++) { const s = section(lerp(U0, 1, i / NT)); torT.push(s.T); torB.push(s.B); torS.push(s); }

/** Profondeur z du torse au point (x, y) de la vue de profil ; −∞ en dehors de la silhouette. */
export function zTorse(x, y) {
  const r = inverser(torT, torB, NT, x, y);
  if (!r || r.d > 0.02 || r.t < 0 || r.t > 1) return -1;
  const s = torS[Math.round(r.s * NT)];
  const c = r.t < s.k ? 1 - r.t / s.k : (s.k - r.t) / (1 - s.k); // cos φ
  return s.w * Math.sqrt(Math.max(0, 1 - c * c)) * (1 + s.q * c * c);
}

/** Coordonnées du torse (indice de section, angle 0 dos … 1 ventre) sous un point du profil : sert à raccorder les couleurs. */
function coordTorse(x, y) {
  const r = inverser(torT, torB, NT, x, y), s = torS[Math.round(clamp(r.s) * NT)], t = clamp(r.t);
  const c = t < s.k ? 1 - t / s.k : (s.k - t) / (1 - s.k);
  return { i: indice(lerp(U0, 1, r.s)), a: Math.acos(clamp(c, -1, 1)) / Math.PI, u: lerp(U0, 1, r.s) };
}
/** Zone de peau où la plume prend naissance : c'est elle qui donne la teinte, comme pour les plumes du corps. */
const origine = q => { const { i, a } = coordTorse(q.p0[0], q.p0[1]); return { i, a }; };
/**
 * Liaison d'une plume à l'épaule. Le collier, les scapulaires et les couvertures y sont empilés : au même endroit ils
 * suivent exactement le même mouvement, sans quoi la couche du dessous percerait celle du dessus au premier pas.
 * Le cou les entraîne de moins en moins à mesure qu'on s'en éloigne, l'aile de plus en plus.
 */
function liaison(q, dos = false) {
  const pts = [q.p0, q.p0.map((v, k) => (v + 2 * q.p1[k] + q.p2[k]) / 4), q.p2], t = pts.map(p => coordTorse(p[0], p[1]));
  return { chaine: t.map(({ u, a }) => chaineCorps(u, a * Math.PI)), suit: t.map(({ u, a }) => suitCou(u, a * Math.PI)), rigide: pts.map(p => priseAile(p, dos)) };
}
/** Part du mouvement de l'aile suivie en un point : rien au bord d'attaque, tout une fois passé le poignet ; `dos` : rien non plus sur l'échine, au-delà du bord dorsal. */
const priseAile = (p, dos = false) => lissage(4, 62, profondeurAile(p)) * (dos ? lissage(-0.12, 0.14, inverser(tabH, tabB, NA, p[0], p[1]).t) : 1);

const BOMBE = spline([0, 0.15, 0.35, 0.55, 0.75, 1], [3, 6.5, 7.5, 6.5, 4, 1]); // mm
/** Profondeur z de la nappe de l'aile droite. Le bord d'attaque plonge sous les plumes de la poitrine. */
export function zAile(x, y) {
  const r = inverser(tabH, tabB, NA, x, y);
  const h = HAUT(r.s), b = BAS(r.s), t = clamp(r.t, -0.25, 1.25);
  const zc = Math.max(h[2], b[2]) + BOMBE(r.s) * MM;
  const u = 1 - t;
  let z = u * u * h[2] + 2 * u * t * zc + t * t * b[2];
  const zt = zTorse(x, y);
  if (zt > 0) { // l'aile repose sur le flanc : maximum adouci. Son bord avant rentre sous les plumes de la poitrine.
    const d = profondeurAile([x, y]);
    const a = zt + interpoler(ENFOUI, d), k = 0.03, m = clamp(0.5 + 0.5 * (a - z) / k);
    // l'épaisseur propre de l'aile n'apparaît qu'en s'éloignant du bord d'attaque
    z = lerp(a, lerp(z, a, m) + k * m * (1 - m), lissage(-14, 40, d));
  }
  return z;
}

/** Hauteur de la nappe au-dessus du contour du corps selon la distance au bord d'attaque (unités du relevé). */
const ENFOUI = [[-45, -0.045], [-20, -0.026], [0, 0.016], [14, 0.038], [45, 0.048]];
const interpoler = (pts, x) => { let k = 0; while (k < pts.length - 2 && pts[k + 1][0] < x) k++; const [a, y] = pts[k], [b, z] = pts[k + 1]; return lerp(y, z, clamp((x - a) / (b - a))); };
let echAvant = null;
/** Distance signée (unités du relevé) au bord d'attaque : positive à l'intérieur de l'aile. */
function profondeurAile(p) {
  echAvant ||= Array.from({ length: 111 }, (_, i) => BORD_CACHE(i / 110));
  const u = p[0] / ECHELLE + 400, v = 633 - p[1] / ECHELLE;
  let k = 0, bd = Infinity;
  echAvant.forEach((q, i) => { const d = Math.hypot(q[0] - u, q[1] - v); if (d < bd) { bd = d; k = i; } });
  const i = Math.min(109, Math.max(1, k)), q = echAvant[i - 1], w = echAvant[i + 1];
  if (k === 110 && (w[0] - q[0]) * (u - w[0]) + (w[1] - q[1]) * (v - w[1]) > 0) return bd; // au-delà du poignet, le long du bord ventral : on est bien sur l'aile
  return Math.sign((w[0] - q[0]) * (v - q[1]) - (w[1] - q[1]) * (u - q[0])) * bd;
}
/** Vrai si un point du corps ne se découvre jamais : sous l'épaule, l'aile reste collée au corps même quand elle s'étire. */
export function sousAile(p) {
  if (Math.abs(p[2]) < 0.08) return false;
  const r = inverser(tabH, tabB, NA, p[0], p[1]);
  return !r.d && r.t > 0.12 && r.t < 0.84 && r.s < SOUS_EPAULE && profondeurAile(p) > 9;
}
const SOUS_EPAULE = 0.22;
/** Part (0…1) dont l'aile repliée plaque la plume née en ce point : couchée contre la peau, elle ne se gonfle pas. */
export function sousNappe(p) {
  if (Math.abs(p[2]) < 0.08) return 0;
  const r = inverser(tabH, tabB, NA, p[0], p[1]);
  return r.d ? 0 : lissage(0, 0.10, r.t) * (1 - lissage(0.90, 1, r.t)) * lissage(2, 14, profondeurAile(p));
}
/** Point de la nappe pour (u, v) du relevé, à la hauteur h (mm) le long de la normale. */
export function pointAile(u, v, h = 0) {
  const [x, y] = P(u, v), e = 0.02;
  const z = zAile(x, y);
  const n = normer([-(zAile(x + e, y) - zAile(x - e, y)) / (2 * e), -(zAile(x, y + e) - zAile(x, y - e)) / (2 * e), 1]);
  return { p: [x + n[0] * h * MM, y + n[1] * h * MM, z + n[2] * h * MM], n };
}

/**
 * Plume posée sur l'aile : on donne sa pointe (relevé), sa direction, sa longueur (mm) et
 * les hauteurs de sa base, de son milieu et de sa pointe.
 */
function plumeAile({ pointe, dir, L, W, h = [-1.5, 0, 1], roulis = 0.08, courbe: arc = 0, tombe = 0, ligne = null }) {
  const d = normer([dir[0], dir[1], 0]), l = L * MM / ECHELLE, e = [-d[1], d[0]];
  const a = (k, m) => [pointe[0] - d[0] * l * k + e[0] * m, pointe[1] - d[1] * l * k + e[1] * m];
  const b0 = pointAile(...a(1, 0), h[0]), bm = pointAile(...a(0.5, arc / ECHELLE * MM), h[1]), b2 = pointAile(...pointe, h[2]);
  const q = tendre(b0.p, bm.p, b2.p, b0.n, b2.n, { largeur: W * MM, roulis, tombe });
  // En travers, elle suit la nappe : ses deux bords s'y posent, et son bombé est celui de l'aile. Tangente à la nappe au seul rachis, une plume large en percerait la courbure.
  const larg = W * MM / ECHELLE, travers = k => { const g = pointAile(...a(k, larg)).p, dr = pointAile(...a(k, -larg)).p, c = pointAile(...a(k, 0)); return { s: normer(moins(g, dr)), creux: dot(moins(c.p, g.map((v, i) => (v + dr[i]) / 2)), c.n) / (W * MM) }; };
  const base = travers(0.75), milieu = travers(0.4), bout = travers(0.06), axe = normer(moins(b2.p, b0.p)), c = Math.cos(roulis), si = Math.sin(roulis);
  const incliner = v => { v = normer(plus(v, axe, -dot(v, axe))); return normer(plus(v.map(x => x * c), croix(v, axe), -si)); };
  q.s1 = incliner(bout.s); q.s0 = incliner(base.s);
  q.flexion = clamp(milieu.creux, 0, 0.26);
  q.hauteurs = [h[0], h[1], h[2] - tombe]; q.incline = roulis;
  if (ligne) { // obliquité de la pointe : avance le long de l'axe par unité de décalage latéral (vers le dos)
    const lat = [-d[1], d[0]], tl = ligne[0] * lat[0] + ligne[1] * lat[1];
    if (Math.abs(tl) > 1e-3) q.biais = clamp((ligne[0] * d[0] + ligne[1] * d[1]) / tl, -0.9, 0.9);
  }
  return q;
}
const tangenteDe = (f, w, e = 0.03) => { const a = f(w - e), b = f(w + e); return [b[0] - a[0], b[1] - a[1]]; };

/** Bézier passant par p0, m (milieu), p2 ; latéraux déduits des normales. */
function tendre(p0, m, p2, n0, n2, { largeur, roulis = 0, tombe = 0 }) {
  if (tombe) p2 = plus(p2, n2, -tombe * MM);
  const p1 = m.map((v, k) => 2 * v - (p0[k] + p2[k]) / 2);
  const d0 = normer(moins(p1, p0)), d2 = normer(moins(p2, p1));
  const lat = (d, n) => { const s = normer(croix(d, n)), nn = croix(s, d); return normer(plus(s.map(v => v * Math.cos(roulis)), nn, -Math.sin(roulis))); };
  return { p0, p1, p2, s0: lat(d0, n0), s1: lat(d2, n2), largeur, longueur: Math.hypot(...moins(p1, p0)) + Math.hypot(...moins(p2, p1)) };
}

// ── Galbe ────────────────────────────────────────────────────────────────────
let table = null;
/** Nappe lue dans une table (maille d'un millimètre et demi, interpolation cubique) : hauteur et normale. */
function nappe(x, y, o) {
  const M = 0.015;
  if (!table) {
    const [x0, y0] = P(50, 610), [x1, y1] = P(530, 230), nx = Math.ceil((x1 - x0) / M) + 1, ny = Math.ceil((y1 - y0) / M) + 1, z = new Float64Array(nx * ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) z[j * nx + i] = zAile(x0 + i * M, y0 + j * M);
    // assouplie sur quelques millimètres : une plume ne suit pas un pli plus serré qu'elle
    const lisser = pas => { for (let n = 0; n < 24; n++) for (let l = 0; l < z.length / (pas === 1 ? nx : ny); l++) { const n1 = pas === 1 ? nx : ny, o0 = pas === 1 ? l * nx : l; let a = z[o0]; for (let k = 1; k < n1 - 1; k++) { const i = o0 + k * pas, b = z[i]; z[i] = (a + 2 * b + z[i + pas]) / 4; a = b; } } };
    lisser(1); lisser(nx);
    table = { x0, y0, nx, ny, z };
  }
  const { x0, y0, nx, ny, z } = table, X = clamp((x - x0) / M, 1, nx - 2.001), Y = clamp((y - y0) / M, 1, ny - 2.001), i = Math.floor(X), j = Math.floor(Y), f = X - i, g = Y - j;
  const p = [], q = []; // valeur et pente de chaque ligne
  for (let l = -1; l < 3; l++) { const k = (j + l) * nx + i, a = z[k - 1], b = z[k], c = z[k + 1], d = z[k + 2], e = 2 * a - 5 * b + 4 * c - d, h = 3 * (b - c) + d - a; p.push(b + 0.5 * f * (c - a + f * (e + f * h))); q.push(0.5 * (c - a + f * (2 * e + 3 * f * h))); }
  const cub = ([a, b, c, d], t) => b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a))), pente = ([a, b, c, d], t) => 0.5 * (c - a + t * (2 * (2 * a - 5 * b + 4 * c - d) + 3 * t * (3 * (b - c) + d - a)));
  const zx = cub(q, g) / M, zy = pente(p, g) / M, n = 1 / Math.hypot(zx, zy, 1);
  o.z = cub(p, g); o.x = -zx * n; o.y = -zy * n; o.c = n;
  return o;
}
/** Résout A·x = b (A symétrique définie positive, en lignes), sur place. */
function resoudre(A, b) {
  const n = b.length;
  for (let i = 0; i < n; i++) for (let k = i + 1; k < n; k++) { const f = A[k][i] / A[i][i]; if (!f) continue; for (let j = i; j < n; j++) A[k][j] -= f * A[i][j]; b[k] -= f * b[i]; }
  for (let i = n - 1; i >= 0; i--) { for (let j = i + 1; j < n; j++) b[i] -= A[i][j] * b[j]; b[i] /= A[i][i]; }
  return b;
}
/** Hauteur voulue (mm) au-dessus de la nappe : parabole passant par la base, le milieu et la pointe ; le bord côté dos se glisse sous la voisine. */
const hauteurVoulue = ({ hauteurs: [h0, hm, h2], incline, largeur }, t, a) => h0 * (1 - t) * (1 - 2 * t) + 4 * hm * t * (1 - t) + h2 * t * (2 * t - 1) - (incline * a + 0.012 * a * a) * largeur / MM;
/**
 * Galbe d'une plume de l'aile repliée : l'écart, le long de sa normale, entre la lame simple (nervure en arc, creux uniforme) et la surface qui
 * épouse vraiment la nappe à la hauteur voulue. C'est un polynôme de t (degré 3) et de a (degré 2). Les plumes s'empilent alors en feuillets
 * minces sans jamais se couper, comme sur l'oiseau, là où des lames rigides devraient s'écarter de plusieurs millimètres.
 */
function galber(p) {
  const vu = p.vu ?? 0.4, E = [], o = {}, W = p.largeur, C = new Array(11).fill(0), base = (t, a) => [1, a, a * a, t, t * a, t * a * a, t * t, t * t * a, t * t * a * a, t * t * t, t * t * t * a];
  for (let i = 1; i <= 12; i++) {
    const t = i / 12, q = 1 - t, c = p.p0.map((v, k) => q * q * v + 2 * q * t * p.p1[k] + t * t * p.p2[k]), T = normer(p.p0.map((v, k) => q * (p.p1[k] - v) + t * (p.p2[k] - p.p1[k])));
    let S = p.s0.map((v, k) => q * v + t * p.s1[k]); S = normer(plus(S, T, -dot(S, T)));
    const N = croix(S, T), l = Math.max(0.15, largeurBarbes(p.type, Math.min(t, 0.97)));
    for (const j of [-1, -0.6, -0.25, 0, 0.25, 0.6, 1]) { const a = j * l, x = c.map((v, k) => v + S[k] * a * W - N[k] * a * a * p.cambrure * W + T[k] * a * W * (p.biais ?? 0) * t * t); E.push({ x, N, b: base(t, a), h: hauteurVoulue(p, t, a) * MM, d: 0, f: 0, t }); }
  }
  for (let passe = 0; passe < 5; passe++) for (const e of E) {
    nappe(e.x[0] + e.N[0] * e.d, e.x[1] + e.N[1] * e.d, o); const face = e.N[0] * o.x + e.N[1] * o.y + e.N[2] * o.c;
    e.f = lissage(0.12, 0.3, o.c) * lissage(0.3, 0.7, face) * lerp(0.08, 1, lissage(0.8 * vu - 0.12, 0.8 * vu + 0.06, e.t)); // là où la nappe se dérobe, la mesure ne vaut plus rien
    e.d = clamp(e.d + (e.h - (e.x[2] + e.N[2] * e.d - o.z) * o.c) / Math.max(face, 0.6), -0.09, 0.09);
  }
  const A = C.map((_, i) => C.map((_, j) => (i === j ? 2e-3 : 0)));
  for (const { b, d, f } of E) for (let i = 0; i < 11; i++) { C[i] += f * b[i] * d; for (let j = 0; j < 11; j++) A[i][j] += f * b[i] * b[j]; }
  p.galbe = resoudre(A, C);
  const k = AVANCE[p.zone], milieu = p.p0.map((v, i) => (v + 2 * p.p1[i] + p.p2[i]) / 4);
  p.avance = [...[p.p0, milieu, p.p2].map((q, i) => (k * p.hauteurs[i] + assise(q)) * MM), k * p.incline * W - W * MM * (PENTE_ASSISE[0] * (p.s0[0] + p.s1[0]) + PENTE_ASSISE[1] * (p.s0[1] + p.s1[1])) / 2];
}
/** Au tracé, l'écart entre feuillets est grossi d'autant ; ils peuvent ainsi rester minces comme sur l'oiseau. */
const AVANCE = { petite: 2.5, moyenne: 2.5, alule: 2.5, grande: 2.5, tertiaire: 3, secondaire: 3, couverturePrimaire: 3, primaire: 4 };
/** Avance commune (mm) à toute la pile en un point du relevé : un plan incliné, presque nul à l'épaule, qui garde les rémiges devant la queue et le flanc. */
const assise = q => -0.8 + 0.007 * (100 - q[0] / ECHELLE) + 0.012 * (333 - q[1] / ECHELLE), PENTE_ASSISE = [-0.007 / ECHELLE, -0.012 / ECHELLE];

/** De la plume du dessus à celle du dessous. */
const ETAGE = { petite: 0, moyenne: 1, alule: 2, grande: 3, tertiaire: 4, secondaire: 5, couverturePrimaire: 6, primaire: 7 };
const PLATE = new Array(11).fill(0); // galbe d'une plume du corps : rien que sa cambrure
/**
 * Relit la pile, maille par maille : partout, la plume qui doit être dessus passe-t-elle devant les autres ? Sinon, sa base, son milieu, sa pointe
 * ou l'un de ses bords avancent ou reculent au tracé d'une fraction de millimètre. Sa forme ne change pas.
 * @param {{ ordre?: Function, deplier?: Function, dessous?: object[] }} o  `ordre` : de la plume du dessus à celle du dessous ; `deplier` : rend les deux
 *   coordonnées de la maille et la hauteur d'un point (par défaut l'aile vue de profil) ; `dessous` : plumes déjà rangées, qui portent les autres sans bouger
 */
function ranger(plumes, { ordre = (a, b) => ETAGE[a.zone] - ETAGE[b.zone] || (ETAGE[a.zone] < 2 ? a.rang - b.rang : 0) || (a.zone === 'alule' ? b.w - a.w : a.w - b.w), deplier = null, dessous = [], maille = 0.007, marge = 0.10 * MM, limite = 2.5 * MM, passes = 60 } = {}) {
  const L = [...plumes.slice().sort(ordre), ...dessous], libres = plumes.length, mailles = new Map();
  L.forEach((p, n) => {
    const g = p.galbe ?? PLATE, A = p.avance ?? PLATE, mobile = n < libres ? 1 : 0, W = p.largeur, vues = new Map(), nt = Math.ceil(p.longueur / maille * 1.5), na = Math.ceil(2 * W / maille * 1.4);
    for (let i = 1; i <= nt; i++) {
      const t = i / nt, q = 1 - t, l = largeurBarbes(p.type, t); if (!(l > 0.02)) continue;
      const c = p.p0.map((v, k) => q * q * v + 2 * q * t * p.p1[k] + t * t * p.p2[k]), T = normer(p.p0.map((v, k) => q * (p.p1[k] - v) + t * (p.p2[k] - p.p1[k])));
      let S = p.s0.map((v, k) => q * v + t * p.s1[k]); S = normer(plus(S, T, -dot(S, T))); const N = croix(S, T), pile = A[0] * q * (1 - 2 * t) + 4 * A[1] * t * q + A[2] * t * (2 * t - 1);
      for (let j = 0; j <= na; j++) {
        const a = (j / na * 2 - 1) * l * 0.97, e = g[0] + a * g[1] + a * a * g[2] + t * (g[3] + a * g[4] + a * a * g[5] + t * (g[6] + a * g[7] + a * a * g[8] + t * (g[9] + a * g[10]))) - p.cambrure * a * a * W, d = a * W * (p.biais ?? 0) * t * t;
        let x = c[0] + S[0] * a * W + T[0] * d + N[0] * e, y = c[1] + S[1] * a * W + T[1] * d + N[1] * e, z = c[2] + S[2] * a * W + T[2] * d + N[2] * e;
        if (deplier) [x, y, z] = deplier([x, y, z]);
        z += pile - A[3] * a; const K = Math.round(x / maille) * 100003 + Math.round(y / maille), o = vues.get(K);
        if (o === undefined || z > o[0]) vues.set(K, [z, n, mobile * q * (1 - 2 * t), mobile * 4 * t * q, mobile * t * (2 * t - 1), -mobile * a]);
      }
    }
    for (const [K, v] of vues) { const m = mailles.get(K); if (m) m.push(v); else mailles.set(K, [v]); } // rangées dans l'ordre : la première est celle du dessus
  });
  // chaque maille mal rangée tire un peu sur les deux plumes qui s'y croisent, là où elles s'y croisent
  const o = new Float64Array(L.length * 4), M = [...mailles.values()].filter(m => m.length > 1 && m[0][1] < libres), haut = v => { const k = v[1] * 4; return v[0] + v[2] * o[k] + v[3] * o[k + 1] + v[4] * o[k + 2] + v[5] * o[k + 3]; };
  const tirer = (v, d) => { const k = v[1] * 4; for (let j = 0; j < 4; j++) o[k + j] = clamp(o[k + j] + d * v[2 + j], -limite, limite); };
  for (const m of M) for (const v of m) v.push(v[2] * v[2] + v[3] * v[3] + v[4] * v[4] + v[5] * v[5]);
  for (let passe = 0; passe < passes; passe++) for (const m of M) { const h = m[0]; for (let i = 1; i < m.length; i++) { const manque = marge - haut(h) + haut(m[i]); if (manque > 0) { const d = 0.5 * manque / Math.max(1e-3, h[6] + m[i][6]); tirer(h, d); tirer(m[i], -d); } } }
  for (let n = 0; n < libres; n++) for (let k = 0; k < 4; k++) L[n].avance[k] += o[n * 4 + k];
  return plumes;
}

/** Au tracé, l'arrière du corps, sa peau et la queue reculent de tant (mm) : le croupion reste sous les rémiges repliées et par-dessus les sus-caudales, le flanc passe sous la queue. */
export const reculArriere = (i, a) => lerp(2.6, lerp(3.5, 8, lissage(28.2, 29.4, i)), lissage(0.38, 0.46, a)) * lissage(26.2, 27.6, i) * (1 - lissage(0.72, 0.84, a));
/** Fait reculer au tracé une plume de l'arrière du corps, au moins autant que celles du rang d'avant, glissées sous l'aile. Vue par l'envers, elle ne bouge pas : elle est déjà sous les autres. */
function arriere(p) {
  let e = reculArriere(p.i ?? 0, p.a ?? 1); if (e <= 0) return false;
  e = Math.max(e, 3.5 * sousNappe(p.p0));
  p.avance = [0, 0, 0, -e * MM]; p.aile = 3; return true;
}
/**
 * Drape une plume du corps par-dessus l'aile : la poitrine et le flanc débordent sur le bord
 * d'attaque, les scapulaires sur le bord dorsal. Les points trop bas sont remontés sur la nappe.
 */
export function draper(p, { h = 1.1, hm = h * 0.75, partout = false } = {}) {
  if (Math.abs(p.p2[2]) < 0.08) { arriere(p); return p; }
  const sg = Math.sign(p.p2[2]), vers = v => [v[0], v[1], v[2] * sg];
  const p0 = vers(p.p0), p2 = vers(p.p2), c = vers(p.p1), m = p0.map((v, k) => (v + 2 * c[k] + p2[k]) / 4);
  // Tout le long du bord d'attaque et du poignet, la poitrine déborde sur l'aile ; plus bas, ou née sous l'aile,
  // la plume reste dessous. C'est l'un ou l'autre : une plume à moitié relevée traverserait les couvertures.
  const v = q => 633 - q[1] / ECHELLE;
  // Une plume qui devrait se soulever de plus d'un centimètre reste elle aussi sous l'aile : elle se dresserait.
  // Elle ne déborde que peu : huit millimètres à l'épaule, deux passé le poignet, où le bord de l'aile se découpe sur le flanc.
  const dessus = partout || (profondeurAile(p0) <= lerp(4, -8, lissage(318, 350, v(p0))) && profondeurAile(p2) <= lerp(19, 5, lissage(312, 352, v(p2))) && v(p0) < 430 && v(p2) < 440 && zAile(p2[0], p2[1]) - p2[2] < 0.10);
  const lever = (v, k) => {
    const w = partout ? 1 : lissage(-24, -2, profondeurAile(v));
    const d = Math.max(0, zAile(v[0], v[1]) + k * MM - v[2]) * w;
    v[2] += d;
    return d;
  };
  const baisser = (v, k) => {
    const q = inverser(tabH, tabB, NA, v[0], v[1]);
    if (q.d || q.t < 0.03 || q.t > 1.01) return 0;
    k = lerp(k, 11, lissage(0.03, 0.18, q.t) * lissage(0.28, 0.42, q.s) * (1 - lissage(0.70, 0.90, q.t))); // au cœur de l'aile, elle passe aussi sous la base des grandes plumes
    const d = Math.min(Math.max(0, v[2] - zAile(v[0], v[1]) + k * MM), Math.max(0, v[2] - zTorse(v[0], v[1]) + 1.4 * MM)); // jamais plus bas que la peau
    v[2] -= d;
    return d;
  };
  if (dessus) p.avance = [partout ? assise(p0) + 1.2 : 0, assise(m) + 2.2, assise(p2) + 3, 0].map(v => Math.max(0, v) * MM); else {
    p.dessous = sousNappe(p.p2);
    // glissée sous l'aile ou derrière elle, à l'arrière du flanc, une plume ne doit pas ressortir entre les rémiges
    const recul = q => -3.5 * MM * sousNappe(vers(q));
    if (!arriere(p) && p.dessous > 0) { p.avance = [recul(p0), recul(m), recul(p2), 0]; p.aile = sg > 0 ? 1 : 2; }
  }
  if (dessus) Object.assign(p, { aile: sg > 0 ? 1 : 2, os: sg > 0 ? OS.aileD : OS.aileG, rigide: [p0, m, p2].map(q => priseAile(q, true)) }); // posée sur l'aile, elle se soulève avec elle
  const ecart = dessus ? lever(m, hm) + lever(p2, h) : baisser(m, 2.6) + baisser(p2, 2.6); if (ecart <= 0) return p;
  if (dessus && !partout) p.largeur *= 1 + 0.35 * clamp(ecart / (4 * MM)); // soulevées, elles s'écartent : plus larges, elles se touchent encore
  const p1 = m.map((v, k) => 2 * v - (p0[k] + p2[k]) / 2);
  const e = 0.02, [x, y] = p2;
  const n = normer([-(zAile(x + e, y) - zAile(x - e, y)) / (2 * e), -(zAile(x, y + e) - zAile(x, y - e)) / (2 * e), 1]);
  const s1 = normer(croix(normer(moins(p2, p1)), n));
  const bout = vers(p2);
  return Object.assign(p, { nue: { p1: p.p1, p2: p.p2, s1: p.s1, bout }, p1: vers(p1), p2: bout, s1: sg > 0 ? s1 : [-s1[0], -s1[1], s1[2]] }); // `nue` : sa place sur le corps, quand l'aile s'en va
}

/** Au bas de la nuque, passé le bord dorsal, il n'y a pas d'aile sous le collier : une plume relevée s'y découperait seule. Elle se recouche avec ses voisines. */
export function recoucher(p) {
  if (!p.nue || profondeurAile(p.p2) < 10) return;
  const q = inverser(tabH, tabB, NA, p.p2[0], p.p2[1]); if (q.t > 0 || q.s < 0.1) return;
  const { p1, p2, s1 } = p.nue; for (const c of ['nue', 'avance', 'aile', 'os', 'rigide']) delete p[c];
  Object.assign(p, { p1, p2, s1, largeur: p.largeur / 1.35 });
}

/** Image miroir (aile gauche). Le latéral est recalculé : la droite de la plume change de côté. */
function miroir(p, os) {
  const m = v => [v[0], v[1], -v[2]], inv = v => [-v[0], -v[1], v[2]];
  return { ...p, p0: m(p.p0), p1: m(p.p1), p2: m(p.p2), s0: inv(p.s0), s1: inv(p.s1), miroir: !p.miroir, biais: -(p.biais ?? 0), biaisMotif: p.biaisMotif === undefined ? undefined : -p.biaisMotif, galbe: p.galbe?.map((v, i) => (i % 3 === 1 ? -v : v)), avance: p.avance?.map((v, i) => (i === 3 ? -v : v)), aile: 2, os };
}

// ── Relevé des rangs ─────────────────────────────────────────────────────────
const AVANT = [[430, 252], [452, 255], [476, 266], [494, 286], [504, 312], [506, 335], [501, 354], [488, 378]];
const BORD_AVANT = courbe([...AVANT.slice(0, 6), [499, 355]]); // d'où partent les rangs : de l'épaule au poignet
const BORD_CACHE = courbe([...AVANT, [474, 398], [456, 416], [432, 436]]); // jusque-là, l'aile se glisse sous les plumes de la poitrine et du flanc
const POINTES_GRANDES = courbe([[277, 391], [280, 408], [285, 428], [296, 450], [312, 467], [332, 478], [358, 483], [382, 474], [402, 458.5], [421, 441.5], [438, 423], [450, 405]]); // passé le milieu, c'est leur vexille externe qui dessine le bord de l'aile
const DIR_HAUT = [-0.75, 0.66], DIR_BAS = [-0.55, 0.835];
const direction = w => normer([lerp(DIR_HAUT[0], DIR_BAS[0], w), lerp(DIR_HAUT[1], DIR_BAS[1], w), 0]);

/** Largeur (mm) de la pointe pâle des grandes couvertures : étroite près du dos, large au milieu de l'aile. */
const CLAIR_GRANDES = spline([0, 0.1, 0.22, 0.4, 0.55, 0.7, 0.85, 1], [3.5, 8, 12.5, 15.5, 16, 15.5, 13.5, 11.5]);
const dirGrande = w => normer([lerp(-0.80, -0.62, w), lerp(0.60, 0.78, w), 0]);
/** Pointes des moyennes couvertures : le haut de la barre avant. Vers le poignet, elles remontent et laissent voir une bande étroite de grandes couvertures. */
const POINTES_MOYENNES = courbe([[297, 364], [303, 378], [315, 390], [329, 402], [346, 415], [366, 425], [385, 429], [403, 430.5], [418, 430], [433, 421], [446, 404], [457, 385], [466, 369]]);

/** Oriente le bord de chaque barre selon la ligne que dessinent, ensemble, les plumes du rang. */
function raccorderBarre(rang, max = () => 1.3) {
  const bords = rang.map(({ pointe, dir, clair }) => { const l = clair * MM / ECHELLE; return [pointe[0] - dir[0] * l, pointe[1] - dir[1] * l]; });
  rang.forEach(({ p, dir: d }, k) => {
    const a = bords[Math.max(0, k - 1)], b = bords[Math.min(rang.length - 1, k + 1)], g = [b[0] - a[0], b[1] - a[1]], tl = -g[0] * d[1] + g[1] * d[0];
    const m = Math.abs(tl) > 1e-3 ? clamp((g[0] * d[0] + g[1] * d[1]) / tl, -max(k), max(k)) : 0, t = 1 - rang[k].clair * MM / p.longueur;
    p.biaisMotif = (m - p.biais * t * t) / (1 - t * t); // le vexille est déjà cisaillé vers la pointe : le motif ne rattrape que le reste
  });
}

/** Aile droite complète. `r` : générateur aléatoire. */
function aileDroite(r) {
  const out = [];
  const N = s => r.normale() * s;
  const ajouter = (p, o) => out.push({ ...p, os: OS.aileD, aile: 1, rigide: [1, 1, 1], graine: r(), miroir: false, ...o, cambrure: p.flexion });

  // Petites et moyennes couvertures : treize rangs tuilés, du bord d'attaque vers l'arrière, de plus en plus grands.
  // Vers le poignet, la nappe se resserre : un rang sur deux s'y perd, puis trois sur quatre.
  const NR = 13, pas = Array.from({ length: NR }, (_, j) => lerp(3.6, 9.6, (j / (NR - 1)) ** 0.9)), cumul = [0];
  for (let j = 1; j < NR; j++) cumul[j] = cumul[j - 1] + pas[j];
  for (let j = 0; j < NR; j++) {
    const f = cumul[j] / cumul[NR - 1], rang = x => { const c = BORD_AVANT(x), d = POINTES_MOYENNES(x); return [lerp(c[0], d[0], f), lerp(c[1], d[1], f)]; };
    let long = 0; for (let i = 0; i < 20; i++) { const a = rang(i / 20), b = rang((i + 1) / 20); long += Math.hypot(b[0] - a[0], b[1] - a[1]) * ECHELLE / MM; }
    const n = Math.round(lerp(19, 11, (j / (NR - 1)) ** 0.8)), W = 1.12 * long / n;
    for (let k = 0; k < n; k++) {
      const w = clamp((k + 0.5 + (j % 2 ? 0.25 : -0.25)) / n + N(0.007)), a = BORD_AVANT(w), b = POINTES_MOYENNES(w);
      let s = pas[j] / cumul[NR - 1] * Math.hypot(b[0] - a[0], b[1] - a[1]) * ECHELLE / MM, saut = 1; // découvert de ce rang, ici (mm)
      while (s * saut < 0.62 * pas[j] && saut < 4) saut *= 2;
      if ((NR - 1 - j) % saut) continue;
      s = Math.max(s * saut, 3.2);
      const pointe = [lerp(a[0], b[0], f) + N(0.9), lerp(a[1], b[1], f) + N(0.9)], dw = direction(w), ecart = v => v * (1 + 0.9 * lissage(1.8, 2.4, Math.abs(v))) * 0.035, dir = [dw[0] + ecart(N(1)), dw[1] + ecart(N(1))]; // une sur trente est un peu de travers
      const bas = lissage(0.58, 0.74, w) * (0.35 * f + 0.11 * Math.max(0, (w - 0.62) * n)); // au poignet, où les rangs convergent, chaque plume se glisse sous celles du dessus
      const L = (3.0 * s + 3) * (1 + N(0.04)), leve = r() < 0.06 ? 0.18 + 0.17 * r() : 0; // ici et là, une plume se soulève un peu
      const p = plumeAile({ pointe, dir, L, W: Math.min(W, 0.42 * L) * (1 + N(0.05)), h: [-1.0 - L * 0.009 - bas, -0.26 - bas, lerp(0.12, 0.28, lissage(0, 0.25, f)) + N(0.035) + leve - bas], roulis: 0.036 + N(0.006), ligne: tangenteDe(rang, w) });
      p.biais *= 0.75;
      ajouter(p, { type: 'couverture', zone: j === NR - 1 ? 'moyenne' : 'petite', rang: f, w, vu: 1 - s / (p.longueur / MM), bord: profondeurAile(p.p2), ...origine(p), ...liaison(p) });
    }
  }

  // Grandes couvertures : la première barre noire est peinte sur leur moitié terminale
  const nG = 15, rangG = [], rangT = [];
  for (let k = 0; k < nG; k++) {
    const w = (k + 0.5) / nG, pt = POINTES_GRANDES(w), au = lissage(0.52, 0.72, w), m = Math.max(0, k - 8); // au poignet, chacune se glisse sous sa voisine du dessus : seul leur flanc dépasse
    const dw = dirGrande(w);
    const pointe = [pt[0] + N(0.5), pt[1] + N(0.5)], dir = normer([dw[0] + N(0.012), dw[1] + N(0.012), 0]), clair = CLAIR_GRANDES(w) * (1 + N(0.03));
    const p = plumeAile({ ligne: tangenteDe(POINTES_GRANDES, w), pointe, dir, L: lerp(52, 45, w) * (1 - 0.30 * lissage(0.6, 1, w)), W: lerp(10.6, 8.8, w) * (1 - 0.40 * lissage(0.70, 1, w)), h: [lerp(-1.35, -1.0, au) - 0.30 * m, lerp(-0.42, -0.56, au) - 0.30 * m, lerp(0.05, -0.46, au) - 0.30 * m], roulis: 0.05 });
    p.biais = lerp(p.biais, 0.35, lissage(0.55, 0.75, w)); // au poignet, le rang court dans le sens des plumes : leur bout redevient arrondi
    rangG.push({ p, pointe, dir, clair });
    p.clair = clair; { let d = Infinity; for (let i = 0; i <= 40; i++) { const m = POINTES_MOYENNES(i / 40), du = m[0] - pointe[0], dv = m[1] - pointe[1], l = -(du * dir[0] + dv * dir[1]), e = Math.abs(du * dir[1] - dv * dir[0]); if (e < 8) d = Math.min(d, l); } p.vu = clamp(1 - (d < Infinity ? d : 40) * ECHELLE / p.longueur, 0.1, 0.8); } // où s'arrêtent, sur elle, les moyennes couvertures
  }
  raccorderBarre(rangG, k => 1.3 * (1 - 0.8 * lissage(0.6, 0.8, (k + 0.5) / nG)));
  rangG.forEach(({ p }, k) => ajouter(p, { type: 'couverture', zone: 'grande', w: (k + 0.5) / nG, bord: profondeurAile(p.p2) }));

  // Tertiaires : larges, en éventail serré au-dessus des secondaires
  const ter = [[246, 425], [235, 436], [226, 449.5], [225, 464], [234, 475]];
  const ligneTer = courbe(ter);
  ter.forEach((pt, k) => {
    const p = plumeAile({ ligne: tangenteDe(ligneTer, clamp(k / 4, 0.05, 0.95)), pointe: pt, dir: [-0.79 + 0.008 * k, 0.61 + 0.010 * k], L: 74 + 3 * k, W: 11.4, h: [-1.4 - 0.05 * k, -0.60 - 0.06 * k, -0.15 - 0.06 * k], roulis: 0.025 });
    p.biais *= 0.7;
    p.clair = [6, 12, 14, 13.5, 9][k];
    rangT.push({ p, pointe: pt, dir: normer([-0.79 + 0.008 * k, 0.61 + 0.010 * k, 0]), clair: p.clair });
  });
  raccorderBarre(rangT, () => 0.3);
  rangT.forEach(({ p }, k) => ajouter(p, { type: 'secondaire', zone: 'tertiaire', w: k / 4, rang: k }));

  // Secondaires, de S7 (dessus) à S1 (dessous) : leurs bouts noirs dépassent sous les grandes couvertures, en lames
  // presque parallèles ; le bord inférieur du croissant n'est pas une file de pointes, mais le flanc de S1.
  // [pointe u, v ; direction ; demi-largeur ; flèche], calées sur la photographie. Ne pas les allonger : elles perceraient les couvertures.
  const sec = [
    [243.2, 445.1, -0.861, 0.509, 14.2, -3.6], [244.3, 444.1, -0.915, 0.404, 14.8, -3.1], [246.7, 446.5, -0.914, 0.406, 15.1, -4.2],
    [254.6, 448.3, -0.948, 0.318, 14.7, -3.8], [263, 455.2, -0.954, 0.300, 13.8, -3.2], [272.8, 460.6, -0.939, 0.344, 13.7, -3.3], [271.5, 477.7, -0.919, 0.394, 13.1, -1.9],
  ];
  sec.forEach(([u, v, du, dv, W, fleche], k) => {
    const p = plumeAile({ pointe: [u, v], dir: [du, dv], L: 48, W, courbe: fleche, h: [-1.9 - 0.05 * k, -0.98 - 0.07 * k, -0.60 - 0.07 * k], roulis: 0.025 });
    ajouter(p, { type: 'secondaire', zone: 'secondaire', w: k / (sec.length - 1), rang: k });
  });

  // Primaires : p1 (interne, au-dessus) → p10 (externe, au-dessous). Toutes naissent sur la main, repliée le long du bord inférieur ;
  // c'est le vexille de p10, non son rachis, qui dessine ce bord.
  const pri = [[238, 474, 10.0], [219, 480, 10.0], [198, 487, 9.9], [175, 495.5, 9.7], [150, 506, 9.4], [125, 518, 9.1], [103, 532, 8.8], [85, 547, 8.4], [71, 562, 8.0], [63, 576, 7.6]]; // pointe u, v, demi-largeur
  // Elles s'empilent en feuillets parallèles : la même hauteur en un même lieu, moins un cran par plume. Deux lames voisines ne se coupent jamais.
  const feuillet = (D, k) => -2.25 + 0.0155 * D - 4.5e-5 * D * D - k * (0.06 + 0.0002 * D);
  pri.forEach(([u, v, W], k) => {
    const w = k / 9, base = [lerp(434, 410, w), lerp(362, 441, w)], d = [u - base[0], v - base[1]], L = Math.hypot(...d) * ECHELLE / MM;
    const p = plumeAile({ pointe: [u, v], dir: d, L, W, h: [feuillet(0, k), feuillet(L / 2, k), feuillet(L, k)], roulis: 0.02, courbe: lerp(-2, -3.8, w) });
    ajouter(p, { type: 'primaire', zone: 'primaire', w, rang: k });
  });

  // Main : l'alule longe le bord inférieur depuis le poignet, posée sur le bout des grandes couvertures ; les couvertures
  // primaires, elles, restent dessous tant que l'aile est fermée.
  const alule = [[430, 430, 49, 2.9], [443, 418, 41, 2.8], [456, 406, 33, 2.7], [468, 393, 25, 2.6]]; // pointe u, v, longueur, demi-largeur ; la plus longue est dessous
  alule.forEach(([u, v, L, W], k) => {
    const p = plumeAile({ pointe: [u, v], dir: [-0.62 + 0.04 * k, 0.80], L, W, h: [-1.6, -0.85 + 0.10 * k, -0.62 + 0.10 * k], roulis: 0.03, courbe: -2.4 + 0.4 * k });
    ajouter(p, { type: 'longue', zone: 'alule', w: k / 3, rang: k, bord: profondeurAile(p.p2) });
  });
  for (let k = 0; k < 9; k++) {
    const w = k / 8, b = [lerp(434, 412, w), lerp(364, 436, w)], q = pri[k], d = normer([q[0] - b[0], q[1] - b[1], 0]), L = lerp(34, 44, w);
    const p = plumeAile({ pointe: [b[0] + d[0] * L * MM / ECHELLE, b[1] + d[1] * L * MM / ECHELLE], dir: d, L, W: lerp(7.4, 5.4, w), h: [-2.0 - 0.03 * k, -1.65 - 0.03 * k, -1.50 - 0.03 * k], roulis: 0.02 });
    ajouter(p, { type: 'longue', zone: 'couverturePrimaire', w, rang: k });
  }

  out.forEach(galber);
  return ranger(out);
}

/** Une aile, droite ou gauche. On en tire deux à la suite : l'oiseau n'est pas son propre reflet. */
export const aile = (r, gauche) => (gauche ? aileDroite(r).map(p => miroir(p, OS.aileG)) : aileDroite(r));

/** Déroule le dos autour d'un axe pris 45 mm sous l'échine : le long du corps, autour de lui, distance à l'axe. */
const derouler = (() => {
  const [A, B] = [18, 24].map(i => { const { T, B } = section(uSection(i)), l = Math.hypot(B[0] - T[0], B[1] - T[1]); return T.map((v, k) => v + (B[k] - v) * 45 * MM / l); });
  const l = Math.hypot(B[0] - A[0], B[1] - A[1]), a = [(B[0] - A[0]) / l, (B[1] - A[1]) / l], h = a[0] < 0 ? [a[1], -a[0]] : [-a[1], a[0]];
  return ([x, y, z]) => { const dx = x - A[0], dy = y - A[1], u = dx * h[0] + dy * h[1]; return [dx * a[0] + dy * a[1], Math.atan2(z, u) * 45 * MM, Math.hypot(u, z)]; };
})();

// ── Scapulaires : posées sur le dos, par-dessus le bord dorsal des ailes ─────
const DEVANT = 20.5; // section jusqu'où va la quinconce, au ras du collier
/** `ailes`, `corps` : les plumes déjà posées, sur lesquelles les scapulaires se couchent. Celles marquées `superflue` ne servent qu'au tirage. */
export function scapulaires(r, ailes = [], corps = []) {
  const out = [], places = new Map(); // du dessus au dessous : de l'avant vers l'arrière et, côte à côte, de l'échine vers l'aile
  const poser = (cote, i, a, L, W, w, h, deviation, place, tirage = r) => {
    const phi = cote > 0 ? a : 2 * Math.PI - a, brute = plumeCorps({ u: uSection(i), phi }, tirage, { L, W, h: 1.4, enfoncement: -0.006, deviation: cote * deviation, vrille: 0.03 });
    const e = lissage(18.6, DEVANT, i), ras = 1.9 * lissage(0.45, 0.85, w) * lissage(19.8, 21, i), p = draper(brute, { h: lerp(-0.4, h + 0.5, e) - ras, hm: lerp(-0.9, h - 1.1, e), partout: true }); // en tuiles : chacune monte vers sa pointe ; les premières se glissent sous le collier, qui recule de deux centimètres quand le cou se redresse
    const tard = lissage(20, 21.2, i), etage = [lerp(-3, 0.4, tard), lerp(0.5, 3.4, tard), lerp(5, 7.5, tard)]; // les dernières passent franchement devant les tertiaires
    p.avance = [p.p0, p.p1, p.p2].map((q, k) => Math.max(0, assise(q) + 1.2 + etage[k] * lerp(0.5, 1, e) + 0.4 * (1 - w) - 1.6 * (1 - e)) * MM).concat(0); p.aile = cote > 0 ? 1 : 2;
    out.push({ ...p, ...liaison(p, true), type: 'couverture', zone: 'scapulaire', os: cote > 0 ? OS.aileD : OS.aileG, w, vu: 0.62, cambrure: 0.09, miroir: tirage() < 0.5 });
    places.set(out.at(-1), place);
  };
  // elles s'arrêtent avant le haut de la barre avant, qu'elles cacheraient
  const rangs = 8, parRang = 12;
  for (const cote of [1, -1]) for (let j = rangs - 1; j >= 0; j--) for (let k = 0; k < parRang; k++) {
    const i = lerp(17.9, 21.5, (k + (j % 2) * 0.5) / parRang) + 0.045 * r.normale(), a = lerp(0.088, 0.70, j / (rangs - 1)) + 0.008 * r.normale(), e = clamp((i - 17.9) / 3.8);
    poser(cote, i, Math.max(0.03, a), lerp(17, 33, e) * (1 + 0.04 * r.normale()), lerp(5.0, 8.2, e), j / (rangs - 1), 0.9 + 0.30 * (rangs - 1 - j) / rangs, 0.04 + 0.05 * j / rangs, lerp(17.9, 21.5, (k + (j % 2) * 0.5) / parRang) + 0.012 * j);
  }
  // manteau : le long de l'échine, il ferme le dos entre les deux ailes
  for (let k = 0; k < 34; k++) for (const cote of k % 3 ? [1, -1] : [1]) {
    const i = 18.2 + 5.4 * k / 33 + 0.04 * r.normale(), e = clamp((i - 18) / 4), n = k % 3;
    if (n === 2 && i > 21.2 || n === 1 && i > 22.7) continue; // plus loin, elle retomberait sur les tertiaires
    poser(cote, i, [0.004, 0.055, 0.135][n] + (n ? 0.01 * r.normale() : 0), lerp(17, 31, e) * (1 + 0.04 * r.normale()), lerp(5.4, 8.6, e), 0.35 * n, 1.45, 0.02, 18.2 + 5.4 * k / 33 - 0.03);
  }
  // Au ras du collier, ces rangs serrés s'empileraient à dix dans deux millimètres et se couperaient les uns les autres. Une quinconce lâche les remplace :
  // à chaque place une seule plume, entière et ronde. Celles en trop restent tirées, pour que l'arrière du dos, la queue et les cuisses gardent leur tirage.
  const n = out.length, h = alea(3), PAS = 0.55, ECART = 0.20;
  for (let k = 0; k < 5; k++) for (let m = -3; m <= 3; m++) {
    const f = (m + (k % 2) / 2) * ECART, w = Math.abs(f) / 0.70, l = 17.95 + k * PAS, i = l + 0.05 * h.normale(), e = clamp((i - 17.9) / 3.8); if (w > 1) continue;
    poser(f < 0 || !f && k % 4 ? -1 : 1, i, Math.max(0.004, Math.abs(f + 0.012 * h.normale())), lerp(17, 33, e), lerp(5.6, 9.2, e), w, lerp(1.3, 0.95, w), 0.03, l + 0.1 * w, h);
  }
  const neuves = out.splice(n); out.forEach((p, k) => { if (p.i < DEVANT) out[k] = neuves.pop() ?? Object.assign(p, { superflue: true }); });
  // la marge est large : entre l'aile, le cou et le vent, chacune bouge un peu pour son compte
  const dessous = [...ailes.filter(p => p.zone === 'petite' || p.zone === 'moyenne' || p.zone === 'grande' || p.zone === 'tertiaire'), ...corps.filter(p => p.type !== 'collier' && p.i > 17 && p.i < 24.5 && p.a < 0.3)];
  ranger(out.filter(p => !p.superflue), { ordre: (a, b) => places.get(a) - places.get(b), deplier: derouler, marge: 0.5 * MM, limite: 4 * MM, dessous });
  return out;
}

// Profil de la gaine (mm, repère de la queue) : dessus, dessous, demi-largeur
const DESSUS = spline([-35, -10, 5, 25, 45, 70], [8.5, 6.5, 5.6, 4.2, 2.6, 1.6]);
const DESSOUS = spline([-35, -10, 5, 20, 35, 50, 70], [-24, -20, -16, -11.5, -8.5, -7.0, -6.2]);
const COTE = spline([-35, -10, 5, 25, 45, 70], [23, 19, 16.5, 15.5, 16, 17]);

// ── Queue ────────────────────────────────────────────────────────────────────
// Douze rectrices empilées, R1 au-dessus. Pliée, la queue ne montre qu'une R1 entière et la lisière des suivantes.
const RECTRICES = [
  // demi-largeur, milieu du vexille à la base et au bout (mm depuis l'axe), hauteur sous R1 à la base et au bout, raccourci, pente du toit, cambrure
  [14.6, 0.3, 2.55, 0, 0, 0, 0.027, 0.05], [14.8, 0.6, 4.76, 0.275, 0.85, 1.2, 0.081, 0.13], [14.4, 1, 6.97, 0.55, 1.85, 2.8, 0.149, 0.21], [13.8, 2, 9.09, 0.85, 2.95, 4.6, 0.221, 0.28], [13.2, 3, 10.96, 1.175, 4.15, 6.6, 0.288, 0.33], [11.8, 3.6, 12.41, 1.5, 5.4, 9.4, 0.351, 0.36],
];
const QUEUE = (() => {
  const base = [...P(205, 513), 0], bout = [...P(59, 607), 0], axe = normer(moins(bout, base));
  return { base, bout, axe, haut: [axe[1], -axe[0], 0], portee: Math.hypot(...moins(bout, base)) / MM };
})();
/** Au bout du corps, qui s'effile, les plumes du flanc et du dessous convergeraient : elles prennent la direction de la queue. */
export function alignerQueue(p, i) {
  const k = lissage(28.8, 30.6, i), pas = (a, b) => { const d = moins(b, a), l = Math.hypot(...d); return normer(d.map((v, j) => lerp(v / l, QUEUE.axe[j], k))).map(v => v * l); };
  const a = pas(p.p0, p.p1), b = pas(p.p1, p.p2); p.p1 = plus(p.p0, a); p.p2 = plus(p.p1, b);
  const d = normer(b), s1 = moins(p.s1, d.map(v => v * dot(p.s1, d))); p.s1 = normer(s1);
  return p;
}
/** Charnière de l'éventail : la queue s'ouvre autour d'un axe vertical planté dans sa base. */
export const EVENTAIL = { centre: plus(QUEUE.base, QUEUE.axe, -0.10), axe: QUEUE.haut, amplitude: 1.05 };
export function queue(r) {
  const out = [], { base, axe, haut, portee } = QUEUE, lat = [0, 0, 1];
  const pose = (x, y, z) => plus(plus(plus(base, axe, x * MM), haut, y * MM), lat, z * MM);
  for (let k = 0; k < 6; k++) for (const s of [1, -1]) { // s > 0 : côté droit
    const [W, zb, zt, yb, yt, court, toit] = RECTRICES[k], L = 104 - court + 0.6 * r.normale(), g = s < 0 ? 0.28 : 0;
    const x0 = portee - 104, y0 = -1.0 - yb - g, y2 = -1.5 - yt - g + 0.25 * r.normale(); // les côtés s'inclinent en toit
    const p0 = pose(x0, y0 - 1.8, s * zb), m = pose(x0 + L * 0.5, (y0 + y2 + 0.5) / 2 + 1.1, s * lerp(zb, zt, 0.5)), p2 = pose(x0 + L, y2, s * (zt + 0.4 * r.normale()));
    const n = normer(plus(haut, lat, s * toit));
    const q = tendre(p0, m, p2, n, n, { largeur: W * MM });
    out.push({ ...q, os: OS.queue, rigide: [1, 1, 1], type: 'rectrice', zone: 'rectrice', rang: k, w: k / 5, creux: RECTRICES[k][7], aile: 3, avance: [0, 0, 0].fill(((2.5 - k) * 0.4 - (s < 0 ? 0.2 : 0)) * MM).concat(-5 * MM), miroir: s < 0, eventail: s * (k + 0.5) / 5.5, graine: r() });
  }
  // Sus-caudales et sous-caudales : elles gainent la base de la queue, dans le prolongement du corps
  const gaine = (x, a, dr) => {
    const yd = DESSUS(x) + dr * Math.max(0, Math.cos(a)), yv = DESSOUS(x) + dr * Math.min(0, Math.cos(a)), z = COTE(x) + dr;
    return pose(x, (yd + yv) / 2 + Math.cos(a) * (yd - yv) / 2, Math.sin(a) * z);
  };
  const rangs = [
    // x de la base (mm), nombre, longueur, angle central, demi-ouverture
    [-30, 7, 32, 0, 1.25], [-20, 6, 34, 0, 1.1], [-9, 5, 36, 0, 0.9],
    [-36, 8, 34, Math.PI, 1.35], [-25, 8, 36, Math.PI, 1.3], [-14, 7, 38, Math.PI, 1.2], [-4, 6, 40, Math.PI, 1.0],
  ];
  rangs.forEach(([x, n, L, a0, da], j) => {
    for (let k = 0; k < n; k++) {
      const c = (k - (n - 1) / 2) / ((n - 1) / 2), a = a0 + c * da + 0.05 * r.normale(), LL = L * (1 + 0.05 * r.normale()), x0 = x + 1.5 * r.normale();
      const e = 0.38 * Math.abs(k - (n - 1) / 2) + (c < 0 ? 0.19 : 0) + (a0 || j > 1 ? 0 : 3.5); // tuilage : celle du milieu couvre ses voisines ; les deux premiers rangs restent couchés sous le croupion blanc
      const n0 = normer(moins(gaine(x0, a, 1), gaine(x0, a, 0))), n2 = normer(moins(gaine(x0 + LL, a, 1), gaine(x0 + LL, a, 0)));
      const q = tendre(gaine(x0, a, -2.6 - 0.3 * e), gaine(x0 + LL * 0.5, a, 0.3 - e), gaine(x0 + LL, a, 1.1 - e), n0, n2, { largeur: 7.8 * MM * (1 + 0.05 * r.normale()), roulis: 0.025 * r.normale() });
      const lie = lissage(-30, 6, x0);
      out.push({ ...q, os: OS.queue, rigide: [lerp(0.6, 1, lie), 1, 1], chaine: [-1, -1, -1], eventail: (a0 ? 0.45 : 0.15) * Math.sin(a) * lissage(-26, 0, x0), ...(a0 ? {} : { aile: 3, avance: [-6 * MM, -1.6 * MM, 0, (-4 - 0.2 * j - 0.1 * e) * MM] }), type: 'longue', zone: a0 ? 'sousCaudale' : 'susCaudale', w: Math.abs(c), rang: j, miroir: r() < 0.5, graine: r() });
    }
  });
  return out;
}

// ── Croupion : entre les ailes, une couche de petites plumes blanches, deux à trois fois plus serrées que celles du dos ──
/** Distance signée de `v` au fourreau que font les couvertures sur la base de la queue, et sa normale. */
function fourreau(v) {
  const q = moins(v, QUEUE.base), x = dot(q, QUEUE.axe) / MM, A = (DESSUS(x) - DESSOUS(x)) / 2, C = COTE(x), ey = (dot(q, QUEUE.haut) / MM - DESSUS(x) + A) / A, ez = q[2] / MM / C, l = Math.hypot(ey / A, ez / C) || 1e-6, r = Math.hypot(ey, ez);
  return { d: r * (r - 1) / l * MM, n: normer(plus(QUEUE.haut.map(h => h * ey / A), [0, 0, 1], ez / C)) };
}
/** Amène `v` à la hauteur `h` (mm) au-dessus de la nappe du croupion : le corps, puis, sans marche, le fourreau de la queue, dont ses dernières plumes recouvrent la racine. */
function poserCroupion(v, h, depart) {
  let c, n; for (let k = 0; k < 4; k++) {
    c = pied(v, depart); depart = [c.u, c.phi]; const g = fourreau(v), dg = g.d - 2 * MM, w = clamp(0.5 + 0.5 * (dg - c.d) / (4 * MM));
    n = normer(c.n.map((v, j) => lerp(g.n[j], v, w))); v = plus(v, n, h * MM - lerp(dg, c.d, w) + 4 * MM * w * (1 - w));
  }
  return { x: v, n, u: c.u, phi: c.phi };
}
export function croupion(r) {
  const out = [];
  for (let u = uSection(25.6), j = 0; u < uSection(32.8); j++) {
    const c = auCroupion(indice(u), 0), rang = lerp(6.5, 4.2, c) * MM;
    for (const cote of [1, -1]) for (let phi = j % 2 ? 0 : null, k = 0; k < 40; k++) {
      const pas = lerp(5.4, 3.2, c) * MM / Math.hypot(...repere(u, phi ?? 0.05, 0).dp); phi = phi === null ? pas / 2 : phi + (k ? pas : 0);
      if (phi > 0.44 * Math.PI) break; if (!k && !phi && cote < 0) continue;
      const u0 = u + 0.16 * rang * r.normale() / Math.hypot(...repere(u, phi, 0).du), f0 = cote * phi + 0.14 * pas * r.normale(), g = region(u0, f0), w = auCroupion(g.i, g.a), bas = lissage(0.3, 0.4, g.a), L = lerp(g.L, 17, w) * (1 + 0.06 * r.normale()) * MM, dev = 0.05 * r.normale();
      const sens = U => { const d = normer(flux(U.u, U.phi).map((v, k) => lerp(v, QUEUE.axe[k], lissage(28, 31, indice(U.u))))); return normer(plus(d, croix(U.n, d), dev)); };
      const A = poserCroupion(point(u0, f0, 0), lerp(-1.8, -7, bas), [u0, f0]), B = poserCroupion(plus(A.x, sens(A), L / 2), lerp(-0.9, -4, bas), [A.u, A.phi]), C = poserCroupion(plus(B.x, sens(B), L / 2), lerp(-0.1, -1.6, bas), [B.u, B.phi]);
      const p = { ...tendre(A.x, B.x, C.x, A.n, C.n, { largeur: lerp(g.W, 5.6, w) * (1 + 0.06 * r.normale()) * MM, roulis: 0.02 * r.normale() }), os: OS.queue, rigide: [A, B, C].map(U => lissage(uSection(27.5), 1, U.u)), chaine: [-1, -1, -1], u: u0, phi: f0, i: g.i, a: g.a, graine: r(), miroir: r() < 0.5 };
      const teinte = [0.6, 1].map(t => indice(avancer(u0, f0, t * L - lerp(23, 19.5, lissage(30, 32.5, g.i)) * MM, 4)[0])), libre = 1 - 0.85 * lissage(5, 11, Math.abs(A.x[2]) / MM);
      out.push(Object.assign(draper(p), { dessous: 0, type: 'corps', zone: 'croupion', teinte, libre }));
    }
    u += rang / Math.hypot(...repere(u, 0.5, 0).du);
  }
  return out;
}

// ── Culottes : plumes du tibia ───────────────────────────────────────────────
const CULOTTE = spline([-0.2, 0, 0.3, 0.58, 0.78, 0.92, 1.0, 1.12], [17, 15.4, 11.4, 7.6, 5.9, 5.3, 4.8, 3.4]); // rayon (mm) du genou à la cheville, qu'elle recouvre
const devant = t => 1 - 0.10 * (1 - lissage(0.18, 0.55, t)); // en haut, la cuisse est aplatie vers l'avant : le ventre la cache
const JAMBE = {};
export function jambe(cote) {
  if (JAMBE[cote]) return JAMBE[cote];
  const g = REPOS.genou[cote].toArray(), c = REPOS.cheville[cote].toArray(), haut = plus(g, [-0.03, 0.10, cote === 'D' ? -0.10 : 0.10]), axe = normer(moins(c, haut));
  const e1 = normer(croix(axe, [0, 0, 1])); // e1 : avant/arrière, e2 : côté
  return JAMBE[cote] = { haut, axe, Lx: Math.hypot(...moins(c, haut)), bas: normer(moins(REPOS.pied[cote].toArray(), c)), e1, e2: croix(axe, e1) };
}

// Le ventre et la cuisse se fondent par un congé : leurs plumes marchent sur une seule et même nappe, et la culotte sort du ventre sans couture.
const CONGE = 0.15;
let SEMIS = null;
/** Pied de la perpendiculaire abaissée de `v` sur le corps : distance signée, normale et place (u, φ). */
function pied(v, depart) {
  let [u, phi] = depart ?? [];
  if (!depart) {
    SEMIS ??= Array.from({ length: 27 * 40 }, (_, k) => { const u = uSection(19 + 0.5 * Math.floor(k / 40)), phi = (k % 40) / 40 * 2 * Math.PI; return [u, phi, point(u, phi, 0)]; });
    let b = Infinity; for (const [a, c, p] of SEMIS) { const d = (p[0] - v[0]) ** 2 + (p[1] - v[1]) ** 2 + (p[2] - v[2]) ** 2; if (d < b) { b = d; u = a; phi = c; } }
  }
  for (let k = 0; k < 3; k++) { const R = repere(u, phi, 0), [a, b] = resoudre2(R.du, R.dp, moins(v, R.p)); u = clamp(u + clamp(a, -0.04, 0.04)); phi += clamp(b, -0.4, 0.4); }
  const R = repere(u, phi, 0); return { d: dot(moins(v, R.p), R.n), n: R.n, u, phi };
}
/** Distance de `v` à la réunion adoucie du corps et de la cuisse ; `w` : part de la cuisse. */
export function reunion(v, J, depart) {
  const c = pied(v, depart), q = moins(v, J.haut), t = dot(q, J.axe) / J.Lx, x = dot(q, J.e1), kx = 1.10 * (x < 0 ? devant(t) : 1), ex = x / kx, ey = dot(q, J.e2) / 0.94, r = Math.hypot(ex, ey) || 1e-6;
  const g = J.e1.map((v, k) => v * ex / r / kx + J.e2[k] * ey / r / 0.94), lg = Math.hypot(...g), dc = (r - CULOTTE(clamp(t, -0.2, 1.12)) * MM) / lg + Math.max(0, -0.12 - t) * J.Lx; // au-dessus du genou, la cuisse se perd dans le corps
  const h = clamp(0.5 + 0.5 * (dc - c.d) / CONGE);
  return { f: lerp(dc, c.d, h) - CONGE * h * (1 - h), n: normer(c.n.map((v, k) => lerp(g[k] / lg, v, h))), w: 1 - h, corps: c, dc };
}
/** Amène `v` à la hauteur voulue au-dessus de cette nappe. */
function poserSur(v, hauteur, J, depart) {
  let x = v, U; for (let k = 0; k < 5; k++) { U = reunion(x, J, depart); depart = [U.corps.u, U.corps.phi]; x = plus(x, U.n, hauteur(U.w) - U.f); }
  return { ...U, x };
}

/** Part de la jambe dans le mouvement d'un point : la même loi pour toutes les plumes du raccord, qui glissent ainsi d'un bloc. */
const prise = U => lissage(0.04, 0.96, U.w);
/** Vrai si la plume tendue entre ces trois points ne se plie pas. */
const droite = (a, b, c) => dot(normer(moins(b, a)), normer(moins(c, b))) > 0.72;
/** Trois points d'une plume qui part de `p0` et marche sur la nappe ; `sens` : direction voulue tant qu'on est sur le corps (à défaut, celle du plumage). */
function marcher(p0, sens, pas, H, J, ecart = 0) {
  const vers = (U, d) => { d = normer(d ?? flux(U.corps.u, U.corps.phi)); const v = normer(d.map((v, k) => lerp(v, J.axe[k], lissage(0.15, 0.85, U.w)))); return ecart ? normer(plus(v, croix(U.n, v), ecart)) : v; };
  const a = poserSur(p0, H[0], J), b = poserSur(plus(a.x, vers(a, sens[0]), pas[0]), H[1], J), c = poserSur(plus(b.x, vers(b, sens[1]), pas[1]), H[2], J);
  return [a, b, c];
}

/** Une plume du ventre qui rencontre la cuisse s'infléchit et descend le long d'elle. */
export function draperCuisse(p) {
  const J = jambe(p.p2[2] > 0 ? 'D' : 'G'), m = p.p0.map((v, k) => (v + 2 * p.p1[k] + p.p2[k]) / 4), U = [p.p0, m, p.p2].map(v => reunion(v, J));
  if (U.every(u => u.w <= 0) || U[0].dc < -2 * MM) return p; // loin de la cuisse, ou née dessous
  const [a, b, c] = marcher(p.p0, [moins(m, p.p0), moins(p.p2, m)], [Math.hypot(...moins(m, p.p0)), Math.hypot(...moins(p.p2, m))], U.map((u, k) => w => u.corps.d + [0, 0.3, 0.6][k] * w * MM), J);
  if (!droite(a.x, b.x, c.x)) return p;
  const cote = p.p2[2] > 0 ? 'D' : 'G', q = tendre(a.x, b.x, c.x, a.n, c.n, { largeur: p.largeur * lerp(1, 0.62, c.w), roulis: 0 });
  return Object.assign(p, q, { cuisse: c.w, os: OS['tibia' + cote], rigide: [a, b, c].map(prise) });
}

/** Proximité de la cuisse, pour un point de la peau du corps : 1 à son contact, 0 à plus de 16 mm. */
export function autourCuisse(v) {
  const J = jambe(v[2] > 0 ? 'D' : 'G'), q = moins(v, J.haut); if (Math.hypot(...q) > 0.7) return 0;
  return 1 - lissage(4, 16, reunion(v, J).dc / MM);
}

// Au repos, la cheville se ferme bien plus qu'à la construction : les dernières plumes se couchent sur la patte telle que l'oiseau la tient, sinon la chair du tarse les noierait.
const PLI = 0.47, plier = ([x, y, z], b) => [x * Math.cos(b) - y * Math.sin(b), x * Math.sin(b) + y * Math.cos(b), z];
/** Distance et normale d'un manchon de rayon `R`, d'axe `u.axe`, aplati (kx, ky) et fermé en dôme : `bout` se compte au-delà de son extrémité, dans l'échelle kz. */
function manchon(q, u, R, kx, ky, bout, kz) {
  const x = dot(q, u.e1) / kx, y = dot(q, u.e2) / ky, z = bout / kz, r = Math.hypot(x, y, z) || 1e-6;
  const g = u.axe.map((v, k) => (u.e1[k] * x / kx + u.e2[k] * y / ky + v * z / kz) / r), l = Math.hypot(...g);
  return { d: (r - R) / l, n: g.map(v => v / l) };
}
/** Distance de `q`, compté depuis la cheville, aux dernières plumes : la gaine du tibia, close au talon, et celle du tarse `T`, réunies sans arête ; `e` : épaisseur (mm) laissée aux plumes du tibia par celles qui passent dessous. */
function cheville(q, J, T, e) {
  const z = dot(q, J.axe), s = dot(q, T.axe), avant = dot(q, T.e1) < 0, fin = lissage(2, 6, s / MM);
  const a = manchon(q, J, (CULOTTE(1 + Math.min(z, 0) / J.Lx) - e) * MM, 1.10, 0.94, Math.max(z, 0), 1), b = manchon(q, T, MM, avant ? 5.2 : lerp(4.4, 3, fin), lerp(3.3, 2.9, fin), Math.min(s, 0), 5);
  const h = clamp(0.5 + 0.5 * (a.d - b.d) / 0.015);
  return { f: lerp(a.d, b.d, h) - 0.015 * h * (1 - h), n: normer(a.n.map((v, k) => lerp(v, b.n[k], h))) };
}
/** Où finit la frange (mm sous la cheville) ; c : 1 derrière, −1 devant. Elle s'arrête au bas du talon et descend plus bas sur les flancs et le devant du tarse. */
const frange = c => (c > 0 ? lerp(6.2, 3.6, lissage(0, 0.6, c)) : lerp(6.2, 6.8, c * c));

export function cuisses(r) {
  const out = [], ajouts = [], r0 = r, r1 = alea(29), r2 = alea(31); // les plumes cachées, puis les ajoutées, ont leur propre tirage
  for (const cote of ['D', 'G']) {
    const J = jambe(cote), { haut, axe, Lx, bas, e1, e2 } = J;
    const pt = (t, a, dr) => { const R = (CULOTTE(clamp(t, -0.2, 1.12)) + dr) * MM; return plus(plus(plus(plus(haut, axe, Math.min(t, 1) * Lx), bas, Math.max(t - 1, 0) * Lx), e1, Math.cos(a) * R * 1.10 * (Math.cos(a) < 0 ? devant(t) : 1)), e2, Math.sin(a) * R * 0.94); };
    const chev = plus(haut, axe, Lx), T = { axe: plier(bas, PLI) }; T.e1 = normer(croix(T.axe, [0, 0, 1])); T.e2 = croix(T.axe, T.e1);
    /** Couche sur la patte pliée une plume née près de `q` (depuis la cheville), longue de `L` mm, aux hauteurs `H` (mm). Celles du tarse passent à `e` mm sous les autres, puis reprennent leur place de construction. */
    const coucher = (q, L, H, da, e = 0) => {
      const P = H.map((h, k) => {
        if (k) { const n = cheville(q, J, T, e).n, w = lissage(-3, 2, dot(q, axe) / MM), v = axe.map((v, i) => lerp(v, T.axe[i], w)), d = normer(plus(v, n, -dot(v, n))); q = plus(plus(q, d, L / 2 * MM), croix(n, d), da * L / 2 * MM); }
        for (let i = 0; i < 6; i++) { const U = cheville(q, J, T, e); q = plus(q, U.n, h * MM - U.f); }
        return { q, n: cheville(q, J, T, e).n };
      }), rendre = v => (e ? plier(v, -PLI) : v);
      return [...P.map(p => plus(chev, rendre(p.q))), rendre(P[0].n), rendre(P[2].n)];
    };
    /** Chemin (mm) d'une plume née en t0 jusqu'à `s` mm sous la cheville : il s'allonge en contournant le talon et se raccourcit, devant, dans le pli. */
    const chemin = (t0, c, s) => (1 - t0) * Lx / MM + s + 5 * c;
    /** Plume tenue par le tarse ; devant, elle naît au-dessus du pli. */
    const meche = [r2() * 6, r2() * 6], auTarse = (t0, a, s, da, leve, e = 0.3) => { const c = Math.cos(a), t = t0 - (c < 0 ? 0.05 * c * c : 0); return coucher(moins(pt(t, a, -1.2), chev), chemin(t, c, frange(c) * (s + 0.08 * Math.sin(3 * a + meche[0]) + 0.08 * Math.sin(7 * a + meche[1]))), [-1.2, 0.1, leve], da, e); };
    const rangs = 27;
    for (let j = 0; j < rangs; j++) {
      const f = j / (rangs - 1), t0 = lerp(-0.12, 0.98, f), n = Math.round(lerp(25, 21, f));
      for (let k = 0; k < n; k++) {
        r = r0; const a = (k + (j % 2) * 0.5 + 0.20 * r.normale()) / n * 2 * Math.PI;
        const L = lerp(17, 6.5, f ** 0.8) * (1 + 0.14 * r.normale()) * MM / Lx, da = 0.07 * r.normale(), c = Math.cos(a), tarse = j === rangs - 1; // le dernier rang tient au tarse
        const leve = Math.max(-0.1, 0.3 + lerp(0.12, 0.42, lissage(0.35, 0.8, t0)) * r.normale()), fine = r() < lissage(0.02, 0.30, t0) * 0.92; // vers la cheville, le vexille se défait en poils
        const nn = normer(plus(e1.map(v => v * Math.cos(a)), e2, Math.sin(a)));
        const w = lissage(-0.15, 0.3, t0);
        let [p0, m, p2] = [pt(t0, a, -1.4), pt(t0 + L * 0.5, a + da * 0.4, 0), pt(t0 + L, a + da, leve)], n0 = nn, n2 = nn, suivi = [lerp(0.35, 1, w), lerp(0.55, 1, w), 1];
        if (tarse) [p0, m, p2, n0, n2] = auTarse(t0, a, 0.2 + 6 * L, da, 0.2 * leve);
        else if (t0 + L > 0.9) [p0, m, p2, n0, n2] = coucher(moins(p0, chev), Math.min(L * Lx / MM, Math.max(2.5, chemin(t0, c, frange(c) - 2))), [-1.4, 0, Math.min(leve, 0.7)], da);
        if (t0 < 0.62) { // près du ventre, sur la nappe commune, un peu sous les plumes qui descendent du corps
          const H = [-1.4, 0, leve].map(v => w => (v - 1.1 * (1 - w)) * MM), A = poserSur(p0, H[0], J), pas = L * Lx / 2;
          if (A.corps.d < -5 * MM || A.w < 0.25) { // dans le corps, ou sous les plumes du ventre : elle attend, cachée, que la jambe bouge
            if (A.corps.d >= -5 * MM) r = r1;
            [p0, m, p2] = [pt(t0, a, -4.6), pt(t0 + L * 0.5, a, -3.1), pt(t0 + L, a, -2)];
          }
          else { // au creux de l'aine, où la nappe se replie, elle reste simplement couchée sur la jambe
            const [A1, B, C] = marcher(A.x, [], [pas, pas], H, J, da); if (droite(A1.x, B.x, C.x)) [p0, m, p2, n0, n2] = [A1.x, B.x, C.x, A1.n, C.n];
            suivi = [p0, m, p2].map(v => prise(reunion(v, J)));
          }
        }
        const q = tendre(p0, m, p2, n0, n2, { largeur: (fine ? lerp(1.7, 1.05, f) : lerp(4.4, 1.7, lissage(0, 0.6, f))) * MM * (1 + 0.1 * r.normale()), roulis: 0.05 * r.normale() });
        out.push({ ...q, os: OS[(tarse ? 'tarse' : 'tibia') + cote], rigide: suivi, chaine: [-1, -1, -1], type: fine ? 'collier' : r() < lerp(0.1, 0.5, lissage(0.2, 0.6, t0)) ? 'duvet' : 'corps', zone: 'cuisse', w: t0, miroir: r() < 0.5, graine: r() });
      }
    }
    const ajouter = ([p0, m, p2, n0, n2], w, largeur, os, type) => ajouts.push({ ...tendre(p0, m, p2, n0, n2, { largeur: largeur * MM, roulis: 0.05 * r2.normale() }), os: OS[os + cote], rigide: [1, 1, 1], chaine: [-1, -1, -1], type, zone: 'cuisse', w, miroir: r2() < 0.5, graine: r2() });
    // deux rangs de plus tiennent au tarse : que la patte se plie ou s'étende, la lisière de la chair reste couverte
    for (let k = 0; k < 48; k++) { const a = (k + 0.24 * r2.normale()) / 24 * 2 * Math.PI, t0 = k < 24 ? 0.955 : 1; ajouter(auTarse(t0, a + Math.PI / 48 * (k < 24 ? 1 : -1), 0.98 + 0.17 * r2.normale(), 0.1 * r2.normale(), 0.1 + 0.1 * r2.normale(), k < 24 ? 1.2 : 0.3), t0, 1.2 + 0.1 * r2.normale(), 'tarse', 'collier'); }
    // sous les autres, une doublure de plumes larges : entre deux qui s'écartent, on en voit une troisième, jamais le creux de la culotte
    for (let j = 0; j < 8; j++) for (let k = 0; k < 11; k++) { const t0 = 0.46 + 0.05 * j, a = (k + (j % 2) * 0.5 + 0.10 * r2.normale()) / 11 * 2 * Math.PI; ajouter(coucher(moins(pt(t0, a, -2), chev), 9, [-2, -1, -0.7], 0.07 * r2.normale()), t0, 4 - 0.2 * j, 'tibia', 'corps'); }
  }
  return [...out, ...ajouts];
}

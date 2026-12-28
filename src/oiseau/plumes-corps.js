// ─────────────────────────────────────────────────────────────────────────────
// Implantation des plumes de contour (tête, cou, poitrine, ventre, dos, croupion)
//
// 1. on tire des follicules sur la peau par disque de Poisson ANISOTROPE (plus serré
//    en travers qu'en long), puis on relaxe : il en sort un quinconce irrégulier,
//    comme les vraies ptéryles ;
// 2. chaque plume suit la surface dans le sens du plumage : sa nervure est une
//    courbe de Bézier quadratique dont les trois points sont chacun liés au
//    squelette — quand le cou tourne, les plumes glissent et se courbent avec lui.
// ─────────────────────────────────────────────────────────────────────────────
import { repere, point, uSection, clamp, lerp, lissage } from './surface.js';
import { P, MM, TETE } from './anatomie.js';
import { OS, chaineCorps, suitCou } from './squelette.js';

/** Générateur pseudo-aléatoire reproductible (mulberry32). */
export function alea(graine) {
  let a = graine >>> 0;
  const f = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  f.entre = (x, y) => x + (y - x) * f();
  f.normale = () => Math.sqrt(-2 * Math.log(1 - f())) * Math.cos(2 * Math.PI * f());
  return f;
}

// ── Champs régionaux ─────────────────────────────────────────────────────────
// `i` : indice de section du relevé, de 0 à 34 ; entre deux lignes, on interpole. Trois valeurs [dos, flanc, ventre].
//   L : longueur (mm) — W : demi-largeur (mm) — pl, pt : pas en long / en travers (mm)
//   h : hauteur de la pointe au-dessus de la peau (mm)
const REGIONS = [
  { i: 0.6, L: [3.6, 3.4, 3.4], W: [0.95, 0.95, 0.95], pl: [0.85, 0.85, 0.85], pt: [0.72, 0.72, 0.75], h: [0.35, 0.3, 0.35] },
  { i: 2.0, L: [4.8, 4.5, 4.7], W: [1.25, 1.2, 1.25], pl: [0.95, 0.95, 1.0], pt: [0.8, 0.8, 0.85], h: [0.4, 0.35, 0.45] },
  { i: 4.0, L: [6.4, 5.8, 6.4], W: [1.65, 1.55, 1.7], pl: [1.15, 1.1, 1.3], pt: [0.95, 0.92, 1.05], h: [0.45, 0.4, 0.55] },
  { i: 6.5, L: [8.4, 7.8, 8.2], W: [2.0, 1.9, 2.1], pl: [1.45, 1.35, 1.6], pt: [1.1, 1.08, 1.25], h: [0.55, 0.5, 0.7] },
  { i: 9.0, L: [10.4, 9.8, 9.6], W: [0.754, 0.725, 0.725], pl: [2.513, 2.445, 2.513], pt: [0.663, 0.636, 0.663], h: [0.52, 0.48, 0.55] },
  { i: 11, L: [13, 12.5, 12.5], W: [0.81, 0.774, 0.751], pl: [3.523, 3.376, 3.376], pt: [0.749, 0.715, 0.695], h: [0.62, 0.57, 0.57] },
  { i: 14, L: [16.5, 16, 16], W: [0.965, 0.905, 0.869], pl: [4.184, 4.037, 3.965], pt: [0.851, 0.804, 0.776], h: [0.76, 0.70, 0.67] },
  { i: 17, L: [20, 19.5, 19.5], W: [1.719, 1.6, 1.519], pl: [3.813, 3.582, 3.467], pt: [1.155, 1.08, 1.028], h: [1.0, 0.88, 0.82] },
  { i: 18.5, L: [21.5, 20.8, 20.8], W: [3.4, 3.2, 3.0], pl: [4.2, 3.9, 3.8], pt: [2.6, 2.4, 2.3], h: [1.2, 1.0, 0.9] },
  { i: 20, L: [23, 22, 22], W: [4.8, 4.5, 4.3], pl: [4.5, 4.1, 4.0], pt: [3.6, 3.3, 3.1], h: [1.4, 1.1, 1.0] },
  { i: 23, L: [23, 25, 25], W: [6.9, 6.9, 6.9], pl: [6.2, 6.0, 5.9], pt: [4.9, 4.8, 4.7], h: [1.7, 1.3, 1.2] },
  { i: 27, L: [25, 29, 29], W: [7.8, 8.0, 8.0], pl: [7.1, 7.2, 7.2], pt: [5.8, 5.7, 5.7], h: [1.8, 1.6, 1.7] },
  { i: 31, L: [27, 30, 32], W: [7.6, 7.6, 7.8], pl: [7.4, 7.8, 8.0], pt: [6.2, 6.0, 6.2], h: [1.8, 1.9, 2.0] },
  { i: 34, L: [28, 30, 34], W: [7.2, 7.0, 7.0], pl: [7.6, 8.0, 8.4], pt: [6.6, 6.4, 6.6], h: [2.0, 2.2, 2.2] },
];

const N_U = 256;
const iDeU = new Float64Array(N_U + 1); // abscisse u → indice de section
for (let k = 0, i = 0; k <= N_U; k++) {
  const u = k / N_U;
  while (i < 33 && uSection(i + 1) < u) i++;
  iDeU[k] = clamp(i + (u - uSection(i)) / (uSection(i + 1) - uSection(i)), 0, 34);
}
export const indice = u => { const x = clamp(u) * N_U, k = Math.min(N_U - 1, Math.floor(x)); return lerp(iDeU[k], iDeU[k + 1], x - k); };

/** Part (0…1) du croupion : au bas du dos, entre les ailes, les plumes sont courtes et serrées comme un duvet. */
export const auCroupion = (i, a) => lissage(25.6, 27.4, i) * (1 - lissage(0.34, 0.46, a));
const trois = (t, a) => (a < 0.5 ? lerp(t[0], t[1], lissage(0, 1, a * 2)) : lerp(t[1], t[2], lissage(0, 1, a * 2 - 1)));
export function region(u, phi) {
  const i = indice(u);
  const a = Math.abs(phi > Math.PI ? phi - 2 * Math.PI : phi) / Math.PI; // 0 dos … 1 ventre
  let k = 0;
  while (k < REGIONS.length - 2 && REGIONS[k + 1].i < i) k++;
  const A = REGIONS[k], B = REGIONS[k + 1], t = clamp((i - A.i) / (B.i - A.i));
  const r = { i, a };
  for (const c of ['L', 'W', 'pl', 'pt', 'h']) r[c] = lerp(trois(A[c], a), trois(B[c], a), t);
  return r;
}

// Épaisseur du plumage : la pointe des plumes affleure le contour relevé, leur base est enfoncée
// d'autant plus que la plume se redresse. Sur la tête, la peau passe entre la base et le milieu des plumes ; du cou
// à la queue, elle passe sous leur base : entre deux plumes qui s'écartent, on voit le bas d'une troisième.
export const enfouissement = h => (1.25 * h + 0.2) * MM;
export const profondeurPeau = (u, phi) => { const { h, i } = region(u, phi); return lerp(0.95 * h + 0.45, 1.25 * h + 1.1, lissage(8.5, 11.5, i)) * MM; };

const OEIL = (() => { const [x, y] = P(...TETE.oeil.centre); return [x, y, TETE.oeil.z * MM]; })();

/** Direction du plumage dans le plan tangent, exprimée en (du, dφ) par unité de longueur. */
export function flux(u, phi, R = repere(u, phi, 0)) {
  const { p, n, du, dp } = R;
  // direction de base : vers la queue
  let f = normer(tangent(du, n));
  const i = indice(u), s = phi > Math.PI ? -1 : 1; // côté droit (+1) ou gauche (−1)
  const a = Math.abs(phi > Math.PI ? phi - 2 * Math.PI : phi) / Math.PI;
  // composante latérale (positive = vers le ventre)
  let lat = 0;
  lat += 0.30 * gauss(i, 6.5, 2.4) * gauss(a, 0.55, 0.22); // les joues descendent vers la gorge
  lat += 0.10 * gauss(i, 3.0, 1.6) * gauss(a, 0.35, 0.2);
  lat += 0.10 * lissage(15, 21, i) * (1 - lissage(24, 29, i)) * Math.sin(Math.PI * a); // poitrine
  lat -= 0.10 * gauss(i, 12.5, 2.5) * gauss(a, 0.3, 0.2); // nuque : légère remontée
  // contournement de l'œil : les plumes s'écartent comme un courant autour d'un galet
  const o = [p[0] - OEIL[0], p[1] - OEIL[1], p[2] - OEIL[2] * s];
  const d = Math.hypot(...o);
  if (d < 0.17) {
    const r = tangent(o, n), l = Math.hypot(...r) || 1;
    const w = Math.exp(-(((d - 0.05) / 0.055) ** 2)) * 0.95;
    const k = Math.min(1, Math.max(0, -dot(r, f) / l) + 0.25);
    f = normer([f[0] + r[0] / l * w * k, f[1] + r[1] / l * w * k, f[2] + r[2] / l * w * k]);
  }
  if (lat !== 0) {
    const e = normer(tangent(dp, n)); // sens φ croissant : vers le ventre à droite, vers le dos à gauche
    const g = lat * s;
    f = normer([f[0] + e[0] * g, f[1] + e[1] * g, f[2] + e[2] * g]);
  }
  return f;
}

/** Avance de `l` le long du plumage à partir de (u, φ), en restant sur la surface. */
export function avancer(u, phi, l, pas = 5, deviation = 0) {
  for (let k = 0; k < pas; k++) {
    const R = repere(u, phi, 0);
    let f = flux(u, phi, R);
    if (deviation) { const e = croix(R.n, f); f = normer([f[0] + e[0] * deviation, f[1] + e[1] * deviation, f[2] + e[2] * deviation]); }
    const [a, b] = resoudre2(R.du, R.dp, [f[0] * l / pas, f[1] * l / pas, f[2] * l / pas]);
    u += clamp(a, -0.05, 0.05);
    phi += clamp(b, -0.6, 0.6);
    if (u >= 1) return [1, phi, true];
  }
  return [clamp(u), phi, false];
}

// ── Outils vectoriels ────────────────────────────────────────────────────────
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const croix = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normer = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const tangent = (v, n) => { const k = dot(v, n); return [v[0] - n[0] * k, v[1] - n[1] * k, v[2] - n[2] * k]; };
const gauss = (x, m, s) => Math.exp(-(((x - m) / s) ** 2));
/** Décompose v ≈ a·e1 + b·e2 (moindres carrés dans le plan tangent). */
export function resoudre2(e1, e2, v) {
  const a = dot(e1, e1), b = dot(e1, e2), c = dot(e2, e2), x = dot(e1, v), y = dot(e2, v);
  const d = a * c - b * b || 1e-12;
  return [(c * x - b * y) / d, (a * y - b * x) / d];
}

// ── Tirage des follicules ────────────────────────────────────────────────────
/** Mène un travail fractionné à son terme, d'une traite. */
export function finir(g) { let r; while (!(r = g.next()).done); return r.value; }
/**
 * Le semis, qui rend la main de temps en temps avec la part faite.
 * @param {object} o
 * @param {number} o.graine
 * @param {(p:number[], u:number, phi:number)=>boolean} [o.exclure] zones nues ou cachées
 * @param {number} [o.densite] multiplicateur du pas (1 = nominal)
 */
export function* semer({ graine = 7, exclure = () => false, uMin = 0.006, uMax = 0.985, densite = 1, relaxations = 10 } = {}) {
  const r = alea(graine);
  // densité cumulée sur une grille (u, φ)
  const NU = 220, NP = 96, cdf = new Float64Array(NU * NP);
  let total = 0;
  for (let i = 0; i < NU; i++) for (let j = 0; j < NP; j++) {
    const u = lerp(uMin, uMax, (i + 0.5) / NU), phi = (j + 0.5) / NP * 2 * Math.PI;
    const R = repere(u, phi, 0), g = region(u, phi);
    const c = croix(R.du, R.dp), aire = Math.hypot(...c) * ((uMax - uMin) / NU) * (2 * Math.PI / NP);
    total += aire / (g.pl * g.pt * MM * MM);
    cdf[i * NP + j] = total;
  }
  const essais = Math.round(total * 34);
  const cellule = 0.045, grille = new Map(), pts = [];
  const cle = (x, y, z) => (Math.floor(x / cellule) + 512) * 1048576 + (Math.floor(y / cellule) + 512) * 1024 + (Math.floor(z / cellule) + 512);
  const voisins = (p, rayon, f) => {
    const n = Math.ceil(rayon / cellule);
    const cx = Math.floor(p[0] / cellule), cy = Math.floor(p[1] / cellule), cz = Math.floor(p[2] / cellule);
    for (let x = cx - n; x <= cx + n; x++) for (let y = cy - n; y <= cy + n; y++) for (let z = cz - n; z <= cz + n; z++) {
      const c = grille.get((x + 512) * 1048576 + (y + 512) * 1024 + (z + 512));
      if (c) for (const q of c) if (f(q) === false) return false;
    }
    return true;
  };
  const inserer = q => { const k = cle(...q.p); let c = grille.get(k); if (!c) grille.set(k, c = []); c.push(q); };
  for (let e = 0; e < essais; e++) {
    if (e % 1500 === 1499) yield 0.45 * e / essais;
    const x = r() * total;
    let a = 0, b = cdf.length - 1;
    while (a < b) { const m = (a + b) >> 1; if (cdf[m] < x) a = m + 1; else b = m; }
    const i = Math.floor(a / NP), j = a % NP;
    const u = lerp(uMin, uMax, (i + r()) / NU), phi = (j + r()) / NP * 2 * Math.PI;
    const g = region(u, phi), pl = g.pl * MM * densite, pt = g.pt * MM * densite, ici = point(u, phi, 0), proche = 0.85 * Math.min(pl, pt) ** 2;
    if (!voisins(ici, Math.min(pl, pt), q => (q.p[0] - ici[0]) ** 2 + (q.p[1] - ici[1]) ** 2 + (q.p[2] - ici[2]) ** 2 >= proche)) continue; // place déjà prise : inutile d'aller plus loin
    if (exclure(ici, u, phi)) continue;
    const R = repere(u, phi, 0), f = flux(u, phi, R);
    const libre = voisins(R.p, Math.max(pl, pt), q => {
      const d = [q.p[0] - R.p[0], q.p[1] - R.p[1], q.p[2] - R.p[2]];
      const l = dot(d, f), t2 = Math.max(0, dot(d, d) - l * l);
      return (l / pl) ** 2 + t2 / (pt * pt) >= 0.86;
    });
    if (!libre) continue;
    const q = { u, phi, p: R.p, n: R.n, f, pl, pt, du: R.du, dp: R.dp };
    pts.push(q); inserer(q);
  }
  // relaxation : chaque follicule s'éloigne de ses voisins trop proches (métrique anisotrope)
  for (let it = 0; it < relaxations; it++) {
    yield 0.45 + 0.55 * it / relaxations;
    const depl = pts.map(q => {
      const e = croix(q.n, q.f);
      let dx = 0, dy = 0;
      voisins(q.p, Math.max(q.pl, q.pt) * 1.5, o => {
        if (o === q) return true;
        const d = [q.p[0] - o.p[0], q.p[1] - o.p[1], q.p[2] - o.p[2]];
        const l = dot(d, q.f) / q.pl, t = dot(d, e) / q.pt, m = Math.hypot(l, t);
        if (m < 1.45 && m > 1e-6) { const w = (1.45 - m) / m * 0.16; dx += l * w; dy += t * w; }
        return true;
      });
      const k = Math.hypot(dx, dy); if (k > 0.35) { dx *= 0.35 / k; dy *= 0.35 / k; }
      return [dx * q.pl, dy * q.pt, e];
    });
    grille.clear();
    pts.forEach((q, k) => {
      const [a, b, e] = depl[k];
      const v = [q.f[0] * a + e[0] * b, q.f[1] * a + e[1] * b, q.f[2] * a + e[2] * b];
      const [du, dphi] = resoudre2(q.du, q.dp, v);
      const u = clamp(q.u + du, uMin, uMax), phi = (q.phi + dphi + 4 * Math.PI) % (2 * Math.PI);
      const R = repere(u, phi, 0);
      if (!exclure(R.p, u, phi)) {
        const g = region(u, phi);
        Object.assign(q, { u, phi, p: R.p, n: R.n, du: R.du, dp: R.dp, f: flux(u, phi, R), pl: g.pl * MM * densite, pt: g.pt * MM * densite });
      }
      inserer(q);
    });
  }
  return pts;
}

/** Construit la plume qui pousse au follicule (u, φ). Toutes les longueurs sont en unités du modèle. */
export function plumeCorps(q, r, { L, W, h, enfoncement = 0.0, deviation = 0, courbure = 0, vrille } = {}) {
  const g = region(q.u, q.phi);
  L = (L ?? g.L) * MM * (1 + 0.09 * r.normale());
  W = (W ?? g.W) * MM * (1 + (g.i > 8 && g.i < 17 ? 0.18 : 0.07) * r.normale());
  const h0 = -enfouissement(h ?? g.h) - enfoncement;
  // Au cou, un peu de désordre fait miroiter les mèches. Du collier à la queue, les plumes larges se recouvrent comme des tuiles :
  // le même désordre en ferait percer une sur trois à travers celle qui la couvre.
  const calme = lissage(13, 15, g.i);
  h = (h ?? g.h) * MM * (1 + lerp(0.22, 0.066, calme) * r.normale());
  const enCou = lissage(7.5, 9.5, g.i) * (1 - lissage(15.5, 17.5, g.i)), dev = deviation + lerp(0.15, 0.09, lissage(17, 21, g.i)) * lerp(1, 0.5, calme) * r.normale() * lerp(1, 0.4, enCou) + enCou * touffe(q, L);
  const [u1, f1] = avancer(q.u, q.phi, L * 0.5, 3, dev);
  const [u2, f2, bout] = avancer(u1, f1, L * 0.5, 3, dev);
  const R0 = repere(q.u, q.phi, 0), R1 = repere(u1, f1, 0), R2 = repere(u2, f2, 0);
  const p0 = point(q.u, q.phi, h0);
  let m = point(u1, f1, h0 + h * 0.72);
  let p2 = point(u2, f2, h0 + h * 1.25);
  if (bout) { // au-delà de la base de la queue : prolongement rectiligne
    const d = normer([m[0] - p0[0], m[1] - p0[1], m[2] - p0[2]]);
    p2 = [m[0] + d[0] * L * 0.5, m[1] + d[1] * L * 0.5, m[2] + d[2] * L * 0.5];
  }
  const p1 = [2 * m[0] - (p0[0] + p2[0]) / 2, 2 * m[1] - (p0[1] + p2[1]) / 2, 2 * m[2] - (p0[2] + p2[2]) / 2];
  if (courbure) for (let k = 0; k < 3; k++) p2[k] += R2.n[k] * courbure * MM;
  const d0 = normer([p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]]);
  const d2 = normer([p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]]);
  // chaque plume est un peu vrillée : c'est ce qui accroche la lumière, surtout au cou
  const roulis = (vrille ?? lerp(0.13, 0.055, lissage(19.5, 23, g.i))) * lerp(1, 0.3, calme) * r.normale();
  const s0 = lateral(R0.n, d0, roulis * 0.4), s1 = lateral(R2.n, d2, roulis);
  return {
    p0, p1, p2, s0, s1, largeur: W, longueur: L,
    chaine: [chaineCorps(q.u, q.phi), chaineCorps(u1, f1), chaineCorps(u2, f2)], suit: [suitCou(q.u, q.phi), suitCou(u1, f1), suitCou(u2, f2)],
    u: q.u, phi: q.phi, i: g.i, a: g.a, decouvert: g.pl / g.L,
    graine: r(),
  };
}
/** Au croupion, une plume du dos n'est plus que la sous-couche des petites plumes blanches (voir ailes.js) : raccourcie, enfoncée de deux millimètres, elle suit la peau point par point. */
export function rabattre(p) {
  const w = auCroupion(p.i, p.a); if (!w) return p;
  if (p.s0.reduce((d, v, j) => d + v * p.s1[j], 0) < 0) p.s0 = p.s0.map(v => -v); // née sur l'échine même, une plume se vrillerait d'un demi-tour
  const k = lerp(1, 0.6, w), n = normer(croix(p.s0, p.p2.map((v, j) => v - p.p0[j]))), mix = (a, b) => a.map((v, j) => lerp(v, b[j], k)), bas = v => v.map((x, j) => x - n[j] * 2.2 * w * MM);
  const couper = ({ p1, p2, s1 }) => { const a = mix(p.p0, p1); return { p1: bas(a), p2: bas(mix(a, mix(p1, p2))), s1: normer(mix(p.s0, s1)) }; }, q = couper(p);
  if (p.nue) p.nue = { ...couper(p.nue), bout: q.p2 };
  Object.assign(p, q, { p0: bas(p.p0), longueur: p.longueur * k, largeur: p.largeur * lerp(1, 0.68, w) });
  const suit = [0, 0.5, 1].map(t => lissage(uSection(27.5), 1, avancer(p.u, p.phi, t * p.longueur, 4)[0])); if (suit[2] > 0) Object.assign(p, { os: OS.queue, rigide: suit });
  return p;
}
/** Les plumes du cou se rassemblent en mèches : chacune s'oriente un peu vers l'axe de la sienne, ce qui ouvre des fentes sombres entre elles. */
function touffe(q, L) {
  const R = repere(q.u, q.phi, 0), e = croix(R.n, flux(q.u, q.phi, R)), n = 30, j = Math.floor(q.u / 0.028), h = (a, b) => { const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return x - Math.floor(x); };
  const x = q.phi / (2 * Math.PI) * n + 0.5 * (j % 2), k = Math.floor(x), rayon = Math.hypot(...R.dp);
  const ecart = (x - k - 0.5 - 0.35 * (h(k, j) - 0.5)) * 2 * Math.PI / n * rayon;
  return clamp(-0.7 * ecart * Math.sign(dot(R.dp, e)) / L, -0.24, 0.24);
}
function lateral(n, d, roulis) {
  let s = normer(croix(d, n)); // vers la droite de la plume, vue de dessus, pointe devant
  if (roulis) { const c = Math.cos(roulis), k = Math.sin(roulis); const m = croix(s, d); s = normer([s[0] * c + m[0] * k, s[1] * c + m[1] * k, s[2] * c + m[2] * k]); }
  return s;
}

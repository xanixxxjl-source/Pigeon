// ─────────────────────────────────────────────────────────────────────────────
// Les menus objets : ce qui s'est posé là et que personne n'a balayé.
//
// Quelqu'un est venu nourrir les pigeons (miettes, blé, une graine de tournesol) ; le vent a laissé
// une feuille de platane et une brindille ; un autre oiseau, une petite plume prise dans la mousse.
//
// Chaque objet est modelé en millimètres dans son repère, y vers le haut, puis assis sur la pierre :
// on cherche l'inclinaison qui abaisse le plus son centre de gravité, comme le ferait la pesanteur.
// Il touche donc toujours, sans flotter ni s'enfoncer. Tout est ensuite fondu en un seul maillage.
//
// Repère de pose, en mm : x en profondeur (vers le quai), y vers le haut, z le long du parapet.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import { PROFIL, JOINTS } from './parapet-pierre.js';
import { AXE_L, AXE_D } from './parapet-peau.js';
import { FEUILLE, nervation } from './parapet-matiere.js';
import { LARGEUR_BRIN } from './parapet-ombre.js';

const { sin, cos, abs, min, max, sqrt, floor, PI } = Math, TAU = 2 * PI, OR = PI * (3 - sqrt(5));
const norme = (x, y, z = 0) => sqrt(x * x + y * y + z * z);                 // Math.hypot est dix fois plus lent
const mel = (a, b, k) => a + (b - a) * k, borne = (x, a = 0, b = 1) => min(max(x, a), b);
const lisse = (a, b, x) => { const k = borne((x - a) / (b - a)); return k * k * (3 - 2 * k); };
const teinte = (a, b, k) => [mel(a[0], b[0], k), mel(a[1], b[1], k), mel(a[2], b[2], k)], fois = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
const plus = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k], scal = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vect = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], unite = a => fois(a, 1 / (norme(a[0], a[1], a[2]) || 1));

const alea = g => () => { g = (g + 0x6D2B79F5) | 0; let t = Math.imul(g ^ (g >>> 15), 1 | g); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const direction = r => { const y = 2 * r() - 1, a = TAU * r(), h = sqrt(1 - y * y); return [h * cos(a), y, h * sin(a)]; };
const cloche = r => (r() + r() + r() - 1.5) / 1.5;                       // −1…1, plus dense au centre

/** Bruit de valeur dans l'espace, −1…1. */
function bruit(x, y, z) {
  const i = floor(x), j = floor(y), k = floor(z); let u = x - i, v = y - j, w = z - k; u *= u * (3 - 2 * u); v *= v * (3 - 2 * v); w *= w * (3 - 2 * w);
  const h = (a, b, c) => { let n = Math.imul(i + a, 374761393) ^ Math.imul(j + b, 668265263) ^ Math.imul(k + c, 1274126177); n = Math.imul(n ^ (n >>> 13), 1103515245); return ((n ^ (n >>> 16)) >>> 0) / 2147483648 - 1; };
  return mel(mel(mel(h(0, 0, 0), h(1, 0, 0), u), mel(h(0, 1, 0), h(1, 1, 0), u), v), mel(mel(h(0, 0, 1), h(1, 0, 1), u), mel(h(0, 1, 1), h(1, 1, 1), u), v), w);
}

// ── Modelage ─────────────────────────────────────────────────────────────────
// Genres de matière, lus par le matériau (parapet-matiere.js) : ils décident de la façon dont le grain se pose.
const MINERAL = 0, MIE = 1 / 3, FIBRE = 2 / 3, COQUE = 5 / 6, LAME = 1;
/** Un objet : sommets (mm), couleur linéaire, matière [rugosité, translucidité, occlusion, grain, genre], trame des fibres (mm, étirée) ou rien. */
class Forme {
  P = []; N = []; C = []; M = []; F = []; I = []; brins = []; souple = false;
  get nb() { return this.P.length / 3; }
  sommet(p, c, m, n = null, u = 0, v = 0) { this.P.push(p[0], p[1], p[2]); this.C.push(c[0], c[1], c[2]); this.M.push(m[0], m[1], m[2], m[3], m[4] ?? MINERAL); this.F.push(u, v); if (n) this.N.push(n[0], n[1], n[2]); return this.nb - 1; }
  tri(a, b, c) { this.I.push(a, b, c); }
  /**
   * Brin plus fin qu'un pixel (duvet, poil) : un triangle effilé, de demi-largeur l à la base, que le matériau élargit quand on s'éloigne (« placerBrins », dans parapet-ombre.js).
   * Ceux de plus haut `rang` (0…1) disparaissent d'abord ; à défaut, la suite du nombre d'or, pour que les brins restants soient toujours également répartis.
   */
  brin(p, bout, lat, l, c0, c1, m, n, rang = (this.brins.length * 0.206011) % 1) { const a = this.sommet(plus(p, lat, l), c0, m, n), b = this.sommet(plus(p, lat, -l), c0, m, n); this.tri(a, b, this.sommet(bout, c1, m, n)); this.brins.push(a, l, rang); }
  /** Normales lissées, pondérées par l'aire des triangles. */
  lisser() {
    const { P, I } = this, N = this.N = new Float32Array(P.length);
    for (let k = 0; k < I.length; k += 3) {
      const a = 3 * I[k], b = 3 * I[k + 1], c = 3 * I[k + 2], ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      for (const i of [a, b, c]) { N[i] += x; N[i + 1] += y; N[i + 2] += z; }
    }
    for (let i = 0; i < N.length; i += 3) { const l = norme(N[i], N[i + 1], N[i + 2]) || 1; N[i] /= l; N[i + 1] /= l; N[i + 2] /= l; }
    return this;
  }
}

/** Sphère de départ : icosaèdre subdivisé, sommets partagés (aucune couture à cacher). */
const spheres = [];
function sphere(n) {
  if (spheres[n]) return spheres[n];
  if (n === 0) {
    const g = (1 + sqrt(5)) / 2, V = [[-1, g, 0], [1, g, 0], [-1, -g, 0], [1, -g, 0], [0, -1, g], [0, 1, g], [0, -1, -g], [0, 1, -g], [g, 0, -1], [g, 0, 1], [-g, 0, -1], [-g, 0, 1]].map(unite);
    return spheres[0] = { V, I: [0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8, 3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1] };
  }
  const s = sphere(n - 1), V = [...s.V], I = [], vus = new Map();
  const milieu = (a, b) => { const c = a < b ? a * 65536 + b : b * 65536 + a; if (!vus.has(c)) { vus.set(c, V.length); V.push(unite(plus(V[a], V[b]))); } return vus.get(c); };
  for (let k = 0; k < s.I.length; k += 3) { const [a, b, c] = s.I.slice(k, k + 3), d = milieu(a, b), e = milieu(b, c), f = milieu(c, a); I.push(a, d, f, b, e, d, c, f, e, d, e, f); }
  return spheres[n] = { V, I };
}
/** Forme pleine : `f(direction)` donne { p: position, c: couleur, m: matière, f: trame }. */
function plein(niveau, f) { const s = sphere(niveau), o = new Forme(); for (const u of s.V) { const { p, c, m, f: [a, b] = [0, 0] } = f(u); o.sommet(p, c, m, null, a, b); } o.I = s.I; return o.lisser(); }

/** Tige : anneaux de n sommets le long d'un axe, fermés aux deux bouts. `creux` : [profondeur, couleur] du dernier, s'il est évidé. */
function tige(o, axe, n, rayon, couleur, m, creux = null) {
  const d = o.nb, q = axe.length; let u = null, long = 20;
  for (let i = 0; i < q; i++) {
    const T = unite(plus(axe[min(i + 1, q - 1)], axe[max(i - 1, 0)], -1)); u = unite(u ? plus(u, T, -scal(u, T)) : vect(T, abs(T[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])); const v = vect(T, u); if (i) long += norme(...plus(axe[i], axe[i - 1], -1));
    for (let j = 0; j < n; j++) { const a = TAU * j / n, r = rayon(i / (q - 1), a); o.sommet(plus(plus(axe[i], u, cos(a) * r), v, sin(a) * r), couleur(i / (q - 1), a), m, null, 0.16 * long, 40 + 1.4 * abs(j - n / 2)); }
  }
  for (let i = 0; i < q - 1; i++) for (let j = 0; j < n; j++) { const a = d + i * n + j, b = d + i * n + (j + 1) % n; o.tri(a, b, a + n); o.tri(b, b + n, a + n); }
  for (const [i, s] of [[0, -1], [q - 1, 1]]) { // les deux bouts, en éventail autour de leur centre
    const c = creux && s > 0 ? o.sommet(plus(axe[i], unite(plus(axe[i], axe[i - 1], -1)), -creux[0]), creux[1], m) : o.sommet(axe[i], couleur(i / (q - 1), 0), m), a = d + i * n;
    for (let j = 0; j < n; j++) s < 0 ? o.tri(c, a + (j + 1) % n, a + j) : o.tri(c, a + j, a + (j + 1) % n);
  }
  return o;
}

// ── Pierres ──────────────────────────────────────────────────────────────────
const GRAVIERS = [[0.325, 0.275, 0.195], [0.245, 0.225, 0.190], [0.165, 0.120, 0.080], [0.330, 0.225, 0.125], [0.365, 0.330, 0.265], [0.105, 0.098, 0.090]];
/** Gravier : ellipsoïde aux facettes émoussées. Un grain de sable, trop petit pour qu'on les compte, n'est qu'un éclat irrégulier. */
function caillou(r, R, niveau, plat = 0.72) {
  const sable = R < 0.6, plans = Array.from({ length: sable ? 0 : 11 }, () => [direction(r), mel(0.50, 0.92, r())]), axes = [R * 1.25, R * plat * mel(0.75, 1.1, r()), R * mel(0.7, 1.0, r())], d = 99 * r(), c = fois(GRAVIERS[floor(r() * r() * 6)], mel(0.8, 1.15, r()));
  return plein(niveau, u => {
    let k = 1;
    for (const [n, e] of plans) { const q = scal(u, n); if (q > 0.08) { const f = e / q, h = max(0.20 - abs(k - f), 0) / 0.20; k = min(k, f) - h * h * 0.05; } }
    k *= 1 + (sable ? 0.30 : 0.05) * bruit(u[0] * 2.3 + d, u[1] * 2.3, u[2] * 2.3);
    return { p: [u[0] * k * axes[0], u[1] * k * axes[1], u[2] * k * axes[2]], c: fois(c, 1 + 0.22 * bruit(u[0] * 2.9, u[1] * 2.9 + d, u[2] * 2.9)), m: [0.88, 0.06, mel(0.45, 1, lisse(-0.9, 0.2, u[1])), 1] };
  });
}

// ── Ce qu'on a jeté aux pigeons ──────────────────────────────────────────────
/** Miette : un lambeau de mie déchirée, dont le matériau creuse les alvéoles ; parfois un reste de croûte, mince et cloquée, qui penche vers le quai : on la voit, et la tranche dessous. */
function miette(r, R, niveau, croute) {
  const d = 99 * r(), dessus = unite([mel(0.1, 0.5, r()), 1, 0.35 * cloche(r)]);
  return plein(niveau, u => {
    const [x, y, z] = u, galbe = bruit(x * 1.5 + d, y * 1.5, z * 1.5), lambeau = bruit(x * 3.6, y * 3.6 + d, z * 3.6), brin = bruit(x * 8 + d, y * 8, z * 8);
    // la croûte : un plan bombé et cloqué qui tranche la mie, à l'angle émoussé
    const q = scal(u, dessus), cloque = bruit(x * 4.4 + d, y * 4.4, z * 4.4), plan = croute ? 0.60 + 0.030 * cloque - 0.34 * (1 - q * q) : 9;
    const chair = 1 + (croute ? 0.26 * galbe + 0.13 * lambeau + 0.04 * brin : 0.36 * galbe + 0.18 * lambeau + 0.06 * brin); // la croûte s'arrache en plaque, la mie en lambeaux
    const tranche = plan / max(q, 0.05), h = max(0.22 - abs(chair - tranche), 0) / 0.22, k = min(chair, tranche) - 0.055 * h * h;
    const sous = (plan - k * q) * R, c = teinte([0.710, 0.630, 0.490], [0.640, 0.540, 0.385], 0.5 + 0.5 * galbe);
    return { p: fois([x * (croute ? 1.2 : 1), y * 0.8, z * (croute ? 0.88 : 1)], k * R), c: fois(c, sous < 0.3 ? 1 - 0.30 * lisse(-0.1, 0.6, cloque + 0.5 * lambeau) : 1), m: [0.9, 0.3, mel(0.6, 1, lisse(-0.9, 0.1, y)), 1, MIE], f: [R, sous] };
  });
}
/** Grain de blé. Une face est fendue d'un sillon, l'autre porte le germe, à la base ; à l'autre bout, une brosse de poils courts. */
function ble(r, sillonDessus) {
  const c = fois([0.400, 0.238, 0.098], mel(0.85, 1.2, r())), d = 99 * r(), g = unite([0, -0.60, -0.80]), sens = sillonDessus ? 1 : -1, puis = (x, n) => abs(x) ** n;
  return plein(3, ([x, y, l]) => {
    const galbe = (puis(x, 2.1) + puis(y, 2.1) + puis(l, 2)) ** (-1 / 2.05) * (1 - 0.10 * l) * (1 + 0.03 * bruit(x * 2 + d, y * 2, l * 2));
    const sillon = Math.exp(-((x / 0.17) ** 2)) * lisse(-0.1, 0.5, y) * (1 - l ** 6), joues = Math.exp(-(((abs(x) - 0.45) / 0.25) ** 2)) * lisse(0, 0.6, y);
    const a = Math.acos(borne(x * g[0] + y * g[1] + l * g[2], -1, 1)) / 0.44, cerne = Math.exp(-(((a - 1) / 0.16) ** 2)), germe = lisse(1, 0.8, a), brosse = lisse(0.80, 0.97, l), k = galbe * (1 - 0.42 * sillon + 0.05 * joues - 0.045 * cerne - 0.03 * germe);
    const son = teinte(teinte(c, [0.470, 0.345, 0.190], 0.65 * germe), [0.430, 0.370, 0.260], 0.8 * brosse), rides = 0.05 * bruit(x * 13 + d, y * 13, l * 1.6) + 0.12 * bruit(x * 3, y * 3 + d, l * 3);
    const autour = Math.atan2(x, sens * y);                              // les rides courent d'un bout à l'autre ; la couture est dessous
    return { p: [sens * x * 1.62 * k, sens * y * 1.45 * k, l * 3.25 * k], c: fois(son, (1 - 0.62 * sillon) * (1 - 0.35 * cerne) * (1 + rides)), f: [l + 9, 24 + 1.6 * autour], m: [mel(0.55, 0.9, max(germe, brosse)), 0.12, mel(0.5, 1, lisse(-0.9, 0.2, sens * y)) * (1 - 0.5 * sillon), 0.8, COQUE] };
  });
}
/** Graine de tournesol : une coque plate et fibreuse, ronde d'un bout, effilée de l'autre jusqu'à la cicatrice pâle qui la tenait à la fleur. La matière y dessine les raies. */
function tournesol(r) {
  const o = new Forme(), q = 28, n = 40, d = 99 * r(), courbe = 0.9 * cloche(r);
  for (let i = 0; i <= q; i++) for (let j = 0; j < n; j++) {
    const v = min(i / (q - 1), 1) ** 1.25, a = TAU * j / n - PI / 2, x = cos(a), y = sin(a); // la couture est dessous
    const e = i === q ? 0 : v < 0.4 ? sqrt(1 - (1 - v / 0.4) ** 2.3) : mel(1, 0.17, ((v - 0.4) / 0.6) ** 2), bosses = 1 - 0.05 * bruit(x * 1.6, y * 1.6 + d, v * 4), arete = 1 - 0.35 * x * x + 0.08 * Math.exp(-((x / 0.22) ** 2));
    const brun = teinte(fois([0.030, 0.026, 0.024], 1 + 0.4 * bruit(x * 2, y * 2 + d, v * 6)), [0.135, 0.102, 0.068], lisse(0.97, 1, v));
    o.sommet([2.85 * x * e * bosses + courbe * (v - 0.4) ** 2, 1.6 * y * e ** 0.9 * bosses * arete, 11.5 * (v - 0.45) + (i === q ? 0.12 : 0)], brun, [0.60, 0, mel(0.5, 1, lisse(-0.9, 0.1, y)), 0.9, COQUE], null, 1.6 * v + 5, 80 + 2.4 * (a - PI / 2));
  }
  for (let i = 0; i < q; i++) for (let j = 0; j < n; j++) { const a = i * n + j, b = i * n + (j + 1) % n; o.tri(a, b, a + n); o.tri(b, b + n, a + n); }
  return o.lisser();
}

// ── Ce que le vent a laissé ──────────────────────────────────────────────────
/** Brindille tombée d'un arbre du quai : nœuds et bourgeons, lenticelles, écorce ridée qui se détache par plaques, bouts cassés. */
function brindille(r) {
  const o = new Forme(), axe = [], noeuds = [0.15, 0.36, 0.60, 0.83], Q = 118, L = 47, d = 99 * r(), bois = [0.320, 0.238, 0.142]; let cap = [0.10, 0.03, 1], p = [0, 0, -L / 2];
  for (let i = 0; i <= Q; i++) {
    axe.push(p); const v = i / Q; for (const n of noeuds) if (abs(v - n) < 0.5 / Q) cap = plus(cap, [mel(-0.30, 0.30, r()), mel(-0.14, 0.10, r()), 0]);
    cap = unite(plus(cap, [0.005 * bruit(v * 5, d, 0), 0.004 * bruit(v * 4, 0, d), 0])); p = plus(p, cap, L / Q);
  }
  const grain = (v, a, l, t) => bruit(v * l, cos(a) * t + d, sin(a) * t), nu = (v, a) => lisse(0.62, 0.68, grain(v, a, 7, 1.1) + 0.25 * grain(v, a, 40, 3)), casse = v => max(lisse(0.012, 0.004, v), lisse(0.988, 0.996, v));
  const ecorce = (v, a, bout = casse(v), anneaux = 0.30) => {
    const rides = 0.35 * grain(v, a, 8, 6) + anneaux * grain(v, a, 30, 2.4), lenticelle = lisse(0.52, 0.66, grain(v, a, 85, 2.6)), gris = lisse(-0.1, 0.5, grain(v, a, 11, 1.4));
    return teinte(teinte(teinte(fois([0.082, 0.056, 0.037], 1 + rides), fois([0.150, 0.130, 0.105], 1 + rides), 0.8 * gris), [0.235, 0.190, 0.135], 0.7 * lenticelle), fois(bois, 1 + 0.5 * rides), max(nu(v, a), bout));
  };
  const renfle = v => noeuds.reduce((s, n) => s + 0.30 * Math.exp(-(((v - n) * L / 0.8) ** 2)), 0), m = [0.9, 0, 0.95, 0.55];
  const relief = (v, a) => 1 + 0.05 * grain(v, a, 9, 6) + 0.04 * grain(v, a, 45, 2) + 0.05 * lisse(0.52, 0.66, grain(v, a, 85, 2.6)) - 0.09 * nu(v, a);
  const rayon = (v, a) => (mel(1.08, 0.62, v) + renfle(v)) * relief(v, a) * (1 - 0.25 * casse(v) * (1 + grain(v, a, 1, 5)));
  tige(o, axe, 20, rayon, ecorce, m);
  const pousser = (n, cote, angle, long, r0, r1, bout) => { // un rameau, un bourgeon : part d'un nœud
    const i = Math.round(n * Q), T = unite(plus(axe[i + 1], axe[i], -1)), D = unite(plus(fois(T, cos(angle)), cote, sin(angle))), k = max(6, Math.round(long / 0.6));
    const fil = Array.from({ length: k + 1 }, (_, j) => { const u = j / k; return plus(plus(axe[i], D, long * u), T, 0.12 * long * u * u); });
    const fin = (u, a) => (bout ? 0.30 * r1 * lisse(0.93, 1, u) * (1 + bruit(3 * cos(a), 3 * sin(a), d)) : 0.9 * r1 * lisse(0.6, 1, u)); // cassé, ou en pointe
    const peau = (u, a) => (bout ? ecorce(n + u * long / L, a, lisse(0.95, 0.975, u), 0.08) : teinte([0.110, 0.066, 0.040], [0.170, 0.120, 0.080], u));
    tige(o, fil, 9, (u, a) => mel(r0, r1, u) + 0.35 * Math.exp(-((u * long / 0.7) ** 2)) - fin(u, a), peau, m);
  };
  pousser(noeuds[1], unite([1, 0.35, 0]), 0.85, 9.5, 0.62, 0.42, true); pousser(noeuds[0], unite([-1, 0.5, 0]), 0.5, 2.0, 0.45, 0.30, false); pousser(noeuds[2], unite([-1, 0.25, 0]), 0.55, 2.3, 0.45, 0.32, false); pousser(noeuds[3], unite([0.8, 0.9, 0]), 0.5, 1.7, 0.40, 0.26, false);
  // fibres du bois arrachées, aux deux bouts
  for (const [i, s] of [[0, -1], [Q, 1]]) {
    const T = fois(unite(plus(axe[min(i + 1, Q)], axe[max(i - 1, 0)], -1)), s), R = rayon(i / Q, 0);
    for (let k = 0; k < 14; k++) {
      const a = TAU * r(), e = [cos(a), sin(a), 0], b = plus(axe[i], e, R * mel(0.2, 0.95, sqrt(r()))), l = vect(T, e), c = fois(bois, mel(0.7, 1.35, r())), h = mel(0.3, 1.6, r() * r());
      o.tri(o.sommet(plus(b, l, 0.13), c, m), o.sommet(plus(b, l, -0.13), c, m), o.sommet(plus(plus(b, T, h), e, 0.15 * h * cloche(r)), fois(c, 1.15), m));
    }
  }
  return o.lisser();
}
/** Fétu de paille ou bout d'herbe sèche. */
function fetu(r) {
  const L = mel(5, 15, r() * r()), k = mel(-0.05, 0.05, r()), n = 7, c = teinte([0.420, 0.310, 0.150], [0.230, 0.150, 0.070], r()), R = mel(0.22, 0.42, r());
  return tige(new Forme(), Array.from({ length: n + 1 }, (_, i) => { const z = L * (i / n - 0.5); return [k * z * z * 0.5, 0.25 * abs(k) * z * z * 0.3, z]; }), 5, () => R, () => c, [0.7, 0.2, 0.9, 0.7, FIBRE]).lisser();
}

// Moitié droite d'une feuille de platane, de la pointe du lobe central au pétiole (x en travers, y vers la pointe)
const CONTOUR = [[0, 1], [0.045, 0.90], [0.085, 0.815], [0.165, 0.825], [0.155, 0.72], [0.165, 0.64], [0.235, 0.635], [0.215, 0.55], [0.205, 0.46], [0.27, 0.50], [0.345, 0.59], [0.405, 0.545], [0.505, 0.625], [0.555, 0.57], [0.70, 0.62],
  [0.635, 0.50], [0.695, 0.45], [0.60, 0.385], [0.635, 0.315], [0.53, 0.262], [0.44, 0.205], [0.53, 0.175], [0.595, 0.14], [0.56, 0.075], [0.665, 0.01], [0.56, -0.05], [0.555, -0.13], [0.43, -0.115], [0.36, -0.19], [0.25, -0.14], [0.13, -0.145], [0.045, -0.06], [0, 0]];
/** Feuille morte : limbe gaufré entre ses nervures, puis lobes et bords enroulés par des plis successifs (la surface garde ses longueurs, comme une vraie feuille qui sèche). */
function feuille(r) {
  const { taille: L, lobes } = FEUILLE, o = new Forme(), d = 99 * r(), bord = [];
  const cote = s => CONTOUR.map(([x, y]) => [s * x * L * mel(0.95, 1.05, r()), y * L * mel(0.97, 1.03, r())]), dents = [...cote(1), ...cote(-1).reverse().slice(1, -1)], n = dents.length;
  const vive = i => { const [[a, b], [c, e], [f, g]] = [-1, 0, 1].map(k => dents[(i + k + n) % n]); return (c - a) * (g - e) < (e - b) * (f - c); }; // une dent : le contour y tourne vers le dedans
  for (let i = 0; i < n; i++) { // entre deux pointes, qui restent vives, le bord file en courbes souples
    const [A, B, C, D] = [-1, 0, 1, 2].map(k => dents[(i + k + n) % n]), pente = (j, a, b) => [0, 1].map(k => (vive(j) ? C[k] - B[k] : 0.5 * (b[k] - a[k]))), u = pente(i, A, C), v = pente((i + 1) % n, B, D);
    for (let k = 0; k < 4; k++) { const t = k / 4, [x, y] = [0, 1].map(j => (1 + 2 * t) * (1 - t) ** 2 * B[j] + t * (1 - t) ** 2 * u[j] + t * t * (3 - 2 * t) * C[j] - t * t * (1 - t) * v[j]); bord.push([x + 0.45 * bruit(x * 0.7 + d, y * 0.7, 2), y + 0.45 * bruit(x * 0.7, y * 0.7 + d, 3)]); }
  }
  const dedans = (x, y) => { let q = false; for (let i = 0, j = bord.length - 1; i < bord.length; j = i++) { const [a, b] = bord[i], [c, e] = bord[j]; if (b > y !== e > y && x < (c - a) * (y - b) / (e - b) + a) q = !q; } return q; };
  const auBord = (x, y) => { // distance au contour et point le plus proche
    let e = 1e9, X = 0, Y = 0;
    for (let k = 0, b = bord.length - 1; k < bord.length; b = k++) {
      const [x0, y0] = bord[b], ux = bord[k][0] - x0, uy = bord[k][1] - y0, t = borne(((x - x0) * ux + (y - y0) * uy) / (ux * ux + uy * uy)), px = x0 + t * ux, py = y0 + t * uy, q = (x - px) ** 2 + (y - py) ** 2;
      if (q < e) { e = q; X = px; Y = py; }
    }
    return [sqrt(e), X, Y];
  };
  // plis : au-delà d'une ligne (direction dx, dy, distance s0) la feuille s'enroule sur un cylindre de rayon 1/k
  const plis = [[0, 1, 0.48, 1 / 17], [0.78, 0.62, 0.42, 1 / 13], [-0.78, 0.62, 0.36, 1 / 24], [0.98, -0.2, 0.30, 1 / 15], [-0.98, -0.2, 0.34, -1 / 30], [1, 0, 0.02, 1 / 62], [-1, 0, 0.02, 1 / 44]];
  const plier = (x, y) => {
    const [d1, d2] = nervation(x, y); let p = [x, 1.5 * bruit(x * 0.085 + d, y * 0.085, 1) + 0.6 * bruit(x * 0.23, y * 0.23 + d, 5) - 0.7 * max(Math.exp(-((d1 / 1.3) ** 2)), 0.7 * Math.exp(-((d2 / 1.1) ** 2))), y];
    for (const [dx, dy, s0, k] of plis) {
      const u = p[0] * dx + p[2] * dy - s0 * L; if (u <= 0) continue;
      const a = k * u, h = p[1], v = sin(a) / k - h * sin(a), e = v - u; p = [p[0] + dx * e, (1 - cos(a)) / k + h * cos(a), p[2] + dy * e];
    }
    return p;
  };
  const dessous = (x, y, e) => { const p = plier(x, y); return plus(p, unite(vect(plus(plier(x, y + 0.5), p, -1), plus(plier(x + 0.5, y), p, -1))), -e); }; // à la distance e sous le revers
  const pas = 1.0, ligne = pas * 0.866, X = floor(0.78 * L / pas), Y0 = floor(-0.24 * L / ligne), Y1 = floor(1.06 * L / ligne), l = 2 * X + 1, nds = new Map(), dans = new Uint8Array(l * (Y1 - Y0 + 1)), coord = (i, j) => [(i - X + (j & 1) / 2) * pas, j * ligne];
  for (let j = Y0; j <= Y1; j++) for (let i = 0; i < l; i++) dans[(j - Y0) * l + i] = dedans(...coord(i, j)) ? 1 : 0;
  const noeud = (i, j) => {
    const c = (j - Y0) * l + i; if (nds.has(c)) return nds.get(c);
    let [x, y] = coord(i, j), [e, X, Y] = auBord(x, y); if (!dans[c]) { x = X; y = Y; e = 0; } // hors du limbe : ramené sur le contour
    const base = teinte(teinte([0.345, 0.190, 0.076], [0.250, 0.128, 0.050], 0.5 + 0.5 * bruit(x * 0.11, y * 0.11, d)), [0.120, 0.062, 0.030], 0.65 * lisse(3.2, 0, e));
    const id = o.sommet(plier(x, y), base, [0.72, 0.55, 1, 0.5, LAME], null, x + 100, y + 100); nds.set(c, id); return id;
  };
  for (let j = Y0; j < Y1; j++) for (let i = 0; i < l - 1; i++) {
    const T = j & 1 ? [[[i, j], [i + 1, j + 1], [i, j + 1]], [[i, j], [i + 1, j], [i + 1, j + 1]]] : [[[i, j], [i + 1, j], [i, j + 1]], [[i + 1, j], [i + 1, j + 1], [i, j + 1]]];
    for (const t of T) if (t.some(([a, b]) => dans[(b - Y0) * l + a])) { const [a, b, c] = t.map(n => noeud(...n)); o.tri(a, c, b); }
  }
  // grosses nervures, en relief au revers, et pétiole : sa base évasée et creuse coiffait le bourgeon de l'année suivante
  const m = [0.7, 0.1, 1, 0.6, FIBRE], brun = (v, a) => fois(teinte([0.300, 0.185, 0.085], [0.175, 0.100, 0.048], lisse(0.45, 1, v)), 1 + 0.35 * bruit(v * 5, 2.4 * cos(a) + d, 2.4 * sin(a)) + 0.30 * bruit(v * 26, 1.5 * cos(a), 1.5 * sin(a) + d));
  for (const [k, [x, y, q]] of lobes.entries()) { const R = v => (k < 3 ? 0.62 : 0.45) * (1 - 0.75 * v); tige(o, Array.from({ length: 15 }, (_, i) => { const u = q * 0.9 * i / 14; return dessous(x * u, y * u, 1.05 * R(i / 14) + 0.14); }), 5, R, () => [0.320, 0.205, 0.098], m); }
  const attache = plier(0, 0)[1] - 0.35;                              // le pétiole naît sous le limbe, sans s'amincir : c'est de lui que partent les nervures
  const petiole = Array.from({ length: 21 }, (_, k) => { const i = k - 3; return i < 0 ? dessous(0, -1.55 * i, 0.55 - 0.15 * i) : [1.4 * sin(i * 0.17), attache + 0.021 * i * i, -1.55 * i]; });
  tige(o, petiole, 9, v => mel(0.70, 0.90, v) * mel(0.4, 1, lisse(0, 0.12, v)) + 1.0 * lisse(0.82, 0.98, v), brun, m, [2.4, [0.060, 0.036, 0.020]]);
  o.souple = true; return o.lisser();
}

// ── Ce qu'un autre oiseau a perdu ────────────────────────────────────────────
/** Petite plume de couverture : vexille gris un peu fendu, duvet blanc à la base, rachis arqué. */
function plume(r) {
  const o = new Forme(), axe = u => { const z = 27 * u - 13; return [0.9 * sin(0.16 * z), 2.6 - 0.017 * z * z, z]; }, tang = u => unite(plus(axe(u + 0.01), axe(u - 0.01), -1));
  tige(o, Array.from({ length: 15 }, (_, i) => axe(i / 14)), 5, v => mel(0.27, 0.05, v), v => teinte([0.560, 0.500, 0.390], [0.330, 0.320, 0.310], v), [0.45, 0.2, 1, 0]).lisser();
  o.N = Array.from(o.N);
  // vexille : des paquets de barbes accrochées, qui s'écartent par endroits
  for (const s of [-1, 1]) {
    let ecart = 0;
    for (let k = 0; k < 36; k++) {
      if (r() < 0.10) ecart = mel(-0.20, 0.12, r()); ecart *= 0.86;
      const q = k / 35, u = 0.30 + 0.695 * q, p = axe(u), T = tang(u), S = unite(vect([0, 1, 0], T)), Y = vect(T, S), a = mel(0.98, 0.30, q ** 1.4) + ecart + 0.05 * cloche(r), L = mel(4.4, 5.7, sin(PI * min(1, 1.5 * q))) * (1 - 0.62 * q ** 3) * mel(0.93, 1.05, r());
      const gris = fois(teinte([0.440, 0.436, 0.430], [0.268, 0.274, 0.296], lisse(0, 0.3, q)), mel(0.9, 1.1, r())); let g = -1;
      for (let i = 0; i <= 4; i++) {
        const d = L * i / 4, c = cos(a - 0.05 * d), n = sin(a - 0.05 * d), l = 0.36 * [1, 1.12, 1.1, 0.95, 0.42][i], h = -0.026 * d * d + 0.05 * ecart * d, N = unite(plus(Y, S, 0.055 * s * d)), m = [0.62, 0.45, 1, 0.9, LAME];
        const M = plus(plus(plus(p, T, c * d), S, s * n * d), Y, h), A = o.sommet(plus(M, T, -l), gris, m, N, 0.12 * d + 9 * s + 20, 3.2 * (27 * u - l)), B = o.sommet(plus(M, T, l), gris, m, N, 0.12 * d + 9 * s + 20, 3.2 * (27 * u + l));
        if (i) { s > 0 ? (o.tri(g, A, g + 1), o.tri(A, B, g + 1)) : (o.tri(g, g + 1, A), o.tri(A, g + 1, B)); } g = A;
      }
    }
  }
  // duvet de la base : barbes molles, barbules si fines que le jour passe au travers ; dessinées quatre fois trop larges, elles prennent vers le bout la valeur de ce qu'elles voileraient
  const voile = [0.250, 0.225, 0.165];
  const m = [0.9, 1, 1, 0], centre = [0, 0, -6], n = p => unite(plus(unite(plus(p, centre, -1)), [0, 1, 0], 0.7)), blanc = u => teinte([0.780, 0.755, 0.720], [0.610, 0.600, 0.590], u);
  for (let k = 0; k < 30; k++) {
    const s = k & 1 ? 1 : -1, L = 7.5 * mel(0.5, 1.15, r()), leve = mel(-0.35, 1.3, r()), P = [axe(mel(0.15, 0.36, r()))], tors = [cloche(r) * 0.34, cloche(r) * 0.30, cloche(r) * 0.34 + 0.05], onde = 6 * r(); let v = unite([s * cos(leve), sin(leve) * 0.8, mel(-0.4, 0.9, r())]);
    for (let i = 1; i <= 8; i++) { v = unite(plus(plus(v, tors, 0.6), [0.2 * sin(i * 1.5 + onde), -0.03 * i, 0.2 * cos(i * 1.9 + onde)])); P.push(plus(P[i - 1], v, L / 8)); }
    for (let i = 0; i < 8; i++) {
      const T = unite(plus(P[i + 1], P[i], -1)), e = unite(vect(T, [0.3, 1, 0.2])), f = vect(T, e), l = 0.022 * (1 - 0.07 * i), c = blanc(i / 8), pied = teinte(c, voile, 0.3), bout = teinte(c, voile, 0.85), N = n(P[i]);
      for (const [a, b] of [[P[i], P[i + 1]], [P[i + 1], P[i]]]) o.brin(a, b, e, l, c, c, m, N, -(k + 1) / 31); // l'axe, deux triangles tête-bêche
      for (let j = 0; j < 20; j++) { // barbules
        const p = plus(fois(P[i], 1 - j / 20), P[i + 1], j / 20), a = TAU * r(), q = mel(1.5, 0.55, i / 8) * mel(0.3, 1.2, r()), w = plus(plus(fois(e, cos(a)), f, sin(a)), T, mel(0.5, 2.2, r()));
        o.brin(p, plus(plus(p, unite(w), q), [0, 1, 0], -0.25 * q * r()), T, 0.013, pied, bout, m, N);
      }
    }
  }
  return o;
}

/** Mousse des joints, une tortule des murs : rosettes de petites feuilles en langue, et de rares capsules au bout d'une soie. */
function mousse(r, cartes, joints) {
  const o = new Forme(), N = new THREE.Vector3();
  const vert = [[0.052, 0.058, 0.016], [0.176, 0.186, 0.050]], sec = [[0.070, 0.050, 0.020], [0.230, 0.165, 0.062]];
  const ajouter = e => { const b = o.nb, { P, C, M, N } = e.lisser(); for (let i = 0; i < e.nb; i++) o.sommet(P.slice(3 * i, 3 * i + 3), C.slice(3 * i, 3 * i + 3), M.slice(5 * i, 5 * i + 5), N.slice(3 * i, 3 * i + 3)); for (const i of e.I) o.I.push(b + i); };
  const sporophyte = p => { // une soie rousse, une capsule étroite et son opercule pointu
    const H = mel(6, 11, r()), pen = [cloche(r) * 0.4, 0, cloche(r) * 0.4], long = mel(2.1, 2.9, r()), mur = r(), fil = Array.from({ length: 9 }, (_, i) => { const t = i / 8; return plus(plus(p, [0, 1, 0], H * t), pen, 0.8 * H * t * t); }), D = unite(plus(plus(fil[8], fil[7], -1), pen, 0.5));
    ajouter(tige(new Forme(), fil, 4, t => mel(0.075, 0.055, t), t => teinte([0.120, 0.036, 0.016], [0.210, 0.115, 0.040], t), [0.55, 0.2, 1, 0]));
    const urne = [0.07, 0.17, 0.235, 0.255, 0.25, 0.235, 0.215, 0.24, 0.13, 0.05, 0.02], pas = i => long * [0, 0.08, 0.2, 0.35, 0.5, 0.62, 0.70, 0.715, 0.80, 0.91, 1][i], n = urne.length - 1;
    const brun = t => (t > 0.65 ? [0.115, 0.042, 0.020] : teinte(teinte([0.145, 0.125, 0.040], [0.105, 0.058, 0.026], mur), [0.150, 0.082, 0.032], lisse(0.35, 0.6, t)));
    ajouter(tige(new Forme(), urne.map((_, i) => plus(plus(fil[8], D, pas(i)), pen, 0.05 * pas(i) ** 2)), 8, t => urne[Math.round(t * n)], brun, [0.6, 0.12, 1, 0]));
  };
  const surface = (s, w) => { // point et normale moyenne du coussin
    const g = Math.sign(w), f = borne((abs(w) - PROFIL.plat) / PROFIL.rayon, 0, PI / 2), h = cartes.hauteur(s, w), e = 0.012, ds = (cartes.hauteur(s + e, w) - cartes.hauteur(s - e, w)) / (2 * e), dw = (cartes.hauteur(s, w + e) - cartes.hauteur(s, w - e)) / (2 * e);
    N.set(g * sin(f) - dw * cos(f), cos(f) + g * dw * sin(f), -ds).normalize();
    return { p: [100 * (PROFIL.axe + g * (min(abs(w), PROFIL.plat) + (PROFIL.rayon + h) * sin(f))), 100 * ((PROFIL.rayon + h) * cos(f) - PROFIL.rayon), 100 * s], n: [N.x, N.y, N.z] };
  };
  // Une feuille : une langue pliée le long de sa nervure. Les plus basses, presque cachées, ont le bout coupé ; les autres finissent en pointe, d'où part de près un poil d'argent.
  const feuille = (base, d, axe, n, T, q, [c0, c1], pointue, pres) => {
    const leve = mel(0.25, 1.25, q), L = T * mel(1.9, 1.2, q), l = 0.25 * T, lat = vect(axe, d), nf = unite(plus(plus(axe, d, -0.35 * sin(leve)), n, 0.5)), cm = teinte(c0, c1, 0.6), m0 = [0.8, 0.35, 0.22, 0], m1 = [0.72, 0.6, 0.72, 0], m2 = [0.7, 0.8, 1, 0];
    const le = (u, arc) => plus(plus(base, d, L * u * cos(leve - arc * u)), axe, L * u * sin(leve - arc * u) + 0.10 * L * sin(PI * u)); // elle se cambre vers le dehors
    const [u, k] = pointue ? [0.86, 0.62] : [0.96, 0.42], milieu = le(0.52, 0.3), epaule = le(u, 0.3), cote = (p, s, k, t, c, m) => o.sommet(plus(plus(p, lat, s * l * k), axe, 0.35 * l * k), c, m, unite(plus(nf, lat, 0.55 * s)), s, t);
    const A = o.sommet(base, c0, m0, nf), G = cote(milieu, -1, 1, 0.55, cm, m1), C = o.sommet(milieu, fois(cm, 0.8), m1, nf, 0, 0.55), D = cote(milieu, 1, 1, 0.55, cm, m1); o.tri(A, G, C); o.tri(A, C, D);
    const H = cote(epaule, -1, k, u, c1, m2), I = cote(epaule, 1, k, u, c1, m2); o.tri(G, H, C); o.tri(H, I, C); o.tri(I, D, C); if (!pointue) return;
    const bout = le(1, 0.3); o.tri(H, o.sommet(bout, c1, m2, nf, 0, 1), I); if (!pres) return;
    const poil = [0.420, 0.410, 0.360], h = plus(bout, unite(plus(plus(bout, epaule, -1), direction(r), 0.10 * T)), T * mel(0.35, 1.0, r()));
    o.brin(bout, h, lat, 0.024, poil, poil, m2, nf);
  };
  for (const { s: s0, pas, taille, pres } of joints) for (let w = -2.05, i = 0; w < 2.05; w += pas, i++) for (let s = s0 - 0.13 + 0.5 * pas * (i & 1); s < s0 + 0.13; s += pas) { // en quinconce, un peu bousculées ; assez large pour les fissures que la mousse a gagnées
    const a = s + (r() - 0.5) * 0.7 * pas, b = w + (r() - 0.5) * 0.7 * pas, k = cartes.mousse(a, b); if (k < 0.3 || r() > 1.3 * k) continue;
    const { p, n } = surface(a, b), age = lisse(0.05, 0.5, bruit(a * 9, b * 7, 4) + 0.35 * cloche(r)), T = mel(0.62, 1.15, r()) * mel(0.7, 1, k) * taille;
    const axe = unite(plus(n, direction(r), 0.42)), u = unite(vect(axe, [0.31, 0.2, 0.93])), v = vect(axe, u), tour = TAU * r(), clair = mel(0.7, 1.25, r());
    const pied = plus(p, n, -0.35), nb = pres ? 8 : 7, couleurs = [fois(teinte(vert[0], sec[0], age), clair), fois(teinte(vert[1], sec[1], age), clair)];
    for (let i = 0; i < nb; i++) { const q = i / (nb - 1), c = tour + i * OR; feuille(plus(pied, axe, 0.9 * T * q), plus(fois(u, cos(c)), v, sin(c)), axe, n, T, q, couleurs, i > 1, pres); }
    if (pres && r() < 0.055 && bruit(a * 7, b * 5, 9) > 0.25) sporophyte(p);
  }
  return o;
}

// ── Pose ─────────────────────────────────────────────────────────────────────
/** Assied une forme sur la pierre en (x, z) : renvoie la matrice qui l'y amène. `enfonce` : prise dans le grain, en mm. */
function asseoir(forme, sol, x, z, lacet, enfonce = 0.12, bascule = 0.35) {
  const n = forme.nb, saut = max(1, floor(n / 110)), pts = [], g = [0, 0, 0];
  for (let i = 0; i < 3 * n; i++) g[i % 3] += forme.P[i] / n;
  for (let i = 0; i < n; i += saut) if (forme.P[3 * i + 1] <= g[1] + 1) pts.push(forme.P[3 * i], forme.P[3 * i + 1], forme.P[3 * i + 2]);
  const e = new THREE.Euler(0, 0, 0, 'YXZ'), M = new THREE.Matrix4(), m = M.elements;
  const appui = (a, b) => { // où la forme, inclinée ainsi, vient toucher : [élévation, altitude du centre de gravité]
    M.makeRotationFromEuler(e.set(a, lacet, b)); let h = -Infinity;
    for (let i = 0; i < pts.length; i += 3) { const X = pts[i], Y = pts[i + 1], Z = pts[i + 2]; h = max(h, sol(x + m[0] * X + m[4] * Y + m[8] * Z, z + m[2] * X + m[6] * Y + m[10] * Z) - (m[1] * X + m[5] * Y + m[9] * Z)); }
    return [h, h + m[1] * g[0] + m[5] * g[1] + m[9] * g[2]];
  };
  let a = 0, b = 0, [h, E] = appui(0, 0);
  for (let pas = bascule; pas > 0.012; pas *= 0.5) for (let k = 0; k < 3; k++) {
    let mieux = null;
    for (const [i, j] of [[pas, 0], [-pas, 0], [0, pas], [0, -pas]]) { const [q, F] = appui(a + i, b + j); if (F < E - 1e-3) { E = F; mieux = [a + i, b + j, q]; } }
    if (!mieux) break; [a, b, h] = mieux;
  }
  M.makeRotationFromEuler(e.set(a, lacet, b)).setPosition(x, h - enfonce, z);
  return M;
}

/** Une feuille morte est souple : là où une bosse de la pierre la rencontre, elle se soulève au lieu de se laisser percer. */
function epouser(forme, sol, { elements: m }) {
  const { P, M } = forme, k = 0.8;
  for (let i = 0; i < forme.nb; i++) {
    const a = 3 * i, x = P[a], y = P[a + 1], z = P[a + 2], Y = m[1] * x + m[5] * y + m[9] * z + m[13], marge = M[5 * i + 4] === LAME ? 0.45 : 0.2; // les nervures sont au revers
    const S = sol(m[0] * x + m[4] * y + m[8] * z + m[12], m[2] * x + m[6] * y + m[10] * z + m[14]) + marge, e = max(k - abs(Y - S), 0) / k, d = max(Y, S) + e * e * k * 0.25 - Y;
    P[a] += m[1] * d; P[a + 1] += m[5] * d; P[a + 2] += m[9] * d;
  }
  forme.lisser();
}

/** Modèle les objets ; ne dépend pas de la pierre, et s'exécute pendant que la carte graphique compile. */
export function modelerObjets({ graine = 5, qualite = 1 } = {}) {
  const r = alea(graine * 7919 + 11), fin = qualite >= 1 ? 1 : 0;
  // [forme, profondeur t, le long s (unités), lacet, enfoncement en mm, gêne : assez gros pour que l'oiseau n'y mette pas le pied]
  const poses = [
    [feuille(r), -0.68, -1.84, 2.55, 0.1, true], [brindille(r), 0.40, 0.80, 0.30, 0.15], [plume(r), 0.06, 1.50, 2.62, 0.25], [tournesol(r), 0.24, -1.16, 0.9, 0.1, true],
    ...[[0.46, -1.42, 1.9, true], [0.50, -0.80, 0.4, false], [0.13, -1.38, 2.6, false]].map(([t, s, a, sillon]) => [ble(r, sillon), t, s, a, 0.12, true]),
    ...[[0.40, -0.98, 4.9, 1], [0.56, -1.14, 3.3, 0], [0.20, -0.90, 2.7, 1], [0.60, -0.70, 2.3, 0], [0.32, -1.28, 2.0, 0]].map(([t, s, R, c]) => [miette(r, R, (R > 3 ? 3 : 2) + fin, c), t, s, c ? 0.8 * cloche(r) : TAU * r(), 0.15, true]),
    ...Array.from({ length: 26 }, (_, i) => [miette(r, i < 8 ? mel(0.8, 1.35, r()) : mel(0.35, 0.7, r()), i < 8 ? 1 + fin : 1, 0), 0.40 + 0.30 * cloche(r), -1.02 + 0.55 * cloche(r), TAU * r(), 0.08]),
    ...Array.from({ length: 8 }, () => [fetu(r), mel(-1.9, 1.7, r()), mel(-2.6, 2.6, r()), TAU * r(), 0.08]),
  ];
  // graviers et sable : ils rouleront jusqu'au creux le plus proche
  const roule = [];
  for (const [n, R0, R1] of [[28, 1.3, 2.9], [90, 0.6, 1.2], [560, 0.26, 0.58]]) for (let i = 0; i < n; i++) {
    const R = mel(R0, R1, r() ** 2), niveau = R > 1.1 ? 1 + fin : R > 0.53 ? 1 : 0;
    roule.push([caillou(r, R, niveau), mel(-1.85, 1.65, r()), mel(-3.2, 2.9, r() * 0.5 + (0.5 + 0.5 * cloche(r)) * 0.5), TAU * r()]);
  }
  return { poses, roule, r };
}

/** Pose les objets sur la pierre cuite et les fond en une géométrie. `obstacles` : ce que l'oiseau doit contourner, en disques { x, z, rayon } du monde. */
export function poserObjets({ poses, roule, r }, cartes, { qualite = 1 } = {}) {
  const sol = (x, z) => cartes.hauteur(z / 100, x / 100 - PROFIL.axe) * 100, tout = [], obstacles = [], D = AXE_D, L = AXE_L;
  const loin = (t, s) => norme(100 * s + 10.6, 100 * t - 0.4);             // distance aux pieds (mm)
  for (const [f, t, s, a, e, gene] of poses) if (loin(t, s) > 66) {
    const m = asseoir(f, sol, 100 * t, 100 * s, a, e); if (f.souple) epouser(f, sol, m); tout.push([f, m]); if (!gene) continue;
    let q = 0; for (let i = 0; i < f.P.length; i += 3) q = max(q, norme(f.P[i], f.P[i + 2])); obstacles.push({ x: D.x * t + L.x * s, z: D.z * t + L.z * s, rayon: q / 100 });
  }
  for (const [f, t, s, a] of roule) {
    let x = 100 * t, z = 100 * s; const gros = f.nb > 50;
    for (let k = 0; k < 14; k++) { const e = gros ? 2.2 : 1.1, gx = sol(x + e, z) - sol(x - e, z), gz = sol(x, z + e) - sol(x, z - e), l = norme(gx, gz); if (l < 0.05) break; const q = 0.9 * min(l, 1) / l; x -= gx * q; z -= gz * q; }
    if (loin(x / 100, z / 100) < (gros ? 78 : 60) || abs(x + 10) > 176) continue;
    tout.push([f, asseoir(f, sol, x, z, a, gros ? 0.15 : 0.08, gros ? 0.35 : 0)]);
  }
  const ici = JOINTS[0].filter(j => j > -420 && j < 399).map(j => { const pres = abs(j) < 200; return { s: j / 100, pres, taille: pres ? 1 : 1.2, pas: (pres ? 0.0166 : 0.0225) / min(1, 0.4 + 0.6 * qualite) }; });
  tout.push([mousse(r, cartes, ici), new THREE.Matrix4()]);

  // ── fonte : positions en unités du monde, matière sur deux fois quatre octets
  let nv = 0, ni = 0; for (const [f] of tout) { nv += f.nb; ni += f.I.length; }
  const P = new Float32Array(nv * 3), N = new Int8Array(nv * 4), C = new Uint8Array(nv * 4), M = new Uint8Array(nv * 4), F = new Float32Array(nv * 2), I = new Uint32Array(ni), boite = new THREE.Box3(), q = new THREE.Vector3();
  const octet = x => 255 * borne(x); let v = 0, k = 0;
  for (const [f, { elements: m }] of tout) {
    const debut = v; for (const i of f.I) I[k++] = v + i;
    for (let i = 0; i < f.nb; i++, v++) {
      const a = 3 * i, x = f.P[a], y = f.P[a + 1], z = f.P[a + 2], u = f.N[a], w = f.N[a + 1], e = f.N[a + 2], b = 5 * i;
      const X = (m[0] * x + m[4] * y + m[8] * z + m[12]) / 100, Y = (m[1] * x + m[5] * y + m[9] * z + m[13]) / 100, Z = (m[2] * x + m[6] * y + m[10] * z + m[14]) / 100;
      const nx = m[0] * u + m[4] * w + m[8] * e, ny = m[1] * u + m[5] * w + m[9] * e, nz = m[2] * u + m[6] * w + m[10] * e;
      P.set([D.x * X + L.x * Z, Y, D.z * X + L.z * Z], 3 * v); boite.expandByPoint(q.set(Z, X, Y));
      N.set([127 * (D.x * nx + L.x * nz), 127 * ny, 127 * (D.z * nx + L.z * nz)], 4 * v);
      C.set([octet(sqrt(f.C[a])), octet(sqrt(f.C[a + 1])), octet(sqrt(f.C[a + 2])), octet(f.M[b + 1])], 4 * v);
      M.set([octet(f.M[b]), octet(f.M[b + 2]), octet(f.M[b + 3]), octet(f.M[b + 4])], 4 * v);
      F[2 * v] = f.F[2 * i]; F[2 * v + 1] = f.F[2 * i + 1];
    }
    for (let i = 0; i < f.brins.length; i += 3) { // brins fins : au lieu d'une trame, l'axe (projeté sur un octaèdre), le rang et une marque pour la pointe ; et la demi-largeur, signée selon le bord
      const a = debut + f.brins[i], [x, y, z] = [0, 1, 2].map(e => P[3 * a + 6 + e] - 0.5 * (P[3 * a + e] + P[3 * a + 3 + e])), n = abs(x) + abs(y) + abs(z), pli = y < 0, X = x / n, Z = z / n;
      const U = pli ? (1 - abs(Z)) * (X < 0 ? -1 : 1) : X, W = pli ? (1 - abs(X)) * (Z < 0 ? -1 : 1) : Z, rang = floor(64 * f.brins[i + 2]);
      for (const b of [0, 1, 2]) { F[2 * (a + b)] = 4 * rang + U; F[2 * (a + b) + 1] = (b < 2 ? 10 : 20) + W; N[4 * (a + b) + 3] = (b & 1 ? -1 : 1) * 127 * f.brins[i + 1] / LARGEUR_BRIN; }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.BufferAttribute(N, 4, true));
  g.setAttribute('couleur', new THREE.BufferAttribute(C, 4, true)); g.setAttribute('matiere', new THREE.BufferAttribute(M, 4, true)); g.setAttribute('trame', new THREE.BufferAttribute(F, 2)); g.setIndex(new THREE.BufferAttribute(I, 1));
  return { geometrie: g, boite: boite.expandByScalar(0.01), obstacles };
}

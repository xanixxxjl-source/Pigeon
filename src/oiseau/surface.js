// ─────────────────────────────────────────────────────────────────────────────
// Surface du corps : un tube à sections variables, paramétré par
//   u ∈ [0, 1]  du bec (0) à la base de la queue (1), en abscisse curviligne
//   φ ∈ [0, 2π) autour du corps : 0 = dos, π/2 = flanc DROIT (+Z), π = ventre
// Toutes les plumes de contour s'implantent sur cette surface.
// ─────────────────────────────────────────────────────────────────────────────
import { SECTIONS, P, MM } from './anatomie.js';

const N_TABLE = 512;

export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const lerp = (a, b, t) => a + (b - a) * t;
export const lissage = (a, b, x) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Interpolation cubique d'Hermite sur des nœuds non uniformes (tangentes de Catmull-Rom). */
export function spline(xs, ys) {
  const n = xs.length;
  const m = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    if (i === 0) m[i] = (ys[1] - ys[0]) / (xs[1] - xs[0]);
    else if (i === n - 1) m[i] = (ys[n - 1] - ys[n - 2]) / (xs[n - 1] - xs[n - 2]);
    else {
      const h0 = xs[i] - xs[i - 1], h1 = xs[i + 1] - xs[i];
      const d0 = (ys[i] - ys[i - 1]) / h0, d1 = (ys[i + 1] - ys[i]) / h1;
      m[i] = (d0 * h1 + d1 * h0) / (h0 + h1);
    }
  }
  return x => {
    let i = 0;
    if (x >= xs[n - 1]) i = n - 2;
    else while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i];
    const t = clamp((x - xs[i]) / h);
    const t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i]
      + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

function lisser(table, sigma) {
  // Filtre gaussien à bords prolongés par symétrie centrale (préserve les extrémités).
  const n = table.length, r = Math.ceil(sigma * 3), out = new Float64Array(n);
  const k = [];
  let s = 0;
  for (let j = -r; j <= r; j++) { const w = Math.exp(-0.5 * (j / sigma) ** 2); k.push(w); s += w; }
  for (let i = 0; i < n; i++) {
    let a = 0;
    for (let j = -r; j <= r; j++) {
      const q = i + j;
      let v;
      if (q < 0) v = 2 * table[0] - table[Math.min(n - 1, -q)];
      else if (q >= n) v = 2 * table[n - 1] - table[Math.max(0, 2 * (n - 1) - q)];
      else v = table[q];
      a += v * k[j + r];
    }
    out[i] = a / s;
  }
  return out;
}

// ── Construction des tables lissées ──────────────────────────────────────────
const T = SECTIONS.map(s => P(s[0], s[1]));
const B = SECTIONS.map(s => P(s[2], s[3]));
const absc = [0];
for (let i = 1; i < SECTIONS.length; i++) {
  const mx = (T[i][0] + B[i][0] - T[i - 1][0] - B[i - 1][0]) / 2;
  const my = (T[i][1] + B[i][1] - T[i - 1][1] - B[i - 1][1]) / 2;
  // moyenne entre l'axe et les deux contours : évite l'écrasement des sections en éventail
  const dt = Math.hypot(T[i][0] - T[i - 1][0], T[i][1] - T[i - 1][1]);
  const db = Math.hypot(B[i][0] - B[i - 1][0], B[i][1] - B[i - 1][1]);
  absc.push(absc[i - 1] + (Math.hypot(mx, my) * 2 + dt + db) / 4);
}
export const LONGUEUR = absc[absc.length - 1];
const xs = absc.map(a => a / LONGUEUR);

/** Abscisse u de la i-ième section du relevé. */
export const uSection = i => {
  const j = clamp(Math.floor(i), 0, xs.length - 2);
  return lerp(xs[j], xs[j + 1], i - j);
};

function tabuler(ys, sigma) {
  const f = spline(xs, ys);
  const t = new Float64Array(N_TABLE);
  for (let i = 0; i < N_TABLE; i++) t[i] = f(i / (N_TABLE - 1));
  return lisser(t, sigma);
}
const tab = {
  tx: tabuler(T.map(p => p[0]), 3.2), ty: tabuler(T.map(p => p[1]), 3.2),
  bx: tabuler(B.map(p => p[0]), 3.2), by: tabuler(B.map(p => p[1]), 3.2),
  w: tabuler(SECTIONS.map(s => s[4] * MM), 4),
  k: tabuler(SECTIONS.map(s => s[5]), 6),
  q: tabuler(SECTIONS.map(s => s[6]), 6),
};
const lire = (t, u) => {
  const x = clamp(u) * (N_TABLE - 1), i = Math.min(N_TABLE - 2, Math.floor(x)), f = x - i;
  // cubique locale (Catmull-Rom uniforme) : normales sans facettes
  const a = t[Math.max(0, i - 1)], b = t[i], c = t[i + 1], d = t[Math.min(N_TABLE - 1, i + 2)];
  return b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
};

/** Section brute à l'abscisse u. Les dernières sont gardées : un repère relit cinq fois les mêmes. */
const CACHE = Array.from({ length: 8 }, () => ({ u: NaN, s: null })); let tour = 0;
export function section(u) {
  for (const c of CACHE) if (c.u === u) return c.s;
  const c = CACHE[tour = (tour + 1) & 7]; c.u = u; return c.s = calculer(u);
}
function calculer(u) {
  return {
    T: [lire(tab.tx, u), lire(tab.ty, u)],
    B: [lire(tab.bx, u), lire(tab.by, u)],
    w: Math.max(0, lire(tab.w, u)),
    k: lire(tab.k, u),
    q: lire(tab.q, u),
  };
}

// ── Modelé : reliefs ajoutés le long de la normale ───────────────────────────
// Chaque relief est une gaussienne en (u, φ) ; les reliefs sont symétriques.
const RELIEFS = [
  // [iSection, φ, demi-étendue (sections), demi-étendue φ, amplitude (mm)]
  [5.2, 1.18, 1.5, 0.32, -0.9], // orbite : léger méplat autour de l'œil
  [4.4, 0.78, 1.6, 0.26, 0.5], // arcade
  [6.6, 2.05, 2.1, 0.42, 0.75], // joue
  [2.6, 1.55, 1.1, 0.4, -0.45], // lores
  [8.5, 0.0, 2.2, 0.5, 0.25], // occiput
  [20.5, Math.PI, 3.2, 0.55, 0.9], // bréchet
];
const BOSSES = RELIEFS.map(([i, p, du, dp, amp]) => ({ u0: uSection(i), eu: (uSection(i + du) - uSection(Math.max(0, i - du))) / 2, p, dp, amp }));
function relief(u, phi) {
  let d = 0;
  const a = Math.abs(phi > Math.PI ? phi - 2 * Math.PI : phi);
  for (const { u0, eu, p, dp, amp } of BOSSES) {
    const x = (u - u0) / eu, y = (a - p) / dp, r = x * x + y * y;
    if (r < 24) d += amp * Math.exp(-r);
  }
  return d * MM;
}

function brut(u, phi, out) {
  const s = section(u);
  const c = Math.cos(phi), si = Math.sin(phi);
  const a = c > 0 ? s.k * (1 - c) : s.k - (1 - s.k) * c;
  const lat = s.w * si * (1 + s.q * c * c);
  out[0] = s.T[0] + (s.B[0] - s.T[0]) * a;
  out[1] = s.T[1] + (s.B[1] - s.T[1]) * a;
  out[2] = lat;
  return out;
}

const _a = [0, 0, 0], _b = [0, 0, 0], _c = [0, 0, 0], _d = [0, 0, 0];
const HU = 0.0015, HP = 0.012;

function normaleBrute(u, phi, out) {
  const u0 = Math.max(0, u - HU), u1 = Math.min(1, u + HU);
  brut(u0, phi, _a); brut(u1, phi, _b); brut(u, phi - HP, _c); brut(u, phi + HP, _d);
  const ux = _b[0] - _a[0], uy = _b[1] - _a[1], uz = _b[2] - _a[2];
  const vx = _d[0] - _c[0], vy = _d[1] - _c[1], vz = _d[2] - _c[2];
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz) || 1;
  // orientation vers l'extérieur : le sens (u, φ) est direct vers l'intérieur
  out[0] = nx / l; out[1] = ny / l; out[2] = nz / l;
  return out;
}

const _n = [0, 0, 0];
/** Point de la surface, éventuellement décalé de `h` (unités du modèle) le long de la normale. */
export function point(u, phi, h = 0, out = [0, 0, 0]) {
  brut(u, phi, out);
  const d = relief(u, phi) + h;
  if (d !== 0) {
    normaleBrute(u, phi, _n);
    const s = signeNormale;
    out[0] += _n[0] * d * s; out[1] += _n[1] * d * s; out[2] += _n[2] * d * s;
  }
  return out;
}

// Détermine une fois pour toutes le signe qui rend la normale sortante.
let signeNormale = 1;
{
  const p = brut(uSection(22), Math.PI / 2, [0, 0, 0]);
  const n = normaleBrute(uSection(22), Math.PI / 2, [0, 0, 0]);
  if (n[2] * p[2] < 0) signeNormale = -1;
}

const _p = [0, 0, 0], _q = [0, 0, 0], _r = [0, 0, 0], _s = [0, 0, 0];
/** Repère complet au point (u, φ) : position, normale sortante, tangente vers la queue, tangente autour. */
export function repere(u, phi, h = 0) {
  const p = point(u, phi, h, [0, 0, 0]);
  const u0 = Math.max(0, u - HU), u1 = Math.min(1, u + HU);
  point(u0, phi, h, _p); point(u1, phi, h, _q); point(u, phi - HP, h, _r); point(u, phi + HP, h, _s);
  const du = [(_q[0] - _p[0]) / (u1 - u0), (_q[1] - _p[1]) / (u1 - u0), (_q[2] - _p[2]) / (u1 - u0)];
  const dp = [(_s[0] - _r[0]) / (2 * HP), (_s[1] - _r[1]) / (2 * HP), (_s[2] - _r[2]) / (2 * HP)];
  let n = [
    (du[1] * dp[2] - du[2] * dp[1]) * signeNormale,
    (du[2] * dp[0] - du[0] * dp[2]) * signeNormale,
    (du[0] * dp[1] - du[1] * dp[0]) * signeNormale,
  ];
  const l = Math.hypot(...n) || 1;
  n = n.map(v => v / l);
  return { p, n, du, dp };
}

/** Maillage de la surface (positions, normales, uv = (u, φ/2π)), décalé de `retrait(u, φ)`. */
export function maillage(nu = 220, np = 112, retrait = () => 0) {
  const pos = new Float32Array((nu + 1) * (np + 1) * 3);
  const nor = new Float32Array((nu + 1) * (np + 1) * 3);
  const uv = new Float32Array((nu + 1) * (np + 1) * 2);
  const idx = [];
  let o = 0;
  for (let i = 0; i <= nu; i++) {
    const u = i / nu;
    for (let j = 0; j <= np; j++, o++) {
      const phi = (j / np) * 2 * Math.PI;
      const r = repere(u, phi, retrait(u, phi));
      pos.set(r.p, o * 3); nor.set(r.n, o * 3);
      uv[o * 2] = u; uv[o * 2 + 1] = j / np;
    }
  }
  for (let i = 0; i < nu; i++) for (let j = 0; j < np; j++) {
    const a = i * (np + 1) + j, b = a + 1, c = a + np + 1, d = c + 1;
    if (signeNormale > 0) idx.push(a, c, b, b, c, d); else idx.push(a, b, c, b, d, c);
  }
  return { position: pos, normal: nor, uv, index: new Uint32Array(idx) };
}

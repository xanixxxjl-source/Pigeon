// Iridescence du cou du pigeon biset : table de réflectance d'un cortex de kératine.
//
// Module pur, sans dépendance, utilisable dans Node et dans le navigateur.
//   buildIridescenceLUT(options)     -> Float32Array RGBA (éclairage direct, F(L·H, épaisseur))
//   buildIridescenceEnvLUT(options)  -> Float32Array RGBA (IBL, F intégré sur le lobe, N·V, épaisseur)
//   toHalfFloat(Float32Array)        -> Uint16Array (texture rgba16float, filtrable partout)
//
// Convention des deux tables : X = cosinus de 0 (rasant) à 1 (normal), Y = épaisseur de thicknessMin à
// thicknessMax, valeurs au centre des texels. On échantillonne donc directement avec
//   uv = vec2(cosinus, (épaisseur - thicknessMin) / (thicknessMax - thicknessMin)), filtre linéaire, clamp.
// RVB = réflectance absolue, sRGB linéaire (Rec.709) ; un réflecteur parfait vaut exactement (1, 1, 1).
// A   = réflectance lumineuse Y (avant correction de gamut), pour conserver l'énergie des couches du dessous.
//
// Physique :
//   - film air / kératine / air : le cortex surplombe une médulla pleine de granules de mélanine et d'air,
//     sa face interne donne donc sur de l'AIR (Yin 2006, Nakamura 2008, Huang 2022, Yu 2024) ;
//   - airFraction < 1 fait toucher la mélanine à une partie de la face interne. À laisser à 1 : le spectre mesuré
//     d'une barbule verte est ajusté quatre fois moins bien par un cortex collé à la mélanine ;
//   - le fond mélanique (réflexion diffuse d'environ 5 %) n'interfère pas : il reste dans le shader.

/** Indices de réfraction, lois de Cauchy n = A + B/λ² (λ en nm). Leertouwer 2011, Stavenga 2015. */
export const KERATIN = { A: 1.532, B: 5.89e3 };
export const MELANIN = { A: 1.648, B: 2.37e4, kA: 0.56, kB: 270 };

export const keratinIndex = l => KERATIN.A + KERATIN.B / (l * l);
export const melaninIndex = l => [MELANIN.A + MELANIN.B / (l * l), MELANIN.kA * Math.exp(-l / MELANIN.kB)];

/**
 * Épaisseur qui montre, sous une incidence de cosinus c, la teinte qu'un film d'épaisseur d0 montre à incidence
 * normale (chemin optique d·cosβ constant). Vert le plus pur : d0 = 594 ; magenta le plus pur : d0 = 514.
 * Sert à choisir l'épaisseur d'après l'angle réel entre le soleil et la caméra : c = V·H = cos(angle(V, L) / 2).
 */
export const thicknessAtAngle = (d0, c, n = 1.554) => d0 / Math.sqrt(1 - (1 - c * c) / (n * n));

const step = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/** Profil du cou : s = 0 à la limite tête/cou, 1 au bord du poitrail. Rend l'épaisseur (nm) et la couverture irisée (0..1). */
export function neckProfile(s, { top = 614, bottom = 540, dip = 5, low = 0.45 } = {}) {
  const b = 0.74 * step(0.56, 0.78, s) + 0.26 * step(0.78, 1, s);
  return { thickness: top - dip * step(0.1, 0.6, s) + (bottom - top + dip) * b, coverage: 1 + (low - 1) * step(0.58, 0.82, s) };
}

// ---------------------------------------------------------------------------------------------------------
// Colorimétrie

const lobe = (l, m, s1, s2) => { const t = (l - m) / (l < m ? s1 : s2); return Math.exp(-0.5 * t * t); };

/** Fonctions colorimétriques CIE 1931 2°, approximation analytique de Wyman, Sloan et Shirley (JCGT 2013). */
export function cie1931(l) {
  return [
    1.056 * lobe(l, 599.8, 37.9, 31.0) + 0.362 * lobe(l, 442.0, 16.0, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2),
    0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1),
    1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8),
  ];
}

// Composantes S0, S1, S2 de la lumière du jour CIE, de 380 à 780 nm par pas de 10 nm.
const S0 = [63.4, 65.8, 94.8, 104.8, 105.9, 96.8, 113.9, 125.6, 125.5, 121.3, 121.3, 113.5, 113.1, 110.8, 106.5, 108.8, 105.3, 104.4, 100, 96, 95.1, 89.1, 90.5, 90.3, 88.4, 84, 85.1, 81.9, 82.6, 84.9, 81.3, 71.9, 74.3, 76.4, 63.3, 71.7, 77, 65.2, 47.7, 68.6, 65];
const S1 = [38.5, 35, 43.4, 46.3, 43.9, 37.1, 36.7, 35.9, 32.6, 27.9, 24.3, 20.1, 16.2, 13.2, 8.6, 6.1, 4.2, 1.9, 0, -1.6, -3.5, -3.5, -5.8, -7.2, -8.6, -9.5, -10.9, -10.7, -12, -14, -13.6, -12, -13.3, -12.9, -10.6, -11.6, -12.2, -10.2, -7.8, -11.2, -10.4];
const S2 = [3, 1.2, -1.1, -0.5, -0.7, -1.2, -2.6, -2.9, -2.8, -2.6, -2.6, -1.8, -1.5, -1.3, -1.2, -1, -0.5, -0.3, 0, 0.2, 0.5, 2.1, 3.2, 4.1, 4.7, 5.1, 6.7, 7.3, 8.6, 9.8, 10.2, 8.3, 9.6, 8.5, 7, 7.6, 8, 6.7, 5.2, 7.4, 6.8];

/** Spectre relatif d'une phase de la lumière du jour (4000 à 25000 K). cct = 6504 donne D65. */
export function daylightSpectrum(cct = 6504) {
  const T = cct, u = 1000 / T;
  const x = T <= 7000
    ? 0.244063 + 0.09911 * u + 2.9678 * u * u - 4.6070 * u * u * u
    : 0.237040 + 0.24748 * u + 1.9018 * u * u - 2.0064 * u * u * u;
  const y = -3 * x * x + 2.87 * x - 0.275, m = 0.0241 + 0.2562 * x - 0.7341 * y;
  const M1 = (-1.3515 - 1.7703 * x + 5.9114 * y) / m, M2 = (0.0300 - 31.4424 * x + 30.0717 * y) / m;
  return l => {
    const f = Math.min(39.9999, Math.max(0, (l - 380) / 10)), i = f | 0, t = f - i;
    const s = k => S0[k] + M1 * S1[k] + M2 * S2[k];
    return s(i) * (1 - t) + s(i + 1) * t;
  };
}

// XYZ (D65) -> sRGB linéaire, et matrice de Bradford pour ramener le blanc de l'illuminant sur D65.
const XYZ_TO_RGB = [3.2404542, -1.5371385, -0.4985314, -0.9692660, 1.8760108, 0.0415560, 0.0556434, -0.2040259, 1.0572252];
const BRADFORD = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296];
const BRADFORD_INV = [0.9869929, -0.1470543, 0.1599627, 0.4323053, 0.5183603, 0.0492912, -0.0085287, 0.0400428, 0.9684867];
const mulV = (m, v) => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
const mulM = (a, b) => { const r = []; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r.push(a[3 * i] * b[j] + a[3 * i + 1] * b[3 + j] + a[3 * i + 2] * b[6 + j]); return r; };

/**
 * Poids spectraux directs vers le sRGB linéaire : RVB = somme_k R(λk) * w[k], Y = somme_k R(λk) * wy[k].
 * La normalisation garantit qu'une réflectance spectrale de 1 donne exactement (1, 1, 1), quel que soit l'illuminant.
 */
export function spectralWeights({ lambdaMin = 380, lambdaMax = 780, lambdaStep = 5, cct = 6504, illuminant } = {}) {
  const S = illuminant || daylightSpectrum(cct), lambdas = [], xyz = [], W = [0, 0, 0];
  for (let l = lambdaMin; l <= lambdaMax + 1e-6; l += lambdaStep) {
    const edge = (l === lambdaMin || l > lambdaMax - 1e-6) ? 0.5 : 1; // trapèzes
    const c = cie1931(l).map(v => v * S(l) * edge);
    lambdas.push(l); xyz.push(c); for (let i = 0; i < 3; i++) W[i] += c[i];
  }
  const white = W.map(v => v / W[1]);
  // Blanc de destination : image exacte de (1,1,1) par l'inverse de XYZ_TO_RGB, pour un neutre parfait.
  const d65 = [0.9504700, 1.0000001, 1.0888300];
  const a = mulV(BRADFORD, white), b = mulV(BRADFORD, d65);
  const D = [b[0] / a[0], 0, 0, 0, b[1] / a[1], 0, 0, 0, b[2] / a[2]];
  const M = mulM(XYZ_TO_RGB, mulM(BRADFORD_INV, mulM(D, BRADFORD)));
  const w = xyz.map(c => mulV(M, c.map(v => v / W[1])));
  const sum = w.reduce((s, c) => [s[0] + c[0], s[1] + c[1], s[2] + c[2]], [0, 0, 0]);
  return {
    lambdas: Float64Array.from(lambdas),
    r: Float64Array.from(w, c => c[0] / sum[0]), g: Float64Array.from(w, c => c[1] / sum[1]), b: Float64Array.from(w, c => c[2] / sum[2]),
    y: Float64Array.from(xyz, c => c[1] / W[1]), white,
  };
}

/** Ramène une couleur hors gamut dans le sRGB en la désaturant vers le gris de même luminance (teinte conservée). */
export function fitGamut(rgb) {
  const m = Math.min(rgb[0], rgb[1], rgb[2]);
  if (m >= 0) return rgb;
  const Y = Math.max(0, 0.2126729 * rgb[0] + 0.7151522 * rgb[1] + 0.0721750 * rgb[2]), t = Y / (Y - m || 1);
  return [Y + t * (rgb[0] - Y), Y + t * (rgb[1] - Y), Y + t * (rgb[2] - Y)].map(v => Math.max(0, v));
}

// ---------------------------------------------------------------------------------------------------------
// Film mince

/**
 * Coefficients d'interface pour une longueur d'onde et un cosinus d'incidence dans l'air.
 * Pour chaque polarisation : r01 (réel), rho et phi (module et argument de r12), et pathFactor = 4π n cosθt / λ.
 */
function interfaces(l, c0, onMelanin) {
  const n1 = keratinIndex(l), s2 = Math.max(0, 1 - c0 * c0), c1 = Math.sqrt(1 - s2 / (n1 * n1));
  const rs = (c0 - n1 * c1) / (c0 + n1 * c1), rp = (n1 * c0 - c1) / (n1 * c0 + c1);
  const out = { k: 4 * Math.PI * n1 * c1 / l, rs, rp };
  if (!onMelanin) { out.s = [-rs, 0]; out.p = [-rp, 0]; return out; } // relations de Stokes
  // Substrat absorbant N2 = n + ik : cosθ2 = sqrt(1 - s²/N2²), racine de partie réelle positive.
  const [n, k] = melaninIndex(l), nn = n * n - k * k, nk = 2 * n * k, den = nn * nn + nk * nk;
  const ur = 1 - s2 * nn / den, ui = s2 * nk / den, mod = Math.hypot(ur, ui);
  const cr = Math.sqrt((mod + ur) / 2), ci = Math.sign(ui || 1) * Math.sqrt(Math.max(0, (mod - ur) / 2));
  const qr = n * cr - k * ci, qi = n * ci + k * cr;                 // N2 cosθ2
  const div = (ar, ai, br, bi) => { const m = br * br + bi * bi, x = (ar * br + ai * bi) / m, y = (ai * br - ar * bi) / m; return [Math.hypot(x, y), Math.atan2(y, x)]; };
  out.s = div(n1 * c1 - qr, -qi, n1 * c1 + qr, qi);
  out.p = div(n * c1 - n1 * cr, k * c1 - n1 * ci, n * c1 + n1 * cr, k * c1 + n1 * ci);
  return out;
}

/**
 * Réflectance d'Airy (ondes multiples) moyennée sur une épaisseur gaussienne d'écart-type relatif sigma.
 * R = 1 - (1-r01²)(1-rho²) / (1 + a² + 2a cosψ), a = r01·rho ; la fraction se développe en
 * [1 + 2 Σ (-a)^m cos(mψ)] / (1-a²), et la moyenne gaussienne multiplie chaque harmonique par exp(-m²s²/2).
 * La moyenne est donc exacte, sans quadrature.
 */
function airyMean(r01, rho, phi, psi0, s) {
  const a = r01 * rho, psi = psi0 + phi;
  if (s < 1e-3) return (r01 * r01 + rho * rho + 2 * a * Math.cos(psi)) / Math.max(1e-12, 1 + a * a + 2 * a * Math.cos(psi));
  let sum = 1, am = 1;
  for (let m = 1; m <= 400; m++) {
    am *= -a; const t = 2 * am * Math.exp(-0.5 * m * m * s * s);
    sum += t * Math.cos(m * psi);
    if (Math.abs(t) < 1e-7) break;
  }
  const d = 1 - a * a;
  return d < 1e-9 ? 1 : 1 - (1 - r01 * r01) * (1 - rho * rho) * sum / d;
}

/** Réflectance spectrale non polarisée du cortex : longueur d'onde et épaisseur en nm, cosinus dans l'air. */
export function cortexReflectance(l, cosTheta, thickness, { thicknessSigma = 0.03, airFraction = 1 } = {}) {
  const c0 = Math.min(1, Math.max(0, cosTheta));
  const f = mel => { const q = interfaces(l, c0, mel), psi = q.k * thickness, s = psi * thicknessSigma; return 0.5 * (airyMean(q.rs, q.s[0], q.s[1], psi, s) + airyMean(q.rp, q.p[0], q.p[1], psi, s)); };
  return (airFraction > 0 ? airFraction * f(false) : 0) + (airFraction < 1 ? (1 - airFraction) * f(true) : 0);
}

/**
 * Table pour l'éclairage direct. X = cos de l'angle d'incidence sur la barbule (passer L·H), Y = épaisseur.
 *
 * thicknessSigma : écart-type relatif de l'épaisseur dans un pixel (0,03 = 3 %) ; au-dessus de 0,06 tout grisonne.
 * angleSigmaDeg  : dispersion angulaire (degrés), utile pour une grande source ; 0 pour le soleil.
 * airFraction    : part de la face interne du cortex qui donne sur l'air (le reste touche la mélanine) ; garder 1.
 * cct/illuminant : lumière du jour servant à l'intégration ; un réflecteur blanc reste (1, 1, 1).
 * gamut          : true pour désaturer les couleurs hors sRGB, false pour garder les valeurs brutes signées.
 */
export function buildIridescenceLUT({
  width = 128, height = 128, thicknessMin = 480, thicknessMax = 680,
  thicknessSigma = 0.03, angleSigmaDeg = 0, airFraction = 1,
  lambdaMin = 380, lambdaMax = 780, lambdaStep = 5, cct = 6504, illuminant, gamut = true,
} = {}) {
  const w = spectralWeights({ lambdaMin, lambdaMax, lambdaStep, cct, illuminant });
  const acc = new Float64Array(width * height * 4), out = new Float32Array(width * height * 4);
  const nodes = [];
  if (angleSigmaDeg > 0) {
    let t = 0; for (let i = -4; i <= 4; i++) { const z = i * 0.6, g = Math.exp(-0.5 * z * z); nodes.push([z * angleSigmaDeg * Math.PI / 180, g]); t += g; }
    for (const n of nodes) n[1] /= t;
  } else nodes.push([0, 1]);
  const states = [];
  if (airFraction > 0) states.push([false, Math.min(1, airFraction)]);
  if (airFraction < 1) states.push([true, 1 - Math.max(0, airFraction)]);

  for (let i = 0; i < width; i++) {
    const theta = Math.acos((i + 0.5) / width);
    for (const [dt, wa] of nodes) {
      const c0 = Math.cos(Math.min(Math.PI / 2, Math.abs(theta + dt)));
      for (const [mel, ws] of states) for (let k = 0; k < w.lambdas.length; k++) {
        const q = interfaces(w.lambdas[k], c0, mel), wk = wa * ws;
        for (let j = 0; j < height; j++) {
          const psi = q.k * (thicknessMin + (j + 0.5) / height * (thicknessMax - thicknessMin)), s = psi * thicknessSigma;
          const R = wk * 0.5 * (airyMean(q.rs, q.s[0], q.s[1], psi, s) + airyMean(q.rp, q.p[0], q.p[1], psi, s));
          const o = (j * width + i) * 4;
          acc[o] += R * w.r[k]; acc[o + 1] += R * w.g[k]; acc[o + 2] += R * w.b[k]; acc[o + 3] += R * w.y[k];
        }
      }
    }
  }
  for (let o = 0; o < acc.length; o += 4) {
    const c = [acc[o], acc[o + 1], acc[o + 2]], f = gamut ? fitGamut(c) : c;
    out[o] = f[0]; out[o + 1] = f[1]; out[o + 2] = f[2]; out[o + 3] = acc[o + 3];
  }
  return out;
}

/** Lecture bilinéaire côté CPU, avec la même convention que la texture (clamp, centres de texels). */
export function sampleLUT(lut, width, height, u, v) {
  const x = Math.min(width - 1, Math.max(0, u * width - 0.5)), y = Math.min(height - 1, Math.max(0, v * height - 0.5));
  const x0 = x | 0, y0 = y | 0, x1 = Math.min(width - 1, x0 + 1), y1 = Math.min(height - 1, y0 + 1), fx = x - x0, fy = y - y0, r = [0, 0, 0, 0];
  for (let c = 0; c < 4; c++) {
    const a = lut[(y0 * width + x0) * 4 + c] * (1 - fx) + lut[(y0 * width + x1) * 4 + c] * fx;
    const b = lut[(y1 * width + x0) * 4 + c] * (1 - fx) + lut[(y1 * width + x1) * 4 + c] * fx;
    r[c] = a * (1 - fy) + b * fy;
  }
  return r;
}

/**
 * Table pour l'IBL (« split sum ») : intégrale du lobe GGX anisotrope des barbules sous un ciel blanc.
 * X = N·V (N = normale des barbules), Y = épaisseur. À multiplier par l'environnement préfiltré.
 * alphaT est la rugosité en travers de la barbule, alphaB le long de son axe ; le résultat est moyenné en azimut.
 * lut, lutWidth et lutHeight permettent de réutiliser une table directe déjà calculée avec les mêmes épaisseurs.
 */
export function buildIridescenceEnvLUT({ width = 64, height = 64, alphaT = 0.30, alphaB = 0.14, samples = 512, lut, lutWidth = 128, lutHeight = 128, ...options } = {}) {
  const src = lut || buildIridescenceLUT({ ...options, width: lutWidth, height: lutHeight }), out = new Float32Array(width * height * 4);
  const radical = i => { let r = 0, f = 0.5; for (; i; i >>= 1, f /= 2) if (i & 1) r += f; return r; };
  const lambda = (x, y, z) => 0.5 * (Math.sqrt(1 + (alphaT * alphaT * x * x + alphaB * alphaB * y * y) / Math.max(1e-8, z * z)) - 1);
  for (let i = 0; i < width; i++) {
    const nv = (i + 0.5) / width, sv = Math.sqrt(1 - nv * nv), hits = [];
    for (let s = 0; s < samples; s++) {
      const u1 = (s + 0.5) / samples, u2 = radical(s), az = 2 * Math.PI * ((s * 0.6180339887) % 1);
      const vx = sv * Math.cos(az), vy = sv * Math.sin(az), vz = nv;
      // Tirage des normales visibles (Heitz 2018).
      let hx = alphaT * vx, hy = alphaB * vy, hz = vz; const hl = Math.hypot(hx, hy, hz); hx /= hl; hy /= hl; hz /= hl;
      const lq = hx * hx + hy * hy, T1 = lq > 1e-12 ? [-hy / Math.sqrt(lq), hx / Math.sqrt(lq), 0] : [1, 0, 0];
      const T2 = [hy * T1[2] - hz * T1[1], hz * T1[0] - hx * T1[2], hx * T1[1] - hy * T1[0]];
      const r = Math.sqrt(u1), ph = 2 * Math.PI * u2, t1 = r * Math.cos(ph), sm = 0.5 * (1 + hz);
      const t2 = (1 - sm) * Math.sqrt(1 - t1 * t1) + sm * r * Math.sin(ph), t3 = Math.sqrt(Math.max(0, 1 - t1 * t1 - t2 * t2));
      let mx = alphaT * (t1 * T1[0] + t2 * T2[0] + t3 * hx), my = alphaB * (t1 * T1[1] + t2 * T2[1] + t3 * hy), mz = Math.max(1e-6, t1 * T1[2] + t2 * T2[2] + t3 * hz);
      const ml = Math.hypot(mx, my, mz); mx /= ml; my /= ml; mz /= ml;
      const vh = vx * mx + vy * my + vz * mz, lx = 2 * vh * mx - vx, ly = 2 * vh * my - vy, lz = 2 * vh * mz - vz;
      if (vh <= 0 || lz <= 0) continue;
      const lv = lambda(vx, vy, vz), ll = lambda(lx, ly, lz);
      hits.push([vh, (1 + lv) / (1 + lv + ll)]);                     // F · G2 / G1
    }
    for (let j = 0; j < height; j++) {
      const c = [0, 0, 0, 0]; for (const [vh, g] of hits) { const f = sampleLUT(src, lutWidth, lutHeight, vh, (j + 0.5) / height); for (let k = 0; k < 4; k++) c[k] += f[k] * g; }
      for (let k = 0; k < 4; k++) out[(j * width + i) * 4 + k] = c[k] / samples;
    }
  }
  return out;
}

/** Conversion en demi-flottants (rgba16float) : filtrable sans extension, contrairement à rgba32float. */
export function toHalfFloat(src) {
  const f = new Float32Array(1), u = new Uint32Array(f.buffer), out = new Uint16Array(src.length);
  for (let i = 0; i < src.length; i++) {
    f[0] = src[i]; const x = u[0], s = (x >>> 16) & 0x8000, e = ((x >>> 23) & 255) - 112; let m = x & 0x7fffff;
    if (e >= 31) out[i] = s | 0x7bff;                                 // saturation au plus grand fini
    else if (e <= 0) { if (e < -10) { out[i] = s; continue; } m |= 0x800000; const sh = 14 - e; out[i] = s | ((m + (1 << (sh - 1))) >> sh); }
    else out[i] = s | ((((e << 23) | m) + 0x1000) >> 13);
  }
  return out;
}

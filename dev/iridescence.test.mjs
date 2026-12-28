// Vérifications de src/plumes/iridescence-lut.js. Usage : node dev/iridescence.test.mjs
import * as I from '../src/plumes/iridescence-lut.js';
let ko = 0;
const ok = (nom, cond, info = '') => { if (!cond) ko++; console.log(`${cond ? 'ok ' : 'KO '} ${nom} ${info}`); };
const proche = (a, b, e) => Math.abs(a - b) <= e;

// 1) Illuminant : D65 reconstruit par S0, S1, S2 contre la table CIE D65.
const D65 = { 380: 49.9755, 400: 82.7549, 420: 93.4318, 440: 104.865, 460: 117.812, 480: 115.923, 500: 109.354, 520: 104.79, 540: 104.405, 560: 100, 580: 95.788, 600: 90.0062, 620: 87.6987, 640: 83.6992, 660: 80.2146, 680: 78.2842, 700: 71.6091, 720: 61.604, 740: 75.087, 760: 46.4182, 780: 63.3828 };
const S = I.daylightSpectrum(6504);
ok('D65 (écart max < 0,1)', Object.entries(D65).every(([l, v]) => proche(S(+l), v, 0.1)), 'max ' + Math.max(...Object.entries(D65).map(([l, v]) => Math.abs(S(+l) - v))).toFixed(3));

// 2) Blanc : R = 1 donne (1,1,1) sous plusieurs lumières du jour ; chromaticité du blanc D65.
for (const cct of [5000, 5500, 6504, 7500]) {
  const w = I.spectralWeights({ cct }), t = a => a.reduce((s, v) => s + v, 0);
  ok(`blanc ${cct} K`, [w.r, w.g, w.b, w.y].every(a => proche(t(a), 1, 1e-9)));
  if (cct === 6504) { const [X, Y, Z] = w.white, s = X + Y + Z; ok('chromaticité D65 (0,3127 ; 0,3290)', proche(X / s, 0.3127, 0.003) && proche(Y / s, 0.3290, 0.003), `${(X / s).toFixed(4)} ; ${(Y / s).toFixed(4)}`); }
}

// 3) Airy : comparaison à un calcul indépendant en nombres complexes, avec quadrature brute sur l'épaisseur.
const C = { add: (a, b) => [a[0] + b[0], a[1] + b[1]], sub: (a, b) => [a[0] - b[0], a[1] - b[1]], mul: (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]], div: (a, b) => { const d = b[0] ** 2 + b[1] ** 2; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; }, sqrt: a => { const m = Math.hypot(...a), r = Math.sqrt((m + a[0]) / 2), i = Math.sqrt(Math.max(0, (m - a[0]) / 2)); return [r, a[1] < 0 ? -i : i]; }, exp: a => [Math.exp(a[0]) * Math.cos(a[1]), Math.exp(a[0]) * Math.sin(a[1])], abs2: a => a[0] ** 2 + a[1] ** 2 };
function reference(l, c0, d, mel) {
  const s2 = 1 - c0 * c0, N0 = [1, 0], N1 = [I.keratinIndex(l), 0], N2 = mel ? I.melaninIndex(l) : [1, 0], c = N => C.sqrt(C.sub([1, 0], C.div([s2, 0], C.mul(N, N))));
  const c1 = c(N1), c2 = c(N2), C0 = [c0, 0], e = C.exp(C.mul([0, 4 * Math.PI * d / l], C.mul(N1, c1)));
  const fr = (a, b) => C.div(C.sub(a, b), C.add(a, b)), air = (r1, r2) => C.abs2(C.div(C.add(r1, C.mul(r2, e)), C.add([1, 0], C.mul(C.mul(r1, r2), e))));
  return 0.5 * (air(fr(C.mul(N0, C0), C.mul(N1, c1)), fr(C.mul(N1, c1), C.mul(N2, c2))) + air(fr(C.mul(N1, C0), C.mul(N0, c1)), fr(C.mul(N2, c1), C.mul(N1, c2))));
}
let e0 = 0, e1 = 0, mn = 1, mx = 0;
for (const mel of [false, true]) for (const l of [390, 450, 530, 610, 700, 770]) for (const c0 of [0.02, 0.1, 0.3, 0.5, 0.7, 0.9, 1]) for (const d of [480, 530, 595, 650]) {
  const a = +!mel; e0 = Math.max(e0, Math.abs(I.cortexReflectance(l, c0, d, { thicknessSigma: 0, airFraction: a }) - reference(l, c0, d, mel)));
  for (const s of [0.005, 0.02, 0.05]) {
    let v = 0, p = 0; for (let z = -6; z <= 6; z += 0.02) { const g = Math.exp(-z * z / 2); v += g * reference(l, c0, d * (1 + s * z), mel); p += g; }
    const r = I.cortexReflectance(l, c0, d, { thicknessSigma: s, airFraction: a }); e1 = Math.max(e1, Math.abs(r - v / p)); mn = Math.min(mn, r); mx = Math.max(mx, r);
  }
}
ok('Airy exact sans dispersion', e0 < 1e-9, 'écart max ' + e0.toExponential(2));
ok('moyenne gaussienne analytique = quadrature', e1 < 1e-5, 'écart max ' + e1.toExponential(2));
ok('réflectance dans [0,1]', mn >= 0 && mx <= 1, `${mn.toFixed(4)}..${mx.toFixed(4)}`);

// 4) Tables : temps, bornes, incidence rasante, cohérence avec le calcul direct.
let t = performance.now(); const lut = I.buildIridescenceLUT(); t = performance.now() - t;
ok('LUT 128x128 sans NaN ni négatif', lut.every(v => Number.isFinite(v) && v >= 0 && v <= 1.2), `${t.toFixed(0)} ms, max ${Math.max(...lut).toFixed(3)}`);
const ras = I.sampleLUT(lut, 128, 128, 0, 0.5); ok('rasant presque blanc', ras.slice(0, 3).every(v => v > 0.85), ras.map(v => v.toFixed(3)).join(' '));
t = performance.now(); const env = I.buildIridescenceEnvLUT({ lut }); t = performance.now() - t;
ok('LUT IBL 64x64 valide', env.every(v => Number.isFinite(v) && v >= 0 && v <= 1), `${t.toFixed(0)} ms, max ${Math.max(...env).toFixed(3)}`);

// 5) Demi-flottants.
const dec = h => { const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, m = h & 1023; return s * (e ? 2 ** (e - 15) * (1 + m / 1024) : 2 ** -14 * m / 1024); };
const src = Float32Array.from([0, 1, 0.5, 0.17, 0.0333, 1e-4, 3e-6, 65504, 1e6, -0.25, 0.99999]), hf = I.toHalfFloat(src);
ok('demi-flottants', [...src].every((v, i) => proche(dec(hf[i]), Math.min(v, 65504), Math.max(1e-7, Math.abs(v) * 6e-4))), [...hf].map(dec).map(v => +v.toPrecision(4)).join(' '));

// 6) Épaisseur équivalente selon l'angle, et profil du cou.
const teinteDe = (d, deg) => { const o = [0, 0, 0], c = Math.cos(deg * Math.PI / 180), w = I.spectralWeights({}); w.lambdas.forEach((l, k) => { const r = I.cortexReflectance(l, c, d); o[0] += r * w.r[k]; o[1] += r * w.g[k]; o[2] += r * w.b[k]; }); return I.fitGamut(o); };
ok('thicknessAtAngle garde le vert de 0 à 45°', [0, 15, 30, 45].every(a => { const [r, g, b] = teinteDe(I.thicknessAtAngle(594, Math.cos(a * Math.PI / 180)), a); return g > 1.6 * b && g > 5 * r; }), [0, 15, 30, 45].map(a => I.thicknessAtAngle(594, Math.cos(a * Math.PI / 180)).toFixed(0)).join(' / ') + ' nm');
const pr = [0, 0.5, 0.65, 0.8, 1].map(s => I.neckProfile(s)); ok('neckProfile décroissant et borné', pr.every((p, i) => p.coverage >= 0.45 - 1e-9 && p.coverage <= 1 && (!i || p.thickness < pr[i - 1].thickness)) && Math.abs(pr[4].thickness - 540) < 1e-9, pr.map(p => p.thickness.toFixed(0)).join(' / ') + ' nm');

console.log(ko ? `\n${ko} échec(s)` : '\nTout est correct.'); process.exit(ko ? 1 : 0);

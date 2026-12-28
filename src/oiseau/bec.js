// ─────────────────────────────────────────────────────────────────────────────
// Le bec du pigeon : corne, cire, narines, commissures, gueule et langue,
// et la matière commune à toutes les peaux nues de la tête.
//
// Tout est modelé en MILLIMÈTRES dans un repère couché sur le bec : S court le long
// du bec (0 à la racine, 23,4 à la pointe), H monte vers le culmen, Z va à droite.
// Les profils (HAUT, BAS, CIRE) ont été relevés sur la même photo que le corps ;
// les largeurs s'accordent à celle de la tête emplumée.
//
// Six maillages : la corne supérieure avec sa cire et le palais (os de la tête), la
// corne inférieure, le plancher de la bouche et la langue (mandibule), et la peau nue
// qui relie le tout — articulée, elle, entre les deux os, pour s'étirer quand le bec s'ouvre.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import {
  Fn, uniform, attribute, float, vec2, vec3, vec4, mix, smoothstep, max, min, abs, sign, sin, floor, fract, normalize, length, dot, select, fwidth,
  normalView, normalGeometry, normalViewGeometry, positionGeometry, positionWorld, normalWorldGeometry, diffuseColor, luminance, transformNormalToView,
  texture3D, lightPosition, lightTargetPosition,
} from 'three/tsl';
import { P, MM } from './anatomie.js';
import { point, uSection, clamp as borner, lerp, lissage, spline } from './surface.js';
import { OS } from './squelette.js';
import { alea } from './plumes-corps.js';

// ── Matières nues ────────────────────────────────────────────────────────────
/** Peau, chair ou corne : modèle physique, plus la lumière qui se diffuse sous la surface et adoucit les terminateurs. */
class ModeleChair extends THREE.PhysicalLightingModel {
  constructor(m, ...options) { super(...options); this.m = m; }
  start(builder) { this.diffusion = vec3(this.m.diffusionNode).toVar('diffusionChair'); super.start(builder); }
  direct(donnees, builder) {
    super.direct(donnees, builder);
    const { lightDirection, lightColor, reflectedLight } = donnees, nl = normalView.dot(lightDirection).toVar();
    const e = nl.add(this.diffusion).div(this.diffusion.add(1)).clamp(), ajout = max(e.mul(e).sub(nl.clamp()), 0); // le rouge va plus loin
    reflectedLight.directDiffuse.addAssign(lightColor.mul(ajout).mul(diffuseColor.rgb).div(Math.PI));
  }
  indirectDiffuse(builder) {
    const E = builder.context.irradiance, k = this.m.partCiel;
    if (k !== null) E.assign(mix(vec3(1.03, 1.0, 0.97).mul(luminance(E)), E, k)); // même lumière d'ombre que le plumage (matiere.js) : les plumes voisines y mêlent la leur
    super.indirectDiffuse(builder);
  }
}
export class MateriauChair extends THREE.MeshPhysicalNodeMaterial {
  constructor(params) { super(params); this.diffusionNode = vec3(0.35, 0.22, 0.18); this.partCiel = null; } // part de couleur gardée par la lumière ambiante ; null : toute
  setupLightingModel() {
    return new ModeleChair(this, this.useClearcoat, this.useSheen, this.useIridescence, this.useAnisotropy, this.useTransmission, this.useDispersion, this.useRetroreflection, this.useDiffuseRoughness);
  }
}

/** Direction (monde) de la première lumière directionnelle de la scène, avant même que l'éclairage ne commence. */
export function versSoleil(builder) {
  const l = builder.lightsNode?.getLights?.().find(x => x.isDirectionalLight);
  return l ? normalize(lightPosition(l).sub(lightTargetPosition(l))) : vec3(0.5, 0.7, 0.5);
}

const hacher = p => fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))).mul(43758.5453));
/** Semis cellulaire dans le plan : vecteur vers le germe le plus proche et tirage propre à la cellule. */
export const semis = Fn(([x]) => {
  const i = floor(x).toVar(), f = x.sub(i).toVar(), a = float(9).toVar(), res = vec3(0).toVar();
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
    const h = hacher(i.add(vec2(dx, dy))).toVar(), r = vec2(dx, dy).add(h.mul(0.86).add(0.07)).sub(f).toVar(), d = dot(r, r).toVar();
    res.assign(select(d.lessThan(a), vec3(r, fract(h.x.mul(7.13).add(h.y.mul(3.7)))), res)); a.assign(min(a, d));
  }
  return res;
}, { x: 'vec2', return: 'vec3' });

/** Le même dans l'espace, sur huit cellules seulement : vecteur vers le germe le plus proche (sûr jusqu'à 0,62) et tirage propre à la cellule. */
const semis3 = Fn(([x]) => {
  const i = floor(x.sub(0.5)).toVar(), f = x.sub(i).toVar(), a = float(9).toVar(), res = vec4(0).toVar();
  for (let k = 0; k < 8; k++) {
    const c = vec3(k & 1, k >> 1 & 1, k >> 2), n = i.add(c).toVar(), h = fract(sin(vec3(dot(n, vec3(127.1, 311.7, 74.7)), dot(n, vec3(269.5, 183.3, 246.1)), dot(n, vec3(113.5, 271.9, 124.6)))).mul(43758.5453)).toVar();
    const r = c.add(h.mul(0.7)).add(0.15).sub(f).toVar(), d = dot(r, r).toVar();
    res.assign(select(d.lessThan(a), vec4(r, fract(h.x.add(h.y).mul(3.7))), res)); a.assign(min(a, d));
  }
  return res;
}, { x: 'vec3', return: 'vec4' });

// Les reliefs sont des vec4 (hauteur, pente) : une seule évaluation donne la bosse et sa normale. Le bruit est lu
// dans une petite texture périodique plutôt que calculé — les nuanceurs se compilent ainsi cinq fois plus vite.
const MAILLES = 16, FINESSE = 4;
let _bruit = null;
function textureBruit() {
  if (_bruit) return _bruit;
  const M = MAILLES, F = FINESSE, N = M * F, d = new Uint8Array(N ** 3 * 4), r = alea(5), G = new Int8Array(M ** 3 * 3), acc = new Float64Array(F ** 3 * 4);
  for (let i = 0; i < G.length; i += 3) { const k = Math.floor(r() * 3); for (let c = 0; c < 3; c++) if (c !== k) G[i + c] = r() < 0.5 ? -1 : 1; }
  const x = Float64Array.from({ length: F }, (_, k) => k / F), u = x.map(x => x * x * x * (x * (x * 6 - 15) + 10)), du = x.map(x => 30 * x * x * (x * (x - 2) + 1));
  for (let Z = 0; Z < M; Z++) for (let Y = 0; Y < M; Y++) for (let X = 0; X < M; X++) {
    acc.fill(0);
    for (let q = 0; q < 8; q++) { // les huit coins de la maille : leur gradient, pondéré, et la dérivée du tout
      const qx = q & 1, qy = q >> 1 & 1, qz = q >> 2, g = (((Z + qz) % M * M + (Y + qy) % M) * M + (X + qx) % M) * 3, gx = G[g], gy = G[g + 1], gz = G[g + 2];
      for (let k = 0, o = 0; k < F; k++) {
        const hz = gz * (x[k] - qz), wz = qz ? u[k] : 1 - u[k], dz = qz ? du[k] : -du[k];
        for (let j = 0; j < F; j++) {
          const hy = hz + gy * (x[j] - qy), wy = qy ? u[j] : 1 - u[j], wyz = wy * wz, a = (qy ? du[j] : -du[j]) * wz, b = wy * dz;
          for (let i = 0; i < F; i++, o += 4) { const h = hy + gx * (x[i] - qx), wx = qx ? u[i] : 1 - u[i], p = wx * wyz; acc[o] += p * h; acc[o + 1] += p * gx + (qx ? du[i] : -du[i]) * wyz * h; acc[o + 2] += p * gy + a * wx * h; acc[o + 3] += p * gz + b * wx * h; }
        }
      }
    }
    for (let k = 0, o = 0; k < F; k++) for (let j = 0; j < F; j++) for (let i = 0; i < F; i++, o += 4) {
      const q = (((Z * F + k) * N + Y * F + j) * N + X * F + i) * 4;
      d[q] = borner(acc[o] * 0.5 + 0.5) * 255; for (let c = 1; c < 4; c++) d[q + c] = borner(acc[o + c] / 6 + 0.5) * 255;
    }
  }
  const t = _bruit = new THREE.Data3DTexture(d, N, N, N);
  t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType; t.minFilter = t.magFilter = THREE.LinearFilter; t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping; t.name = 'Bruit'; t.needsUpdate = true;
  return t;
}
/** Bruit de gradient au point p : (valeur −1…1, pente par maille). */
export const grain = p => texture3D(textureBruit(), vec3(p).div(MAILLES).add(0.5 / (MAILLES * FINESSE))).level(0).mul(vec4(2, 6, 6, 6)).sub(vec4(1, 3, 3, 3));
/** Octave de relief : fréquence f (par mm, isotrope ou non), amplitude a (mm). */
const octave = (p, f, a) => vec4(1, vec3(f)).mul(a).mul(grain(p.mul(f)));
export const fractale = p => grain(p).x.add(grain(p.mul(2).add(3.7)).x.mul(0.5)).add(grain(p.mul(4).add(8.1)).x.mul(0.25));
/** Bosse de hauteur a (mm) autour du germe d'un semis de fréquence f ; v : vecteur vers ce germe. Large au pied, pleine en deçà de `plein`. */
export const bossage = (v, large, plein, f, a) => {
  const d = max(length(v), 1e-3).toVar(), l = float(large).sub(plein), t = float(large).sub(d).div(l).clamp().toVar();
  return vec4(t.mul(t).mul(t.mul(-2).add(3)), v.mul(t.mul(t.oneMinus()).mul(6 * f).div(l.mul(d)))).mul(a);
};

/** Écaille mince : plateau de hauteur a là où le relief o dépasse c, au bord adouci sur w. Rend [relief, bord (1 sur l'arête), dessus]. */
const ecaille = (o, c, w, a) => {
  const s = o.x.sub(c).div(w).add(0.5).clamp().toVar(), arete = s.mul(s.oneMinus()).mul(4).toVar(), dessus = s.mul(s).mul(s.mul(-2).add(3)).toVar();
  return [vec4(dessus, o.yzw.mul(arete.mul(1.5 / w))).mul(a), arete, dessus];
};

/** Bruit de gradient 2D (−1…1 environ), pour les formes cuites en JavaScript. */
export const bruit = (() => {
  const C = Float64Array.from({ length: 512 }, (_, k) => Math.cos((k + 0.5) / 256 * Math.PI)), S = C.map((_, k) => Math.sin((k + 0.5) / 256 * Math.PI));
  const tirer = (i, j) => { let a = Math.imul(i, 374761393) + Math.imul(j, 668265263) | 0; a = Math.imul(a ^ (a >>> 13), 1274126177); return (a ^ (a >>> 16)) >>> 23; }, c = t => t * t * t * (t * (t * 6 - 15) + 10);
  return (x, y) => {
    const i = Math.floor(x), j = Math.floor(y), a = x - i, b = y - j, u = c(a), p = tirer(i, j), q = tirer(i + 1, j), r = tirer(i, j + 1), s = tirer(i + 1, j + 1);
    const n = C[p] * a + S[p] * b, m = C[r] * a + S[r] * (b - 1), e = n + (C[q] * (a - 1) + S[q] * b - n) * u;
    return 1.5 * (e + (m + (C[s] * (a - 1) + S[s] * (b - 1) - m) * u - e) * c(b));
  };
})();

// ── Repère et profils ────────────────────────────────────────────────────────
const [AX, AY] = P(566, 92), COS = Math.cos(0.7045), SIN = Math.sin(0.7045);
export const REPERE_BEC = new THREE.Matrix4().set(COS * MM, SIN * MM, 0, AX, -SIN * MM, COS * MM, 0, AY, 0, 0, MM, 0, 0, 0, 0, 1);
/** Point du modèle → repère du bec (mm). */
export const versBec = (x, y, z = 0) => { const a = (x - AX) / MM, b = (y - AY) / MM; return [a * COS - b * SIN, a * SIN + b * COS, z / MM]; };

/** Colonnes d'une table de stations, interpolées par des splines ; la station k court de 0 à n − 1. */
const colonnes = t => { const ks = t.map((_, i) => i); return t[0].map((_, c) => spline(ks, t.map(l => l[c]))); };

// Corne supérieure : culmen (S, H), bord tranchant (S, H), demi-largeur, carrure de la section
const HAUT = [
  [-1.6, 3.60, -2.2, -1.25, 6.3, 2.5], [0.4, 4.55, 0.2, -0.85, 6.1, 2.7], [2.9, 4.60, 2.9, -0.95, 5.55, 2.8], [5.3, 4.62, 5.5, -0.82, 4.6, 2.7],
  [7.8, 4.72, 8.1, -0.55, 3.68, 2.4], [10.4, 4.52, 10.8, -0.22, 2.95, 2.15], [13.0, 4.60, 13.4, 0.25, 2.5, 2.0], [15.5, 4.62, 15.9, 0.62, 2.14, 1.95],
  [17.8, 4.28, 18.0, 0.60, 1.75, 1.9], [19.8, 3.44, 19.7, 0.32, 1.36, 1.85], [21.4, 2.33, 21.0, 0.02, 1.0, 1.8], [22.5, 1.22, 22.1, -0.22, 0.66, 1.8],
  [23.15, 0.32, 22.85, -0.36, 0.36, 1.8], [23.4, -0.32, 23.38, -0.36, 0.04, 1.8],
];
// Mandibule : S, bord supérieur, bord inférieur de la branche, demi-largeurs en haut et en bas, ligne du menton
const BAS = [
  [-2.4, -1.72, -1.92, 9.80, 9.86, -11.5], [-1.4, -1.16, -2.34, 9.56, 9.86, -11.3], [0.2, -0.85, -2.45, 8.60, 8.90, -10.9], [2.9, -0.92, -2.85, 6.55, 6.66, -10.1], [5.5, -0.80, -3.00, 4.75, 4.42, -8.6],
  [8.1, -0.52, -2.90, 3.48, 3.05, -6.35], [10.8, -0.18, -2.72, 2.70, 2.25, -4.35], [13.4, 0.30, -2.35, 2.22, 1.68, -3.0], [15.9, 0.66, -2.00, 1.84, 1.15, -2.18],
  [18.0, 0.62, -1.66, 1.42, 0.76, -1.75], [19.7, 0.32, -1.24, 1.02, 0.48, -1.30], [20.9, 0.00, -0.82, 0.62, 0.28, -0.86], [21.5, -0.24, -0.48, 0.25, 0.10, -0.50], [21.7, -0.36, -0.40, 0.03, 0.02, -0.40],
];
// Contour de la cire, moitié droite : points lus de profil [S, H] ou vus de dessus [S, , Z]
const CIRE = [[10.9, , 0], [10.5, , 0.9], [10.0, 4.30], [9.1, 4.05], [8.0, 3.65], [7.0, 3.05], [6.2, 2.1], [5.5, 0.8], [4.7, -0.15], [3.4, -0.75], [2.0, -0.62], [1.0, -0.2], [0.55, 0.6], [0.45, 1.6], [0.55, 2.6], [0.75, 3.5], [1.0, , 4.0], [1.0, , 2.8], [1.35, , 1.6], [2.3, , 0.6], [3.1, , 0]];
// Fente de la narine, de l'arrière vers l'avant, sous le bord de l'opercule
const FENTE = [[4.1, -0.45], [6.0, 0.20], [8.0, 1.10], [10.0, 2.05], [11.5, 2.70], [12.5, 2.95]];
// Commissure : la lèvre du haut s'épaissit en un bourrelet de chair cireuse où vient se fondre le bout de la branche ; S, H, rayon
const COMMISSURE = [[2.8, -0.54, 0.09], [0.8, -0.44, 0.17], [-0.6, -0.62, 0.28], [-1.3, -1.12, 0.62], [-1.95, -1.60, 1.0], [-2.45, -1.72, 1.02], [-2.8, -1.76, 0.80]];
// Strie des lores : le creux sombre qui longe la branche et contourne la commissure ; S, bord du bas, bord du haut. Derrière elle il se referme :
// jusqu'à l'anneau de l'œil, ce n'est plus que la raie où le plumage se partage, les lores au-dessus, la joue au-dessous.
const STRIE = [[-9.9, -1.02, -0.98], [-8.0, -0.74, -0.66], [-6.4, -0.65, -0.55], [-5.4, -0.74, -0.38], [-4.4, -0.93, 0.00], [-3.2, -0.95, 0.24], [-2.0, -0.72, 0.30], [-0.6, -0.95, 0.22], [0.9, -0.95, 0.10]];
/** Bords [bas, haut] de la strie à l'abscisse S, ou null au-delà de ses bouts. */
export const strie = (() => { const [bas, haut] = [1, 2].map(c => spline(STRIE.map(l => l[0]), STRIE.map(l => l[c]))); return S => (S > -9.9 && S < 0.9 ? [bas(S), haut(S)] : null); })();
/** Part d'ombre au fond de la strie, de 0 (dehors) à 1. */
const ombreStrie = (S, H) => { const b = strie(S); return b ? lissage(-0.20, 0.25, H - b[0]) * lissage(0.6, 0.0, H - b[1]) * lissage(0.9, 0.2, S) : 0; };
/** Demi-largeur (mm) de la fente et force de son creux selon l'abscisse x : elle s'ouvre peu à peu, puis s'effile vers l'avant. */
const largeurFente = x => 0.075 + 0.20 * lissage(0.15, 0.62, x) * lissage(1.0, 0.70, x), forceFente = x => lissage(0, 0.10, x) * lissage(1.0, 0.90, x);

// ── Nappes ───────────────────────────────────────────────────────────────────
/** Maillage d'une grille de points (ni + 1) × (nj + 1) rangés i d'abord ; normales par différences centrées. */
function grille(ni, nj, pos, attributs = {}, retourner = false) {
  const n = (ni + 1) * (nj + 1), nor = new Float32Array(n * 3), idx = new Uint32Array(ni * nj * 6), l = nj + 1; let q = 0;
  for (let i = 0; i <= ni; i++) for (let j = 0; j <= nj; j++) {
    const a = (Math.min(ni, i + 1) * l + j) * 3, b = (Math.max(0, i - 1) * l + j) * 3, c = (i * l + Math.min(nj, j + 1)) * 3, d = (i * l + Math.max(0, j - 1)) * 3, o = (i * l + j) * 3;
    const ax = pos[a] - pos[b], ay = pos[a + 1] - pos[b + 1], az = pos[a + 2] - pos[b + 2], bx = pos[c] - pos[d], by = pos[c + 1] - pos[d + 1], bz = pos[c + 2] - pos[d + 2];
    const s = retourner ? -1 : 1, nx = (ay * bz - az * by) * s, ny = (az * bx - ax * bz) * s, nz = (ax * by - ay * bx) * s, L = Math.hypot(nx, ny, nz) || 1;
    nor[o] = nx / L; nor[o + 1] = ny / L; nor[o + 2] = nz / L;
    if (i < ni && j < nj) { const p = i * l + j; idx.set(retourner ? [p, p + 1, p + l, p + 1, p + l + 1, p + l] : [p, p + l, p + 1, p + 1, p + l, p + l + 1], q); q += 6; }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); g.setIndex(new THREE.BufferAttribute(idx, 1));
  for (const [k, a] of Object.entries(attributs)) g.setAttribute(k, new THREE.BufferAttribute(a, a.length / n));
  return g;
}
const distSegment = (x, y, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], t = borner(((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)); return Math.sqrt((x - a[0] - dx * t) ** 2 + (y - a[1] - dy * t) ** 2); };
/** Distance signée (positive dedans) à un polygone fermé. */
function distPolygone(x, y, poly) {
  let d = 1e9, dedans = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j], b = poly[i]; d = Math.min(d, distSegment(x, y, a, b));
    if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) dedans = !dedans;
  }
  return dedans ? d : -d;
}
/** Fonction f(x, y) relevée une fois pour toutes sur une grille de pas donné, puis interpolée. */
function tabuler(f, x0, x1, y0, y1, pas) {
  const nx = Math.ceil((x1 - x0) / pas) + 1, ny = Math.ceil((y1 - y0) / pas) + 1, t = new Float32Array(nx * ny);
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) t[i * ny + j] = f(x0 + i * pas, y0 + j * pas);
  return (x, y) => { const a = borner((x - x0) / pas, 0, nx - 1.001), b = borner((y - y0) / pas, 0, ny - 1.001), i = Math.floor(a), j = Math.floor(b), u = a - i, v = b - j, o = i * ny + j; return lerp(lerp(t[o], t[o + ny], u), lerp(t[o + 1], t[o + ny + 1], u), v); };
}
const affiner = (pts, n) => { const c = colonnes(pts), k = pts.length - 1; return Array.from({ length: n + 1 }, (_, i) => c.map(f => f(i / n * k))); };

/** Corne supérieure et cire, d'un seul tenant. */
function corneSuperieure(NI = 280, NM = 116) {
  const f = colonnes(HAUT), K = HAUT.length - 1, REPLI = 5, NJ = 2 * (NM + REPLI), l = NJ + 1, n = (NI + 1) * l;
  const pos = new Float32Array(n * 3), base = new Float32Array(n * 3), dev = new Float32Array(n * 2), arc = new Float32Array(n);
  const rang = spline([0, 0.08, 0.38, 0.68, 1], [0, 2, 4, 6, K]), bout = i => rang(i / NI); // rangs resserrés autour de la narine
  for (let i = 0; i <= NI; i++) {
    const k = bout(i), [cs, ch, es, eh, w, p] = f.map(g => g(k)), e = 2 / p;
    for (let j = 0; j <= NM; j++) {
      const a = j / NM * Math.PI / 2, v = Math.cos(a) ** e, z = w * Math.sin(a) ** e;
      for (const s of j ? [1, -1] : [1]) base.set([lerp(es, cs, v), lerp(eh, ch, v), s * z], (i * l + NM + REPLI + s * j) * 3);
    }
    for (let j = 1; j <= REPLI; j++) for (const s of [1, -1]) { // le bord tranchant se retourne vers l'intérieur
      const q = j / REPLI, ep = Math.min(0.34, w * 0.5); base.set([es, eh + 0.16 * q * q * ep / 0.34 - 0.03 * Math.sin(q * Math.PI), s * (w - ep * q)], (i * l + NM + REPLI + s * (NM + j)) * 3);
    }
    // coordonnées développées : S et longueur d'arc depuis la ligne médiane
    for (const s of [1, -1]) for (let j = 0, c = 0; j <= NM + REPLI; j++) {
      const o = i * l + NM + REPLI + s * j; if (j) { const q = (o - s) * 3, r = o * 3; c += Math.hypot(base[r] - base[q], base[r + 1] - base[q + 1], base[r + 2] - base[q + 2]); }
      dev[o * 2] = base[o * 3]; dev[o * 2 + 1] = s * c; arc[o] = c;
    }
  }
  // du relevé à la peau développée : sommet le plus proche, vu de profil ou de dessus
  const placer = ([S, H, Z]) => {
    let m = 1e9, r; for (let i = 0; i <= NI; i++) for (let j = 0; j <= NM; j++) { const o = i * l + NM + REPLI + j, q = o * 3, d = Z === undefined ? Math.hypot(base[q] - S, base[q + 1] - H) : j > NM * 0.7 ? 1e9 : Math.hypot(base[q] - S, base[q + 2] - Z); if (d < m) { m = d; r = [dev[o * 2], dev[o * 2 + 1]]; } }
    return r;
  };
  const demi = CIRE.map(placer), cire = affiner([...demi, ...demi.slice(1, -1).reverse().map(([a, b]) => [a, -b]), demi[0]], 120).slice(0, -1);
  const fente = affiner(FENTE.map(placer), 24);
  // le contour est symétrique : une moitié suffit. Au-delà de la table, la distance continue de croître sans saut : au bord des mailles, l'antialiasing extrapole les attributs
  const dCire = tabuler((S, y) => distPolygone(S, y, cire), -2, 12.4, 0, 12.4, 0.12);
  const zone = new Float32Array(n * 4), creux = new Float32Array(n), depl = new Float32Array(n);
  for (let i = 0; i <= NI; i++) {
    const total = arc[i * l + 2 * NM + REPLI];
    for (let j = 0; j <= NJ; j++) {
      const o = i * l + j, S = dev[o * 2], y = dev[o * 2 + 1], L = Math.abs(y), sg = y < 0 ? 40 : 0, m = Math.abs(j - NM - REPLI);
      let dc = dCire(S, L) - Math.max(0, S - 12.4) + 0.10 * bruit(S * 1.7 + sg, L * 1.7) + 0.06 * bruit(S * 4.3 + sg, L * 4.3);
      // fente : abscisse x (0 arrière, 1 avant) et distance signée, positive vers le culmen
      let df = S < 15 ? 9 : -9, x = S < 15 ? 0 : 1; if (S > 1 && S < 15) for (let k = 0; k < fente.length - 1; k++) {
        const a = fente[k], b = fente[k + 1], dx = b[0] - a[0], dy = b[1] - a[1], t = borner(((S - a[0]) * dx + (L - a[1]) * dy) / (dx * dx + dy * dy)), ex = S - a[0] - dx * t, ey = L - a[1] - dy * t, d = Math.hypot(ex, ey);
        if (d < Math.abs(df)) { df = (dx * ey - dy * ex) < 0 ? d : -d; x = (k + t) / (fente.length - 1); }
      }
      let D = 0, ao = 1;
      if (dc > 0) { // deux coussins séparés par un sillon qui s'efface vers l'avant
        const e = Math.min(dc / 1.5, 1), h = 1.45 * lissage(11.2, 5.5, S) * lissage(-0.6, 1.4, S) + 0.14, sillon = lerp(lissage(-0.15, 1.35, L), 1, lissage(6.0, 10.0, S));
        D = h * Math.sqrt(1 - (1 - e) ** 2) * lerp(0.22, 1, sillon) + (0.10 * bruit(S * 0.9 + sg, L * 0.9) + 0.055 * bruit(S * 2.3 + sg, L * 2.3) + 0.02 * bruit(S * 6 + sg, L * 6)) * lissage(0, 0.6, dc);
        ao = lerp(0.55, 1, lissage(0, 0.5, dc)) * lerp(0.45, 1, sillon);
      } else ao = lerp(0.6, 1, lissage(0, -0.5, dc));
      if (df < 8) {
        const B = lissage(0.02, 0.35, x) * lissage(1.0, 0.70, x), W = forceFente(x), large = largeurFente(x);
        D = Math.max(D, 0.50 * B * lissage(0.0, 0.16, df) * lissage(2.6, 0.7, df)); // opercule en surplomb
        const g = Math.exp(-(((df + large) / large) ** 2)) * W;
        D -= 0.95 * g; D += 0.11 * Math.exp(-(((df + 1.05) / 0.55) ** 2)) * W; // baguette claire sous la narine
      }
      if (m <= NM) D += 0.05 * Math.exp(-(((total - L - 0.32) / 0.16) ** 2)) * lissage(3, 6, S) + (0.030 * bruit(S * 0.8 + sg, L * 1.6) + 0.012 * bruit(S * 2.6 + sg, L * 3.1)) * lissage(0, -0.3, dc) * lissage(23.2, 21, S);
      else { D = 0; ao *= lerp(0.7, 0.3, (m - NM) / REPLI); }
      depl[o] = D; creux[o] = ao; zone.set([dc, df, x, m <= NM ? total - L : -1], o * 4);
    }
  }
  // déplacement le long de la normale lisse
  const lisse = grille(NI, NJ, base, {}, true).getAttribute('normal').array;
  for (let o = 0; o < n; o++) for (let k = 0; k < 3; k++) pos[o * 3 + k] = base[o * 3 + k] + lisse[o * 3 + k] * depl[o];
  return grille(NI, NJ, pos, { dev, zone, creux }, true);
}

/** Profondeur de la peau nue sous le contour des plumes (unités du modèle) : au ras de la peau sombre du corps, juste au-dessus. */
export const SOUS_PLUMES = 0.0058;
/** Demi-largeur de la tête au niveau de cette peau, lue de profil : z(S, H) en mm. */
export const flanc = (() => {
  const pas = 0.35, NS = 54, NH = 60, S0 = -12.5, H0 = -12, z = new Float32Array(NS * NH), w = new Float32Array(NS * NH), U = uSection(6);
  for (let i = 0; i <= 120; i++) for (let j = 0; j <= 110; j++) {
    const [S, H, Z] = versBec(...point(i / 120 * U, j / 110 * Math.PI, -SOUS_PLUMES)), x = (S - S0) / pas, y = (H - H0) / pas, a = Math.floor(x), b = Math.floor(y);
    for (const [p, q] of [[0, 0], [1, 0], [0, 1], [1, 1]]) if (a + p >= 0 && b + q >= 0 && a + p < NS && b + q < NH) { const k = (1 - Math.abs(x - a - p)) * (1 - Math.abs(y - b - q)) + 1e-4, o = (a + p) * NH + b + q; z[o] += k * Z; w[o] += k; }
  }
  return (S, H) => {
    const x = borner((S - S0) / pas, 0, NS - 1.001), y = borner((H - H0) / pas, 0, NH - 1.001), a = Math.floor(x), b = Math.floor(y); let n = 0, d = 0;
    for (const [p, q] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { const o = (a + p) * NH + b + q; if (w[o]) { const k = (1 - Math.abs(x - a - p)) * (1 - Math.abs(y - b - q)) + 1e-6; n += k * z[o] / w[o]; d += k; } }
    return d ? n / d : 0;
  };
})();

/** Demi-largeur de la mandibule sur le flanc d'une branche, du bord inférieur (g = 0) au bord tranchant (g = 1). */
const flancBranche = (S, g, wt, wb) => lerp(wb, wt, 1 - (1 - g) ** 1.6) + 0.18 * Math.sin(g * Math.PI) ** 0.8 * lissage(21.6, 18, S) + (0.030 * bruit(S * 0.7 + 90, 1.26 + g * 1.74) + 0.012 * bruit(S * 2.7 + 90, 2.94 + g * 4.06)) * lissage(21.5, 20, S);

/** Corne inférieure : deux branches qui se soudent vers la pointe ; en arrière, chacune court en baguette au ras de la joue. */
function corneInferieure(NI = 200, NM = 40) {
  const f = colonnes(BAS), K = BAS.length - 1, REPLI = 4, NJ = 2 * (NM + REPLI), l = NJ + 1, n = (NI + 1) * l;
  const pos = new Float32Array(n * 3), dev = new Float32Array(n * 2), zone = new Float32Array(n * 4), creux = new Float32Array(n);
  for (let i = 0; i <= NI; i++) {
    const [S, ht, hb, wt, wb, hm] = f.map(g => g(i / NI * K)), soudee = lissage(12.2, 14.6, S), arc = [];
    let py = null, pz = 0, c = 0;
    for (let j = 0; j <= NM + REPLI; j++) { // de la ligne médiane (0) au bord supérieur (NM), puis repli intérieur
      let H, Z;
      if (j <= NM) {
        const b = j / NM, c0 = 0.42; // sous la branche, puis la branche
        if (b < c0) {
          const g = b / c0, fond = lerp(hb + 0.55, hm, soudee); // avant la soudure, la branche se referme vers l'intérieur
          Z = wb * lerp(lerp(0.80, 0.985, g), Math.sin(g * Math.PI / 2) ** 0.92, soudee) + (0.030 * bruit(S * 0.7 + 90, b * 3) + 0.012 * bruit(S * 2.7 + 90, b * 7)) * lissage(21.5, 20, S); H = lerp(hb, fond, Math.cos(g * Math.PI / 2) ** lerp(0.7, 1.15, soudee));
        } else { const g = (b - c0) / (1 - c0); Z = flancBranche(S, g, wt, wb); H = lerp(hb, ht, g); }
      } else { const q = (j - NM) / REPLI, ep = Math.min(0.42, wt * 0.6); Z = wt - ep * q; H = ht + 0.05 * Math.sin(q * Math.PI) - 0.10 * q * q; }
      if (py !== null) c += Math.hypot(H - py, Z - pz); py = H; pz = Z; arc.push([H, Z, c]);
    }
    for (const s of [1, -1]) for (let j = 0; j <= NM + REPLI; j++) {
      const [H, Z, L] = arc[j], o = i * l + NM + REPLI + s * j;
      pos.set([S, H, s * Z], o * 3); dev.set([S, s * (arc[NM][2] - L)], o * 2);
      zone.set([-9, 9, 0, j <= NM ? arc[NM][2] - L : -1], o * 4); creux[o] = j <= NM ? lerp(0.45, 1, lissage(0.05, 0.7, arc[NM][2] - L)) * lerp(lerp(0.3, 1, lissage(0.40, 0.56, j / NM)), 1, soudee) : 0.4; // l'arête du bas touche la peau
    }
  }
  return grille(NI, NJ, pos, { dev, zone, creux });
}

// ── Gueule et peau nue ───────────────────────────────────────────────────────
const F_HAUT = colonnes(HAUT), F_BAS = colonnes(BAS);
/** Colonnes d'une table à l'abscisse S (la colonne `c` croît avec la station). */
const auS = (table, F, c) => { const ks = table.map((_, i) => i), inv = spline(table.map(l => l[c]), ks); return S => { const k = borner(inv(S), 0, table.length - 1); return F.map(g => g(k)); }; };
const hautS = auS(HAUT, F_HAUT, 2), basS = auS(BAS, F_BAS, 0);
/** Ligne de la bouche. */
const bouche = S => basS(S)[1];
/** Part de la peau entraînée par la mandibule, au point (S, H) : 0 suit la tête, 1 suit la mâchoire — le menton tout entier, puis de moins en moins en descendant sur la gorge ; la joue au ras de la branche seulement. */
export function partMandibule(S, H) {
  const [, , hb] = basS(borner(S, -2.2, 21));
  return lissage(0.1, -1.4, H - bouche(borner(S, -2.2, 21))) * Math.max(lissage(0.5, 8.5, S + 0.10 * (H + 3)) * lissage(-17, -8, H), lissage(-3.4, -0.6, S) * lissage(6.0, 0.4, hb - H));
}
/** Peau du menton, tendue entre les branches de la mandibule ; g : 0 à droite, π / 2 dessous, π à gauche. */
export function menton(S, g) {
  g = borner(g, 0, Math.PI);
  const [, , hb, , wb, hm] = basS(S), c = Math.cos(g);
  return [S, lerp(hb + 0.35, hm, Math.sin(g) ** 0.80), Math.sign(c) * (wb - 0.12) * Math.abs(c) ** 0.72];
}
/** Écart (mm, négatif dedans) entre un point de la peau et ce que le bec recouvre : corne et cire, branche de la mandibule, commissure. */
export function ecartBec(S, H, Z) {
  Z = Math.abs(Z);
  const [, ch, , eh, w, p] = hautS(borner(S, -1.5, 22)), cire = 1.05 * lissage(0.3, 1.8, S), m = bouche(borner(S, -2.2, 21));
  const haut = (((Z / (w + cire)) ** p + (Math.max(0, H - eh) / (ch - eh + cire)) ** p) ** (1 / p) - 1) * Math.min(w, ch - eh);
  const arriere = lerp(0.45, 0.95 + 2.1 * Math.exp(-((Z / 0.85) ** 1.2)), lissage(2.8, 3.8, H)); // bord de la cire, échancré au milieu du front
  const surBec = H > m ? Math.max(haut, arriere - S) : 9, coin = (Math.hypot((S + 2.35) / 1.75, (H + 1.70) / 1.15) - 1) * 1.15;
  const branche = S > -2.4 && H <= m ? basS(borner(S, -2.2, 21))[2] - H : 9;
  return Math.min(surBec, coin, branche);
}
/** Plancher de la bouche entre les branches de la mandibule ; a : −1…1 en travers. */
const plancher = (S, a) => { const [, ht, hb, wt] = basS(S); return [S, ht - 0.10 - 0.62 * (ht - hb) * (1 - a * a) ** 0.6, a * Math.max(0.02, wt - 0.40)]; };

/** Voile du palais ou plancher de la bouche. */
function muqueuse(haut, NI = 70, NJ = 24) {
  const pos = new Float32Array((NI + 1) * (NJ + 1) * 3), dev = new Float32Array((NI + 1) * (NJ + 1) * 2);
  for (let i = 0; i <= NI; i++) for (let j = 0; j <= NJ; j++) {
    const S = lerp(haut ? 1 : 0.5, haut ? 21.6 : 20.8, i / NI), a = j / NJ * 2 - 1, o = i * (NJ + 1) + j;
    if (haut) {
      const [, ch, , eh, we] = hautS(S), w = Math.max(0.02, we - 0.34);
      pos.set([S, eh + 0.12 + 0.46 * (ch - eh) * (1 - a * a) ** 0.75 - 0.30 * Math.exp(-((Math.abs(a * w) - 0.42) ** 2) / 0.03) * lissage(12, 9, S), a * w], o * 3); // lèvres de la fente du palais
    } else pos.set(plancher(S, a), o * 3);
    dev.set([S, a], o * 2);
  }
  return grille(NI, NJ, pos, { dev }, !haut);
}
/** Langue : fer de lance étroit, corné au bout. */
function langue(NI = 60, NJ = 24) {
  const pos = new Float32Array((NI + 1) * (NJ + 1) * 3), dev = new Float32Array((NI + 1) * (NJ + 1) * 2);
  const larg = spline([5.2, 6.4, 8, 10, 13, 15, 16.2], [1.1, 1.75, 1.42, 1.08, 0.72, 0.38, 0.02]), ep = spline([5.2, 6.4, 9, 14, 16.2], [0.4, 0.66, 0.48, 0.24, 0.02]);
  for (let i = 0; i <= NI; i++) for (let j = 0; j <= NJ; j++) {
    const S = lerp(5.2, 16.2, i / NI), t = j / NJ * 2 * Math.PI, w = larg(S), e = ep(S), [, ht, hb] = basS(S), c = Math.cos(t), s1 = Math.sin(t);
    const axe = ht - 0.10 - 0.62 * (ht - hb) + e * 0.75 + 0.25 * lissage(9, 16, S) - 0.9 * lissage(6.6, 5.2, S), z = w * c, h = axe + e * s1 - (s1 > 0 ? 0.30 * e * Math.exp(-((z / 0.3) ** 2)) : 0);
    const o = i * (NJ + 1) + j; pos.set([S, h, z], o * 3); dev.set([S, 0], o * 2);
  }
  return grille(NI, NJ, pos, { dev });
}

/**
 * Peau nue, d'une seule pièce articulée : collerette sous les premières plumes, menton entre les branches
 * de la mandibule, commissures charnues, et la gorge, voile tendu entre les mâchoires quand le bec s'ouvre.
 * attribut `peau` : (part de chair jaune, part de muqueuse, ombre, part de peau rose)
 */
function peauNue() {
  const P3 = [], N3 = [], A4 = [], W = [], I = [], TAU = 2 * Math.PI, epais = []; // `epais` : épaisseur de chair (mm) sur le bout de la branche, 2 ailleurs
  const ajouter = (ni, nj, place, retourner, garder = () => true) => {
    const n = (ni + 1) * (nj + 1), pos = new Float32Array(n * 3), base = P3.length / 3;
    for (let i = 0; i <= ni; i++) for (let j = 0; j <= nj; j++) { const o = i * (nj + 1) + j, [p, a, w, e = 2] = place(i / ni, j / nj); pos.set(p, o * 3); A4.push(...a); W.push(w); epais.push(e); }
    const g = grille(ni, nj, pos, {}, retourner), x = g.index.array; for (const k of pos) P3.push(k); for (const k of g.getAttribute('normal').array) N3.push(k);
    for (let t = 0; t < x.length; t += 3) if ([0, 1, 2].every(k => garder(pos.subarray(x[t + k] * 3, x[t + k] * 3 + 3)))) I.push(x[t] + base, x[t + 1] + base, x[t + 2] + base);
  };
  // collerette : la surface de la tête, juste sous les premières plumes ; ouverte au passage de la bouche
  ajouter(64, 180, (a, b) => {
    const p = versBec(...point(uSection(a * 3.2), b * TAU, -SOUS_PLUMES)), n = 0.10 * bruit(p[0] * 1.1 + 40, p[1] * 1.1 + p[2]) + 0.05 * bruit(p[0] * 2.7 + 40, p[1] * 2.7 + p[2]);
    p[2] += Math.sign(p[2]) * n * lissage(0, 1.5, Math.abs(p[2])); return [p, [0, 0, 1, lissage(1.6, 0.2, Math.abs(p[1] - basS(borner(p[0], -2.2, 14))[2] + 0.4)) * lissage(-4, -1, p[0])], partMandibule(p[0], p[1])];
  }, false, ([S, H]) => H > -5.4 && Math.hypot(Math.min(0, S + 2.05), H - bouche(borner(S, -2.05, 20))) > (S < 2.4 ? 2.7 : 1.8));
  ajouter(44, 56, (a, b) => {
    const S = lerp(4.4, 14.9, a), s1 = Math.sin(b * Math.PI), n = 0.09 * bruit(S * 0.9, b * 9) + 0.05 * bruit(S * 2.3, b * 21), p = menton(S, b * Math.PI); p[1] += (n + 0.5 * lissage(5.6, 4.4, S)) * s1;
    return [p, [0, 0, lerp(0.55, 1, lissage(0, 0.35, s1)), lissage(0.75, 0.25, s1)], Math.max(partMandibule(p[0], p[1]), 1 - lissage(0, 0.25, s1), lissage(3, 9, S))];
  }, true);
  const arc = affiner(COMMISSURE, 48);
  for (const c of [1, -1]) {
    // la peau s'ourle au bord de la bouche, porte le rouleau de la commissure, puis se fond dans la joue
    ajouter(110, 40, (q, b) => {
      const th = Math.PI * q, sn = Math.sin(th), cs = Math.cos(th), k = Math.abs(cs), coin = Math.exp(-(((q - 0.5) / 0.21) ** 2)), sg = c * 9;
      const Sb = -2.05 + 5.7 * k ** 1.7, Hb = bouche(Sb) + 0.05 * cs;
      const bosse = 1 + 0.30 * bruit(q * 9 + sg, 3.3) + 0.16 * bruit(q * 23 + sg, 8.1), R = lerp(0.14, 0.36, coin) * bosse;
      const interne = b < 0.14, o = interne ? 0 : 3.8 * ((b - 0.14) / 0.86) ** 1.45;
      const tube = -0.42 * R + Math.sqrt(Math.max(0, R * R - (o - R) ** 2)), k2 = 0.35 * R, h = borner(0.5 + 0.5 * tube / k2); // raccord doux du bourrelet et de la peau
      const S = Sb - sn * o, H = Hb + cs * (interne ? 0.35 * (1 - b / 0.14) ** 2 : o); let e = o < 2 * R ? lerp(0, tube, h) + k2 * h * (1 - h) : 0, rho = 9, rr = 0;
      for (let i = 0; i < arc.length - 1; i++) {
        const [aS, aH, aR] = arc[i], [bS, bH, bR] = arc[i + 1], x = bS - aS, y = bH - aH, t = borner(((S - aS) * x + (H - aH) * y) / (x * x + y * y)), rt = lerp(aR, bR, t), d = Math.hypot(S - aS - x * t, H - aH - y * t) / rt;
        if (d < rho) { rho = d; rr = rt; }
      }
      rho *= 1 + 0.17 * bruit(S * 1.3 + sg, H * 1.3) + 0.07 * bruit(S * 3.1 + sg, H * 3.1);
      const levre = lissage(0.05, 0.50, cs) * lissage(0.2, 0.7, rr); // la lèvre du haut reste en retrait, dans l'ombre de l'autre
      const rond = rr * (1.12 * Math.sqrt(Math.max(0, 1 - rho * rho)) - 0.30) - 0.30 * levre, h2 = borner(0.5 + 0.5 * (rond - e) / 0.24), rouleau = lissage(1.35, 0.30, rho) * lissage(0.10, 0.75, rr) * (1 - 0.5 * levre);
      e = lerp(e, rond, h2) + 0.24 * h2 * (1 - h2);
      const pli = borner((-2.05 - S) / 1.0); // les lèvres s'arrondissent vers la fente, et un pli la prolonge dans le bouton
      e -= 0.46 * rouleau * (1 - pli) * Math.exp(-((Math.abs(H - bouche(Math.max(S, -2.05)) + 0.34 * pli) / 0.26) ** 1.6));
      e += (0.07 * bruit(S * 1.6 + sg, H * 1.6) + 0.04 * bruit(S * 4 + sg, H * 4)) * lissage(0, 0.4, o) - 0.25 * lissage(3.0, 3.8, o);
      e -= 0.8 * lissage(2.0, 3.5, S) + 0.18 * Math.exp(-(((H + 2.2) / 1.1) ** 2)) * lissage(-2.4, -1.2, S); // la peau s'efface sous la corne
      if (interne) e = -0.42 * R - lerp(0.25, 1.2, lissage(0.9, 0.2, k)) * (1 - b / 0.14); // l'ourlet de la bouche, large à la commissure, s'effile vers l'avant et s'enfonce contre le palais ou le plancher
      const bord = cs > 0 ? hautS(borner(S, -1.5, 22))[4] - 0.17 : basS(borner(S, -2.2, 21))[3] - 0.21, z0 = lerp(flanc(S, H) + 0.04 + e, bord, lissage(1.0, 2.8, S) * lissage(1.6, 0.6, o)); // vers l'avant, la lèvre finit dans l'épaisseur de la corne
      // sur le bout de la branche, elle remonte par un congé et finit en pellicule : ni arête ni entaille entre la chair et la corne
      const [, ht, hb, wt, wb] = basS(borner(S, -2.4, 21)), ecart = flancBranche(S, borner((H - hb) / (ht - hb)), wt, wb) - 1.6 * Math.max(0, hb - H, H - ht, -2.3 - S) - z0, k3 = cs < 0 && !interne ? 0.45 * lissage(0.6, -0.8, S) : 0;
      const pris = k3 ? borner(0.5 + 0.5 * ecart / k3) : 0, z = z0 + pris * ecart + k3 * pris * (1 - pris) - 0.02 * lissage(0.5, 1, pris);
      const w0 = lissage(0.36, 0.64, q), w1 = partMandibule(S, H), chair = Math.max(rouleau, coin * lissage(2.6 * R, 1.6 * R, o) * 0.8), noir = ombreStrie(S, H) * (1 - rouleau);
      return [[S, H, c * z], [chair * (1 - noir), interne ? lissage(0.14, 0.05, b) : 0, interne ? 0.2 : lerp(0.35, 1, lissage(0.0, 0.7 * R, o)) * lerp(1, 0.40, noir), lerp(1, cs > 0 ? 0.05 : 0.45, lissage(0.35, 1.5, o)) * lerp(1, 0.4, noir)], lerp(w0, w1, lissage(0.3, 3.0, o)), k3 ? borner(z - z0 - ecart, 0, 2) : 2];
    }, c > 0);
    // fond de la strie, de la joue à l'anneau de l'œil
    ajouter(48, 16, (a, b) => {
      const S = lerp(-3.8, -9.85, a), [bas, haut] = strie(S), H = lerp(bas - 1.4, haut + 0.8, b);
      return [[S, H, c * (flanc(S, H) + 0.02 + 0.05 * bruit(S * 1.9 + 9 * c, H * 1.9))], [0, 0, lerp(0.75, 0.38, ombreStrie(S, H)), 0.1], 0];
    }, c > 0);
  }
  // gorge : un seul voile en U, d'une commissure à l'autre, dont le fond s'éteint dans le noir
  ajouter(72, 14, (a, b) => {
    const w = a * Math.PI, sn = Math.sin(w), cs = Math.cos(w), S = lerp(-2.25, lerp(4.2, 5.4, b), sn ** 0.62), [, , , eh] = hautS(borner(S, -1.5, 20)), [, ht, , wt] = basS(S);
    const z = Math.min(wt, flanc(S, -1) || 9) - lerp(0.75, 0.42, lissage(0.5, 1, b)), x = Math.sign(cs) * Math.abs(cs) ** 0.52, a1 = borner(z * x / Math.max(0.02, wt - 0.40), -1, 1), bas = plancher(S, a1)[1] - 0.04; // il se pose sur le plancher de la bouche sans le traverser, et prend là sa clarté (materiauMuqueuse)
    return [[S, lerp(eh + 0.25, bas, b), z * x], [0.25 * lissage(0.6, 0.2, sn), 1, Math.max(0.55 * lissage(0.70, 0.12, sn), (0.05 + 0.43 * lissage(0.55, 1, Math.abs(a1))) * lissage(0.55, 1, b)), 0], b];
  }, true);
  const n = W.length, g = new THREE.BufferGeometry(), si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) { si.set([OS.tete, OS.mandibule, 0, 0], i * 4); sw.set([1 - W[i], W[i], 0, 0], i * 4); }
  g.setAttribute('position', new THREE.Float32BufferAttribute(P3, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N3, 3)); g.setAttribute('peau', new THREE.Float32BufferAttribute(A4, 4)); g.setAttribute('epaisseur', new THREE.Float32BufferAttribute(epais, 1));
  g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4)); g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4)); g.setIndex(I);
  return g;
}

/** Teinte du bout de la branche, où la corne s'attendrit par taches : la même de part et d'autre du raccord. */
const branche = (R, p, corne = R.corne.mul(fractale(p.mul(0.45)).mul(0.5).add(1))) => {
  const S = p.x.add(fractale(p.mul(0.45)).mul(0.7)).add(grain(p.mul(3.1)).x.mul(0.35)).add(grain(p.mul(7)).x.mul(0.18)).toVar(), tendre = mix(vec3(0.150, 0.118, 0.108), R.commissure.mul(0.92), smoothstep(-1.0, -2.2, S));
  return mix(corne, tendre, smoothstep(-0.5, -1.4, S));
};
function reglagesBec() {
  return {
    corne: uniform(new THREE.Color(0.0165, 0.0165, 0.0215)), corneClaire: uniform(new THREE.Color(0.060, 0.060, 0.070)), pointe: uniform(new THREE.Color(0.150, 0.125, 0.098)),
    cire: uniform(new THREE.Color(0.80, 0.78, 0.745)), cireChaude: uniform(new THREE.Color(0.52, 0.335, 0.215)), narine: uniform(new THREE.Color(0.018, 0.006, 0.005)), levre: uniform(new THREE.Color(0.104, 0.068, 0.056)),
    usure: uniform(new THREE.Color(0.36, 0.35, 0.335)), peau: uniform(new THREE.Color(0.118, 0.094, 0.098)), duvet: uniform(new THREE.Color(0.040, 0.039, 0.043)), commissure: uniform(new THREE.Color(0.40, 0.345, 0.262)), muqueuse: uniform(new THREE.Color(0.40, 0.155, 0.135)),
    relief: uniform(1), brillance: uniform(1), jour: uniform(1), // jour : lumière admise dans la gueule, de 0 (bec fermé) à 1
  };
}

/** Normale perturbée par un relief (hauteur, pente) exprimé en mm dans la position au repos. */
function relever(relief, force) {
  const n = normalize(normalGeometry).toVar(), g = relief.yzw.mul(force).toVar();
  const t = transformNormalToView(normalize(n.sub(g.sub(n.mul(dot(n, g)))))).sub(transformNormalToView(n));
  return normalize(normalViewGeometry.add(t));
}

/** Rugosité r, élargie par ce que la normale tourne d'un pixel à l'autre : de loin, les reliefs ternissent le reflet au lieu de le faire pétiller. */
export const adoucir = (r, normale) => { const d = fwidth(normale).toVar(); return float(r).pow(4).add(dot(d, d).mul(0.35).min(0.25)).sqrt().sqrt(); };

/** Corne et cire. Au bord d'une maille vue de profil, le MSAA extrapole les attributs sans limite : ceux qui règlent une clarté sont bornés, sans quoi un pixel isolé s'allume. */
function materiauBec(R) {
  const m = new MateriauChair(); m.name = 'Corne et cire';
  const z = attribute('zone', 'vec4').toVar('zoneBec'), d = attribute('dev', 'vec2').toVar('devBec'), creux = attribute('creux', 'float').clamp().toVar('creuxBec'), p = positionGeometry;
  const px = max(length(fwidth(p)), 1e-4).toVar('empreinteBec'), net = f => smoothstep(0.75, 0.2, px.mul(f));
  // profondeur de la fente, recalculée au pixel : elle est plus étroite que les mailles
  const large = smoothstep(0.15, 0.62, z.z).mul(smoothstep(1.0, 0.70, z.z)).mul(0.20).add(0.075), fond = z.y.add(large).div(large).toVar(), fente = fond.pow2().negate().exp().mul(smoothstep(0.0, 0.10, z.z)).mul(smoothstep(1.0, 0.90, z.z)).toVar('fenteNarine');
  const S = d.x, bordCire = z.x.add(grain(vec3(d.mul(4), 2)).x.mul(0.07)).add(grain(vec3(d.mul(11), 6)).x.mul(0.035)).toVar();
  const cire = smoothstep(-0.02, 0.04, bordCire).toVar('surCire');
  // cire : grains serrés, et par-dessus des croûtes de craie qui s'écaillent
  const t = p.add(grain(p.mul(1.4)).yzw.mul(0.05)).toVar(), a = semis3(t.mul(1.9)).toVar(), b = semis3(t.mul(4.6).add(9)).toVar(), large1 = grain(p.mul(0.6).add(7)).x.toVar();
  const [croute, bordCroute, surCroute] = ecaille(octave(t, 1.35, 1).add(octave(t, 3.1, 0.45)), large1.mul(-0.6), 0.16, 0.030);
  const craie = bossage(a.xyz, 0.62, 0.05, 1.9, a.w.mul(0.75).add(0.25).mul(0.050)).add(bossage(b.xyz, 0.62, 0.06, 4.6, b.w.mul(0.7).add(0.3).mul(0.044).mul(net(4.6)))).add(croute.mul(net(2)))
    .add(octave(p, 10, net(10).mul(0.016))).add(octave(p, 23, net(23).mul(0.008)));
  // corne : fines stries de pousse, et la kératine morte qui se soulève en pellicules
  const v = p.add(grain(p.mul(0.5)).yzw.mul(0.10)).add(grain(p.mul(2.2).add(4)).yzw.mul(0.018)).toVar();
  const usee = smoothstep(-0.25, 0.40, grain(vec3(S.mul(0.24), p.yz.mul(0.42)).add(11)).x.add(smoothstep(1.7, 0.25, z.w).mul(0.30))).mul(smoothstep(5.5, 12, S)).mul(smoothstep(22.5, 19.5, S)).toVar('usure');
  const o1 = octave(v, vec3(0.17, 2.1, 2.1), 1).toVar(), o2 = octave(v.add(17), vec3(0.34, 6.5, 6.5), 1).toVar(), [film1] = ecaille(o1, 0.18, 0.10, 0.008), [film2] = ecaille(o2, 0.24, 0.20, 0.004);
  const levee = (o, c, l) => { // nette au bord décollé, fondue vers l'attache ; plus fine que le pixel, elle s'étale sur lui et pâlit d'autant
    const e = length(o.yzw).mul(px).mul(0.8).toVar(), q = e.add(l).toVar(), x = o.x.sub(c).toVar();
    return smoothstep(e.add(0.03).negate(), e.add(0.03), x).mul(max(x, 0).div(q).negate().exp()).mul(float(l).div(q));
  };
  const corne = octave(p, vec3(0.3, 5, 5), 0.006).add(octave(p, vec3(1.1, 13, 13), net(13).mul(0.0022))).add(octave(p, vec3(0.35, 0.8, 0.8), 0.016)).add(film1.add(film2.mul(net(4))).mul(usee));
  const relief = mix(corne, craie, cire).toVar('reliefBec'), h = relief.x;
  const nv = m.normalNode = relever(relief, R.relief).toVar('normaleBec');
  const taches = fractale(p.mul(0.45)).toVar(), fin = grain(p.mul(7)).x.mul(net(7)).toVar(), menu = grain(p.mul(15)).x.mul(net(15)).toVar();
  m.colorNode = Fn(() => {
    // corne : presque noire sur l'opercule, à peine plus claire et bleutée sur le dos, satinée sous la narine, pâle à la pointe
    const col = R.corne.mul(taches.mul(0.5).add(1)).mul(mix(float(1), 1.7, smoothstep(9, 15, S))).toVar();
    const baguette = smoothstep(-0.25, -0.6, z.y).mul(smoothstep(2.2, 1.1, z.w)).mul(smoothstep(3.2, 6.0, S)).mul(smoothstep(15.5, 11.5, S));
    col.assign(mix(col, R.corneClaire, baguette.mul(0.6)));
    col.assign(mix(col, R.pointe, smoothstep(19.8, 23.3, S).mul(0.60)));
    col.assign(mix(col, R.usure, smoothstep(0.24, 0.06, z.w).mul(smoothstep(4, 8, S)).mul(grain(vec3(S.mul(0.9), 3, 5)).x.mul(0.40).add(0.22)))); // liseré usé du bord tranchant
    col.assign(branche(R, p, col)); // le bout de la branche s'attendrit et rejoint la chair
    // pellicules : un voile à peine plus clair, dont l'arête soulevée est blanche ; puis quelques rayures
    const raies = smoothstep(0.34, 0.62, grain(vec3(S.mul(0.24), v.yz.mul(9))).x.add(grain(vec3(S.mul(1.1), v.yz.mul(19)).add(9)).x.mul(0.45))).mul(net(8)).toVar();
    const casse = smoothstep(-0.30, 0.30, grain(v.mul(vec3(0.9, 2.3, 2.3)).add(29)).x).toVar(); // l'arête n'est pas soulevée partout
    const blanc = levee(o1, 0.18, 0.10).mul(casse).mul(0.30).add(levee(o2, 0.24, 0.16).mul(0.36)).add(raies.mul(casse.mul(0.5).add(0.5)).mul(0.46)).add(smoothstep(0.30, 0.60, fin).mul(0.08));
    col.assign(mix(col, R.usure, blanc.mul(usee).add(raies.mul(0.035)).clamp(0, 0.8)));
    const chair = mix(R.levre, vec3(0.036, 0.0135, 0.0115), smoothstep(-1.10, -0.60, fond)); // narine : une lèvre de chair pâle, un filet rouge profond, puis le noir
    col.assign(mix(col, mix(chair, R.narine, smoothstep(-0.75, -0.10, fond).max(smoothstep(0.45, 0.12, z.z))), smoothstep(0.22, 0.62, fente)));
    // cire : une peau ocre rosé, que la poudre blanche recouvre sans la cacher tout à fait
    const dentelle = smoothstep(0.24, 0.0, abs(grain(t.mul(2.6).add(13)).x)).toVar();
    const poudre = large1.mul(0.55).add(surCroute.mul(0.32)).add(dentelle.mul(0.22)).add(h.mul(6)).add(fin.mul(0.30)).add(menu.mul(0.22)).add(smoothstep(1.2, 4.2, S.add(p.y.mul(0.55))).mul(0.62)).sub(0.12);
    const teinte = mix(R.cireChaude, R.cire, smoothstep(-0.10, 0.75, poudre)).toVar();
    teinte.mulAssign(h.mul(4.5).add(0.86).clamp(0.5, 1.06)); teinte.mulAssign(bordCroute.mul(net(2)).mul(0.10).oneMinus());
    teinte.mulAssign(mix(vec3(0.42, 0.36, 0.33), vec3(1), smoothstep(-0.02, 0.20, bordCire)));
    col.assign(mix(col, teinte, cire));
    col.mulAssign(mix(float(0.45), 1, creux).mul(fente.mul(0.45).oneMinus()));
    return col;
  })();
  m.aoNode = creux.mul(fente.mul(0.85).oneMinus());
  m.roughnessNode = adoucir(mix(float(0.36).add(taches.mul(0.10)).add(fin.mul(0.06)).add(usee.mul(0.10)).div(R.brillance), 0.95, cire).clamp(0.2, 1), nv);
  m.specularIntensityNode = mix(float(1), 0.35, cire).mul(fente.mul(0.95).oneMinus()); // rien ne brille au fond de la fente
  m.diffusionNode = mix(vec3(0.10, 0.09, 0.09), vec3(0.34, 0.27, 0.22), cire);
  // dans la fente, plus étroite que la trame de la carte d'ombre, le point éclairé est relevé vers le soleil : il ne s'ombre pas lui-même
  m.receivedShadowPositionNode = Fn((_, builder) => positionWorld.add(normalWorldGeometry.mul(0.003)).add(versSoleil(builder).mul(fente.mul(0.009))))();
  return m;
}

/** Muqueuse humide ; elle s'éteint vers le gosier. */
function materiauMuqueuse(R) {
  const m = new MateriauChair(); m.name = 'Muqueuse';
  const d = attribute('dev', 'vec2'), p = positionGeometry;
  m.normalNode = relever(octave(p, 2.4, 0.05).add(octave(p, 6, 0.02)), R.relief);
  const corne = smoothstep(9, 17, d.x), jour = smoothstep(4.6, 10, d.x).max(smoothstep(0.55, 1.0, d.y.abs()).mul(0.45)).toVar('jourBouche'); // le gosier s'éteint, reflets compris ; mais le jour entre par les côtés
  m.colorNode = mix(R.muqueuse, vec3(0.12, 0.095, 0.10), corne.mul(0.8)).mul(grain(p.mul(0.9)).x.mul(0.25).add(0.95)).mul(jour.mul(0.95).add(0.05));
  m.roughnessNode = mix(float(0.28), 0.42, corne); m.aoNode = smoothstep(6, 13, d.x).mul(0.8).add(0.05); m.specularIntensityNode = jour;
  m.diffusionNode = vec3(0.5, 0.25, 0.2); m.side = THREE.DoubleSide;
  return m;
}

/** Peau nue de la face : mauve et grenue autour du bec, jaune et charnue aux commissures. */
function materiauPeauNue(R) {
  const m = new MateriauChair(); m.name = 'Peau nue';
  const a = attribute('peau', 'vec4').clamp().toVar('attrPeau'), p = positionGeometry, px = max(length(fwidth(p)), 1e-4).toVar('empreintePeau'), net = f => smoothstep(0.75, 0.2, px.mul(f));
  const w = p.add(grain(p.mul(1.3)).yzw.mul(0.04)).toVar(), c = semis3(w.mul(2.6)).toVar(), f = semis3(w.mul(6.3).add(5)).toVar();
  const relief = bossage(c.xyz, 0.62, 0.05, 2.6, c.w.mul(0.7).add(0.3).mul(0.070).mul(net(2.6))).add(bossage(f.xyz, 0.6, 0.1, 6.3, net(6.3).mul(0.016))).add(octave(p, 2, 0.025)).toVar('grainPeauNue'), h = relief.x;
  // la chair est lisse, mais elle se fronce en travers de la bouche : sillons étroits, bourrelets ronds
  const froncer = (f, d) => { const n = octave(w.add(d), f, 1).toVar(); return n.mul(sign(n.x)); };
  const plis = froncer(vec3(1.1, 0.5, 0.5), 0).add(froncer(vec3(3.4, 1.3, 1.3), 7).mul(net(3.4).mul(0.30))).mul(a.x.mul(0.075)).toVar('froncesCommissure');
  // là où la chair s'amincit sur la branche, son grain s'efface et la corne transparaît, par taches
  const epaisseur = attribute('epaisseur', 'float').toVar(), film = smoothstep(0.05, 0.75, epaisseur.add(grain(p.mul(1.6)).x.mul(0.30).add(grain(p.mul(4.5)).x.mul(0.12)).mul(smoothstep(0.0, 0.25, epaisseur)))).toVar('filmDeChair');
  const nv = m.normalNode = relever(relief.mul(a.x.mul(-0.45).add(1)).add(plis).mul(film), R.relief).toVar('normalePeauNue');
  const taches = fractale(p.mul(0.55)).toVar();
  m.colorNode = Fn(() => {
    const col = mix(R.duvet, R.peau, a.w).mul(taches.mul(0.4).add(1)).toVar(); // sous les plumules, la peau est sombre
    // chair cireuse : ivoire sur le dessus du bouton, ocre où elle s'amincit, à peine rosée par places, et mauve avant de redevenir peau
    const chair = mix(vec3(0.270, 0.190, 0.100), R.commissure, smoothstep(0.30, 0.85, a.x.add(taches.mul(0.25)))).toVar();
    chair.assign(mix(chair, vec3(0.310, 0.220, 0.185), smoothstep(0.05, 0.55, taches).mul(0.55)));
    chair.assign(mix(chair, vec3(0.300, 0.205, 0.078), smoothstep(-2.5, -3.3, p.x.add(taches.mul(0.6))).mul(0.8))); // ocre en arrière
    chair.mulAssign(mix(vec3(0.62, 0.53, 0.47), vec3(1.05), smoothstep(0.0, 0.030, plis.x).max(a.x.oneMinus())));
    chair.assign(mix(vec3(0.120, 0.092, 0.095), chair, smoothstep(0.05, 0.55, a.x.add(grain(p.mul(1.9)).x.mul(0.16)))));
    col.assign(mix(col, vec3(0.27, 0.235, 0.215), smoothstep(0.62, 0.90, c.w).mul(smoothstep(0.45, 0.15, length(c.xyz))).mul(a.w).mul(0.55))); // squames pâles
    col.assign(mix(col, chair, smoothstep(0.0, 0.45, a.x))); col.assign(mix(col, R.muqueuse, a.y));
    col.mulAssign(h.mul(a.x.mul(-3.8).add(5)).add(0.88).clamp(0.6, 1.25)); col.assign(mix(branche(R, p), col, film));
    col.mulAssign(mix(a.y.oneMinus().mul(0.08), 1, a.z)).mulAssign(mix(float(1), R.jour.mul(0.94).add(0.06), a.y));
    return col;
  })();
  m.aoNode = a.z; m.roughnessNode = adoucir(mix(float(0.62), 0.42, max(a.x, a.y)), nv); m.specularIntensityNode = mix(a.z.mul(a.z), smoothstep(0.02, 0.5, a.z).mul(R.jour), a.y).mul(0.8); m.side = THREE.DoubleSide; // au fond d'un creux, le reflet noierait le noir
  m.diffusionNode = mix(vec3(0.34, 0.22, 0.20).mul(a.z), vec3(0.5, 0.33, 0.22), a.x);
  m.receivedShadowPositionNode = positionWorld.add(normalWorldGeometry.mul(0.003));
  return m;
}

/**
 * Le bec complet.
 * @param {{ squelette: import('./squelette.js').Squelette }} o
 */
export function creerBec({ squelette }) {
  const R = reglagesBec(), groupe = new THREE.Group(); groupe.name = 'Bec';
  const corne = materiauBec(R);
  const poser = (g, mat, os, nom) => {
    const pivot = new THREE.Group(), m = new THREE.Mesh(g, mat); pivot.name = nom; m.name = nom;
    m.matrixAutoUpdate = false; m.matrix.copy(REPERE_BEC); m.castShadow = m.receiveShadow = true; m.frustumCulled = false;
    pivot.add(m); squelette.attacher(pivot, os); groupe.add(pivot);
    return m;
  };
  poser(corneSuperieure(), corne, 'tete', 'Bec supérieur');
  poser(corneInferieure(), corne, 'mandibule', 'Bec inférieur');
  const chair = materiauMuqueuse(R);
  poser(muqueuse(true), chair, 'tete', 'Palais'); poser(muqueuse(false), chair, 'mandibule', 'Plancher de la bouche'); poser(langue(), chair, 'mandibule', 'Langue');
  const peau = new THREE.SkinnedMesh(peauNue(), materiauPeauNue(R));
  peau.name = 'Peau nue'; peau.matrixAutoUpdate = false; peau.matrix.copy(REPERE_BEC); peau.bindMode = 'detached'; peau.bind(squelette.skeleton, REPERE_BEC);
  peau.frustumCulled = false; peau.castShadow = peau.receiveShadow = true; groupe.add(peau);
  return { groupe, reglages: R };
}

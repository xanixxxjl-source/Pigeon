// ─────────────────────────────────────────────────────────────────────────────
// Peau du parapet : une nappe rectangulaire (colonnes le long du quai, lignes le long du
// profil) dont les nœuds se resserrent là où regarde la caméra. À nombre de triangles
// constant, la pierre garde ainsi une maille de quelques pixels, vue de dix mètres comme de
// quinze centimètres : le relief est toujours vrai, jamais simulé.
//
// Repère du parapet : L (le long du quai), D (profondeur, vers le quai), Y (haut).
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import { attribute, uniformArray, int, vec2, vec3, sign, abs, min, max, sin, cos } from 'three/tsl';
import { PROFIL } from './parapet-pierre.js';

export const AXE_L = new THREE.Vector3(-0.63, 0, 0.777).normalize();
export const AXE_D = new THREE.Vector3(0.777, 0, 0.63).normalize();
export const LONG = 14, BAS = PROFIL.plat + PROFIL.rayon * Math.PI / 2 + PROFIL.bas - PROFIL.rayon; // bornes de s et de w
const { plat, rayon, axe } = PROFIL;

/** Point (depuis le plan développé) du profil nu : position et normale. */
export function profil(s, w, h = 0, P = new THREE.Vector3(), N = new THREE.Vector3()) {
  const g = Math.sign(w) || 1, u = Math.max(Math.abs(w) - plat, 0), f = Math.min(u / rayon, Math.PI / 2), bas = Math.max(u - rayon * Math.PI / 2, 0);
  const t = axe + g * (Math.min(Math.abs(w), plat) + rayon * Math.sin(f)), y = -rayon * (1 - Math.cos(f)) - bas;
  N.copy(AXE_D).multiplyScalar(g * Math.sin(f)).setY(Math.cos(f));
  P.copy(AXE_L).multiplyScalar(s).addScaledVector(AXE_D, t).setY(y).addScaledVector(N, h);
  return P;
}

/** Même profil en TSL : { P0, N, T } (origine, normale, tangente le long de w). */
export function profilTSL(s, w) {
  const L = vec3(AXE_L), D = vec3(AXE_D), Y = vec3(0, 1, 0), g = sign(w);
  const u = max(abs(w).sub(plat), 0).toVar(), f = min(u.div(rayon), Math.PI / 2).toVar(), sf = sin(f).toVar(), cf = cos(f).toVar();
  const t = g.mul(min(abs(w), plat).add(sf.mul(rayon))).add(axe), y = cf.oneMinus().mul(-rayon).sub(max(u.sub(rayon * Math.PI / 2), 0));
  return { P0: L.mul(s).add(D.mul(t)).add(Y.mul(y)), N: D.mul(g.mul(sf)).add(Y.mul(cf)), T: D.mul(cf).sub(Y.mul(g.mul(sf))), L };
}

const V = () => new THREE.Vector3();
const _c = V(), _x = V(), _y = V(), _z = V(), _p = V(), _n = V(), _v = V(), _t = V();
const NA = 40, NB = 36, NF = 640, norme = (a, b) => Math.sqrt(a * a + b * b); // Math.hypot est dix fois plus lent
const LIGNES = 1400;                                                 // hauteur d'image, en pixels, d'où l'on juge la finesse utile

export class Peau {
  constructor(colonnes, lignes) {
    this.nc = colonnes; this.nl = lignes;
    const n = (colonnes + 1) * (lignes + 1), maille = new Float32Array(n * 2), index = new Uint32Array(colonnes * lignes * 6);
    for (let j = 0, k = 0; j <= lignes; j++) for (let i = 0; i <= colonnes; i++) { maille[k++] = i; maille[k++] = j; }
    for (let j = 0, k = 0; j < lignes; j++) for (let i = 0; i < colonnes; i++) {
      const a = j * (colonnes + 1) + i, b = a + 1, c = a + colonnes + 1, d = c + 1;
      if ((i + j) & 1) index.set([a, b, d, a, d, c], k); else index.set([a, b, c, b, d, c], k); // diagonales alternées : pas de sens privilégié
      k += 6;
    }
    this.geometrie = new THREE.BufferGeometry();
    this.geometrie.setAttribute('maille', new THREE.BufferAttribute(maille, 2));
    this.geometrie.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3)); // valeurs fournies par positionNode
    this.geometrie.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(n * 4), 4, true));
    this.geometrie.setIndex(new THREE.BufferAttribute(index, 1));
    this.S = uniformArray(Array.from({ length: colonnes + 1 }, () => new THREE.Vector2()), 'vec2').setName('parapetColonnes');
    this.W = uniformArray(Array.from({ length: lignes + 1 }, () => new THREE.Vector2()), 'vec2').setName('parapetLignes');
    const m = attribute('maille', 'vec2');
    const c = this.S.element(int(m.x)), l = this.W.element(int(m.y));
    this.plan = vec2(c.x, l.x); this.pas = vec2(c.y, l.y);
    this.cle = '';
    /** La pierre regardée : centre de ce qui en paraît à l'écran, le milieu de l'image comptant davantage, et ce qu'y couvre un pixel (mm). */
    this.regard = { s: 0, w: 0, finesse: Infinity };
    this.#repos();
  }

  /** Répartition de départ, centrée sur l'oiseau. */
  #repos() {
    const f = (a, b, c, l) => x => 1 / (0.35 + Math.max(0, Math.abs(x - c) - l) ** 1.5) * (x >= a && x <= b);
    poser(this.S.array, f(-LONG, LONG, -0.1, 1.6), -LONG, LONG, 0.004);
    poser(this.W.array, f(-BAS, BAS, 0, 2.0), -BAS, BAS, 0.004);
  }

  /** Recalcule les deux répartitions pour une caméra en perspective ; fonction pure de son état (pré-passe et passe principale doivent coïncider). */
  suivre(camera) {
    const e = camera.matrixWorld.elements, cle = `${e.map(x => x.toFixed(4)).join()}|${camera.fov.toFixed(3)}|${camera.aspect.toFixed(4)}|${camera.zoom}`;
    if (cle === this.cle) return;
    this.cle = cle;
    _c.setFromMatrixPosition(camera.matrixWorld); camera.matrixWorld.extractBasis(_x, _y, _z);
    const ty = Math.tan(camera.fov * Math.PI / 360) / camera.zoom, tx = ty * camera.aspect;
    const cadre = this.#cadre(tx * 1.04, ty * 1.04);
    if (!cadre) return;
    const [s0, s1, w0, w1] = cadre, ds = new Float64Array(NA + 1), dw = new Float64Array(NB + 1), vu = [0, 0, 0, 0]; // vu : aire à l'écran, puis s, w et distance pondérés par elle
    for (let a = 0; a <= NA; a++) {
      const s = s0 + (s1 - s0) * a / NA;
      for (let b = 0; b <= NB; b++) {
        const w = w0 + (w1 - w0) * b / NB, g = Math.sign(w), f = Math.min(Math.max(Math.abs(w) - plat, 0) / rayon, Math.PI / 2);
        profil(s, w, 0, _p, _n); _v.subVectors(_p, _c);
        const z = -_v.dot(_z); if (z < 0.02) continue;
        const sx = _v.dot(_x) / z, sy = _v.dot(_y) / z;
        const hors = Math.max(Math.abs(sx) / tx, Math.abs(sy) / ty) - 1.04, face = -_n.dot(_v) / _v.length();
        const poids = THREE.MathUtils.clamp(1 - hors / 0.35, 0, 1) * THREE.MathUtils.clamp((face + 0.35) / 0.25, 0, 1);
        if (poids <= 0) continue;
        _t.copy(AXE_D).multiplyScalar(Math.cos(f)).setY(-g * Math.sin(f));
        const x = d => (d.dot(_x) + sx * d.dot(_z)) / z, y = d => (d.dot(_y) + sy * d.dot(_z)) / z; // ce que devient à l'écran une unité portée selon d
        const lx = x(AXE_L), ly = y(AXE_L), tx1 = x(_t), ty1 = y(_t), pn = 0.35 * norme(x(_n), y(_n)); // les pentes du relief demandent aussi de la finesse, même vues de profil
        ds[a] = Math.max(ds[a], poids * norme(norme(lx, ly), pn)); dw[b] = Math.max(dw[b], poids * norme(norme(tx1, ty1), pn));
        if (hors > 0 || face <= 0) continue;
        const aire = Math.abs(lx * ty1 - ly * tx1) * Math.exp(-3 * ((sx / tx) ** 2 + (sy / ty) ** 2)); vu[0] += aire; vu[1] += aire * s; vu[2] += aire * w; vu[3] += aire * z;
      }
    }
    if (vu[0] > 0) Object.assign(this.regard, { s: vu[1] / vu[0], w: vu[2] / vu[0], finesse: 200 * ty * vu[3] / vu[0] / LIGNES });
    const densite = (d, x0, x1, n) => { // interpolée dans le cadre, décroissante au-dehors
      const m = Math.max(...d) || 1;
      return x => {
        const u = (x - x0) / (x1 - x0) * n;
        if (u <= 0) return Math.max(d[0], m * 0.1) / (1 + (x0 - x) * 6 / (x1 - x0)) ** 2 + m * 1e-3;
        if (u >= n) return Math.max(d[n], m * 0.1) / (1 + (x - x1) * 6 / (x1 - x0)) ** 2 + m * 1e-3;
        const i = Math.min(n - 1, Math.floor(u)), f = u - i; return Math.max(d[i] * (1 - f) + d[i + 1] * f, m * 0.02);
      };
    };
    poser(this.S.array, densite(ds, s0, s1, NA), -LONG, LONG, 0.002);
    poser(this.W.array, densite(dw, w0, w1, NB), -BAS, BAS, 0.002, x => (Math.abs(Math.abs(x) - plat - rayon * 0.785) < rayon * 0.8 ? 26 : 0));
  }

  /** Portion visible du parapet, en (s, w) : intersection exacte des trois faces avec le tronc de vue. */
  #cadre(tx, ty) {
    const Q = Math.PI / 2 * rayon, faces = [[-plat - Q, plat + Q], [plat + Q, BAS], [-BAS, -plat - Q]];
    let s0 = Infinity, s1 = -Infinity, w0 = Infinity, w1 = -Infinity;
    for (const [a, b] of faces) {
      let poly = [[-LONG, a], [LONG, a], [LONG, b], [-LONG, b]];
      for (const plan of [v => -v.dot(_z) - 0.02, v => -v.dot(_z) * tx - v.dot(_x), v => -v.dot(_z) * tx + v.dot(_x), v => -v.dot(_z) * ty - v.dot(_y), v => -v.dot(_z) * ty + v.dot(_y)]) {
        const d = poly.map(([s, w]) => plan(profilPlan(s, w, a, b, _p).sub(_c))), r = [];
        for (let i = 0; i < poly.length; i++) {
          const j = (i + 1) % poly.length;
          if (d[i] >= 0) r.push(poly[i]);
          if (d[i] * d[j] < 0) { const k = d[i] / (d[i] - d[j]); r.push([poly[i][0] + (poly[j][0] - poly[i][0]) * k, poly[i][1] + (poly[j][1] - poly[i][1]) * k]); }
        }
        poly = r; if (!poly.length) break;
      }
      for (const [s, w] of poly) { s0 = Math.min(s0, s); s1 = Math.max(s1, s); w0 = Math.min(w0, w); w1 = Math.max(w1, w); }
    }
    if (!(s1 - s0 > 1e-4 && w1 - w0 > 1e-4)) return null;
    const ms = (s1 - s0) * 0.03 + 0.02, mw = (w1 - w0) * 0.03 + 0.03;
    return [Math.max(-LONG, s0 - ms), Math.min(LONG, s1 + ms), Math.max(-BAS, w0 - mw), Math.min(BAS, w1 + mw)];
  }
}

/** Face plane équivalente (arêtes vives) : sert seulement au découpage du champ de vue. */
function profilPlan(s, w, a, b, P) {
  if (a < 0 && b > 0) return P.copy(AXE_L).multiplyScalar(s).addScaledVector(AXE_D, axe + w / b * (plat + rayon));
  const g = Math.sign(a + b), bas = Math.abs(w) - plat - rayon * Math.PI / 2;
  return P.copy(AXE_L).multiplyScalar(s).addScaledVector(AXE_D, axe + g * (plat + rayon)).setY(-bas);
}

/** Place les nœuds (x) et leur espacement (y) selon une densité ; `mini` : espacement minimal, `plancher` : densité garantie. */
function poser(noeuds, densite, a, b, mini, plancher = null) {
  const n = noeuds.length - 1, x = new Float64Array(NF + 1), r = new Float64Array(NF + 1);
  // abscisses d'intégration serrées là où la densité est forte
  let c = new Float64Array(NF + 1);
  for (let k = 0; k <= NF; k++) x[k] = a + (b - a) * k / NF;
  for (let passe = 0; passe < 3; passe++) {
    for (let k = 0; k <= NF; k++) r[k] = densite(x[k]);
    for (let k = 1; k <= NF; k++) c[k] = c[k - 1] + Math.sqrt((r[k] + r[k - 1]) / 2) * (x[k] - x[k - 1]) + (x[k] - x[k - 1]) * 1e-3;
    const y = new Float64Array(NF + 1);
    for (let k = 0, i = 0; k <= NF; k++) { const v = c[NF] * k / NF; while (i < NF - 1 && c[i + 1] < v) i++; y[k] = x[i] + (x[i + 1] - x[i]) * ((v - c[i]) / Math.max(c[i + 1] - c[i], 1e-12)); }
    x.set(y); x[0] = a; x[NF] = b;
  }
  for (let k = 0; k <= NF; k++) r[k] = densite(x[k]);
  const sol = plancher ? Float64Array.from(x, plancher) : null, g = new Float64Array(NF + 1);
  let q = 1;
  for (let it = 0; it < 14; it++) { // facteur tel que l'intégrale vaille n malgré les deux bornes
    let s = 0;
    for (let k = 0; k <= NF; k++) g[k] = Math.max(Math.min(r[k] * q, 1 / mini), sol ? sol[k] : 0);
    for (let k = 1; k <= NF; k++) s += (g[k] + g[k - 1]) / 2 * (x[k] - x[k - 1]);
    q *= n / s; if (q > 1e9) break;
  }
  c[0] = 0; for (let k = 1; k <= NF; k++) c[k] = c[k - 1] + (g[k] + g[k - 1]) / 2 * (x[k] - x[k - 1]);
  for (let k = 0, i = 0; k <= n; k++) {
    const v = c[NF] * k / n; while (i < NF - 1 && c[i + 1] < v) i++;
    const f = (v - c[i]) / Math.max(c[i + 1] - c[i], 1e-12);
    noeuds[k].set(k === 0 ? a : k === n ? b : x[i] + (x[i + 1] - x[i]) * f, 1 / (g[i] * (1 - f) + g[i + 1] * f));
  }
}

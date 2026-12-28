// ─────────────────────────────────────────────────────────────────────────────
// L'œil du pigeon : globe, cornée, iris, pupille, membrane nictitante, paupières.
//
// Tout est modelé en MILLIMÈTRES dans deux repères locaux (x = vers le bec,
// y = vers le haut, z = vers l'extérieur) :
//   • le repère OPTIQUE, dont z est l'axe de vision et z = 0 le plan du limbe ;
//   • le repère PALPÉBRAL, posé sur la peau, où s'ouvrent et se ferment les paupières.
// L'œil droit est l'original ; le gauche est son image dans un miroir z → −z.
//
// La cornée est la seule surface dessinée. Derrière elle, l'iris n'existe que par le
// calcul : le regard est réfracté, il rencontre l'iris au fond de la chambre antérieure
// (d'où une parallaxe vraie), et la lumière du soleil y arrive elle aussi réfractée, avec
// la concentration du côté opposé que l'on voit sur tout œil éclairé de biais.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import {
  Fn, context, uniform, property, varyingProperty, attribute, texture, texture3D, storage, vertexIndex,
  float, int, vec2, vec3, vec4, mix, smoothstep, clamp, max, min, abs, sqrt, exp, log2, pow, sin, cos, acos, dot, normalize, length, sign, reflect, refract, fwidth, oneMinus, select,
  positionLocal, positionPrevious, normalLocal, positionViewDirection, positionWorld, normalWorldGeometry, cameraWorldMatrix, modelWorldMatrix, modelWorldMatrixInverse, transformNormalToView,
  equirectUV, pmremTexture, materialEnvIntensity,
} from 'three/tsl';
import { P, MM, TETE } from './anatomie.js';
import { repere, clamp as borner, lerp, lissage, spline } from './surface.js';
import { alea } from './plumes-corps.js';
import { MateriauChair, versSoleil, adoucir, semis, bossage, grain, fractale, bruit } from './bec.js';

// ── Dimensions (mm) ──────────────────────────────────────────────────────────
export const OPTIQUE = (() => {
  const rCornee = 4.8, rLimbe = 3.95, rGlobe = TETE.oeil.rayonGlobe;
  return {
    rCornee, rLimbe, rGlobe,
    dCornee: Math.sqrt(rCornee ** 2 - rLimbe ** 2), // le centre de la cornée est à −dCornee sur l'axe
    dGlobe: Math.sqrt(rGlobe ** 2 - rLimbe ** 2),
    indice: 1.336, // cornée et humeur aqueuse
    rIris: 3.66, // rayon sur lequel le tissu est tissé et éclairé ; tout paraît un quart plus grand à travers la cornée
    racine: { x: -0.36, y: 0.44, r: 2.67 }, // cercle où l'iris a perdu la moitié de son éclat : la pupille n'est pas en son centre, mais décalée vers le bec et vers le bas
    zIris: 0.22, creuxIris: 0.027, // sommet et courbure (z = zIris − creuxIris·r²)
    rPupille: 1.09, // diamètre moyen, vu de l'intérieur
  };
})();

// ── Repères ──────────────────────────────────────────────────────────────────
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
/** Matrice repère local (mm) → modèle ; `axe` = direction sortante, `roulis` = rotation autour d'elle. */
function base(origine, axe, roulis = 0) {
  const c = axe.clone().normalize(), b = V3(0, 1, 0).addScaledVector(c, -c.y).normalize(), a = b.clone().cross(c);
  const e1 = a.clone().multiplyScalar(Math.cos(roulis)).addScaledVector(b, Math.sin(roulis)), e2 = c.clone().cross(e1);
  return new THREE.Matrix4().makeBasis(e1.multiplyScalar(MM), e2.multiplyScalar(MM), c.clone().multiplyScalar(MM)).setPosition(origine);
}
const [OX, OY] = P(...TETE.oeil.centre), OZ = TETE.oeil.z * MM;
const REPERES = {
  optique: base(V3(OX, OY, OZ + 0.0012), V3(0.15, 0.15, 0.98)),
  // les paupières suivent la peau ; l'angle antérieur est un peu plus bas que l'angle postérieur
  palpebral: base(V3(OX, OY, OZ + 0.0008), V3(0.13, 0.17, 0.98), -0.14),
};
/** Le regard au repos s'ouvre vers l'avant plus que l'orbite (rad) : à l'arrière, le blanc sombre du limbe se découvre. */
export const REGARD_REPOS = { x: 0.105, y: -0.02 };
const optiqueVersPalpebral = REPERES.palpebral.clone().invert().multiply(REPERES.optique);

/** Profil du globe : hauteur sur l'axe optique à la distance r. La cornée bombe au-dessus de la sclère. */
function profilGlobe(r) {
  const { rCornee, rGlobe, dCornee, dGlobe } = OPTIQUE;
  const a = r < rCornee ? Math.sqrt(rCornee * rCornee - r * r) - dCornee : -9, b = Math.sqrt(Math.max(0, rGlobe * rGlobe - r * r)) - dGlobe;
  const k = 0.25, h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.max(a, b) + h * h * k * 0.25;
}

// ── Table des caustiques ─────────────────────────────────────────────────────
/**
 * Éclairement de l'iris par un faisceau parallèle réfracté par la cornée.
 * x : le long de l'azimut du soleil (−R…R), y : en travers (0…R, symétrique), z : angle soleil/axe (0…ANGLE_MAX).
 * r = éclairement relatif à un éclairement direct unitaire ; gb = point d'entrée moyen sur la cornée (÷ rLimbe).
 */
const ANGLE_MAX = 1.95;
function tableCaustique(NX = 64, NY = 32, NA = 24) {
  const { rCornee: R, dCornee: d, rLimbe, rIris, zIris, creuxIris: k, indice } = OPTIQUE, eta = 1 / indice;
  const donnees = new Uint16Array(NX * NY * NA * 4), demi = THREE.DataUtils.toHalfFloat, pas = 0.05, A = rIris * 1.06;
  const cellule = (2 * A / NX) * (A / NY);
  for (let ia = 0; ia < NA; ia++) {
    const ang = ia / (NA - 1) * ANGLE_MAX, sx = Math.sin(ang), sz = Math.cos(ang);
    const E = new Float32Array(NX * NY), X = new Float32Array(NX * NY), Y = new Float32Array(NX * NY);
    // rayons régulièrement espacés dans le plan perpendiculaire au faisceau (axes : (sz, 0, −sx) et y)
    for (let i = -R; i < R; i += pas) for (let j = pas / 2; j < R; j += pas) {
      const h2 = R * R - i * i - j * j; if (h2 <= 0) continue;
      const h = Math.sqrt(h2), nx = (i * sz + h * sx) / R, ny = j / R, nz = (-i * sx + h * sz) / R; // normale au point d'entrée
      const px = nx * R, py = ny * R, pz = nz * R - d;
      if (pz < 0 || px * px + py * py > rLimbe * rLimbe) continue;
      const c = h / R, c2 = Math.sqrt(1 - eta * eta * (1 - c * c)), f = 0.0207 + 0.9793 * (1 - c) ** 5;
      const g = eta * c - c2, tx = -eta * sx + g * nx, ty = g * ny, tz = -eta * sz + g * nz;
      const a = k * (tx * tx + ty * ty), b = tz + 2 * k * (px * tx + py * ty), e = pz - zIris + k * (px * px + py * py), D = b * b - 4 * a * e;
      if (D < 0 || b >= 0) continue;
      const s = 2 * e / (-b + Math.sqrt(D)), qx = px + s * tx, qy = Math.abs(py + s * ty);
      if (s < 0) continue;
      // dépôt bilinéaire ; la moitié y < 0, symétrique, replie sur la première rangée
      const u = (qx / A + 1) / 2 * NX - 0.5, v = qy / A * NY - 0.5, iu = Math.floor(u), iv = Math.floor(v), fu = u - iu, fv = v - iv, w = (1 - f) * pas * pas;
      for (const [du, dv, ww] of [[0, 0, (1 - fu) * (1 - fv)], [1, 0, fu * (1 - fv)], [0, 1, (1 - fu) * fv], [1, 1, fu * fv]]) {
        const x = iu + du, y = Math.max(0, iv + dv); if (x < 0 || x >= NX || y >= NY) continue;
        const o = y * NX + x; E[o] += w * ww; X[o] += w * ww * px; Y[o] += w * ww * py;
      }
    }
    // léger flou : diamètre du soleil, diffusion dans la cornée, et grille de rayons
    for (let y = 0; y < NY; y++) for (let x = 0; x < NX; x++) {
      let e = 0, ex = 0, ey = 0, w = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const yy = y + dy < 0 ? -(y + dy) - 1 : y + dy, xx = x + dx; if (xx < 0 || xx >= NX || yy >= NY) continue;
        const p = Math.exp(-(dx * dx + dy * dy) / 1.6), o = yy * NX + xx; w += p; e += p * E[o]; ex += p * X[o]; ey += p * Y[o] * (y + dy < 0 ? -1 : 1);
      }
      const o = ((ia * NY + y) * NX + x) * 4, ok = e > 1e-6;
      donnees[o] = demi(e / w / cellule); donnees[o + 1] = demi(ok ? ex / e / rLimbe : sx); donnees[o + 2] = demi(ok ? ey / e / rLimbe : 0); donnees[o + 3] = demi(1);
    }
  }
  const t = new THREE.Data3DTexture(donnees, NX, NY, NA);
  t.type = THREE.HalfFloatType; t.format = THREE.RGBAFormat; t.minFilter = t.magFilter = THREE.LinearFilter; t.unpackAlignment = 1; t.name = 'Caustique de la cornée'; t.needsUpdate = true;
  return t;
}

// ── Tissu de l'iris ──────────────────────────────────────────────────────────
const COTE_IRIS = 7.7; // mm couverts par la texture
/**
 * L'iris du pigeon n'a pas de rayons : c'est un feutre de cellules pigmentaires. On le tisse comme tel, floches
 * par floches, la plus haute cachant les autres ; ce qui reste profond entre elles est dans l'ombre.
 * rg : pentes du relief, b : teinte propre de la floche, a : jour qu'elle reçoit.
 */
function tisserIris(N = 1024) {
  const { rIris: R, rPupille: rp } = OPTIQUE, r = alea(97), H = new Float32Array(N * N), T = new Float32Array(N * N).fill(0.5), px = COTE_IRIS / N;
  for (let k = 0; k < 18000; k++) {
    const rho = Math.sqrt(lerp((rp * 0.94) ** 2, (R * 1.03) ** 2, r())), t = r() * 2 * Math.PI, x = rho * Math.cos(t), y = rho * Math.sin(t), u = (rho - rp) / (R - rp);
    const psi = t + 1.5 * bruit(x * 0.75 + 9, y * 0.75) * lissage(0.05, 0.4, u) + r.normale() * lerp(0.22, 0.55, lissage(0, 0.35, u)); // rayonnant près de la pupille, tourbillonnant ensuite
    const L = lerp(0.048, 0.120, r() ** 1.3) * lerp(0.75, 1, lissage(0, 0.3, u)), l = L * r.entre(0.36, 0.74), z = 0.42 * r() + 0.30 * bruit(x * 5.5, y * 5.5 + 5) + 0.10 * bruit(x * 2.4 + 7, y * 2.4), teinte = borner(0.5 + 0.20 * r.normale() + 0.16 * bruit(x * 1.7 + 4, y * 1.7));
    const c = Math.cos(psi), s = Math.sin(psi), cx = (x / COTE_IRIS + 0.5) * N, cy = (y / COTE_IRIS + 0.5) * N, mx = Math.sqrt((L * c) ** 2 + (l * s) ** 2) / px, my = Math.sqrt((L * s) ** 2 + (l * c) ** 2) / px;
    for (let j = Math.max(0, Math.floor(cy - my)); j <= Math.min(N - 1, cy + my); j++) for (let i = Math.max(0, Math.floor(cx - mx)); i <= Math.min(N - 1, cx + mx); i++) {
      const dx = (i + 0.5 - cx) * px, dy = (j + 0.5 - cy) * px, a = (dx * c + dy * s) / L, b = (dy * c - dx * s) / l, q = 1 - a * a - b * b;
      if (q <= 0) continue;
      const h = z + 0.38 * q, o = j * N + i, k = borner(0.5 + (h - H[o]) / 0.10); // les floches se fondent un peu l'une dans l'autre
      H[o] += (h - H[o]) * k + 0.05 * k * (1 - k); T[o] += (teinte - T[o]) * k;
    }
  }
  // occlusion : hauteur comparée à celle du voisinage (moyenne glissante, deux passes)
  let A = H.slice(), B = new Float32Array(N * N); const K = 14;
  for (let p = 0; p < 4; p++) {
    const pas = p % 2 ? N : 1, saut = p % 2 ? 1 : N;
    for (let l = 0; l < N; l++) { let q = 0; const o = l * saut; for (let i = -K; i < N; i++) { if (i + K < N) q += A[o + (i + K) * pas]; if (i - K - 1 >= 0) q -= A[o + (i - K - 1) * pas]; if (i >= 0) B[o + i * pas] = q / (Math.min(N - 1, i + K) - Math.max(0, i - K) + 1); } }
    [A, B] = [B, A];
  }
  const d = new Uint8Array(N * N * 4), relief = 0.024 / (2 * px); // 0,024 mm d'épaisseur
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const o = j * N + i, g = i ? H[o - 1] : H[o], e = i < N - 1 ? H[o + 1] : H[o], b = j ? H[o - N] : H[o], h = j < N - 1 ? H[o + N] : H[o];
    d[o * 4] = (borner((e - g) * relief, -1, 1) * 0.5 + 0.5) * 255; d[o * 4 + 1] = (borner((h - b) * relief, -1, 1) * 0.5 + 0.5) * 255; d[o * 4 + 2] = T[o] * 255; d[o * 4 + 3] = borner(0.60 + (H[o] - A[o]) * 0.72) * 255;
  }
  const t = new THREE.DataTexture(d, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.name = 'Iris'; t.needsUpdate = true;
  return t;
}

// ── Forme des paupières ──────────────────────────────────────────────────────
// Ouverture : jamais un cercle, mais un carré très arrondi, dont la paupière inférieure coupe tout droit le coin arrière. À la fermeture, c'est elle qui fait l'essentiel du chemin ;
// elle rejoint l'autre au tiers supérieur, selon un arc.
const OUVERTURE = { a: 3.8, haut: 3.56, bas: 3.6, rencontre: 1.35 };
/** Rayon du contour d'exposant e (2 : une ellipse), avec les petites irrégularités du vivant. */
const contour = (t, e) => {
  const c = Math.cos(t), s = Math.sin(t), b = s > 0 ? OUVERTURE.haut : OUVERTURE.bas;
  return (Math.abs(c / OUVERTURE.a) ** e + Math.abs(s / b) ** e) ** (-1 / e) * (1 + 0.010 * Math.cos(3 * t + 1.1) + 0.007 * bruit(6 * c, 6 * s));
};
/** Rayon de la fente palpébrale ouverte ; le pli qui entoure les papilles, lui, suit une simple ellipse. */
const rayonFente = t => contour(t, 2.32) * (1 - 0.105 * Math.exp(-(((t - 4.05) / 0.40) ** 2))), rayonPli = t => contour(t, 2);
const ligneFermee = x => { const u = borner(x / OUVERTURE.a, -1, 1); return OUVERTURE.rencontre * (1 - u * u) * (1 + 0.12 * u); };

/** De combien la peau autour de l'œil passe sous la surface de la tête (unités) : les pointes des plumes, elles, affleurent. */
export const PEAU_OEIL = 0.0067;
let _peau = null;
/**
 * La peau dans le repère palpébral, relevée sur la surface de la tête, sous la pointe des plumes ; grille de 1 mm, interpolée par des splines.
 * @returns {{ hauteur:(x:number,y:number)=>number, surface:(x:number,y:number)=>[number,number] }} hauteur (mm) et coordonnées (u, φ) de la peau au point (x, y) du repère palpébral droit
 */
export const peauOeil = () => _peau ??= releverPeau();
function releverPeau() {
  const inv = REPERES.palpebral.clone().invert(), M = 13, l = 2 * M + 1, Z = new Float32Array(l * l), T = new Float32Array(l * l * 2), v = V3(0, 0, 0), dir = q => v.set(...q).transformDirection(inv).clone(), depart = [];
  let u0 = 0.07, f0 = 1.2; // Newton, de proche en proche à partir du centre de l'œil
  const chercher = (x, y, u, f) => {
    let z = 0;
    for (let k = 0; k < 7; k++) {
      const q = repere(u, f, 0), p = v.set(q.p[0] - q.n[0] * PEAU_OEIL, q.p[1] - q.n[1] * PEAU_OEIL, q.p[2] - q.n[2] * PEAU_OEIL).applyMatrix4(inv), ex = x - p.x, ey = y - p.y; z = p.z;
      if (Math.abs(ex) + Math.abs(ey) < 1e-3) break;
      const lu = Math.hypot(...q.du) / MM, lp = Math.hypot(...q.dp) / MM, a = dir(q.du).multiplyScalar(lu), b = dir(q.dp).multiplyScalar(lp), D = a.x * b.y - b.x * a.y || 1e-6;
      u = borner(u + borner((ex * b.y - b.x * ey) / D, -0.03, 0.03), 0.002, 0.4); f = borner(f + borner((a.x * ey - ex * a.y) / D, -0.4, 0.4), 0.02, 3.1);
    }
    return [z, u, f];
  };
  for (let k = 0; k < 6; k++) [, u0, f0] = chercher(0, 0, u0, f0);
  for (let i = -M; i <= M; i++) for (let j = -M; j <= M; j++) depart.push([Math.hypot(i, j), i, j]);
  depart.sort((a, b) => a[0] - b[0]); const vus = new Map();
  for (const [, i, j] of depart) { // le point déjà résolu le plus proche du centre sert de départ
    const [, u, f] = vus.get(`${i - Math.sign(i)},${j - Math.sign(j)}`) ?? [0, u0, f0], s = chercher(i, j, u, f); vus.set(`${i},${j}`, s); Z[(j + M) * l + i + M] = s[0]; T.set([s[1], s[2]], ((j + M) * l + i + M) * 2);
  }
  const poids = t => [((2 - t) * t - 1) * t / 2, ((3 * t - 5) * t * t + 2) / 2, ((4 - 3 * t) * t + 1) * t / 2, (t - 1) * t * t / 2];
  const melanger = (x, y, lire) => {
    const a = borner(x + M, 1, l - 2.001), b = borner(y + M, 1, l - 2.001), i = Math.floor(a), j = Math.floor(b), wx = poids(a - i), wy = poids(b - j); let z = 0;
    for (let q = 0; q < 4; q++) for (let p = 0; p < 4; p++) z += wx[p] * wy[q] * lire((j + q - 1) * l + i + p - 1);
    return z;
  };
  return { hauteur: (x, y) => melanger(x, y, o => Z[o]), surface: (x, y) => [melanger(x, y, o => T[o * 2]), melanger(x, y, o => T[o * 2 + 1])] };
}

/** Hauteur du globe dans le repère palpébral (l'axe optique y est incliné) : point fixe le long de z. */
function hauteurGlobe(x, y) {
  const inv = _inv ||= optiqueVersPalpebral.clone().invert(), v = _v;
  let z = 0;
  for (let k = 0; k < 14; k++) { v.set(x, y, z).applyMatrix4(inv); z -= (v.z - profilGlobe(Math.hypot(v.x, v.y))) * 0.62; }
  return z;
}
let _inv = null; const _v = V3(0, 0, 0);

const DEMI_TABLE = 4.6; // demi-côté (mm) de la table des distances au bord libre
const N_POSES = 7, S_BORD = 0.14, S_ANNEAU = 1.05, S_CRETE = 1.46;
/** Relief moyen d'une paupière ouverte (mm) selon la distance au bord libre : bord lisse, anneau de papilles, sillon, pli, peau. */
const PROFIL = spline(
  [0, 0.05, 0.12, 0.20, 0.27, 0.40, 0.60, 0.80, 0.95, 1.05, 1.10, 1.15, 1.22, 1.32, 1.44, 1.56, 1.70, 1.90, 2.15, 2.50, 3.0, 3.6, 4.1, 4.6],
  [0.03, 0.10, 0.165, 0.20, 0.215, 0.25, 0.265, 0.24, 0.16, 0.03, 0.00, 0.04, 0.17, 0.275, 0.32, 0.31, 0.26, 0.17, 0.10, 0.05, 0.02, 0.0, -0.05, -0.40]);
/** Bourrelet périoculaire à la distance d (mm) du centre : au-delà, la peau replonge sous les plumes. */
const bourrelet = d => 0.5 * (1 - lissage(4.7, 6.0, d));
/** Hauteur (mm) de la peau au-dessus de PEAU_OEIL, à la distance d du centre de l'œil. */
export const reliefPeau = d => bourrelet(d) + PROFIL(Math.min(4, Math.max(1.46, d - 3.75)));
/** Abscisses de la coupe ; les trois premières passent sous le bord libre. */
const COUPE = (() => {
  const c = [0.34, 0.14, 0.03, 0, 0.05, 0.11, 0.17, 0.22, 0.26];
  for (let s = 0.31; s < 1.03; s += 0.048) c.push(s);
  c.push(1.05, 1.06, 1.07, 1.08, 1.09, 1.10, 1.115, 1.135, 1.16, 1.19, 1.23, 1.28, 1.33, 1.39, 1.46, 1.53, 1.60, 1.68, 1.76, 1.85, 1.95, 2.06, 2.18, 2.31, 2.45, 2.61, 2.8, 3.02, 3.28, 3.6, 4.0, 4.6);
  return c;
})();
/** Zones du pourtour (t = 0 vers le bec, π/2 vers le haut) : les papilles n'y ont pas la même allure. */
const zones = t => {
  const c = Math.cos(t), s = Math.sin(t), velours = lissage(-0.35, -0.8, s) * lissage(0.5, 0, c), doigts = lissage(-0.2, -0.55, s) * lissage(0.05, 0.5, c);
  return { velours, doigts, grains: lissage(-0.15, 0.4, c) * (1 - doigts) * lissage(0.98, 0.8, s), bas: lissage(0, -0.7, s), arriere: lissage(0, -0.7, c) };
};
/** Sous l'œil, la peau se creuse en gouttière à l'ombre des papilles ; au-delà, un repli pâle s'en écarte en descendant de l'avant : part de chacun au point t du pourtour, et distance s de la crête du repli. */
const gouttiere = t => lissage(0.25, 0.75, Math.cos(t - 4.95)), repli = t => lissage(4.75, 5.3, t) * (1 - lissage(5.75, 6.2, t)), creteRepli = t => lerp(2.12, 1.52, lissage(4.9, 6.2, t));
/** Grumeaux serrés du pli externe, au point t du pourtour, à s mm du bord libre : 1 au sommet de chacun, 0 dans les sillons qui les séparent. */
const grumeaux = (t, s) => {
  const N = 86, tirer = (i, j, k) => { let a = Math.imul((i % N + N) % N + 1, 374761393) + Math.imul(j + 9, 668265263) + Math.imul(k, 1442695041) | 0; a = Math.imul(a ^ (a >>> 13), 1274126177); return ((a ^ (a >>> 16)) >>> 0) / 4294967296; };
  const c = Math.cos(t), s1 = Math.sin(t), x = t / (2 * Math.PI) * N + 0.7 * bruit(4 * c + 3, 4 * s1 + 2 * s), y = s / 0.47 + 0.8 * bruit(3 * c + 17, 3 * s1), i = Math.floor(x), j = Math.floor(y); let a = 9, b = 9;
  for (let p = -1; p <= 1; p++) for (let q = -1; q <= 1; q++) { const d = Math.hypot(i + p + 0.12 + 0.76 * tirer(i + p, j + q, 1) - x, j + q + 0.12 + 0.76 * tirer(i + p, j + q, 2) - y); if (d < a) { b = a; a = d; } else if (d < b) b = d; }
  return lissage(0, 0.55, b - a);
};
/** Papilles de l'anneau : dômes serrés, chacun à sa taille. */
function semerPapilles(r) {
  const R = 4.3, tour = 2 * Math.PI * R, l = [];
  for (let a = 0; a < tour - 0.25;) {
    const z = zones(a / R), w = z.velours > 0.5 ? r.entre(0.7, 1.6) : z.doigts > 0.5 ? r.entre(0.40, 0.70) : z.grains > 0.5 ? r.entre(0.36, 0.60) : r.entre(0.32, 1.02);
    const h = z.velours > 0.5 ? 0.04 : z.doigts > 0.5 ? r.entre(0.08, 0.13) : z.grains > 0.5 ? r.entre(0.07, 0.13) : r.entre(0.07, 0.19), libre = z.velours < 0.5 && z.grains < 0.5;
    const s = 0.60 + (libre ? 0.06 * r.normale() : 0.02 * r.normale()), ws = libre ? borner(w * 0.55 + r.entre(0.09, 0.20), 0.26, 0.47) : 0.44;
    l.push({ a: a + w / 2, s, wa: w * r.entre(0.53, 0.60), ws, h, p: libre ? 2.3 : 3.0, plat: libre ? 0.68 : 0.55, biais: 0.4 * r.normale() });
    if (libre && ws < 0.37) l.push({ a: a + w / 2 + r.entre(-0.1, 0.1), s: s > 0.60 ? 0.28 : 0.93, wa: r.entre(0.12, 0.2), ws: 0.11, h: r.entre(0.05, 0.10), p: 2, plat: 0.7, biais: 0 });
    a += w;
  }
  return (t, s) => { // [relief en mm, dôme 0…1]
    const x = ((t / (2 * Math.PI)) % 1 + 1) % 1 * tour; let h = 0, d = 0;
    for (const p of l) {
      let e = x - p.a; e = Math.abs(e - tour * Math.round(e / tour) - p.biais * (s - p.s)); if (e > p.wa) continue;
      const q = 1 - (e / p.wa) ** p.p - Math.abs((s - p.s) / p.ws) ** p.p; if (q <= 0) continue;
      const k = q ** p.plat; if (k * p.h > h) h = k * p.h; if (k > d) d = k;
    }
    return [h, d];
  };
}

/** Toutes les poses des paupières, plus la courbe des bords libres pour le nuanceur du globe. */
function modelerPaupieres(NT = 560) {
  const r = alea(41), peau = peauOeil().hauteur, TAU = 2 * Math.PI, papilles = semerPapilles(r);
  // socle : globe et peau raccordés, tabulés une fois pour toutes
  const G = 180, E = 9, S = new Float32Array((G + 1) ** 2), J = new Float32Array((G + 1) ** 2); // hauteur du socle, et jeu qui le sépare du globe là où la peau est plus haute que lui
  for (let j = 0; j <= G; j++) for (let i = 0; i <= G; i++) {
    const x = (i / G * 2 - 1) * E, y = (j / G * 2 - 1) * E, d = Math.hypot(x, y);
    const a = d < 6.4 ? hauteurGlobe(x, y) : -20, b = peau(x, y) + bourrelet(d);
    const k = 0.4, h = Math.max(k - Math.abs(a - b), 0) / k;
    S[j * (G + 1) + i] = Math.max(a, b) + h * h * k * 0.25; J[j * (G + 1) + i] = S[j * (G + 1) + i] - a;
  }
  const lire = (S, x, y) => {
    const u = borner((x / E + 1) / 2 * G, 0, G - 1e-3), v = borner((y / E + 1) / 2 * G, 0, G - 1e-3), i = Math.floor(u), j = Math.floor(v), f = u - i, g = v - j, o = j * (G + 1) + i;
    return (S[o] * (1 - f) + S[o + 1] * f) * (1 - g) + (S[o + G + 1] * (1 - f) + S[o + G + 2] * f) * g;
  }, socle = (x, y) => lire(S, x, y);

  const NS = COUPE.length, nb = (NT + 1) * NS, jA = COUPE.indexOf(1.05), jC = COUPE.indexOf(1.46), DESSOUS = 3;
  const pos = new Float32Array(nb * N_POSES * 4), nor = new Float32Array(nb * N_POSES * 4), idx = [];
  const uv = new Float32Array(nb * 2), coupe = new Float32Array(nb), dome = new Float32Array(nb), tissu = new Float32Array(nb * 2);
  // relief propre à chaque point de la peau, le même dans toutes les poses
  const H = new Float32Array(nb), ombre = new Float32Array(nb), ecart = new Float32Array(nb);
  for (let i = 0; i <= NT; i++) {
    const t = (i % NT) / NT * TAU, z = zones(t), c = Math.cos(t), s1 = Math.sin(t), rho = rayonFente(t);
    // le pli externe est net vers l'avant et le haut ; en bas et à l'arrière il se perd dans des fronces
    const net = lissage(0.35, 0.8, Math.cos(t - 0.75)), creuse = gouttiere(t), releve = repli(t), sR = creteRepli(t), fronces = Math.max(z.bas, 0.7 * z.arriere) * (1 - net) * (1 - 0.7 * creuse), large = 1 + 0.25 * z.bas + 0.10 * bruit(2.4 * c + 11, 2.4 * s1);
    for (let j = 0; j < NS; j++) {
      const o = i * NS + j, s = COUPE[j], dessous = j < DESSOUS, x = (rho + s) * c, y = (rho + s) * s1; let h, creux = 0;
      if (dessous) h = [-0.24, -0.12, -0.03][j];
      else if (s <= S_ANNEAU) {
        const [a, d] = papilles(t, s), k = lissage(S_BORD - 0.05, S_BORD + 0.12, s) * (1 - lissage(0.98, 1.05, s));
        h = PROFIL(s) - 0.05 * k + a * lissage(S_BORD - 0.06, S_BORD + 0.06, s) + (0.05 * bruit(x * 1.1, y * 1.1) + 0.034 * bruit(x * 3.3, y * 3.3) + 0.016 * bruit(x * 6.7, y * 6.7)) * k;
        dome[o] = d; creux = k * (1 - lissage(0.15, 0.75, d)) * (1 - 0.8 * z.velours);
      } else {
        const p = PROFIL(s) * lerp(1, lerp(0.72, 1.12, net) * (1 - 0.75 * creuse), Math.exp(-(((s - 1.46) / 0.42) ** 2))) // devant, le pli touche aux papilles ; en bas, il s'efface
          + 0.10 * net * Math.exp(-(((s - 1.10) / 0.085) ** 2)) + 0.18 * releve * Math.exp(-(((s - sR) / 0.22) ** 2));
        const ph = (s - 1.2) / 0.43 + 0.55 * bruit(x * 0.55 + 3, y * 0.55), v = 1 - Math.abs(2 * (ph - Math.floor(ph)) - 1), rides = fronces * lissage(1.35, 1.8, s) * (1 - lissage(2.6, 3.5, s));
        h = p + 0.10 * rides * (v ** 0.7 - 0.45) + (0.05 * bruit(x * 1.3, y * 1.3) + 0.045 * bruit(x * 2.9, y * 2.9 + 7)) * lissage(1.2, 1.6, s) * (1 - 0.55 * net) * (1 - lissage(3, 4, s));
        const g = grumeaux(t, s), k = lissage(1.24, 1.44, s) * (1 - lissage(2.4, 3.4, s)); // la crête s'émiette
        const emiette = 1 - 0.7 * creuse * (1 - 0.6 * releve);
        h += lerp(0.066, 0.050, net) * (g - 0.6) * k * emiette;
        creux = Math.max(0.75 * rides * (1 - lissage(0, 0.45, v)), 0.46 * k * (1 - g) * emiette, 0.75 * creuse * lissage(1.06, 1.16, s) * (1 - lissage(sR - 0.55, sR - 0.10, s)));
      }
      H[o] = h; ecart[o] = s > S_CRETE ? S_CRETE + (s - S_CRETE) * large : s;
      ombre[o] = (1 - 0.55 * creux) * (dessous || s < 0.04 ? 0.35 : lerp(0.55, 1, lissage(0.02, 0.24, s)));
      uv[o * 2] = i / NT; uv[o * 2 + 1] = j / (NS - 1); coupe[o] = dessous ? -s : s;
    }
  }
  const xy = [0, 0], n = [0, 0, 0];
  for (let k = 0; k < N_POSES; k++) {
    const c = k / (N_POSES - 1);
    for (let i = 0; i <= NT; i++) {
      const t = (i % NT) / NT * TAU, ct = Math.cos(t), st = Math.sin(t), rho = rayonFente(t), rPli = rayonPli(t), X = rho * ct, Y = rho * st, yF = ligneFermee(X), net = lissage(0.35, 0.8, Math.cos(t - 0.75)), comble = 1 - 0.65 * net, serre = 1 - 0.22 * net; // devant, les papilles sont plus courtes et le pli les touche
      const mx = X, my = lerp(Y, yF, c), fx = (rPli + S_CRETE) * ct, fy = (rPli + S_CRETE) * st + (my - Y) * 0.10; // la crête du pli suit un peu le bord libre
      let dx = fx - mx, dy = fy - my; const l = Math.hypot(dx, dy); dx /= l; dy /= l;
      const etire = borner((l - S_CRETE - Math.max(0, rPli - rho)) / 2.2), roule = 0.24 * lissage(0.45, 1, c); // peau plissée (0) ou tendue sur le globe (1) ; bords pressés l'un contre l'autre, qui rentrent
      for (let j = 0; j < NS; j++) {
        const p = i * NS + j, s0 = COUPE[j]; let h = H[p];
        if (j <= jA) { const e = s0 * serre - roule * (1 - s0 / S_ANNEAU), q = Math.max(0, e); xy[0] = mx + dx * q; xy[1] = my + dy * q; h = h * (1 - 0.12 * c) + Math.min(0, e) * 0.9; }
        else if (j < jC) { // entre l'anneau et le pli : c'est là que la peau se déplisse
          const w = lerp((s0 - S_ANNEAU) / (S_CRETE - S_ANNEAU), (j - jA) / (jC - jA), Math.min(1, etire * 2));
          xy[0] = lerp(mx + dx * S_ANNEAU * serre, fx, w); xy[1] = lerp(my + dy * S_ANNEAU * serre, fy, w);
          h = lerp(h, 0.10 + 0.16 * lissage(0.75, 1, w), etire);
        } else { const s = ecart[p], w = 1 - lissage(S_CRETE, 3.2, s0); xy[0] = (rPli + s) * ct; xy[1] = (rPli + s) * st + (my - Y) * 0.10 * w; h -= 0.10 * etire * w; }
        const [x, y] = xy, e = 0.05, z = socle(x, y) - (j < jA ? lire(J, x, y) * (1 - lissage(0, 0.30, j < DESSOUS ? 0 : s0)) : 0); // la lèvre de la paupière s'arrondit et se couche sur la cornée, même là où la peau est plus haute qu'elle
        n[0] = -(socle(x + e, y) - socle(x - e, y)) / (2 * e); n[1] = -(socle(x, y + e) - socle(x, y - e)) / (2 * e); n[2] = 1;
        const L = Math.hypot(...n), o = (k * nb + p) * 4;
        pos[o] = x + n[0] / L * h; pos[o + 1] = y + n[1] / L * h; pos[o + 2] = z + n[2] / L * h;
        const sillon = Math.exp(-(((s0 - 1.095) / 0.085) ** 2)) * (1 - 0.9 * etire);
        pos[o + 3] = ombre[p] * (1 - 0.75 * comble * sillon); nor[o + 3] = etire;
        if (k === N_POSES - 1) { tissu[p * 2] = x; tissu[p * 2 + 1] = y; } // le grain de la peau se lit dans la pose fermée, où rien n'est replié
      }
    }
    // normales : produit vectoriel des différences centrées sur la nappe
    for (let i = 0; i <= NT; i++) for (let j = 0; j < NS; j++) {
      const a = (i + 1) % NT, b = (i - 1 + NT) % NT, B = k * nb, u = j < NS - 1 ? j + 1 : j, d = j > 0 ? j - 1 : j;
      const oa = (B + a * NS + j) * 4, ob = (B + b * NS + j) * 4, ou = (B + (i % NT) * NS + u) * 4, od = (B + (i % NT) * NS + d) * 4;
      const ax = pos[oa] - pos[ob], ay = pos[oa + 1] - pos[ob + 1], az = pos[oa + 2] - pos[ob + 2], bx = pos[ou] - pos[od], by = pos[ou + 1] - pos[od + 1], bz = pos[ou + 2] - pos[od + 2];
      const nx = by * az - bz * ay, ny = bz * ax - bx * az, nz = bx * ay - by * ax, L = Math.hypot(nx, ny, nz) || 1, o = (B + i * NS + j) * 4;
      nor[o] = nx / L; nor[o + 1] = ny / L; nor[o + 2] = nz / L;
    }
  }
  for (let i = 0; i < NT; i++) for (let j = 0; j < NS - 1; j++) { const a = i * NS + j, b = a + 1, c = a + NS, d = c + 1; idx.push(a, b, c, b, d, c); }

  // l'ouverture vue par le globe : distance signée au bord libre (mm, positive dans l'ouverture) et sa pente, pour chaque pose
  const NM = 40, marge = new Uint16Array(NM * NM * N_POSES * 4), demi = THREE.DataUtils.toHalfFloat, NC = 120;
  for (let k = 0; k < N_POSES; k++) {
    const c = k / (N_POSES - 1), X = new Float64Array(NC + 1), Y = new Float64Array(NC + 1);
    for (let i = 0; i <= NC; i++) { const t = i / NC * TAU, q = rayonFente(t), x = q * Math.cos(t); X[i] = x; Y[i] = lerp(q * Math.sin(t), ligneFermee(x), c); }
    for (let j = 0; j < NM; j++) for (let i = 0; i < NM; i++) {
      const x = ((i + 0.5) / NM * 2 - 1) * DEMI_TABLE, y = ((j + 0.5) / NM * 2 - 1) * DEMI_TABLE; let m = 1e9, gx = 0, gy = 0, dedans = false;
      for (let q = 0; q < NC; q++) {
        const ax = X[q], ay = Y[q], bx = X[q + 1] - ax, by = Y[q + 1] - ay, t = borner(((x - ax) * bx + (y - ay) * by) / (bx * bx + by * by || 1)), ex = x - ax - bx * t, ey = y - ay - by * t, d = ex * ex + ey * ey;
        if (d < m) { m = d; gx = ex; gy = ey; }
        if ((ay > y) !== (Y[q + 1] > y) && x < bx * (y - ay) / by + ax) dedans = !dedans;
      }
      m = Math.sqrt(m) || 1e-6; const sg = dedans ? 1 : -1, o = ((k * NM + j) * NM + i) * 4;
      marge[o] = demi(sg * m); marge[o + 1] = demi(sg * gx / m); marge[o + 2] = demi(sg * gy / m); marge[o + 3] = demi(1);
    }
  }
  return { pos, nor, uv, coupe, dome, tissu, index: new Uint32Array(idx), nb, marge, NM };
}

// ── Outils communs aux nuanceurs ─────────────────────────────────────────────
/** Uniforme lu dans `object.userData[cle]` : un seul matériau pour les deux yeux. */
const parObjet = (cle, defaut = 0) => uniform(defaut).onObjectUpdate(({ object }) => object.userData[cle] ?? defaut);
const versLocal = v => normalize(modelWorldMatrixInverse.mul(vec4(v, 0)).xyz);
const versMonde = v => normalize(modelWorldMatrix.mul(vec4(v, 0)).xyz);

const soleilLocal = builder => versLocal(versSoleil(builder));

function reglagesOeil() {
  return {
    // iris, du cerne de la pupille au bord : albédos linéaires
    cerne: uniform(new THREE.Color(0.034, 0.0250, 0.0132)), or: uniform(new THREE.Color(0.285, 0.130, 0.0060)), orange: uniform(new THREE.Color(0.262, 0.071, 0.0055)),
    rouge: uniform(new THREE.Color(0.138, 0.0290, 0.0060)), bord: uniform(new THREE.Color(0.0570, 0.0088, 0.0030)), limbe: uniform(new THREE.Color(0.0320, 0.0104, 0.0074)),
    grain: uniform(0.8), relief: uniform(1), caustique: uniform(1),
    eclat: uniform(1), rayonEclat: uniform(0.05), // image du soleil : force, demi-angle apparent (rad)
    reflet: uniform(1), reliefPeau: uniform(1), voile: uniform(new THREE.Color(0.215, 0.330, 0.480)), // membrane nictitante
    plumage: uniform(new THREE.Color(0.115, 0.122, 0.145)), // ce que la cornée reflète près de l'horizon : la tête elle-même
  };
}

// ── Globe et iris ────────────────────────────────────────────────────────────
class ModeleOeil extends THREE.LightingModel {
  constructor(m) { super(); this.m = m; }

  start(builder) {
    const { m } = this, { R, marges, caustique, posOmbre } = m, O = OPTIQUE;
    const p = positionLocal.toVar('pOeil');
    const n = m.normaleLocale.toVar('nOeil');
    const V = versLocal(cameraWorldMatrix.mul(vec4(positionViewDirection, 0)).xyz).toVar('vOeil');
    const S = this.S = soleilLocal(builder).toVar('soleilOeil');
    const nv = this.nv = max(dot(n, V), 1e-3).toVar('nvOeil');

    // ── Paupières : distances (mm) d'un point aux bords libres ──
    const L = q => m.versPalpebral.mul(vec4(q, 1)).xyz, Ld = q => m.versPalpebral.mul(vec4(q, 0)).xyz;
    const bords = q => texture3D(marges, vec3(q.xy.div(2 * DEMI_TABLE).add(0.5), m.fermeture.mul(N_POSES - 1).add(0.5).div(N_POSES))).level(0); // distance, pente
    const hautGlobe = q => { // hauteur de q au-dessus du globe
      const o = m.dePalpebral.mul(vec4(q, 1)).xyz.toVar(), r2 = dot(o.xy, o.xy);
      return o.z.sub(max(sqrt(max(float(O.rCornee ** 2).sub(r2), 0)).sub(O.dCornee), sqrt(max(float(O.rGlobe ** 2).sub(r2), 0)).sub(O.dGlobe)));
    };
    // Un rayon partant de q (repère palpébral) passe-t-il au-dessus du bourrelet des paupières, puis des plumes ?
    const degage = Fn(([q, d]) => {
      const c = vec2(smoothstep(-0.05, 0.07, bords(q).x), 1).toVar();
      for (const s of [0.15, 0.35, 0.65, 1.1, 1.7]) {
        const x = q.add(d.mul(s)).toVar(), dehors = bords(x).x.negate().toVar();
        c.x.assign(min(c.x, smoothstep(-0.07, 0.09, hautGlobe(x).sub(smoothstep(-0.03, 0.20, dehors).mul(0.46))).max(smoothstep(0.02, -0.05, dehors))));
      }
      const x = q.add(d.mul(float(5.6).div(max(length(d.xy), 0.12)))); // couronne de plumes, à 6 mm environ
      c.y.assign(smoothstep(0.35, 1.25, x.z));
      return c;
    }, { q: 'vec3', d: 'vec3', return: 'vec2' });
    this.degage = (q, d) => degage(L(q), Ld(d));
    const pL = L(p).toVar('pPalpebral'), eBord = bords(pL).toVar('bordLibre');
    this.dBord = eBord.x;

    // ── Regard réfracté jusqu'à l'iris ──
    const zc = -O.dGlobe, g = m.regard;
    const tourner = (v, c) => vec3(v.x.sub(g.x.mul(v.z.sub(c))), v.y.sub(g.y.mul(v.z.sub(c))), v.z.add(g.x.mul(v.x)).add(g.y.mul(v.y))); // petit angle, autour du centre du globe
    const T = refract(V.negate(), n, 1 / O.indice).toVar('tOeil');
    const p1 = tourner(p, zc).toVar(), T1 = tourner(T, 0).toVar(), k = O.creuxIris;
    const a = dot(T1.xy, T1.xy).mul(k), b = T1.z.add(dot(p1.xy, T1.xy).mul(2 * k)).toVar(), c = p1.z.sub(O.zIris).add(dot(p1.xy, p1.xy).mul(k)).toVar();
    const t = c.max(0).mul(2).div(b.negate().add(sqrt(max(b.mul(b).sub(a.mul(c).mul(4)), 1e-4))).max(0.05)).toVar('tIris');
    const q = this.q = p.add(T.mul(t)).toVar('qOeil'), qi = p1.add(T1.mul(t)).toVar('qIris');
    const r = this.r = length(qi.xy).toVar('rIris'), rp = m.pupille;

    // ── Lumière du soleil dans la chambre antérieure ──
    const ang = acos(S.z.clamp(-1, 1)).div(ANGLE_MAX), az = normalize(S.xy.add(1e-5)).toVar(), A = O.rIris * 1.06;
    const cx = dot(q.xy, az), cy = q.y.mul(az.x).sub(q.x.mul(az.y)).toVar();
    const C = texture3D(caustique, vec3(cx.div(A).add(1).mul(0.5), abs(cy).div(A).clamp(0, 0.985), ang.clamp(0, 0.98))).level(0).toVar('caustiqueIris');
    const ex = C.y.mul(O.rLimbe), ey = C.z.mul(O.rLimbe).mul(sign(cy)); // point d'entrée des rayons, ramené dans le repère optique
    const exy = az.mul(ex).add(vec2(az.y.negate(), az.x).mul(ey)).toVar();
    const entree = vec3(exy, sqrt(max(float(O.rCornee ** 2).sub(dot(exy, exy)), 0.5)).sub(O.dCornee)).toVar('entreeSoleil');
    const passe = this.degage(entree, S).x;
    this.soleilIris = mix(float(1), C.x, R.caustique).mul(passe).mul(0.86).add(0.12).toVar('soleilIris'); // la part constante est la lumière que l'iris se renvoie d'un bord à l'autre sous la cornée : même à l'ombre de la paupière, sa racine reste d'un brun rouge profond, jamais noire
    this.Lint = normalize(entree.sub(q)).toVar('lumiereInterne');
    // l'ombre des plumes et de la tête se lit au point d'entrée, au-dessus des paupières (traitées ci-dessus)
    posOmbre.assign(modelWorldMatrix.mul(vec4(entree.add(S.mul(1.3)), 1)).xyz);

    // ── Tissu de l'iris ──
    const u = r.sub(rp).div(float(O.rIris).sub(rp)).toVar('uIris'); // 0 à la pupille : la teinte ne dépend que de cette distance, l'or et l'orange entourent la pupille en anneaux réguliers
    // l'éclat, lui, s'éteint vers la racine, dont la pupille n'est pas le centre : lentement devant et dessous, d'un trait derrière et dessus
    const dir = qi.xy.div(max(r, 0.05)).toVar(), vers = dot(dir, vec2(O.racine.x, O.racine.y)).toVar();
    const auBord = r.sub(vers).sub(sqrt(vers.mul(vers).add(O.racine.r ** 2 - O.racine.x ** 2 - O.racine.y ** 2))).toVar('ecartRacine'), devant = dot(dir, vec2(0.8, -0.6)).mul(0.5).add(0.5).toVar(); // mm au-delà de la racine
    // le tissu se plisse quand la pupille s'ouvre : on le lit dans son état de repos
    const q0 = qi.xy.mul(mix(float(O.rPupille), O.rIris, u).div(max(r, 0.05))).toVar('irisRepos');
    const gc = cos(m.graine), gs = sin(m.graine), q1 = vec2(q0.x.mul(gc).sub(q0.y.mul(gs)), q0.x.mul(gs).add(q0.y.mul(gc))).toVar(); // chaque œil a son iris
    const tx = texture(m.iris, q1.div(COTE_IRIS).add(0.5)).toVar('feutreIris');
    const g1 = tx.xy.mul(2).sub(1).mul(R.relief), pente = vec2(g1.x.mul(gc).add(g1.y.mul(gs)), g1.y.mul(gc).sub(g1.x.mul(gs)));
    const jour = mix(float(0.55), tx.w, R.grain).toVar(), propre = tx.z.sub(0.5).mul(2).mul(R.grain).toVar();
    const nIris = normalize(vec3(qi.xy.mul(2 * k).sub(pente), 1)).toVar('nIris');

    const taches = fractale(vec3(q1.mul(0.42), 3.1)).toVar(), marbre = grain(vec3(q1.mul(2.2), 5.2)).x.toVar(); // les zones de couleur ne sont pas des cercles, ni leur ton uni
    const concentre = C.x.sub(1).mul(R.caustique).clamp(-0.6, 0.9).toVar(); // là où la cornée rassemble la lumière, elle entre plus loin dans le tissu et l'or gagne sur le rouge
    const v = u.add(taches.mul(0.16)).add(marbre.mul(0.17)).add(propre.mul(0.12)).sub(concentre.mul(0.07)).toVar(); // chaque floche prend la couleur d'un rayon tout proche du sien : elles se distinguent par leur relief bien plus que par leur teinte
    const col = mix(R.or, R.orange, smoothstep(0.16, 0.42, v)).toVar();
    col.assign(mix(col, R.rouge, smoothstep(0.36, 0.62, v)));
    col.mulAssign(jour.mul(1.7).add(0.12).mul(propre.mul(0.6).add(1)).mul(marbre.mul(0.85).add(1)));
    col.assign(mix(col.mul(vec3(0.92, 0.74, 0.6)), col, smoothstep(0.18, 0.55, jour))); // entre les floches, le fond est plus rouge
    const eteint = smoothstep(mix(float(-0.40), -0.90, smoothstep(0.35, 1, dir.x.negate())), mix(float(0.17), 0.30, devant), auBord.add(taches.mul(0.16)).add(propre.mul(0.09))).toVar('eteintIris');
    col.assign(mix(col, R.bord, eteint)); // brun rouge, presque noir
    const lar = 0.20, cerne = smoothstep(lar + 0.060, lar - 0.040, u.sub(propre.mul(0.06)).sub(jour.sub(0.55).mul(0.07)).add(taches.mul(0.03))).toVar('cerneIris'); // l'or mord sur le cerne floche par floche
    const gris = R.cerne.mul(mix(vec3(0.45), vec3(2.7, 2.5, 1.5), smoothstep(0.0, lar + 0.03, u))).mul(jour.mul(1.1).add(0.4)).mul(propre.mul(0.25).add(1)); // presque noir contre la pupille, il fond vers l'olive doré
    col.assign(mix(col, gris, cerne));
    col.assign(mix(col, R.limbe.mul(taches.mul(0.35).add(1)), smoothstep(0.15, 0.55, auBord)));
    const px = max(length(fwidth(qi.xy)), 1e-4), large = px.mul(0.7).max(0.022), trou = smoothstep(rp.add(large), rp.sub(large), r);
    this.albedo = mix(col, vec3(0.0009, 0.0008, 0.0011), trou).toVar('albedoIris');
    this.trou = trou.toVar('trouPupille');
    // relief éclairé par la lumière interne, adouci par la translucidité du tissu
    const cosR = dot(nIris, this.Lint).max(0).div(this.Lint.z.max(0.3));
    this.relief = mix(cosR, 1, 0.32).toVar('reliefIris');

    // ── Membrane nictitante : elle balaie la cornée depuis l'angle antérieur ──
    const N = m.nictitante, bordN = mix(float(4.7), -4.6, N).add(pL.y.mul(pL.y).mul(0.055)).add(pL.y.mul(0.16)).toVar();
    const dn = pL.x.sub(bordN).toVar('dNictitante'); // > 0 : sous la membrane
    this.memb = smoothstep(-0.02, 0.05, dn).mul(step01(N)).toVar('membrane');
    // mince et bleutée au milieu, plus laiteuse vers l'angle d'où elle sort et sur son ourlet ; de fins vaisseaux la parcourent en long
    const lisere = exp(dn.sub(0.16).div(0.13).pow2().negate()), stries = grain(vec3(dn.mul(2.6), pL.y.mul(0.55), m.graine)).x.mul(0.5).add(0.5), racine = smoothstep(1.0, 8.5, dn);
    const vaisseaux = exp(grain(vec3(dn.mul(0.30), pL.y.mul(1.35).add(dn.mul(0.22)), m.graine.add(7))).x.div(0.055).pow2().negate()).mul(smoothstep(0.4, 3.5, dn)).mul(0.5);
    this.opacite = this.memb.mul(mix(float(0.27), 0.45, stries).add(racine.mul(0.20)).add(lisere.mul(0.42)).add(vaisseaux.mul(0.10))).clamp(0, 0.95).toVar('opaciteMembrane');
    this.travers = oneMinus(this.opacite).pow2().add(this.opacite.mul(0.10)).toVar('traversMembrane'); // ce qui revient de l'iris l'a traversée deux fois
    this.voile = mix(R.voile.mul(stries.mul(0.35).add(0.80)).add(lisere.mul(0.20)), vec3(0.20, 0.085, 0.080), vaisseaux).toVar('couleurMembrane');
    this.ombreN = oneMinus(smoothstep(-0.55, 0.0, dn).mul(oneMinus(this.memb)).mul(0.45).mul(step01(N))).toVar('ombreMembrane');

    // ── Reflets : film de larmes, un peu ondulé, relevé en ménisque contre la paupière ──
    const pas = max(length(fwidth(p)), 1e-4).toVar('pasCornee'); // mm par pixel
    this.menisque = smoothstep(0.17, 0.02, this.dBord).mul(smoothstep(0.045, 0.016, pas)).toVar('menisque'); // il s'efface de loin, où il ne ferait que scintiller
    const men = m.dePalpebral.mul(vec4(eBord.yz, 0, 0)).xyz.mul(this.menisque.mul(0.75));
    const onde = grain(p.mul(0.85).add(m.graine)).yzw.mul(0.002).add(grain(vec3(dn.mul(3), pL.y, 2)).yzw.mul(this.memb).mul(0.010));
    const nr = normalize(n.add(onde).add(men)).toVar('nReflet');
    this.Rl = reflect(V.negate(), nr).toVar('refletLocal');
    // angle balayé par un pixel ; dans le ménisque, où la normale tourne trop vite pour les dérivées de l'écran, il se déduit de la courbure
    this.empreinteR = max(mix(length(fwidth(this.Rl)), pas.mul(15), smoothstep(0, 0.04, this.menisque)), 1e-4).toVar('empreinteReflet');
    this.F = pow(oneMinus(nv), 5).mul(0.979).add(0.021).mul(R.reflet).mul(oneMinus(this.menisque.mul(0.82))).toVar('fresnelOeil'); // la normale relevée du ménisque ne fait que diriger le reflet, et de près il ne luit qu'à peine : sur l'animal, aucun fil blanc ne cerne l'œil
    this.libre = this.degage(p, this.Rl).toVar('refletLibre');
    this.autour = mix(vec3(0.030, 0.024, 0.025), R.plumage, this.libre.x).toVar('autourOeil'); // ce que voit un reflet arrêté : le bord sombre de la paupière, ou plus loin les plumes
    // jusqu'où la lumière du ciel atteint l'œil entre les paupières
    this.ao = smoothstep(-0.12, 1.25, this.dBord).mul(0.50).add(0.50).mul(smoothstep(-0.05, 0.06, this.dBord).mul(0.45).add(0.55)).toVar('aoOeil');
    this.enfonce = smoothstep(0.0, 0.95, this.dBord).mul(0.14).add(0.86).toVar('enfonceOeil'); // sous le rebord sombre de la paupière, l'iris s'enfonce dans l'ombre
    super.start(builder);
  }

  direct({ lightDirection, lightColor, lightNode, reflectedLight }) {
    const { R } = this.m, axe = versLocal(cameraWorldMatrix.mul(vec4(lightDirection, 0)).xyz).toVar();
    const T = oneMinus(this.F);
    // iris
    const E = lightColor.mul(this.soleilIris).mul(this.ombreN).mul(this.enfonce).toVar();
    const fond = this.albedo.mul(this.relief).mul(E);
    // membrane : diffusion laiteuse de la lumière qu'elle reçoit
    const lait = this.voile.mul(lightColor).mul(axe.z.mul(0.75).add(0.25).clamp()).mul(this.ao);
    reflectedLight.directDiffuse.addAssign(fond.mul(this.travers).add(lait.mul(this.opacite)).mul(T).div(Math.PI));
    // image du soleil : disque net, plus grand que le vrai (halo optique) ; un soleil faible est un soleil voilé : un cœur diffus dans une large lueur. L'énergie se conserve
    const nu = lightNode?.baseColorNode ?? lightColor, voile = smoothstep(2.2, 0.9, max(nu.r, max(nu.g, nu.b))).toVar('soleilVoile'), ecart = acos(dot(this.Rl, axe).clamp(-1, 1)).toVar();
    const image = (rayon, forme) => { const a2 = float(rayon).pow2().add(this.empreinteR.pow2()).toVar(); return forme(ecart.div(sqrt(a2)).toVar()).mul(R.rayonEclat.pow2().div(a2)); }, lueur = d => exp(d.pow2().negate());
    const net = image(R.rayonEclat, d => smoothstep(1.25, 0.65, d).add(float(0.035).div(d.pow2().add(0.3))));
    const disque = mix(net, image(0.16, lueur).mul(0.65).add(image(0.065, lueur).mul(0.35)), voile);
    const ciel = this.libre.x.mul(this.libre.y);
    reflectedLight.directSpecular.addAssign(lightColor.mul(disque).mul(this.F).mul(130).mul(ciel).mul(R.eclat).mul(mix(float(1), 0.5, this.memb)).mul(smoothstep(0.45, 0.0, this.menisque)));
    // la tête ensoleillée se reflète au ras de la cornée
    reflectedLight.directSpecular.addAssign(this.autour.mul(lightColor).mul(axe.z.clamp()).mul(this.F).mul(oneMinus(ciel)).div(Math.PI));
  }

  indirect(builder) {
    const { m } = this, { reflectedLight, ambientOcclusion } = builder.context;
    const irr = d => pmremTexture(m.envPmrem, versMonde(d), float(1)).mul(materialEnvIntensity).mul(Math.PI);
    // la cornée concentre aussi le ciel vers le bord opposé de l'iris
    const E = irr(normalize(vec3(this.q.xy.mul(-0.20), 1))).toVar();
    const fond = this.albedo.mul(this.relief.mul(0.4).add(0.6)).mul(E).mul(this.ombreN);
    reflectedLight.indirectDiffuse.addAssign(fond.mul(this.travers).add(this.voile.mul(E).mul(this.opacite)).mul(min(this.ao, ambientOcclusion)).mul(oneMinus(this.F)).div(Math.PI)); // l'occlusion en espace écran voit elle aussi les paupières : la plus forte des deux, non leur produit
    // ciel net : ce miroir bombé rapetisse tant le décor que le niveau de détail doit suivre l'angle balayé par un pixel ; de près comme de loin, le reflet reste alors piqué
    // sans scintiller. La membrane, moins polie que la cornée, ne renvoie qu'un ciel flou
    const Rw = versMonde(this.Rl).toVar(), mat = this.memb.mul(0.12).add(smoothstep(2.0, 3.4, length(positionLocal.xy)).mul(0.055)), doux = pmremTexture(m.envPmrem, Rw, sqrt(this.empreinteR.mul(1.5).add(mat)).clamp(0, 1));
    const net = m.panorama && texture(m.panorama, equirectUV(Rw)).level(log2(this.empreinteR.mul(m.panorama.image.width / (4 * Math.PI))).max(0)).rgb;
    const ciel = net ? mix(min(net, vec3(24)), doux, smoothstep(0.012, 0.05, mat)) : doux;
    const tete = this.autour.mul(E).div(Math.PI).mul(0.8);
    const libre = this.libre.x.mul(this.libre.y);
    reflectedLight.indirectSpecular.addAssign(mix(tete, ciel.mul(materialEnvIntensity), libre).mul(this.F));
  }
}
const step01 = x => smoothstep(0.0, 0.02, x);

class MateriauOeil extends THREE.NodeMaterial {
  constructor() { super(); this.lights = true; this.name = 'Œil'; }
  setupLightingModel() { return new ModeleOeil(this); }
}

// ── Peau des paupières ───────────────────────────────────────────────────────
/**
 * Le dessin de la peau est attaché à sa position au repos : il s'étire avec elle.
 * @param vNormale normale locale de la pose courante  @param vInfo (jour dans les creux, tension de la peau)
 */
function materiauPaupiere(R, vNormale, vInfo) {
  const m = new MateriauChair(); m.name = 'Paupières';
  const s = attribute('coupe', 'float'), p = attribute('tissu', 'vec2'), dome = attribute('dome', 'float'), t = attribute('uv', 'vec2').x.mul(2 * Math.PI);
  const px = max(length(fwidth(p)), 1e-4).toVar('empreintePaupiere'), net = f => smoothstep(0.75, 0.2, px.mul(f));
  const haut = sin(t).toVar(), avant = cos(t).toVar(), tendu = vInfo.y.clamp().toVar('tensionPaupiere');
  const bord = smoothstep(S_BORD + 0.06, S_BORD - 0.10, s).toVar('surBord'), anneau = smoothstep(1.09, 1.0, s).toVar('surAnneau');
  const surPli = smoothstep(1.10, 1.22, s).mul(smoothstep(2.0, 1.6, s)).mul(oneMinus(tendu)).toVar('surPli');
  const pliNet = smoothstep(0.35, 0.8, cos(t.sub(0.75))).toVar('pliNet'), dehors = smoothstep(1.12, 1.5, s).toVar('horsAnneau');
  // le pli ne fait pas le tour de l'œil comme un joint : en haut et à l'arrière, il n'est plus qu'un creux noir sous les petites plumes qui le couvrent ; en bas, une fronce olivâtre à l'ombre des papilles
  const plisse = oneMinus(tendu).toVar('plisse'), couvert = smoothstep(0.42, 0.74, cos(t.sub(2.45))).mul(smoothstep(1.0, 1.12, s)).mul(plisse).toVar('pliCouvert'), sR = mix(float(2.12), 1.52, smoothstep(4.9, 6.2, t)), releve = smoothstep(4.75, 5.3, t).mul(smoothstep(6.2, 5.75, t)).mul(exp(s.sub(sR).div(0.30).pow2().negate())).mul(plisse).toVar('repliPale'), fronceBas = smoothstep(0.25, 0.75, cos(t.sub(4.95))).mul(smoothstep(1.02, 1.12, s)).mul(smoothstep(sR.add(0.05), sR.sub(0.35), s)).mul(plisse).toVar('fronceDuBas');
  // semis de perles cornées, à deux tailles : la peau est granuleuse comme une craie, l'anneau comme un velours
  const w = p.add(grain(vec3(p.mul(2.1), 3)).yz.mul(0.030)).add(grain(vec3(p.mul(6.5), 9)).yz.mul(0.010)).toVar(), a = semis(w.mul(5.6)).toVar(), b = semis(vec2(w.x.mul(0.82).sub(w.y.mul(0.57)), w.x.mul(0.57).add(w.y.mul(0.82))).mul(11.5)).toVar();
  const ici = smoothstep(0.42, 0.85, a.z).mul(smoothstep(-0.35, 0.25, grain(vec3(p.mul(0.9), 21)).x)).mul(net(5.6)).toVar(), partout = b.z.mul(0.8).add(0.2).mul(smoothstep(-0.55, 0.45, grain(vec3(p.mul(1.5), 27)).x).mul(0.85).add(0.15)).mul(net(11.5)).toVar();
  const ga = bossage(vec3(a.xy, 0), a.z.mul(0.30).add(0.28), 0.05, 5.6, ici).toVar(), gb = bossage(vec3(b.x.mul(0.82).add(b.y.mul(0.57)), b.y.mul(0.82).sub(b.x.mul(0.57)), 0), 0.50, 0.08, 11.5, partout).toVar();
  const loin = length(p).toVar();
  // la peau file sous les plumules (même lisière que dans semerPlumules), qui ne projettent pas d'ombre : elle s'éteint, ses perles avec elle, et prend leur gris, dont l'ombre est faite
  const dessous = smoothstep(0.0, 0.8, loin.sub(5.35).sub(avant.mul(0.40)).sub(max(haut.negate(), 0).mul(0.55))).toVar('sousPlumules');
  const blanc = ga.x.mul(dehors).add(gb.x.mul(0.45)).mul(oneMinus(dessous)).mul(oneMinus(fronceBas)).toVar();
  // partout, une poudre cornée pâle, sans forme régulière ; elle est si fine que de loin il n'en reste que la clarté moyenne. Et chaque papille est bosselée, non lisse comme un galet
  // Sur l'anneau, que l'ouverture de l'œil étire beaucoup, ce grain se compte le long du bord et en travers : il y garde partout la même taille
  const surLeBord = s.lessThan(S_ANNEAU), radial = vec2(avant, haut).toVar(), long = vec2(haut.negate(), avant).toVar();
  const poussiere = (f, k) => {
    const g = grain(select(surLeBord, vec3(radial.mul(4.3), s).mul(f).add(vec3(0, 0, k)), vec3(w.mul(f), k))).mul(net(f)).toVar();
    return vec3(g.x, select(surLeBord, radial.mul(g.w).add(long.mul(dot(g.yz, long))), g.yz).mul(f)).toVar();
  };
  const p1 = poussiere(10, 41), p2 = poussiere(22, 47), lobes = poussiere(3.6, 33).mul(anneau).toVar(), givre = mix(float(0.30), smoothstep(-0.28, 0.80, p1.x.add(p2.x)), net(10)).toVar();
  // fronces fines, dans le sens de l'ouverture ; elles s'effacent quand la paupière se tend, et d'autres rides naissent, parallèles à la fente. Celles-ci règnent toujours
  // sur la peau repliée, que la fermeture amène au centre de l'œil : des fronces en cercle s'y resserreraient en étoile
  const l = length(p.mul(vec2(1, 1.15))).toVar(), dl = vec2(p.x, p.y.mul(1.3225)).div(l).toVar(), u = normalize(p).toVar();
  const fronce = (fl, fa, h) => { const n = grain(vec3(l.mul(fl), u.mul(fa))).toVar(), t = n.zw.mul(fa).toVar(); return vec3(n.x, dl.mul(n.y.mul(fl)).add(t.sub(u.mul(dot(u, t))).div(loin))).mul(h); };
  const ride = grain(vec3(p.x.mul(1.6), p.y.mul(6).sub(p.x.mul(p.x).mul(0.5)), 11)).toVar();
  const plis = mix(fronce(6.5, 3.4, 0.026).add(fronce(1.6, 15, 0.014)), vec3(ride.x, ride.y.mul(1.6).sub(ride.z.mul(p.x)), ride.z.mul(6)).mul(0.030), max(tendu, smoothstep(3.8, 2.6, loin))).mul(dehors.add(tendu)).mul(net(6))
    .add(fronce(1.1, 21, 0.050).mul(smoothstep(1.08, 1.18, s).mul(smoothstep(1.9, 1.5, s)).mul(oneMinus(tendu)).mul(oneMinus(fronceBas.mul(0.85)))).mul(net(5))); // le bourrelet du pli est crénelé en travers, jamais lisse comme un jonc
  const g = ga.yz.mul(mix(float(0.010), 0.032, dehors)).add(gb.yz.mul(mix(float(0.005), 0.011, dehors))).add(p1.yz.mul(0.0055)).add(p2.yz.mul(0.002)).add(lobes.yz.mul(0.034)).add(plis.yz).mul(R.reliefPeau).mul(oneMinus(bord)).toVar();
  const n = normalize(vNormale).toVar();
  const nv = m.normalNode = transformNormalToView(normalize(n.sub(vec3(g, 0).sub(n.mul(dot(n.xy, g)))))).toVar('normalePaupiere');
  const creux = vInfo.x.clamp().toVar('creuxPaupiere'), taches = fractale(vec3(p.mul(0.8), 7)).toVar(), marbre = grain(vec3(p.mul(4.2), 15)).x.mul(net(4)).toVar();
  m.colorNode = Fn(() => {
    // papilles ardoise, un peu violacées, mates et givrées de pâle ; le bourrelet du bas est un velours de même ton
    const col = mix(vec3(0.022, 0.020, 0.022), vec3(0.051, 0.049, 0.055), smoothstep(0.1, 0.9, dome)).toVar();
    col.assign(mix(col, vec3(0.045, 0.041, 0.045), smoothstep(-0.45, -0.85, haut).mul(smoothstep(0.5, 0, avant))));
    col.mulAssign(avant.mul(0.16).add(lobes.x.mul(0.45)).add(1));
    col.assign(mix(col, vec3(0.268, 0.267, 0.276), givre.mul(smoothstep(0.1, 0.7, dome)).mul(0.31)));
    // peau nue : grise, un peu olivâtre
    const nue = mix(vec3(0.119, 0.127, 0.121), vec3(0.088, 0.091, 0.093), smoothstep(2.2, 3.4, s)).toVar();
    nue.assign(mix(nue, vec3(0.150, 0.150, 0.166), tendu.mul(smoothstep(1.9, 1.4, s)))); // paupière tendue, bleutée
    col.assign(mix(col, nue, oneMinus(anneau)));
    // pli : gris-vert pâle vers l'avant et le haut, son versant interne est moutarde
    const ivoire = mix(vec3(0.170, 0.181, 0.172), vec3(0.296, 0.322, 0.306), pliNet).toVar();
    ivoire.assign(mix(ivoire, vec3(0.176, 0.173, 0.178), smoothstep(0.0, 0.55, taches).mul(0.55))); // par places, le pli reste gris mauve
    ivoire.assign(mix(ivoire, vec3(0.234, 0.202, 0.108), smoothstep(1.40, 1.20, s).mul(pliNet.mul(0.75).add(0.2))));
    col.assign(mix(col, ivoire, surPli.mul(mix(float(0.45), 1, pliNet))));
    col.assign(mix(col, vec3(0.055, 0.040, 0.027), smoothstep(1.0, 1.08, s).mul(smoothstep(1.26, 1.14, s)).mul(plisse).mul(oneMinus(pliNet.mul(0.6))))); // il touche aux papilles, sur une ligne brune
    col.assign(mix(col, vec3(0.055, 0.058, 0.045), fronceBas.mul(0.9))); col.assign(mix(col, ivoire.mul(0.85), releve.mul(0.8)));
    col.mulAssign(taches.mul(0.34).add(1)); col.mulAssign(mix(vec3(1), vec3(1.10, 0.97, 1.06), marbre).mul(marbre.mul(0.30).add(1))); // marbrures violacées
    col.assign(mix(col, vec3(0.50, 0.495, 0.475), blanc.mul(dehors).mul(mix(float(0.40), 0.55, pliNet))));
    col.mulAssign(mix(float(1), givre.mul(0.75).add(0.82), dehors)); col.assign(mix(col, vec3(0.009, 0.008, 0.009), couvert));
    col.assign(mix(col, vec3(0.040, 0.030, 0.029), bord)); // bord libre lisse, brun sombre
    col.mulAssign(mix(bord.mul(0.33).add(0.42), 1, creux)); col.assign(mix(col, vec3(0.026, 0.028, 0.033), dessous));
    return col;
  })();
  m.aoNode = creux.mul(couvert.mul(0.6).oneMinus());
  m.contextNode = context({ shadow: null }); // en espace écran, chaque brin de plumule porterait sur la peau un tiret noir
  const lisse = smoothstep(0.10, 0.02, s); // l'arête qui touche le globe, plus fine qu'un pixel, ne doit pas étinceler
  m.roughnessNode = adoucir(mix(mix(float(0.52), 0.40, bord).sub(blanc.mul(0.10)).add(dehors.mul(0.08)), 0.8, lisse), nv);
  m.specularIntensityNode = lisse.oneMinus().mul(0.8).mul(couvert.mul(0.9).oneMinus()).mul(bord.mul(0.5).oneMinus());
  m.diffusionNode = vec3(0.34, 0.24, 0.22);
  // la carte d'ombre est plus grosse que ces reliefs ; et là où la peau file sous les plumes, elle s'éclaire comme leur nappe
  m.receivedShadowPositionNode = Fn((_, builder) => positionWorld.add(normalWorldGeometry.mul(0.0035)).add(versSoleil(builder).mul(smoothstep(1.7, 2.6, s).mul(0.020))))();
  return m;
}

function maillageGlobe(NR = 56, NT = 112) {
  const pos = [], nor = [], idx = [], rMax = 5.7;
  for (let i = 0; i <= NR; i++) {
    const r = rMax * (i / NR) ** 0.92, z = profilGlobe(r), e = 1e-3, p = i ? (profilGlobe(r + e) - profilGlobe(r - e)) / (2 * e) : 0, l = Math.hypot(p, 1);
    for (let j = 0; j <= NT; j++) { const t = j / NT * 2 * Math.PI, c = Math.cos(t), s = Math.sin(t); pos.push(r * c, r * s, z); nor.push(-p * c / l, -p * s / l, 1 / l); }
  }
  for (let i = 0; i < NR; i++) for (let j = 0; j < NT; j++) { const a = i * (NT + 1) + j, b = a + NT + 1; idx.push(a, b, b + 1, a, b + 1, a + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setIndex(idx);
  return g;
}

/** Fond de l'orbite, sous le globe et la peau : on ne le voit jamais, mais il arrête le soleil, qui sinon traverserait la tête par l'œil et irait éclairer l'autre joue. */
function fondOrbite(NR = 7, NT = 32) {
  const { hauteur } = peauOeil(), pos = [], idx = [];
  for (let i = 0; i <= NR; i++) for (let j = 0; j < NT; j++) {
    const r = 8.6 * i / NR, t = j / NT * 2 * Math.PI, x = r * Math.cos(t), y = r * Math.sin(t); pos.push(x, y, Math.min(hauteur(x, y), r < 5.4 ? hauteurGlobe(x, y) : 9) - 1.1);
    if (i < NR) { const a = i * NT + j, b = i * NT + (j + 1) % NT; idx.push(a, a + NT, b, b, a + NT, b + NT); }
  }
  return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)).setIndex(idx);
}

/**
 * Les deux yeux, prêts à suivre l'os de la tête.
 * @returns {{ groupe: THREE.Group, yeux: {D:object,G:object}, reglages: object }}
 */
export function creerYeux({ env, panorama = null }) {
  const R = reglagesOeil(), forme = modelerPaupieres(), groupe = new THREE.Group(); groupe.name = 'Yeux';

  // ── matériau du globe ──
  const marges = new THREE.Data3DTexture(forme.marge, forme.NM, forme.NM, N_POSES);
  marges.type = THREE.HalfFloatType; marges.format = THREE.RGBAFormat; marges.minFilter = marges.magFilter = THREE.LinearFilter; marges.unpackAlignment = 1; marges.name = 'Ouverture des paupières'; marges.needsUpdate = true;
  const m = new MateriauOeil();
  Object.assign(m, { R, marges, caustique: tableCaustique(), iris: tisserIris(), envPmrem: env, panorama });
  m.posOmbre = property('vec3', 'positionOmbreOeil');
  m.receivedShadowPositionNode = m.posOmbre;
  m.contextNode = context({ shadow: null }); // les ombres de contact en espace écran se poseraient sur la cornée ; or le soleil la traverse, et l'ombre des paupières est déjà calculée sur l'iris
  m.versPalpebral = uniform(optiqueVersPalpebral); m.dePalpebral = uniform(optiqueVersPalpebral.clone().invert());
  m.fermeture = parObjet('fermeture'); m.nictitante = parObjet('nictitante'); m.pupille = parObjet('pupille', OPTIQUE.rPupille); m.graine = parObjet('graine');
  m.regard = uniform(new THREE.Vector2()).onObjectUpdate(({ object }, self) => { self.value.copy(object.userData.regard); });
  // normale exacte de la sphère cornéenne : les reflets n'ont pas de facettes
  const rl = length(positionLocal.xy), O = OPTIQUE;
  m.normaleLocale = normalize(mix(vec3(positionLocal.xy.div(O.rCornee), sqrt(max(rl.div(O.rCornee).pow2().oneMinus(), 0.02))), normalLocal, smoothstep(O.rLimbe - 0.22, O.rLimbe - 0.08, rl)));
  m.normalNode = transformNormalToView(m.normaleLocale);

  // ── paupières : poses clés dans un tampon, interpolées par sommet ──
  const gp = new THREE.BufferGeometry(), nb = forme.nb, repos = new Float32Array(nb * 3), nrep = new Float32Array(nb * 3);
  for (let i = 0; i < nb; i++) for (let k = 0; k < 3; k++) { repos[i * 3 + k] = forme.pos[i * 4 + k]; nrep[i * 3 + k] = forme.nor[i * 4 + k]; }
  gp.setAttribute('position', new THREE.BufferAttribute(repos, 3)); gp.setAttribute('normal', new THREE.BufferAttribute(nrep, 3));
  gp.setAttribute('uv', new THREE.BufferAttribute(forme.uv, 2)); gp.setAttribute('coupe', new THREE.BufferAttribute(forme.coupe, 1));
  gp.setAttribute('dome', new THREE.BufferAttribute(forme.dome, 1)); gp.setAttribute('tissu', new THREE.BufferAttribute(forme.tissu, 2));
  gp.setIndex(new THREE.BufferAttribute(forme.index, 1));
  const nPoses = nb * N_POSES;
  const tPos = storage(new THREE.StorageBufferAttribute(forme.pos, 4), 'vec4', nPoses).toReadOnly().setName('paupieresPosition');
  const tNor = storage(new THREE.StorageBufferAttribute(forme.nor, 4), 'vec4', nPoses).toReadOnly().setName('paupieresNormale');
  const etat = parObjet('fermeture'), etatPrec = parObjet('fermeturePrec');
  const lire = (t, c) => { const x = c.clamp(0, 1).mul(N_POSES - 1), i = int(min(x.floor(), N_POSES - 2)).toVar(), o = int(vertexIndex).add(i.mul(nb)).toVar(); return mix(t.element(o), t.element(o.add(nb)), x.sub(float(i))); };
  const vNormale = varyingProperty('vec3', 'vNormalePaupiere'), vInfo = varyingProperty('vec2', 'vInfoPaupiere');
  const mp = materiauPaupiere(R, vNormale, vInfo);
  mp.positionNode = Fn((_, builder) => {
    const a = lire(tPos, etat).toVar(), b = lire(tNor, etat).toVar();
    normalLocal.assign(normalize(b.xyz));
    vNormale.assign(normalLocal);
    vInfo.assign(vec2(a.w, b.w));
    if (builder.needsPreviousData()) positionPrevious.assign(lire(tPos, etatPrec).xyz);
    return a.xyz;
  })();

  const geoGlobe = maillageGlobe(), geoFond = fondOrbite(), noir = new THREE.MeshBasicNodeMaterial({ color: 0x000000, side: THREE.DoubleSide }), yeux = {};
  noir.name = 'Orbite';
  for (const [cote, sg, graine] of [['D', 1, 1.7], ['G', -1, 5.3]]) {
    const oeil = new THREE.Group(); oeil.name = `Œil ${cote}`; oeil.scale.z = sg; oeil.updateMatrix(); oeil.matrixAutoUpdate = false;
    const etatOeil = { fermeture: 0, fermeturePrec: 0, nictitante: 0, pupille: OPTIQUE.rPupille, regard: new THREE.Vector2(REGARD_REPOS.x, REGARD_REPOS.y), graine };
    const globe = new THREE.Mesh(geoGlobe, m); globe.name = `Globe ${cote}`; globe.matrixAutoUpdate = false; globe.matrix.copy(REPERES.optique);
    const peau = new THREE.Mesh(gp, mp); peau.name = `Paupières ${cote}`; peau.matrixAutoUpdate = false; peau.matrix.copy(REPERES.palpebral);
    globe.userData = peau.userData = etatOeil;
    globe.receiveShadow = peau.receiveShadow = peau.castShadow = true; // le globe ne projette rien : il s'ombrerait lui-même
    globe.frustumCulled = peau.frustumCulled = false;
    const fond = new THREE.Mesh(geoFond, noir); fond.name = `Orbite ${cote}`; fond.matrixAutoUpdate = false; fond.matrix.copy(REPERES.palpebral); fond.castShadow = true;
    oeil.add(globe, peau, fond); groupe.add(oeil);
    yeux[cote] = etatOeil;
  }
  return { groupe, yeux, reglages: R };
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattes : tarses, pieds anisodactyles, écailles et griffes.
//
// 1. La forme lisse est un champ implicite (tubes à section variable, coussinets,
//    palmures, fourreau des griffes) fondu en une seule peau continue, puis maillé et
//    subdivisé. Ce qui est plus fin que le treillis (plis entre coussinets, gouttière
//    des tendons) est creusé ensuite, sur le maillage fin.
// 2. Les écailles sont des germes posés sur cette peau : scutelles imposées sur le
//    devant du tarse et le dessus des doigts, petites écailles semées puis relaxées
//    partout ailleurs. Leurs cellules (Voronoï à métrique propre à chaque germe)
//    donnent d'elles-mêmes les réseaux irréguliers que l'on voit sur l'animal.
// 3. Les scutelles se chevauchent comme des tuiles : le bord aval, libre, tombe à pic
//    sur la suivante ; le bord amont s'enfonce en pente douce sous la précédente.
//    Ce relief est évalué deux fois avec la même fonction : au sommet, pour déplacer
//    vraiment le maillage, et au pixel, pour que les bords restent nets à quelques
//    centimètres. Chaque sommet porte la liste de ses germes voisins ; ceux qui bordent
//    une scutelle glissent sur la crête de son bord libre ou à son pied.
// 4. La couleur suit une épaisseur de kératine : mince, elle laisse affleurer le sang ;
//    sèche, au bord des plaques, elle s'effrite en poudre blanche. Au bout des doigts,
//    la peau déborde sur la griffe en une pellicule effrangée ; au-dessus de la cheville,
//    elle se couvre d'un duvet, que l'on devine entre les plumes.
// 5. La peau est translucide : la lumière y diffuse, surtout le rouge, qui déborde du
//    terminateur et des ombres. L'épaisseur franchie se lit dans la carte d'ombre : à
//    contre-jour, seul s'allume ce qui est mince. Sous l'éclat net du soleil, ses reflets
//    ne sont qu'un lustre : ses rides les brouillent, et le torse lui cache le ciel.
//
// Unités de construction : le millimètre. Le repère « canonique » d'un pied a son
// origine au sol sous l'articulation : x vers l'avant, y vers le haut, w vers
// l'intérieur (l'autre patte). Les deux pieds y sont identiques.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, attribute, varying, uniform, property, storage, context, vec2, vec3, vec4, mat4, ivec2, float, uint,
  mix, smoothstep, step, max, min, dot, cross, normalize, length, sin, exp, log, pow, sqrt, fract, select, fwidth,
  positionGeometry, normalGeometry, tangentGeometry, normalViewGeometry, tangentView, normalView, positionWorld, normalWorldGeometry, reflectVector,
  mx_noise_float, mx_noise_vec3, diffuseContribution, roughness, textureLoad, vogelDiskSample, interleavedGradientNoise, screenCoordinate, PCFShadowFilter,
} from 'three/tsl';
import { MM } from './anatomie.js';
import { clamp as borner, lerp, lissage, spline } from './surface.js';
import { OS, REPOS, DOIGTS, LONGUEURS_DOIGTS, ANGLES_DOIGTS } from './squelette.js';

/**
 * Rapport entre les longueurs relevées sur la photo de profil et LONGUEURS_DOIGTS : la griffe
 * du doigt médian y touche le sol à u = 513, celle du doigt interne à u = 478.
 */
const ALLONGE = { 2: 1.22, 3: 1.24, 4: 1.20, 1: 1.10 };

const alea = graine => {
  let a = graine >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const croix = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normer = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cloche = (x, s) => Math.exp(-((x / s) ** 2));
/** Direction de l'avant, redressée perpendiculairement à l'axe e. */
const devant = e => normer([1 - e[0] * e[0], -e[0] * e[1], -e[0] * e[2]]);

// ─────────────────────────────────────────────────────────────────────────────
// 1. Forme lisse
// ─────────────────────────────────────────────────────────────────────────────

const N_TAB = 128, N_PAR = 6;
/**
 * Tube droit à section variable. `profil(s)` renvoie [cu, cv, haut, bas, côté, pince] : centre et demi-axes
 * de la section (mm), puis resserrement du dessus (0 : ovale ; 0,4 : nettement plus étroit que le dessous).
 * Les extrémités se ferment en calotte de longueur `bout`.
 */
function creerTube({ o, es, eu, s0, s1, bout, profil }) {
  const ev = croix(es, eu), t = new Float64Array((N_TAB + 2) * N_PAR), k = N_TAB / (s1 - s0);
  for (let i = 0; i <= N_TAB + 1; i++) t.set(profil(lerp(s0, s1, Math.min(1, i / N_TAB))), i * N_PAR);
  const tube = {
    profil, s: 0, u: 0, v: 0,
    /** Distance approchée à la surface du tube ; laisse l'abscisse et la position dans la section dans s, u, v. */
    distance(x, y, w) {
      const qx = x - o[0], qy = y - o[1], qw = w - o[2];
      const s = qx * es[0] + qy * es[1] + qw * es[2], sc = s < s0 ? s0 : s > s1 ? s1 : s, ds = (s - sc) / bout;
      const f = (sc - s0) * k, i = f | 0, g = f - i, a = i * N_PAR, b = a + N_PAR;
      const du = qx * eu[0] + qy * eu[1] + qw * eu[2] - (t[a] + (t[b] - t[a]) * g);
      const dv = qx * ev[0] + qy * ev[1] + qw * ev[2] - (t[a + 1] + (t[b + 1] - t[a + 1]) * g);
      const j = du > 0 ? 2 : 3, ru = t[a + j] + (t[b + j] - t[a + j]) * g, u = du / ru;
      let rv = t[a + 4] + (t[b + 4] - t[a + 4]) * g;
      if (u > 0) rv *= 1 - (t[a + 5] + (t[b + 5] - t[a + 5]) * g) * Math.min(1, u * u);
      const v = dv / rv;
      tube.s = s; tube.u = u; tube.v = v;
      const n = Math.sqrt(u * u + v * v + ds * ds), r = Math.sqrt(du * du + dv * dv + ds * ds * bout * bout);
      return n < 1e-4 ? -Math.min(ru, rv) : r - r / n;
    },
    /** Point de la surface du tube seul, à l'angle φ (0 = dessus) de la section s. */
    point(s, phi) {
      const [cu, cv, haut, bas, cote, pince] = profil(borner(s, s0, s1)), c = Math.cos(phi);
      const u = cu + c * (c > 0 ? haut : bas), v = cv + Math.sin(phi) * cote * (c > 0 ? 1 - pince * c * c : 1);
      return [0, 1, 2].map(d => o[d] + es[d] * s + eu[d] * u + ev[d] * v);
    },
  };
  return tube;
}
const ellipsoide = (c, r) => (x, y, w) => {
  const a = (x - c[0]) / r[0], b = (y - c[1]) / r[1], d = (w - c[2]) / r[2], n = Math.sqrt(a * a + b * b + d * d);
  return n < 1e-4 ? -Math.min(...r) : Math.hypot(x - c[0], y - c[1], w - c[2]) * (1 - 1 / n);
};
/** Minimum adouci sur un rayon k. */
const fondre = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };

// Doigts, en mm, selon l'abscisse relative (0 : base, 1 : bout du coussinet terminal). `dos` : hauteur du dessus ;
// `cote` : demi-largeur ; `plis` : [abscisse, force] des plis de flexion qui séparent les coussinets ; `serpente` : écart
// latéral, car un doigt n'est jamais droit ; `griffe` : hauteur du dos, rayon de l'arc, épaisseur et largeur à la racine ;
// `scutelles` : nombre, abscisse de la première (mm) ; `soleRacine` : hauteur de la sole à la racine du pouce.
const FORMES = {
  3: {
    dos: [[-0.12, 0, 0.12, 0.24, 0.42, 0.62, 0.80, 0.92, 1], [9.2, 8.5, 7.0, 5.75, 4.85, 4.5, 4.3, 4.05, 3.7]], cote: [[-0.1, 0, 0.25, 0.5, 0.8, 1], [2.9, 2.6, 2.3, 2.15, 2.1, 1.95]],
    plis: [[0.15, 0.6], [0.30, 1], [0.46, 0.6], [0.62, 1], [0.79, 0.9]], serpente: 0.50, griffe: { sommet: 4.3, rayon: 7.2, haut: 2.35, large: 1.85 }, scutelles: [15, 3.4],
  },
  2: {
    dos: [[-0.2, 0, 0.2, 0.4, 0.65, 0.78, 0.90, 1], [7.8, 6.8, 5.3, 4.5, 4.15, 4.05, 3.85, 3.4]], cote: [[-0.2, 0, 0.3, 0.6, 0.85, 1], [2.5, 2.25, 2.02, 1.93, 1.9, 1.75]],
    plis: [[0.20, 0.6], [0.45, 1], [0.70, 0.9]], serpente: -0.60, griffe: { sommet: 4.0, rayon: 6.0, haut: 2.15, large: 1.7 }, scutelles: [11, 2.7],
  },
  4: {
    dos: [[-0.2, 0, 0.2, 0.4, 0.65, 0.78, 0.90, 1], [7.6, 6.6, 5.1, 4.35, 4.0, 3.9, 3.7, 3.3]], cote: [[-0.2, 0, 0.3, 0.6, 0.85, 1], [2.4, 2.15, 1.95, 1.86, 1.84, 1.7]],
    plis: [[0.17, 0.6], [0.36, 1], [0.55, 0.7], [0.75, 0.9]], serpente: 0.70, griffe: { sommet: 3.9, rayon: 5.9, haut: 2.05, large: 1.6 }, scutelles: [13, 2.7],
  },
  1: {
    dos: [[-0.3, 0, 0.3, 0.6, 0.76, 0.88, 1], [8.0, 7.3, 5.8, 4.75, 4.45, 4.2, 3.6]], cote: [[-0.3, 0, 0.4, 0.8, 1], [2.3, 2.05, 1.85, 1.97, 1.8]],
    plis: [[0.28, 0.7], [0.60, 1]], serpente: 0.3, griffe: { sommet: 4.2, rayon: 4.9, haut: 2.15, large: 1.65 }, scutelles: [7, 2.3], soleRacine: 2.6,
  },
};
const CONTACT = 0.45; // enfoncement virtuel des coussinets avant écrasement au sol (mm)

// Section d'une griffe, du dos au dessous : arête étroite, flancs bombés, dessous plat et légèrement creusé. [demi-largeur, hauteur]
const SECTION_GRIFFE = [[0, 1], [0.34, 0.93], [0.68, 0.74], [0.93, 0.48], [1, 0.25], [0.88, 0.06], [0.5, 0.05], [0, 0.12]];
const [largeurGriffe, hauteurGriffe] = [0, 1].map(d => spline(SECTION_GRIFFE.map((_, i) => i / (SECTION_GRIFFE.length - 1)), SECTION_GRIFFE.map(p => p[d])));
const CONTOUR = Array.from({ length: 17 }, (_, i) => [largeurGriffe(i / 16), hauteurGriffe(i / 16)]); // tel qu'il est maillé

/** Anatomie d'un pied dans son repère canonique. */
function creerForme(cote) {
  const sg = cote === 'D' ? 1 : -1, p0 = REPOS.pied[cote], O = [p0.x / MM, 0, p0.z / MM];
  const versCanon = v => [v.x / MM - O[0], v.y / MM, -sg * (v.z / MM - O[2])];
  const J = versCanon(p0), A = versCanon(REPOS.cheville[cote]), K = versCanon(REPOS.genou[cote]);
  const AJ = [J[0] - A[0], J[1] - A[1], J[2] - A[2]], S = Math.hypot(...AJ), et = normer(AJ);

  // Tarse : comprimé latéralement, évasé vers les doigts ; ses tendons forment un bourrelet à l'arrière
  const decal = spline([0, 0.12, 0.3, 0.48, 0.66, 0.84, 1], cote === 'D' ? [0.4, 1.0, 1.05, 1.3, 1.7, 2.0, 2.1] : [0.2, 0.7, 0.75, 0.85, 1.15, 1.6, 1.9]);
  const prof = spline([-0.05, 0.12, 0.3, 0.48, 0.66, 0.84, 1], [3.85, 3.72, 3.6, 3.3, 3.15, 3.5, 4.0]);
  const larg = spline([-0.05, 0.12, 0.3, 0.5, 0.68, 0.84, 1], [3.0, 2.82, 2.6, 2.42, 2.42, 2.8, 3.4]);
  const tarse = creerTube({ o: A, es: et, eu: devant(et), s0: 0, s1: S - 1, bout: 3, profil: s => [decal(s / S), 0, prof(s / S), prof(s / S), larg(s / S), 0.05] });
  // Tibia : il monte dans l'axe des culottes, sous la racine de leurs plumes ; vêtu de duvet, il bouche les jours qu'elles laissent
  const AK = normer([K[0] - 3 - A[0], K[1] + 10 - A[1], K[2] + 10 - A[2]]), gros = spline([0, 3, 6, 9], [3.40, 3.80, 4.05, 4.40]);
  const tibia = creerTube({ o: A, es: AK, eu: devant(AK), s0: 0, s1: 9, bout: 2.2, profil: s => [0, 0, gros(s) * 1.05, gros(s) * 1.05, gros(s) * 0.92, 0] });
  const cheville = ellipsoide([A[0] - 0.2, A[1] - 0.7, A[2]], [3.7, 3.8, 3.0]);
  const talon = ellipsoide([A[0] - 1.6, A[1] - 0.2, A[2]], [2.2, 3.0, 2.1]);
  const paume = ellipsoide([0.9, 3.6, 0], [5.6, 3.95, 4.3]);

  const doigts = ['2', '3', '4', '1'].map(d => {
    const f = FORMES[d], a = THREE.MathUtils.degToRad(ANGLES_DOIGTS[d]), dir = [Math.cos(a), 0, Math.sin(a)];
    const o = versCanon(DOIGTS[cote][d].base), L = LONGUEURS_DOIGTS[d] * ALLONGE[d], g = f.griffe;
    // La griffe est un arc : dos à la hauteur `sommet`, pointe au sol à la longueur totale L.
    const debut = -0.5, fin = Math.acos(1 - (g.sommet - 0.15) / g.rayon), sSommet = L - g.rayon * Math.sin(fin);
    const sortie = sSommet + g.rayon * Math.sin(debut) + 0.5, Lf = sortie + 1.5; // la chair s'arrête en biseau et dépasse sous la corne
    const dos = spline(...f.dos), cotes = spline(...f.cote), plis = f.plis.map(([x, p]) => [x * Lf, p]);
    /** 1 au milieu d'un coussinet, 0 au fond d'un pli profond. */
    const coussin = s => 1 - plis.reduce((m, [c, p]) => Math.max(m, p * cloche(s - c, 1.05)), 0);
    const profil = s => {
      const x = s / Lf, b = coussin(s), bout = lissage(0.84, 0.99, x);
      const sol = lerp(0.20, -CONTACT, b) + (f.soleRacine ?? 0) * lissage(0.55, -0.1, x); // la racine du pouce ne touche pas le sol
      const h = dos(x) + 0.10 * b, c = sol + (h - sol) * lerp(0.43, 0.30, bout), lat = f.serpente * Math.sin(Math.PI * borner(x)) * (1 + 0.6 * Math.cos(3 * x));
      return [c - 4.5, lat, h - c, c - sol, cotes(x) * (0.89 + 0.17 * b), lerp(0.10, 0.42, bout)];
    };
    const base = [o[0], 4.5, o[2]], tube = creerTube({ o: base, es: dir, eu: [0, 1, 0], s0: -3, s1: sortie, bout: 1.7, profil });
    /** Épaisseur et demi-largeur de la corne à l'angle te : presque constantes, puis une pointe courte et mousse. Elle s'amincit aussi dans la chair. */
    const section = te => {
      const k = (te - debut) / (fin - debut), t = borner(k), racine = lissage(-0.24, 0.02, k);
      return [lerp(0.42, g.haut, Math.pow(1 - Math.pow(t, 2.4), 0.7)) * lerp(0.6, 1, racine), lerp(0.34, g.large, Math.pow(1 - Math.pow(t, 2.2), 0.62)) / 2 * lerp(0.8, 1, racine)];
    };
    const latGriffe = profil(sortie)[1];
    let angle = 0, sous = 0;
    const dehors = [0, 0, 0];
    /**
     * Distance à la corne (mm), négative dedans ; au-delà de ses bouts, 9. Laisse dans `angle` la position le long de l'arc, dans `sous`
     * celle dans son épaisseur (−1 : dos, 1 : dessous), dans `dehors` la direction qui s'éloigne de la corne.
     */
    const distGriffe = (x, y, w) => {
      const qx = x - o[0], qw = w - o[2], dx = qx * dir[0] + qw * dir[2] - sSommet, dy = y - g.sommet + g.rayon, te = angle = Math.atan2(dx, dy);
      if (te > fin + 0.1 || te < debut - 0.25) return 9; // au-delà de la corne, l'arc prolongé traverserait la sole
      const [h, l] = section(te), R = Math.hypot(dx, dy), b = qx * dir[2] - qw * dir[0] - latGriffe, v = Math.abs(b), u = R - g.rayon + h;
      let m = 1e9, mv = 0, mu = 0, dedans = false;
      for (let k = 1; k < CONTOUR.length; k++) {
        const v0 = CONTOUR[k - 1][0] * l, u0 = CONTOUR[k - 1][1] * h, v1 = CONTOUR[k][0] * l, u1 = CONTOUR[k][1] * h, ev = v1 - v0, eu = u1 - u0;
        const t = borner(((v - v0) * ev + (u - u0) * eu) / (ev * ev + eu * eu)), pv = v - v0 - ev * t, pu = u - u0 - eu * t, d2 = pv * pv + pu * pu;
        if (d2 < m) { m = d2; mv = pv; mu = pu; }
        if (u0 > u !== u1 > u && v < v0 + ev * (u - u0) / eu) dedans = !dedans;
      }
      const d = Math.max(1e-6, Math.sqrt(m)) * (dedans ? -1 : 1), kr = mu / d / R, kv = mv / d * Math.sign(b);
      dehors[0] = dir[0] * dx * kr + dir[2] * kv; dehors[1] = dy * kr; dehors[2] = dir[2] * dx * kr - dir[0] * kv;
      sous = 1 - 2 * u / h;
      return d;
    };
    /** Fourreau : au bout du doigt, la peau remonte sur la corne en s'amincissant, comme au bord d'un ongle ; dessous, le coussinet l'épaule plus loin. */
    const fourreau = (x, y, w) => {
      if (tube.s < sortie - 2.5) return 9;
      const d = distGriffe(x, y, w), avancee = (angle - debut) * (g.rayon - g.haut / 2) - 0.7 * borner(sous, 0, 1.5) + 0.2 * Math.sin(3.1 * y + 4.3 * w + 2 * L);
      return d - lerp(0.32, -1.1, lissage(1.3, 3.1, avancee));
    };
    return { d, f, tube, dir, base, sortie, plis, coussin, fourreau, section, latGriffe, distGriffe, dehors, pli: LONGUEURS_DOIGTS[d] * 0.42, griffe: { ...g, fin, debut, sSommet } };
  });

  // Palmures : minces voiles tendus entre les racines des doigts, au bord libre concave
  const palmures = [[0, 1, 9.3], [1, 2, 8.7]].map(([i, j, r0]) => {
    const a = THREE.MathUtils.degToRad(ANGLES_DOIGTS[doigts[i].d]), b = THREE.MathUtils.degToRad(ANGLES_DOIGTS[doigts[j].d]);
    const m = (a + b) / 2, e = Math.abs(a - b) / 2;
    return (x, y, w) => {
      const r = Math.hypot(x, w), t = Math.abs(Math.atan2(w, x) - m) / e, tb = Math.min(1, t);
      const bord = r - (r0 + 5.5 * tb * tb), ep = Math.abs(y - 2.5) - lerp(1.5, 0.5, borner((r - 5) / 4));
      return -fondre(-bord, -ep, 0.8) + Math.max(0, t - 1) * (r + 2) * e * 1.5;
    };
  });

  const champ = (x, y, w) => {
    let d = fondre(tarse.distance(x, y, w), tibia.distance(x, y, w), 2);
    d = fondre(d, cheville(x, y, w), 2.5);
    d = fondre(d, talon(x, y, w), 2);
    d = fondre(d, paume(x, y, w), 3.4);
    for (const q of doigts) d = fondre(d, q.tube.distance(x, y, w), q.d === '1' ? 2.6 : 2.0);
    for (const q of doigts) d = fondre(d, q.fourreau(x, y, w), 0.8);
    for (const q of palmures) d = fondre(d, q(x, y, w), 1.3);
    return -fondre(-d, y + 0.06, 0.55); // écrasement au sol
  };

  /** Profondeur (mm) des plis trop fins pour le treillis : gouttière entre l'os et les tendons, plis de flexion sous les doigts. */
  const plisser = (x, y, w) => {
    let e = 0;
    if (y > 5 && tarse.distance(x, y, w) < 0.8) {
      const { s, u, v } = tarse;
      e = 0.60 * cloche(u + 0.30, 0.14) * lissage(0.45, 0.85, Math.abs(v)) * lissage(1.5, 6, s) * lissage(S - 2, S - 8, s);
    }
    if (y < 5) for (const q of doigts) {
      if (q.tube.distance(x, y, w) > 0.8) continue;
      const { s, u } = q.tube, bas = lissage(0.20, -0.40, u);
      if (bas > 0) for (const [c, p] of q.plis) e = Math.max(e, 0.36 * p * bas * cloche(s - c - 0.7 * (u + 0.5), 0.42));
    }
    return e;
  };
  /** Part (0…1) dont la culotte couvre un point du tarse ; sa lisière descend au bas du talon et, devant, un peu plus loin. */
  const culotte = (x, y, w) => { tarse.distance(x, y, w); const fin = lerp(4.6, 2.4, lissage(0, 0.8, -tarse.u)); return lissage(fin + 1.4, fin - 1.4, tarse.s); };
  return { cote, sg, O, A, S, et, jambe: AK, champ, tarse, culotte, doigts, paume, plisser };
}

const _g = [0, 0, 0];
/** Gradient du champ (tétraèdre de différences) ; renvoie la valeur. */
function gradient(champ, x, y, w, e = 0.05) {
  const a = champ(x + e, y - e, w - e), b = champ(x - e, y - e, w + e), c = champ(x - e, y + e, w - e), d = champ(x + e, y + e, w + e), k = 1 / (4 * e);
  _g[0] = (a - b - c + d) * k; _g[1] = (-a - b + c + d) * k; _g[2] = (-a + b - c + d) * k;
  return (a + b + c + d) / 4;
}
function projeter(champ, p, tours = 2) {
  for (let i = 0; i < tours; i++) {
    const v = gradient(champ, p[0], p[1], p[2]), k = v / Math.max(0.2, dot3(_g, _g));
    p[0] -= _g[0] * k; p[1] -= _g[1] * k; p[2] -= _g[2] * k;
  }
  return p;
}

// ── Maillage : filets de surface sur un treillis clairsemé ───────────────────
function polygoniser(champ, min3, max3, h) {
  const n = [0, 1, 2].map(d => Math.ceil((max3[d] - min3[d]) / h / 4) * 4), [nx, ny, nz] = n;
  const ix = (i, j, k) => (k * (ny + 1) + j) * (nx + 1) + i, total = (nx + 1) * (ny + 1) * (nz + 1);
  const val = new Float32Array(total).fill(NaN), sommet = new Int32Array(total).fill(-1), actifs = [];
  const R = h * 4 * 0.87 * 1.25;
  for (let c = 0; c < nz; c += 4) for (let b = 0; b < ny; b += 4) for (let a = 0; a < nx; a += 4) {
    if (Math.abs(champ(min3[0] + (a + 2) * h, min3[1] + (b + 2) * h, min3[2] + (c + 2) * h)) > R) continue;
    actifs.push([a, b, c]);
    for (let k = c; k <= c + 4; k++) for (let j = b; j <= b + 4; j++) for (let i = a; i <= a + 4; i++) {
      const o = ix(i, j, k);
      if (val[o] !== val[o]) val[o] = champ(min3[0] + i * h, min3[1] + j * h, min3[2] + k * h);
    }
  }
  const pts = [], quads = [], dx = [1, nx + 1, (nx + 1) * (ny + 1)], v = new Float64Array(8);
  for (const [a, b, c] of actifs) for (let k = c; k < c + 4; k++) for (let j = b; j < b + 4; j++) for (let i = a; i < a + 4; i++) {
    const o = ix(i, j, k); let m = 0;
    for (let q = 0; q < 8; q++) { v[q] = val[o + (q & 1 ? dx[0] : 0) + (q & 2 ? dx[1] : 0) + (q & 4 ? dx[2] : 0)]; if (v[q] < 0) m++; }
    if (!m || m === 8) continue;
    let x = 0, y = 0, z = 0, nb = 0;
    for (let q = 0; q < 8; q++) for (let d = 1; d < 8; d <<= 1) {
      const r = q | d; if (r === q || (v[q] < 0) === (v[r] < 0)) continue;
      const t = v[q] / (v[q] - v[r]);
      x += (q & 1) + (d === 1 ? t : 0); y += ((q >> 1) & 1) + (d === 2 ? t : 0); z += ((q >> 2) & 1) + (d === 4 ? t : 0); nb++;
    }
    sommet[o] = pts.length / 3;
    pts.push(min3[0] + (i + x / nb) * h, min3[1] + (j + y / nb) * h, min3[2] + (k + z / nb) * h);
  }
  for (const [a, b, c] of actifs) for (let k = c; k < c + 4; k++) for (let j = b; j < b + 4; j++) for (let i = a; i < a + 4; i++) {
    const o = ix(i, j, k), dedans = val[o] < 0;
    for (let d = 0; d < 3; d++) { // arête du treillis traversée : un quadrilatère entre les quatre cellules voisines
      if (dedans === val[o + dx[d]] < 0) continue;
      const e = dx[(d + 1) % 3], f = dx[(d + 2) % 3];
      const q = [sommet[o], sommet[o - e], sommet[o - e - f], sommet[o - f]];
      if (q.some(s => s < 0)) continue;
      quads.push(...(dedans ? q : q.reverse()));
    }
  }
  return { X: Float64Array.from(pts), quads: Uint32Array.from(quads) };
}

/** Une passe de Catmull-Clark sur des sommets à K composantes (position et champs lisses). */
function subdiviser({ X, quads }, K) {
  const nv = X.length / K, nf = quads.length / 4, aretes = new Map(), ea = [], eb = [], ef = [], en = [];
  const coteFace = new Uint32Array(nf * 4), F = new Float64Array(nf * K);
  for (let f = 0; f < nf; f++) {
    for (let c = 0; c < 4; c++) {
      const a = quads[f * 4 + c], b = quads[f * 4 + ((c + 1) & 3)], cle = a < b ? a * 1048576 + b : b * 1048576 + a;
      let e = aretes.get(cle);
      if (e === undefined) { e = ea.length; aretes.set(cle, e); ea.push(a); eb.push(b); ef.push([]); en.push(0); }
      ef[e].push(f); coteFace[f * 4 + c] = e;
      for (let d = 0; d < K; d++) F[f * K + d] += X[a * K + d] / 4;
    }
  }
  const ne = ea.length, Y = new Float64Array((nv + ne + nf) * K), val = new Uint8Array(nv), nfv = new Uint8Array(nv);
  const Q = new Float64Array(nv * K), Rm = new Float64Array(nv * K);
  Y.set(F, (nv + ne) * K);
  for (let e = 0; e < ne; e++) {
    const a = ea[e], b = eb[e], fs = ef[e]; val[a]++; val[b]++;
    for (let d = 0; d < K; d++) {
      const m = (X[a * K + d] + X[b * K + d]) / 2; let s = 0;
      for (const f of fs) s += F[f * K + d];
      Y[(nv + e) * K + d] = m / 2 + s / fs.length / 2;
      Rm[a * K + d] += m; Rm[b * K + d] += m;
    }
  }
  for (let f = 0; f < nf; f++) for (let c = 0; c < 4; c++) { const a = quads[f * 4 + c]; nfv[a]++; for (let d = 0; d < K; d++) Q[a * K + d] += F[f * K + d]; }
  for (let a = 0; a < nv; a++) {
    const m = val[a];
    for (let d = 0; d < K; d++) Y[a * K + d] = (Q[a * K + d] / nfv[a] + 2 * Rm[a * K + d] / m + (m - 3) * X[a * K + d]) / m;
  }
  const out = new Uint32Array(nf * 16);
  for (let f = 0, o = 0; f < nf; f++) for (let c = 0; c < 4; c++) {
    out[o++] = quads[f * 4 + c]; out[o++] = nv + coteFace[f * 4 + c]; out[o++] = nv + ne + f; out[o++] = nv + coteFace[f * 4 + ((c + 3) & 3)];
  }
  return { X: Y, quads: out };
}

/** Normales lisses d'un maillage de quadrilatères. */
function normales({ X, quads }, K) {
  const N = new Float32Array(X.length / K * 3);
  for (let i = 0; i < quads.length; i += 4) {
    const a = quads[i] * K, b = quads[i + 1] * K, c = quads[i + 2] * K, d = quads[i + 3] * K;
    const ux = X[c] - X[a], uy = X[c + 1] - X[a + 1], uz = X[c + 2] - X[a + 2], vx = X[d] - X[b], vy = X[d + 1] - X[b + 1], vz = X[d + 2] - X[b + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    for (let c2 = 0; c2 < 4; c2++) { const o = quads[i + c2] * 3; N[o] += x; N[o + 1] += y; N[o + 2] += z; }
  }
  for (let i = 0; i < N.length; i += 3) { const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1; N[i] /= l; N[i + 1] /= l; N[i + 2] /= l; }
  return N;
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Champs lisses portés par la peau : liaison aux os, taille et sens des écailles…
//    Calculés sur le maillage grossier, ils sont subdivisés avec les positions.
// ─────────────────────────────────────────────────────────────────────────────
const OS_PATTE = ['pied', 'tarse', 'tibia', 'doigt2a', 'doigt2b', 'doigt3a', 'doigt3b', 'doigt4a', 'doigt4b', 'doigt1a', 'doigt1b'];
// Rang de chaque champ après la position : axe de l'écaille vers l'aval (3), taille (mm), creux (occlusion par le pied ou par les plumes),
// jointure (1 au renflement d'une articulation), corail (flancs du tarse), plumes (1 sous les culottes), puis le poids de chaque os.
const C = { axe: 3, taille: 6, creux: 7, jointure: 8, corail: 9, plumes: 10, poids: 11 }, K_CHAMPS = 11 + OS_PATTE.length;

function champsLisses(F, X) {
  const n = X.length / 3, Y = new Float64Array(n * K_CHAMPS), p = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    p[0] = X[i * 3]; p[1] = X[i * 3 + 1]; p[2] = X[i * 3 + 2];
    projeter(F.champ, p);
    gradient(F.champ, p[0], p[1], p[2]);
    const N = normer(_g), o = i * K_CHAMPS, W = o + C.poids;
    Y.set(p, o);
    // parts des doigts et du corps du pied, par proximité
    const dT = F.tarse.distance(...p), sT = F.tarse.s, uT = F.tarse.u;
    const eC = Math.exp(-Math.max(-1, Math.min(dT, F.paume(...p))) / 0.8);
    let somme = eC, axe = F.et.map(v => v * eC), taille = 0, jointure = 0, reste = 1;
    const e = F.doigts.map(q => { const d = q.tube.distance(...p), v = Math.exp(-Math.max(-1, d) / 0.8) * lissage(-3, 0, q.tube.s); somme += v; return [v, q.tube.s, q.tube.u]; });
    F.doigts.forEach((q, k) => {
      const [v, s, u] = e[k], part = v / somme, wa = part * lissage(-2.2, 3.4, s), wb = wa * lissage(q.pli - 3.2, q.pli + 3.2, s), a = 3 + 2 * ['2', '3', '4', '1'].indexOf(q.d);
      Y[W + a] = wa - wb; Y[W + a + 1] = wb; reste -= wa;
      axe = axe.map((c, j) => c + q.dir[j] * v);
      taille += part * lerp(0.23, 0.33, lissage(-0.75, 0.05, u)); // papilles fines dessous, tubercules plus gros au ras des scutelles
      jointure += part * q.coussin(s);
    });
    const partC = eC / somme, surTarse = lissage(F.S + 1.5, F.S - 8.5, sT), surTibia = lissage(3.4, -3.4, sT);
    const tT = lerp(0.29, lerp(0.38, 0.62, lissage(0.15, 0.7, uT)), lissage(-0.62, -0.1, uT)), tP = lerp(0.24, 0.55, lissage(-0.4, 0.5, N[1]));
    taille += partC * lerp(tP, lerp(tT, 0.50, surTibia), surTarse);
    jointure += partC * cloche(sT, 4);
    Y[W] = reste * (1 - surTarse) * (1 - surTibia); Y[W + 1] = reste * surTarse * (1 - surTibia); Y[W + 2] = surTibia;
    for (let k = 3; k < 11; k++) Y[W + k] *= 1 - surTibia;
    axe = normer(axe);
    const c = dot3(axe, N); axe = normer(axe.map((v, j) => v - c * N[j]));
    Y.set(axe, o + C.axe);
    Y[o + C.taille] = taille;
    // occlusion à l'échelle du pied : le champ croît moins vite que la distance dans les creux
    let occ = 0; for (const [h, w] of [[0.8, 0.34], [1.8, 0.30], [3.4, 0.22], [6, 0.14]]) occ += w * borner(1 - F.champ(p[0] + N[0] * h, p[1] + N[1] * h, p[2] + N[2] * h) / h);
    const lisiere = lerp(0.2, 3.4, lissage(-0.8, 0.2, uT)); // abscisse où finissent les plumes : elles laissent voir le talon
    Y[o + C.plumes] = lissage(lisiere + 1.8, lisiere - 1.8, sT);
    Y[o + C.creux] = Math.max(occ, 0.92 * Y[o + C.plumes]);
    Y[o + C.jointure] = jointure;
    Y[o + C.corail] = partC * surTarse * lissage(0.45, -0.1, uT); // flancs et arrière du tarse : plus saumonés
  }
  return Y;
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Écailles
// ─────────────────────────────────────────────────────────────────────────────
// Un germe tient en 16 flottants, même disposition en mémoire et dans le tampon du nuanceur :
//   centre (3), demi-longueur a | axe vers l'aval (3), demi-largeur l | courbure de l'arc, largeur du bord r,
//   hauteur h, bombement | bascule (l'aval plus haut que l'amont), lèvre du bord aval, hasard, nature.
// Une scutelle est un pavé arrondi, bombé dans sa longueur ; un granule est un galet, bombé en tous sens.
const G_VEC = 4, G_F = 16, SCUTELLE = 1, GRANULE = 0;
/** Germe trop lointain pour peser : complète les listes courtes. */
const NEUTRE = { c: [1e4, 1e4, 1e4], t: [1, 0, 0], a: 1, l: 1, arc: 0, r: 1, h: 0, bombe: 0, bascule: 0, levre: 0, hasard: 0.5, nature: GRANULE };
function emballer(germes) {
  const T = new Float32Array(germes.length * G_F);
  germes.forEach((g, i) => T.set([...g.c, g.a, ...g.t, g.l, g.arc, g.r, g.h, g.bombe, g.bascule, g.levre, g.hasard, g.nature], i * G_F));
  return T;
}

/** Ondulation de l'espace : rend les bords irréguliers, d'abord mollement, puis en dentelle. Même formule dans le nuanceur. */
const ONDE = [[1.7, 2.9, 1.3, 4.1, -3.3, 0.7], [1.9, 2.3, 4.1, 4.3, 3.7, 2.2], [2.1, -2.5, 5.3, 3.1, 4.7, 3.9]], AMPL = 0.05, FINE = 2.7;
function onduler(x, y, z, out) {
  out[0] = x + AMPL * (Math.sin(1.7 * y + 2.9 * z + 1.3) + 0.6 * Math.sin(4.1 * x - 3.3 * z + 0.7) + 0.35 * Math.sin(FINE * (2.9 * y + 1.7 * z) + 4.4));
  out[1] = y + AMPL * (Math.sin(1.9 * x + 2.3 * z + 4.1) + 0.6 * Math.sin(4.3 * x + 3.7 * y + 2.2) + 0.35 * Math.sin(FINE * (2.3 * x + 1.9 * z) + 4.4));
  out[2] = z + AMPL * (Math.sin(2.1 * x - 2.5 * y + 5.3) + 0.6 * Math.sin(3.1 * y + 4.7 * z + 3.9) + 0.35 * Math.sin(FINE * (-2.5 * x + 2.1 * y) + 4.4));
}

/** Distance normalisée au germe rangé en o (1 = bord nominal). */
function distGerme(T, o, x, y, z) {
  const qx = x - T[o], qy = y - T[o + 1], qz = z - T[o + 2], l = qx * T[o + 4] + qy * T[o + 5] + qz * T[o + 6], r2 = qx * qx + qy * qy + qz * qz - l * l;
  const X = (l + T[o + 8] * r2) / T[o + 3], X2 = X * X, Y2 = r2 / (T[o + 7] * T[o + 7]);
  return T[o + 15] ? Math.sqrt(Math.sqrt(X2 * X2 + Y2 * Y2)) : Math.sqrt(X2 + Y2);
}
/** Son gradient, dans out ; renvoie l'abscisse axiale X (−1 : amont, 1 : aval). */
function gradGerme(T, o, x, y, z, d, out) {
  const qx = x - T[o], qy = y - T[o + 1], qz = z - T[o + 2], tx = T[o + 4], ty = T[o + 5], tz = T[o + 6], l = qx * tx + qy * ty + qz * tz;
  const px = qx - l * tx, py = qy - l * ty, pz = qz - l * tz, r2 = px * px + py * py + pz * pz, arc = T[o + 8], a = T[o + 3];
  const X = (l + arc * r2) / a, il2 = 1 / (T[o + 7] * T[o + 7]), Y2 = r2 * il2, dd = Math.max(d, 1e-4), d3 = dd * dd * dd;
  const kx = (T[o + 15] ? X * X * X / d3 : X / dd) / a, kp = 2 * arc * kx + (T[o + 15] ? Y2 / d3 : 1 / dd) * il2;
  out[0] = tx * kx + px * kp; out[1] = ty * kx + py * kp; out[2] = tz * kx + pz * kp;
  return X;
}

/** Grille de recherche : chaque case liste les germes à moins de `portee(o)` d'elle. */
class Grille {
  constructor(T, nb, [min3, max3], portee, pas = 0.7) {
    const n = this.n = [0, 1, 2].map(d => Math.ceil((max3[d] - min3[d]) / pas) + 1), tete = new Int32Array(n[0] * n[1] * n[2] + 1);
    Object.assign(this, { m: min3, pas, tete });
    const visiter = f => {
      for (let i = 1; i < nb; i++) {
        const o = i * G_F, R = portee(o) / pas, c = [0, 1, 2].map(d => (T[o + d] - min3[d]) / pas);
        const lo = c.map(v => Math.max(0, v - R | 0)), hi = c.map((v, d) => Math.min(n[d] - 1, v + R | 0));
        for (let z = lo[2]; z <= hi[2]; z++) for (let y = lo[1]; y <= hi[1]; y++) for (let x = lo[0]; x <= hi[0]; x++) {
          const dx = Math.max(0, Math.abs(x + 0.5 - c[0]) - 0.5), dy = Math.max(0, Math.abs(y + 0.5 - c[1]) - 0.5), dz = Math.max(0, Math.abs(z + 0.5 - c[2]) - 0.5);
          if (dx * dx + dy * dy + dz * dz < R * R) f((z * n[1] + y) * n[0] + x, i);
        }
      }
    };
    visiter(c => { tete[c + 1]++; });
    for (let c = 1; c < tete.length; c++) tete[c] += tete[c - 1];
    const pos = tete.slice(), liste = this.liste = new Uint16Array(tete[tete.length - 1]);
    visiter((c, i) => { liste[pos[c]++] = i; });
  }
  case(x, y, z) { const { m, pas: p, n } = this; return (((z - m[2]) / p | 0) * n[1] + ((y - m[1]) / p | 0)) * n[0] + ((x - m[0]) / p | 0); }
}
const porteeListe = T => o => (T[o + 15] ? 1.5 * Math.max(T[o + 3], T[o + 7]) + 0.8 : 2.6 * T[o + 3] + 0.25);

/** Scutelles du dessus des doigts, plaques du tarse et du cou-de-pied, posées une à une (repère du modèle, mm). */
function scutelles(F, r) {
  const out = [], entre = (a, b) => lerp(a, b, r());
  const poser = (p, axe, a, l, o) => {
    projeter(F.champ, p, 3); gradient(F.champ, ...p);
    const N = normer(_g), c = dot3(axe, N), t0 = normer(axe.map((v, j) => v - c * N[j])), b = croix(N, t0), biais = entre(-0.11, 0.11);
    const place = { c: [p[0] + F.O[0], p[1], F.O[2] - F.sg * p[2]], t: normer(t0.map((v, j) => (v + b[j] * biais) * (j === 2 ? -F.sg : 1))) };
    out.push({ ...place, a, l, r: 0.5, h: 0.08, bombe: 0.12, bascule: 0.10, levre: 0.045, arc: 0.05, hasard: r(), nature: SCUTELLE, ...o });
  };

  for (const q of F.doigts) { // du cou-de-pied à la griffe ; des plaques courtes s'intercalent entre les longues
    const [n, s0] = q.f.scutelles, s1 = q.sortie + 0.5;
    const pas = Array.from({ length: n }, (_, k) => entre(0.78, 1.22) * (k > 1 && k < n - 1 && r() < 0.25 ? 0.62 : 1)), total = pas.reduce((a, b) => a + b);
    let s = s0;
    pas.forEach((w, k) => {
      const lg = w / total * (s1 - s0), sm = s + lg / 2, entree = lissage(-1, 2.5, k), derniere = k === n - 1; s += lg;
      const large = q.tube.profil(sm)[4] * lerp(0.80, 1.40, entree) * (derniere ? 0.74 : entre(0.92, 1.07)), o = { h: lerp(0.05, 0.08, entree), bombe: lerp(0.050, 0.105, entree) * lg, r: 0.32 * lg };
      if (k > 1 && !derniere && r() < 0.12) { // plaque fendue en deux écailles inégales
        const c = r() < 0.5 ? 1 : -1;
        poser(q.tube.point(sm + 0.05 * lg, 0.50 * c), q.dir, lg / 2, large * 0.72, o);
        poser(q.tube.point(sm - 0.05 * lg, -1.10 * c), q.dir, lg * 0.47, large * 0.44, o);
      } else poser(q.tube.point(sm, entre(-0.08, 0.08)), q.dir, lg / 2, large, o);
    });
  }

  // tarse : une colonne de plaques inégales, parfois doublée, flanquée de chaque côté d'un rang de petites plaques
  const bas = F.S - 6;
  for (let s = 0.3; s < bas;) {
    let lg = entre(2.3, 3.5); if (bas - s - lg < 1.2) lg = bas - s;
    const sm = s + lg / 2, o = { arc: 0.04, bombe: 0.20, r: 0.42 }; s += lg;
    if (r() < 0.62) poser(F.tarse.point(sm, entre(-0.12, 0.12)), F.et, lg / 2, entre(2.5, 2.95), o);
    else for (const c of [-1, 1]) poser(F.tarse.point(sm + c * 0.16 * lg, c * entre(0.42, 0.52)), F.et, lg * entre(0.42, 0.5), entre(1.25, 1.55), o);
  }
  const haut = F.tarse.point(bas, 0), pied = F.doigts[1].tube.point(3.2, 0), pente = Math.hypot(...haut.map((c, d) => pied[d] - c));
  for (const [k, l] of [[0.22, 2.4], [0.70, 2.1]]) { // cou-de-pied : la colonne se prolonge jusqu'au doigt médian
    const axe = F.et.map((c, d) => lerp(c, F.doigts[1].dir[d], k * 0.8));
    poser(haut.map((c, d) => lerp(c, pied[d], k)), axe, pente * 0.24, l * entre(0.9, 1.1), { r: 0.42 });
  }
  for (const c of [-1, 1]) for (let s = entre(0.8, 1.8); s < F.S - 5.5;) {
    const a = entre(0.55, 1.05), l = entre(0.50, 0.78);
    poser(F.tarse.point(s + a, c * entre(1.24, 1.42)), F.et, a, l, { r: 0.30, h: 0.06, bombe: 0.05, bascule: 0.05, levre: 0.02, arc: 0.03 });
    s += 2 * a;
  }
  return out;
}

/** Sème les petites écailles entre les grandes, puis les relaxe (repère du modèle, mm). */
function* semer({ X }, corne, grands, boite, r) {
  const K = K_CHAMPS, n = X.length / K, ordre = Uint32Array.from({ length: n }, (_, i) => i), germes = [NEUTRE], pas = 1.4, cases = new Map();
  const TG = emballer([NEUTRE, ...grands]), grille = new Grille(TG, grands.length + 1, boite, porteeListe(TG));
  const cle = (x, y, z) => ((z - boite[0][2]) / pas | 0) * 1e6 + ((y - boite[0][1]) / pas | 0) * 1e3 + ((x - boite[0][0]) / pas | 0);
  /** Le point est-il dans une grande écaille, à une marge m près (mm) ? */
  const chezGrande = (x, y, z, m) => {
    const c = grille.case(x, y, z);
    for (let k = grille.tete[c]; k < grille.tete[c + 1]; k++) { const o = grille.liste[k] * G_F; if ((distGerme(TG, o, x, y, z) - 1) * Math.min(TG[o + 3], TG[o + 7]) < m) return true; }
    return false;
  };
  for (let i = n - 1; i > 0; i--) { const j = r() * (i + 1) | 0, t = ordre[i]; ordre[i] = ordre[j]; ordre[j] = t; }
  let vus = 0;
  for (const i of ordre) { // tirage par rejet : une écaille par emplacement encore libre
    if (!(vus++ & 8191)) yield;
    if (corne[i] < 1) continue; // la cuticule est lisse
    const o = i * K, x = X[o], y = X[o + 1], z = X[o + 2], a = X[o + C.taille], voisins = cases.get(cle(x, y, z));
    if (voisins?.some(g => Math.hypot(x - g.c[0], y - g.c[1], z - g.c[2]) < 0.9 * (a + g.a))) continue;
    if (chezGrande(x, y, z, lerp(0.62, 1.05, lissage(4, 7, y)) * a)) continue; // entre deux plaques du tarse, un interstice trop étroit reste aux plaques
    const g = { ...NEUTRE, c: [x, y, z], t: [X[o + 3], X[o + 4], X[o + 5]], a, l: a }, R = 1.4;
    germes.push(g);
    for (let k = -1; k < 2; k++) for (let j = -1; j < 2; j++) for (let l = -1; l < 2; l++) {
      const c = cle(x + l * R, y + j * R, z + k * R), q = cases.get(c);
      if (q) q.push(g); else cases.set(c, [g]);
    }
  }
  // relaxation de Lloyd : chaque germe rejoint le centre de sa cellule, d'où des réseaux presque hexagonaux
  const nb = germes.length, S = new Float64Array(nb * 8);
  for (let tour = 0; tour < 3; tour++) {
    const T = emballer(germes), G = new Grille(T, nb, boite, o => 1.9 * T[o + 3]);
    S.fill(0);
    for (let i = 0; i < n; i++) {
      if (!(i & 8191)) yield;
      const o = i * K, x = X[o], y = X[o + 1], z = X[o + 2], c = G.case(x, y, z); let b = 0, bd = 1e9;
      for (let k = G.tete[c]; k < G.tete[c + 1]; k++) { const g = G.liste[k], d = distGerme(T, g * G_F, x, y, z); if (d < bd) { bd = d; b = g; } }
      if (!b || chezGrande(x, y, z, 0.05)) continue;
      const q = b * 8;
      S[q] += x; S[q + 1] += y; S[q + 2] += z; S[q + 3]++;
      S[q + 4] += X[o + 3]; S[q + 5] += X[o + 4]; S[q + 6] += X[o + 5]; S[q + 7] += X[o + C.taille];
    }
    for (let i = 1; i < nb; i++) {
      const q = i * 8, k = 1 / S[q + 3], g = germes[i];
      if (!S[q + 3]) { g.vide = true; continue; }
      g.c = [S[q] * k, S[q + 1] * k, S[q + 2] * k]; g.t = normer([S[q + 4], S[q + 5], S[q + 6]]); g.a = g.l = S[q + 7] * k;
    }
  }
  return germes.slice(1).filter(g => !g.vide).map(g => { // tubercules saillants sous les doigts et la paume, pavage plus doux sur le tarse
    const relief = lerp(0.36, 0.26, lissage(4, 8, g.c[1])) * g.a * (0.7 + 0.6 * r());
    return { ...g, a: g.a * (0.88 + 0.30 * r()), l: g.l * (0.82 + 0.28 * r()), r: 0.36 * g.a, h: 0.30 * relief, bombe: 0.70 * relief, bascule: 0.10 * g.a, hasard: r() };
  });
}

const DOME = 1.8; // le bombement s'aplatit au-delà du bord nominal (carré de la distance normalisée)
const TRANCHE = 0.085; // mm : arrondi du bord libre des scutelles, qui tombe à pic sur la suivante
const NETTETE = 13; // raideur du minimum adouci entre cellules voisines, relative à la taille de l'écaille
const _ga = [0, 0, 0], _gb = [0, 0, 0], R_ = { h: 0, bord: 0, crete: 0, n: [0, 0, 0] };
/**
 * Relief au point (x, y, z) déjà ondulé. L : germes voisins, triés par distance normalisée D croissante.
 * Renvoie, en mm, la hauteur h, la distance `bord` au bord de cellule le plus proche, sa direction n et, si ce bord est libre, la largeur `crete` de son arrondi.
 */
function relief(T, L, D, nb, x, y, z) {
  const o = L[0] * G_F, d0 = D[0], X = gradGerme(T, o, x, y, z, d0, _ga), kk = NETTETE / Math.min(T[o + 3], T[o + 7]), tuile = T[o + 15];
  let somme = 1e-9, m = 1e9;
  for (let k = 1; k < nb; k++) {
    gradGerme(T, L[k] * G_F, x, y, z, D[k], _gb);
    const a = _gb[0] - _ga[0], b = _gb[1] - _ga[1], c = _gb[2] - _ga[2], l = Math.max(1e-3, Math.sqrt(a * a + b * b + c * c)), e = (D[k] - d0) / l;
    somme += Math.exp(-kk * e);
    if (e < m) { m = e; R_.n[0] = a / l; R_.n[1] = b / l; R_.n[2] = c / l; }
  }
  const e = Math.max(0, -Math.log(somme) / kk), r = tuile ? lerp(T[o + 9], TRANCHE, lissage(-0.6, 0.8, X)) : T[o + 9], v = 1 - borner(e / r);
  const u = tuile ? X * X : d0 * d0, dome = 1 - u / Math.sqrt(1 + (u / DOME) ** 2);
  const plateau = T[o + 10] + T[o + 11] * dome + 0.5 * T[o + 12] * X / (1 + (X / 1.2) ** 4) ** 0.25 + T[o + 13] * lissage(0.45, 1, X); // la bascule s'arrête en douceur au-delà des bords : un angle vif ferait un trait
  const interstice = tuile * lissage(1.10, 1.35, d0 - 0.4 * Math.max(0, X - 0.2) ** 2) * lissage(5.2, 3.2, y); // sur les doigts, la peau affleure entre une scutelle et les tubercules
  R_.h = (1 - v * v * v) * plateau * (1 - interstice);
  R_.bord = m;
  R_.crete = tuile * Math.min(0.09, 0.5 * r) * lissage(0, 0.4, X) * (1 - interstice);
  return R_;
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Assemblage d'une patte
// ─────────────────────────────────────────────────────────────────────────────
const PAS_TREILLIS = 0.78; // mm ; deux subdivisions donnent des mailles d'environ 0,19 mm
const PIED = 0.045; // mm : du bord d'une scutelle au pied de sa paroi
const NB_VOISINS = 8;
const MI_TARSE = 20; // mm : hauteur qui sépare le domaine des plumes de celui des griffes

/** Chaque `yield` est une pause possible : l'appelant peut y rendre la main au navigateur. */
function* construirePeau(F, graine) {
  const r = alea(graine), K = K_CHAMPS, { O, sg } = F;
  const brut = polygoniser(F.champ, [-26, -0.9, -25], [46, F.A[1] + 12, 25], PAS_TREILLIS); yield;
  const X0 = champsLisses(F, brut.X), quads = brut.quads; yield;
  // passage au repère du modèle, toujours en millimètres ; la patte droite est l'image miroir du repère canonique
  for (let o = 0; o < X0.length; o += K) { X0[o] += O[0]; X0[o + 2] = O[2] - sg * X0[o + 2]; X0[o + 5] *= -sg; }
  if (sg > 0) for (let i = 0; i < quads.length; i += 4) { const t = quads[i + 1]; quads[i + 1] = quads[i + 3]; quads[i + 3] = t; }
  const moyen = subdiviser({ X: X0, quads }, K); yield;
  const fin = subdiviser(moyen, K), X = fin.X, n = X.length / K; yield;

  // plis de flexion et gouttière des tendons ; `corne` : distance à la griffe la plus proche, `dehors` : direction qui s'en éloigne
  let N = normales(fin, K);
  const corne = new Float32Array(n).fill(9), dehors = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    if (!(i & 4095)) yield;
    const o = i * K, x = X[o] - O[0], y = X[o + 1], w = -sg * (X[o + 2] - O[2]), pli = F.plisser(x, y, w);
    for (const q of F.doigts) if ((x - q.base[0]) * q.dir[0] + (w - q.base[2]) * q.dir[2] > q.sortie - 2.5) {
      const d = q.distGriffe(x, y, w);
      if (d < corne[i]) { corne[i] = d; dehors.set([q.dehors[0], q.dehors[1], -sg * q.dehors[2]], i * 3); }
    }
    // la peau n'aborde pas la griffe de front : elle s'amincit et l'épouse, comme au bord d'un ongle
    const ecart = Math.max(0, corne[i]), colle = 0.25 * ecart / (ecart + 0.25) * lissage(1.4, 0.4, ecart);
    X[o + C.creux] = 1 - (1 - X[o + C.creux]) * (1 - Math.min(0.42, 1.5 * pli));
    const retrait = pli + 0.8 * lissage(0.3, 1, X[o + C.plumes]); // sous les culottes, la peau s'efface : les plumes couchées contre elle ne doivent pas s'y noyer
    for (let d = 0; d < 3; d++) X[o + d] -= N[i * 3 + d] * retrait + dehors[i * 3 + d] * colle;
  }
  N = normales(fin, K);
  for (let i = 0; i < n; i++) { // au contact, elle en prend aussi l'orientation : l'œil ne voit pas où l'une finit et où l'autre commence
    const k = lissage(0.35, 0.05, corne[i]);
    if (k) N.set(normer([0, 1, 2].map(d => lerp(N[i * 3 + d], dehors[i * 3 + d], k))), i * 3);
  }

  const boite = [[O[0] - 28, -3, O[2] - 27], [O[0] + 48, F.A[1] + 14, O[2] + 27]];
  const grands = scutelles(F, r), germes = [NEUTRE, ...grands, ...(yield* semer(fin, corne, grands, boite, r))];
  yield;
  const T = emballer(germes), grille = new Grille(T, germes.length, boite, porteeListe(T));

  // plus proches germes de chaque sommet
  const L = new Uint16Array(NB_VOISINS), D = new Float64Array(NB_VOISINS), q = [0, 0, 0];
  const chercher = (x, y, z) => {
    let nb = 0;
    onduler(x, y, z, q);
    const c = grille.case(x, y, z);
    for (let i = grille.tete[c]; i < grille.tete[c + 1]; i++) {
      const g = grille.liste[i], d = distGerme(T, g * G_F, q[0], q[1], q[2]);
      if (nb === NB_VOISINS && d >= D[nb - 1]) continue;
      let k = nb < NB_VOISINS ? nb++ : NB_VOISINS - 1;
      while (k > 0 && D[k - 1] > d) { L[k] = L[k - 1]; D[k] = D[k - 1]; k--; }
      L[k] = g; D[k] = d;
    }
    return nb;
  };
  const voisins = new Uint16Array(n * NB_VOISINS), accroche = new Uint8Array(n);
  const [hauteur, bord, crete, glisse] = Array.from({ length: 4 }, () => new Float32Array(n)), vers = new Float32Array(n * 3);
  const evaluer = (i, x, y, z) => {
    const nb = chercher(x, y, z), v = i * NB_VOISINS;
    for (let k = 0; k < NB_VOISINS; k++) voisins[v + k] = k < nb ? L[k] : 0;
    if (!nb) return;
    const e = relief(T, L, D, nb, q[0], q[1], q[2]);
    hauteur[i] = e.h; bord[i] = e.bord; crete[i] = e.crete; vers.set(e.n, i * 3);
  };
  for (let i = 0; i < n; i++) { if (!(i & 4095)) yield; evaluer(i, X[i * K], X[i * K + 1], X[i * K + 2]); }
  // accrochage : quand une arête du maillage franchit un sillon, son sommet le plus proche glisse au fond du sillon. Si l'une des écailles
  // y finit par un bord libre, un sommet va sur la crête de ce bord et l'autre à son pied : la lèvre tombe à pic, d'une ligne franche.
  const accrocher = (i, e) => { if (!accroche[i] || Math.abs(e) < Math.abs(glisse[i])) { accroche[i] = 1; glisse[i] = e; } };
  for (let i = 0; i < fin.quads.length; i += 4) for (let c = 0; c < 4; c++) {
    let a = fin.quads[i + c], b = fin.quads[i + ((c + 1) & 3)];
    if (voisins[a * NB_VOISINS] === voisins[b * NB_VOISINS]) continue;
    if (crete[b] > crete[a]) { const t = a; a = b; b = t; }
    if (crete[a] > 0.02) {
      accrocher(a, bord[a] - crete[a]);
      if (vers[a * 3] * vers[b * 3] + vers[a * 3 + 1] * vers[b * 3 + 1] + vers[a * 3 + 2] * vers[b * 3 + 2] < -0.5) accrocher(b, bord[b] - PIED);
    } else if (bord[a] < bord[b]) accrocher(a, bord[a]); else accrocher(b, bord[b]);
  }

  const position = new Float32Array(n * 3), tangente = new Float32Array(n * 4), infos = new Float32Array(n * 7);
  const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
  const os = OS_PATTE.map(nom => OS[nom.startsWith('doigt') ? nom.slice(0, 6) + F.cote + nom[6] : nom + F.cote]);
  for (let i = 0; i < n; i++) {
    if (!(i & 4095)) yield;
    const o = i * K, v = i * 3, nx = N[v], ny = N[v + 1], nz = N[v + 2];
    let x = X[o], y = X[o + 1], z = X[o + 2];
    if (accroche[i]) {
      const e = borner(glisse[i], -0.6 * PAS_TREILLIS / 4, 0.75 * PAS_TREILLIS / 4), c = vers[v] * nx + vers[v + 1] * ny + vers[v + 2] * nz;
      x -= (vers[v] - c * nx) * e; y -= (vers[v + 1] - c * ny) * e; z -= (vers[v + 2] - c * nz) * e;
      evaluer(i, x, y, z);
      if (crete[i] > 0.02 && bord[i] < 0.12) { // la crête garde sa hauteur, mais surplombe le bord même de l'écaille
        const b = bord[i] - 0.01, d = vers[v] * nx + vers[v + 1] * ny + vers[v + 2] * nz;
        x -= (vers[v] - d * nx) * b; y -= (vers[v + 1] - d * ny) * b; z -= (vers[v + 2] - d * nz) * b;
      }
    }
    const cuticule = lissage(0.55, 0.05, corne[i]), plumes = y > MI_TARSE ? F.culotte(x - O[0], y, -sg * (z - O[2])) : 0;
    const h = hauteur[i] * (1 - cuticule) - 0.8 * Math.max(0, lissage(0.2, 1, plumes) - lissage(0.3, 1, X[o + C.plumes])); // contre la corne, une peau fine et sans écailles ; sous les dernières plumes, elle s'efface encore
    position[v] = (x + nx * h) * MM; position[v + 1] = (y + ny * h) * MM; position[v + 2] = (z + nz * h) * MM;
    const tx = X[o + 3], ty = X[o + 4], tz = X[o + 5], c = tx * nx + ty * ny + tz * nz, t = normer([tx - c * nx, ty - c * ny, tz - c * nz]), j = i * 7;
    tangente[i * 4] = t[0]; tangente[i * 4 + 1] = t[1]; tangente[i * 4 + 2] = t[2]; tangente[i * 4 + 3] = 1;
    infos[j] = x; infos[j + 1] = y; infos[j + 2] = z; infos[j + 3] = X[o + C.creux];
    infos[j + 4] = X[o + C.jointure]; infos[j + 5] = X[o + C.corail];
    infos[j + 6] = y > MI_TARSE ? plumes : cuticule; // les plumes en haut, la corne en bas : jamais les deux
    // quatre os les plus influents
    let somme = 0;
    for (let k = 0; k < 4; k++) {
      let m = 1e-4, b = -1;
      for (let a = 0; a < os.length; a++) if (X[o + C.poids + a] > m) { m = X[o + C.poids + a]; b = a; }
      if (b < 0) break;
      si[i * 4 + k] = os[b]; sw[i * 4 + k] = m; somme += m; X[o + C.poids + b] = 0;
    }
    for (let k = 0; k < 4; k++) sw[i * 4 + k] /= somme;
  }
  // triangles : la diagonale suit le sillon quand il traverse la maille, sinon la plus courte
  const ecart = (a, b) => Math.hypot(position[a * 3] - position[b * 3], position[a * 3 + 1] - position[b * 3 + 1], position[a * 3 + 2] - position[b * 3 + 2]);
  const trianguler = q => {
    const t = new Uint32Array(q.length / 4 * 6);
    for (let i = 0, j = 0; i < q.length; i += 4, j += 6) {
      const a = q[i], b = q[i + 1], c = q[i + 2], d = q[i + 3], ac = accroche[a] + accroche[c], bd = accroche[b] + accroche[d];
      const parAC = ac !== bd ? ac > bd : ecart(a, c) <= ecart(b, d);
      t[j] = a; t[j + 1] = b; t[j + 2] = parAC ? c : d; t[j + 3] = parAC ? a : b; t[j + 4] = c; t[j + 5] = d;
    }
    return t;
  };
  // les premiers sommets du maillage fin sont ceux d'avant la dernière subdivision : les mailles de loin ne coûtent que des indices
  return { position, normale: N, tangente, infos, voisins, si, sw, idx: trianguler(fin.quads), idxLoin: trianguler(moyen.quads), T };
}

/**
 * Manchon : la jambe au-dessus du tibia nu, au ras des racines de plumes (voir CULOTTE, dans ailes.js). Un tube grossier, vêtu de duvet,
 * que l'on ne voit qu'entre deux plumes : sans lui, le regard traverserait la cuisse. Même matière et mêmes attributs que la peau.
 */
function construireManchon(F) {
  const NS = 14, NA = 24, BAS = 4, HAUT = 34, AVANT = 1.10, COTE = 0.94, m = NS * NA, { O, A, sg } = F; // hauteurs en mm au-dessus de la cheville
  const eu = devant(F.jambe), ev = croix(F.jambe, eu), rayon = spline([4, 7, 10, 15, 20, 25, 30, 34], [3.2, 4.2, 4.7, 5.4, 6.2, 7.2, 8.5, 9.6]);
  const versModele = v => [v[0], v[1], -sg * v[2]], placer = v => versModele(v).map((c, d) => c + O[d]), poil = versModele(F.jambe.map(c => -c));
  const position = [], normale = [], tangente = [], infos = [], idx = [], si = [], sw = [];
  for (let i = 0; i < NS; i++) for (let k = 0; k < NA; k++) {
    const s = lerp(BAS, HAUT, i / (NS - 1)), a = k / NA * 2 * Math.PI, c = Math.cos(a), b = Math.sin(a), R = rayon(s);
    const p = placer(A.map((v, d) => v + F.jambe[d] * s + (eu[d] * c * AVANT + ev[d] * b * COTE) * R));
    position.push(...p.map(v => v * MM)); normale.push(...normer(versModele(eu.map((v, d) => v * c / AVANT + ev[d] * b / COTE)))); tangente.push(...poil, 1);
    infos.push(...p, 1, 0, 0, 1); // tout en creux, sous les plumes
    si.push(OS['tibia' + F.cote], 0, 0, 0); sw.push(1, 0, 0, 0);
    if (!i) continue;
    const q = i * NA + k, r = i * NA + (k + 1) % NA;
    idx.push(...(sg > 0 ? [q, r, q - NA, r, r - NA, q - NA] : [q, q - NA, r, r, q - NA, r - NA]));
  }
  const germe = { ...NEUTRE, c: placer(A.map((v, d) => v + F.jambe[d] * 18)), t: poil, a: 40, l: 40 }; // une seule « écaille », sans relief, dans le sens du poil
  return { position, normale, tangente, infos, voisins: new Uint16Array(m * NB_VOISINS), si, sw, idx, idxLoin: idx, T: emballer([germe]) };
}

// ── Griffes ──────────────────────────────────────────────────────────────────
function construireGriffes(F) {
  const NL = 40, NB = 6, NT = 2 * (CONTOUR.length - 1), pos = [], nor = [], tan = [], inf = [], idx = [], si = [], sw = [], { O, sg } = F;
  for (const q of F.doigts) {
    const g = q.griffe, base = pos.length / 3, os = OS[`doigt${q.d}${F.cote}b`], cote = croix(q.dir, [0, 1, 0]).map(v => -v);
    /** t de 0 (dans la chair) à 1 (pointe), puis de 1 à 2 la calotte mousse qui la termine ; b fait le tour de la section. */
    const point = (t, b) => {
      const te = lerp(g.debut - 0.22, g.fin, Math.min(1, t)), [h, l] = q.section(te);
      const arrondi = Math.max(0, t - 1) * Math.PI / 2, ferme = Math.cos(arrondi), avance = 0.22 * Math.sin(arrondi);
      const c = b < 0.5 ? b * 2 : 2 - b * 2, r = g.rayon - h * (0.5 + (0.5 - hauteurGriffe(c)) * ferme), v = q.latGriffe + largeurGriffe(c) * (b < 0.5 ? 1 : -1) * l * ferme;
      const s = g.sSommet + r * Math.sin(te) + avance * Math.cos(te), y = g.sommet - g.rayon + r * Math.cos(te) - avance * Math.sin(te);
      return [q.base[0] + q.dir[0] * s + cote[0] * v, y, q.base[2] + q.dir[2] * s + cote[2] * v];
    };
    for (let i = 0; i <= NL + NB; i++) for (let j = 0; j <= NT; j++) {
      const t = i <= NL ? i / NL : 1 + (i - NL) / NB, b = j / NT, e = 1e-3, ta = Math.min(t, 1.97), p = point(t, b), moins = (u, v) => u.map((c, d) => c - v[d]);
      const du = moins(point(ta + e, b), point(ta - e, b)), dv = moins(point(ta, (b + e) % 1), point(ta, (b - e + 1) % 1)), N = normer(croix(du, dv)), T = normer(du);
      pos.push((p[0] + O[0]) * MM, p[1] * MM, (O[2] - sg * p[2]) * MM);
      nor.push(N[0], N[1], -sg * N[2]); tan.push(T[0], T[1], -sg * T[2], 1);
      inf.push(Math.min(1, t), b, +q.d, F.champ(...p)); // abscisse, tour, doigt, distance à la chair (mm)
      si.push(os, 0, 0, 0); sw.push(1, 0, 0, 0);
    }
    for (let i = 0; i < NL + NB; i++) for (let j = 0; j < NT; j++) {
      const a = base + i * (NT + 1) + j, b = a + 1, c = a + NT + 1, d = c + 1;
      idx.push(...(sg > 0 ? [a, b, c, b, d, c] : [a, c, b, b, c, d]));
    }
  }
  return { pos, nor, tan, inf, si, sw, idx };
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. Matière
// ─────────────────────────────────────────────────────────────────────────────

/** Le torse vu comme un ellipsoïde, ajusté au profil de SECTIONS (anatomie.js) : il surplombe les pieds et leur cache une part du ciel. */
const TORSE = new THREE.Matrix4().compose(new THREE.Vector3(0.047, 1.093, 0), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.74), new THREE.Vector3(0.844, 0.45, 0.42));

/**
 * Réglages modifiables en direct. `dirSoleil` et `voile` (1 : soleil réduit à une lueur derrière les nuages) suivent tout seuls la lumière
 * directionnelle de la scène, et `versTorse`, passage du monde à l'ellipsoïde du torse, la pose de l'oiseau.
 * `poudre` : voile de kératine (0 : pattes cramoisies et propres ; 1 : réglage courant ; 2 : rosées, voilées de blanc).
 */
function creerReglages(squelette) {
  let lampe = null;
  const dirSoleil = uniform(new THREE.Vector3(0.62, 0.55, 0.62).normalize()), voile = uniform(0);
  dirSoleil.onRenderUpdate(({ scene }) => {
    if (!lampe?.parent) scene?.traverse(o => { if (o.isDirectionalLight) lampe = o; });
    if (!lampe) return;
    dirSoleil.value.copy(lampe.position).sub(lampe.target.position).normalize();
    voile.value = 1 - lissage(1, 3, lampe.intensity);
  });
  const versTorse = uniform(new THREE.Matrix4());
  versTorse.onRenderUpdate(() => { versTorse.value.multiplyMatrices(squelette.matrices[OS.torse], TORSE).invert(); });
  return { dirSoleil, voile, versTorse, relief: uniform(1), poudre: uniform(1), salete: uniform(1), translucidite: uniform(1) };
}

const PORTEE_LUMIERE = [2.2, 0.35, 0.28]; // mm : libre parcours dans la chair, par canal (le sang ne laisse passer que le rouge)
const DIFFUSION = 0.7, PRISES = 12; // mm : rayon sur lequel la lumière s'y éparpille ; lectures de la carte d'ombre
const traversee = property('vec3', 'lumiereTraversee');
/**
 * Part du soleil qui ressort, par canal, après avoir traversé la chair. La carte d'ombre dit où la lumière est entrée : l'épaisseur franchie
 * est la distance entre ce point et la surface. La moyenne sur un petit disque adoucit aussi l'ombre de ce qui est mince et proche, une griffe par exemple.
 */
function traverser({ depthTexture, shadowCoord: c, shadow }, inverse) {
  const cam = shadow.camera, portee = uniform(1).onRenderUpdate(() => (cam.far - cam.near) / MM), rayon = uniform(0).onRenderUpdate(() => DIFFUSION * MM / (cam.right - cam.left));
  const tour = interleavedGradientNoise(screenCoordinate.xy).mul(2 * Math.PI).toVar(), somme = vec3(0).toVar();
  Loop(PRISES, ({ i }) => {
    const entree = textureLoad(depthTexture, ivec2(c.xy.add(vogelDiskSample(i, PRISES, tour).mul(rayon)).clamp(0, 0.9999).mul(shadow.mapSize.width))).r;
    const chemin = (inverse ? entree.sub(c.z) : c.z.sub(entree)).mul(portee).max(0);
    somme.addAssign(exp(chemin.negate().div(vec3(...PORTEE_LUMIERE))));
  });
  return somme.div(PRISES);
}

const LUSTRE = 0.45; // rugosité du lobe large
/** Bâtit `suite` avec un lobe de reflet au moins aussi large que `mini`. */
const elargir = (mini, suite) => { const cire = roughness.toVar(); roughness.assign(max(cire, mini)); suite(); roughness.assign(cire); };

/**
 * Peau : la lumière y entre, diffuse et ressort plus loin, surtout le rouge. L'éclairage diffus
 * déborde donc du terminateur, l'ombre portée a un liseré rouge, les bords minces s'allument à contre-jour.
 */
class ModelePeau extends THREE.PhysicalLightingModel {
  constructor(materiau, ...options) { super(...options); this.m = materiau; }

  start(builder) {
    super.start(builder);
    // le filtre d'ombre reste celui de la scène ; on en profite pour lire, dans la même carte, ce que la chair laisse passer
    builder.context.shadowFilter = entrees => {
      if (entrees.shadow === this.ombre) traversee.assign(traverser(entrees, builder.renderer.reversedDepthBuffer));
      return (entrees.shadow.filterNode ?? PCFShadowFilter)(entrees);
    };
  }

  direct(donnees, builder) {
    const { lightDirection: L, lightColor, reflectedLight, lightNode } = donnees, m = this.m;
    this.ombre = lightNode.light.shadow;
    const avant = reflectedLight.directDiffuse.toVar();
    // passé le terminateur, la chair elle-même cache le soleil : le relief tourné vers lui n'accroche plus rien
    const ng = normalViewGeometry.dot(L).toVar(), face = smoothstep(-0.12, 0.22, ng).toVar(), nd = normalView.dot(L).toVar();
    nd.assign(nd.max(0).mul(face).add(nd.min(0)));
    // ombre propre : l'écaille voisine, plus haute de `marche`, cache le soleil à qui se tient trop près de son bord
    const jour = mix(1, smoothstep(-0.03, 0.005, m.distBord.mul(ng.max(0.04)).sub(m.versBord.dot(L).max(0).mul(m.marche))), m.finesse).toVar();
    // un soleil voilé n'a plus de disque à mirer : son éclat s'étale
    elargir(m.voile.mul(LUSTRE), () => super.direct({ ...donnees, lightColor: lightColor.mul(face).mul(jour) }, builder));
    const libre = lightNode.baseColorNode ?? lightColor, ombre = lightColor.g.div(libre.g.max(1e-5)).clamp().toVar();
    const w = mix(vec3(0.20, 0.11, 0.09).mul(m.translucidite), vec3(0.8), m.duvet).toVar(); // le duvet éparpille la lumière bien au-delà
    // le rouge, qui voyage loin, efface une partie du relief ; le vert et le bleu le suivent
    const nl = vec3(mix(ng, nd, 0.5), nd, nd), D = nl.add(w).div(w.add(1).mul(w.add(1))).clamp().mul(mix(vec3(jour), vec3(1), vec3(0.42, 0.08, 0.06))).toVar();
    D.r.assign(D.r.max(D.g));
    const dedans = traversee.mul(m.translucidite).toVar(), T = dedans.mul(smoothstep(0.08, -0.40, ng)).mul(0.13);
    const E = libre.mul(max(vec3(pow(ombre, 0.8), pow(ombre, 1.1), pow(ombre, 1.1)), dedans));
    reflectedLight.directDiffuse.assign(avant.add(E.mul(D.mul(diffuseContribution).add(T.mul(m.sangNode))).mul(m.cavite).mul(0.96 / Math.PI)));
  }

  /** Au-dessus des doigts, il n'y a pas le ciel mais un ventre gris sombre : c'est lui qu'ils mirent, et leur rouge reste franc. */
  indirectSpecular(builder) {
    const o = this.m.versTorse.mul(vec4(positionWorld, 1)).xyz.toVar(), d = normalize(this.m.versTorse.mul(vec4(reflectVector, 0)).xyz).toVar();
    const ecart = length(o.add(d.mul(dot(o, d).negate().max(0)))), flou = max(roughness, this.m.lustre).mul(0.9).add(0.1); // plus le reflet est rugueux, plus le bord du torse s'y noie
    builder.context.radiance.mulAssign(mix(0.15, 1, smoothstep(flou.oneMinus(), flou.add(1), ecart)));
    super.indirectSpecular(builder);
  }
}

/**
 * Reflets du décor. La cire donne au soleil un éclat net, mais rides et grains, plus fins que le pixel, dispersent le reste : à travers ce lobe-là,
 * plus large, le ciel et la ville se fondent en un lustre. Mirés tout net, ils tacheraient chaque plaque de bleu et de brun, comme un vernis.
 */
class RefletsPeau extends THREE.EnvironmentNode {
  setup(builder) { elargir(builder.material.lustre, () => super.setup(builder)); }
}

class MateriauPeau extends THREE.MeshPhysicalNodeMaterial {
  constructor({ versTorse, voile }) {
    super();
    this.ior = 1.56; // kératine
    // ce que lit `ModelePeau` ; par défaut, une matière lisse et opaque (voir materiauPeau pour le sens de chacun)
    Object.assign(this, {
      translucidite: float(0), sangNode: vec3(0), duvet: float(0),
      finesse: float(0), distBord: float(0), versBord: vec3(0), marche: float(0), cavite: float(1), lustre: float(0), versTorse, voile,
    });
  }

  setupEnvironment(builder) {
    const decor = super.setupEnvironment(builder);
    return decor && new RefletsPeau(decor.envNode);
  }

  setupLightingModel() {
    return new ModelePeau(this, this.useClearcoat, this.useSheen, this.useIridescence, this.useAnisotropy, this.useTransmission, this.useDispersion, this.useRetroreflection, this.useDiffuseRoughness);
  }
}

// Avec plusieurs échantillons par pixel, une interpolation au centre déborde du triangle sur les silhouettes :
// valeurs hors bornes, éclats isolés. Au barycentre des échantillons couverts, elle y reste.
const interpoler = (nom, type) => varying(attribute(nom, type)).setInterpolation(THREE.InterpolationSamplingType.PERSPECTIVE, THREE.InterpolationSamplingMode.CENTROID);

/**
 * Ombres portées. Projetées par les faces tournées vers la lumière : par les faces arrière, l'usage de Three,
 * la sole posée au ras du sol laisserait passer un liseré de lumière au contact. En échange, l'ombre reçue
 * se lit un peu au-dessus de la surface.
 * `couvert` (unités) : ce que la lumière traverse avant la surface, et au-dessus de quoi l'ombre se lit : plumes sur le duvet,
 * peau translucide du doigt sur la racine de la griffe.
 */
function ombrer(m, R, couvert) {
  m.shadowSide = THREE.FrontSide;
  // aussi appelée en mode photo, pour chaque direction du ciel
  m.positionOmbre = direction => positionWorld.add(normalWorldGeometry.mul(0.004)).add(direction.mul(couvert.add(0.003)));
  m.receivedShadowPositionNode = m.positionOmbre(R.dirSoleil);
}

/** Courbe de `smoothstep` sur un nœud déjà borné à [0, 1], et sa dérivée. */
const lisse = x => x.mul(x).mul(x.mul(-2).add(3)), pentLisse = x => x.mul(x.oneMinus()).mul(6);

/**
 * Relief des écailles au pixel : même calcul que `relief()`, avec son gradient exact, lu dans le repère tangent (t0, b0).
 * Colonnes : [gradient (2), direction du bord vers le cœur de l'écaille (2)], [distance au bord en mm, abscisse axiale X,
 * hauteur en mm, hasard], [position depuis le germe (3), distance normalisée], [axe (3), nature].
 */
function evaluerEcailles(germes, base, t0, b0) {
  const vA = attribute('voisA', 'uvec4'), vB = attribute('voisB', 'uvec4'), ids = [vA.x, vA.y, vA.z, vA.w, vB.x, vB.y, vB.z, vB.w];
  const lire = (id, k) => germes.element(id.mul(uint(G_VEC)).add(uint(k)));
  return Fn(() => {
    const { x, y, z } = base, onde = ONDE.map(([a, b, c, d, e, f], k) => {
      const [u, v] = [[y, z], [x, z], [x, y]][k], [r, t] = [[x, z], [x, y], [y, z]][k];
      const ample = sin(u.mul(a).add(v.mul(b)).add(c)), moyenne = sin(r.mul(d).add(t.mul(e)).add(f)), dentelle = sin(u.mul(b).add(v.mul(a)).mul(FINE).add(4.4));
      return ample.add(moyenne.mul(0.6)).add(dentelle.mul(0.35)).mul(AMPL);
    });
    const p = base.add(vec3(...onde)).toVar();

    // gradient (xyz) et valeur (w) de la distance normalisée à chaque germe candidat
    const m = ids.map(id => Fn(() => {
      const c = lire(id, 0).toVar(), t = lire(id, 1).toVar(), arc = lire(id, 2).x.toVar(), tuile = lire(id, 3).w.greaterThan(0.5).toVar();
      const q = p.sub(c.xyz).toVar(), l = dot(q, t.xyz).toVar(), perp = q.sub(t.xyz.mul(l)).toVar(), r2 = dot(perp, perp).toVar();
      const X = l.add(arc.mul(r2)).div(c.w).toVar(), il2 = t.w.mul(t.w).reciprocal().toVar(), Y2 = r2.mul(il2).toVar(), X2 = X.mul(X).toVar();
      const d = select(tuile, sqrt(sqrt(X2.mul(X2).add(Y2.mul(Y2)))), sqrt(X2.add(Y2))).max(1e-4).toVar(), d3 = d.mul(d).mul(d).toVar();
      const kx = select(tuile, X.mul(X2).div(d3), X.div(d)).div(c.w).toVar(), ky = select(tuile, Y2.div(d3), d.reciprocal()).mul(il2);
      return vec4(t.xyz.mul(kx).add(perp.mul(arc.mul(kx).mul(2).add(ky))), d);
    })().toVar());
    const proche = m[0].toVar(), id0 = ids[0].toVar();
    for (let k = 1; k < NB_VOISINS; k++) If(m[k].w.lessThan(proche.w), () => { proche.assign(m[k]); id0.assign(ids[k]); });

    // distance au bord de la cellule, en mm : minimum adouci des distances aux plans qui la séparent de ses voisines
    const c = lire(id0, 0).toVar(), t = lire(id0, 1).toVar(), o = lire(id0, 2).toVar(), g = lire(id0, 3).toVar(), tuile = g.w;
    const kk = float(NETTETE).div(min(c.w, t.w)).toVar(), somme = float(1e-9).toVar(), versCoeur = vec3(0).toVar();
    ids.forEach((id, k) => {
      const dg = m[k].xyz.sub(proche.xyz).toVar(), lg = length(dg).max(1e-3).toVar();
      const w = select(id.equal(id0), 0, exp(kk.negate().mul(m[k].w.sub(proche.w)).div(lg))).toVar();
      somme.addAssign(w); versCoeur.addAssign(dg.div(lg).mul(w));
    });
    versCoeur.divAssign(somme);
    const e = max(0, log(somme).negate().div(kk)).toVar();

    // chute du bord : P vaut 1 sur l'écaille et tombe à 0 sur une largeur r, plus étroite vers l'aval d'une scutelle
    const q = p.sub(c.xyz).toVar(), l = dot(q, t.xyz).toVar(), perp = q.sub(t.xyz.mul(l)).toVar();
    const X = l.add(o.x.mul(dot(perp, perp))).div(c.w).toVar(), dX = t.xyz.add(perp.mul(o.x.mul(2))).div(c.w).toVar();
    const S = X.add(0.6).div(1.4).clamp().toVar(), ecart = o.y.negate().add(TRANCHE).mul(tuile), r = o.y.add(lisse(S).mul(ecart)).toVar(), dr = pentLisse(S).mul(ecart).div(1.4);
    const v = e.div(r).clamp().oneMinus().toVar(), P = v.mul(v).mul(v).oneMinus().toVar();
    // plateau : bombement, bascule vers l'amont et lèvre du bord libre
    const Z = mix(proche.w, X, tuile).toVar(), u = Z.mul(Z).toVar(), plat = u.div(DOME).toVar(), k = plat.mul(plat).add(1).toVar(), racine = sqrt(k).toVar();
    const bombe = o.w.mul(Z).mul(-2).div(k.mul(racine)).toVar(), s = X.sub(0.45).div(0.55).clamp().toVar(); // `bombe` : dérivée du dôme
    const x2 = X.mul(X).div(1.44), frein = x2.mul(x2).add(1).toVar(), quart = sqrt(sqrt(frein)).toVar();
    const plateau = o.z.add(o.w.mul(u.div(racine).oneMinus())).add(g.x.mul(0.5).mul(X).div(quart)).add(g.y.mul(lisse(s))).toVar();
    const pente = g.x.mul(0.5).div(frein.mul(quart)).add(g.y.mul(pentLisse(s)).div(0.55)).add(bombe.mul(tuile)).mul(P);
    const chute = plateau.mul(v.mul(v)).mul(3).div(r).toVar();
    // interstice entre une scutelle et les tubercules, sur les doigts ; il s'écarte du bord aval
    const av = X.sub(0.2).max(0).toVar(), w = proche.w.sub(av.mul(av).mul(0.4)).sub(1.10).div(0.25).clamp().toVar(), doigt = smoothstep(5.2, 3.2, p.y).mul(tuile).toVar(), reste = lisse(w).mul(doigt).oneMinus().toVar();
    const grad = versCoeur.mul(chute).add(dX.mul(pente.sub(chute.mul(e).mul(dr).div(r)))).add(proche.xyz.mul(P.mul(bombe).mul(tuile.oneMinus()))).mul(reste)
      .sub(proche.xyz.sub(dX.mul(av.mul(0.8))).mul(pentLisse(w).div(0.25).mul(doigt).mul(P).mul(plateau)));
    return mat4(vec4(dot(grad, t0), dot(grad, b0), dot(versCoeur, t0), dot(versCoeur, b0)), vec4(e, X, P.mul(plateau).mul(reste), g.z), vec4(q, proche.w), vec4(t.xyz, tuile));
  })().toVar('ecaille');
}

/**
 * Au contact de la griffe, la peau et la corne prennent la même teinte, tachée par le même bruit lu à la même position : la limite des deux
 * maillages, qui se coupent, ne se voit plus.
 */
const teintePellicule = (tache, rides) => vec3(0.585, 0.437, 0.378).mul(tache.mul(0.25).add(rides).add(1));

function materiauPeau(germes, R) {
  const m = new MateriauPeau(R);
  m.name = 'Peau des pattes';
  const A = interpoler('infoA', 'vec4'), B = interpoler('infoB', 'vec3').toVar('infosPatte');
  const p = A.xyz, creux = A.w.clamp().toVar('creuxPatte'), jointure = B.x, flanc = B.y;
  const haut = step(MI_TARSE, p.y), plumes = B.z.mul(haut), cuticule = B.z.mul(haut.oneMinus());
  // repère tangent : au repos, où se calcule le relief, et en vue, où s'éclaire la surface
  const n0 = normalize(normalGeometry), t0 = normalize(tangentGeometry.xyz.sub(n0.mul(dot(n0, tangentGeometry.xyz)))).toVar('axePatte'), b0 = cross(n0, t0).toVar('traversPatte');
  const N = normalViewGeometry, T = normalize(tangentView.sub(N.mul(dot(N, tangentView)))).toVar('axeVuePatte'), Tb = cross(N, T).toVar('traversVuePatte');

  const ecaille = evaluerEcailles(germes, p, t0, b0), [e0, e1, e2, e3] = [0, 1, 2, 3].map(k => ecaille.element(k));
  const grad = e0.xy, coeur = e0.zw, bord = e1.x, X = e1.y, hauteur = e1.z, hasard = e1.w, q = e2.xyz, d = e2.w, t = e3.xyz, scut = e3.w;
  const hasard2 = fract(hasard.mul(17.31)), hasard3 = fract(hasard.mul(53.77));
  const amont = smoothstep(0.35, -0.55, X).mul(scut).toVar('amontPatte'), dessous = smoothstep(3.4, 0.7, p.y).toVar('dessousPatte');
  const pave = smoothstep(3.2, 5.2, p.y).toVar('pavePatte'); // tarse et cou-de-pied : pavage ; doigts et sole : tubercules
  // de loin, un pixel couvre plusieurs écailles : leur relief s'efface dans une rugosité équivalente
  const pixel = length(fwidth(p)).toVar('pixelPatte'), finesse = smoothstep(1.3, 0.3, pixel).toVar('finessePatte'), net = smoothstep(0.14, 0.04, pixel).toVar('nettetePatte');

  // bruits, du plus lent au plus fin ; ceux-ci se lisent sur la surface déplacée, sinon ils s'étireraient sur les bords abrupts
  const pr = positionGeometry.div(MM).toVar('peauDeplacee');
  const lent = mx_noise_float(p.mul(0.42)).toVar('bruitLent'), moyen = mx_noise_float(p.mul(1.9).add(7)).toVar('bruitMoyen');
  const fin = mx_noise_float(pr.mul(8.5)).toVar('bruitFin'), grain = mx_noise_float(pr.mul(27)).toVar('bruitGrain');
  // stries de la kératine, dans la longueur ; le repère est propre à chaque écaille : elles ne se prolongent pas dans la voisine
  const local = q.add(pr.sub(p)).add(hasard.mul(61)).toVar('localEcaille'), axial = t.mul(dot(q, t)).toVar('axialEcaille');
  const stries = mx_noise_float(local.sub(axial.mul(0.88)).mul(9)).toVar('striesEcaille'), veines = mx_noise_float(local.sub(axial.mul(0.72)).mul(2.6)).toVar('veinesEcaille');

  const plage = smoothstep(-0.6, 0.6, lent.add(moyen.mul(0.5)).add(hasard.sub(0.5).mul(0.3))).toVar('plagePoudre'); // la poudre se répartit par plages
  // sous les culottes, un duvet gris : entre deux plumes, on ne voit pas de peau
  const duvet = smoothstep(0.41, 0.67, plumes.add(fin.mul(0.13)).add(stries.mul(0.22))).toVar('duvetPatte');
  const interstice = smoothstep(1.10, 1.35, d.sub(X.sub(0.2).max(0).pow(2).mul(0.4))).mul(scut).mul(pave.oneMinus()).toVar('intersticePatte'); // entre scutelle et tubercules, comme dans le relief
  // 0 : au fond du sillon, ou sous la lèvre de l'écaille précédente ; la peau fine et le duvet n'en ont pas
  const evase = mix(mix(0.065, 0.11, dessous), mix(0.035, 0.22, amont), scut);
  const sillon = smoothstep(0, evase, bord).mul(interstice.mul(0.7).oneMinus()).max(duvet).max(cuticule).toVar('sillonPatte'), contact = smoothstep(0.75, 1, cuticule).toVar('contactPatte');

  // Sécheresse de la corne : sur les plaques, par plages, surtout devant ; sur le pavage, elle change d'une écaille à l'autre, et lentement le long de la jambe.
  const sec = Fn(() => {
    const plaque = smoothstep(-0.40, 0.70, lent.mul(1.3).add(moyen.mul(0.6)).add(hasard3.sub(0.5).mul(0.14)).add(smoothstep(0.55, 0.98, normalGeometry.x).mul(0.18)));
    const long = mx_noise_float(p.mul(vec3(0.20, 0.09, 0.20)).add(31)), pavage = smoothstep(-0.9, 1.1, long.mul(1.2).add(moyen.mul(0.35)).add(hasard3.sub(0.5).mul(1.1)));
    return mix(pavage.mul(0.75).add(0.15), plaque, scut).mul(1.35);
  })().toVar('secheressePatte');

  // Épaisseur de kératine, de 0 (le sang affleure) à 1 (corne claire). Une scutelle est mince au cœur, et son bord libre, sans
  // chair dessous, pâlit jusqu'au crème ; un tubercule est nacré. S'y ajoute la poudre des cornes sèches, qui s'effritent : sur le
  // tarse, surtout devant, elle blanchit le pourtour des plaques, d'où, de loin, des taches rouges dans une résille claire.
  const keratine = Fn(() => {
    const aval = smoothstep(-0.45, 0.75, X).toVar(), souffle = veines.mul(0.7).add(stries.mul(0.4)).add(1);
    const largeur = mix(0.20, 0.56, hasard2).mul(plage.mul(0.6).add(0.6)).mul(souffle).max(0.08), liset = smoothstep(largeur, 0.0, bord).mul(aval);
    const tranche = smoothstep(0.10, 0.02, bord.add(stries.mul(0.03))).mul(aval).mul(smoothstep(-0.75, 0.1, veines.add(hasard2)));
    const voile = hasard3.mul(hasard3).mul(mix(0.20, 0.07, pave)).add(plage.mul(0.06)).add(stries.mul(0.05)).add(veines.mul(0.07)).add(X.mul(0.09)).sub(0.08).mul(R.poudre).max(0);
    const tuile = voile.add(liset.mul(mix(0.50, 0.80, plage)).mul(pave.oneMinus())).add(tranche.mul(0.35)).mul(interstice.mul(0.85).oneMinus());
    const nacre = d.mul(d).clamp().oneMinus().mul(0.30).add(hasard2.mul(hasard2).mul(0.34)).add(plage.mul(0.14)).add(0.17);
    const joint = hasard2.mul(0.20).add(flanc.mul(0.14)).add(plage.mul(0.08)).add(0.04);

    const resille = bord.add(moyen.mul(0.14)).add(veines.mul(0.12)).div(sec.mul(mix(0.24, 0.66, scut)).add(0.08)).clamp().oneMinus().mul(sec.mul(0.35).add(0.42));
    const isolees = smoothstep(0.45, 1, hasard3).mul(scut).mul(0.10); // quelques plaques plus sèches que les autres
    const densite = resille.mul(pave).add(plage.mul(0.10)).add(isolees).mul(R.poudre).clamp().toVar();
    // la densité de la poudre se lit telle quelle de loin ; de près, elle se résout en grains et en pellicules
    const seuil = densite.mul(-1.2).add(0.6).toVar(), grains = fin.mul(0.38).add(grain.mul(0.42)).add(stries.mul(0.62));
    const poudre = mix(densite, smoothstep(seuil.sub(0.34), seuil.add(0.34), grains), net.mul(mix(0.40, 0.70, scut))).mul(0.68);
    return mix(mix(nacre, joint, pave), tuile, scut).add(poudre).add(grain.mul(mix(0.13, 0.05, scut))).add(fin.mul(mix(0.08, 0.02, scut))).clamp();
  })().toVar('keratinePatte');

  // saleté : terre tassée dans les creux (x), poussière claire au ras du sol (y)
  const crasse = Fn(() => {
    const ou = smoothstep(-0.30, 0.55, moyen.mul(0.9).add(lent.mul(0.7)).add(fin.mul(0.4))), dose = mix(mix(0.25, mix(0.6, 0.25, pave), scut), 1, dessous);
    const creuse = smoothstep(mix(0.11, 0.28, scut), 0.02, bord).mul(mix(1, amont, scut)).mul(ou).mul(dose);
    const bas = smoothstep(3.0, 0.3, p.y.add(moyen.mul(1.1)).add(lent)).mul(smoothstep(-0.4, 0.5, fin.mul(0.6).add(moyen)).mul(0.45).add(0.35)).mul(mix(1, 0.6, scut));
    return vec2(creuse.mul(1.3), bas.mul(1.5)).mul(R.salete).clamp().mul(contact.oneMinus());
  })().toVar('crassePatte');

  m.colorNode = Fn(() => {
    // du sang sous une peau mince à la corne claire ; sous les doigts, la peau tire sur le saumon
    const ton = smoothstep(-0.9, 0.9, lent.mul(0.8).add(moyen.mul(0.35)).add(veines.mul(0.6)).add(stries.mul(0.25)).add(hasard.sub(0.5).mul(0.9)));
    const peau = mix(vec3(0.49, 0.148, 0.136), vec3(0.48, 0.102, 0.122), scut.max(pave)), corne = mix(vec3(0.62, 0.43, 0.39), vec3(0.62, 0.485, 0.455), pave);
    const c = mix(vec3(0.17, 0.0045, 0.018), vec3(0.33, 0.016, 0.041), ton).toVar();
    c.assign(mix(c, peau, smoothstep(0, 0.55, keratine)));
    c.assign(mix(c, corne.mul(fin.add(moyen).mul(0.12).add(1)), smoothstep(0.45, 1.15, keratine)));
    c.assign(mix(c, vec3(0.30, 0.130, 0.132), jointure.mul(0.22).mul(plage))); // articulations plus grises
    // au fond des sillons affleure la peau vive, rougie par les rebonds ; sur le tarse, la poudre les comble
    c.assign(mix(c.mul(vec3(0.60, 0.40, 0.37)).add(vec3(0.060, 0.006, 0.009)), c, sillon.max(pave.mul(sec.mul(0.3).add(0.55)))));
    // peau fine qui borde la griffe : ridée dans sa longueur, sèche et blanchie à son bord
    const rides = stries.mul(0.35).mul(contact.oneMinus()), pele = smoothstep(0.55, 1.15, cuticule.add(rides).add(fin.mul(0.25))).max(contact);
    c.assign(mix(c, mix(vec3(0.53, 0.30, 0.265).mul(rides.add(1)), teintePellicule(fin, rides), pele), smoothstep(0.1, 0.8, cuticule).mul(contact.mul(0.15).add(0.85))));
    c.assign(mix(c, vec3(0.345, 0.255, 0.202).mul(fin.mul(0.3).add(1)), crasse.y.mul(0.80)));
    c.assign(mix(c, vec3(0.135, 0.085, 0.052), crasse.x.mul(0.75)));
    If(duvet.greaterThan(0), () => { // duvet : de longs fils très fins, rassemblés en mèches le long de la jambe
      const poil = vec3(-0.38, -0.92, 0), long = poil.mul(dot(pr, poil)), fils = mx_noise_float(pr.sub(long.mul(0.95)).mul(26)).mul(net);
      const meches = mx_noise_float(pr.sub(long.mul(0.84)).mul(6)).add(mx_noise_float(pr.sub(long.mul(0.7)).mul(1.7)).mul(0.6));
      c.assign(mix(c, mix(vec3(0.255, 0.262, 0.275), vec3(0.41, 0.42, 0.44), smoothstep(-0.55, 0.65, fils.mul(0.85).add(meches.mul(0.6)))), duvet));
    });
    return vec4(c, 1);
  })();
  const cire = mix(0.36, 0.22, scut).sub(net.mul(0.05)).add(keratine.mul(0.16)).add(hasard3.mul(0.07)).add(fin.mul(0.05)).max(cuticule.mul(0.66));
  m.roughnessNode = mix(mix(cire, 0.55, finesse.oneMinus().mul(0.7)), 0.92, crasse.x.max(crasse.y).max(duvet).mul(0.85));
  // au fond des sillons, contre leurs parois et dans la gouttière des tendons, plus de ciel à refléter
  const cache = max(smoothstep(0.5, 1.4, length(grad)).mul(cuticule.oneMinus()), sillon.oneMinus()).mul(0.8).mul(finesse);
  m.specularIntensityNode = cache.oneMinus().mul(creux.mul(0.7).oneMinus());

  // occlusion : fond des sillons, proximité du sol, et creux du pied à demi-dose, car l'occlusion en espace écran les voit aussi
  const sol = exp(positionWorld.y.max(0).div(-0.022)).mul(normalWorldGeometry.y.oneMinus().mul(0.5)).toVar('solPatte');
  m.cavite = mix(1, mix(mix(0.76, 0.90, pave), 1, sillon), R.relief.mul(cuticule.oneMinus())).toVar('cavitePatte');
  m.aoNode = creux.mul(0.5).oneMinus().mul(mix(0.76, 1, sillon)).mul(m.cavite).mul(sol.mul(0.7).oneMinus());

  m.normalNode = Fn(() => {
    // le grain brise les reflets ; il s'éteint avant de tomber sous le pixel, où il scintillerait
    const large = mx_noise_vec3(pr.mul(2.6)).mul(0.080), serre = mx_noise_vec3(pr.mul(13)).mul(mix(0.11, 0.036, scut)).mul(net);
    const infime = mx_noise_vec3(pr.mul(36)).mul(mix(0.06, 0.028, scut)).mul(smoothstep(0.05, 0.015, pixel));
    const peau = large.add(serre).add(infime).toVar(), rides = stries.mul(net).mul(mix(0.065, 0.2, cuticule));
    const g = grad.mul(R.relief).mul(cuticule.max(duvet).oneMinus()), penche = mix(0.42, mix(0.08, 0.16, pave), scut).mul(cuticule.oneMinus()); // aucune écaille n'est posée tout à fait à plat
    const gt = g.x.add(dot(peau, t0)).add(hasard2.sub(0.5).mul(penche)), gb = g.y.add(dot(peau, b0)).add(hasard3.sub(0.5).mul(penche)).add(rides);
    return normalize(N.sub(T.mul(gt).add(Tb.mul(gb)).mul(finesse)));
  })();

  // ce que lit `ModelePeau`
  m.sangNode = vec3(0.95, 0.10, 0.05).mul(cuticule.oneMinus()); // teinte de la lumière qui a traversé la chair ; la corne, sous la peau fine, l'arrête
  m.translucidite = R.translucidite;
  m.finesse = finesse.mul(R.relief).mul(cuticule.max(duvet).oneMinus()).clamp();
  m.distBord = bord;
  m.versBord = T.mul(coeur.x).add(Tb.mul(coeur.y)).negate();
  m.marche = mix(0.05, mix(0.03, 0.21, amont), scut).sub(hauteur); // de combien l'écaille voisine dépasse
  m.duvet = duvet;
  m.lustre = float(LUSTRE);
  ombrer(m, R, duvet.mul(0.09));
  // les ombres de contact en espace écran prennent le relief des écailles pour des obstacles ; la carte d'ombre suffit ici
  m.contextNode = context({ shadow: null });
  return m;
}

function materiauGriffe(R) {
  const m = new MateriauPeau(R);
  m.name = 'Griffes';
  const g = interpoler('infoG', 'vec4'), t = g.x, b = g.y, doigt = g.z, chair = g.w, p = attribute('position', 'vec3').div(MM); // abscisse, tour, doigt, distance à la chair
  // stries de croissance dans la longueur, rayures du sol, pointe usée, racine plus mince où la chair transparaît, terre sèche
  const stries = mx_noise_float(vec3(b.mul(46), t.mul(2.2), doigt.mul(9))).toVar(), grain = mx_noise_float(p.mul(8.5)).toVar(), contact = smoothstep(0.2, 0, chair).toVar();
  const rayer = (x, y, n) => smoothstep(0.30, 0.85, mx_noise_float(vec3(x, y, doigt.mul(5).add(n)))); // étirées en biais : x le long, y en travers
  const rayures = rayer(t.mul(5).add(b.mul(7)), b.mul(150).sub(t.mul(46)), 0).max(rayer(t.mul(4).sub(b.mul(5)), b.mul(125).add(t.mul(28)), 3)).mul(smoothstep(-0.3, 0.4, grain)).toVar();
  const use = smoothstep(0.78, 1.0, t.add(grain.mul(0.06))).toVar(), racine = smoothstep(1.5, -0.1, chair.add(grain.mul(0.35))).toVar();
  // la peau sèche reste collée à la corne en une pellicule au bord effrangé, qui s'éclaire comme elle
  const pellicule = smoothstep(0.46, 0.02, chair.add(stries.mul(0.22).add(grain.mul(0.16)).mul(contact.oneMinus()))).toVar();
  m.translucidite = R.translucidite.mul(pellicule);
  const mottes = mx_noise_float(p.mul(2.7)).mul(0.5).add(mx_noise_float(p.mul(19)).mul(0.7)).add(0.1).clamp(), poussiere = smoothstep(0.75, 0.0, t).mul(mottes).mul(0.5).mul(R.salete).mul(contact.oneMinus()).toVar();
  m.colorNode = Fn(() => {
    const c = mix(vec3(0.0075, 0.0068, 0.0074), vec3(0.017, 0.0148, 0.0142), stries.mul(0.5).add(0.5)).toVar();
    c.assign(mix(c, vec3(0.13, 0.095, 0.065), use.mul(0.65)));
    c.assign(mix(c, vec3(0.135, 0.088, 0.074), racine.mul(racine).mul(0.8)));
    c.assign(mix(c, vec3(0.15, 0.135, 0.12), rayures.mul(0.26)));
    c.assign(mix(c, teintePellicule(grain, stries.mul(0.5).mul(contact.oneMinus())), pellicule.mul(contact.mul(0.1).add(0.9))));
    return vec4(mix(c, vec3(0.25, 0.21, 0.165), poussiere.mul(0.30)), 1);
  })();
  m.roughnessNode = float(0.26).add(stries.mul(0.06)).add(use.mul(0.2)).add(rayures.mul(0.22)).add(racine.mul(0.16)).add(pellicule.mul(0.25)).add(poussiere.mul(0.6)).min(0.9);
  m.normalNode = Fn(() => {
    const N = normalViewGeometry, T = normalize(tangentView.sub(N.mul(dot(N, tangentView))));
    return normalize(N.add(cross(N, T).mul(stries.mul(pellicule.mul(0.11).add(0.09)))).add(mx_noise_vec3(p.mul(11)).mul(0.04)));
  })();
  ombrer(m, R, pellicule.mul(0.01));
  return m;
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. Les deux pattes, liées au squelette
// ─────────────────────────────────────────────────────────────────────────────
function relier(geometrie, materiau, squelette, nom) {
  const mesh = new THREE.SkinnedMesh(geometrie, materiau);
  mesh.name = nom; mesh.bindMode = 'detached'; mesh.bind(squelette.skeleton, new THREE.Matrix4());
  mesh.frustumCulled = false; mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}
/** Hauteur du champ (mm), à la distance des pattes, au-delà de laquelle la dernière subdivision, plus fine que le pixel, coûterait sans rien montrer. */
const CHAMP_LOINTAIN = 200, _oeil = new THREE.Vector3(), _pied = new THREE.Vector3();
/** Met bout à bout le tableau `cle` des deux pattes ; `adresses(m)` : pour des indices, nombre d'éléments qu'une patte leur donne à adresser. */
function joindre(morceaux, cle, Type, adresses = () => 0) {
  const t = new Type(morceaux.reduce((s, m) => s + m[cle].length, 0));
  let o = 0, base = 0;
  for (const m of morceaux) { const l = m[cle]; for (let i = 0; i < l.length; i++) t[o++] = l[i] + base; base += adresses(m); }
  return t;
}

/**
 * Les deux pattes de l'oiseau, prêtes à être ajoutées à la scène. Elles naissent par petites étapes : chaque `yield` laisse respirer la page.
 * @param {import('./squelette.js').Squelette} squelette
 * @param {{ graine?: number }} [options]  `graine` : tirage des écailles. L'environnement est celui de la scène (`scene.environment` et son intensité), comme pour les plumes.
 * @returns {THREE.Group}  `userData.reglages` : uniformes modifiables en direct
 */
export function* modelerPattes(squelette, { graine = 5 } = {}) {
  const formes = [creerForme('D'), creerForme('G')], griffes = formes.map(construireGriffes), peaux = []; yield;
  for (const [i, F] of formes.entries()) { peaux.push(yield* construirePeau(F, graine + i), construireManchon(F)); yield; } // une seule géométrie, un seul appel de dessin
  const R = creerReglages(squelette), groupe = new THREE.Group(), Simple = THREE.BufferAttribute, Tresse = THREE.InterleavedBufferAttribute;
  groupe.name = 'Pattes';

  const T = joindre(peaux, 'T', Float32Array), germes = storage(new THREE.StorageBufferAttribute(T, 4), 'vec4', T.length / 4).toReadOnly().setName('ecaillesPattes');
  const g = new THREE.BufferGeometry(), infos = new THREE.InterleavedBuffer(joindre(peaux, 'infos', Float32Array), 7);
  const voisins = new THREE.InterleavedBuffer(joindre(peaux, 'voisins', Uint16Array, p => p.T.length / G_F), NB_VOISINS);
  g.setAttribute('position', new Simple(joindre(peaux, 'position', Float32Array), 3));
  g.setAttribute('normal', new Simple(joindre(peaux, 'normale', Float32Array), 3));
  g.setAttribute('tangent', new Simple(joindre(peaux, 'tangente', Float32Array), 4));
  g.setAttribute('infoA', new Tresse(infos, 4, 0)); g.setAttribute('infoB', new Tresse(infos, 3, 4));
  g.setAttribute('voisA', new Tresse(voisins, 4, 0)); g.setAttribute('voisB', new Tresse(voisins, 4, 4));
  g.setAttribute('skinIndex', new Simple(joindre(peaux, 'si', Uint16Array), 4));
  g.setAttribute('skinWeight', new Simple(joindre(peaux, 'sw', Float32Array), 4));
  // les triangles de près, puis ceux de loin : on dessine l'une ou l'autre plage
  const [pres, loin] = ['idx', 'idxLoin'].map(cle => joindre(peaux, cle, Uint32Array, p => p.position.length / 3)), indices = new Uint32Array(pres.length + loin.length);
  indices.set(pres); indices.set(loin, pres.length);
  g.setIndex(new Simple(indices, 1)); g.setDrawRange(0, pres.length);

  const h = new THREE.BufferGeometry();
  h.setAttribute('position', new Simple(joindre(griffes, 'pos', Float32Array), 3));
  h.setAttribute('normal', new Simple(joindre(griffes, 'nor', Float32Array), 3));
  h.setAttribute('tangent', new Simple(joindre(griffes, 'tan', Float32Array), 4));
  h.setAttribute('infoG', new Simple(joindre(griffes, 'inf', Float32Array), 4));
  h.setAttribute('skinIndex', new Simple(joindre(griffes, 'si', Uint16Array), 4));
  h.setAttribute('skinWeight', new Simple(joindre(griffes, 'sw', Float32Array), 4));
  h.setIndex(new Simple(joindre(griffes, 'idx', Uint32Array, p => p.pos.length / 3), 1));

  const peau = relier(g, materiauPeau(germes, R), squelette, 'Peau des pattes');
  peau.onBeforeRender = (rendu, scene, camera) => { // l'appareil décide ; les cartes d'ombre, à projection orthographique, suivent son choix
    if (!camera.isPerspectiveCamera) return;
    _oeil.setFromMatrixPosition(camera.matrixWorld);
    let recul = Infinity;
    for (const c of ['D', 'G']) recul = Math.min(recul, _pied.copy(REPOS.pied[c]).applyMatrix4(squelette.matrices[OS['pied' + c]]).distanceTo(_oeil));
    const deLoin = 2 * recul / camera.projectionMatrix.elements[5] > CHAMP_LOINTAIN * MM;
    g.setDrawRange(deLoin ? pres.length : 0, deLoin ? loin.length : pres.length);
  };
  groupe.add(peau, relier(h, materiauGriffe(R), squelette, 'Griffes'));
  groupe.userData.reglages = R;
  return groupe;
}

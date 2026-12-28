// ─────────────────────────────────────────────────────────────────────────────
// La ville : quais, façades, toits de zinc, platanes, pont, péniches.
//
// De la vraie géométrie, en mètres, éclairée par le soleil et par le ciel de
// l'atmosphère, projetée directement en panorama. Rien ici n'est destiné à être vu
// net de près : à travers l'objectif chaque point devient un disque de 5 m de large.
// Ce qui compte est donc la JUSTESSE des valeurs et leur variété à toutes les échelles :
// ombres sous les frondaisons, vitres sombres, enduits inégaux, éclats de feuilles.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, Discard, attribute, varying, instanceIndex, instancedArray, uniform, uniformArray, vec2, vec3, vec4, float, int, uint,
  abs, max, mix, smoothstep, step, select, dot, cross, normalize, reflect, pow, sqrt, exp, fract, sin, cos, length, atan, sign,
} from 'three/tsl';
import { OEIL, EAU, RUE, alea, alea4, Ombre } from './lointain-outils.js';

const T = { UNI: 0, FACADE: 1, ZINC: 2, MUR: 3, ECORCE: 4, SOL: 5, VITRE: 6, PIGNON: 7, LUCARNE: 8, BLOC: 9, ARCHE: 10, TOILE: 11 };
const QUAI = 120, MUR = 130, FACADES = 156, PROCHE = -46; // plans parallèles au fleuve (z)
const FEUILLES_PAR_BLOC = 64, NB_MASSES = 24, MAX_ARBRES = 400, MAX_BLOCS = 50000; // réserves de la carte graphique

const lin = (h, k = 1) => { const c = new THREE.Color(h); return [c.r * k, c.g * k, c.b * k]; };
const PATINE = 0.80; // poussière et salissures : un calcaire ravalé renvoie la moitié de la lumière, un mur de quai un peu moins
const PIERRES = ['#dccfb6', '#d8cbb2', '#cfc3ac', '#e2d7c0', '#cebfa2', '#e6ddca', '#c9beac', '#dacaa9'].map(h => lin(h, PATINE));
const DOREES = ['#e0cba6', '#dcc398', '#e4d3b2', '#d8be94'].map(h => lin(h, PATINE)); // face à la caméra principale : le calcaire le plus chaud
const ENDUITS = ['#e3dccb', '#d8c9ac', '#cfa98a', '#dcd3c3', '#c8b9a6'].map(h => lin(h, PATINE));
const STORES = ['#1f3f31', '#23364f', '#8f6f34', '#5a2420', '#c9b48a', '#2e4a44', '#3a3a3c'].map(h => lin(h));
const CARROSSERIES = ['#d8dadb', '#23262b', '#7e848a', '#a9adb0', '#3a4a63', '#8b2b27', '#e6e4de', '#15171a', '#5d6166', '#b9a98a'].map(h => lin(h));
const CLAIRES = ['#d8dadb', '#8f979d', '#a9adb0', '#4d6284', '#8b2b27', '#e6e4de', '#7c8188', '#b9a98a', '#5c7468'].map(h => lin(h)); // au premier plan, pas de masse noire derrière l'oiseau
const PROMENEURS = ['#c9b48f', '#8fa0b3', '#d9d2c4', '#9a8a78', '#b98f5c', '#7f8c86', '#6f7f96', '#a7a29a', '#c7b7a6', '#8d6f5c'].map(h => lin(h)); // de même pour les hauts des passants proches
const PANTALONS = ['#46536b', '#5d4b3b', '#4b535c', '#6a5a45', '#3f4a5c', '#75654f', '#565049', '#4a5a6e', '#5f5547', '#6d5642'].map(h => lin(h)); // les jambes, plus sombres : d'un seul ton, une silhouette floue n'est qu'un fantôme
const VETEMENTS = ['#2b3040', '#5c3a34', '#b5a88e', '#394a3a', '#c9c4ba', '#4f5d73', '#8c7a5a', '#26272b', '#7d4a3c', '#a89468'].map(h => lin(h));

const FLEURS = ['#f2ece0', '#e9c9d2', '#d98a3a', '#c7432f', '#e8d06a', '#b48cc4'].map(h => lin(h));

// ── Constructeur ─────────────────────────────────────────────────────────────
class Batisseur {
  constructor(max = 220000) {
    this.P = new Float32Array(max * 3); this.N = new Float32Array(max * 3); this.C = new Float32Array(max * 4);
    this.L = new Float32Array(max * 4); this.R = new Float32Array(max * 2); this.I = new Uint32Array(max * 2);
    this.n = 0; this.ni = 0;
  }
  sommet(p, n, m, u, v) {
    const i = this.n++;
    this.P[i * 3] = p[0]; this.P[i * 3 + 1] = p[1]; this.P[i * 3 + 2] = p[2];
    this.N[i * 3] = n[0]; this.N[i * 3 + 1] = n[1]; this.N[i * 3 + 2] = n[2];
    this.C.set(m.c, i * 4); this.C[i * 4 + 3] = m.e ?? 0;
    this.L[i * 4] = u; this.L[i * 4 + 1] = v; this.L[i * 4 + 2] = m.w ?? 0; this.L[i * 4 + 3] = m.g ?? 0;
    this.R[i * 2 + 1] = m.t;
    return i;
  }
  /** Face plane a, b, c, d (sens direct vu de l'extérieur ; ab horizontal), découpée selon sa taille angulaire. */
  face(a, b, c, d, m, [u0, v0, u1, v1] = [0, 0, 1, 1]) {
    const e = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], f = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    let n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
    const l = Math.hypot(...n) || 1; n = n.map(x => x / l);
    const dist = Math.max(1, Math.min(...[a, b, c, d].map(p => Math.hypot(p[0], p[1] - OEIL.y, p[2]))));
    const nu = Math.min(40, Math.max(1, Math.ceil(Math.hypot(...e) / dist / 0.05))), nv = Math.min(24, Math.max(1, Math.ceil(Math.hypot(...f) / dist / 0.05)));
    const i0 = this.n, q = [0, 0, 0];
    for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
      const s = i / nu, t = j / nv;
      for (let k = 0; k < 3; k++) q[k] = (a[k] * (1 - s) + b[k] * s) * (1 - t) + (d[k] * (1 - s) + c[k] * s) * t;
      this.sommet(q, n, m, u0 + (u1 - u0) * s, v0 + (v1 - v0) * t);
    }
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const k = i0 + j * (nu + 1) + i; this.I.set([k, k + 1, k + nu + 2, k, k + nu + 2, k + nu + 1], this.ni); this.ni += 6; }
  }
  /** Boîte dans un repère local { O, U (largeur), W (vers l'extérieur) } ; bornes [u0, u1] × [v0, v1] × [w0, w1]. */
  boite(r, [u0, u1], [v0, v1], [w0, w1], m, { faces = 'avghd', ...autres } = {}) {
    const p = (u, v, w) => r.p(u, v, w), du = u1 - u0, dw = w1 - w0;
    if (faces.includes('a')) this.face(p(u0, v0, w1), p(u1, v0, w1), p(u1, v1, w1), p(u0, v1, w1), autres.a ?? m, [u0, v0, u1, v1]);
    if (faces.includes('v')) this.face(p(u1, v0, w0), p(u0, v0, w0), p(u0, v1, w0), p(u1, v1, w0), autres.v ?? m, [0, v0, du, v1]);
    if (faces.includes('d')) this.face(p(u1, v0, w1), p(u1, v0, w0), p(u1, v1, w0), p(u1, v1, w1), autres.d ?? m, [0, v0, dw, v1]);
    if (faces.includes('g')) this.face(p(u0, v0, w0), p(u0, v0, w1), p(u0, v1, w1), p(u0, v1, w0), autres.g ?? m, [0, v0, dw, v1]);
    if (faces.includes('h')) this.face(p(u0, v1, w1), p(u1, v1, w1), p(u1, v1, w0), p(u0, v1, w0), autres.h ?? m, [u0, 0, u1, dw]);
  }
  /** Regroupe un objet et le raccorde à la couture du panorama (dédoublé s'il la traverse). Retiré, il a quand même fait ses tirages au sort : le reste de la ville ne bouge pas. */
  objet(f, garder = true) {
    const i0 = this.n, k0 = this.ni; f();
    if (!garder) { this.n = i0; this.ni = k0; }
    const i1 = this.n, k1 = this.ni; if (i1 === i0) return;
    let x = 0, z = 0; for (let i = i0; i < i1; i++) { const l = Math.hypot(this.P[i * 3], this.P[i * 3 + 2]) || 1; x += this.P[i * 3] / l; z += this.P[i * 3 + 2] / l; }
    const ref = Math.atan2(z, x); let etendue = 0;
    for (let i = i0; i < i1; i++) { this.R[i * 2] = ref; const d = Math.atan2(this.P[i * 3 + 2], this.P[i * 3]) - ref; etendue = Math.max(etendue, Math.abs(d - 2 * Math.PI * Math.round(d / (2 * Math.PI)))); }
    if (Math.abs(ref) + etendue < Math.PI) return;
    const dec = this.n - i0;
    this.P.copyWithin(i1 * 3, i0 * 3, i1 * 3); this.N.copyWithin(i1 * 3, i0 * 3, i1 * 3); this.C.copyWithin(i1 * 4, i0 * 4, i1 * 4); this.L.copyWithin(i1 * 4, i0 * 4, i1 * 4); this.R.copyWithin(i1 * 2, i0 * 2, i1 * 2);
    for (let i = i1; i < i1 + dec; i++) this.R[i * 2] = ref - Math.sign(ref) * 2 * Math.PI;
    for (let k = k0; k < k1; k++) this.I[this.ni++] = this.I[k] + dec;
    this.n += dec;
  }
  geometrie() {
    const g = new THREE.BufferGeometry(), n = this.n, at = (nom, t, k) => g.setAttribute(nom, new THREE.BufferAttribute(t.slice(0, n * k), k));
    at('position', this.P, 3); at('normal', this.N, 3); at('aCouleur', this.C, 4); at('aLocal', this.L, 4); at('aRef', this.R, 2);
    g.setIndex(new THREE.BufferAttribute(this.I.slice(0, this.ni), 1));
    return g;
  }
}

/** Repère local posé au sol : u vers la droite de qui regarde la face, w vers lui. */
const repere = (x, y, z, angle) => { const c = Math.cos(angle), s = Math.sin(angle); return { p: (u, v, w) => [x + u * c + w * s, y + v, z - u * s + w * c] }; };
const VERS_NOUS = Math.PI, VERS_FLEUVE = 0; // orientation des faces : rive d'en face, rive proche

// ── Implantation ─────────────────────────────────────────────────────────────
/**
 * Dispose la ville pour une direction de soleil donnée. Une trouée s'ouvre dans l'azimut
 * du soleil s'il est plus bas que les toits : l'oiseau doit réellement être au soleil.
 * Le travail rend la main (`yield`) après chaque objet : on peut le répartir sur plusieurs images.
 */
function* implanter(S, graine, b) {
  const r = alea(graine), arbres = [], sources = [], rideau = [], entre = (a, c) => a + (c - a) * r(), choix = t => t[Math.floor(r() * t.length)];
  const azS = Math.atan2(S.z, S.x), elS = Math.asin(S.y); let plants = 0;
  /** Hauteur (au-dessus du parapet) permise en (x, z) pour ne pas masquer le soleil. Au-delà de la marge elle remonte en pente continue : quand il tourne, les arbres ne changent pas de taille d'un coup. */
  const plafond = (x, z, marge) => {
    let d = Math.atan2(z, x) - azS; d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
    const angle = elS - 0.045 + Math.max(0, Math.abs(d) - marge);
    return angle < 1.5 ? OEIL.y + Math.hypot(x, z) * Math.tan(angle) : Infinity;
  };

  const immeuble = (x, z, orientation, L, H, g, { brut = false, dore = false, garder = true } = {}) => b.objet(() => {
    const q = repere(x, RUE, z, orientation), D = entre(11, 14), pierre = dore ? choix(DOREES) : r() < 0.82 ? choix(PIERRES) : choix(ENDUITS), k = entre(0.88, 1.08), c = pierre.map(v => v * k);
    const m = { t: T.FACADE, c, w: L, g }, hb = entre(2.7, 3.5), db = entre(0.9, 1.5), zinc = r() < 0.72 ? lin('#8d979f') : lin('#565c66'), mz = { t: T.ZINC, c: zinc, g };
    b.face(q.p(0, 0, 0), q.p(L, 0, 0), q.p(L, H, 0), q.p(0, H, 0), m, [0, 0, L, H]);
    const mp = { t: T.PIGNON, c: c.map(v => v * 0.92), g };
    b.face(q.p(L, 0, 0), q.p(L, 0, -D), q.p(L, H + hb, -D), q.p(L, H, 0), mp, [0, 0, D, H]);
    b.face(q.p(0, 0, -D), q.p(0, 0, 0), q.p(0, H, 0), q.p(0, H + hb, -D), mp, [0, 0, D, H]);
    b.face(q.p(0, H, 0), q.p(L, H, 0), q.p(L, H + hb, -db), q.p(0, H + hb, -db), mz, [0, 0, L, Math.hypot(hb, db)]);
    b.face(q.p(0, H + hb, -db), q.p(L, H + hb, -db), q.p(L, H + hb + 1.5, -D / 2), q.p(0, H + hb + 1.5, -D / 2), { ...mz, e: 0.4 }, [0, 0, L, D / 2]);
    b.boite(q, [0, L], [H - 0.4, H], [0, 0.45], { t: T.UNI, c: c.map(v => v * 1.05) }, { faces: 'agdh' });
    if (brut) return;
    const nb = Math.round(L / entre(2.7, 3.2)), pas = L / nb, un = r() < 0.6 ? 1 : 2;
    for (let i = 0; i < nb; i += un) { const uc = (i + 0.5) * pas; b.boite(q, [uc - 0.62, uc + 0.62], [H + 0.35, H + 2.35], [-1.0, -0.05], { t: T.UNI, c: zinc }, { faces: 'agdh', a: { t: T.LUCARNE, c: c.map(v => v * 1.05), w: uc, g } }); }
    // souches de cheminées sur les murs mitoyens, mitrons en terre cuite
    for (const u of [0.15, L - 0.55]) {
      const w1 = -entre(1.6, 2.6), w0 = w1 - entre(2.2, 5), hs = H + hb + entre(1.4, 3.2), mc = { t: T.PIGNON, c: choix(ENDUITS).map(v => v * 0.8), g: g + 7 };
      b.boite(q, [u, u + 0.5], [H - 0.5, hs], [w0, w1], mc);
      const np = Math.floor((w1 - w0) / 0.42);
      for (let i = 0; i < np; i++) { const w = w0 + 0.25 + i * 0.42, h = entre(0.45, 0.9); b.boite(q, [u + 0.12, u + 0.36], [hs, hs + h], [w, w + 0.24], { t: T.UNI, c: lin(r() < 0.75 ? '#b5663f' : '#8d8a84') }, { faces: 'agd' }); }
    }
    // stores des boutiques
    for (let i = 0; i < nb; i += 2) if (r() < 0.42) {
      const cs = choix(STORES), u0 = i * pas + 0.15, u1 = Math.min(L, (i + 2) * pas) - 0.15;
      b.face(q.p(u0, 2.7, 1.25), q.p(u1, 2.7, 1.25), q.p(u1, 3.7, 0.05), q.p(u0, 3.7, 0.05), { t: T.TOILE, c: cs.map(v => Math.min(1, v * 1.6 + 0.02)), g: g + i }, [u0, 0, u1, 1.5]);
    }
  }, garder);

  const rangee = function* (x0, x1, z, orientation, n0, { rue = 95 } = {}) {
    let x = x0, g = n0, depuis = 0;
    while (x < x1) {
      const L = entre(13, 25), brut = Math.abs(x) > 260;
      const debut = orientation === VERS_NOUS ? x + L : x; // la face se lit de gauche à droite
      const p = Math.min(plafond(x, z, 0.16), plafond(x + L, z, 0.16), plafond(x + L / 2, z, 0.16)) - RUE - 5.5, H = Math.min(entre(15.4, 19.4), p), garder = p > 6;
      immeuble(debut, z, orientation, L, H, (g = (g * 37 + 11) % 997), { brut, garder, dore: orientation === VERS_NOUS && x + L > -46 && x < 46 }); if (garder) rideau.push([x, x + L, z, RUE + H + 4.6]);
      x += L; depuis += L; yield;
      if (depuis > rue && r() < 0.6) { x += entre(9, 14); depuis = 0; }
    }
  };

  /** Platane : tronc, charpentières, et description de la frondaison pour le processeur graphique. */
  const arbre = (x, y, z, H, R, o = {}) => {
    const dist = Math.hypot(x, z), k = Math.min(1, (plafond(x, z, 0.13 + R / Math.max(8, dist)) - y) / H), garder = H * k >= 4;
    H *= k; R *= k; // dans la trouée du soleil, un arbre plus jeune, ou pas d'arbre du tout
    const hb = o.nu ? o.nu * k : H * entre(0.24, 0.3), penche = [entre(-0.5, 0.5), entre(-0.5, 0.5)];
    const f = { x: x + penche[0], y, z: z + penche[1], H, R, hb, taille: Math.max(0.15, 0.00175 * dist) * (o.grain ?? 1), jaune: o.jaune ?? entre(0.05, 0.45), graine: ++plants, clair: entre(0.8, 1.2), dense: o.dense ?? entre(0.85, 1.15), dist };
    if (garder) arbres.push(f);
    b.objet(() => {
      const me = { t: T.ECORCE, c: lin('#9a9078'), g: f.graine }, n = dist < 60 ? 8 : 5;
      const branche = (a, c, ra, rc) => { // cône tronqué
        const ax = new THREE.Vector3(c[0] - a[0], c[1] - a[1], c[2] - a[2]), l = ax.length(); ax.normalize();
        const e1 = new THREE.Vector3(ax.y, -ax.x, 0.001).normalize(), e2 = ax.clone().cross(e1);
        const pt = (o0, ray, t) => [o0[0] + (e1.x * Math.cos(t) + e2.x * Math.sin(t)) * ray, o0[1] + (e1.y * Math.cos(t) + e2.y * Math.sin(t)) * ray, o0[2] + (e1.z * Math.cos(t) + e2.z * Math.sin(t)) * ray];
        for (let i = 0; i < n; i++) { const t0 = i / n * 2 * Math.PI, t1 = (i + 1) / n * 2 * Math.PI; b.face(pt(a, ra, t0), pt(a, ra, t1), pt(c, rc, t1), pt(c, rc, t0), me, [i / n * 2, 0, (i + 1) / n * 2, l]); }
      };
      const r0 = 0.017 * H + 0.06, fourche = [x + penche[0] * 0.6, y + hb * 1.05, z + penche[1] * 0.6];
      branche([x, y, z], fourche, r0 * 1.15, r0 * 0.85);
      const nc = dist < 200 ? 5 : 3;
      for (let i = 0; i < nc; i++) { const t = (i + r() * 0.6) / nc * 2 * Math.PI, k = entre(0.45, 0.75); branche(fourche, [f.x + Math.cos(t) * R * k, y + hb + (H - hb) * entre(0.45, 0.75), f.z + Math.sin(t) * R * k], r0 * 0.55, r0 * 0.16); }
    }, garder);
  };

  /** Arbuste : une frondaison qui part du sol, aux feuilles plus petites. */
  const buisson = (x, z, H, R, o = {}) => arbres.push({ x, y: RUE - 0.3 * H, z, H: H * 1.3, R, hb: 0, taille: 0.085, jaune: entre(0, 0.3), graine: ++plants, clair: entre(0.8, 1.2), dense: 1, dist: Math.hypot(x, z), ...o });

  /** Point susceptible de renvoyer le soleil : vitre, chrome, hublot. */
  const brillant = (x, y, z, genre = 'verre') => { if (z < -5 || (z > 60 && !(x > -15 && x < 3.5 && y > -6))) sources.push({ x, y, z, genre }); }; // rien derrière la tête de l'oiseau dans la vue principale

  const voiture = (x, y, z, angle, c = choix(CARROSSERIES)) => { brillant(x + entre(-1.8, 1.8), y + entre(0.8, 1.45), z - 0.8); return b.objet(() => {
    const q = repere(x, y, z, angle), L = entre(3.9, 4.6), m = { t: T.UNI, c, e: 0.7 }, vitre = { t: T.VITRE, c: [0.02, 0.022, 0.025], e: 1 }, noir = { t: T.UNI, c: [0.03, 0.03, 0.032] }, jante = { t: T.UNI, c: [0.34, 0.35, 0.36], e: 0.8 };
    // contour (longueur, hauteur, demi-largeur, matière de la bande suivante), de l'avant à l'arrière
    const contour = [
      [-0.49, 0.36, 0.70, m], [-0.50, 0.62, 0.80, m], [-0.46, 0.80, 0.84, m], [-0.25, 0.97, 0.86, vitre], [-0.08, 1.38, 0.66, m], [0.05, 1.45, 0.64, m],
      [0.20, 1.43, 0.64, vitre], [0.38, 1.05, 0.80, m], [0.47, 0.98, 0.80, m], [0.50, 0.66, 0.80, m], [0.49, 0.36, 0.72, null],
    ].map(([u, ...r]) => [u * L, ...r]);
    for (let i = 0; i < contour.length - 1; i++) { const [u0, v0, w0, k] = contour[i], [u1, v1, w1] = contour[i + 1]; b.face(q.p(u0, v0, w0), q.p(u1, v1, w1), q.p(u1, v1, -w1), q.p(u0, v0, -w0), k); }
    const flanc = (P, k) => { b.face(...P.map(([u, v, w]) => q.p(u * L, v, w)), k); b.face(...[P[1], P[0], P[3], P[2]].map(([u, v, w]) => q.p(u * L, v, -w)), k); };
    flanc([[-0.49, 0.30, 0.78], [0.49, 0.30, 0.78], [0.50, 0.66, 0.86], [-0.50, 0.62, 0.86]], m); flanc([[-0.50, 0.62, 0.86], [0.50, 0.66, 0.86], [0.47, 0.98, 0.80], [-0.25, 0.97, 0.86]], m);
    flanc([[-0.235, 0.98, 0.85], [0.02, 0.98, 0.85], [0.02, 1.38, 0.67], [-0.075, 1.36, 0.67]], vitre); flanc([[0.045, 0.98, 0.85], [0.36, 1.02, 0.82], [0.205, 1.38, 0.66], [0.045, 1.39, 0.67]], vitre);
    flanc([[-0.09, 1.36, 0.67], [0.21, 1.38, 0.66], [0.20, 1.43, 0.64], [-0.08, 1.40, 0.66]], m);
    for (const u of [-0.31 * L, 0.30 * L]) for (const s of [1, -1]) for (let i = 0; i < 5; i++) { // pneu et jante, en éventail
      const pt = (k, R, w) => q.p(u + s * Math.cos(k / 10 * 2 * Math.PI) * R, 0.32 + Math.sin(k / 10 * 2 * Math.PI) * R, s * w), roue = (R, w, m) => b.face(pt(i, R, w), pt(i + 1, R, w), pt(10 - i - 1, R, w), pt(10 - i, R, w), m);
      roue(0.33, 0.875, noir); roue(0.20, 0.885, jante);
    }
  }); };
  const autobus = (x, y, z, angle, c) => { for (const u of [-4.6, -1.2, 3.8]) brillant(x + u, y + entre(1.5, 2.8), z - 1.25); return b.objet(() => {
    const q = repere(x, y, z, angle), m = { t: T.UNI, c, e: 0.5 };
    b.boite(q, [-6, 6], [0.35, 1.25], [-1.25, 1.25], m, { faces: 'avgd' });
    b.boite(q, [-6, 6], [1.25, 2.45], [-1.24, 1.24], { t: T.VITRE, c: [0.02, 0.022, 0.025], e: 1 }, { faces: 'avgd' });
    b.boite(q, [-6, 6], [2.45, 3.0], [-1.25, 1.25], m, { faces: 'avgdh' });
  }); };
  /** Volume tourné : des anneaux elliptiques empilés [hauteur, demi-largeur, demi-profondeur, décalages], reliés par n facettes ; m : matière, ou fonction de la facette et de l'étage. */
  const tourner = (q, anneaux, m, n = 8) => {
    const point = ([v, ru, rw = ru, u = 0, w = 0], k) => { const t = (k + 0.5) / n * 2 * Math.PI; return q.p(u + Math.sin(t) * ru, v, w + Math.cos(t) * rw); };
    for (let j = 0; j < anneaux.length - 1; j++) for (let i = 0; i < n; i++) { const a = anneaux[j], c = anneaux[j + 1]; b.face(point(a, i), point(a, i + 1), point(c, i + 1), point(c, i), m.t === undefined ? m(i, j) : m); }
  };
  const passant = (x, y, z, hauts = VETEMENTS, jambes = VETEMENTS) => b.objet(() => {
    const q = repere(x, y, z, r() * 6.28), h = entre(1.58, 1.86) / 1.72, bas = { t: T.UNI, c: choix(jambes) }, haut = { t: T.UNI, c: choix(hauts) }, pas = entre(0.02, 0.24), blond = r();
    const peau = { t: T.UNI, c: lin('#b48a6e') }, cheveux = { t: T.UNI, c: lin(blond < 0.55 ? '#2c2019' : blond < 0.8 ? '#6a4a31' : '#a99a86') }, pose = (l, m, n) => tourner(q, l.map(([v, ...reste]) => [v * h, ...reste]), m, n);
    if (Math.hypot(x, z) > 60) { // au loin, la silhouette suffit
      pose([[0, 0.13, 0.06 + pas], [0.85, 0.15, 0.11]], bas, 4); pose([[0.78, 0.18, 0.13], [1.34, 0.25, 0.14], [1.45, 0.08, 0.07]], haut, 4); pose([[1.44, 0.05], [1.58, 0.09], [1.72, 0.05]], blond < 0.5 ? cheveux : peau, 4);
      return;
    }
    for (const s of [-1, 1]) {
      pose([[0, 0.05, 0.12, s * 0.10, s * pas + 0.05], [0.07, 0.05, 0.065, s * 0.10, s * pas], [0.48, 0.062, 0.07, s * 0.095, s * pas * 0.55 + 0.03], [0.88, 0.095, 0.105, s * 0.085, 0]], bas, 6);
      pose([[0.80, 0.037, 0.042, s * 0.26, 0.05 - s * pas * 0.8], [1.08, 0.046, 0.052, s * 0.265, -s * pas * 0.3], [1.36, 0.062, 0.068, s * 0.205], [1.42, 0.03, 0.03, s * 0.17]], haut, 6);
      pose([[0.70, 0.022, 0.03, s * 0.255, 0.07 - s * pas * 0.9], [0.81, 0.03, 0.036, s * 0.26, 0.05 - s * pas * 0.8]], peau, 4);
    }
    pose([[0.78, 0.18, 0.13], [1.04, 0.165, 0.118], [1.30, 0.205, 0.125], [1.41, 0.165, 0.095], [1.47, 0.065, 0.068]], haut);
    pose([[1.44, 0.05, 0.054], [1.50, 0.054, 0.066, 0, 0.012], [1.56, 0.07, 0.088, 0, 0.015], [1.64, 0.075, 0.092, 0, 0.008]], peau); pose([[1.57, 0.08, 0.088, 0, -0.018], [1.66, 0.083, 0.098, 0, -0.008], [1.72, 0.055, 0.065, 0, -0.008], [1.745, 0.004, 0.004, 0, -0.008]], cheveux);
  });
  const reverbere = (x, y, z) => b.objet(() => {
    const q = repere(x, y, z, 0), m = { t: T.UNI, c: lin('#25302a'), e: 0.3 }, n = Math.hypot(x, z) < 60 ? 8 : 4;
    tourner(q, [[0, 0.21], [0.12, 0.20], [0.18, 0.13], [0.85, 0.11], [0.95, 0.075], [4.9, 0.045], [4.98, 0.09], [5.12, 0.13]], m, n);
    tourner(q, [[5.12, 0.13], [5.72, 0.235]], { t: T.VITRE, c: [0.32, 0.31, 0.28], e: 1 }, 6); tourner(q, [[5.72, 0.27], [5.80, 0.25], [6.02, 0.09], [6.10, 0.05], [6.28, 0.015]], m, 6);
  });
  const bouquiniste = (x, z, angle, ouvert) => b.objet(() => {
    const q = repere(x, 0, z, angle), m = { t: T.UNI, c: lin('#23402f'), e: 0.25 };
    b.boite(q, [-1, 1], [0, 0.38], [-0.38, 0.38], m, { faces: 'avgdh' });
    if (!ouvert) return;
    for (let i = 0; i < 9; i++) b.boite(q, [-0.95 + i * 0.21, -0.76 + i * 0.21], [0.38, 0.38 + entre(0.16, 0.34)], [-0.2, 0.2], { t: T.UNI, c: choix(VETEMENTS).map(v => Math.min(0.8, v * 1.4)) });
    b.face(q.p(1, 0.4, -0.4), q.p(-1, 0.4, -0.4), q.p(-1, 1.05, -0.75), q.p(1, 1.05, -0.75), m); b.face(q.p(-1, 0.4, -0.4), q.p(1, 0.4, -0.4), q.p(1, 1.05, -0.75), q.p(-1, 1.05, -0.75), m);
  });

  /** Péniche amarrée : coque effilée, plat-bord clair, roof, timonerie vitrée, bric-à-brac de pont. */
  const peniche = (x, z, L, { coque, liseret, roof, bois }) => { for (let i = 0; i < 6; i++) brillant(x + entre(-0.42, 0.42) * L, EAU + entre(0.2, 4.2), z - 2, 'bateau'); return b.objet(() => {
    const q = repere(x, EAU, z, VERS_NOUS), prof = [], n = 14, B = 2.5;
    for (let i = 0; i <= n; i++) { // longueur, demi-largeur, hauteur du plat-bord : la coque s'effile et se relève aux deux bouts
      const t = i / n, e = Math.min(1, Math.pow(Math.min(t / 0.10, 1), 0.5), Math.pow(Math.min((1 - t) / 0.14, 1), 0.6));
      prof.push([(t - 0.5) * L, B * Math.max(0.08, e), 1.25 + 0.75 * Math.max(0, t - 0.8) / 0.2 * 0.9 + 0.35 * Math.max(0, 0.12 - t) / 0.12]);
    }
    for (const s of [1, -1]) for (let i = 0; i < n; i++) {
      const [u0, w0, h0] = prof[i], [u1, w1, h1] = prof[i + 1];
      const bande = (k0, k1, m) => s > 0
        ? b.face(q.p(u0, h0 * k0, w0), q.p(u1, h1 * k0, w1), q.p(u1, h1 * k1, w1), q.p(u0, h0 * k1, w0), m, [u0, 0, u1, 1])
        : b.face(q.p(u1, h1 * k0, -w1), q.p(u0, h0 * k0, -w0), q.p(u0, h0 * k1, -w0), q.p(u1, h1 * k1, -w1), m, [u0, 0, u1, 1]);
      bande(0, 0.12, { t: T.UNI, c: lin('#6b2a20'), e: 0.2 }); bande(0.12, 0.78, { t: T.UNI, c: coque, e: 0.35, g: 3 }); bande(0.78, 1, { t: T.UNI, c: liseret, e: 0.3 });
    }
    for (let i = 0; i < n; i++) { const [u0, w0, h0] = prof[i], [u1, w1, h1] = prof[i + 1]; b.face(q.p(u0, h0, w0), q.p(u1, h1, w1), q.p(u1, h1, -w1), q.p(u0, h0, -w0), { t: T.UNI, c: lin('#8a7a60') }); }
    const r0 = -L * 0.2, r1 = L * 0.36, mr = { t: T.UNI, c: roof, e: 0.15 };
    b.boite(q, [r0, r1], [1.2, 2.15], [-1.9, 1.9], mr, { faces: 'avgdh' });
    for (let u = r0 + 1; u < r1 - 1; u += 2.1) b.boite(q, [u, u + 1.1], [1.45, 1.95], [-1.93, 1.93], { t: T.VITRE, c: [0.02, 0.02, 0.022], e: 1 }, { faces: 'av' });
    const t0 = -L * 0.36, t1 = -L * 0.24;
    b.boite(q, [t0, t1], [1.2, 2.3], [-1.6, 1.6], { t: T.UNI, c: bois, e: 0.4 }, { faces: 'avgd' });
    b.boite(q, [t0, t1], [2.3, 3.2], [-1.55, 1.55], { t: T.VITRE, c: [0.03, 0.03, 0.03], e: 1 }, { faces: 'avgd' });
    b.boite(q, [t0 - 0.2, t1 + 0.2], [3.2, 3.38], [-1.8, 1.8], { t: T.UNI, c: liseret });
    for (let i = 0; i < 12; i++) { const u = entre(r0, r1), h = entre(0.2, 0.8); b.boite(q, [u, u + entre(0.3, 1.3)], [2.15, 2.15 + h], [-1.2, entre(-0.6, 1.2)], { t: T.UNI, c: r() < 0.45 ? lin('#4d6a2c') : choix(VETEMENTS) }); }
  }); };

  /** Pont de pierre à arches, du quai proche à la rive d'en face. */
  const pont = function* (x, largeur, nb, haut) {
    const z0 = 0.5, z1 = MUR, pile = 3.8, portee = (z1 - z0 - pile * (nb - 1)) / nb, c = lin('#d3c2a0', PATINE), m = { t: T.MUR, c, w: 2, g: 5 };
    const tablier = z => RUE + haut * (1 - ((z - (z0 + z1) / 2) / ((z1 - z0) / 2)) ** 2);
    const intrados = z => { // demi-ellipses entre les piles, qui descendent jusqu'à l'eau
      for (let i = 0, a = z0; i < nb; i++, a += portee + pile) {
        if (z > a + portee + 1e-6) { if (z < a + portee + pile) return EAU; continue; }
        const k = (z - a - portee / 2) / (portee / 2), cle = tablier(a + portee / 2) - 1.35; return -8.9 + (cle + 8.9) * Math.sqrt(Math.max(0, 1 - k * k));
      }
      return EAU;
    };
    const cotes = []; let a = z0;
    for (let i = 0; i < nb; i++) { for (let k = 0; k <= 16; k++) cotes.push(a + portee * (0.5 - 0.5 * Math.cos(k / 16 * Math.PI))); a += portee; if (i < nb - 1) cotes.push(a + 0.001, a + pile - 0.001); a += pile; }
    for (let i = 0; i < cotes.length - 1; yield, i++) b.objet(() => {
      const za = cotes[i], zb = cotes[i + 1]; if (zb - za < 0.01) return;
      const zm = (za + zb) / 2, enPile = intrados(zm) === EAU, ya = enPile ? EAU : intrados(za + 1e-4), yb = enPile ? EAU : intrados(zb - 1e-4), ha = tablier(za), hb = tablier(zb);
      for (const [xf, s] of [[x, -1], [x + largeur, 1]]) {
        const f = (y0a, y0b, y1a, y1b, mat, d = 0) => {
          const X = xf + s * d;
          s < 0 ? b.face([X, y0a, za], [X, y0b, zb], [X, y1b, zb], [X, y1a, za], mat, [za, y0a, zb, y1a]) : b.face([X, y0b, zb], [X, y0a, za], [X, y1a, za], [X, y1b, zb], mat, [zb, y0b, za, y1b]);
        };
        f(ya, yb, ha - 0.3, hb - 0.3, m); f(ha - 0.3, hb - 0.3, ha + 0.05, hb + 0.05, { ...m, c: c.map(v => v * 1.08), w: 1 }, 0.35); f(ha + 0.05, hb + 0.05, ha + 1.05, hb + 1.05, { ...m, w: 1 }, 0.1);
      }
      if (!enPile) b.face([x, ya, za], [x + largeur, ya, za], [x + largeur, yb, zb], [x, yb, zb], { ...m, c: c.map(v => v * 0.85), w: 3 }, [0, za, largeur, zb]);
      else for (const [xf, s] of [[x, -1], [x + largeur, 1]]) { // avant-bec
        const h = -4.6, X = xf + s * 2.4, p0 = [xf, EAU, za], p1 = [xf, EAU, zb], pt = [X, EAU, zm], up = p => [p[0], h, p[2]];
        if (s < 0) { b.face(p0, pt, up(pt), up(p0), m, [0, 0, 3, 5]); b.face(pt, p1, up(p1), up(pt), m, [0, 0, 3, 5]); } else { b.face(p1, pt, up(pt), up(p1), m, [0, 0, 3, 5]); b.face(pt, p0, up(p0), up(pt), m, [0, 0, 3, 5]); }
      }
    });
    for (let i = 0; i < 9; i++) { reverbere(x + 0.4, tablier(8 + i * 14), 8 + i * 14); yield; }
    for (let i = 0; i < 7; i++) { const z = entre(8, 122); voiture(x + entre(4, largeur - 4), tablier(z), z, Math.PI / 2); yield; }
    for (let i = 0; i < 26; i++) { const z = entre(4, 126); passant(x + entre(0.8, 2.4), tablier(z), z); yield; }
  };

  // ── Rive d'en face ─────────────────────────────────────────────────────────
  yield* rangee(-470, 470, FACADES, VERS_NOUS, 3);
  for (let x = -520; x < 520; x += 40) { b.objet(() => { const q = repere(x + 44, RUE, 232, VERS_NOUS), h = entre(19, 25); b.boite(q, [0, 44], [0, h], [-10, 0], { t: T.BLOC, c: choix(PIERRES), g: Math.floor(x + 600) }, { faces: 'agdh' }); }); yield; } // fonds de rue
  for (let x = -480; x < 480; x += Math.abs(x) < 130 ? 7 : 20) {
    yield; const x1 = x + (Math.abs(x) < 130 ? 7 : 20);
    b.objet(() => {
      b.face([x1, -8, MUR], [x, -8, MUR], [x, -1.15, MUR], [x1, -1.15, MUR], { t: T.MUR, c: lin('#dcc8a2', PATINE), w: 0, g: 1 }, [-x1, 0, -x, 6.85]);
      b.face([x1, -1.15, MUR - 0.22], [x, -1.15, MUR - 0.22], [x, 0, MUR - 0.22], [x1, 0, MUR - 0.22], { t: T.MUR, c: lin('#e2d1ae', PATINE), w: 1, g: 2 }, [-x1, 6.85, -x, 8]);
      b.face([x1, EAU - 0.3, QUAI], [x, EAU - 0.3, QUAI], [x, -8, QUAI], [x1, -8, QUAI], { t: T.MUR, c: lin('#a99c84', PATINE), w: 4, g: 3 }, [-x1, 0, -x, 2.3]);
      b.face([x1, -8, QUAI], [x, -8, QUAI], [x, -8, MUR], [x1, -8, MUR], { t: T.SOL, c: lin('#b3a78f', PATINE), g: 4 }, [-x1, 0, -x, 10]);
      b.face([x1, RUE, MUR], [x, RUE, MUR], [x, RUE, FACADES], [x1, RUE, FACADES], { t: T.SOL, c: lin('#8f8c86', PATINE), g: 5 }, [-x1, 0, -x, 26]);
    });
  }
  // escalier adossé au mur, arches des anciens magasins à charbon
  b.objet(() => {
    const m = { t: T.MUR, c: lin('#cdbd9e', PATINE), w: 1, g: 9 }, z = MUR - 1.9;
    b.face([-24, -8, z], [-45, -8, z], [-45, -0.1, z], [-24, -7.0, z], m, [0, 0, 21, 7]);
    b.face([-45, -8, z], [-45, -8, MUR], [-45, 0, MUR], [-45, 0, z], m, [0, 0, 2, 8]); b.face([-24, -8, MUR], [-24, -8, z], [-24, -7, z], [-24, -7, MUR], m);
  });
  for (const x of [-92, -84, -76, 13, 21, 58, 66, 74, 150, 158]) b.objet(() => {
    const z = MUR - 0.06; b.face([x + 2.1, -8, z], [x - 2.1, -8, z], [x - 2.1, -3.6, z], [x + 2.1, -3.6, z], { t: T.ARCHE, c: lin('#cbb994', PATINE), g: x + 200 }, [-2.1, 0, 2.1, 4.4]);
  });

  // platanes du quai haut : une éclaircie derrière la tête de l'oiseau laisse passer l'or des façades
  for (let x = -440; x < 440; x += entre(8.2, 10.6)) { if (x > -13.5 && x < -1.5) { x = -1.2; continue; } arbre(x, RUE, MUR + entre(3, 4.2), entre(11.5, 15), entre(4.3, 5.6)); yield; }
  for (let x = -300; x < 300; x += entre(14, 24)) { if (!(x > -24 && x < 10)) arbre(x, RUE, FACADES - 6 + entre(-1, 1), entre(8, 11), entre(2.8, 3.8), { nu: 3 }); yield; }
  // peupliers et saules de la berge
  for (const [x, H, R, j] of [
    [27, 14.5, 3.6, 0.55], [35, 16, 3.4, 0.35], [-31, 12.5, 4.4, 0.2], [-58, 15, 3.8, 0.5], [71, 13, 4, 0.3], [-104, 15, 4, 0.4],
    [-128, 13, 4.2, 0.3], [142, 14, 4, 0.5], [176, 15, 4.2, 0.2], [-190, 15, 4.4, 0.4], [230, 15, 4.5, 0.3],
  ]) arbre(x, -8, QUAI + 5.5 + entre(-1.5, 1.5), H, R, { jaune: j, nu: 2.2 });

  const PENICHES = [
    { coque: lin('#1b2c4a'), liseret: lin('#b98a4c'), roof: lin('#4c5a4a'), bois: lin('#8a4f27') }, { coque: lin('#14161a'), liseret: lin('#8c3526'), roof: lin('#a89c84'), bois: lin('#7d4d26') },
    { coque: lin('#2f4f45'), liseret: lin('#efe9da'), roof: lin('#c9bda2'), bois: lin('#6e3d22') }, { coque: lin('#5a1e1b'), liseret: lin('#e4ddcd'), roof: lin('#8fa3ad'), bois: lin('#93602f') },
  ];
  for (const [x, L, i] of [[26, 34, 0], [-37, 30, 1], [-75, 38, 2], [62, 33, 3], [-122, 36, 0], [128, 38, 1], [170, 34, 2], [-170, 38, 3]]) { peniche(x, QUAI - 3.2, L, PENICHES[i]); yield; }

  for (let x = -260; x < 260; x += entre(5.2, 8.5)) { if (r() < 0.78) voiture(x, RUE, MUR + entre(7, 8), 0); yield; }
  for (let i = 0; i < 26; i++) { voiture(entre(-240, 240), RUE, MUR + (r() < 0.5 ? 11 : 15), 0); yield; }
  autobus(19, RUE, MUR + 11.5, 0, lin('#e9ece6')); autobus(-66, RUE, MUR + 15, 0, lin('#d9e4dc')); autobus(108, RUE, MUR + 11.5, 0, lin('#b8402e'));
  for (let i = 0; i < 90; i++) { passant(entre(-150, 150), RUE, MUR + entre(1, 5)); yield; } for (let i = 0; i < 70; i++) { passant(entre(-150, 150), -8, QUAI + entre(1.5, 8.5)); yield; }
  for (let x = -200; x < 200; x += 26) { reverbere(x + 4, RUE, MUR + 1.2); yield; }
  for (const [x0, x1] of [[-58, -16], [6, 40], [92, 130], [-140, -96]]) for (let x = x0; x < x1; x += 2.35) { if (r() < 0.86) bouquiniste(x, MUR, VERS_NOUS, r() < 0.55); yield; }

  // ── Fleuve : le pont de pierre à gauche, un autre au loin à droite, l'horizon qui se ferme ─
  yield* pont(96, 17, 5, 1.7);
  yield* pont(-268, 15, 3, 1.2);
  for (let i = 0; i < 90; yield, i++) b.objet(() => {
    const s = r() < 0.5 ? -1 : 1, x = s * entre(640, 1500), z = entre(-420, 520), l = entre(30, 80), h = entre(16, 30) + Math.max(0, Math.abs(x) - 900) * 0.02;
    b.boite(repere(x, RUE, z, -s * Math.PI / 2), [-l / 2, l / 2], [-9, h], [-20, 0], { t: T.BLOC, c: choix(PIERRES), g: i * 7 }, { faces: 'agdh' });
  });
  b.objet(() => { // deux tours et une flèche, au loin sur l'île
    const q = repere(430, RUE, 62, -Math.PI / 2 + 0.25), m = { t: T.PIGNON, c: lin('#cbbd9f', PATINE), g: 31 };
    const plomb = { t: T.ZINC, c: lin('#6d757c'), g: 2 }, noir = { t: T.UNI, c: [0.03, 0.03, 0.035] };
    for (const u of [-18, 6]) {
      b.boite(q, [u, u + 12], [0, 62], [-12, 0], m, { faces: 'avgdh' });
      for (const k of [2, 6.8]) { // baies jumelles, sur les trois faces vues
        b.boite(q, [u + k, u + k + 3.2], [42, 58], [-11, 0.3], noir, { faces: 'a' });
        b.boite(q, [u - 0.3, u + 12.3], [42, 58], [-k - 3.2, -k], noir, { faces: 'gd' });
      }
    }
    b.boite(q, [-6, 6], [0, 43], [-11, -1.5], m, { faces: 'ah' }); b.boite(q, [-13, 13], [0, 31], [-78, -12], m, { faces: 'vgdh' });
    b.face(q.p(-13, 31, -78), q.p(-13, 31, -12), q.p(0, 43, -12), q.p(0, 43, -78), plomb); b.face(q.p(13, 31, -12), q.p(13, 31, -78), q.p(0, 43, -78), q.p(0, 43, -12), plomb);
    for (const [a, h0, h1] of [[1.5, 40, 58], [0.9, 58, 76], [0.4, 76, 92]]) b.boite(q, [-a, a], [h0, h1], [-46 - a, -46 + a], plomb, { faces: 'avgd' });
  });

  for (let x = -160; x < 160; x += entre(1.2, 3.6)) { brillant(x, RUE + entre(1.5, 15), FACADES - 1, 'facade'); yield; } // battants entrouverts, lanternes, vasistas
  for (let x = -160; x < 160; x += entre(3, 8)) { brillant(x, -8 + entre(0.4, 4.5), QUAI + entre(1, 8), 'facade'); yield; } // vélos, tables et lampadaires de la berge
  for (let i = 0; i < 11; i++) { brillant(entre(-150, 150), RUE + entre(1.25, 1.55), MUR + (i & 1 ? 11 : 15), 'passant'); yield; } // voitures qui roulent

  // ── Rive proche, derrière la caméra ────────────────────────────────────────
  yield* rangee(-330, 330, PROCHE, VERS_FLEUVE, 41, { rue: 70 });
  for (let x = -260; x < 260; x += 26) { // fond des rues transversales
    yield; const h = Math.min(entre(17, 22), plafond(x + 13, -112, 0.2) - RUE);
    b.objet(() => b.boite(repere(x, RUE, -112, VERS_FLEUVE), [0, 26], [0, h], [-10, 0], { t: T.BLOC, c: choix(PIERRES), g: Math.floor(x + 900) }, { faces: 'agdh' }), h > 5);
  }
  // Du parapet aux façades : dalles, promenade de sable sous les platanes, haies fleuries, chaussée, boutiques.
  for (let x = -190; x < 190; x += entre(9, 11.5)) { if (Math.abs(x) > 13) arbre(x, RUE, -5.2, entre(12, 14.5), entre(4.2, 5.2), { nu: 4 }); yield; }
  for (let x = -150; x < 150; x += entre(9, 12)) { if (Math.abs(x) > 3) arbre(x, RUE, -12.2 + entre(-0.4, 0.4), entre(11, 13.5), entre(3.8, 4.8), { nu: 3.6 }); yield; }
  for (let x = -75, trouee = entre(9, 16); x < 75; x += entre(1.1, 1.7)) { // haie libre : charmes dorés, lauriers sombres, fusains rouges, avec des passages
    yield; if ((trouee -= 1.4) < 0) { x += entre(1.8, 3); trouee = entre(10, 22); }
    const u = r(); buisson(x, -15.4 + entre(-0.7, 0.7), entre(1.3, 2.7), entre(0.9, 1.5), u < 0.42 ? { jaune: entre(0.35, 0.75) } : u < 0.80 ? { jaune: entre(-0.1, 0.15), clair: entre(0.7, 1.1) } : u < 0.86 && Math.abs(x) > 7 ? { jaune: 2.2 } : {}); // pas de rouge derrière les pattes
  }
  for (let i = 0; i < 420; i++) { const x = entre(-60, 60), z = entre(-14.1, -13.5), y = RUE + entre(0.15, 0.6), l = entre(0.03, 0.07), c = choix(FLEURS); b.objet(() => b.face([x - l, y - l, z], [x + l, y - l, z], [x + l, y + l, z - l], [x - l, y + l, z - l], { t: T.UNI, c })); yield; } // massif au pied de la haie
  for (let x = -110; x < 110; x += entre(5.3, 11)) { if (r() < 0.6) voiture(x, RUE, -20.6, 0, choix(CLAIRES)); yield; }
  for (const z of [-24, -28]) for (let x = entre(-90, -65); x < 90; x += entre(14, 42)) { voiture(x, RUE, z, 0, choix(CLAIRES)); yield; }
  for (let i = 0; i < 26; i++) { const x = entre(-60, 60); passant(x, RUE, Math.abs(x) < 10 ? entre(-13.2, -12) : entre(-13, -9), PROMENEURS, PANTALONS); yield; } for (let i = 0; i < 26; i++) { passant(entre(-60, 60), RUE, entre(-45, -36)); yield; }
  for (let x = -130; x < 130; x += 24) { if (Math.abs(x) > 8) reverbere(x, RUE, -3.4); yield; }
  for (const [x0, x1] of [[14, 52], [-60, -22]]) for (let x = x0; x < x1; x += 2.35) { if (r() < 0.9) bouquiniste(x, 0, VERS_FLEUVE, r() < 0.5); yield; }
  // colonne d'affichage : trois affiches autour du fût, corniche et dôme ; kiosque à journaux : revues en façade, auvent, toit à lanternon
  b.objet(() => {
    const q = repere(-27, RUE, -10.4, 0.4), m = { t: T.UNI, c: lin('#24402f'), e: 0.3 }, encres = ['#b98a4a', '#c9b48a', '#7d2a22', '#d8c7a0', '#31506a', '#c28a3a', '#c7bda6', '#4d5a34', '#b5673a'].map(h => ({ t: T.UNI, c: lin(h) }));
    tourner(q, [[0, 0.78], [0.10, 0.78], [0.16, 0.70], [0.62, 0.70], [0.68, 0.64]], m, 16);
    tourner(q, [[0.68, 0.64], [1.15, 0.64], [2.35, 0.64], [2.95, 0.64]], (i, j) => (i % 5 === 4 || i === 15 ? m : encres[(i / 5 | 0) * 3 + j]), 16);
    tourner(q, [[2.95, 0.66], [3.02, 0.70], [3.10, 0.88], [3.22, 0.92], [3.27, 0.86], [3.60, 0.72], [3.92, 0.46], [4.10, 0.20], [4.18, 0.07], [4.60, 0.015]], m, 16);
  });
  b.objet(() => {
    const q = repere(30, RUE, -10.8, -0.1), m = { t: T.UNI, c: lin('#23402f'), e: 0.3 };
    tourner(q, [[0, 1.80, 1.22], [2.35, 1.80, 1.22], [2.45, 2.15, 1.55], [2.60, 2.18, 1.58], [2.66, 1.75, 1.15], [3.05, 1.45, 0.90], [3.30, 0.75, 0.42], [3.34, 0.42, 0.26], [3.62, 0.40, 0.24], [3.80, 0.08, 0.06], [4.15, 0.015]], m, 8);
    for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) b.face(...[[0, 0], [1, 0], [1, 1], [0, 1]].map(([s, t]) => q.p(-0.68 + (i + s * 0.88) * 0.23, 0.55 + (j + t * 0.86) * 0.36, 1.15)), { t: T.UNI, c: [...FLEURS, ...STORES, ...VETEMENTS][(i * 7 + j * 5) % 23] });
    b.face(q.p(-0.95, 2.02, 1.75), q.p(0.95, 2.02, 1.75), q.p(0.95, 2.34, 1.14), q.p(-0.95, 2.34, 1.14), { t: T.TOILE, c: lin('#c9a56a'), g: 77 }, [-0.95, 0, 0.95, 0.7]);
  });
  for (let x = -170; x < 170; x += r() < 0.4 ? entre(12, 17) : entre(5.6, 8.4)) { arbre(x, RUE, -34.6 + entre(-0.3, 0.3), entre(9.5, 14), entre(2.9, 4.6), { nu: 2.9 }); yield; } // au pied des façades, des âges divers : des houppiers se touchent, d'autres manquent
  for (const a of arbres) if (a.dist < 190) for (let i = a.dist < 40 ? 9 : 3; i--;) { const t = r() * 2 * Math.PI; brillant(a.x + Math.cos(t) * a.R * 0.8, a.y + a.hb + (a.H - a.hb) * entre(0.05, 0.75), a.z + Math.sin(t) * a.R * 0.8, 'feuille'); yield; }

  /** Le soleil passe-t-il au-dessus ou entre les immeubles pour atteindre ce point ? */
  const auSoleil = (x, y, z) => rideau.every(([x0, x1, zr, haut]) => { const t = (zr - z) / S.z, xr = x + S.x * t; return !(t > 0) || xr < x0 || xr > x1 || y + S.y * t > haut; });
  yield; return { geometrie: b.geometrie(), arbres, sources, auSoleil };
}

// ── Éclairage commun ─────────────────────────────────────────────────────────
/** Ciel échantillonné par quelques directions communes à toutes les sous-images : chacune a sa carte d'ombre. */
export const NB_CIEL = 16;
export function creerEclairage() {
  return {
    S: uniform(new THREE.Vector3(0, 1, 0)), Esoleil: uniform(new THREE.Vector3()),
    cube: uniformArray(Array.from({ length: 6 }, () => new THREE.Vector4())), // éclairement du ciel selon ±x, ±y, ±z
    sol: uniform(new THREE.Vector3()),                                        // éclairement renvoyé vers le haut par le sol
    pierre: uniform(new THREE.Vector3()), // radiance du dessus du parapet
    dirs: uniformArray(Array.from({ length: NB_CIEL }, () => new THREE.Vector4())), courant: uniform(new THREE.Vector4()),
    voile: uniform(0.0004), nbSous: uniform(NB_CIEL), feuillage: uniform(new THREE.Vector2()), grossir: uniform(1), // jaunissement et clarté des feuilles ; agrandissement de celles qui portent ombre
    alea: uniform(new THREE.Vector2()), decal: uniform(new THREE.Vector2()),
  };
}

const PORTEE = 2600, LAT = Math.PI / 4;

export class Ville {
  constructor(renderer, { B, ciel, ombre, ecl }) {
    Object.assign(this, { renderer, B, ciel, ombre, ecl });
    this.ombreCiel = new Ombre(renderer, 2048, 'Occultation du ciel');
    this.tir = new Ombre(renderer, 1, 'Tir d\'ombre'); // projection de la carte en cours de rendu
    this.inverse = renderer.reversedDepthBuffer === true;
    this.boite = new THREE.Box3(new THREE.Vector3(-290, EAU, -64), new THREE.Vector3(290, 27, 172));
    this.vue = new THREE.Scene(); this.vueOmbre = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1); // sans effet : les sommets se projettent eux-mêmes
    this.bati = [new THREE.Mesh(), new THREE.Mesh()]; this.feuilles = [new THREE.Mesh(), new THREE.Mesh()];
    this.arbres = instancedArray(MAX_ARBRES * 3, 'vec4').setName('arbres'); this.blocs = instancedArray(MAX_BLOCS, 'uint').setName('blocsFeuilles');
    const [mb, mbo] = this.#materiauxBati(), [mf, mfo] = this.#materiauxFeuilles(), gf = grappe();
    [[this.bati, [mb, mbo]], [this.feuilles, [mf, mfo]]].forEach(([p, m]) => p.forEach((x, i) => { x.material = m[i]; x.frustumCulled = false; (i ? this.vueOmbre : this.vue).add(x); }));
    // une ébauche d'une seule face, aux mêmes attributs : on peut compiler les matières sans attendre que la ville soit bâtie
    const b = new Batisseur(4); b.face([0, 0, QUAI], [1, 0, QUAI], [1, 1, QUAI], [0, 1, QUAI], { t: T.UNI, c: [0, 0, 0] });
    const ebauche = b.geometrie(); this.bati.forEach(x => { x.geometry = ebauche; }); this.feuilles.forEach(f => { f.geometry = gf; f.count = 2; });
  }

  /** Reconstruit la géométrie (dépend du soleil par la trouée). */
  implanter(S) { for (const _ of this.batir(S)); }
  /** Même travail, par petites touches. Jusqu'à la dernière, l'ancienne ville reste en place. */
  *batir(S, graine = 21) {
    if (this.pour?.equals(S)) return;
    const b = this.batisseur ??= new Batisseur(); b.n = b.ni = 0;
    const { geometrie, arbres, sources, auSoleil } = yield* implanter(S, graine, b); yield; this.pour = S.clone(); Object.assign(this, { sources, auSoleil });
    this.bati[0].geometry.dispose(); this.bati.forEach(b => { b.geometry = geometrie; });
    const d = this.arbres.value.array, blocs = [], nb = arbres.map(a => {
      const surface = 2.1 * Math.PI * a.R * (a.R + (a.H - a.hb)) * a.dense * (a.dist > 230 ? 0.6 : 1);
      return Math.min(420, Math.ceil(surface * 2.3 / (a.taille * a.taille) / FEUILLES_PAR_BLOC));
    });
    arbres.forEach((a, i) => d.set([a.x, a.y, a.z, a.H, a.R, a.hb, a.taille, a.jaune, a.graine, a.clair, a.dist, 0], i * 12));
    for (let k = 0, reste = true; reste; k++) { reste = false; nb.forEach((n, i) => { if (k < n) { blocs.push(i | (k << 10)); reste = true; } }); }
    this.nbBlocs = Math.min(blocs.length, MAX_BLOCS); this.blocs.value.array.set(blocs.slice(0, this.nbBlocs));
    this.arbres.value.needsUpdate = this.blocs.value.needsUpdate = true;
    this.feuilles[0].count = this.nbBlocs; this.feuilles[1].count = this.nbBlocs;
    this.triangles = geometrie.index.count / 3 + this.nbBlocs * FEUILLES_PAR_BLOC * 2;
    this.sommetsBati = geometrie.attributes.position.count; this.nbArbres = arbres.length;
  }

  /** Projection équirectangulaire directe : longitude déroulée autour de `ref`, bande de latitudes ±45°. */
  #projeter(P, ref) {
    const d = P.sub(vec3(...OEIL)), tour = 2 * Math.PI;
    const brut = atan(d.z, d.x).sub(ref), lon = brut.sub(brut.div(tour).round().mul(tour)).add(ref), h = length(d.xz);
    const z = length(d).div(PORTEE).clamp(0, 1);
    return vec4(lon.div(Math.PI).add(this.ecl.decal.x), atan(d.y, h).div(-LAT).add(this.ecl.decal.y), this.inverse ? z.oneMinus() : z, 1);
  }

  /** Éclairement du ciel sur une normale, occulté par la direction du ciel de la sous-image courante. */
  #ambiante(N, P, decal) {
    const { cube, dirs, courant, nbSous } = this.ecl, n2 = N.mul(N);
    const E = cube.element(select(N.x.greaterThan(0), int(0), int(1))).xyz.mul(n2.x).add(cube.element(select(N.y.greaterThan(0), int(2), int(3))).xyz.mul(n2.y)).add(cube.element(select(N.z.greaterThan(0), int(4), int(5))).xyz.mul(n2.z));
    const total = float(1e-4).toVar();
    Loop({ start: int(0), end: int(nbSous), type: 'int' }, ({ i }) => { const d = dirs.element(i); total.addAssign(max(dot(N, d.xyz), 0).mul(d.w)); });
    const part = max(dot(N, courant.xyz), 0).mul(courant.w).div(total).mul(nbSous);
    const vu = this.ombreCiel.visible(P.add(decal), 0.3);
    return E.mul(part).mul(mix(vu, 1, 0.12));
  }
  #rebond(N) { return this.ecl.sol.mul(N.y.oneMinus().mul(0.5)); }
  #voiler(L, P) { // voile atmosphérique, teinté par le bas du ciel dans la même direction
    const d = P.sub(vec3(...OEIL)), dist = length(d), v = d.div(dist);
    const bas = this.ciel(normalize(vec3(v.x, 0.035, v.z)));
    return mix(L, bas, float(1).sub(exp(dist.mul(this.ecl.voile).negate())));
  }
  #soleilVu(P, N, k = 0.22) { // lecture décalée au hasard : la pénombre naît de l'accumulation
    const a = this.B.lisse(P.xz.mul(37.7).add(P.y.mul(19.3)).add(this.ecl.alea.mul(97))).xyz.sub(0.5).mul(0.5);
    return this.ombre.visible(P.add(N.mul(k)).add(a), 0.2);
  }

  #materiauxBati() {
    const { ecl, B } = this, m = new THREE.NodeMaterial(), mo = new THREE.NodeMaterial();
    m.name = 'Ville'; mo.name = 'Ville, ombres'; m.side = mo.side = THREE.DoubleSide;
    const pos = attribute('position', 'vec3'), aRef = attribute('aRef', 'vec2');
    m.vertexNode = this.#projeter(pos, aRef.x);
    mo.vertexNode = this.tir.projeter(pos); mo.fragmentNode = vec4(0);

    m.fragmentNode = Fn(() => {
      const P = varying(pos, 'vP').toVar(), N = normalize(varying(attribute('normal', 'vec3'), 'vN')).toVar(), loc = varying(attribute('aLocal', 'vec4'), 'vL').toVar(), coul = varying(attribute('aCouleur', 'vec4'), 'vC').toVar();
      const type = int(varying(aRef.y, 'vT').add(0.5)).toVar(), V = normalize(P.sub(vec3(...OEIL))).toVar();
      const est = t => type.equal(t);
      const D = normalize(cross(vec3(0, 1, 0), N).add(vec3(1e-5, 0, 0))), S = ecl.S; // horizontale de la face
      const sn = max(dot(S, N), 0.02), su = dot(S, D).div(sn).toVar(), sv = S.y.div(sn).toVar(); // décalage de l'ombre par mètre de relief
      const alb = coul.rgb.toVar(), micro = float(1).toVar(), occ = float(1).toVar(), ajout = vec3(0).toVar(), miroir = float(0).toVar(), tN = vec2(0).toVar(), g = int(loc.w.add(0.5)).toVar();

      // un seul bruit pour toutes les matières, aux coordonnées de chacune : un appel par matière doublerait le temps de compilation
      const maille = select(est(T.FACADE), vec4(0.35, 0.13, 1, 0), select(est(T.ZINC), vec4(0.3, 0.5, 1, 0), select(est(T.MUR), vec4(0.085, 0.21, 0, 1), select(est(T.PIGNON), vec4(0.25, 0.14, 1, 0), select(est(T.ECORCE), vec4(3, 1.4, 3.1, 0), vec4(0.4, 0.4, 0, 0))))));
      const grain = B.fractal(loc.xy.mul(maille.xy).add(maille.zw.mul(loc.w)), 4).toVar();

      If(est(T.FACADE), () => {
        const u = loc.x, L = loc.z, ha = B.tirage(g, 1).toVar(), hb = B.tirage(g, 2).toVar();
        const nb = L.div(ha.x.mul(0.5).add(2.7)).round(), pas = L.div(nb), iu = u.div(pas).floor().toVar(), x = u.sub(iu.add(0.5).mul(pas)).toVar();
        const v = loc.y.div(ha.y.mul(0.12).add(0.94)).toVar(), y = v.toVar(), H = float(4.4).toVar(), niv = int(0).toVar();
        [[4.4, 2.9], [7.3, 3.6], [10.9, 3.2], [14.1, 3.1], [17.2, 2.9]].forEach(([b0, h], i) => If(v.greaterThan(b0), () => { y.assign(v.sub(b0)); H.assign(h); niv.assign(i + 1); }));
        const balcon = niv.equal(2).or(niv.equal(5)), rdc = niv.equal(0), hw = B.tirage(g.mul(7).add(int(iu)), niv.mul(13).add(g)).toVar();
        const pierre = alb.mul(grain.x.mul(0.5).add(0.74)).toVar();
        pierre.mulAssign(B.lisse(vec2(u.mul(2.3), v.mul(0.22).add(loc.w))).y.mul(0.16).add(0.90)); // coulures
        // ouvertures : devantures au rez-de-chaussée, fenêtres hautes aux étages
        const dl = select(rdc, float(1.02), float(0.60)), bas = select(rdc, float(0.25), select(balcon, float(0.12), float(0.62))), haut = select(rdc, float(3.25), H.sub(0.62));
        const dedans = abs(x).lessThan(dl).and(y.greaterThan(bas)).and(y.lessThan(haut)), prof = 0.34;
        const eclaire = abs(x.add(su.mul(prof))).lessThan(dl).and(y.add(sv.mul(prof)).lessThan(haut)); // rayon passant par l'embrasure
        // balcons filants et corniche : la dalle porte ombre sur l'étage du dessous
        const dessus = H.sub(y), nivHaut = niv.equal(1).or(niv.equal(4)), saillie = select(nivHaut, float(0.75), select(niv.equal(5), float(0.45), float(0.12)));
        micro.assign(select(dessus.div(sv.max(0.05)).lessThan(saillie), float(0.05), float(1)));
        const bandeau = y.lessThan(0.22).or(dessus.lessThan(0.10)); pierre.assign(select(bandeau, pierre.mul(1.08), pierre));
        const refend = rdc.or(niv.equal(1)).and(fract(v.div(0.48)).lessThan(0.10)); pierre.assign(select(refend, pierre.mul(0.72), pierre));
        const enseigne = rdc.and(y.greaterThan(3.3)).and(y.lessThan(4.0)).and(abs(x).lessThan(pas.mul(0.46)));
        pierre.assign(select(enseigne, mix(vec3(0.030, 0.045, 0.038), vec3(0.34, 0.19, 0.065), B.tirage(g.add(int(iu.div(2))), 31).x).mul(B.tirage(g.add(int(iu.div(2))), 31).y.mul(0.9).add(0.35)), pierre));
        const volet = hb.x.greaterThan(0.66).and(rdc.not()).and(abs(abs(x).sub(0.92)).lessThan(0.28)).and(y.greaterThan(bas)).and(y.lessThan(haut));
        pierre.assign(select(volet, mix(vec3(0.62, 0.62, 0.60), vec3(0.30, 0.36, 0.38), step(0.5, hb.y)), pierre));
        occ.assign(mix(0.62, 1, smoothstep(0, 9, v)).mul(select(dessus.lessThan(0.5), float(0.75), float(1))));
        alb.assign(pierre);
        If(dedans, () => {
          const bati = abs(x).greaterThan(dl.sub(0.09)).or(abs(x).lessThan(0.05)).or(abs(y.sub(bas).sub(haut.sub(bas).mul(0.68))).lessThan(0.05));
          const rideau = hw.x.lessThan(0.34).and(rdc.not()), ferme = hw.y.lessThan(0.06).and(rdc.not());
          micro.mulAssign(select(eclaire, float(1), float(0.04))); occ.mulAssign(0.55);
          alb.assign(select(bati.or(ferme), vec3(0.52, 0.51, 0.48), select(rideau, vec3(0.30, 0.285, 0.25), select(rdc, vec3(0.045, 0.036, 0.028).mul(hw.z.add(0.5)), vec3(0.014, 0.014, 0.016)))));
          miroir.assign(select(bati.or(ferme), float(0), float(0.13))); tN.assign(hw.zw.sub(0.5).mul(vec2(0.07, 0.03)));
          const lampe = B.tirage(g.add(int(iu.div(2))), 47); ajout.addAssign(select(rdc.and(bati.not()).and(lampe.x.lessThan(0.45)), vec3(0.62, 0.36, 0.14).mul(lampe.y.mul(0.8).add(0.3)).mul(smoothstep(0.3, 2.6, y)), vec3(0))); // boutiques allumées
        });
        // garde-corps de fonte, devant fenêtres et murs
        const fer = select(balcon, float(1), select(rdc.or(abs(x).greaterThan(0.72)), float(0), float(0.8))), zone = y.greaterThan(0.1).and(y.lessThan(1.02));
        const plein = select(y.greaterThan(0.95).or(y.lessThan(0.18)), float(0.85), float(0.40)).mul(fer).mul(select(zone, float(1), float(0)));
        alb.assign(mix(alb, vec3(0.018, 0.019, 0.02), plein)); miroir.mulAssign(plein.oneMinus());
      });
      If(est(T.LUCARNE), () => {
        const dans = abs(loc.x.sub(loc.z)).lessThan(0.42), h = B.tirage(g.add(int(loc.z.mul(3))), 77);
        const rideau = h.z.lessThan(0.42); // rideau clair derrière la vitre
        alb.assign(select(dans, select(rideau, vec3(0.42, 0.40, 0.36), vec3(0.016)), alb)); micro.assign(select(dans, select(rideau, float(0.6), float(0.2)), float(1))); miroir.assign(select(dans, float(0.13), float(0))); tN.assign(h.xy.sub(0.5).mul(vec2(0.07, 0.03))); occ.assign(0.85);
      });
      If(est(T.ZINC), () => {
        const feuille = loc.x.div(0.65), joint = fract(feuille).lessThan(0.09), gondole = B.tirage(int(feuille.floor()).add(g.mul(5)), 31).xyz.sub(0.5).mul(0.18);
        alb.mulAssign(grain.x.mul(0.7).add(0.62).mul(select(joint, float(0.6), float(1))));
        const Nf = normalize(N.add(gondole)), R = reflect(V, Nf), h = normalize(S.sub(V)), a2 = 0.03; // aucune feuille n'est plane : le soleil y luit inégalement de l'une à l'autre
        ajout.addAssign(this.ciel(normalize(vec3(R.x, max(R.y, 0.02), R.z))).mul(0.16));
        const nh = max(dot(Nf, h), 0), dd = nh.mul(nh).mul(a2 - 1).add(1);
        ajout.addAssign(ecl.Esoleil.mul(float(a2 / Math.PI).div(dd.mul(dd))).mul(0.030).mul(max(dot(N, S), 0)));
      });
      If(est(T.MUR), () => { // pierre de taille : lits réguliers, blocs inégaux, salissures, lierre
        const u = loc.x, v = loc.y, lit = v.div(0.52).floor(), bloc = u.add(fract(lit.mul(0.5)).mul(1.3)).div(1.3).floor(), joint = fract(v.div(0.52)).lessThan(0.07).or(fract(u.add(fract(lit.mul(0.5)).mul(1.3)).div(1.3)).lessThan(0.03));
        const hb = B.tirage(int(bloc), int(lit).add(g.mul(17))), coul2 = B.fractal(vec2(u.mul(0.9), v.mul(0.10).add(9.1)), 3);
        alb.mulAssign(hb.x.mul(0.30).add(0.84)); alb.mulAssign(mix(vec3(0.42, 0.40, 0.38), vec3(1.12), smoothstep(0.30, 0.62, grain.x))); alb.mulAssign(mix(0.62, 1.06, smoothstep(0.35, 0.62, coul2.y)));
        alb.assign(select(joint, alb.mul(0.62), alb));
        const quai = loc.z.lessThan(0.5), eau = loc.z.greaterThan(3.5);
        // lierre et vigne vierge retombant du parapet
        const pousse = B.fractal(vec2(u.mul(0.055).add(3.7), 4.2), 3).z, long = smoothstep(0.52, 0.74, pousse).mul(7.5), frange = B.fractal(vec2(u.mul(0.8), v.mul(0.35)), 3).x.mul(3.2);
        const lierre = quai.and(v.greaterThan(float(6.9).sub(long).add(frange).sub(0.6))).and(long.greaterThan(0.6)), hf = B.tirage(int(u.mul(3.7)), int(v.mul(3.7)));
        alb.assign(select(lierre, mix(vec3(0.045, 0.075, 0.018), vec3(0.17, 0.10, 0.025), smoothstep(0.55, 0.95, hf.y.mul(0.5).add(pousse.mul(0.7)))).mul(hf.x.mul(1.1).add(0.45)), alb));
        micro.mulAssign(select(lierre, hf.z.mul(0.7).add(0.35), float(1))); occ.mulAssign(select(lierre, hf.w.mul(0.5).add(0.5), float(1)));
        const algue = smoothstep(1.0, 0.45, v.add(grain.y.mul(0.5))); alb.assign(select(eau, mix(alb, vec3(0.028, 0.034, 0.018), algue), alb));
        occ.mulAssign(select(quai, mix(0.7, 1, smoothstep(0, 2.5, v)), float(1)));
        ajout.addAssign(select(loc.z.greaterThan(2.5).and(eau.not()), alb.mul(ecl.sol).mul(0.10), vec3(0))); // dessous d'arche : lumière renvoyée par l'eau
      });
      If(est(T.ARCHE), () => {
        const x = abs(loc.x), y = loc.y, r = float(1.75), dans = x.lessThan(r).and(y.lessThan(2.6).or(length(vec2(x, y.sub(2.6))).lessThan(r))), bord = x.lessThan(2.1).and(y.lessThan(2.6).or(length(vec2(x, y.sub(2.6))).lessThan(2.1)));
        Discard(bord.not());
        alb.assign(select(dans, vec3(0.030, 0.026, 0.021), alb.mul(1.05))); micro.assign(select(dans, float(0), float(1))); occ.assign(select(dans, float(0.35), float(1)));
      });
      If(est(T.PIGNON), () => { alb.mulAssign(grain.x.mul(0.8).add(0.56)); occ.assign(0.9); });
      If(est(T.TOILE), () => { alb.assign(mix(alb, vec3(0.62, 0.58, 0.50), step(0.5, fract(loc.x.mul(1.1))).mul(step(0.6, B.tirage(g, 41).x)))); ajout.addAssign(alb.mul(ecl.Esoleil).mul(0.05)); });
      If(est(T.SOL), () => { alb.mulAssign(grain.x.mul(0.7).add(0.6)); });
      If(est(T.BLOC), () => { // immeubles lointains : trame de fenêtres seulement
        const f = fract(vec2(loc.x.div(2.9), loc.y.div(3.2))), h = B.tirage(int(loc.x.div(2.9)).add(g), int(loc.y.div(3.2))), fen = f.x.greaterThan(0.3).and(f.x.lessThan(0.7)).and(f.y.greaterThan(0.2)).and(f.y.lessThan(0.8));
        alb.assign(select(N.y.greaterThan(0.5), vec3(0.25, 0.27, 0.29), select(fen, vec3(0.03).add(h.x.mul(0.05)), alb.mul(0.92))));
      });
      If(est(T.ECORCE), () => { alb.assign(mix(vec3(0.10, 0.085, 0.06), mix(vec3(0.30, 0.29, 0.20), vec3(0.46, 0.43, 0.33), step(0.55, grain.y)), smoothstep(0.42, 0.56, grain.x))); });
      If(est(T.UNI), () => { miroir.assign(coul.a.mul(0.05)); });
      If(est(T.VITRE), () => { miroir.assign(0.12); });

      // ── lumière ──
      const E = ecl.Esoleil.mul(max(dot(N, S), 0)).mul(micro).mul(this.#soleilVu(P, N)).toVar();
      E.addAssign(this.#ambiante(N, P, N.mul(0.35).add(ecl.courant.xyz.mul(0.1))).mul(occ)); E.addAssign(this.#rebond(N).mul(occ));
      const Lo = alb.mul(E).mul(1 / Math.PI).add(ajout).toVar();
      If(miroir.greaterThan(0.001), () => { // vitres et carrosseries : ce qu'elles voient est l'autre rive, puis le ciel
        const Nv = normalize(N.add(D.mul(tN.x)).add(vec3(0, tN.y, 0))), R = reflect(V, Nv).toVar(), F = miroir.add(miroir.oneMinus().mul(pow(float(1).sub(max(dot(Nv, V.negate()), 0)), 5)));
        const c = this.ciel(normalize(vec3(R.x, max(R.y, 0.01), R.z))), masque = smoothstep(0.075, 0.125, R.y.add(B.lisse(vec2(atan(R.z, R.x).mul(31), 3)).x.sub(0.5).mul(0.05)));
        Lo.addAssign(mix(ecl.sol.mul(0.055), c, masque).mul(F));
      });
      return vec4(this.#voiler(Lo, P), 1);
    })();
    return [m, mo];
  }

  #materiauxFeuilles() {
    const { ecl, arbres, blocs } = this, m = new THREE.NodeMaterial(), mo = new THREE.NodeMaterial();
    m.name = 'Feuillages'; mo.name = 'Feuillages, ombres'; m.side = mo.side = THREE.DoubleSide;
    const vCentre = varying(vec3(0), 'vCentre'), vNormale = varying(vec3(0), 'vNormale'), vTeinte = varying(vec4(0), 'vTeinte'), vEpaisseur = varying(float(0), 'vEpaisseur'), coin = attribute('position', 'vec3');

    /** Pose d'une feuille : une masse de la couronne, un point dans cette masse, une orientation. */
    const feuille = (grossir) => {
      const bloc = blocs.element(instanceIndex).toVar(), ia = bloc.bitAnd(1023).toVar(), rang = bloc.shiftRight(10).toVar(), id = uint(coin.z.add(0.5));
      const A = arbres.element(ia.mul(3)).toVar(), C = arbres.element(ia.mul(3).add(1)).toVar(), D = arbres.element(ia.mul(3).add(2)).toVar(), gr = uint(D.x);
      const h = alea4(gr, rang, id, uint(7)).toVar(), k = alea4(gr, rang, id, uint(13)).toVar(), q = alea4(gr, rang, id, uint(29)).toVar();
      const im = uint(h.x.mul(NB_MASSES)), M = alea4(gr, im, uint(5), uint(3)).toVar(), M2 = alea4(gr, im, uint(5), uint(17)).toVar();
      const sphere = (a, b) => { const z = a.mul(2).sub(1), r = sqrt(max(z.mul(z).oneMinus(), 0)), t = b.mul(2 * Math.PI); return vec3(r.mul(cos(t)), z, r.mul(sin(t))); };
      const R = C.x, hc = A.w.sub(C.y).mul(0.5), dm = sphere(M.x.mul(0.86).add(0.14), M.y).toVar();
      // aucune couronne n'est une boule : chaque arbre a ses côtés forts, où les masses s'avancent, et ses creux ; une masse avancée est assez grosse pour rester soudée aux autres ; les arbustes, taillés, restent pleins
      const G = alea4(gr, uint(1), uint(9), uint(41)).mul(2 * Math.PI).toVar(), libre = smoothstep(0, 1, C.y).toVar(), port = sin(dm.x.mul(2.7).add(G.x)).mul(sin(dm.z.mul(2.7).add(G.y))).mul(0.40).add(sin(dm.y.mul(2.4).add(G.z)).mul(0.18)).sub(0.12).mul(libre).add(1).min(1.12);
      const ecart = M.z.sqrt().mul(0.44).add(0.38).mul(port).toVar(), centre = A.xyz.add(vec3(0, C.y.add(hc), 0)).add(dm.mul(vec3(R, hc, R)).mul(ecart));
      const rm = R.mul(max(M2.x.mul(0.20).add(mix(0.30, 0.235, libre)), ecart.mul(0.44))), df = sphere(h.y, h.z), p = centre.add(df.mul(vec3(1.05, hc.div(R).clamp(1, 1.7).mul(0.82), 1.05)).mul(rm).mul(h.w.pow(0.4).mul(0.62).add(0.38)));
      const n = normalize(df.mul(0.55).add(sphere(k.x, k.y).mul(0.95)).add(vec3(0, 0.30, 0)));
      const t1 = normalize(cross(n, sphere(k.z, k.w))), t2 = cross(n, t1), taille = C.z.mul(q.x.mul(0.6).add(0.7)).mul(grossir).mul(0.5);
      return { P: p.add(t1.mul(coin.x.mul(taille))).add(t2.mul(coin.y.mul(taille).mul(1.25))), p, n, q, masse: M2, C, D, place: p.sub(A.xyz.add(vec3(0, C.y.add(hc), 0))).div(vec3(R, hc, R)) };
    };
    m.vertexNode = Fn(() => {
      const f = feuille(float(1)), p = f.p.toVar();
      vCentre.assign(p); vNormale.assign(f.n);
      const b = dot(f.place, ecl.S).toVar(); vEpaisseur.assign(sqrt(max(b.mul(b).add(1).sub(dot(f.place, f.place)), 0)).sub(b).max(0)); // feuillage à traverser vers le soleil, en rayons de couronne
      vTeinte.assign(vec4(f.q.y, f.C.w.add(f.masse.y.sub(0.5).mul(0.30)).add(f.q.z.sub(0.5).mul(0.55)), f.q.w, f.D.y));
      const d = p.sub(vec3(...OEIL));
      return this.#projeter(f.P, atan(d.z, d.x));
    })();
    mo.vertexNode = Fn(() => this.tir.projeter(feuille(ecl.grossir).P))();
    mo.fragmentNode = vec4(0);

    m.fragmentNode = Fn(() => {
      const P = vCentre.toVar(), V = normalize(P.sub(vec3(...OEIL))).toVar(), n0 = normalize(vNormale), N = n0.mul(sign(dot(n0, V)).negate()).toVar(), S = ecl.S; // face tournée vers nous
      const v = vTeinte.x, j = vTeinte.y.add(ecl.feuillage.x.sub(0.3)).toVar(); // jaunissement
      const vert = mix(vec3(0.050, 0.076, 0.026), vec3(0.090, 0.112, 0.040), v), or = mix(vec3(0.26, 0.19, 0.060), vec3(0.21, 0.115, 0.045), vTeinte.z);
      const mur = smoothstep(0.42, 0.78, j).toVar(), rouge = smoothstep(1.2, 1.5, j).toVar(), force = vTeinte.w.mul(ecl.feuillage.y).toVar();
      const alb = mix(mix(vert, or, mur), vec3(0.13, 0.040, 0.030), rouge).mul(force).toVar(), tr = mix(mix(vec3(0.115, 0.145, 0.034), vec3(0.33, 0.230, 0.046), mur), vec3(0.17, 0.050, 0.034), rouge).mul(force).toVar(); // ce que la feuille renvoie, ce qu'elle laisse passer
      const ns = dot(N, S).toVar(), vu = this.#soleilVu(P, S, 0.42).toVar();
      const L = ecl.Esoleil.mul(vu).mul(max(ns, 0).mul(alb).add(max(ns.negate(), 0).mul(tr))).mul(1 / Math.PI).toVar();
      L.addAssign(ecl.Esoleil.mul(tr).mul(exp(vEpaisseur.mul(-1.7))).mul(0.13)); // le jour filtre de feuille en feuille : couronnes à contre-jour, claires au bord, sombres au cœur
      const amb = this.#ambiante(N, P, ecl.courant.xyz.mul(0.4)).add(this.#rebond(N).mul(0.45)).toVar();
      L.addAssign(alb.mul(1.15).mul(amb).mul(1 / Math.PI));
      const h = normalize(S.sub(V)), nh = max(dot(N, h), 0), a2 = 0.022, d = nh.mul(nh).mul(a2 - 1).add(1); // cuticule cirée
      L.addAssign(ecl.Esoleil.mul(vu).mul(max(ns, 0)).mul(float(a2 / Math.PI).div(d.mul(d))).mul(float(0.035).add(pow(float(1).sub(max(dot(h, S), 0)), 5)).mul(0.25)));
      const R = reflect(V, N); L.addAssign(this.ciel(normalize(vec3(R.x, max(R.y, 0.02), R.z))).mul(0.05).mul(select(R.y.greaterThan(0), float(1), float(0.2))).mul(amb.y.div(ecl.cube.element(2).y).clamp(0, 1)));
      return vec4(this.#voiler(L, P), 1);
    })();
    return [m, mo];
  }

  /**
   * Peint la sous-image `i` du panorama de la ville. Elles sont décalées d'une fraction de pixel, et chacune est
   * éclairée par une direction du ciel différente, avec son ombre : c'est leur moyenne qui fait l'image.
   */
  peindre(cible, i) {
    const { renderer: r, ecl } = this, d = ecl.dirs.array[i]; ecl.courant.value.copy(d);
    this.#ombrer(this.ombreCiel, new THREE.Vector3(d.x, d.y, d.z), 0.4);
    ecl.decal.value.set(((i * 0.7548776662) % 1 - 0.5) * 2 / cible.width, ((i * 0.5698402910) % 1 - 0.5) * 2 / cible.height);
    ecl.alea.value.set((i * 0.618034) % 1, (i * 0.414214) % 1);
    r.setRenderTarget(cible); r.render(this.vue, this.camera);
  }
  /** Ombres du soleil, à prendre avant la première sous-image. */
  ombrerSoleil() { this.#ombrer(this.ombre, this.ecl.S.value, 1); }
  #ombrer(o, dir, part) {
    const { renderer: r, ecl } = this; o.viser(dir, this.boite); this.tir.copier(o);
    this.feuilles[1].count = Math.ceil(this.nbBlocs * part); ecl.grossir.value = 1 / Math.sqrt(part);
    r.setRenderTarget(o.cible); r.render(this.vueOmbre, this.camera);
  }
}

/** Bloc de feuilles : des quadrilatères numérotés, posés par le vertex shader. */
function grappe() {
  const g = new THREE.BufferGeometry(), p = [], idx = [];
  for (let i = 0; i < FEUILLES_PAR_BLOC; i++) { p.push(-1, -1, i, 1, -1, i, 1, 1, i, -1, 1, i); idx.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3); }
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setIndex(idx);
  return g;
}

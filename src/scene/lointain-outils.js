// ─────────────────────────────────────────────────────────────────────────────
// Outils communs du lointain : repère de la ville, aléas, projection panoramique.
//
// Repère « ville », en mètres : x le long du fleuve (vers la gauche de la vue
// principale), y vers le haut depuis le dessus du parapet, z en travers du fleuve,
// vers la rive d'en face. Il se déduit du repère de l'oiseau par une rotation d'un
// nombre ENTIER de texels du panorama : passer de l'un à l'autre ne rééchantillonne rien.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import { Fn, Loop, int, texture, uniform, vec2, vec3, vec4, ivec2, uvec4, float, atan, asin, cos, sin, dot, select, min } from 'three/tsl';
import { PROFIL } from './parapet-pierre.js';
import { LONG } from './parapet-peau.js';

export const LARGEUR = 4096;             // panorama net
export const DECALAGE = 1468;            // rotation ville → monde, en texels
const A0 = DECALAGE / LARGEUR * 2 * Math.PI;
export const AXE_X = new THREE.Vector3(Math.cos(A0), 0, Math.sin(A0));   // le long du parapet
export const AXE_Z = new THREE.Vector3(-Math.sin(A0), 0, Math.cos(A0));  // vers la rive d'en face
export const OEIL = new THREE.Vector3(0, 0.24, 0);
export const EAU = -10, RUE = -1;        // niveaux, relatifs au dessus du parapet
/** Profil de la pierre, en mètres, déduit de celle que modèle parapet.js (dix unités par mètre). `fin` : longueur, de part et d'autre de l'oiseau, au-delà de laquelle le décor prend la suite. */
export const PARAPET = { axe: -PROFIL.axe / 10, demi: (PROFIL.plat + PROFIL.rayon) / 10, arrondi: PROFIL.rayon / 10, fin: LONG / 10, joints: 0.62, teinte: [0.26, 0.222, 0.180] };

export const versVille = d => new THREE.Vector3(d.dot(AXE_X), d.y, d.dot(AXE_Z));

/** Suite pseudo-aléatoire reproductible. */
export function alea(graine) {
  let a = graine >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Texture de bruit blanc : quatre aléas indépendants par texel, source de tous les bruits du décor. */
export function textureBlanche(graine = 5) {
  const N = 256, d = new Uint8Array(N * N * 4), r = alea(graine);
  for (let i = 0; i < d.length; i++) d[i] = r() * 256;
  const t = new THREE.DataTexture(d, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = t.magFilter = THREE.LinearFilter;
  t.name = 'Bruit blanc'; t.needsUpdate = true;
  return t;
}

/**
 * Nombre de tours d'une boucle, caché au compilateur de shaders : s'il le connaissait, il
 * déroulerait la boucle à chaque appel et la compilation durerait plusieurs fois plus.
 */
export const tours = n => uniform(n, 'int');

/** Fonctions de bruit adossées à la texture blanche : une seule lecture par octave, quatre canaux. */
export function bruits(blanc) {
  const borne = tours(16);
  const lisse = Fn(([p]) => { // bruit de valeur à raccord C1
    const i = p.floor(), f = p.sub(i), w = f.mul(f).mul(f.mul(-2).add(3));
    return texture(blanc, i.add(w).add(0.5).div(256)).level(0);
  }, { p: 'vec2', return: 'vec4' });
  const somme = Fn(([p, octaves, gain]) => { // octaves tournées, moyenne 0,5
    const s = vec4(0).toVar(), a = float(1).toVar(), tot = float(0).toVar(), q = vec2(p).toVar();
    Loop({ start: int(0), end: min(octaves, borne), type: 'int' }, () => {
      s.addAssign(lisse(q).mul(a)); tot.addAssign(a); a.mulAssign(gain);
      q.assign(vec2(q.x.mul(1.63).add(q.y.mul(1.21)), q.y.mul(1.63).sub(q.x.mul(1.21))).add(17.3));
    });
    return s.div(tot);
  }, { p: 'vec2', octaves: 'int', gain: 'float', return: 'vec4' });
  const tirage = (i, j) => texture(blanc).load(ivec2(i, j).bitAnd(255)); // aléas par case entière
  const fractal = (p, octaves, gain = 0.5) => somme(p, int(octaves), float(gain));
  return { lisse, tirage, fractal };
}

/** Quatre aléas dans [0, 1[ tirés de quatre entiers (PCG 4D). */
export const alea4 = Fn(([a, b, c, d]) => {
  const v = uvec4(a, b, c, d).toVar();
  v.assign(v.mul(1664525).add(1013904223));
  v.x.addAssign(v.y.mul(v.w)); v.y.addAssign(v.z.mul(v.x)); v.z.addAssign(v.x.mul(v.y)); v.w.addAssign(v.y.mul(v.z));
  v.assign(v.bitXor(v.shiftRight(uvec4(16))));
  v.x.addAssign(v.y.mul(v.w)); v.y.addAssign(v.z.mul(v.x)); v.z.addAssign(v.x.mul(v.y)); v.w.addAssign(v.y.mul(v.z));
  return vec4(v.shiftRight(uvec4(8))).mul(1 / 16777216);
}, { a: 'uint', b: 'uint', c: 'uint', d: 'uint', return: 'vec4' });

/** Direction (ville) → coordonnées dans un panorama couvrant les latitudes [bas, haut] (radians). */
export const uvPanorama = (d, bas, haut) => vec2(
  atan(d.z, d.x).mul(1 / (2 * Math.PI)).add(0.5),
  asin(d.y.clamp(-1, 1)).sub(bas).div(haut - bas),
);
/** Réciproque. */
export const directionPanorama = (uv, bas, haut) => {
  const lon = uv.x.sub(0.5).mul(2 * Math.PI), lat = uv.y.mul(haut - bas).add(bas), c = cos(lat);
  return vec3(c.mul(cos(lon)), sin(lat), c.mul(sin(lon)));
};

/** Projection parallèle ajustée à une boîte : sert aux ombres du soleil et à l'occultation du ciel. */
export class Ombre {
  constructor(renderer, taille, nom) {
    this.taille = taille; this.nom = nom; this.inverse = renderer.reversedDepthBuffer === true;
    this.x = uniform(new THREE.Vector4()); this.y = uniform(new THREE.Vector4()); this.z = uniform(new THREE.Vector4());
    this.metre = uniform(0.01); // un mètre, en profondeur normalisée
    this.lu = texture(new THREE.DepthTexture(1, 1, THREE.UnsignedShortType));
  }
  allouer(n = this.taille) {
    const c = this.cible = new THREE.RenderTarget(n, n, { format: THREE.RedFormat, type: THREE.UnsignedByteType, depthBuffer: true, generateMipmaps: false });
    c.depthTexture = new THREE.DepthTexture(n, n, THREE.UnsignedShortType); // seize bits : un centimètre sur toute la ville
    c.depthTexture.name = c.texture.name = this.nom;
    this.lu.value = c.depthTexture;
  }
  liberer() { this.cible.dispose(); this.cible = null; }
  /** Cadre la boîte vue depuis la direction `dir`. */
  viser(dir, boite) {
    const a = new THREE.Vector3(0, 1, 0).cross(dir); if (a.lengthSq() < 1e-8) a.set(1, 0, 0); // source au zénith
    const b = dir.clone().cross(a.normalize()), p = new THREE.Vector3();
    const bornes = [a, b, dir].map(axe => {
      let m = Infinity, M = -Infinity;
      for (let i = 0; i < 8; i++) { p.set(i & 1 ? boite.max.x : boite.min.x, i & 2 ? boite.max.y : boite.min.y, i & 4 ? boite.max.z : boite.min.z); const v = p.dot(axe); m = Math.min(m, v); M = Math.max(M, v); }
      return [m, M];
    });
    [[this.x, a], [this.y, b]].forEach(([u, axe], i) => { const [m, M] = bornes[i], k = 2 / (M - m); u.value.set(axe.x * k, axe.y * k, axe.z * k, -(M + m) / (M - m)); });
    const [m, M] = bornes[2], k = 1 / (M - m); // profondeur : 0 du côté de la source, 1 au plus loin
    this.z.value.set(-dir.x * k, -dir.y * k, -dir.z * k, M * k); this.metre.value = k;
  }
  copier(o) { for (const k of ['x', 'y', 'z']) this[k].value.copy(o[k].value); this.metre.value = o.metre.value; }
  /** Position de découpe d'un sommet. */
  projeter(P) {
    const p = vec4(P, 1), z = dot(p, this.z);
    return vec4(dot(p, this.x), dot(p, this.y), this.inverse ? z.oneMinus() : z, 1);
  }
  /** Place d'un point dans la carte (texels) et sa profondeur, avancée de `biais` mètres vers la source. */
  #situer(P, biais) {
    const p = vec4(P, 1).toVar(), c = vec2(dot(p, this.x).mul(0.5).add(0.5), dot(p, this.y).mul(-0.5).add(0.5)).mul(this.taille);
    return [c, dot(p, this.z).sub(float(biais).mul(this.metre)).toVar()];
  }
  #comparer(c, z) { const lu = float(this.lu.load(ivec2(c).clamp(0, this.taille - 1))); return select(this.inverse ? lu.oneMinus().greaterThan(z) : lu.greaterThan(z), float(1), float(0)); }
  /** 1 si le point voit la source, 0 sinon. */
  visible(P, biais) { return this.#comparer(...this.#situer(P, biais)); }
  /** Même question, réponse graduée : B-spline sur 4 × 4 texels, pour les ombres vues de près, où l'on compterait les texels. */
  douce(P, biais) {
    const [place, z] = this.#situer(P, biais), c = place.sub(0.5).toVar(), i = c.floor().toVar(), f = c.sub(i).toVar(), g = f.oneMinus().toVar(), s = float(0).toVar();
    const w = [g.mul(g).mul(g), f.mul(f).mul(f.mul(3).sub(6)).add(4), g.mul(g).mul(g.mul(3).sub(6)).add(4), f.mul(f).mul(f)].map(x => x.div(6).toVar());
    for (let b = 0; b < 4; b++) for (let a = 0; a < 4; a++) s.addAssign(this.#comparer(i.add(vec2(a - 1, b - 1)), z).mul(w[a].x).mul(w[b].y));
    return s;
  }
}

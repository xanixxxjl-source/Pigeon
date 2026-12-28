// ─────────────────────────────────────────────────────────────────────────────
// Flou de mouvement : l'image garde la trace d'un temps de pose de 1/125 s.
//
//   1. vitesse de l'oiseau en chaque point, sans redessiner la scène : la profondeur donne le point,
//      les os voisins disent d'où il vient ;
//   2. la plus grande vitesse de chaque carreau de l'image, puis de ses voisins : où chercher, et jusqu'où ;
//   3. pour chaque pixel et à chaque instant de la pose, ce qui passait là : un point de l'oiseau, ou le fond ;
//   4. les points isolés, là où la recherche s'est trompée, reprennent la couleur de leurs voisins.
//
// Le cou s'enroule et la tête pivote : chaque point suit son propre chemin. Ce qui ne bouge pas reste net,
// et l'appareil, lui, est sur pied : tourner autour de l'oiseau ne brouille rien. Oiseau calme : aucune passe.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import { Fn, If, Loop, bool, float, int, ivec2, vec2, vec3, vec4, uniform, uniformArray, uv, screenCoordinate, interleavedGradientNoise, getViewPosition, getScreenPosition, frameId, select, smoothstep, dot, length, min, max, texture } from 'three/tsl';
import { NC, OS, REPOS } from '../oiseau/squelette.js';
import { Passe } from './passe.js';

export const POSE = 1 / 125;
const PRISES = 24, SEUIL = 3; // SEUIL : déplacement, en pixels, sous lequel un point reste net ; au double, il a tout son flou
const LIGNES = 16;            // carreaux dans la hauteur de l'image ; un point parcourt au plus deux carreaux
const ECART = 0.1;            // deux points plus éloignés que cela en profondeur ne sont pas de la même surface
const PRESQUE = 16;           // un point de l'oiseau qui passe à moins de tant de pixels vaut mieux que le fond

/** L'oiseau au repos, en volumes : os, de, vers, rayon. Un point de l'image suit les os dont le volume est le plus proche. */
function volumes({ reposInv }) {
  const V = (x, y, z) => new THREE.Vector3(x, y, z), { racine, atlas, genou, cheville, pied } = REPOS, m = new THREE.Matrix4();
  const cou = [racine, ...reposInv.map(r => new THREE.Vector3().setFromMatrixPosition(m.copy(r).invert())), atlas];
  return [
    ['torse', V(0.32, 1.32, 0), V(-0.55, 0.85, 0), 0.42],
    ...Array.from({ length: NC }, (_, k) => [`cou${k + 1}`, cou[k + 1], cou[k + 2], 0.38 - 0.03 * k]),
    ['tete', V(0.50, 2.38, 0), V(0.60, 2.42, 0), 0.17], ['tete', V(0.72, 2.38, 0), V(0.95, 2.28, 0), 0.05],
    ['queue', V(-0.72, 0.55, 0), V(-1.45, 0.14, 0), 0.12],
    ...['D', 'G'].flatMap(c => { const s = c === 'D' ? 1 : -1; return [
      ['aile' + c, V(0.30, 1.50, 0.33 * s), V(-0.45, 0.98, 0.30 * s), 0.22], ['aile' + c, V(-0.50, 0.92, 0.27 * s), V(-1.35, 0.32, 0.14 * s), 0.13],
      ['tibia' + c, genou[c], cheville[c], 0.13], ['tarse' + c, cheville[c], pied[c], 0.05], ['pied' + c, pied[c], pied[c].clone().add(V(0.12, -0.03, 0)), 0.14],
    ]; }),
  ].map(([os, a, b, rayon]) => ({ os: OS[os], a, b, rayon }));
}

export class Mouvement {
  /**
   * @param {{squelette, camera, profondeur:TextureNode, normales:TextureNode, entree:THREE.Texture}} o
   * `normales` : son quatrième nombre vaut 1 sur l'oiseau ; `entree` : l'image, à la sortie de l'objectif
   */
  constructor({ squelette, camera, profondeur, normales, entree }) {
    this.squelette = squelette; this.camera = camera; this.entree = entree; this.duree = 0;
    this.volumes = volumes(squelette); this.avant = squelette.matrices.map(m => m.clone());
    this.donnees = this.volumes.flatMap(() => Array.from({ length: 5 }, () => new THREE.Vector4())); // de + rayon, vers + 1/longueur², trois lignes du déplacement
    const d = uniformArray(this.donnees, 'vec4'), n = this.volumes.length;
    const u = this.u = { taille: uniform(new THREE.Vector2(1, 1)), part: uniform(1), cote: uniform(40, 'int'), inverse: uniform(camera.projectionMatrixInverse), projection: uniform(camera.projectionMatrix) };

    // ── 1. vitesse : pixels parcourus pendant la pose ; éloignement ; 1 si le point bouge ──
    this.vitesses = new Passe('Vitesse', Fn(() => {
      const px = vec2(1).div(u.taille), p = uv().toVar(), z = float(2).toVar(), ici = vec2(0).toVar();
      for (const [x, y] of [[0, 0], [1.5, 1.5], [-1.5, 1.5], [1.5, -1.5], [-1.5, -1.5], [3, 0], [-3, 0], [0, 3], [0, -3]]) { // l'oiseau déborde de deux ou trois pixels : son contour adouci part avec lui
        const q = p.add(px.mul(vec2(x, y))).toVar(), e = profondeur.sample(q).r.toVar();
        If(normales.sample(q).a.greaterThan(0.5).and(e.lessThan(z)), () => { z.assign(e); ici.assign(q); });
      }
      const r = vec4(0, 0, getViewPosition(p, profondeur.sample(p).r, u.inverse).z.max(-1000), 0).toVar();
      If(z.lessThan(1), () => {
        const q = getViewPosition(ici, z, u.inverse).toVar(), s = vec3(0).toVar(), tot = float(0).toVar();
        Loop({ start: int(0), end: int(n), type: 'int' }, ({ i }) => {
          const k = i.mul(5).toVar(), A = d.element(k).toVar(), B = d.element(k.add(1)).toVar(), e = q.sub(A.xyz).toVar(); e.subAssign(B.xyz.mul(dot(e, B.xyz).mul(B.w).clamp()));
          const w = dot(e, e).div(A.w.mul(A.w)).add(0.05).pow(-4).toVar(), h = vec4(q, 1).toVar(); tot.addAssign(w);
          s.addAssign(vec3(dot(d.element(k.add(2)), h), dot(d.element(k.add(3)), h), dot(d.element(k.add(4)), h)).mul(w));
        });
        const v = ici.sub(getScreenPosition(s.div(tot), u.projection)).mul(u.taille).mul(u.part).toVar(), l = length(v).toVar();
        v.mulAssign(smoothstep(SEUIL, 2 * SEUIL, l).mul(float(u.cote).mul(2).div(l.max(1e-3)).min(1)));
        r.assign(vec4(v, q.z, select(l.greaterThan(SEUIL), 1, 0)));
      });
      return r;
    })());
    const vitesses = texture(this.vitesses.cible.texture), vit = p => vitesses.load(ivec2(p)).toVar();

    // ── 2. la plus rapide de chaque carreau, en deux temps : en largeur puis en hauteur ; puis celle des neuf carreaux alentour ──
    const plusVite = (nom, source, nb, ou) => {
      const s = texture(source.cible.texture);
      return new Passe(nom, Fn(() => {
        const p = ivec2(screenCoordinate.xy).toVar(), m = vec2(0).toVar(), l = float(0).toVar();
        Loop({ start: int(0), end: nb, type: 'int' }, ({ i }) => { const v = s.load(ou(p, i)).xy.toVar(), k = dot(v, v).toVar(); If(k.greaterThan(l), () => { l.assign(k); m.assign(v); }); });
        return vec4(m, 0, 1);
      })());
    };
    this.bandes = plusVite('Vitesse, bandes', this.vitesses, u.cote, (p, i) => ivec2(p.x.mul(u.cote).add(i), p.y));
    this.carreaux = plusVite('Vitesse, carreaux', this.bandes, u.cote, (p, i) => ivec2(p.x, p.y.mul(u.cote).add(i)));
    this.voisins = plusVite('Vitesse, voisins', this.carreaux, int(9), (p, i) => p.add(ivec2(i.mod(3), i.div(3))).sub(1));
    const voisins = texture(this.voisins.cible.texture);

    // ── 3. la pose ──
    const image = texture(entree);
    this.pose = new Passe('Flou de mouvement', Fn(() => {
      const X = screenCoordinate.xy.toVar(), couleur = p => image.sample(p.div(u.taille)).level(0).rgb, c = couleur(X).toVar();
      const vm = voisins.load(ivec2(X.div(float(u.cote)))).xy.toVar(), lm = length(vm).toVar();
      If(lm.greaterThan(1), () => {
        const g = vit(X), dedans = g.w.greaterThan(0.5).toVar(), marge = length(g.xy).mul(0.3).add(2).toVar(), meme = e => e.z.sub(g.z).abs().lessThan(ECART).or(e.w.greaterThan(0.5).and(length(e.xy.sub(g.xy)).lessThan(marge))); // un voisin de la même surface : aussi loin, ou aussi rapide
        const nb = lm.div(3).ceil().clamp(8, PRISES).toVar(), alea = interleavedGradientNoise(X.add(float(frameId.mod(64)).mul(5.588238))).toVar();
        // devant et derrière sur le chemin, du plus loin au plus près. X est sur l'oiseau : ce qu'il cache, à en juger par ce qui borde son contour ; `r` dit où cela commence,
        // en demi-déplacements (nul : trop loin). X est sur le fond : la vitesse du point de l'oiseau le plus proche
        const chemin = select(dedans, g.xy, vm).toVar(), pres = g.xy.toVar(), cotes = [0.5, -0.5].map(sens => ({ sens, r: float(0).toVar() }));
        for (const k of [1, 0.8, 0.62, 0.46, 0.32, 0.2, 0.1, 0.04]) for (const { sens, r } of cotes) {
          const e = vit(X.add(chemin.mul(k * sens)));
          If(dedans, () => { If(e.z.lessThan(g.z).and(meme(e).not()), () => { r.assign(k); }); }).ElseIf(e.w.greaterThan(0.5), () => { pres.assign(e.xy); });
        }
        const bords = cotes.map(({ sens, r }) => ({ part: select(r.greaterThan(0), r.max(0.01).reciprocal(), 0).toVar(), ou: x => X.add(g.xy.mul(r.add(r.mul(0.5).add(0.1).mul(x)).mul(sens))).toVar() }));
        const tot = bords[0].part.add(bords[1].part).toVar();
        c.assign(vec3(0));
        Loop({ start: int(0), end: int(nb), type: 'int' }, ({ i }) => {
          const x = float(i).add(alea).div(nb).toVar(), t = x.sub(0.5).toVar();
          // un point qui file vers ici ; puis, à sa propre vitesse, celui qui y passe vraiment : d'abord parmi les plus rapides, puis près d'ici ; du fond, dans l'autre ordre.
          // `faute` : de combien de pixels il manque X ; `presque` : celui qui le manque le moins
          const passe = bool(false).toVar(), Y = vec2(0).toVar(), presque = vec2(0).toVar(), moindre = float(PRESQUE).toVar();
          for (const depart of [select(dedans, vm, pres), select(dedans, pres, vm)]) If(passe.not(), () => {
            const a = vit(X.sub(depart.mul(t))); a.assign(vit(X.sub(a.xy.mul(t)))); Y.assign(X.sub(a.xy.mul(t)));
            const b = vit(Y), faute = length(b.xy.sub(a.xy)).mul(t.abs()).toVar();
            If(a.w.mul(b.w).greaterThan(0.5), () => {
              If(faute.lessThan(moindre), () => { moindre.assign(faute); presque.assign(Y); });
              passe.assign(faute.lessThan(length(b.xy).mul(t.abs()).mul(0.15).add(1.5)).and(b.z.greaterThan(g.z.sub(ECART))));
            });
          });
          If(passe, () => { c.addAssign(couleur(Y)); }).Else(() => { // sinon ce qui est en X, à sa propre vitesse ; s'il vient de s'écarter, un point de l'oiseau tout proche ; à défaut, ce qu'il cachait
            const W = X.sub(g.xy.mul(t)).toVar(), e = vit(W);
            If(meme(e).or(tot.equal(0)), () => { c.addAssign(couleur(select(meme(e), W, X))); }).ElseIf(moindre.lessThan(PRESQUE), () => { c.addAssign(couleur(presque)); })
              .Else(() => { for (const { part, ou } of bords) { const q = ou(x); c.addAssign(couleur(select(e.w.greaterThan(0.5).and(vit(q).w.lessThan(0.5)), W, q)).mul(part).div(tot)); } }); // le décor ne se montre que là où l'oiseau, à sa vitesse, a vraiment quitté la place
          });
        });
        c.divAssign(nb);
      });
      return vec4(c, 1);
    })());

    // ── 4. là où la pose a changé l'image, un point plus clair ou plus sombre que ses huit voisins rentre dans le rang ──
    const pose = texture(this.pose.cible.texture);
    this.image = new Passe('Flou de mouvement, points isolés', Fn(() => {
      const p = ivec2(screenCoordinate.xy).toVar(), c = pose.load(p).rgb.toVar(), e = c.sub(image.load(p).rgb).abs();
      If(e.x.add(e.y).add(e.z).greaterThan(1e-3), () => {
        const bas = vec3(1e9).toVar(), haut = vec3(0).toVar();
        for (const [x, y] of [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]) { const v = pose.load(p.add(ivec2(x, y))).rgb.toVar(); bas.assign(min(bas, v)); haut.assign(max(haut, v)); }
        c.assign(c.clamp(bas, haut));
      });
      return vec4(c, 1);
    })());
  }

  /** La pose s'ouvre maintenant ; l'image sera prise dans `duree` secondes. */
  ouvrir(duree) { this.duree = duree; this.squelette.matrices.forEach((m, i) => this.avant[i].copy(m)); }

  /** Rapporte à l'appareil ce que chaque os a parcouru.   @returns {number} plus grand déplacement, en pixels */
  #mesurer({ x, y }) {
    const { volumes, donnees, avant, squelette: { matrices }, camera, u } = this, vue = camera.matrixWorldInverse; let pire = 0, os = -1;
    u.taille.value.set(x, y); u.cote.value = Math.ceil(y / LIGNES); u.part.value = this.duree ? POSE / this.duree : 0; camera.updateMatrixWorld();
    const echelle = camera.projectionMatrix.elements[5] * y / 2 * u.part.value;
    volumes.forEach((v, i) => {
      const [A, B, ...L] = donnees.slice(5 * i, 5 * i + 5); if (v.os !== os) { os = v.os; _d.copy(matrices[os]).invert().premultiply(avant[os]); }
      _a.copy(v.a).applyMatrix4(matrices[os]); _b.copy(v.b).applyMatrix4(matrices[os]);
      for (const p of [_a, _b]) for (const [ay, az] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { _p.set(p.x, p.y + ay * v.rayon, p.z + az * v.rayon); const loin = _p.distanceTo(camera.position); pire = Math.max(pire, _p.distanceTo(_q.copy(_p).applyMatrix4(_d)) * echelle / loin); }
      _a.applyMatrix4(vue); _b.applyMatrix4(vue).sub(_a); A.set(..._a, v.rayon); B.set(..._b, 1 / Math.max(1e-6, _b.lengthSq()));
      const e = _m.copy(camera.matrixWorld).premultiply(_d).premultiply(vue).elements; L.forEach((l, k) => l.set(e[k], e[k + 4], e[k + 8], e[k + 12]));
    });
    return pire;
  }

  /** @returns {THREE.Texture} l'image, brouillée là où l'oiseau a bougé ; telle quelle s'il est calme. `toujours` : pour préparer les shaders */
  rendre(renderer, taille, toujours) {
    if (this.#mesurer(taille) < SEUIL && !toujours) return this.entree;
    const { value: cote } = this.u.cote; _t.set(Math.ceil(taille.x / cote), taille.y);
    this.vitesses.rendre(renderer, taille); this.bandes.rendre(renderer, _t); _t.y = Math.ceil(taille.y / cote); this.carreaux.rendre(renderer, _t); this.voisins.rendre(renderer, _t);
    this.pose.rendre(renderer, taille); return this.image.rendre(renderer, taille);
  }
}
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _p = new THREE.Vector3(), _q = new THREE.Vector3(), _d = new THREE.Matrix4(), _m = new THREE.Matrix4(), _t = new THREE.Vector2();

// ─────────────────────────────────────────────────────────────────────────────
// Moteur de plumage.
//
// Une plume = une nervure (Bézier quadratique) + deux vecteurs latéraux. Ces cinq
// vecteurs sont recalculés à chaque image par un compute shader : liaison au
// squelette, gonflement, respiration, vent, inertie. Le vertex shader n'a plus qu'à
// étendre la nappe de la plume autour de sa nervure.
//
// Tampon statique (KS vec4 par plume)
//   0-2 : points p0, p1, p2 au repos ; w = coordonnée de chaîne torse → cou → tête
//   3   : part de liaison à l'os rigide pour p0, p1, p2 ; w = indice de cet os, plus un demi pour une plume que le cou ne doit pas vriller
//   4   : latéral à la base, demi-largeur        5 : latéral à la pointe, longueur
//   6   : couleur, graine                        7 : couleur de pointe, début du dégradé
//   8   : couche × 2 + miroir, iridescence (force, épaisseur nm), rugosité
//   9   : bande sombre (début, fin, douceur, force)
//   10  : gonflement (cou, corps), raideur, prise au vent
//   11  : cambrure, début de la partie visible, transmission, respiration
//   12  : vexille externe blanc, frange claire, suivi des barbes par le motif, assombrissement du rachis
//   14  : biais (obliquité de la pointe), décalage de lecture d'ombre, portée sous laquelle on ignore l'ombre des voisines (négative : gardée telle quelle, aile levée), obliquité du motif
//   15  : ouverture de la queue en éventail (−1 à gauche … 1 à droite), ou, au-delà de ±2, numéro de la fiche de déploiement (négatif : plume du corps) ; part du mouvement du cou suivie dans le plan de la peau, pour p0, p1, p2
//   13  : ombre à la naissance de la partie visible, contraste des barbes, relief, dentelure du motif
// Tampon dynamique (KD vec4 par plume), en double : la pose précédente ne sert qu'à une passe de vitesse, que le rendu actuel ne demande pas
//   0-2 : p0, p1, p2 ; w = soulèvement (gonflement et plis), longueur, demi-largeur
//   3-4 : latéraux ; w = cambrure, biais
// Tampon des galbes (4 vec4 par plume)
//   0-2 : écart à la lame simple le long de la normale, polynôme de la position en long t et en travers a
//         (1, a, a², t, ta, ta², t², t²a, t²a², t³, t³a) ; le dernier nombre dit d'où est la plume (0 corps, 1 aile droite, 2 aile gauche, 3 queue ou croupion)
//   3   : avance vers l'œil au tracé — à la base, au milieu, à la pointe, puis pente en travers : elle grossit l'écart entre feuillets sans
//         rien déplacer à l'image, et deux plumes qui se touchent ne se percent plus
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import {
  Fn, attribute, instancedArray, instanceIndex, uniform, uniformArray, varying, varyingProperty, int, float, vec2, vec3, vec4, frontFacing,
  mix, clamp, max, min, cross, dot, normalize, floor, exp, sin, cos, sqrt, length, smoothstep, If, positionPrevious, normalLocal, tangentLocal, select,
  property, cameraPosition, cameraProjectionMatrix, positionView,
} from 'three/tsl';
import { NC, OS, REPOS } from '../oiseau/squelette.js';
import { COUCHES, largeurSilhouette } from './atlas.js';
import { BALAYAGE, deployer } from '../oiseau/deploiement.js';
import { lissage } from '../oiseau/surface.js';

export const KS = 16, KD = 5, KF = 9;

/** Finesse des maillages : [segments en travers, segments en long]. */
const GRILLES = {
  tete: [2, 5], cou: [4, 8], collier: [4, 8], corps: [4, 9], duvet: [2, 6], couverture: [4, 10], longue: [4, 10],
  secondaire: [6, 18], primaire: [6, 24], rectrice: [6, 20],
};
export const TYPES = Object.keys(GRILLES);
const GRANDES = new Set(['primaire', 'secondaire', 'rectrice']), _m = new THREE.Matrix4();

/** Nappe (a ∈ [−1, 1], t ∈ [0, 1]) ajustée à la silhouette du type, pour ne pas dessiner de vide. */
function nappe(type, facteur = 1) {
  const [nu0, nv0] = GRILLES[type];
  const nu = Math.max(2, Math.round(nu0 * facteur / 2) * 2), nv = Math.max(3, Math.round(nv0 * facteur));
  const pos = [], uv = [], idx = [];
  const ts = Array.from({ length: nv + 1 }, (_, j) => { // rangs resserrés vers la pointe
    const x = j / nv; return x * 0.75 + 0.25 * (1 - (1 - x) * (1 - x));
  });
  const largeur = t => { // enveloppe de la silhouette sur le voisinage du rang
    let m = 0; for (let k = -4; k <= 4; k++) m = Math.max(m, largeurSilhouette(type, Math.min(0.999, Math.max(0.001, t + k * 0.014))));
    return Math.min(1, m * 1.06 + 0.05);
  };
  for (const t of ts) {
    const l = largeur(t);
    for (let i = 0; i <= nu; i++) { const a = (i / nu * 2 - 1) * l; pos.push(a, t, 0); uv.push(a * 0.5 + 0.5, t); }
  }
  // enroulement direct vu du côté de la normale N = S × T
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1;
    idx.push(a, b, d, a, d, c);
  }
  const g = new THREE.BufferGeometry(), n = pos.length / 3;
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(Array.from({ length: n }, () => [0, 0, 1]).flat(), 3));
  g.setAttribute('tangent', new THREE.Float32BufferAttribute(Array.from({ length: n }, () => [1, 0, 0, 1]).flat(), 4));
  g.setIndex(idx);
  return g;
}

export class Plumage {
  /**
   * @param {THREE.WebGPURenderer} renderer
   * @param {import('../oiseau/squelette.js').Squelette} squelette
   * @param {object[]} plumes  descriptions (voir `encoder`)
   */
  constructor(renderer, squelette, plumes, { finesse = 1, eventail = null } = {}) {
    this.renderer = renderer;
    this.squelette = squelette;
    const rang = Object.fromEntries(TYPES.map((t, i) => [t, i]));
    plumes = plumes.concat(deployer(plumes)).sort((a, b) => rang[a.type] - rang[b.type]);
    this.nb = plumes.length;
    this.lots = [];
    for (let i = 0; i < plumes.length;) {
      let j = i; while (j < plumes.length && plumes[j].type === plumes[i].type) j++;
      this.lots.push({ type: plumes[i].type, debut: i, nb: j - i });
      i = j;
    }
    const deployees = [false, true].map(g => plumes.filter(p => p.fiche && p.fiche.gauche === g)), fiches = new Float32Array(Math.max(1, deployees.flat().length) * KF * 4);
    deployees.flat().forEach((p, i) => { p.eventail = p.fiche.corps ? -i - 2 : i + 2; encoderFiche(p, fiches, i * KF * 4); });
    const donnees = new Float32Array(this.nb * KS * 4);
    plumes.forEach((p, i) => encoder(p, donnees, i * KS * 4));
    this.fiches = instancedArray(fiches, 'vec4').setName('plumesFiches');
    this.nbDroite = deployees[0].length;
    this.stat = instancedArray(donnees, 'vec4').setName('plumesRepos');
    const galbes = new Float32Array(this.nb * 16);
    plumes.forEach((p, i) => { if (p.avance) { galbes.set(p.galbe ?? [], i * 16); galbes[i * 16 + 11] = p.aile; galbes.set(p.avance, i * 16 + 12); } });
    this.galbe = instancedArray(galbes, 'vec4').setName('plumesGalbe');
    this.dyn = instancedArray(this.nb * KD, 'vec4').setName('plumesPose');
    this.prec = instancedArray(this.nb * KD, 'vec4').setName('plumesPosePrecedente');
    this.etat = instancedArray(this.nb * 3, 'vec4').setName('plumesEtat'); // écart de la pointe et sa vitesse ; position de l'ancrage ; vitesse de l'ancrage
    this.os = uniformArray(squelette.matrices, 'mat4');
    this.u = {
      dt: uniform(1 / 60), temps: uniform(0), raz: uniform(1),
      eventail: uniform(0), charniere: uniform(new THREE.Vector3(...(eventail?.centre ?? [0, 0, 0]))), axeEventail: uniform(new THREE.Vector3(...(eventail?.axe ?? [0, 1, 0]))),
      ailes: uniform(new THREE.Vector4()), // aile droite puis gauche : ouverture, envol (0 : posée contre le corps)
      degage: uniform(new THREE.Vector2()), // aile droite, aile gauche : 1 quand elle est assez loin du collier pour qu'il se recouche dessous
      milieuD: uniform(new THREE.Vector4()), milieuG: uniform(new THREE.Vector4()), // plan sagittal du torse, vu de chaque aile
      gonfleCou: uniform(0), gonfleCorps: uniform(0), souffle: uniform(0),
      vent: uniform(new THREE.Vector3(-0.3, 0, 0.12)), rafale: uniform(0.35), inertie: uniform(0.8), repli: uniform(new THREE.Vector2()), versTorse: uniform(new THREE.Matrix4()), // repli : 1 quand le cou se renverse sur l'aile droite, sur l'aile gauche
    };
    this.amplitude = eventail?.amplitude ?? 0;
    this.decalage = uniform(0, 'uint').onObjectUpdate(({ object }) => object.userData.decalage);
    this.idSommet = instanceIndex.add(this.decalage);
    this.id = varying(this.idSommet, 'vPlume');
    const pose = this.idSommet.mul(KD);
    const code = this.stat.element(this.idSommet.mul(KS).add(15)).x, cote = select(code.abs().lessThan(this.nbDroite + 2), this.u.ailes.xy, this.u.ailes.zw), aile = select(code.greaterThanEqual(2), cote, vec2(0)), F = k => this.fiches.element(int(code.abs()).sub(2).max(0).mul(KF).add(k));
    this.aile = varying(vec4(mix(this.stat.element(this.idSommet.mul(KS).add(14)).w, F(8).x, aile.x), aile.y, F(7).xw.mul(aile.y)), 'vAile').setInterpolation('flat'); // biais du motif ; plume d'aile : envol, reflets perdus, part du revers pâle
    this.teinte = [5, 6].map(k => varying(F(k).mul(select(code.lessThan(-1), smoothstep(F(0).x, F(0).x.add(0.2), cote.y), mix(smoothstep(0.05, 0.5, aile.x), aile.y, F(7).x))), 'vTeinte' + k));
    // aile droite, aile gauche : 1 repliée. Une plume d'aile n'abandonne son galbe qu'en s'ouvrant ; celle du corps reprend le sien dès que l'aile s'en va
    const [plaqueD, plaqueG] = [this.u.ailes.xy, this.u.ailes.zw].map(a => select(this.dyn.element(pose.add(2)).w.greaterThan(0), select(code.greaterThanEqual(2), a.x, a.y).oneMinus().max(0), 0)); this.u.plaque = { x: plaqueD, y: plaqueG };
    this.soulevement = varying(this.dyn.element(pose).w.mul(this.dyn.element(pose.add(1)).w), 'vSoulevement'); // gonflement × longueur : hauteur gagnée sur les voisines
    this.avance = property('float', 'avanceTrace');
    this.sousCou = varyingProperty('float', 'vSousCou'); // part cachée par le cou renversé (voir `ceder`)
    this.calcul = this.#creerCalcul();
    this.position = this.#creerSommet();
    this.groupe = new THREE.Group();
    this.groupe.name = 'Plumage';
    this.maillages = [];
    this.finesse = finesse;
  }

  /** Crée les maillages ; `materiaux(type)` renvoie le matériau à utiliser pour un type de plume. */
  habiller(materiaux) {
    for (const lot of this.lots) {
      const m = new THREE.Mesh(nappe(lot.type, this.finesse), materiaux(lot.type));
      m.name = `plumes ${lot.type}`;
      m.count = lot.nb;
      m.userData.decalage = lot.debut;
      m.frustumCulled = false;
      m.castShadow = m.receiveShadow = true;
      this.groupe.add(m);
      this.maillages.push(m);
      if (m.material.prepasse) { // profondeur seule, dessinée d'abord
        const q = new THREE.Mesh(m.geometry, m.material.prepasse);
        q.name = m.name + ' (profondeur)'; q.count = m.count; q.userData = m.userData; q.renderOrder = -1; q.frustumCulled = false;
        this.groupe.add(q);
      }
    }
    return this.groupe;
  }

  /**
   * Donnée statique k de la plume courante (fragment). L'aile ouverte montre des vexilles plus pâles, une barre plus étroite, et des rangs qui ne sont
   * plus de biais : les écarts s'ajoutent, nuls quand l'aile est pliée. Levée, ce n'est plus qu'une lame mince : sa propre épaisseur doit suffire à l'ombrer.
   */
  donnee(k) {
    const d = this.stat.element(this.id.mul(KS).add(k)), [c, p] = this.teinte;
    if (k === 6) return vec4(d.xyz.add(c.xyz), d.w);
    if (k === 7) return d.add(p);
    if (k === 8) return vec4(d.x, d.y.mul(this.aile.z.oneMinus()), d.zw);
    if (k === 9) return vec4(d.x.add(c.w), d.yzw);
    return k === 14 ? vec4(d.xy, mix(d.z, min(d.z, 0.02), this.aile.y).max(select(frontFacing, d.z.negate(), min(d.z.negate(), 0.02))), this.aile.x) : d;
  }

  // ── Compute : pose courante des plumes ─────────────────────────────────────
  #creerCalcul() {
    const { stat, dyn, prec, etat, os, u, fiches, nbDroite } = this;
    // Somme pondérée de quatre os le long de la chaîne (B-spline cubique), w = 1 point, 0 vecteur
    const lier = (v, w, c) => {
      const i0 = floor(c).toVar(), f = c.sub(i0).toVar(), g = f.oneMinus().toVar();
      const f2 = f.mul(f).toVar(), f3 = f2.mul(f).toVar();
      const poids = [
        g.mul(g).mul(g).div(6),
        f3.mul(3).sub(f2.mul(6)).add(4).div(6),
        f3.mul(-3).add(f2.mul(3)).add(f.mul(3)).add(1).div(6),
        f3.div(6),
      ];
      const r = vec3(0).toVar(), h = vec4(v, w).toVar();
      poids.forEach((p, k) => r.addAssign(os.element(int(i0).add(k - 1).clamp(0, NC + 1)).mul(h).xyz.mul(p)));
      return r;
    };
    return Fn(() => {
      const b = instanceIndex.mul(KS).toVar(), d = instanceIndex.mul(KD).toVar(), e = instanceIndex.mul(3).toVar();
      const S = k => stat.element(b.add(k));
      for (let k = 0; k < KD; k++) prec.element(d.add(k)).assign(dyn.element(d.add(k)));
      const A0 = S(0).toVar(), A1 = S(1).toVar(), A2 = S(2).toVar(), R = S(3).toVar();
      const L0 = S(4).toVar(), L1 = S(5).toVar(), dyna = S(10).toVar(), divers = S(11).toVar(), biais = S(14).x.toVar();
      // éventail : la plume tourne autour de la charnière de la queue, avant d'être liée au squelette
      const code = S(15).x.toVar(), ev = select(code.abs().lessThan(2), code, 0).mul(u.eventail).toVar();
      If(ev.abs().greaterThan(1e-4), () => {
        const c = cos(ev).toVar(), si = sin(ev).toVar(), k = u.axeEventail;
        const tourner = v => v.mul(c).add(cross(k, v).mul(si)).add(k.mul(dot(k, v).mul(c.oneMinus())));
        for (const A of [A0, A1, A2]) A.xyz.assign(tourner(A.xyz.sub(u.charniere)).add(u.charniere));
        const toit = smoothstep(0, 0.45, u.eventail).mul(0.85).toVar(); // fermée, la queue est un toit ; étalée, elle s'aplatit
        for (const A of [L0, L1]) A.xyz.assign(tourner(A.xyz.sub(k.mul(dot(k, A.xyz).mul(toit)))));
        divers.x.mulAssign(toit.oneMinus());
      });
      // aile qui s'ouvre : chaque plume suit sa fiche ; celles du corps qui reposaient sur l'aile, ou dessous, reprennent leur place
      const fiche = int(code.abs()).sub(2).toVar(), osAile = int(R.w).sub(OS.aileD).toVar();
      const aile = select(fiche.greaterThanEqual(0), select(fiche.lessThan(nbDroite), u.ailes.xy, u.ailes.zw), select(osAile.equal(0), u.ailes.xy, select(osAile.equal(1), u.ailes.zw, vec2(0)))).toVar();
      If(aile.y.greaterThan(0), () => {
        If(fiche.greaterThanEqual(0), () => {
          const F = k => fiches.element(fiche.mul(KF).add(k)), F0 = F(0).toVar(), F1 = F(1).toVar(), F2 = F(2).toVar();
          const corps = code.lessThan(0).toVar(), libre = smoothstep(F0.x, F0.x.add(0.2), aile.y).toVar(), rentree = select(corps, F0.y, 0).toVar(), k = select(corps, select(rentree.greaterThan(0), smoothstep(0.35, 0.65, libre), libre), aile.x).toVar(), epaule = vec3(REPOS.epaule.D.x, REPOS.epaule.D.y, 0);
          const tour = a => { const c = cos(a).toVar(), si = sin(a).toVar(); return v => vec3(v.x.mul(c).sub(v.y.mul(si)), v.x.mul(si).add(v.y.mul(c)), v.z); };
          const bras = tour(select(corps, 0, k.mul(BALAYAGE))), propre = tour(F0.w.mul(k).add(F(8).w.mul(k.mul(k.oneMinus()).mul(4))));
          const rentre = F(4).w.mul(aile.y).mul(smoothstep(0.1, 1, aile.x).oneMinus()).toVar(), M0 = mix(A0.xyz, A1.xyz, rentre).toVar(), M1 = mix(A1.xyz, A2.xyz, rentre).toVar(); // naissances qui dépasseraient du bord d'attaque
          A0.xyz.assign(mix(M0, M1, rentre)); A1.xyz.assign(M1);
          const V1 = A1.xyz.sub(A0.xyz).add(F1.xyz.mul(k)).toVar(), V2 = A2.xyz.sub(A0.xyz).add(F2.xyz.mul(k)).toVar(), B0 = A0.xyz.sub(epaule).add(select(corps, vec3(0), F0.xyz.mul(k).add(vec3(0, 0, F(8).z.mul(k.mul(k.oneMinus()).mul(4)))))).toVar();
          // le collier posé sur l'aile se rentre le temps d'en descendre, chaque plume réduite à ce que ses deux places ont en commun : il ne la traverse pas
          const c = rentree.mul(smoothstep(F0.x.mul(0.1), F0.x.mul(0.1).add(0.12), aile.y)).mul(smoothstep(F0.x, F0.x.add(0.4), select(fiche.lessThan(nbDroite), u.degage.x, u.degage.y)).oneMinus()).oneMinus().toVar(), au = (a, b) => a.mul(c.mul(c.oneMinus()).mul(2)).add(b.mul(c.mul(c)));
          V2.assign(au(V1, V2)); V1.mulAssign(c); A2.w.assign(A0.w.add(au(A1.w.sub(A0.w), A2.w.sub(A0.w)))); A1.w.assign(mix(A0.w, A1.w, c)); R.z.assign(R.x.add(au(R.y.sub(R.x), R.z.sub(R.x)))); R.y.assign(mix(R.x, R.y, c));
          A0.xyz.assign(bras(B0).add(epaule)); A1.xyz.assign(A0.xyz.add(propre(V1))); A2.xyz.assign(A0.xyz.add(propre(V2)));
          const G0 = L0.xyz.add(F(3).xyz.mul(k)).toVar(), G1 = L1.xyz.add(F(4).xyz.mul(k)).toVar();
          const levee = F(7).z.toVar(), large = mix(L0.w, mix(levee.abs(), F1.w, k), select(corps, k, select(levee.lessThan(0), 1, smoothstep(0.85, 1, aile.y))));
          L0.assign(vec4(propre(G0), select(levee.lessThan(0).and(aile.y.lessThan(0.95)), 0, large))); L1.assign(vec4(propre(G1), mix(L1.w, F2.w, k)));
          // levées ensemble au-dessus du dos, les ailes se joignent sans se traverser : une plume qui passerait le plan du milieu glisse vers le bas le long de l'aile, puis s'efface ; sa doublure se plaque contre ce plan
          const milieu = select(fiche.lessThan(nbDroite), u.milieuD, u.milieuG).toVar(), dorsal = vec3(-0.438, 0.899, select(fiche.lessThan(nbDroite), float(-0.45), 0.45)).toVar(), pas = min(dot(milieu.xyz, dorsal), -0.3).toVar(), jointes = select(corps, 0, min(u.ailes.y, u.ailes.w)).toVar();
          const passe = (A, e) => max(float(e).sub(dot(milieu, vec4(A.xyz, 1))), 0).mul(jointes), trop = A => passe(A, 0.02), dessous = levee.lessThan(0).toVar(), doublee = A => dot(milieu, vec4(A.xy, A.z.add(F(8).y), 1));
          L0.w.mulAssign(select(dessous, select(min(doublee(A0), doublee(A2)).lessThan(0.012).and(jointes.greaterThan(0.5)), 1, 0), smoothstep(0.08, 0.2, max(trop(A0), trop(A2)))).oneMinus());
          for (const A of [A0, A1, A2]) A.xyz.addAssign(select(dessous, milieu.xyz.mul(passe(A, 0.008)), dorsal.mul(trop(A).div(pas))));
          biais.assign(mix(biais, F(3).w, k)); divers.x.assign(mix(divers.x, F(7).y, k)); R.xyz.assign(mix(R.xyz, select(corps, select(osAile.equal(0).or(osAile.equal(1)), vec3(0), R.xyz), vec3(1)), select(corps, libre, aile.y))); // celles du croupion et du ventre gardent leur os
        }).Else(() => { R.xyz.mulAssign(aile.y.oneMinus()); });
      });
      const rigide = os.element(int(R.w)).toVar();
      const p0 = lier(A0.xyz, 1, A0.w).toVar(), p1 = lier(A1.xyz, 1, A1.w).toVar(), p2 = lier(A2.xyz, 1, A2.w).toVar();
      const s0 = lier(L0.xyz, 0, A0.w).toVar(), s1 = lier(L1.xyz, 0, A2.w).toVar();
      // autour de l'épaule, la peau tient au torse : la plume monte et descend avec la base du cou sans être entraînée dans le plan de la peau
      const suit = S(15).yzw.toVar(), torse = os.element(int(0)).toVar();
      If(min(suit.y, suit.z).lessThan(0.999), () => {
        const nt = normalize(torse.mul(vec4(cross(L0.xyz, A2.xyz.sub(A0.xyz)), 0)).xyz).toVar();
        for (const [p, A, k] of [[p0, A0, suit.x], [p1, A1, suit.y], [p2, A2, suit.z]]) {
          const fixe = torse.mul(vec4(A.xyz, 1)).xyz.toVar(), ecart = p.sub(fixe).toVar();
          p.assign(fixe.add(ecart.mul(k)).add(nt.mul(dot(ecart, nt).mul(k.oneMinus()))));
        }
        for (const [l, A, k] of [[s0, L0, suit.x], [s1, L1, suit.z]]) l.assign(mix(torse.mul(vec4(A.xyz, 0)).xyz, l, k));
      });
      p0.assign(mix(p0, rigide.mul(vec4(A0.xyz, 1)).xyz, R.x));
      p1.assign(mix(p1, rigide.mul(vec4(A1.xyz, 1)).xyz, R.y));
      p2.assign(mix(p2, rigide.mul(vec4(A2.xyz, 1)).xyz, R.z));
      s0.assign(normalize(mix(s0, rigide.mul(vec4(L0.xyz, 0)).xyz, R.x)));
      s1.assign(normalize(mix(s1, rigide.mul(vec4(L1.xyz, 0)).xyz, R.z)));
      const L = L1.w.toVar();
      // Dans un pli du cou, la peau se resserre mais la plume, elle, garde sa longueur. C'est sa pointe, restée au jour, qui la couche :
      // sa base recule sous les plumes d'avant et se noie dans le creux du pli, au lieu de la redresser.
      const V1 = A1.xyz.sub(A0.xyz).toVar(), V2 = A2.xyz.sub(A1.xyz).toVar(), corde = length(A2.xyz.sub(A0.xyz)).toVar();
      const pli = smoothstep(0.62, 0.92, length(p2.sub(p0)).div(corde)).oneMinus().mul(suit.x).toVar();
      If(pli.greaterThan(0.001), () => {
        const pose = smoothstep(0, 0.3, suit.z.oneMinus()).toVar(), noye = pli.mul(pose.oneMinus()).toVar();
        const d2 = normalize(mix(lier(V2, 0, A2.w), rigide.mul(vec4(V2, 0)).xyz, R.z)).toVar(), couchee = d2.add(normalize(cross(s1, d2)).mul(smoothstep(2.5, 4.5, A2.w).oneMinus().mul(0.2))).toVar(), fond = p2.sub(couchee.mul(length(V2))).toVar(); // sur la poitrine, un peu piquée : elle passe sous la pointe des plumes du cou
        p1.assign(mix(p1, fond, noye)); p0.assign(mix(p0, fond.sub(couchee.mul(length(V1))), noye));
        // au bas du cou, la pointe repose sur le dos ou sur l'aile, qui ne bougent pas : c'est elle qui y glisse à plat, jusqu'à retrouver sa longueur
        If(pose.greaterThan(0.001), () => {
          const dt = normalize(mix(torse.mul(vec4(V2, 0)).xyz, rigide.mul(vec4(V2, 0)).xyz, R.z)).toVar(), w = p2.sub(p0).toVar(), k = dot(w, dt).toVar();
          const glisse = max(sqrt(max(k.mul(k).add(corde.mul(corde).mul(0.92)).sub(dot(w, w)), 0)).sub(k), 0).toVar();
          const r2 = p2.add(dt.mul(glisse)).add(normalize(cross(s1, dt)).mul(glisse.mul(0.10))).toVar();
          p1.assign(mix(p1, r2.sub(dt.mul(length(V2))), pli.mul(pose))); p2.assign(mix(p2, r2, pli.mul(pose)));
        });
      });
      // Quand le cou se retourne, il emporterait la base des couvertures et des scapulaires voisines, et les vrillerait :
      // passé un huitième de tour, elles gardent l'orientation que leur donne leur pointe, restée sur l'aile ou sur le dos.
      // De même au pli de l'aine : quand la cuisse avance, les plumes qui descendent du ventre sur elle glissent leur base sous leurs voisines.
      const marque = R.w.sub(floor(R.w)).toVar(), aine = marque.greaterThan(0.6), posee = select(aine, 1, select(marque.greaterThan(0.25), smoothstep(0, 0.3, suit.z.oneMinus()), 0)).toVar();
      If(posee.greaterThan(0.001), () => {
        const porter = v => mix(torse.mul(vec4(v, 0)).xyz, rigide.mul(vec4(v, 0)).xyz, R.z), c = porter(A2.xyz.sub(A0.xyz)).toVar(), l0 = normalize(porter(L0.xyz)).toVar();
        const tenue = smoothstep(0.70, 0.92, min(min(dot(normalize(p2.sub(p0)), normalize(c)), dot(s0, l0)), select(aine, length(p2.sub(p0)).div(length(c)), 1))).oneMinus().mul(posee).toVar();
        const fond = normalize(cross(l0, c)).mul(L).toVar(); // leur base, d'ordinaire sous le collier, s'enfonce : c'est le plumage du cou qui les borde
        tenue.mulAssign(smoothstep(-0.05, 0.15, dot(p0.sub(p2).add(c), c).div(dot(c, c)))); // du côté où le cou s'étire, elles le suivent et se couchent dessous
        p0.assign(mix(p0, p2.sub(c).sub(fond.mul(select(aine, 0.10, 0.25))), tenue)); p1.assign(mix(p1, p2.sub(porter(V2)).sub(fond.mul(0.02)), tenue));
        s0.assign(normalize(mix(s0, l0, tenue))); s1.assign(normalize(mix(s1, normalize(porter(L1.xyz)), tenue)));
      });
      const axe = normalize(p2.sub(p0)).toVar();
      const n = normalize(cross(s0, axe)).toVar();
      // respiration : la paroi se soulève légèrement
      const air = n.mul(u.souffle.mul(divers.w)).toVar();
      p0.addAssign(air); p1.addAssign(air); p2.addAssign(air);
      // gonflement : les plumes se redressent autour de leur base
      const g = dyna.x.mul(u.gonfleCou).add(dyna.y.mul(u.gonfleCorps)).toVar();
      p1.addAssign(n.mul(L.mul(g).mul(0.17)).sub(axe.mul(L.mul(g).mul(0.02))));
      p2.addAssign(n.mul(L.mul(g).mul(0.36)).sub(axe.mul(L.mul(g).mul(0.07))));

      // inertie + vent : la pointe est un oscillateur amorti critique, intégré exactement. C'est l'accélération de la peau qui la fait ployer, pas sa vitesse : quand l'oiseau marche d'un pas égal, rien ne flotte
      const E0 = etat.element(e).toVar(), E1 = etat.element(e.add(1)).toVar(), E2 = etat.element(e.add(2)).toVar(), suite = u.raz.oneMinus();
      const vitesse = p2.sub(E1.xyz).div(max(u.dt, 1e-3)).mul(E1.w.mul(suite)).toVar(), acc = vitesse.sub(E2.xyz).mul(E2.w.mul(suite)).toVar();
      acc.mulAssign(min(float(1), float(25).div(max(length(acc), 1e-5))));
      const x = E0.xy.mul(suite).toVar();
      const v = E0.zw.mul(suite).sub(vec2(dot(acc, s1), dot(acc, n)).div(L).mul(u.inertie)).toVar();
      const om = dyna.z;
      // champ de vent : deux ondes qui défilent, modulées par des rafales
      const q = p2.mul(vec3(2.1, 1.7, 2.6)).sub(u.vent.mul(u.temps.mul(3.0)));
      const o1 = sin(q.x.add(q.y.mul(0.7)).add(q.z.mul(1.3)).add(u.temps.mul(1.9)));
      const o2 = sin(q.x.mul(2.7).sub(q.y.mul(1.9)).add(q.z.mul(3.1)).add(u.temps.mul(4.3)).add(S(6).w.mul(6.28)));
      const souffleVent = u.vent.mul(o1.mul(0.6).add(o2.mul(0.4)).mul(u.rafale).add(0.35)).toVar();
      const force = vec2(dot(souffleVent, s1), dot(souffleVent, n)).mul(dyna.w).toVar();
      const y = x.sub(force).toVar();
      const a = v.add(y.mul(om)).mul(u.dt).toVar();
      const am = exp(om.mul(u.dt).negate()).toVar();
      // vers l'intérieur, la plume bute presque aussitôt sur celles du dessous : elle ne s'enfonce pas dans la peau
      const libre = force.add(y.add(a).mul(am)).toVar(), x2 = clamp(libre, vec2(-0.22, -0.02), vec2(0.22, 0.34)).toVar();
      const v2 = v.sub(a.mul(om)).mul(am).mul(select(libre.y.lessThan(-0.02), vec2(1, 0), vec2(1, 1)));
      etat.element(e).assign(vec4(x2, v2));
      etat.element(e.add(1)).assign(vec4(p2, 1)); etat.element(e.add(2)).assign(vec4(vitesse, E1.w.mul(suite)));
      const dep = s1.mul(x2.x).add(n.mul(x2.y)).mul(L).toVar();
      p2.addAssign(dep); p1.addAssign(dep.mul(0.36));

      dyn.element(d).assign(vec4(p0, g.add(pli.mul(0.5)))); // une plume poussée par un pli est soulevée, elle aussi
      dyn.element(d.add(1)).assign(vec4(p1, L));
      dyn.element(d.add(2)).assign(vec4(p2, L0.w));
      dyn.element(d.add(3)).assign(vec4(s0, divers.x));
      dyn.element(d.add(4)).assign(vec4(s1, biais));
    })().compute(this.nb).setName('Pose des plumes');
  }

  /** Évalue la nappe de la plume : position, normale, latéral. */
  #forme(tampon, id, a, t0) {
    const b = id.mul(KD).toVar();
    const P0 = tampon.element(b).toVar(), P1 = tampon.element(b.add(1)).toVar(), P2 = tampon.element(b.add(2)).toVar();
    const Q0 = tampon.element(b.add(3)).toVar(), Q1 = tampon.element(b.add(4)).toVar();
    // une plume qui sort de sous ses couvertures s'allonge par la base : sa partie visible garde sa taille et son dessin
    const reste = t0.oneMinus(), gain = P1.w.sub(this.stat.element(id.mul(KS).add(5)).w).div(P1.w), t = t0.add(gain.mul(reste.sub(reste.mul(reste).mul(reste).mul(reste)))).max(0).toVar();
    const r = t.oneMinus().toVar();
    const P = P0.xyz.mul(r.mul(r)).add(P1.xyz.mul(r.mul(t).mul(2))).add(P2.xyz.mul(t.mul(t)));
    const T = normalize(P1.xyz.sub(P0.xyz).mul(r).add(P2.xyz.sub(P1.xyz).mul(t))).toVar();
    const S0 = mix(Q0.xyz, Q1.xyz, t).toVar();
    const S = normalize(S0.sub(T.mul(dot(S0, T)))).toVar();
    const N = cross(S, T).toVar();
    const W = P2.w, camb = Q0.w;
    const g = id.mul(4).toVar(), G0 = this.galbe.element(g).toVar(), G1 = this.galbe.element(g.add(1)).toVar(), G2 = this.galbe.element(g.add(2)).toVar();
    const plaque = select(G2.w.lessThan(0.5), 0, select(G2.w.lessThan(1.5), this.u.plaque.x, select(G2.w.lessThan(2.5), this.u.plaque.y, 1))).toVar(), queue = G2.w.greaterThan(2.5); // 3 : queue et croupion
    // écart = A(t) + a·B(t) + a²·C(t) ; ses pentes redressent la normale
    const A = G0.x.add(t.mul(G0.w.add(t.mul(G1.z.add(t.mul(G2.y)))))).toVar(), B = G0.y.add(t.mul(G1.x.add(t.mul(G1.w.add(t.mul(G2.z)))))).toVar(), C = G0.z.add(t.mul(G1.y.add(t.mul(G2.x)))).toVar();
    const ecart = A.add(a.mul(B.add(a.mul(C)))).mul(plaque), enTravers = B.add(a.mul(C).mul(2)).mul(plaque).div(W);
    const enLong = G0.w.add(t.mul(G1.z.mul(2).add(t.mul(G2.y).mul(3)))).add(a.mul(G1.x.add(t.mul(G1.w.mul(2).add(t.mul(G2.z).mul(3)))))).add(a.mul(a).mul(G1.y.add(t.mul(G2.x).mul(2)))).mul(plaque).div(P2.xyz.sub(P0.xyz).length());
    const pente = a.mul(camb).mul(2).sub(enTravers).toVar();
    const G3 = this.galbe.element(g.add(3)).toVar(), porteur = this.stat.element(id.mul(KS).add(3)).w.toVar(); // os qui la porte, plus la marque de `tenir`
    return {
      avance: G3.x.mul(r.mul(t.mul(2).oneMinus())).add(G3.y.mul(t.mul(r).mul(4))).add(G3.z.mul(t.mul(t.mul(2).sub(1)))).sub(a.mul(select(queue, 0, G3.w))).mul(select(porteur.lessThan(0.5).and(G3.z.lessThan(0)), 1, plaque)), // une plume du corps glissée sous l'aile y reste, même quand l'aile s'écarte
      commun: select(queue, G3.w, 0), cote: select(porteur.fract().sub(0.5).abs().lessThan(0.1).or(G3.z.lessThan(0)), G2.w, 0), // aile dont elle dépend, si elle en fait partie ou se glisse dessous
      position: P.add(S.mul(a.mul(W))).add(N.mul(ecart.sub(a.mul(a).mul(camb).mul(W)))).add(T.mul(a.mul(W).mul(Q1.w).mul(t.mul(t)))),
      normale: normalize(N.add(S.mul(pente)).sub(T.mul(enLong))),
      lateral: normalize(S.sub(N.mul(pente))),
    };
  }

  #creerSommet() {
    return Fn((_, builder) => {
      const g = attribute('position', 'vec3'), a = g.x, t = g.y;
      const id = this.idSommet.toVar();
      const f = this.#forme(this.dyn, id, a, t);
      normalLocal.assign(f.normale);
      tangentLocal.assign(f.lateral);
      // un même écart le long de la normale s'allonge sur le rayon de visée quand la plume est vue de biais ; vue par l'envers, la pile s'inverse
      const biais = dot(f.normale, normalize(cameraPosition.sub(f.position))).toVar();
      const cede = this.ceder(f.position, f.cote.lessThan(1.5)).mul(select(f.cote.sub(1.5).abs().lessThan(1), 1, 0)).toVar(); this.sousCou.assign(cede.div(RECUL));
      // le cou gonflé, la pointe du collier recouvre l’épaule au lieu de s’y prendre ; les plumes pâles qui prennent le relais sous l’aile restent derrière elle tant qu’elle est là, puis regagnent leur vraie place
      const S = k => this.stat.element(id.mul(KS).add(k)), code = S(15).x, { ailes, degage, gonfleCou } = this.u;
      const dessus = S(10).x.mul(S(15).w.oneMinus().mul(10).clamp(0, 1)).mul(gonfleCou).mul(t.mul(t)).mul(0.06);
      const relais = code.lessThan(-1).and(S(4).w.lessThanEqual(0)), leve = select(code.abs().lessThan(this.nbDroite + 2), vec2(ailes.y, degage.x), vec2(ailes.w, degage.y)).toVar(), sous = leve.y.oneMinus().mul(this.#surEpaule(f.position)).toVar();
      this.avance.assign(dessus.sub(select(relais, sous.mul(0.08), 0)).add(f.avance.mul(select(relais, max(sous, smoothstep(0.6, 1, leve.x).oneMinus()), 1)).mul(clamp(biais.mul(2.5), -1, 1))).add(f.commun.mul(clamp(biais.mul(2.5), 0, 1))).div(max(biais.abs(), 0.7)).sub(cede)); // `commun` : toute la queue passe derrière les ailes, vue de dessus seulement
      if (builder.needsPreviousData()) positionPrevious.assign(this.#forme(this.prec, id, a, t).position);
      return f.position;
    })();
  }

  /** 1 sur le dessus de l'épaule, 0 au flanc. */
  #surEpaule(position) { return smoothstep(1.20, 1.50, dot(this.u.versTorse.mul(vec4(position, 1)).xy, vec2(0.247, 0.969))); }

  /** Quand le cou se renverse, il passe par-dessus l'épaule : ce que l'aile porte à cet endroit, et la peau avec, recule de tant au tracé pour rester sous ses plumes au lieu de les percer. */
  ceder(position, aDroite) { return this.#surEpaule(position).mul(select(aDroite, this.u.repli.x, this.u.repli.y)).mul(RECUL); }

  /** Fait suivre à un matériau l'avance au tracé : le point glisse sur son rayon de visée, donc reste au même endroit de l'image. */
  etager(materiau) {
    materiau.setupModelViewProjection = () => cameraProjectionMatrix.mul(vec4(positionView.mul(this.avance.div(length(positionView)).oneMinus()), 1));
    return materiau;
  }

  /** À appeler une fois par image, après `squelette.resoudre()`. */
  actualiser(dt, temps) {
    const { u, squelette: { pose, matrices } } = this;
    u.dt.value = Math.min(dt, 1 / 20);
    u.temps.value = temps;
    u.eventail.value = pose.queue.eventail * this.amplitude;
    u.ailes.value.set(pose.aileD.ouverture, envol(pose.aileD), pose.aileG.ouverture, envol(pose.aileG)); u.degage.value.set(degage(pose.aileD), degage(pose.aileG));
    if (u.ailes.value.y * u.ailes.value.w) for (const [plan, os, cote] of [[u.milieuD, OS.aileD, 1], [u.milieuG, OS.aileG, -1]]) { const e = _m.copy(matrices[0]).invert().multiply(matrices[os]).elements; plan.value.set(e[2], e[6], e[10], e[14]).multiplyScalar(cote); }
    u.gonfleCou.value = pose.gonflementCou;
    u.gonfleCorps.value = pose.gonflementCorps;
    u.souffle.value = pose.souffle * 0.0075;
    const M = _tete.copy(u.versTorse.value.copy(this.squelette.matrices[OS.torse]).invert()).multiply(this.squelette.matrices[OS.tete]).elements, { x, y } = REPOS.atlas, recul = rampe(0.1, 0.35, x - (M[0] * x + M[4] * y + M[12])); // la tête, vue du corps, est passée en arrière de sa place…
    const tour = pose.tete.lacet - pose.corps.lacet, sens = Math.atan2(Math.sin(tour), Math.cos(tour)); u.repli.value.set(recul * rampe(0.6, 1.2, -sens), recul * rampe(0.6, 1.2, sens)); // … et par ce côté-ci
    if (u.raz.value) { // première image : pose directe, et même pose dans le tampon précédent
      this.renderer.compute(this.calcul);
    }
    this.renderer.compute(this.calcul);
    u.raz.value = 0;
  }
  reinitialiser() { this.u.raz.value = 1; }
}

const RECUL = 0.30, _tete = new THREE.Matrix4(), rampe = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const TENUES = new Set(['petite', 'moyenne', 'grande', 'scapulaire']);
/** Plumes qui gardent leur orientation quand ce qui les porte se plie : une demie au pli de l'épaule, trois quarts au pli de l'aine (s'ajoute au numéro de l'os). */
const tenir = p => (TENUES.has(p.zone) ? 0.5 : p.cuisse || p.zone === 'cuisse' ? 0.75 : 0);
/** Écrit une plume dans le tampon statique. */
function encoder(p, t, o) {
  const f = GRANDES.has(p.type) ? COUCHES.grandes[p.type] : COUCHES.petites[p.type];
  const couche = f[0] + Math.min(f[1] - 1, Math.floor((p.variante ?? p.graine) * f[1]));
  const m = p.rigide ?? [0, 0, 0], c = p.chaine ?? [-1, -1, -1];
  const col = p.couleur ?? [0.3, 0.33, 0.37], cp = p.pointe ?? col, bande = p.bande ?? [2, 3, 0.02, 0];
  t.set([
    ...p.p0, c[0], ...p.p1, c[1], ...p.p2, c[2],
    m[0], m[1], m[2], (p.os ?? 0) + tenir(p),
    ...p.s0, p.largeur, ...p.s1, p.longueur,
    ...col, p.graine, ...cp, p.debutPointe ?? 0.7,
    couche * 2 + (p.miroir ? 1 : 0), p.iris ?? 0, p.epaisseur ?? 600, p.rugosite ?? 0.62,
    ...bande,
    p.gonfleCou ?? 0, p.gonfleCorps ?? 0, p.raideur ?? 26, p.vent ?? 0.05,
    p.cambrure ?? 0.2, p.visible ?? 0.5, p.transmission ?? 0.25, p.souffle ?? 0,
    p.vexilleBlanc ?? 0, p.frange ?? 0, p.suivi ?? 0.25, p.rachis ?? 0,
    p.ombre ?? 0.5, p.contraste ?? 1, p.relief ?? 1, p.dentelure ?? 0.04,
    p.biais ?? 0, p.biaisOmbre ?? 1.2, p.voisinage ?? 0.02, (p.biaisMotif ?? p.biais ?? 0) * p.largeur / p.longueur,
    p.eventail ?? 0, ...(p.suit ?? [1, 1, 1]),
  ], o);
}

/** Part (0…1) dont une aile a quitté le corps : nulle tant qu'elle ne fait que pivoter un peu, pliée contre lui. */
const envol = ({ x, y, leve, ouverture }) => lissage(0, 1, Math.hypot(x, y) / 18 + Math.abs(ouverture) / 0.12 + Math.abs(leve) / 0.35), degage = ({ x, y, leve, ouverture }) => lissage(0.45, 1, Math.hypot(x, y) / 40 + Math.abs(ouverture) / 0.35 + Math.abs(leve) / 0.07);

/**
 * Écrit une fiche de déploiement : KF vec4 par plume que l'aile entraîne en s'ouvrant, ailes droites d'abord (voir oiseau/deploiement.js).
 *   0   : déplacement de la base (plume du corps : envol à partir duquel elle quitte l'aile, part de sa nervure qui se rentre pour en descendre), angle dont la plume tourne     1-2 : corrections de p1 − p0 et p2 − p0 ; demi-largeur, longueur, aile ouverte
 *   3-4 : corrections des latéraux ; w = biais de la pointe, aile ouverte ; part de la nervure à rentrer quand l'aile se lève pliée
 *   5-6 : écarts de couleur et de couleur de pointe, aile ouverte ; w = écarts du début de la bande sombre et du dégradé
 *   7   : 1 si la plume perd dès l'envol sa teinte et ses reflets de poitrine, 0 si sa couleur suit l'ouverture ; cambrure, aile ouverte ;
 *         demi-largeur, aile levée pliée (négative : acquise d'un coup, une fois l'aile dégagée) ; part du revers pâle (négative : sous-alaire, grise au contraire du côté du dos)
 *   8   : biais du motif, aile ouverte ; d'une sous-alaire à la couverture qu'elle double ; écart à mi-chemin, le long de la normale à l'aile, et angle de plus à mi-chemin
 */
function encoderFiche(p, t, o) {
  const f = p.fiche, ecart = (a, b) => (a ? a.map((v, k) => v - b[k]) : [0, 0, 0]);
  t.set([...f.base, f.angle, ...f.d1, f.largeur, ...f.d2, f.longueur, ...f.s0, f.biais, ...f.s1, f.retrait ?? 0, ...ecart(f.couleur, p.couleur), f.bande === undefined ? 0 : f.bande - p.bande[0], ...ecart(f.pointe ?? f.couleur, p.pointe), f.debut === undefined ? 0 : f.debut - p.debutPointe, f.vite ?? 0, f.cambrure ?? p.cambrure ?? 0.2, f.levee ?? f.largeur, f.revers ?? 1, (f.motif ?? 0) * f.largeur / p.longueur, f.double ?? 0, f.creux ?? 0, f.virage ?? 0], o);
}

// ─────────────────────────────────────────────────────────────────────────────
// Assemblage du plumage complet et de la peau qui le porte.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import { Fn, attribute, float, vec3, vec4, mix, smoothstep, uniform, normalize, dot, positionLocal, normalLocal, positionGeometry, normalGeometry, positionView, positionViewDirection, positionWorld, normalView, normalWorldGeometry, cameraProjectionMatrix, length } from 'three/tsl';
import { alea, auCroupion, avancer, finir, semer, indice, plumeCorps, profondeurPeau, rabattre, region } from './plumes-corps.js';
import { largeurBarbes } from '../plumes/atlas.js';
import { zoneNue, ajourer, suitMandibule } from './zones-tete.js';
import { habillerCorps, habillerZone, TEINTES } from './livree.js';
import { aile, scapulaires, queue, croupion, cuisses, sousAile, sousNappe, draper, draperCuisse, autourCuisse, alignerQueue, reculArriere, recoucher } from './ailes.js';
import { MM } from './anatomie.js';
import { clamp, lerp, lissage, maillage, point, repere, uSection } from './surface.js';
import { influencesCorps, suitCou, OS } from './squelette.js';

/** Une plume est raide : au-delà d'une cinquantaine de degrés, sa courbure est ramenée à ce qu'un rachis supporte. */
function deplier(p, max = 0.9) {
  const m = p.p0.map((v, k) => (v + p.p2[k]) / 2), c = p.p1;
  for (let i = 0; i < 6; i++) {
    const a = c.map((v, k) => v - p.p0[k]), b = p.p2.map((v, k) => v - c[k]), cos = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b));
    if (cos >= Math.cos(max)) return;
    for (let k = 0; k < 3; k++) c[k] += (m[k] - c[k]) * 0.22;
  }
}

/**
 * Au cou, les plumes sont si étroites que deux rangs voisins peuvent s'écarter et laisser voir la peau. On sonde la surface ;
 * partout où aucune plume ne passe vraiment, on en glisse une de plus, son vexille centré sur la fente.
 */
export function combler(plumes, exclure, faire, { de = 8.8, a = 23, sondes = 24000, marge = 0.48 } = {}) {
  const pas = 0.09, cases = new Map(), cle = (x, y, z) => (x + 512) * 1048576 + (y + 512) * 1024 + z + 512, K = 8;
  const poser = p => {
    for (let k = 1; k <= K; k++) {
      const t = 0.12 + 0.78 * k / K, s = 1 - t, c = [0, 1, 2].map(j => s * s * p.p0[j] + 2 * s * t * p.p1[j] + t * t * p.p2[j]), T = [0, 1, 2].map(j => (p.p1[j] - p.p0[j]) * s + (p.p2[j] - p.p1[j]) * t), l = Math.hypot(...T);
      const q = cle(...c.map(v => Math.floor(v / pas))), o = { c, T: T.map(v => v / l), S: p.s1, w: p.largeur * marge * largeurBarbes(p.type, t), l: p.longueur * 0.6 / K };
      if (cases.has(q)) cases.get(q).push(o); else cases.set(q, [o]);
    }
  };
  const couvert = p => {
    const [cx, cy, cz] = p.map(v => Math.floor(v / pas));
    for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) for (let z = cz - 1; z <= cz + 1; z++) for (const o of cases.get(cle(x, y, z)) || []) {
      const v0 = p[0] - o.c[0], v1 = p[1] - o.c[1], v2 = p[2] - o.c[2];
      if (Math.abs(v0 * o.T[0] + v1 * o.T[1] + v2 * o.T[2]) < o.l && Math.abs(v0 * o.S[0] + v1 * o.S[1] + v2 * o.S[2]) < o.w) return true;
    }
    return false;
  };
  for (const p of plumes) if (p.i > de - 5 && p.i < a + 2) poser(p);
  const u0 = uSection(de), u1 = uSection(a), ajouts = [];
  for (let e = 0; e < sondes; e++) {
    const u = u0 + (u1 - u0) * ((e * 0.754877666) % 1), phi = 2 * Math.PI * ((e * 0.569840291) % 1), g = region(u, phi), p = point(u, phi, -0.6 * g.h * MM);
    if (couvert(p) || exclure(p, u, phi)) continue;
    const [ub, fb] = avancer(u, phi, -0.7 * g.L * MM, 4), base = point(ub, fb, 0);
    if (exclure(base, ub, fb)) continue;
    const q = faire(ub, fb); poser(q); ajouts.push(q);
  }
  return ajouts;
}

/** Chaque région a son tirage : on peut retoucher l'une sans déranger les autres. Celui de l'aile est le mieux rangé d'une centaine d'essais. */
const TIRAGE = { ailes: 115, scapulaires: 21, queue: 22, cuisses: 23, croupion: 24 };

/** Duvet : sous le ventre et autour du cloaque, des brins lâches dépassent des plumes de contour et adoucissent la silhouette. */
function brins(r, exclure, nombre = 230) {
  const out = [];
  for (let k = 0; k < nombre; k++) {
    const i = 23.6 + 7.4 * r(), a = 1 - 0.24 * r() ** 1.3, phi = (r() < 0.5 ? a : 2 - a) * Math.PI, u = uSection(i);
    if (exclure(point(u, phi, 0), u, phi)) continue;
    const pend = lissage(-0.72, -0.94, repere(u, phi, 0).n[1]); // seuls ceux du dessous se décollent : ailleurs, ils accrocheraient le soleil comme des flocons
    const L = 9 + 7 * r(), p = plumeCorps({ u, phi }, r, { L, W: 0.6 + 0.5 * r(), h: 1.4 + 1.3 * r() ** 2 * pend, deviation: 0.32 * r.normale(), vrille: 0.05 + 0.15 * pend, courbure: (0.4 + 1.2 * r()) * pend });
    draperCuisse(p); habillerCorps(p, r);                     // au pli de l'aine, ils suivent la cuisse avec leurs voisines
    out.push(Object.assign(p, { type: 'collier', iris: 0, couleur: p.couleur.map(v => v * 0.86), pointe: p.pointe.map(v => v * 0.92), ombre: -0.6, contraste: 0.6, relief: 0.5, transmission: 0.4, raideur: 16, vent: 0.24, gonfleCorps: 1.1, cambrure: 0.05 }));
  }
  return out;
}

/** Liste des plumes ; `parties` : 'tout' ou un sous-ensemble de corps, ailes, queue, cuisses. */
export const construirePlumes = o => finir(implanter(o));
/** Même travail, fractionné : rend la main avec la part faite (0 à 1). */
export function* implanter({ parties = ['tout'], graine = 11 } = {}) {
  const veut = p => parties.includes('tout') || parties.includes(p);
  const r = alea(graine), liste = [], lier = (p, h = r) => { deplier(p); return habillerCorps(p, h); };
  const glisser = (p, cachee) => { // passée sous l'aile, une plume ne doit ni s'y deviner, ni la soulever quand l'oiseau se gonfle
    const d = p.dessous * (1 - auCroupion(p.i, p.a)); // le croupion, lui, reste blanc jusque sous l'aile
    if (d) { // entre deux couvertures qui s'écartent, on ne voit d'elle qu'une couverture de plus
      p.iris *= 1 - d; p.couleur = p.pointe = p.couleur.map((v, k) => v + (TEINTES.aile[k] - v) * d);
      p.ombre = lerp(p.ombre, -0.88, d); p.contraste = lerp(p.contraste ?? 1, 0.24, d); p.relief = lerp(p.relief ?? 1, 0.21, d); if (d > 0.5) p.type = 'couverture';
      p.voisinage = Math.max(p.voisinage, 0.32 * d * (1 - lissage(18.5, 20.5, p.i))); // et le soleil l'atteint comme ses voisines, sans l'ombre du collier
    }
    if (cachee) { p.cachee = cachee; p.gonfleCorps *= 1 - cachee; p.gonfleCou *= 1 - cachee; }
    return p;
  };
  if (veut('corps')) {
    const exclure = (p, u, phi) => zoneNue(p, u, phi) || (veut('ailes') && sousAile(p)), semis = semer({ graine, exclure }); let pas;
    while (!(pas = semis.next()).done) yield 0.7 * pas.value;
    for (const [n, q] of pas.value.entries()) {
      if (n % 400 === 399) yield 0.7 + 0.2 * n / pas.value.length;
      // sous les scapulaires et les sus-caudales, le duvet du dos reste plus bas : il ne doit pas les traverser
      const a = Math.abs(q.phi > Math.PI ? q.phi - 2 * Math.PI : q.phi) / Math.PI, i = indice(q.u);
      const o = { enfoncement: 0.013 * Math.max(lissage(18.8, 20, i) * (1 - lissage(24.6, 26, i)) * (1 - lissage(0.66, 0.76, a)), lissage(30.5, 32.5, i) * (1 - lissage(0.30, 0.42, a))) };
      const cachee = veut('ailes') ? sousNappe(q.p) : 0; if (cachee) o.enfoncement = Math.max(o.enfoncement, 0.006 * cachee);
      const brute = plumeCorps(q, r, o); if (i > 28.2) alignerQueue(brute, i);
      const p = veut('ailes') ? draper(brute) : brute;
      if (veut('cuisses') && i > 20 && i < 31 && a > 0.4) draperCuisse(p);
      const w = clamp((q.u - uSection(27.5)) / (1 - uSection(27.5))), wq = w * w * (3 - 2 * w);
      if (wq > 0 && !p.cuisse) { p.os = OS.queue; p.rigide = [wq, wq, wq]; }
      const wm = suitMandibule(p.p0); if (wm > 0) { p.os = OS.mandibule; p.rigide = [wm, wm, wm]; } // le menton et ses plumes descendent avec la mandibule
      rabattre(p);
      lier(p); if (p.cuisse) p.cambrure = lerp(p.cambrure, p.largeur / 0.30 + 0.02, p.cuisse); // elle s'enroule autour de la jambe
      liste.push(glisser(p, cachee));
    }
    const h = alea(graine + 1), posee = Object.assign(() => h(), { entre: h.entre, normale: () => 0.2 * h.normale() }); // celles-ci visent la fente : presque pas d'écart de direction
    liste.push(...combler(liste, exclure, (u, phi) => {
      const cachee = veut('ailes') ? sousNappe(point(u, phi, 0)) : 0, brute = plumeCorps({ u, phi }, posee, { enfoncement: 0.006 * cachee });
      return glisser(lier(veut('ailes') ? draper(brute) : brute, h), cachee);
    }));
    if (veut('ailes')) liste.forEach(recoucher); // après le comblement, qui compte sur elles
    if (veut('cuisses')) for (const p of brins(alea(graine + 2), exclure)) {
      const w = clamp((p.u - uSection(27.5)) / (1 - uSection(27.5))), wq = w * w * (3 - 2 * w); if (wq > 0 && !p.cuisse) { p.os = OS.queue; p.rigide = [wq, wq, wq]; }
      liste.push(p);
    }
  }
  yield 0.9;
  if (veut('ailes')) {
    const a = alea(TIRAGE.ailes), droite = aile(a, false); yield 0.93;
    const gauche = aile(a, true); yield 0.94;
    const dos = scapulaires(alea(TIRAGE.scapulaires), [...droite, ...gauche], liste); yield 0.95;
    liste.push(...[...droite, ...gauche, ...dos].map(p => habillerZone(p, r)).filter(p => !p.superflue));
  }
  yield 0.96;
  if (veut('queue')) liste.push(...queue(alea(TIRAGE.queue)).map(p => habillerZone(p, r)));
  if (veut('corps')) { const h = alea(TIRAGE.croupion); liste.push(...croupion(h).map(p => habillerZone(p, h))); }
  if (veut('cuisses')) liste.push(...cuisses(alea(TIRAGE.cuisses)).map(p => habillerZone(p, r)));
  return liste;
}

/**
 * Peau : surface opaque et sombre en retrait sous les plumes, liée au squelette. Elle suit les mêmes règles que les plumes qu'elle porte :
 * autour de l'épaule, elle glisse sous elles sans les traverser ; quand l'oiseau se gonfle, le duvet monte avec lui (`gonfle` : uniforms cou et corps).
 */
export function peau(squelette, gonfle = {}, ceder = () => 0) {
  // sous le jabot, la peau reste plus basse : quand il se plisse, la base des plumes y plonge
  const jabot = (u, phi) => { const i = indice(u), a = Math.abs(phi > Math.PI ? phi - 2 * Math.PI : phi) / Math.PI; return 0.03 * lissage(15.5, 17.5, i) * (1 - lissage(20.5, 22.5, i)) * lissage(0.45, 0.65, a); };
  const m = maillage(260, 120, (u, phi) => -profondeurPeau(u, phi) - jabot(u, phi)), n = m.position.length / 3;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(m.position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(m.normal, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(m.uv, 2));
  g.setIndex(new THREE.BufferAttribute(ajourer(m.position, m.index), 1)); // rien sous l'œil ni sous le bec : la peau y boucherait la gueule ouverte
  const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4), regle = new Float32Array(n * 4);
  let u0 = -1, f0 = -1, inf, regl;
  for (let i = 0; i < n; i++) {
    const u = m.uv[i * 2], f = m.uv[i * 2 + 1];
    if (u !== u0 || f !== f0) {
      const phi = f * 2 * Math.PI, i = indice(u), l = 0.09 * region(u, phi).L * MM, nappe = sousNappe(point(u, phi, 0)); inf = influencesCorps(u, phi); u0 = u; f0 = f;
      regl = [suitCou(u, phi), l * lissage(7, 11, i) * (1 - lissage(13, 16, i)), l * (0.35 + 0.65 * lissage(17, 23, i)) * (1 - nappe) * lissage(6, 10, i), Math.max(reculArriere(i, 2 * Math.min(f, 1 - f)), 4.2 * nappe, 7 * autourCuisse(point(u, phi, 0))) * MM];
    }
    si.set(inf.os, i * 4); sw.set(inf.poids, i * 4); regle.set(regl, i * 4);
    const w = suitMandibule(m.position.subarray(i * 3, i * 3 + 3)); if (w > 0) { si.set([OS.tete, OS.mandibule], i * 4); sw.set([1 - w, w], i * 4); } // autour du bec, la peau ne tient qu'à la tête
  }
  g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  g.setAttribute('regle', new THREE.BufferAttribute(regle, 4));
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 1 });
  mat.name = 'Peau'; mat.shadowSide = THREE.DoubleSide; // sinon le soleil entre par les jours du plumage et ressort sur l'autre joue
  // duvet entrevu entre les plumes : presque noir au cou, gris ailleurs
  const u = attribute('uv', 'vec2').x;
  const tete = vec3(0.105, 0.118, 0.134), cou = vec3(0.02, 0.026, 0.029), corps = vec3(0.33, 0.34, 0.345);
  const clair = smoothstep(uSection(15.8), uSection(20.4), u); // dès que les plumes le sont : quand le cou se retourne, une fente ne fait pas de tache
  mat.colorNode = mix(mix(tete, cou, smoothstep(uSection(7.5), uSection(10.5), u)), corps, clair);
  mat.receivedShadowPositionNode = positionWorld.add(normalWorldGeometry.mul(clair.mul(0.16))); // la lumière traverse les plumes claires : le duvet qu'une fente laisse voir s'éclaire comme elles
  mat.aoNode = float(0.55); // les plumes lui cachent une partie du ciel et du sol
  const torse = uniform(squelette.matrices[OS.torse]);
  mat.positionNode = Fn(() => { // positionLocal et normalLocal sont déjà liées au squelette
    const r = attribute('regle', 'vec4'), fixe = torse.mul(vec4(positionGeometry, 1)).xyz.toVar(), nt = normalize(torse.mul(vec4(normalGeometry, 0)).xyz).toVar(), ecart = positionLocal.sub(fixe).toVar();
    return fixe.add(ecart.mul(r.x)).add(nt.mul(dot(ecart, nt).mul(r.x.oneMinus()))).add(normalLocal.mul(r.y.mul(gonfle.cou ?? 0).add(r.z.mul(gonfle.corps ?? 0))));
  })();
  // au croupion et sous le bord des ailes, elle recule au tracé avec les plumes qu'elle porte ; près de la cuisse, elle laisse passer devant elle celles que la patte y enfonce
  mat.setupModelViewProjection = () => cameraProjectionMatrix.mul(vec4(positionView.mul(attribute('regle', 'vec4').w.mul(smoothstep(0, 0.4, normalView.dot(positionViewDirection))).add(ceder(positionWorld, attribute('uv', 'vec2').y.lessThan(0.5))).div(length(positionView)).add(1)), 1));
  const mesh = new THREE.SkinnedMesh(g, mat);
  mesh.name = 'Peau';
  mesh.bindMode = 'detached';
  mesh.bind(squelette.skeleton, new THREE.Matrix4());
  mesh.frustumCulled = false;
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

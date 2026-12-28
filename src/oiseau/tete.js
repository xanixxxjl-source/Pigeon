// ─────────────────────────────────────────────────────────────────────────────
// Parties nues de la tête : les yeux, leurs paupières, la cire et le bec — et les
// PLUMULES, ces plumes minuscules, presque des poils, qui bordent la peau nue. Les plumes
// de contour s'arrêtent à deux ou trois millimètres du bec ; ce sont elles qui cachent le raccord.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import { Fn, texture, context, attribute, positionGeometry, varying, vertexIndex, hash, float, vec2, vec3, vec4, max, mix, dot, cross, smoothstep, length, normalize, positionLocal, normalLocal, tangentLocal, positionWorld, modelWorldMatrix, modelWorldMatrixInverse, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, screenSize } from 'three/tsl';
import { creerYeux, peauOeil, reliefPeau, PEAU_OEIL, OPTIQUE, REGARD_REPOS } from './oeil.js';
import { creerBec, MateriauChair, versSoleil, REPERE_BEC, versBec, flanc, strie, ecartBec, menton, partMandibule, bruit, SOUS_PLUMES } from './bec.js';
import { P, MM, TETE } from './anatomie.js';
import { point, repere, uSection, clamp as borner, lerp, lissage, spline } from './surface.js';
import { alea, avancer, indice, region } from './plumes-corps.js';
import { champIris, fond, habillerCorps } from './livree.js';
import { influencesCorps, OS } from './squelette.js';

const [CX, SX] = [REPERE_BEC.elements[0] / MM, REPERE_BEC.elements[4] / MM]; // rotation du repère du bec
const tourner = v => [v[0] * CX - v[1] * SX, v[0] * SX + v[1] * CX, v[2]];
const croix = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norme = a => { const l = Math.hypot(...a) || 1; return a.map(x => x / l); };
const plus = (a, b, k) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
/** Teinte du plumage de tête : le fond de la livrée, tiré vers l'ardoise. Rapporté à la cire, qui est blanche, il est plus bleu sur toutes les photos, même au soleil doré ; la nuance s'efface à la naissance du cou. */
const ardoise = (i, a) => { const [r, v, b] = fond(i, a), t = 1 - lissage(6, 10, i); return [lerp(r, Math.min(r, 0.84 * v), t), v, lerp(b, Math.max(b, 1.25 * v), t)]; };

/**
 * Implante les plumules autour du bec : nervures [p0, p1, p2] en mm dans le repère du bec, normales, largeur, teinte, part de mandibule (au pied, au milieu et à la pointe si elle varie).
 * `ombre` : clarté du pied des barbes, sombre là où le rang suivant le couvre, pleine quand la plumule isolée repose sur le plumage ; `tons` : éclat de leur pied et de leur pointe ; `epais` : leur grosseur ;
 * `meche` : au lieu d'une plumule, une vraie petite plume : neuf mèches larges de `meche` mm, étalées en éventail jusqu'à `ouvre` mm de l'axe ; entre elles s'ouvrent des vides sombres, larges de `vides` mm au plus de part et d'autre de leur milieu, d'autant plus noirs que `force` est grand.
 */
function* semerPlumules(r) {
  const liste = [];
  const disque = (C, [fS, fH] = [0, 0]) => { // disque de Poisson, dans des cases de C mm ; d = 0 : le point est pris sans condition ; s : combien de fois l'écart est plus grand le long de la direction (fS, fH)
    const semis = new Map(), cle = (x, y, z) => (x + 64) * 16384 + (y + 64) * 128 + z + 64;
    return (p, d, s = 1) => {
      const [a, b, c] = p.map(x => Math.floor(x / C)), long = 1 - 1 / (s * s);
      if (d) for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) for (const q of semis.get(cle(a + x, b + y, c + z)) ?? []) { const i = q[0] - p[0], j = q[1] - p[1], k = q[2] - p[2]; if (i * i + j * j + k * k - long * (i * fS + j * fH) ** 2 < d * d) return false; }
      const k = cle(a, b, c); if (!semis.has(k)) semis.set(k, []); semis.get(k).push(p); return true;
    };
  }, libre = disque(0.87);
  // hauteur (mm) au-dessus du bord haut de la strie, 9 hors de portée ; et la strie elle-même, où rien ne pousse
  const surStrie = (S, H) => { const b = strie(S); return b ? H - b[1] : 9; }, dansStrie = (S, H) => { const b = strie(S); return b !== null && H > b[0] && H < b[1]; };
  const [OE, OH] = versBec(...P(...TETE.oeil.centre)), oeil = ([S, H, Z]) => Math.hypot(S - OE, H - OH, Math.abs(Z) - TETE.oeil.z); // distance (mm) au centre de l'œil
  const raie = S => lissage(-4.4, -5.8, S); // part du creux déjà refermée : 1 là où il n'est plus qu'une raie
  const surBouton = ([S, H], k) => Math.hypot((S + 2.3) / 1.25, (H + 1.72) / 0.92) < k;
  /** Range une plumule, sauf si elle couvrirait l'œil ou percerait la chair de la commissure (`chair` : part du bouton qui lui est interdite). Née au-dessus de la strie, elle se couche le long du bord au lieu de la combler : seules quelques pointes la surplombent ; elles passent la raie plus souvent. */
  const ranger = (q, chair = 1) => {
    if (oeil(q.p[2]) < 5.35 || surBouton(q.p[1], chair) || surBouton(q.p[2], chair)) return;
    const [a, ...suite] = q.p, h0 = surStrie(a[0], a[1]), bord = strie(a[0]), dessus = h0 > -0.1 && h0 < 4;
    if (dessus || (bord && a[1] <= bord[0])) {
      const k = raie(a[0]), debord = lerp(0.55, 0.9, k) * r() ** lerp(2.2, 1.3, k);
      suite.forEach((x, i) => { const b = strie(x[0]); if (!b) return; const lim = dessus ? Math.max(x[1], b[1] - debord * i) : Math.min(x[1], b[0] + 0.25 * debord); if (lim !== x[1]) { x[2] += Math.sign(x[2]) * (flanc(x[0], lim) - flanc(x[0], x[1])); x[1] = lim; } });
    }
    liste.push(q);
  };
  // plumule couchée sur le flanc de la tête : pied (S, H) côté c, angle dans le repère du bec, longueur ; h1, h2 : hauteur au milieu et au bout
  const surFlanc = (S, H, c, angle, L, h1, h2, h0 = 0) => {
    const ici = (x, h) => { const S1 = S + Math.cos(angle) * L * x, H1 = H + Math.sin(angle) * L * x; return [S1, H1, c * (flanc(S1, H1) + h)]; }, p = ici(0, h0), m = ici(0.5, h1), p2 = ici(1, h2);
    const n = norme([flanc(S - 0.4, H) - flanc(S + 0.4, H), flanc(S, H - 0.4) - flanc(S, H + 0.4), 0.8 * c]);
    return { p: [p, m.map((x, i) => 2 * x - (p[i] + p2[i]) / 2), p2], n: [n, n] };
  };
  const V = uSection(5), LU = 44, LP = 130, carte = Float32Array.from({ length: (LU + 1) * LP }, (_, k) => ecartBec(...versBec(...point(V * Math.floor(k / LP) / LU, (k % LP) / LP * 2 * Math.PI, -SOUS_PLUMES))));
  const loin = (u, phi, a, b) => { const d = carte[Math.round(u / V * LU) * LP + Math.round(phi / (2 * Math.PI) * LP) % LP]; return d < a - 0.8 || d > b + 0.8; };
  // cils : au ras de la cire et des lèvres, de toutes jeunes plumes, courtes et serrées, sortent de dessous le bord
  for (let e = 0, U = uSection(2.6); e < 26000; e++) {
    const u = U * r(), phi = r() * 2 * Math.PI; if (loin(u, phi, -0.35, 1.5)) continue;
    const p = versBec(...point(u, phi, -SOUS_PLUMES)), d = ecartBec(...p);
    if (d < -0.35 || d > 1.5 || dansStrie(p[0], p[1]) || !libre(p, lerp(0.19, 0.32, lissage(0, 1.5, d)))) continue;
    const L = lerp(0.95, 1.8, lissage(0, 1.4, d)) * (1 + 0.18 * r.normale()), dev = 0.26 * r.normale();
    const [u1, f1] = avancer(u, phi, L * 0.5 * MM, 2, dev), [u2, f2] = avancer(u1, f1, L * 0.5 * MM, 2, dev), n0 = tourner(repere(u, phi).n), n2 = tourner(repere(u2, f2).n);
    const m = versBec(...point(u1, f1, -SOUS_PLUMES + (0.24 + 0.08 * r.normale()) * MM)), p2 = versBec(...point(u2, f2, -SOUS_PLUMES + (0.36 + 0.14 * r.normale()) * MM));
    if (p[1] < 3 && ecartBec(...p2) < 0.1) continue; // sa pointe, restée sous la corne, la percerait
    const a = Math.abs(phi > Math.PI ? phi - 2 * Math.PI : phi) / Math.PI, clair = (1 + 0.10 * r.normale()) * lerp(0.62, 0.95, lissage(0, 1.4, d));
    ranger({ p: [p, m.map((x, i) => 2 * x - (p[i] + p2[i]) / 2), p2], n: [n0, n2], L, W: L * 0.13, poil: 0.9, c: ardoise(1.5, a).map(x => x * clair), w: partMandibule(p[0], p[1]), b: 4 });
  }
  yield;
  // lores : jusqu'à l'œil, les barbes filent le long de la strie, puis rejoignent peu à peu le sens du plumage ; leur rang du bas est dans l'ombre
  for (let e = 0; e < 9000; e++) {
    const S = lerp(-9.8, 0.4, r()), c = e & 1 ? 1 : -1, bord = strie(S)[1], h = 3.0 * r() ** 1.2, H = bord + 0.05 + h;
    if (Math.hypot(S - OE, H - OH) < 6.1 || ecartBec(S, H, flanc(S, H)) < 0.5 || !libre([S, H, c * flanc(S, H)], 0.40)) continue;
    const pente = Math.atan2(strie(Math.max(S - 0.3, -9.89))[1] - bord, -0.3), fuite = pente > 0 ? pente - 2 * Math.PI : pente, sens = lerp(fuite + 0.10, -2.75, lissage(0.8, 3.2, h)) + 0.13 * r.normale();
    const clair = (1 + 0.09 * r.normale()) * lerp(0.70, 1, lissage(0, 1.5, h)), h2 = 0.14 * r.normale();
    let L = lerp(1.9, 2.8, lissage(0, 2, h)) * (1 + 0.14 * r.normale());
    for (const bord = 5.7 + 1.1 * r() ** 2; L > 0.6 && Math.hypot(S + Math.cos(sens) * L - OE, H + Math.sin(sens) * L - OH) < bord;) L *= 0.88; // les pointes meurent au ras de l'anneau, jamais en ligne
    ranger({ ...surFlanc(S, H, c, sens, L, 0.32 + 0.5 * h2, 0.50 + h2), L, W: L * 0.155, poil: 0.35, c: ardoise(1.5, 0.45).map(x => x * clair), w: 0, ombre: lerp(0.40, 0.85, lissage(1.2, 3, h)) });
  }
  // joue : les touffes naissent au ras du creux, pied clair en pleine lumière, et s'évasent vers le bas ; au bord de la raie, elles la suivent d'abord
  for (let e = 0; e < 2600; e++) {
    const S = lerp(-9.7, -3.3, r()), c = e & 1 ? 1 : -1, h = 1.9 * r() ** 1.3 - 0.12, H = strie(S)[0] - h; if (Math.hypot(S - OE, H - OH) < 6.6 || !libre([S, H, c * flanc(S, H)], 0.38)) continue;
    const L = lerp(1.7, 2.6, lissage(0, 1.4, h)) * (1 + 0.15 * r.normale()), clair = (1 + 0.10 * r.normale()) * lerp(1.10, 1, lissage(0, 1, h));
    ranger({ ...surFlanc(S, H, c, lerp(lerp(-2.15, -1.95, lissage(-4, -8, S)), -2.8, raie(S) * lissage(1.1, 0, h)) + 0.11 * r.normale(), L, 0.36 + 0.08 * r.normale(), 0.46 + 0.12 * r.normale(), -0.06), L, W: L * 0.15, poil: lerp(0.8, 0.2, lissage(0.1, 0.9, h)), c: ardoise(1.5, 0.5).map(x => x * clair), w: partMandibule(S, H), ombre: 0.66 });
  }
  // derrière la commissure, elles sortent de dessous le rouleau et rayonnent autour de lui ; plus loin, elles tournent dans le sens de la joue
  for (let e = 0; e < 1300; e++) {
    const t = lerp(1.35, 4.9, r()), k = lerp(0.72, 2.1, r()), H0 = -1.72, S = -2.5 + 1.65 * k * Math.cos(t), H = H0 + 1.05 * k * Math.sin(t), c = r() < 0.5 ? 1 : -1, p = [S, H, c * (flanc(S, H) - 0.05)];
    if (dansStrie(S, H) || surStrie(S, H) < 3 && surStrie(S, H) > 0 || !libre(p, 0.24)) continue;
    const L = lerp(1.3, 2.6, lissage(1, 2, k)) * (1 + 0.15 * r.normale()), rayon = Math.PI + Math.atan2(-0.75 * Math.sin(t), 1.1 - Math.cos(t)) + 0.18 * r.normale(), angle = lerp(rayon, 4.2, lissage(0.95, 1.7, k)), clair = (1 + 0.08 * r.normale()) * lerp(0.8, 1, k - 1);
    ranger({ ...surFlanc(S, H, c, angle, L, 0.26, 0.42 + 0.12 * r.normale(), -0.05), L, W: L * 0.13, poil: 0.5, c: ardoise(1.5, 0.5).map(x => x * clair), w: partMandibule(S, H), ombre: lerp(0.42, 1, lissage(0.8, 1.6, k)) });
  }
  // au-dessous de lui, celles de la joue couchent leurs barbes sur son bord
  const dessous = spline([-3.2, -2.4, -1.9, -1.4], [-2.70, -2.92, -2.70, -2.45]);
  for (let e = 0; e < 80; e++) {
    const S = lerp(-1.3, -2.9, r()), H = dessous(S) - lerp(0.02, 0.5, r()), L = r.entre(1.0, 1.7), clair = (1 + 0.10 * r.normale()) * 0.9;
    ranger({ ...surFlanc(S, H, e & 1 ? 1 : -1, Math.PI - 0.32 + 0.16 * r.normale(), L, 0.42, 0.60 + 0.15 * r.normale(), -0.05), L, W: L * 0.13, poil: 0.8, b: 5, c: ardoise(1.5, 0.5).map(x => x * clair), w: partMandibule(S, H), ombre: 0.75 }, 0.72);
  }
  yield;
  const NU = 88, NP = 260, total = NU * NP;
  for (let e = 0; e < total; e++) { // front, lores et joues : sur la surface de la tête, dans le sens du plumage ; plus loin, quelques-unes se mêlent aux plumes de contour
    const k = e * 7919 % total, u = V * (Math.floor(k / NP) + r()) / NU, phi = (k % NP + r()) / NP * 2 * Math.PI; if (loin(u, phi, 0, 10)) continue;
    const p = versBec(...point(u, phi, -SOUS_PLUMES)), d = ecartBec(...p);
    if (d < 0.02 + 0.12 * r() || d > 6 + 4 * r() || dansStrie(p[0], p[1]) || oeil(p) < 6.4 || !libre(p, d < 2.6 ? lerp(0.30, 0.52, lissage(0.2, 2.5, d)) : lerp(0.52, 0.86, lissage(2.6, 6, d)))) continue;
    const L = lerp(1.5, 3.2, lissage(0, 2.6, d)) * (1 + 0.14 * r.normale()), dev = 0.16 * r.normale();
    const [u1, f1] = avancer(u, phi, L * 0.5 * MM, 2, dev), [u2, f2] = avancer(u1, f1, L * 0.5 * MM, 2, dev), n0 = tourner(repere(u, phi).n), n2 = tourner(repere(u2, f2).n);
    const m = versBec(...point(u1, f1, -SOUS_PLUMES + (0.30 + 0.10 * r.normale()) * MM)), p2 = versBec(...point(u2, f2, -SOUS_PLUMES + (0.48 + 0.16 * r.normale()) * MM));
    const a = Math.abs(phi > Math.PI ? phi - 2 * Math.PI : phi) / Math.PI, clair = (1 + 0.08 * r.normale()) * lerp(0.74, 1, lissage(0.2, 2.4, d));
    ranger({ p: [p, m.map((x, i) => 2 * x - (p[i] + p2[i]) / 2), p2], n: [n0, n2], L, W: L * lerp(0.06, 0.17, lissage(0.4, 2.2, d)), poil: lissage(2.2, 0.6, d), c: ardoise(1.5, a).map(x => x * clair), w: partMandibule(p[0], p[1]), ombre: lerp(0.42, 1, lissage(1.2, 4, d)) });
  }
  yield;
  // autour des yeux : elles naissent au ras du dernier pli de la paupière et s'écoulent le long de l'anneau
  const { surface } = peauOeil(), [OX, OY] = P(...TETE.oeil.centre), OZ = TETE.oeil.z * MM;
  const rive = t => { const c = Math.cos(t); return 5.35 + (c > 0 ? 0.45 : 0.35) * c + 0.55 * Math.max(0, -Math.sin(t)) - 0.12 * Math.exp(-(((t - 2.35) / 0.6) ** 2)); }; // distance (mm) du centre de l'œil où commence le plumage, dans la direction t (0 vers l'avant, tournant vers le haut)
  for (let e = 0; e < 22000; e++) {
    const t = r() * 2 * Math.PI, c = Math.cos(t), s = Math.sin(t), d = Math.sqrt(lerp(18, 132, r())), bord = rive(t);
    if (d < bord + 0.25 * Math.max(-0.8, r.normale()) || d > 7.4 + 1.4 * r() + 3 * Math.max(0, 0.8 * c + 0.45 * s) + 1.5 * Math.max(0, -c)) continue;
    const [u, f0] = surface(d * c, d * s), phi = e & 1 ? 2 * Math.PI - f0 : f0, q = point(u, phi, -PEAU_OEIL);
    const pied = versBec(...q), h = surStrie(pied[0], pied[1]); if (dansStrie(pied[0], pied[1]) || (h > 0 && h < 2.6) || !libre(pied, lerp(lerp(0.40, 0.31, lissage(0.2, -0.4, c)), 0.46, lissage(5.6, 8.2, d)))) continue;
    const dev = 0.09 * r.normale() + (e & 1 ? 0.9 : -0.9) * lissage(-10.6, -9.0, pied[0]) * lissage(-3.4, -1.6, h), leve = reliefPeau(d) - 0.06; // au bout du creux, elles passent sous l'anneau avec celles de la joue
    for (let L = lerp(1.5, 2.9, lissage(0, 2.6, d - bord)) * (1 + 0.16 * r.normale()), essai = 0; essai < 3; essai++, L *= 0.62) { // aucune pointe sur l'anneau : devant lui, la plumule est reprise plus courte
      const [u1, f1] = avancer(u, phi, L * 0.5 * MM, 2, dev), [u2, f2] = avancer(u1, f1, L * 0.5 * MM, 2, dev), n0 = tourner(repere(u, phi).n), n2 = tourner(repere(u2, f2).n);
      const p = versBec(...point(u, phi, -PEAU_OEIL + leve * MM)), h2 = -0.02 + 0.10 * r.normale(), bout = point(u2, f2, h2 * MM), m = versBec(...point(u1, f1, (lerp(leve, PEAU_OEIL / MM + h2, 0.62) - PEAU_OEIL / MM + 0.06) * MM)), p2 = versBec(...bout);
      if (Math.hypot(bout[0] - OX, bout[1] - OY, Math.abs(bout[2]) - OZ) < 5.35 * MM) continue;
      const a = f0 / Math.PI, clair = 1.15 * (1 + 0.09 * r.normale()) * lerp(0.86, 1, lissage(0, 1.5, d - bord));
      ranger({ p: [p, m.map((x, i) => 2 * x - (p[i] + p2[i]) / 2), p2], n: [n0, n2], L, W: L * lerp(0.10, 0.145, lissage(0.3, 2, d - bord)), poil: 0.35 * lissage(2.0, 0.3, d - bord), b: 6, c: ardoise(indice(u), a).map(x => x * clair), w: 0, ombre: lerp(0.62, 1, lissage(0.3, 2.4, d - bord)) });
      break;
    }
  }
  // en haut et à l'arrière de l'œil, le pli est nu et sombre ; une chaîne de petites plumes claires, désunies, sort du bord du front, file le long des papilles et en couvre le dehors
  const autour = (c, d, t, h) => { const [u, f] = surface(d * Math.cos(t), d * Math.sin(t)), phi = c < 0 ? 2 * Math.PI - f : f; return [versBec(...point(u, phi, h * MM - PEAU_OEIL)), tourner(repere(u, phi).n)]; }; // à d mm du centre de l'œil, dans la direction t, h mm au-dessus de la peau : le point, et sa normale
  for (let e = 0; e < 14; e++) {
    const c = e & 1 ? -1 : 1, t0 = lerp(1.15, 3.05, ((e >> 1) + 0.8 * r()) / 7), d0 = r.entre(5.1, 5.8), d2 = r.entre(4.4, 5.2), L0 = r.entre(1.5, 2.4), clair0 = r.entre(0.70, 1.45);
    for (let k = 0; k < 3; k++) { // trois plumes par touffe, presque du même pied
      const t = t0 + 0.05 * r.normale(), L = L0 * (1 - 0.2 * k + 0.10 * r.normale()), d1 = d0 + 0.08 * r.normale(), d3 = Math.max(4.35, d2 + 0.24 * k + 0.16 * r.normale()), clair = clair0 * (1 + 0.15 * r.normale());
      const [p, n0] = autour(c, d1, t, reliefPeau(d1) - 0.06), [m] = autour(c, (d1 + d3) / 2 + 0.12, t + 0.5 * L / 5, 0.98 + 0.05 * k), [p2, n2] = autour(c, d3, t + L / 5, 1.02 + 0.06 * k + 0.05 * r.normale());
      liste.push({ p: [p, m.map((x, i) => 2 * x - (p[i] + p2[i]) / 2), p2], n: [n0, n2], L, W: L * 0.25, poil: 0.3, b: 5, epais: 1.5, tons: [1.15, 0.6], c: ardoise(1.5, 0.35).map((x, i) => x * clair * [1.10, 1, 0.89][i]), w: 0, ombre: 0.7 });
    }
  }
  for (let e = 0; e < 46; e++) { // échancrure entre les deux coussins de la cire : la pointe du front s'y avance
    const S = lerp(1.0, 2.7, r()), z = (r() - 0.5) * 1.5 * (2.95 - S) / 1.9, h = 4.62 - 0.10 * z * z, L = lerp(2.2, 1.5, (S - 1) / 1.7) * (1 + 0.12 * r.normale()), dz = 0.35 * z + 0.12 * r.normale(), clair = 0.8 * (1 + 0.08 * r.normale());
    liste.push({ p: [[S, h, z], [S - 0.36 * L, h + 0.42 * L, z + 0.4 * dz], [S - 0.78 * L, h + 0.60 * L, z + dz]], n: [[0.5, 0.87, 0], [0.6, 0.8, 0]], L, W: L * 0.08, poil: 1, c: ardoise(1.5, 0).map(x => x * clair), w: 0 });
  }
  for (let e = 0; e < 5200; e++) { // menton : les plumes s'avancent en pointe entre les branches de la mandibule
    const S = lerp(3, 13.6, r()), g = r() * Math.PI, s1 = Math.sin(g), p = menton(S, g);
    if (s1 < lerp(0.24, 0.55, lissage(4, 13.6, S)) + 0.10 * r.normale() || !libre(p, lerp(0.50, 0.34, lissage(4, 12, S)))) continue;
    const L = lerp(3.2, 1.6, lissage(4, 13, S)) * (1 + 0.14 * r.normale()), dev = 0.10 * r.normale(), ici = (x, y, h) => { const q = menton(x, y), n = norme([0.25, -Math.sin(y), Math.cos(y) * 0.8]); return [plus(q, n, h), n]; };
    const [m] = ici(S - L * 0.48, g + dev * 0.5, 0.26), [p2, n2] = ici(S - L * 0.96, g + dev, 0.42 + 0.14 * r.normale()), n0 = ici(S, g, 0)[1], k = 1 + 0.08 * r.normale(); if (ecartBec(...p2) < 0) continue;
    liste.push({ p: [p, m.map((x, i) => 2 * x - (p[i] + p2[i]) / 2), p2], n: [n0, n2], L, W: L * 0.13, poil: lissage(6, 12, S), c: ardoise(1.5, 1).map(x => x * k * 0.92), w: Math.max(partMandibule(p[0], p[1]), lissage(3, 9, S)) });
  }
  // entre leurs rangs restent çà et là des lacunes où l'on verrait la peau : une plumule passe sur chacune
  const g = alea(73), couvert = disque(0.6);
  for (const { p: [a, b, c] } of liste) for (const t of [0.2, 0.45, 0.7, 0.95]) couvert(a.map((x, k) => (1 - t) ** 2 * x + 2 * t * (1 - t) * b[k] + t * t * c[k]), 0);
  for (let e = 0; e < 30000; e++) {
    const u = V * g(), phi = g() * 2 * Math.PI; if (loin(u, phi, 0.4, 3.6)) continue;
    const q = versBec(...point(u, phi, -SOUS_PLUMES + 0.30 * MM)), d = ecartBec(...q); if (d < 0.4 || d > 3.6 || dansStrie(q[0], q[1]) || oeil(q) < 6.8 || !couvert(q, 0.27)) continue;
    const L = lerp(1.3, 2.2, lissage(0.4, 2.6, d)) * (1 + 0.10 * g.normale()), [u0, f0] = avancer(u, phi, -0.5 * L * MM, 2), [u2, f2] = avancer(u, phi, 0.5 * L * MM, 2), p = versBec(...point(u0, f0, -SOUS_PLUMES)), p2 = versBec(...point(u2, f2, -SOUS_PLUMES + (0.44 + 0.10 * g.normale()) * MM));
    if (ecartBec(...p) < 0.02 || dansStrie(p[0], p[1])) continue;
    const a = Math.abs(phi > Math.PI ? phi - 2 * Math.PI : phi) / Math.PI, clair = (1 + 0.08 * g.normale()) * lerp(0.74, 1, lissage(0.2, 2.4, d));
    ranger({ p: [p, q.map((x, k) => 2 * x - (p[k] + p2[k]) / 2), p2], n: [tourner(repere(u0, f0).n), tourner(repere(u2, f2).n)], L, W: L * lerp(0.12, 0.17, lissage(0.4, 2.2, d)), poil: lissage(2.2, 0.6, d), c: ardoise(1.5, a).map(x => x * clair), w: partMandibule(p[0], p[1]), ombre: lerp(0.42, 1, lissage(1.2, 4, d)) });
  }
  yield;
  // sur toute la tête, jusqu'à la naissance du cou : les barbes des plumes de contour se collent en mèches, et l'on voit sombre entre elles ; posées sur les vexilles, elles sont larges et presque jointives sur la calotte, fines et bien séparées sur la joue
  // au bord de l'anneau de l'œil, elles sont plus petites et plus serrées ; derrière lui, elles sortent du creux. Sur l'oreille, sous l'œil et en arrière, les barbes n'ont pas de crochets : désunies, longues, elles filent vers l'arrière et se croisent en claire-voie, pâles et serrées près de l'œil, puis de plus en plus ouvertes sur l'ombre
  const fil = [-0.34, -0.94], place = disque(1.8, fil), meches = []; // `fil` : sens où coulent les barbes de l'oreille et de la joue (S, H)
  const plage = ([S, H]) => { const a = S + 16.5, b = H + 14.5, l = -(a * fil[0] + b * fil[1]) / 9, t = (a * fil[1] - b * fil[0]) / 6; return [Math.hypot(l, t), 0.5 + 0.5 * borner(l, -1, 1), borner(t, -1, 1)]; }; // l'oreille, ovale couché dans ce sens : écart à son milieu (1 au bord), place entre le fond (0) et l'œil (1), entre le bas (−1) et le haut (1)
  const jeu = q => oeil(q) - rive(Math.atan2(CX * (q[1] - OH) - SX * (q[0] - OE), CX * (q[0] - OE) + SX * (q[1] - OH))); // distance (mm) d'un point au bord de l'anneau
  // une seconde passe les prolonge, de plus en plus rares, jusque dans les premiers reflets du cou : là, la peau quitte le crâne pour les deux dernières vertèbres
  const vertebres = u => { const { os, poids } = influencesCorps(u); return [OS.cou7, OS.cou6].map(o => poids.reduce((s, p, k) => (os[k] === o ? s + p : s), 0)); };
  for (const [f, essais, UF, suite] of [[alea(61), 34000, uSection(9.7), false], [alea(67), 60000, uSection(11.6), true]]) for (let e = 0; e < essais; e++) {
    if (!(e & 8191)) yield;
    const u = UF * f(), phi = f() * 2 * Math.PI, i = indice(u), a = Math.abs(phi > Math.PI ? phi - 2 * Math.PI : phi) / Math.PI, creux = (u, phi, h) => { const q = point(u, phi, 0), c = (q[0] - OX) / Math.hypot(q[0] - OX, q[1] - OY); return versBec(...point(u, phi, (h - 0.40 * lissage(2.2, 0, jeu(versBec(...q))) * lissage(0.5, -0.3, c)) * MM)); }, pied = creux(u, phi, -0.40), libre = jeu(pied);
    const [hors, avant, monte] = plage(pied), oreille = lissage(1.15, 0.65, hors), lisiere = lissage(0.9, 1.05, hors) * lissage(1.5, 1.15, hors) * lissage(-13, -17, pied[1]); // ses dernières plumes ombrent celles qu'elles recouvrent
    if (f() < (suite ? lissage(0.3, 1.1, champIris(i, a).force) : lissage(7.2, 9.2, i + 1.6 * a * a - 1.5 * oreille)) || libre < 0.15 || dansStrie(pied[0], pied[1]) || (i < 5 && ecartBec(...pied) < 1.4)) continue;
    const joue = lissage(0.25, 0.5, a) * lissage(0.95, 0.7, a) * lissage(1.5, 3, i), pres = lissage(3.2, 0.6, libre), meche = lerp(lerp(0.125, 0.093, joue), 0.086, oreille) * lerp(1, 0.8, pres) * (1 + 0.12 * f.normale()); if (!place(pied, lerp(lerp(0.72, 0.80, joue), 0.96, lissage(6, 8, i)) * lerp(1, 0.66, pres) * lerp(1, 0.84, oreille), 1 + 0.3 * joue + 0.7 * oreille)) continue;
    const dev = lerp(0.10, 0.18, oreille) * f.normale() - Math.sign(pied[2]) * oreille * (0.24 + 0.16 * monte), k = 1.12 * (1 + 0.10 * f.normale()) * lerp(1, lerp(1.06, 1.26, avant), oreille) * lerp(1, 0.80, lisiere), courbe = lerp(0.031, 0.05, oreille) * f.normale(), h2 = 0.05 + 0.07 * oreille + 0.03 * f.normale(); // en tuiles : de plus en plus haut du pied à la pointe, sans quoi deux voisines se traverseraient, et leurs brins paraîtraient coupés net
    const force = borner(lerp(0.88, 1, joue) + 0.30 * bruit(pied[0] * 0.33 + 20, pied[1] * 0.33 + Math.sign(pied[2]) * 7) + 0.2 * oreille, 0, 1.15); // plus marquées sur la joue que sur la calotte, et par plaques
    for (let L = lerp(2.4, 3.5, lissage(1, 5, i)) * lerp(1, 0.7, pres) * lerp(1, 1.4, oreille) * (1 + 0.16 * f.normale()); L > 1.1; L *= 0.72) { // aucune n'atteint l'anneau : devant lui, la plume est reprise plus courte
      const [u1, f1] = avancer(u, phi, L * 0.5 * MM, 2, dev), [u2, f2] = avancer(u1, f1, L * 0.5 * MM, 2, dev), m = creux(u1, f1, h2 - 0.19), p2 = creux(u2, f2, h2);
      const bout = plus(p2, plus(p2, m, -1), 0.4), rives = [pied, m, p2, bout].map(([S, H]) => strie(S) && Math.sign(H - strie(S)[1])); // les plus longues barbes dépassent la pointe ; aucune ne franchit le creux du lore
      if ((rives.includes(1) && rives.includes(-1)) || [m, p2, bout].some(q => dansStrie(q[0], q[1]))) break;
      if (Math.min(jeu(m), jeu(p2), jeu(bout)) < 0.15) continue;
      const n = tourner(repere(u, phi).n), cote = norme(croix(n, plus(p2, pied, -1)));
      const fleche = cote.reduce((s, x, k) => s + x * (m[k] - (pied[k] + p2[k]) / 2), 0), detour = borner(fleche + courbe * L, -0.07 * L, 0.07 * L) - fleche; // jamais deux plumes du même pli ; mais là où le sens du plumage tourne court, derrière l'œil, aucune ne s'enroule
      meches.push({ p: [pied, m.map((x, k) => 2 * (x + detour * cote[k]) - (pied[k] + p2[k]) / 2), p2], n: [n, tourner(repere(u2, f2).n)], L, W: 1, meche, force, ouvre: L * lerp(lerp(0.15, 0.21, joue), 0.17, oreille), vides: lerp(lerp(0.030, 0.064, joue), lerp(0.125, 0.066, avant), oreille) * lerp(1, 0.8, pres), c: ardoise(suite ? i - 1.3 : i, a).map(x => x * k), w: [pied, m, p2].map(([S, H]) => partMandibule(S, H)), cou: suite && [u, u1, u2].map(vertebres), tirage: suite ? f : undefined }); // au cou, le vexille qu'on voit là est né bien plus haut
      break;
    }
  }
  return [...meches, ...liste];
}

/** Chaque plumule est dessinée barbe par barbe : un ruban plus fin qu'un cheveu, de trois segments. Une plume à mèches en compte 36, quatre par mèche ; elles viennent en tête du maillage, si bien que le rang d'une mèche se lit dans celui du sommet. `position` court sur l'axe du ruban ; `tangent`, que le squelette fait tourner avec la tête, en porte la demi-largeur ; en w, le genre du brin (0 plumule, 1 barbe d'une mèche, 2 vide) plus 0,9 fois sa place entre le pied et la pointe. `teinte` : en w, l'occlusion d'une plumule, ou le tiers de l'éclat d'un brin de mèche par rapport au vexille. */
function maillagePlumules(liste, commun) {
  const brins = (b, meche) => meche ? 36 : 2 * b + 1, total = liste.reduce((q, { b = 7, meche }) => q + brins(b, meche), 0), n = total * 8, pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), bord = new Float32Array(n * 4), teinte = new Float32Array(n * 4);
  const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4), idx = new Uint32Array(total * 18); let v = 0, q = 0;
  for (const { p: [a, b, c], n: [n0, n2], L, W, c: col, w, poil, ombre = 0.42, b: NB = 7, epais = 1, tons = [0.82, 1.12], meche, force, ouvre, vides, cou, tirage: r = commun } of liste) {
    const [ax, ay, az] = norme(plus(c, a, -1)), [cx, cy, cz] = norme(croix(n0, [ax, ay, az])), [w0, wm = w0, w2 = w0] = [w].flat();
    let cm = 0, dm = 0, tm = 0, lm = 0, ton = 1, noir = 0, ample = 0, net = 1, sens = 1, haut = 0, trace; // brin courant : son pied, sa dérive vers la pointe, son début, sa longueur, son ton ; noir, demi-largeur (mm), netteté du bord lointain du vide qui le suit ; côté de l'axe où il part, hauteur de sa pointe, tracé commun du brin et de son vide
    for (let k = 0; k < brins(NB, meche); k++) {
      let s = 0, t0, t1, large = 0, roulis = 0.9 * (r() - 0.5), biais, clair, leve, pied, derive = 0, recul = 0, genre = 0, cote = 0, ventre = 1, col1 = 1; // `cote` : place du brin en travers de sa mèche (−1 à 1), ou versant du vide
      if (meche) { // comme une vraie plume : neuf mèches, chacune de deux barbes collées, quittent l'axe tour à tour de chaque côté, les premières finissant le plus au large ; à côté de chacune s'ouvre, vers la pointe, un vide de deux rubans, net contre elle, plus ou moins fondu de l'autre côté
        const rang = k % 4, hasard = r() - 0.5; genre = rang < 2 ? 1 : 2; cote = 2 * (rang & 1) - 1;
        if (!rang) {
          const n = k >> 2, etage = (n >> 1) / 4, beant = r() ** 1.3; sens = n & 1 ? 1 : -1; tm = lerp(-0.05, 0.42, etage) + 0.12 * (r() - 0.5); lm = lerp(0.72, 0.62, etage) * (0.8 + 0.4 * r());
          const large = sens * ouvre * (1 - 0.88 * etage) * (0.8 + 0.4 * r()); cm = 0.6 * large + sens * meche * (0.2 + 0.5 * r()); dm = 0.55 * large + 0.45 * ouvre * (r() + r() - 1); // d'une plume, on ne voit que le bout : ses mèches n'y partent plus d'un même point, et quelques-unes croisent leurs voisines
          ton = 1 + (0.28 + 7 * Math.min(vides, 0.08)) * force * (r() + r() - 0.7); net = 0.55 + 0.45 * r(); noir = Math.min(0.86, force * (0.58 + 0.24 * beant + 0.10 * r())); ample = vides * (0.25 + 0.75 * beant); haut = 0.03 * (r() - 0.5); // beaucoup de vides fins, quelques-uns larges et profonds
          trace = [tm, tm + lm, 0.4 + 0.5 * r(), 1];
        }
        [t0, t1, col1, ventre] = trace; derive = dm;
        if (genre === 1) { col1 = 1; ventre = 0.6; t1 -= 0.14 * r() * lm; pied = cm; biais = 0.42 * cote + 0.20 * sens + 0.12 * hasard; clair = Math.min(2.2, ton * (1 + 0.30 * hasard)); leve = haut; }
        else { pied = cm - sens * 0.42 * meche; biais = 0; clair = 1 - noir; leve = haut - 0.02; }
        roulis = 0; // la barbe reste à plat : seule sa normale penche
      } else { // près du bec, chaque barbe a son propre pied, comme un poil
        s = k === 2 * NB ? 0 : k & 1 ? 1 : -1; t0 = s ? 0.03 + 0.62 * (k >> 1) / (NB - 1) : 0.2; t1 = s ? Math.min(1.1, t0 + 0.40 + 0.16 * r()) : 1.06; large = W * (0.55 + 0.6 * r()) * (1 - 0.45 * t0);
        biais = 0.55 * (r() - 0.5); clair = 1 + 0.22 * (r() - 0.5); leve = 0.09 * L * (r() - 0.35); pied = 0.42 * poil * (r() - 0.5); recul = 0.5 * poil * (r() - 0.5);
      }
      const depart = v, sr = Math.sin(roulis), cr = Math.cos(roulis);
      for (let j = 0; j < 4; j++) {
        const x = j / 3, t = lerp(t0, t1, x), g = 1 - t, lat = s * large * (1 - (1 - x) ** 2), tn = borner(t), A = g * g, B = 2 * g * t, C = t * t;
        let nx = lerp(n0[0], n2[0], tn), ny = lerp(n0[1], n2[1], tn), nz = lerp(n0[2], n2[2], tn), l = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz); nx *= l; ny *= l; nz *= l;
        const milieu = 13.5 * x * (1 - x) * (col1 * (2 / 3 - x) + ventre * (x - 1 / 3)), e = genre ? 0.004 + (genre === 1 ? 0.24 * meche : ample) * milieu : epais * lerp(0.027, 0.008, x) * (j ? 1 : 0.35);
        const de = lat + pied + derive * (1 - (1 - x) ** 1.7) + (genre ? (cote - (genre - 1) * 2 * sens) * e : 0), h = leve * x - 0.35 * lat * lat / W, px = A * a[0] + B * b[0] + C * c[0] + cx * de + ax * recul + nx * h, py = A * a[1] + B * b[1] + C * c[1] + cy * de + ay * recul + ny * h, pz = A * a[2] + B * b[2] + C * c[2] + cz * de + az * recul + nz * h;
        let dx = nx * sr + cx * cr, dy = ny * sr + cy * cr, dz = nz * sr + cz * cr; l = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz); dx *= l; dy *= l; dz *= l;
        const i = biais + s * 0.25 * x, pente = genre ? -0.12 : 0.15; // une plumule se dresse vers sa pointe ; une mèche suit son vexille, posé en tuile
        let mx = nx + cx * i + ax * pente, my = ny + cy * i + ay * pente, mz = nz + cz * i + az * pente; l = 1 / Math.sqrt(mx * mx + my * my + mz * mz); mx *= l; my *= l; mz *= l;
        const q0 = (1 - tn) * (1 - 2 * tn), q1 = 4 * tn * (1 - tn), q2 = tn * (2 * tn - 1), wj = borner(w0 * q0 + wm * q1 + w2 * q2), w7 = cou ? borner(cou[0][0] * q0 + cou[1][0] * q1 + cou[2][0] * q2) : 0, w6 = cou ? borner(cou[0][1] * q0 + cou[1][1] * q1 + cou[2][1] * q2) : 0, o = lerp(ombre, 1, lissage(0.0, 0.5, t)), k0 = genre ? lerp(1, clair * (genre === 1 ? lerp(0.80, 1.16, tn) : 1), genre === 1 ? milieu : 0.45 + 0.55 * milieu) : clair * lerp(...tons, x); // aux deux bouts, barbes et vides se fondent dans la teinte du vexille
        for (let m = -1; m < 2; m += 2, v++) {
          const v3 = v * 3, v4 = v * 4, k1 = genre === 2 && m === cote && cote !== sens ? lerp(1, k0, net) : k0; pos[v3] = px; pos[v3 + 1] = py; pos[v3 + 2] = pz; bord[v4] = dx * m * e; bord[v4 + 1] = dy * m * e; bord[v4 + 2] = dz * m * e; bord[v4 + 3] = genre + 0.9 * tn;
          const ux = mx + dx * m * 0.35, uy = my + dy * m * 0.35, uz = mz + dz * m * 0.35, lu = 1 / Math.sqrt(ux * ux + uy * uy + uz * uz); nor[v3] = ux * lu; nor[v3 + 1] = uy * lu; nor[v3 + 2] = uz * lu;
          teinte[v4] = col[0] * k1; teinte[v4 + 1] = col[1] * k1; teinte[v4 + 2] = col[2] * k1; teinte[v4 + 3] = genre ? k1 / 3 : o; si[v4] = OS.tete; si[v4 + 1] = OS.mandibule; si[v4 + 2] = OS.cou7; si[v4 + 3] = OS.cou6; sw[v4] = 1 - wj - w7 - w6; sw[v4 + 1] = wj; sw[v4 + 2] = w7; sw[v4 + 3] = w6;
        }
        if (j < 3) { const o = depart + j * 2; idx[q++] = o; idx[q++] = o + 1; idx[q++] = o + 2; idx[q++] = o + 1; idx[q++] = o + 3; idx[q++] = o + 2; }
      }
    }
  }
  const g = new THREE.BufferGeometry(), poser = (nom, t, k) => g.setAttribute(nom, new THREE.BufferAttribute(t, k));
  poser('position', pos, 3); poser('normal', nor, 3); poser('tangent', bord, 4); poser('teinte', teinte, 4); poser('skinIndex', si, 4); poser('skinWeight', sw, 4); g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}

/**
 * Le frisson. Quand la tête bouge, les plumes de contour ploient sous leur inertie ; quand l'oiseau se gonfle, elles se dressent : plumage.js le calcule plume par plume,
 * sur la carte graphique. Les brins posés dessus doivent les suivre au dixième de millimètre, sans quoi ils s'y noieraient à chaque secousse. Toutes ces plumes tiennent
 * au crâne : leur écart ne dépend que de la direction où un même point les voit. Le même oscillateur est donc intégré ici pour des plumes témoins, une par direction ;
 * `carte` porte l'écart de leur pointe (mm, repère du bec) et leur bascule (rad), `lire(p)` rend celui du brin né en p.
 */
function creerFrisson(squelette) {
  const N = 32, K = 16, INERTIE = 0.8, U = uSection(11.8), C = [-12, -16, 0], hasard = alea(41); // inertie des plumes (plumage.js) ; C, en mm : d'ici, on voit toute la peau sans qu'elle se recouvre, du front au bas de la gorge
  const peau = new Float64Array(40 * 72 * 5); for (let o = 0; o < peau.length; o += 5) { const u = U * (1 + Math.floor(o / 360)) / 40, phi = (o / 5 % 72) / 36 * Math.PI; peau.set([u, phi, ...norme(plus(versBec(...point(u, phi, 0)), C, -1))], o); } // points de la peau, et la direction où C les voit
  const T = new Float64Array(N * N * K), E = new Float64Array(N * N * 4), texels = new Uint16Array(N * N * 4); // témoins : pointe, normale, travers, axe, longueur, part du gonflement du cou et de celui du corps, raideur ; état : écarts en travers et vers le haut, puis leurs vitesses
  for (let k = 0; k < N * N; k++) { // le centre de la carte regarde à l'opposé du cou, son bord tombe dans le cou, où rien ne pousse ; l'écart au centre y est proportionnel à l'angle
    const x = (k % N + 0.5) / N - 0.5, z = (Math.floor(k / N) + 0.5) / N - 0.5, r = Math.hypot(x, z), q = Math.min(r, 0.499) * 2 * Math.PI, d = [x * Math.sin(q) / r, Math.cos(q), z * Math.sin(q) / r];
    let mieux = -2, v = 0; for (let o = 0; o < peau.length; o += 5) { const c = d[0] * peau[o + 2] + d[1] * peau[o + 3] + d[2] * peau[o + 4]; if (c > mieux) { mieux = c; v = o; } }
    const u = peau[v], phi = peau[v + 1]; // la plume qu'on voit là y pose sa pointe : son pied est plus en amont
    const p = versBec(...point(u, phi, 0)), [u0, f0] = avancer(u, phi, -0.8 * region(u, phi).L * MM, 6), axe = norme(plus(p, versBec(...point(u0, f0, 0)), -1)), s = norme(croix(axe, tourner(repere(u0, f0).n)));
    const { i, a, L } = region(u0, f0), voisines = Array.from({ length: 6 }, () => habillerCorps({ i, a, largeur: 1, decouvert: 0.5 }, hasard)), moyenne = nom => voisines.reduce((s, p) => s + p[nom], 0) / 6; // la livrée dit combien chaque plume se gonfle, et sa raideur, qui varie d'une voisine à l'autre à la lisière du cou
    const leve = 1 + (0.13 + 0.15 * a * a) * lissage(7.5, 9.5, indice(u)); T.set([...p, ...croix(s, axe), ...s, ...axe, L * leve, moyenne('gonfleCou'), moyenne('gonfleCorps'), moyenne('raideur')], k * K); // `leve` : plus longues, les plumes du cou portent aussi leurs brins plus près de leur pointe
  }
  const carte = new THREE.DataTexture(texels, N, N, THREE.RGBAFormat, THREE.HalfFloatType); carte.name = 'frisson de la tête'; carte.minFilter = carte.magFilter = THREE.LinearFilter;
  const demi = THREE.DataUtils.toHalfFloat, inverse = REPERE_BEC.clone().invert(), Q = new THREE.Matrix4(), avant = new Float64Array(16), vitesse = new Float64Array(16), B = new Float64Array(12);
  let vues = 0; // il faut deux images pour connaître une vitesse, trois pour une secousse
  return {
    lire: p => { const d = normalize(p.sub(vec3(...C))); return texture(carte, d.xz.mul(d.y.acos().div(length(d.xz).max(1e-4).mul(2 * Math.PI))).add(0.5)).level(0); },
    actualiser({ gonflementCorps = 0, gonflementCou = 0 }, dt) {
      const q = Q.copy(inverse).multiply(squelette.matrices[OS.tete]).multiply(REPERE_BEC).elements, pas = Math.min(dt, 1 / 20), a = [0, 0, 0];
      for (let c = 0; c < 4; c++) { // variation de vitesse de chaque point du crâne depuis l'image précédente, vue du crâne : B, affine en ce point
        for (let l = 0, i = c * 4; l < 3; l++, i++) { const v = vues ? (q[i] - avant[i]) / Math.max(pas, 1e-3) : 0; a[l] = vues > 1 ? v - vitesse[i] : 0; vitesse[i] = v; avant[i] = q[i]; }
        for (let l = 0; l < 3; l++) B[c * 3 + l] = q[l * 4] * a[0] + q[l * 4 + 1] * a[1] + q[l * 4 + 2] * a[2];
      }
      vues++;
      for (let i = 0, e = 0; e < E.length; i += K, e += 4) {
        const x = T[i], y = T[i + 1], z = T[i + 2], L = T[i + 12], raideur = T[i + 15], oubli = Math.exp(-raideur * pas), bx = B[0] * x + B[3] * y + B[6] * z + B[9], by = B[1] * x + B[4] * y + B[7] * z + B[10], bz = B[2] * x + B[5] * y + B[8] * z + B[11];
        const force = INERTIE / L * Math.min(1, 2500 / Math.max(Math.sqrt(bx * bx + by * by + bz * bz), 1e-3)), vs = E[e + 2] - force * (bx * T[i + 6] + by * T[i + 7] + bz * T[i + 8]), vn = E[e + 3] - force * (bx * T[i + 3] + by * T[i + 4] + bz * T[i + 5]);
        const as = (vs + E[e] * raideur) * pas, an = (vn + E[e + 1] * raideur) * pas, haut = (E[e + 1] + an) * oubli;
        E[e] = borner((E[e] + as) * oubli, -0.22, 0.22); E[e + 1] = borner(haut, -0.02, 0.34); // vers l'intérieur, une plume bute aussitôt sur celles du dessous
        E[e + 2] = (vs - as * raideur) * oubli; E[e + 3] = haut < -0.02 ? 0 : (vn - an * raideur) * oubli;
        const g = T[i + 13] * gonflementCou + T[i + 14] * gonflementCorps, leve = 0.36 * g + E[e + 1], s = E[e], r = -0.07 * g;
        const dx = L * (T[i + 3] * leve + T[i + 6] * s + T[i + 9] * r), dy = L * (T[i + 4] * leve + T[i + 7] * s + T[i + 10] * r), dz = L * (T[i + 5] * leve + T[i + 8] * s + T[i + 11] * r);
        texels[e] = demi(q[0] * dx + q[4] * dy + q[8] * dz); texels[e + 1] = demi(q[1] * dx + q[5] * dy + q[9] * dz); texels[e + 2] = demi(q[2] * dx + q[6] * dy + q[10] * dz); texels[e + 3] = demi(leve);
      }
      carte.needsUpdate = true;
    },
  };
}

function* creerPlumules(squelette) {
  const r = alea(23), m = new MateriauChair({ side: THREE.DoubleSide }), frisson = creerFrisson(squelette); m.name = 'Plumules';
  // de loin, un brin plus fin qu'un pixel se briserait en pointillé : il garde un pixel de large, et d'autres s'effacent pour que la nappe reste aussi couvrante
  const monde = v => normalize(modelWorldMatrix.mul(vec4(v, 0)).xyz);
  // valeurs prises au centre de la partie couverte du pixel : prolongées jusqu'au centre du pixel, hors d'un brin si mince, elles sèmeraient des points blancs
  const porter = (n, nom) => varying(n, nom).setInterpolation(THREE.InterpolationSamplingType.PERSPECTIVE, THREE.InterpolationSamplingMode.CENTROID);
  const nuance = porter(vec4(), 'nuancePlumule'), hautMonde = porter(vec3(), 'hautPlumule'), normale = porter(vec3(), 'normalePlumule'), fibre = porter(vec2(), 'fibrePlumule'), t = nuance.toVar('teintePlumule');
  m.positionNode = Fn((_, builder) => {
    const genre = attribute('tangent', 'vec4').w, meche = genre.floor().min(1), vide = genre.floor().sub(1).max(0), place = genre.fract().div(0.9);
    const vue = cameraPosition.sub(modelWorldMatrix.mul(vec4(positionLocal, 1)).xyz).toVar(), d = length(vue).toVar(), regard = vue.div(d).toVar(), demi = d.mul(1.1 / MM).div(cameraProjectionMatrix.element(1).y.mul(screenSize.y)).min(0.14).toVar(); // demi-largeur qui couvre un pixel, en mm
    const e = length(tangentLocal).toVar(), cote = tangentLocal.div(e).toVar(), haut = normalize(normalLocal.sub(cote.mul(dot(normalLocal, cote)))).toVar(), axe = cross(cote, haut).mul(vertexIndex.mod(2).toFloat().mul(2).sub(1)); // `haut` est commun aux deux bords du ruban, dont les normales divergent
    const enfilade = dot(monde(cote), regard), mini = demi.div(enfilade.mul(enfilade).oneMinus().max(0.06).sqrt()).min(0.14).toVar(), trop = mini.div(e).sub(1).clamp().toVar(); // vu par la tranche, un ruban paraît plus mince encore ; pas une barbe, qui est ronde : il en reste autant que de face
    const pointe = vertexIndex.div(2).mod(4).toFloat().sub(1.5).abs().greaterThan(1).select(float(0.25), 1); // mais ses deux bouts s'effilent toujours
    const reste = mix(float(0.019), 0.015, meche).div(demi).mul(1.15).sub(hash(vertexIndex.div(8))).div(0.15).clamp();
    // vu de loin, un pixel moyenne plusieurs barbes : leurs différences d'éclat s'y effacent
    const brut = attribute('teinte', 'vec4'), eclat = mix(float(1), brut.w.mul(3), meche);
    nuance.assign(vec4(brut.rgb.div(eclat).mul(mix(float(1), eclat, float(0.04).div(mini).min(1))), mix(brut.w, 1, meche)));
    // une plumule, plus courte, tourne autour de son pied ; une mèche, posée à cheval sur deux rangs, monte tout entière avec leurs pointes
    const ecart = frisson.lire(positionGeometry).toVar(), part = mix(place.mul(0.6), place.mul(0.4).add(0.60), meche);
    // plus fin qu'un pixel, un brin perd le modelé de sa section, qui ne ferait plus que du bruit ; et là où le soleil ne fait que raser la tête, il s'éclaire comme le vexille qui le porte
    const soleil = versSoleil(builder), rase = smoothstep(0.05, 0.60, dot(monde(haut), soleil)).oneMinus();
    // à la limite de l'ombre, des mèches entières, un peu relevées, prennent encore la lumière : elle s'y éteint par stries, non par points
    const versant = normalize(haut.add(normalize(modelWorldMatrixInverse.mul(vec4(soleil, 0)).xyz).mul(hash(vertexIndex.div(32).add(5)).pow(2).mul(0.32).mul(rase).mul(meche)))).toVar(); hautMonde.assign(monde(versant));
    normalLocal.assign(mix(normalLocal.sub(cote.mul(trop.mul(0.33))), versant, max(trop.mul(0.8), rase).mul(meche)).sub(axe.mul(ecart.w))); normale.assign(monde(normalLocal));
    // un ruban est fait de deux ou trois barbes accolées, plus fines que lui ; de loin elles se fondent
    const brin = vertexIndex.div(8), rayures = hash(brin.add(11)).mul(0.9).add(1.3); fibre.assign(vec2(vertexIndex.mod(2).toFloat().mul(2).sub(1).mul(rayures).add(hash(brin.add(17)).mul(2)).add(place.mul(0.8)), e.div(rayures).div(demi).sub(1.7).div(1.5).clamp().mul(vide.oneMinus())));
    const ouverte = mix(float(1), smoothstep(0.12, 0.60, dot(hautMonde, regard)), vide); // un vide se referme quand on le voit de biais
    // çà et là, une plume de contour dépasse ses voisines d'un quart de millimètre : les mèches avancent d'autant vers la caméra, sans bouger à l'image, pour ne pas s'y noyer
    const avance = modelWorldMatrixInverse.mul(vec4(regard, 0)).xyz.mul(meche.mul(0.30 * MM));
    return positionLocal.add(ecart.xyz.mul(part)).add(tangentLocal.mul(max(e, mini.mul(pointe)).div(e)).mul(reste).mul(ouverte)).add(avance);
  })();
  m.colorNode = t.rgb.mul(t.w.sqrt()).mul(mix(float(1), smoothstep(-1.0, 0.5, fibre.x.mul(Math.PI).cos()).mul(0.95).add(0.42), fibre.y)); m.aoNode = t.w; m.normalNode = normalize(cameraViewMatrix.mul(vec4(normale, 0)).xyz);
  m.roughnessNode = float(0.66); m.specularIntensityNode = t.g.mul(3.5).min(0.5); m.diffusionNode = vec3(0.25); m.partCiel = 0.38;
  // comme les plumes de contour, elles lisent leur ombre un peu plus haut vers la lumière : une nappe de brins ne s'ombre pas elle-même. Là où la tête
  // tourne le dos au soleil, c'est l'inverse : un brin penché vers lui le verrait à travers elle
  m.positionOmbre = dir => positionWorld.add(normalize(normale).mul(0.0025)).add(dir.mul(mix(float(-0.012), 0.016, smoothstep(-0.1, 0.25, hautMonde.dot(dir)))));
  m.receivedShadowPositionNode = Fn((_, builder) => m.positionOmbre(versSoleil(builder)))();
  m.contextNode = context({ shadow: null }); // comme pour le plumage : les ombres de contact en espace écran strieraient les brins
  const liste = yield* semerPlumules(r); yield;
  const o = new THREE.SkinnedMesh(maillagePlumules(liste, r), m); o.name = 'Plumules';
  o.matrixAutoUpdate = false; o.matrix.copy(REPERE_BEC); o.bindMode = 'detached'; o.bind(squelette.skeleton, REPERE_BEC); o.frustumCulled = false; o.receiveShadow = true;
  return { o, frisson };
}

/**
 * La tête nue, prête à rejoindre la scène, par petites étapes (chaque `yield` laisse respirer la page) ; ses pièces suivent d'elles-mêmes les os 'tete' et 'mandibule'.
 * @param {{ squelette: import('./squelette.js').Squelette, env: THREE.Texture, panorama?: THREE.Texture }} o  `panorama` : décor net que reflète la cornée
 * actualiser(pose, dt, temps, { luminosite, regard }) à chaque image, une fois le squelette résolu : lit paupiereD/G, nictitanteD/G et gonflementCorps/Cou (0 à 1), bec (0 à 1, jusqu'à 2 au bâillement) ;
 * `luminosite` (0 sombre, 1 plein jour, 2 éblouissant) règle la pupille, `regard` {x, y} (−1 à 1) tourne l'œil vers l'avant et vers le haut.
 */
export function* modelerTete({ squelette, env, panorama = null }) {
  const groupe = new THREE.Group(); groupe.name = 'Tête nue';
  const yeux = creerYeux({ env, panorama }); yield;
  squelette.attacher(yeux.groupe, 'tete'); groupe.add(yeux.groupe);
  const bec = creerBec({ squelette }); yield;
  const plumules = yield* creerPlumules(squelette); groupe.add(bec.groupe, plumules.o);
  let pupille = null;
  return {
    groupe, reglages: { oeil: yeux.reglages, bec: bec.reglages },
    actualiser(pose, dt = 1 / 60, temps = 0, { luminosite = 1, regard = null } = {}) {
      bec.reglages.jour.value = lissage(0, 0.35, pose.bec ?? 0); plumules.frisson.actualiser(pose, dt);
      const cible = OPTIQUE.rPupille * (1 + 0.32 * (1 - borner(luminosite, 0, 2)));
      pupille = pupille === null ? cible : pupille + (cible - pupille) * (1 - Math.exp(-dt / 0.18));
      for (const c of ['D', 'G']) { // chez l'oiseau, chaque pupille palpite pour son compte
        const k = c === 'D' ? 0 : 40, palpite = 1 + 0.020 * bruit(temps * 0.55 + k, 3.1) + 0.012 * bruit(temps * 1.9 + k, 7.7);
        const e = yeux.yeux[c];
        e.fermeturePrec = e.fermeture; e.fermeture = borner(pose[`paupiere${c}`] ?? 0); e.nictitante = borner(pose[`nictitante${c}`] ?? 0);
        e.pupille = pupille * palpite;
        e.regard.set(REGARD_REPOS.x + 0.10 * borner(regard?.x ?? 0, -1, 1), REGARD_REPOS.y + 0.10 * borner(regard?.y ?? 0, -1, 1));
      }
    },
  };
}

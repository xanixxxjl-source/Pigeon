// ─────────────────────────────────────────────────────────────────────────────
// Le sol du quai où se tient l'oiseau : dalles, promenade de sable, pelouse, chaussée.
//
// C'est l'arrière-plan des vues prises depuis le fleuve, à contre-jour. Ce qui compte y est
// la lumière : taches de soleil sous les platanes, éclat rasant du sable, feuilles mortes.
// ─────────────────────────────────────────────────────────────────────────────
import { Fn, Loop, vec2, vec3, vec4, float, int, mix, select, smoothstep, max, fract, sin, cos, atan, length, dot, normalize, abs } from 'three/tsl';
import { OEIL, RUE, tours } from './lointain-outils.js';

const DALLE = vec3(0.28, 0.26, 0.228), SABLE = vec3(0.50, 0.425, 0.31), HERBE = vec3(0.075, 0.105, 0.028), ASPHALTE = vec3(0.165, 0.160, 0.155);

const OCRE = vec3(0.36, 0.235, 0.095), BRUN = vec3(0.17, 0.10, 0.055), JAUNE = vec3(0.41, 0.315, 0.105); // feuilles tombées : ternies, rarement encore jaunes

/** Feuille de platane posée au sol, plus ou moins repliée : distance au centre, dans l'unité de son rayon. Cinq lobes pointus, les plus petits de part et d'autre du pétiole. */
const limbe = Fn(([v, angle, pli, rayon]) => {
  const u = vec2(v.x.mul(cos(angle)).add(v.y.mul(sin(angle))), v.y.mul(cos(angle)).sub(v.x.mul(sin(angle))).mul(pli)).toVar();
  const t = atan(u.y, u.x).toVar(), lobe = fract(t.mul(2.5 / Math.PI).add(0.5)).sub(0.5).abs().mul(-2).add(1); // 1 à la pointe, 0 dans l'échancrure
  return length(u).div(lobe.pow(1.3).mul(0.62).add(0.50).mul(cos(t).mul(0.16).add(0.90))).div(rayon);
}, { v: 'vec2', angle: 'float', pli: 'float', rayon: 'float', return: 'float' });

/** Un semis de feuilles mortes, chacune recroquevillée et un peu décollée du sol. Rend la couleur et l'état : 0 rien, 1 ombre portée, 2 feuille. */
const creerSemis = B => Fn(([p, S, densite, pas, angle, rang]) => {
  const tourner = v => vec2(v.x.mul(cos(angle)).add(v.y.mul(sin(angle))), v.y.mul(cos(angle)).sub(v.x.mul(sin(angle)))), soleil = tourner(S.xz).toVar();
  const g = tourner(p).div(pas).add(rang.mul(41.3)).toVar(), i = g.floor().toVar(), h = B.tirage(i.x, i.y).toVar(), q = B.tirage(i.x.add(113), i.y.add(59)).toVar();
  const v = g.sub(i).sub(0.5).sub(h.zw.sub(0.5).mul(0.5)).mul(pas).toVar(), dedans = u => limbe(u, q.x.mul(6.283), q.y.mul(0.9).add(1), h.y.mul(0.028).add(0.048)).lessThan(1);
  const versSoleil = soleil.div(max(S.y, 0.2)).mul(q.w.mul(0.025).add(0.008)), etat = select(dedans(v), float(2), select(dedans(v.add(versSoleil)), float(1), float(0)));
  const relief = dot(v, soleil).div(0.07).mul(q.z.sub(0.5)).mul(0.9).add(1); // un bord face au soleil, l'autre dans l'ombre
  return vec4(mix(mix(OCRE, BRUN, q.w), JAUNE, smoothstep(0.88, 0.98, h.z)).mul(relief), select(h.x.lessThan(densite), etat, float(0)));
}, { p: 'vec2', S: 'vec3', densite: 'float', pas: 'float', angle: 'float', rang: 'float', return: 'vec4' });

/** Bande de sol entre deux distances au parapet, au bord un peu usé. */
const bande = (z, a, b) => smoothstep(a - 0.12, a + 0.12, z).mul(smoothstep(b - 0.12, b + 0.12, z).oneMinus());

export function solDuQuai({ B, ombre, ecl }) {
  const oeil = vec3(...OEIL), S = ecl.S, semis = creerSemis(B), nbSemis = tours(4);
  return Fn(([d]) => {
    const p = oeil.add(d.mul(float(RUE - OEIL.y).div(d.y))).toVar(), z = p.z.negate().toVar(); // z : distance au parapet
    const large = B.fractal(p.xz.mul(vec2(0.32, 0.5)), 3).toVar(), fin = B.fractal(p.xz.mul(2.3), 4).toVar(), entre = (a, b) => bande(z, a, b);
    const rang = z.div(0.6).toVar(), long = p.x.div(0.9).add(rang.floor().mul(0.37)).toVar(); // dalles à joints décalés, chacune son ton
    const joint = select(fract(long).lessThan(0.02).or(fract(rang).lessThan(0.03)), float(0.70), float(1));
    const alb = DALLE.mul(joint).mul(B.tirage(long.floor(), rang.floor()).x.mul(0.34).add(0.83)).toVar();
    alb.assign(mix(alb, SABLE.mul(mix(0.62, 1.06, smoothstep(0.36, 0.56, large.x))), entre(3.7, 13.2)));
    alb.assign(mix(alb, HERBE, entre(13.2, 17.6)));
    alb.assign(mix(alb, ASPHALTE, entre(19.2, 33)));
    alb.mulAssign(fin.x.mul(0.6).add(0.70));

    // feuilles mortes : le vent les pousse en traînées et contre les bordures
    const bordure = c => smoothstep(1.4, 0, abs(z.sub(c))), tas = large.y.add(bordure(3.4).mul(0.14)).add(bordure(13).mul(0.20)).add(entre(3.7, 17.6).mul(0.05)), densite = smoothstep(0.46, 0.76, tas).toVar();
    const feuillage = float(1).toVar(); // part du soleil que laissent passer les feuilles
    Loop({ start: int(0), end: nbSemis, type: 'int' }, ({ i }) => { // plusieurs grilles superposées, de pas et d'orientations différents : aucun alignement ne se voit
      const k = float(i), f = semis(p.xz, S, densite, k.mul(0.03).add(0.31), k.mul(0.8), k).toVar(), dessus = f.w.greaterThan(1.5);
      alb.assign(select(dessus, f.xyz, alb)); feuillage.assign(select(dessus, float(1), select(f.w.greaterThan(0.5), float(0.25), feuillage)));
    });

    // soleil : ombre des arbres, percée de taches rondes ; ombre légère de branches hautes ailleurs ; ombre du parapet quand le soleil vient du fleuve
    const trous = B.fractal(p.xz.mul(vec2(0.55, 0.8)).add(5.1), 3, 0.6).toVar(), sousBois = smoothstep(0.55, 0.68, B.fractal(p.xz.mul(vec2(1.25, 1.9)), 2).z.add(trous.y.sub(0.5).mul(0.5))).mul(0.6), dehors = mix(1, smoothstep(0.40, 0.56, trous.x).mul(0.85).add(0.15), smoothstep(0.6, 4.5, z));
    const jour = mix(sousBois, dehors, ombre.douce(p.add(vec3(0, 0.1, 0)), 0.1)).mul(feuillage).mul(smoothstep(-0.05, 0.05, z.sub(0.2).sub(S.z.div(max(S.y, 0.05)))));
    // vu presque à plat et face au soleil, un sol grenu renvoie bien plus de lumière que de dos
    const rasant = max(dot(normalize(d.xz), normalize(S.xz.add(1e-5))), 0).pow(3).mul(d.y.add(1).pow(2)).mul(1.1).add(1);
    const E = ecl.Esoleil.mul(max(S.y, 0)).mul(jour).mul(rasant).add(ecl.cube.element(2).xyz.mul(0.85));
    return vec4(alb.mul(E).mul(1 / Math.PI), length(p.sub(oeil)));
  });
}

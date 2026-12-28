// ─────────────────────────────────────────────────────────────────────────────
// Le fleuve : un miroir ridé.
//
// Chaque texel du panorama couvre plusieurs mètres carrés de vagues : la radiance est
// intégrée sur la distribution des pentes non résolues, chaque facette renvoyant la rive
// d'en face (parallaxe corrigée) ou le ciel. Là où l'eau est calme, la rive s'y couche en
// longues traînées d'or ; là où le vent la ride, elle prend le bleu du ciel. C'est le
// calcul, et non un dégradé, qui le décide.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import {
  Fn, Loop, uniform, vec2, vec3, vec4, float, int, uint, screenCoordinate, abs, max, min, mix, select, smoothstep,
  dot, normalize, pow, sqrt, exp, log, fract, sin, cos,
} from 'three/tsl';
import { OEIL, EAU, LARGEUR, alea4, tours } from './lointain-outils.js';

const FACETTES = 28;
// Longueur d'onde (m), allongement des crêtes le long du fleuve, part de la pente. Les murs des
// quais renvoient le batillage : les grandes ondes courent parallèlement à eux.
const VAGUES = [[0.35, 1.4, 1.0], [0.75, 1.5, 1.0], [1.6, 1.8, 0.9], [3.4, 2.6, 0.62], [8, 5, 0.40], [19, 9, 0.30]];
const ENERGIE = Math.sqrt(VAGUES.reduce((s, [, , a]) => s + a * a, 0));

export function reglagesEau() {
  return {
    agitation: uniform(0.1),           // écart type de la pente des vagues, selon l'ambiance
    corps: uniform(new THREE.Color()), // réflectance propre de l'eau vue en enfilade, selon l'ambiance
    calme: uniform(0.16),              // agitation de l'eau à l'abri du vent, en part de celle de l'eau ridée
    reflets: uniform(1.8),             // gain des reflets : le tirage final, contrasté, noierait sinon l'eau dans le noir
    rive: uniform(0.5),                // hauteur de la rive dans les reflets (1 : la vraie) ; moins haute, elle laisse plus de ciel au premier plan
    paillettes: uniform(0.32),         // part du scintillement solaire peinte dans le panorama ; les éclats animés portent le reste
  };
}

const PROFONDE = vec3(0.036, 0.055, 0.047); // réflectance de l'eau vue d'aplomb : on en devine la profondeur, verte et sombre

/** Reflet du soleil dans des pentes gaussiennes de moyenne `moy` et d'écart type `sigma` (Cox et Munk) ; V : de l'eau vers l'œil. */
const scintillement = (V, S, moy, sigma) => {
  const h = normalize(V.add(S)), ny = max(h.y, 0.05), e = h.xz.div(ny).negate().sub(moy), s2 = sigma.mul(sigma);
  const F = pow(float(1).sub(max(dot(h, V), 0)), 5).mul(0.98).add(0.02);
  return F.mul(exp(dot(e, e).div(s2.mul(-2)))).div(s2.mul(2 * Math.PI)).div(ny.pow(4).mul(4).mul(max(V.y, 0.03)));
};

/**
 * @param {object} c { B, ciel, lireVille(direction) : panorama de la ville, prémultiplié, ombre, ecl, eau }
 * @returns {(d:Node<vec3>)=>Node<vec4>} radiance de l'eau dans une direction descendante, et sa distance
 */
export function fleuve({ B, ciel, lireVille, ombre, ecl, eau }) {
  const oeil = vec3(...OEIL), S = ecl.S;

  /** Ce que renvoie une facette située en p, dans la direction r (r.y > 0) : la rive ou un pont, sinon le ciel. */
  const reflet = Fn(([p, r]) => {
    const ry = r.y.div(eau.rive), enFace = r.z.greaterThan(0), rz = select(enFace, max(r.z, 1e-3), min(r.z, -1e-3));
    const t0 = select(enFace, float(130), float(-1)).sub(p.z).div(rz), haut = p.y.add(ry.mul(t0)); // hauteur atteinte sur le mur du quai
    const recul = select(enFace, smoothstep(0, 12, haut).mul(22).add(130), smoothstep(0, 10, haut).mul(-42).sub(1)); // plus haut, ce sont les façades, en retrait
    const tRive = recul.sub(p.z).div(rz);
    const rx = select(r.x.greaterThan(0), max(r.x, 1e-3), min(r.x, -1e-3)), tPont = select(r.x.greaterThan(0), float(96), float(-253)).sub(p.x).div(rx);
    const surPont = tPont.greaterThan(0).and(tPont.lessThan(tRive)).and(p.y.add(ry.mul(tPont)).lessThan(1.6)), t = min(select(surPont, tPont, tRive), 1500);
    const v = lireVille(normalize(p.add(vec3(r.x, ry, r.z).mul(t)).sub(oeil)));
    return v.rgb.add(ciel(r).mul(v.a.oneMinus()));
  });

  return Fn(([d]) => {
    const dist = float(EAU - OEIL.y).div(d.y).toVar(), p = oeil.add(d.mul(dist)).toVar();
    const empreinte = dist.mul(2 * Math.PI / LARGEUR).div(d.y.negate()).toVar(); // du texel, dans la profondeur

    // risées : le vent ride l'eau par longues plaques, surtout au large de la rive d'en face, qui l'abrite
    const plaques = B.fractal(vec2(p.x.mul(0.0035), p.z.mul(0.034)).add(9.1), 4, 0.55).toVar();
    const vent = mix(eau.calme, float(1), smoothstep(0.40, 0.60, plaques.x.add(smoothstep(118, 45, p.z).mul(0.24).sub(0.13)))).toVar();

    // pentes : celles des vagues que le texel distingue s'ajoutent à `moy`, les autres élargissent `sigma`
    const moy = vec2(0).toVar(), reste = float(0).toVar();
    VAGUES.forEach(([lambda, crete, part], k) => {
      const amp = eau.agitation.mul(part / ENERGIE).mul(k < 4 ? vent : float(1)), q = vec2(p.x.div(crete), p.z).mul(2 / lambda).add(k * 13.7);
      const vu = sqrt(min(float(lambda * 0.5).div(empreinte), 1));
      const pente = B.lisse(vec2(q.x.mul(0.97).sub(q.y.mul(0.24)), q.x.mul(0.24).add(q.y.mul(0.97)))).xy.sub(0.5).mul(vec2(3.2 / crete, 3.2));
      moy.addAssign(pente.mul(amp).mul(vu)); reste.addAssign(amp.mul(amp).mul(vu.mul(vu).oneMinus()));
    });
    const sigma = sqrt(reste.add(0.0006)).toVar();

    const jour = ecl.Esoleil.mul(max(S.y, 0)).mul(0.95).add(ecl.cube.element(2).xyz);
    const corps = mix(vec3(eau.corps), PROFONDE, smoothstep(0.20, 0.62, d.y.negate())).mul(plaques.y.mul(0.5).add(0.75)).mul(jour).mul(1 / Math.PI).toVar();
    const brouille = alea4(uint(screenCoordinate.x), uint(screenCoordinate.y), uint(1), uint(2)).xy.toVar();
    const somme = vec3(0).toVar(), poids = float(1e-4).toVar();
    Loop({ start: int(0), end: tours(FACETTES), type: 'int' }, ({ i }) => {
      const x = fract(brouille.add(vec2(0.7548776662, 0.5698402910).mul(float(i)))), tour = x.y.mul(2 * Math.PI);
      const s = moy.add(vec2(cos(tour), sin(tour)).mul(sigma.mul(0.7071).mul(sqrt(log(x.x.oneMinus().max(1e-5)).mul(-2)))));
      const n = normalize(vec3(s.x.negate(), 1, s.y.negate())), c = max(dot(n, d).negate(), 0.012).toVar();
      const w = c.div(n.y).toVar(); // une facette cachée derrière une crête compte à peine
      const r = d.add(n.mul(c.mul(2))).toVar(); r.y.assign(abs(r.y).max(0.004));
      const F = pow(c.clamp(0, 1).oneMinus(), 5).mul(0.98).add(0.02);
      somme.addAssign(reflet(p, normalize(r)).mul(F).mul(eau.reflets).add(corps.mul(F.oneMinus())).mul(w)); poids.addAssign(w);
    });
    const L = somme.div(poids).toVar();

    // reflets du soleil : de rares facettes très brillantes, d'énergie moyenne exacte
    const eclat = scintillement(d.negate(), S, moy, sigma.add(0.03)).mul(eau.paillettes).mul(ombre.visible(p, 0.5));
    const rare = alea4(uint(screenCoordinate.x), uint(screenCoordinate.y), uint(5), uint(9)), PART = 0.035;
    L.addAssign(ecl.Esoleil.mul(eclat).mul(select(rare.x.lessThan(PART), rare.y.mul(rare.y).mul(3 / PART), float(0))));
    return vec4(L, dist);
  });
}

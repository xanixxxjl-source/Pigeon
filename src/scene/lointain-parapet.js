// ─────────────────────────────────────────────────────────────────────────────
// Le parapet, au-delà de la vraie pierre.
//
// Celle que modèle parapet.js ne court que sur quelques mètres autour de l'oiseau ; vue
// d'enfilade, on en verrait la coupe. Son profil est ici prolongé jusqu'à l'horizon, par le
// calcul et avec sa vraie parallaxe : vu de l'appareil, un prisme se réduit à trois plans
// passant par l'œil (arête du fond, arête proche, pied du mur), donc à trois angles ; et le
// flou d'un bord droit par un disque a une formule exacte.
// ─────────────────────────────────────────────────────────────────────────────
import {
  Fn, If, vec2, vec3, vec4, float, abs, min, max, mix, select, smoothstep, clamp, dot, normalize, length, exp, pow, acos, sqrt, asin, int,
} from 'three/tsl';
import { LARGEUR, OEIL, EAU, RUE, PARAPET, AXE_X, AXE_Z } from './lointain-outils.js';

const { axe, demi, arrondi, fin, joints } = PARAPET, plat = demi - arrondi;
const LENTILLE = 0.0036; // rayon de l'objectif de la chaîne, rapporté à sa distance de mise au point (src/tableau.js) : le flou de la vraie pierre en découle, et le prolongement part de là
const OCTAVES = [[2.6, 7, 0.25], [6, 17, 0.32], [9, 60, 0.40], [14, 38, 0.38], [21, 140, 1.20], [33, 90, 0.60]]; // tailles de taches : par mètre en long, par mètre en travers, contraste ; la deuxième porte aussi les lichens. Les plus étirées sont celles que la perspective arrondit
const DESSUS = [[3, 3, 0.22], [30, 30, 0.30], [9, 9, 0.30], [75, 75, 0.35], [180, 180, 0.45], [380, 380, 0.35]]; // la même pierre vue d'en haut, où rien n'est étiré

const BRECHE = 0.03; // profondeur des plus grosses brèches dans les arêtes de la vraie pierre (m)
const VIF = plat + 0.65 * arrondi, CREUX = float(-0.24 * arrondi); // là où l'arrondi devient assez raide pour prendre une autre lumière que le dessus : place et hauteur
const TEINTE = vec3(0.178, 0.158, 0.128).div(Math.PI); // celle de la vraie pierre, plus sombre que `PARAPET.teinte` : le lointain éclaire l'oiseau comme le ferait un vrai quai, mais ici il faut raccorder

/** Part d'un demi-plan vue à travers un disque de flou ; a : distance signée du centre au bord, en rayons. */
const bordFlou = Fn(([a]) => { const x = clamp(a, -1, 1).toVar(); return x.mul(sqrt(x.mul(x).oneMinus())).add(asin(x)).mul(1 / Math.PI).add(0.5); }, { a: 'float', return: 'float' });

/** Teinte de la pierre en (s le long du parapet, w en travers), en mètres ; `trouble` : rayon de ce que le flou y confond (m, m). */
const patine = (B, s, w, trouble, octaves = OCTAVES) => {
  const valeur = float(1).toVar(), taches = vec4(0).toVar();
  octaves.forEach(([fs, fw, force], k) => { // le flou efface d'abord les plus fines
    const n = B.lisse(vec2(s.mul(fs), w.mul(fw)).add(k * 7.3)).toVar(), f = vec2(fs, fw).mul(trouble), reste = exp(dot(f, f).mul(-1.2)).toVar();
    valeur.addAssign(n.x.sub(0.5).mul(reste).mul(force)); if (k === 1) taches.assign(vec4(n.yzw.sub(0.5).mul(reste).add(0.5), reste));
  });
  const teinte = mix(vec3(0.93, 0.99, 1.04), vec3(1.03, 1.01, 0.95), smoothstep(0.6, 1.4, valeur)).mul(max(valeur, 0.3)).toVar();
  teinte.assign(mix(teinte, vec3(1.25, 0.88, 0.32), smoothstep(0.66, 0.86, taches.x).mul(0.7)));  // lichen orangé
  teinte.assign(mix(teinte, vec3(0.84, 0.90, 0.70), smoothstep(0.60, 0.85, taches.y).mul(0.5)));  // lichen gris-vert
  // Blocs : un joint tombe juste au bout de la vraie pierre et chacun a sa nuance ; le peu qui sépare encore les deux passe pour l'écart d'un bloc à l'autre.
  // Les deux rangées de tirages sont choisies pour que le premier bloc reste proche de la vraie et que les suivants s'en écartent
  const rang = abs(s).sub(fin).div(joints).toVar(), k = rang.round().toVar(), hasard = i => B.tirage(int(k).add(i), select(s.greaterThan(0), int(198), int(74))), nuance = i => hasard(i).zw.sub(0.5);
  const x = rang.sub(k).sub(select(k.equal(0), float(0), hasard(0).x.sub(0.5).mul(0.3))).mul(joints).sub(0.008).toVar(), joint = bordFlou(x.add(0.007).div(trouble.x)).sub(bordFlou(x.sub(0.007).div(trouble.x)));
  const ici = mix(nuance(-1), nuance(0), bordFlou(x.div(trouble.x))).mul(smoothstep(0.6, 0.25, trouble.x)).toVar(); // clarté, chaleur
  teinte.mulAssign(vec3(ici.y.mul(0.05), 0, ici.y.mul(-0.08)).add(ici.x.mul(0.22)).add(1));
  return teinte.mul(mix(vec3(1), vec3(0.26, 0.30, 0.17), joint));
};
/** La pluie et les pas nettoient le milieu ; la crasse reste vers les bords. w : distance à l'axe du parapet (m). */
const crasse = w => smoothstep(0.12, plat, abs(w)).mul(0.22).oneMinus();

/**
 * Lumière que la pierre nue renvoie vers l'appareil. Rugueuse et vue d'enfilade, elle ne montre guère que les facettes tournées vers
 * lui : soleil dans le dos, elles le prennent de face ; de côté, elles s'ombrent l'une l'autre ; à contre-jour il reste un reflet
 * rasant, plus vif que la pierre elle-même. Constantes ajustées sur la vraie, sous vingt-trois soleils.
 * N : normale ; S : vers le soleil ; V : vers l'appareil ; bombe : ce que la pente du dessus ajoute à S·N ; soleil, ciel : éclairements.
 */
const eclat = Fn(([N, S, V, bombe, soleil, ciel]) => {
  const ns = dot(S, N).toVar(), nv = max(dot(V, N), 0.01).toVar(), fuite = normalize(V.sub(N.mul(dot(V, N)))), c = dot(S, fuite).toVar(), cote = ns.mul(ns).oneMinus().max(1e-3);
  const x = ns.add(bombe).add(c.mul(0.443).div(nv.div(sqrt(nv.mul(nv).oneMinus().max(1e-3))).mul(0.95).add(1))).toVar(); // facettes visibles
  const ombre = c.mul(c).div(cote).oneMinus().mul(ns.oneMinus().pow(2)).mul(0.85).oneMinus().max(0.15);
  const mat = soleil.mul(x.add(sqrt(x.mul(x).add(0.112))).mul(0.5).mul(ombre)).add(ciel.mul(0.97));
  const H = normalize(S.add(V)), nh = dot(N, H), nl = max(ns, 0.01), a2 = 0.61, creux = q => sqrt(q.mul(q).mul(1 - a2).add(a2)), bas = nh.mul(nh).mul(a2 - 1).add(1); // GGX, comme la matière de la vraie
  const reflet = nl.mul(0.56 * a2 / Math.PI).div(bas.mul(bas)).mul(0.5).div(nl.mul(creux(nv)).add(nv.mul(creux(nl)))).mul(pow(dot(V, H).oneMinus(), 5).mul(0.576).add(0.024));
  return mat.mul(TEINTE).add(soleil.mul(reflet));
}, { N: 'vec3', S: 'vec3', V: 'vec3', bombe: 'float', soleil: 'vec3', ciel: 'vec3', return: 'vec3' });

/** Le dessus du parapet vu de l'oiseau, tel qu'il éclaire et se reflète. @returns {Node<vec4>} radiance ; alpha = 1 sur la pierre */
export const dessusDuParapet = ({ B, ecl }, d) => {
  const p = d.xz.mul(OEIL.y).div(d.y.min(-1e-4).negate()).toVar(), t = length(vec3(p.x, OEIL.y, p.y)).toVar(), texel = t.mul(2 * Math.PI / LARGEUR); // demi-largeur d'un texel du panorama posé sur la pierre
  return vec4(ecl.pierre.mul(patine(B, p.x, p.y, vec2(texel.mul(t).div(OEIL.y), texel), DESSUS)), select(d.y.lessThan(0).and(abs(p.y.sub(axe)).lessThan(demi)), float(1), float(0)));
};

/** Position de l'appareil et direction (monde) dans le repère du profil : s le long du quai, y vers le haut, u en travers et compté vers l'appareil ; en mètres. */
const auProfil = (oeil, dir) => {
  const z = dot(oeil, vec3(...AXE_Z)).mul(0.1).sub(axe).toVar(), versFleuve = z.greaterThan(0), g = select(versFleuve, float(1), float(-1)).toVar();
  return { versFleuve, g, O: vec3(dot(oeil, vec3(...AXE_X)).mul(0.1), oeil.y.mul(0.1), z.mul(g)).toVar(), d: vec3(dot(dir, vec3(...AXE_X)), dir.y, dot(dir, vec3(...AXE_Z)).mul(g)).toVar() };
};

/** Bords du mur vu de O, en coupe : arêtes du fond et proche, là où un rayon rase leur arrondi (sa normale lui est alors perpendiculaire), et pied de la face. */
const silhouette = (O, versFleuve) => {
  const dehors = O.z.greaterThan(demi).toVar(); // appareil à côté du mur : l'arête proche ne sépare plus que le dessus et la face, à mi-arrondi
  const rase = (cote, borne) => { const f = O.y.div(length(vec2(O.y, O.z.sub(cote * demi)))).min(borne).toVar(); return { u: f.mul(arrondi).add(plat).mul(cote).toVar(), y: sqrt(f.mul(f).oneMinus()).oneMinus().mul(-arrondi).toVar() }; }; // f : sinus de l'inclinaison
  return { dehors, fond: rase(-1, 1), proche: rase(1, select(dehors, float(0.7), float(1))), pied: { u: float(demi), y: select(versFleuve, float(EAU), float(RUE)) } };
};
/** Distance à laquelle un rayon entre dans le mur, supposé sans fin ; s'il le manque, celle où il le frôle. */
const atteinte = (O, d) => { const recul = max(d.z.negate(), 1e-5).toVar(); return max(min(O.y.div(max(d.y.negate(), 1e-5)), O.z.add(demi).div(recul)), O.z.sub(demi).div(recul)); };

/**
 * Le parapet prolongé cache-t-il un point très lointain, pour un point donné de la pupille de l'objectif ? Le disque de flou d'un éclat
 * est ainsi rogné par une droite, comme dans une vraie photo ; à peine adoucie, car une arête ébréchée ne coupe pas comme une lame.
 * @returns {(oeil:Node<vec3>, d:Node<vec3>, ecart:Node<vec3>)=>Node<float>} appareil, direction du point, place dans le disque de flou (radians, monde) → 1 visible, 0 caché
 */
export const laisseVoir = Fn(([oeil, dir, ecart]) => {
  const { versFleuve, g, O, d } = auProfil(oeil, dir), e = vec3(dot(ecart, vec3(...AXE_X)), ecart.y, dot(ecart, vec3(...AXE_Z)).mul(g));
  // Vers ce point de la pupille, l'arête se décale d'autant plus qu'elle est floue là où le rayon la frôle : nette au bout de la vraie pierre, puis selon la même loi que le mur peint plus bas (`flouA`)
  const bout = length(vec3(select(d.x.greaterThan(0), float(fin), float(-fin)).sub(O.x), O.yz)).toVar();
  O.addAssign(e.mul(bout.mul(float(2).sub(bout.div(max(atteinte(O, d), bout))))));
  const { dehors, fond, proche, pied } = silhouette(O, versFleuve), h = max(length(d.yz), 1e-5).toVar();
  const enDeca = (u, y) => u.sub(O.z).mul(d.y).sub(y.sub(O.y).mul(d.z)).div(h).div(0.008); // distance du rayon à un bord, en éclats de pierre (m), comptée vers l'arête proche
  const cache = smoothstep(-1, 1, enDeca(fond.u, fond.y)).mul(smoothstep(1, -1, enDeca(select(dehors, pied.u, proche.u), select(dehors, pied.y, proche.y))));
  return cache.mul(smoothstep(fin - 0.10, fin - 0.05, abs(O.x.add(d.x.mul(atteinte(O, d)))))).oneMinus();
}, { oeil: 'vec3', dir: 'vec3', ecart: 'vec3', return: 'float' });

/**
 * @param {object} c { B, ecl, rayon : Node<float>, flou de l'infini (radians) }
 * @returns {(oeil:Node<vec3>, d:Node<vec3>)=>Node<vec4>} position de l'appareil et direction du pixel (monde) → radiance, part couverte
 */
export function prolongement({ B, ecl, rayon }) {
  const ciel = i => ecl.cube.element(i).xyz;
  return Fn(([oeil, dir]) => {
    const { versFleuve, g, O, d } = auProfil(oeil, dir);
    const pierre = vec4(0).toVar(), recul = max(d.z.negate(), 1e-5).toVar(), plonge = max(d.y.negate(), 1e-5).toVar();
    // Le bout de la vraie pierre : sa place, le flou qu'elle y a, et de combien le rayon y passe hors du profil (m)
    const bout = select(d.x.greaterThan(0), float(fin), float(-fin)).sub(O.x).toVar(), loin = length(vec3(bout, O.yz)).toVar();
    const flouBout = length(O.sub(vec3(0, 0.14, 0))).div(loin).oneMinus().max(0).mul(LENTILLE).toVar(); // l'appareil est au point sur l'oiseau
    const auBout = O.add(d.mul(abs(bout).div(max(abs(d.x), 1e-4)))).toVar(), coin = vec2(abs(auBout.z).sub(plat), auBout.y.add(arrondi)).toVar(), hors = length(max(coin, 0)).add(min(max(coin.x, coin.y), 0)).sub(arrondi).toVar(), net = flouBout.mul(loin).max(1e-3).toVar();
    // Ne reste à peindre que ce qui en dépasse : les rayons qui touchent le mur au-delà du bout, et ceux qu'une arête ébréchée laisse filer jusqu'à lui.
    // En deçà, la vraie pierre est devant
    If(d.y.lessThan(rayon.mul(1.5)).and(abs(O.x.add(d.x.mul(atteinte(O, d)))).greaterThan(fin - 0.11).or(hors.greaterThan(-BRECHE).and(hors.lessThan(net)))), () => {
      const h = max(length(d.yz), 1e-5).toVar();
      const flouA = (l, t) => mix(flouBout, rayon, max(float(1).sub(length(vec2(l, bout)).div(t)), 0).pow(2)); // à la distance t, d'abord presque celui du bout, à la fin celui de l'infini ; l : même distance, vue en coupe
      /** Arête en (u, y) : écart angulaire signé du pixel, en rayons de flou, portée, flou et direction vues en coupe. */
      const arete = (u, y) => {
        const v = vec2(u, y).sub(O.zy).toVar(), l = max(length(v), 1e-4), t = l.div(h).toVar(), flou = flouA(l, t).toVar();
        return { ecart: v.x.mul(d.y).sub(v.y.mul(d.z)).div(l).div(flou).toVar(), portee: t, flou, vers: v.div(l) };
      };
      /**
       * Part de ce qui s'étend de l'arête a à l'arête b, vu à travers le disque de flou. Les deux se rejoignent au point de fuite : c'est un coin.
       * Aigu, il vaut la somme des deux parts moins un, plus ce que le disque voit encore de la pointe quand il la contient ; droit, leur
       * produit ; plat, la plus petite. Moins de quatre centièmes d'écart avec l'intégrale exacte, quel que soit l'angle.
       */
      const entre = (a, b) => {
        const pa = bordFlou(a.ecart).toVar(), pb = bordFlou(b.ecart.negate()).toVar(), angle = acos(dot(a.vers, b.vers).clamp(-1, 1)).mul(2 / Math.PI).toVar(); // en angles droits
        const c = d.zy.div(min(a.flou, b.flou)).toVar(), x = dot(c, normalize(a.vers.add(b.vers).add(vec2(0, -1e-4)))).toVar(), pointe = max(sqrt(max(x.mul(x).sub(dot(c, c)).add(1), 0)).sub(abs(x)), 0);
        const aigu = max(pa.add(pb).sub(1), 0).add(pointe.mul(pointe).mul(angle).mul(0.25)), ouvert = mix(pa.mul(pb), min(pa, pb), angle.sub(1).max(0));
        return mix(aigu, ouvert, smoothstep(0.5, 1, angle));
      };
      const { dehors, ...bords } = silhouette(O, versFleuve), [fond, proche, pied] = [bords.fond, bords.proche, bords.pied].map(({ u, y }) => arete(u, y));
      const haut = entre(fond, proche).toVar(), flanc = select(dehors, max(entre(fond, pied).sub(haut), 0), float(0)).toVar(); // le flanc est ce que le mur entier a de plus que son dessus
      const lisereLoin = bordFlou(fond.ecart).sub(bordFlou(arete(float(-VIF), CREUX).ecart)).clamp(0, haut).toVar(), liserePres = bordFlou(arete(float(VIF), CREUX).ecart).sub(bordFlou(proche.ecart)).clamp(0, haut.sub(lisereLoin)).toVar(); // les deux arrondis, compris dans le dessus
      const partLoin = lisereLoin.div(max(haut, 1e-4)).toVar(), partPres = liserePres.div(max(haut, 1e-4)).toVar();

      // points touchés sur le dessus et sur la face tournée vers l'appareil
      const tHaut = min(O.y.div(plonge), select(d.z.lessThan(0), fond.portee, proche.portee)).toVar(), tFlanc = O.z.sub(bords.proche.u).div(recul).clamp(0, 1e4).toVar(), H = O.add(d.mul(tHaut)).toVar(), F = O.add(d.mul(tFlanc)).toVar();
      const poivre = (s, w) => B.lisse(vec2(s.mul(130), w.mul(420))).x.sub(0.5).mul(exp(abs(s).sub(fin).max(0).mul(-5))).mul(0.18).add(1); // grain que la profondeur de champ, faite d'un nombre fini de prises, laisse à la vraie pierre : il s'éteint avec elle
      const trouble = t => flouA(h.mul(t), t).mul(t), teinte = (s, w, t, rasance) => { const e = trouble(t); return patine(B, s, w, vec2(e.div(max(rasance, 0.01)), e)).mul(poivre(s, w)); }; // rayon de ce que le flou confond, en mètres
      const w = H.z.clamp(-plat, plat).div(trouble(tHaut).mul(10).pow(2).add(1)).toVar(); // place en travers ; au loin le flou mêle toute la largeur, et il n'en reste que le milieu
      const S = vec3(ecl.S.xy, ecl.S.z.mul(g)).toVar(), V = d.negate().toVar(), face = select(versFleuve, ciel(int(4)), ciel(int(5))).toVar(), dos = select(versFleuve, ciel(int(5)), ciel(int(4)));
      const vers = (N, sousCiel, bombe = float(0)) => eclat(N, S, V, bombe, ecl.Esoleil, sousCiel), r = Math.SQRT1_2;
      const dessus = vers(vec3(0, 1, 0), ciel(int(2)), w.mul(S.z).mul(1.34)).toVar(); // le dessus est un peu bombé, pour que l'eau s'écoule
      dessus.assign(mix(dessus, vers(vec3(0, r, r), ciel(int(2)).add(face).mul(0.5)).mul(0.8), partPres)); // la crasse s'accroche aux arrondis
      dessus.assign(mix(dessus, vers(vec3(0, r, -r), ciel(int(2)).add(dos).mul(0.5)).mul(0.8), partLoin));
      const cHaut = dessus.mul(crasse(w)).mul(teinte(H.x, H.z.mul(g).add(axe), tHaut, plonge)), cFlanc = vers(vec3(0, 0, 1), face).mul(teinte(F.x, F.y.add(3), tFlanc, recul));
      const entree = max(mix(mix(tHaut, proche.portee, partPres), fond.portee, partLoin), tFlanc); // sur l'arrondi d'une arête, le rayon ne touche la pierre qu'en la frôlant, plus loin que le plan du dessus
      const reste = min(smoothstep(fin - 0.10, fin - 0.05, abs(O.x.add(d.x.mul(entree)))).add(bordFlou(hors.div(net).negate())), 1).toVar(), a = reste.mul(haut).toVar(), b = reste.mul(flanc).toVar();
      pierre.assign(vec4(cHaut.mul(a).add(cFlanc.mul(b)).div(max(a.add(b), 1e-4)), min(a.add(b), 1)));
    });
    return pierre;
  });
}

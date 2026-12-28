// ─────────────────────────────────────────────────────────────────────────────
// Profondeur de champ : cercle de confusion d'une lentille mince, collecte en spirale.
//
// Chaque échantillon ne déborde sur ses voisins que de son propre cercle : un oiseau net ne
// bave pas sur un fond flou, un premier plan flou recouvre ce qui est net. L'arrière-plan
// lointain arrive déjà défocalisé, avec ses vraies taches de lumière : on ne le refloute pas.
// Mêmes grandeurs (ouverture, distance) que le mode photo : les deux images se superposent.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import { Fn, If, Loop, float, int, vec2, ivec2, vec3, vec4, uniform, rtt, uv, screenUV, screenCoordinate, interleavedGradientNoise, select, smoothstep, cos, sin, sqrt, mix, luminance } from 'three/tsl';
import { A_PLAT } from './passe.js';

const LOIN = 1000; // marque de l'arrière-plan peint

/**
 * @param {TextureNode} couleur  image HDR   @param {(uv:Node<vec2>)=>Node<float>} viewZ  lecture de la profondeur (négative devant la caméra)
 * @returns {{noeud, lisser(image:TextureNode), u, maj(camera, taille)}}  `lisser` : l'image du nœud, débarrassée de sa trame
 */
export function profondeurDeChamp(couleur, viewZ, { ouverture = 0.05, distance = 9.6, infini = 100, prises = 80, rayonMax = 18 } = {}) {
  const u = { ouverture: uniform(ouverture), distance: uniform(distance), echelle: uniform(1000), rayonMax: uniform(rayonMax), taille: uniform(new THREE.Vector2(1, 1)) };
  // Rayon signé, en pixels, diminué de ce que `lisser` ajoutera. L'image est suréchantillonnée : d'un pixel mêlé, on retient la surface la plus nette.
  const cercle = q => {
    const d = viewZ(q).negate().toVar();
    const r = u.ouverture.mul(u.echelle).div(u.distance).mul(d.sub(u.distance).div(d.max(0.01))).clamp(u.rayonMax.negate(), u.rayonMax).toVar();
    return select(d.greaterThan(infini), LOIN, r.mul(smoothstep(1, 3, r.abs()).pow2().mul(8 / 3).div(r.mul(r).max(1)).oneMinus().sqrt()));
  };
  const source = rtt(Fn(() => {
    const p = uv(), e = vec2(0.25).div(u.taille).toVar(), r = float(LOIN).toVar(), c = vec3(0).toVar();
    for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { // quatre prises par pixel : la réduction reste propre pour toute échelle de rendu
      const q = p.add(e.mul(vec2(x, y))).toVar(), k = cercle(q).toVar(); r.assign(select(k.abs().lessThan(r.abs()), k, r)); c.addAssign(couleur.sample(q).rgb);
    }
    c.divAssign(4);
    // un éclat plus fin que l'écart entre deux prises sèmerait des points : on borne ce qu'il peut étaler
    return vec4(c.mul(select(r.greaterThan(LOIN / 2), 1, float(2.5).div(luminance(c).max(2.5)))), r);
  })(), null, null, A_PLAT);
  const noeud = Fn(() => {
    const p = screenUV.toVar(), c0 = source.sample(p).toVar(), loin0 = c0.a.greaterThan(LOIN / 2).toVar(), t0 = c0.a.abs().toVar();
    const franc = select(loin0, 1, smoothstep(1.5, 0.5, t0)).toVar(); // pixel sans flou propre : ce qui déborde sur lui le recouvre en proportion, sans plus
    const phi = interleavedGradientNoise(screenCoordinate.xy).mul(6.2831853).toVar(), px = vec2(1).div(u.taille).toVar();
    const lire = (r, i) => { const a = float(i).mul(2.39996323).add(phi).toVar(); return source.sample(p.add(vec2(cos(a), sin(a)).mul(r).round().mul(px))).level(0).toVar(); }; // au centre d'un texel : le cercle ne s'interpole pas
    // Au ras d'un contour net, ce qui est derrière ne s'étale pas : le pixel appartient surtout aux barbes du premier plan.
    // Et le bord flou d'un premier plan déborde à coup sûr sur ses trois premiers voisins, là où la spirale pourrait le manquer.
    const proche = float(0).toVar();
    for (const k of [1, 2, 3]) for (const [x, y] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const s = source.sample(p.add(px.mul(vec2(x * k, y * k)))).level(0).a.toVar(), devant = s.lessThan(c0.a);
      if (k === 1) t0.assign(select(devant, t0.min(s.abs().add(1)), t0));
      proche.assign(select(devant.and(s.abs().greaterThan(k - 1)), proche.max(s.abs()), proche));
    }
    // Rayon utile : le sien, ou celui d'un voisin flou qui déborde jusqu'ici. Resserrer la spirale évite le grain sur les contours nets.
    const propre = select(loin0, 0, t0).toVar(), R = propre.mul(1.5).max(proche).toVar();
    Loop({ start: int(0), end: int(36), type: 'int' }, ({ i }) => {
      const r = float(i).add(0.5).div(36).mul(u.rayonMax).toVar(), s = lire(r, i), b = s.a.abs();
      If(s.a.lessThan(c0.a).and(b.greaterThan(r.sub(1))), () => { R.assign(R.max(b)); });
    });
    const etendue = select(R.greaterThan(propre.mul(1.5)), R, propre).mul(select(loin0, 1, franc.oneMinus())).toVar(), col = c0.rgb.toVar(), tot = float(1).toVar();
    If(R.greaterThan(0.5), () => {
      R.assign(R.add(0.5).min(u.rayonMax));
      Loop({ start: int(0), end: int(prises), type: 'int' }, ({ i }) => {
        const r = sqrt(float(i).add(0.5).div(prises)).mul(R).toVar(), s = lire(r, i);
        const loin = s.a.greaterThan(LOIN / 2);
        const t = select(loin, select(loin0, R.add(1), t0.mul(mix(1, 1.5, franc))), select(s.a.greaterThan(c0.a), s.a.abs().min(t0.mul(1.5)), s.a.abs()));
        col.addAssign(mix(mix(col.div(tot), c0.rgb, franc), s.rgb, smoothstep(r.sub(0.6), r.add(0.6), t)));
        tot.addAssign(1);
      });
    });
    return vec4(col.div(tot), etendue); // et de combien le pixel est flou
  })();
  // La spirale tourne d'un pixel à l'autre : neuf voisins en couvrent tout le tour, et leur moyenne efface la trame qu'elle laisse là où l'image est floue.
  const lisser = image => Fn(() => {
    const p = ivec2(screenCoordinate.xy).toVar(), c = image.load(p).toVar(), k = smoothstep(1, 2.5, c.a).toVar();
    If(k.greaterThan(0), () => {
      const s = vec4(0).toVar();
      for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) { const v = image.load(p.add(ivec2(x, y))).toVar(), w = smoothstep(1, 2.5, v.a); s.addAssign(vec4(v.rgb.mul(w), w)); }
      c.rgb.assign(mix(c.rgb, s.rgb.div(s.a.max(1e-3)), k));
    });
    return vec4(c.rgb, 1);
  })();
  /** À appeler à chaque image : ramène la lentille à la taille de l'écran. */
  const maj = (camera, taille) => { u.taille.value.copy(taille); u.echelle.value = camera.projectionMatrix.elements[5] * taille.y / 2; };
  return { noeud, lisser, u, maj };
}

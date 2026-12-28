// ─────────────────────────────────────────────────────────────────────────────
// Défocalisation : le panorama net convolué UNE FOIS par la pupille d'un téléobjectif.
//
// Convolution exacte en radiance (HDR) par une calotte sphérique : un point brillant
// devient un disque, au bord un peu plus lumineux (aberration sphérique), rétréci en
// œil de chat loin de l'axe principal, à peine frangé de couleur.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, Continue, uv, uniform, vec2, vec3, vec4, float, int, ivec2, screenCoordinate, max, min, select, smoothstep, dot, normalize, sqrt, sin, cos, acos, asin, atan, ceil, length, cross,
  screenUV, cameraProjectionMatrix, cameraWorldMatrix, backgroundRotation, mix,
} from 'three/tsl';
import { LARGEUR, AXE_X, AXE_Z, PARAPET } from './lointain-outils.js';
import { prolongement } from './lointain-parapet.js';

const LIGNE_EAU = 10.24 / 120; // tangente de l'angle sous lequel on voit le pied de la berge d'en face

export function reglagesFlou() {
  return {
    rayon: uniform(1.2 * Math.PI / 180),                      // rayon angulaire du disque
    lisere: uniform(0.16),                                    // surcroît de lumière au bord du disque
    chat: uniform(0.5),                                       // écrasement maximal des disques en bord de champ
    frange: uniform(0.006),                                   // écart relatif de rayon entre rouge/bleu et vert
    axe: uniform(new THREE.Vector3(-0.765, -0.1, -0.62).normalize()), // axe optique de la vue principale (monde)
  };
}

/** Profil d'un disque de flou selon la distance réduite au centre ; douceur = demi-largeur du bord. */
export const profilDisque = (rho, lisere, douceur) => {
  const bord = smoothstep(float(1).add(douceur), float(1).sub(douceur), rho);
  return bord.mul(smoothstep(0.62, 0.93, rho).mul(lisere).add(1).sub(smoothstep(0, 0.6, rho).oneMinus().mul(lisere.mul(0.18))));
};
/** Écrasement en œil de chat : distance réduite vue par deux bords de pupille décalés. */
export const rhoChat = (o, radial, k) => max(length(o.add(radial.mul(k.mul(0.5)))), length(o.sub(radial.mul(k.mul(0.5)))));

/** Demi-largeur du bord d'un disque, en fraction de son rayon : d'un côté à l'autre, un peu plus d'un texel du panorama. */
const DOUCEUR = 0.045;

/**
 * Œil de chat : loin de l'axe optique, le barillet de l'objectif rogne la pupille.
 * @param {Node<float>} part  part du rognage maximal : 0 au centre du champ, 1 dans les coins
 * @returns {Node<vec4>} direction radiale (est, nord), écrasement, 1 / part de surface restante
 */
export const oeilDeChat = (est, nord, axe, part, r) => {
  const v = vec2(dot(axe, est), dot(axe, nord)), radial = v.div(max(length(v), 1e-4)), k = part.mul(r.chat).toVar();
  const aire = acos(k.mul(0.5)).mul(2).sub(k.mul(0.5).mul(sqrt(float(4).sub(k.mul(k))))).div(Math.PI);
  return vec4(radial, k, float(1).div(aire.mul(r.lisere.mul(0.376).add(1)))); // le liseré ajoute 0,376 fois sa force à la moyenne du disque
};

export function defocaliser(net, r) {
  const H = LARGEUR / 2, dLat = Math.PI / H;
  return Fn(() => {
    const px = ivec2(screenCoordinate.xy).toVar(), lat = uv().y.sub(0.5).mul(Math.PI).toVar(), lon = uv().x.sub(0.5).mul(2 * Math.PI), sl = sin(lat).toVar(), cl = cos(lat).toVar();
    const d = vec3(cl.mul(cos(lon)), sl, cl.mul(sin(lon))).toVar();
    // repère tangent (est, nord) ; l'œil de chat, peint une fois pour toutes, est celui de la vue principale : ailleurs, les disques restent ronds
    const est = vec3(sin(lon).negate(), 0, cos(lon)), nord = cross(est, d).negate(), ecart = acos(dot(d, r.axe).clamp(-1, 1));
    const oc = oeilDeChat(est, nord, r.axe, smoothstep(0.05, 0.30, ecart).mul(smoothstep(0.80, 0.52, ecart)), r).toVar(), radial = oc.xy, k = oc.z;
    const R = r.rayon.mul(r.frange.add(1)).toVar(), cR = cos(R).toVar(), nr = int(ceil(R.div(dLat))).toVar();
    const somme = vec4(0).toVar(), poids = vec4(1e-6).toVar();
    Loop({ start: nr.negate(), end: nr, type: 'int', condition: '<=' }, ({ i: j }) => {
      const y = px.y.add(j).toVar();
      If(y.lessThan(0).or(y.greaterThanEqual(H)), () => { Continue(); });
      const la = lat.add(float(j).mul(dLat)).toVar(), sa = sin(la).toVar(), ca = cos(la).toVar();
      const cd = cR.sub(sl.mul(sa)).div(max(cl.mul(ca), 1e-5)).toVar();
      If(cd.greaterThanEqual(1), () => { Continue(); });
      const demi = acos(cd.clamp(-1, 1)).mul(LARGEUR / (2 * Math.PI)).toVar(), n = int(min(ceil(demi), 48)).toVar(), pas = max(demi.div(48), 1).toVar(), ech = sqrt(cl.mul(ca)).mul(2 * Math.PI / LARGEUR).toVar();
      Loop({ start: n.negate(), end: n, type: 'int', name: 'k', condition: '<=' }, ({ k: i }) => {
        const dx = float(i).mul(pas).round().toVar(), o = vec2(dx.mul(ech), float(j).mul(dLat)).div(r.rayon).toVar(), rho = rhoChat(o, radial, k).toVar();
        const wv = profilDisque(rho, r.lisere, DOUCEUR), wrb = profilDisque(rho.mul(r.frange.add(1)), r.lisere, DOUCEUR);
        const w = vec4(wrb, wv, wrb, wv).mul(ca).toVar();
        somme.addAssign(net.load(ivec2(px.x.add(int(dx)).add(LARGEUR).mod(LARGEUR), y)).mul(w)); poids.addAssign(w);
      });
    });
    return somme.div(poids);
  })();
}

/**
 * Nœud d'arrière-plan : lecture bicubique (quatre prises) du panorama défocalisé. Sur le
 * fleuve (alpha), la lecture dérive avec de longues ondes : les reflets s'étirent, se
 * séparent et se rejoignent sans rien recalculer. Leur taille reste supérieure à celle du
 * disque de flou, sinon l'eau paraîtrait nette.
 */
export function noeudFond({ flou, reglages, temps, B, ecl, vie, luminosite, appareil, centre }) {
  const T = new THREE.Vector2(LARGEUR, LARGEUR / 2);
  const lire = Fn(([q]) => { // B-spline cubique
    const p = q.mul(vec2(T.x, T.y)).sub(0.5), i = p.floor().toVar(), f = p.sub(i).toVar(), g = f.oneMinus();
    const w0 = g.mul(g).mul(g).div(6), w1 = f.mul(f).mul(f.mul(3).sub(6)).add(4).div(6), w3 = f.mul(f).mul(f).div(6), w2 = float(1).sub(w0).sub(w1).sub(w3);
    const g0 = w0.add(w1).toVar(), g1 = w2.add(w3).toVar(), a = i.sub(0.5).add(w1.div(g0)).div(vec2(T.x, T.y)).toVar(), b = i.add(1.5).add(w3.div(g1)).div(vec2(T.x, T.y)).toVar();
    const s = (x, y) => flou.sample(vec2(x, y)).level(0);
    return s(a.x, a.y).mul(g0.x).add(s(b.x, a.y).mul(g1.x)).mul(g0.y).add(s(a.x, b.y).mul(g0.x).add(s(b.x, b.y).mul(g1.x)).mul(g1.y));
  });
  const pierre = prolongement({ B, ecl, rayon: reglages.rayon });
  return Fn(() => {
    // direction du pixel d'après `centre` et non d'après la projection, qui bouge pendant les poses du mode photo
    const e = screenUV.mul(vec2(2, -2)).add(vec2(-1, 1)), rayon = normalize(vec3(e.add(centre).div(vec2(cameraProjectionMatrix.element(0).x, cameraProjectionMatrix.element(1).y)), -1)).transformDirection(cameraWorldMatrix).toVar();
    const d = rayon.transformDirection(backgroundRotation).toVar();
    const q = vec2(atan(d.z, d.x).mul(1 / (2 * Math.PI)).add(0.5), asin(d.y.clamp(-1, 1)).mul(1 / Math.PI).add(0.5)).toVar();
    const x = dot(d, vec3(...AXE_X)).toVar(), z = dot(d, vec3(...AXE_Z)).toVar(), bas = d.y.negate().toVar();
    // le parapet sépare deux mondes : sous l'horizon, un rayon qui passe d'un côté n'atteint jamais l'autre. Le long du mur, la lecture
    // s'écarte donc de la frontière, où le panorama, flouté sans lui, mêle l'eau et le quai. Au point de fuite, où le mur devient plus fin que le flou, ils se mêlent vraiment
    If(bas.greaterThan(reglages.rayon), () => {
      const passage = dot(appareil, vec3(...AXE_Z)).mul(0.1).sub(PARAPET.axe).add(z.mul(appareil.y.mul(0.1)).div(bas)), cote = select(passage.greaterThan(0), float(1), float(-1)).toVar();
      const ecart = atan(z.mul(cote), x.abs()).toVar(), loin = ecart.max(ecart.max(0).mul(0.5).add(reglages.rayon));
      q.x.addAssign(loin.sub(ecart).mul(smoothstep(1, 2.4, bas.div(reglages.rayon))).mul(cote).mul(select(x.greaterThan(0), float(1), float(-1))).div(2 * Math.PI));
    });
    // angle sous l'horizon, puis sous la ligne d'eau d'en face
    const eau = smoothstep(0.05, 0.17, bas).mul(smoothstep(0.015, 0.15, bas.sub(z.max(0).mul(LIGNE_EAU)))).mul(smoothstep(0.7, 1, flou.sample(q).level(0).a)).mul(vie).toVar(), eclat = float(1).toVar();
    If(eau.greaterThan(0.003), () => { // la déformation croît lentement depuis la rive : jamais de repli, donc jamais d'arête
      const p = vec2(x, z).mul(float(10).div(bas)).toVar(); // point du plan d'eau
      const a = B.lisse(p.mul(vec2(0.040, 0.044)).add(vec2(temps.mul(0.021), temps.mul(-0.075)))).toVar(), b = B.lisse(p.mul(vec2(0.055, 0.038)).add(vec2(temps.mul(-0.052), temps.mul(0.043))).add(31.7)).toVar();
      q.addAssign(vec2(a.y.add(b.y).sub(1).mul(0.0026), a.x.add(b.x).sub(1).mul(0.0040)).mul(eau)); // ±0,9° en largeur, ±0,7° en hauteur
      eclat.addAssign(a.z.add(b.z).sub(1).mul(0.24).mul(eau));
    });
    const P = pierre(appareil, rayon); // la pierre, elle, est à portée de main : sa vraie perspective
    return vec4(mix(lire(q).rgb.mul(eclat).mul(luminosite), P.rgb, P.a), 1);
  })();
}

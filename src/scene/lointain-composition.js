// ─────────────────────────────────────────────────────────────────────────────
// Composition du panorama net : ciel, fleuve, sol proche, puis la ville par-dessus.
// ─────────────────────────────────────────────────────────────────────────────
import { Fn, If, uv, vec2, vec3, vec4, float, ivec2, screenCoordinate, abs, exp, mix, normalize, select } from 'three/tsl';
import { LARGEUR, DECALAGE, uvPanorama, directionPanorama } from './lointain-outils.js';
import { fleuve } from './lointain-eau.js';
import { solDuQuai } from './lointain-sol.js';

const LAT = Math.PI / 4; // la ville n'est peinte qu'à moins de 45° de l'horizon

/**
 * @param {object} c { B, ciel, terre (panorama de la ville, prémultiplié), ombre, ecl, eau }
 * @returns {Node<vec4>} radiance ; alpha = part d'eau visible (sert à animer l'arrière-plan)
 */
export function composition(c) {
  const { ciel, terre, ecl } = c;
  const lireVille = d => { const q = uvPanorama(d, -LAT, LAT); return terre.sample(q).level(0).mul(select(abs(q.y.sub(0.5)).lessThan(0.499), float(1), float(0))); };
  const eau = fleuve({ ...c, lireVille }), sol = solDuQuai(c);
  return Fn(() => {
    const px = ivec2(screenCoordinate.xy), q = vec2(uv().x.sub(DECALAGE / LARGEUR), uv().y), d = directionPanorama(q, -Math.PI / 2, Math.PI / 2).toVar();
    const L = vec4(ciel(d), 0).toVar();
    If(d.y.lessThan(-0.0006), () => {
      const bas = ciel(normalize(vec3(d.x, 0.02, d.z))), r = vec4(0).toVar();
      If(d.z.greaterThan(0), () => { r.assign(eau(d)); }).Else(() => { r.assign(sol(d)); });
      L.assign(vec4(mix(r.rgb, bas, float(1).sub(exp(r.w.mul(ecl.voile).negate()))), select(d.z.greaterThan(0), float(1), float(0))));
    });
    // même maillage de texels que le panorama de la ville : aucune interpolation
    const x = px.x.add(LARGEUR - DECALAGE).mod(LARGEUR), y = px.y.sub(LARGEUR / 8), dans = y.greaterThanEqual(0).and(y.lessThan(LARGEUR / 4));
    const v = terre.load(ivec2(x, y.clamp(0, LARGEUR / 4 - 1))).mul(select(dans, float(1), float(0)));
    return vec4(L.rgb.mul(v.a.oneMinus()).add(v.rgb), L.a.mul(v.a.oneMinus()));
  })();
}

// ─────────────────────────────────────────────────────────────────────────────
// Les éclats : reflets du soleil, défocalisés en disques, qui scintillent.
//
// Deux familles, toutes deux soumises à la géométrie réelle du reflet :
//  · l'eau — une vaguelette ne renvoie le soleil vers nous que si sa pente s'y prête. La
//    densité suit la loi de Cox et Munk ; soleil dans le dos, elle est nulle et rien n'est semé ;
//  · la rive — vitres, tôles, hublots, feuilles vernies. Eux trouvent presque toujours
//    l'angle, soleil de face comme de dos.
//
// Leur éclat suit une loi de puissance, comme dans une vraie photo : une foule de disques à
// peine visibles, qui donnent au flou sa matière, et de loin en loin un seul qui brille.
//
// Chaque éclat est un quadrilatère posé dans la direction où il se trouve, avec le profil
// exact des disques cuits dans l'arrière-plan. Il est additif et testé en profondeur :
// l'oiseau et la pierre le cachent. Tout le mouvement est calculé par le vertex shader.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import {
  Fn, attribute, varying, uniform, vec2, vec3, vec4, float, uint, abs, mix, select, smoothstep, cross, dot, length, normalize, pow, sin, acos, atan, floor, fract,
  cameraProjectionMatrix, cameraViewMatrix, cameraWorldMatrix,
} from 'three/tsl';
import { AXE_X, AXE_Z, OEIL, EAU, alea, alea4 } from './lointain-outils.js';
import { profilDisque, rhoChat, oeilDeChat } from './lointain-flou.js';
import { laisseVoir } from './lointain-parapet.js';

const NB_EAU = 420, NB_RIVE = 520;
const BORD_MAX = 0.24, MARGE = 1 + BORD_MAX; // le quadrilatère déborde du disque de la largeur de son bord
const HEROS = -5.5; // là où, sur la rive, se détache la tête de l'oiseau dans la vue principale (x)

/**
 * Ce qui brille sur les rives. `part` : proportion de surfaces assez lisses ; `eclat` et `plafond` : radiance des disques
 * les plus courants et des plus vifs ; `bord` : douceur du contour, en part du rayon (une vitre plane renvoie le soleil entier, qui a sa
 * propre taille ; un chrome bombé n'en renvoie qu'un point) ; `souffle` : ampleur du scintillement ; `rythme` (Hz).
 */
const GENRES = {
  verre: { part: 0.45, eclat: 0.060, plafond: 2.4, bord: 0.08, souffle: 0.3, rythme: [0.12, 0.42] },
  facade: { part: 0.30, eclat: 0.050, plafond: 1.5, bord: 0.22, souffle: 0.3, rythme: [0.12, 0.42] },
  bateau: { part: 0.70, eclat: 0.060, plafond: 1.6, bord: 0.12, souffle: 0.9, rythme: [0.25, 0.75] },
  passant: { part: 1, eclat: 0.150, plafond: 2.4, bord: 0.08, souffle: 0.85, rythme: [0.5, 1.3] },
  feuille: { part: 1, eclat: 0.017, plafond: 0.80, bord: 0.16, souffle: 1, rythme: [0.4, 1.4] },
};
const PUISSANCE = 0.85; // exposant de la loi
// le soleil rasant, après le verre, le vernis ou le chrome ; de loin en loin une laque rouge, un cuivre, une feuille mouillée
const TEINTES = [[1.03, 0.98, 0.80], [1.06, 0.97, 0.72], [1.10, 0.93, 0.58], [1.14, 0.86, 0.42], [1.20, 0.62, 0.30], [0.86, 1.04, 0.52]], RARETE = [0.30, 0.55, 0.78, 0.90, 0.96, 1];

const fresnel = c => 0.02 + 0.98 * Math.pow(1 - Math.max(c, 0), 5);
const cloche = (x, centre, largeur) => Math.exp(-(((x - centre) / largeur) ** 2));

/** Éclairement renvoyé par la mer de pentes : facteur de Cox et Munk, sans l'éclairement du soleil. */
function scintillement(V, S, variance) {
  const h = V.clone().add(S).normalize(), ny = Math.max(h.y, 0.05), t2 = 1 / (ny * ny) - 1;
  return fresnel(h.dot(V)) * Math.exp(-t2 / variance) / (Math.PI * variance) / (4 * ny ** 4 * Math.max(V.y, 0.03));
}

export class Eclats {
  constructor({ flou, temps, luminosite, appareil, centre }) {
    const n = NB_EAU + NB_RIVE, tampon = k => new THREE.InstancedBufferAttribute(new Float32Array(n * k), k);
    this.portee = uniform(100);
    this.lieu = tampon(4);    // position (ville, m) ; 1 sur la rive, 0 sur l'eau
    this.lumiere = tampon(4); // radiance du disque ; graine
    this.vie = tampon(4);     // cadence (Hz), étendue x, étendue z ou souffle, vitesse (m/s)
    this.bord = tampon(1);
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]);
    g.setAttribute('aLieu', this.lieu); g.setAttribute('aLumiere', this.lumiere); g.setAttribute('aVie', this.vie); g.setAttribute('aBord', this.bord);
    g.instanceCount = 0;

    const m = new THREE.NodeMaterial(); m.name = 'Éclats';
    m.transparent = true; m.depthWrite = false; m.side = THREE.DoubleSide;
    m.blending = THREE.CustomBlending; m.blendSrc = m.blendDst = m.blendDstAlpha = THREE.OneFactor; m.blendSrcAlpha = THREE.ZeroFactor;
    const vCoin = varying(vec2(0), 'vEclatCoin'), vLum = varying(vec3(0), 'vEclatLum'), vChat = varying(vec3(0), 'vEclatChat'), vBord = varying(attribute('aBord', 'float'), 'vEclatBord');
    const vDir = varying(vec3(0), 'vEclatDir'), repere = d => { const est = normalize(vec3(d.z.negate(), 0, d.x)).toVar(); return [est, cross(est, d).negate().toVar()]; }; // plan tangent (est, nord), le même que celui de la défocalisation
    m.vertexNode = Fn(() => {
      const L = attribute('aLieu', 'vec4'), E = attribute('aLumiere', 'vec4'), W = attribute('aVie', 'vec4'), coin = attribute('position', 'vec3').xy.mul(MARGE).toVar();
      const eau = L.w.lessThan(0.5), phase = temps.mul(W.x).add(E.w.mul(0.6180339)).toVar(), cycle = floor(phase).toVar(), f = phase.sub(cycle).toVar();
      const h = alea4(uint(E.w), uint(cycle), uint(3), uint(11)).toVar(), h1 = alea4(uint(E.w), uint(cycle.add(1)), uint(3), uint(11)).toVar();
      // l'eau : un éclair bref, ailleurs à chaque fois. La rive : une lueur continue qui respire
      const eclair = pow(sin(f.mul(Math.PI)), h.w.mul(6).add(1.5)).mul(h.z.mul(h.z).mul(2.4).add(0.2)), lueur = mix(h.z, h1.z, smoothstep(0, 1, f));
      const force = select(eau, eclair, mix(float(1), lueur.mul(lueur).mul(3), W.z)).toVar();
      const P = L.xyz.add(vec3(select(eau, h.x.sub(0.5).mul(W.y), float(0)), 0, select(eau, h.y.sub(0.5).mul(W.z), float(0)))).toVar();
      const x = P.x.add(temps.mul(W.w)).toVar(); // les voitures qui passent rebouclent hors champ
      const boucle = W.y.mul(2).max(1), xb = fract(x.div(boucle).add(0.5)).sub(0.5).mul(boucle);
      const roule = abs(W.w).greaterThan(0.01); P.x.assign(select(roule, xb, P.x));
      force.mulAssign(select(roule, smoothstep(4, 16, abs(xb.sub(HEROS))), float(1))); // elles s'éteignent derrière la tête de l'oiseau
      const dv = normalize(P.sub(vec3(...OEIL))), d = vec3(...AXE_X).mul(dv.x).add(vec3(...AXE_Z).mul(dv.z)).add(vec3(0, dv.y, 0)).toVar();
      const [est, nord] = repere(d);
      // l'œil de chat suit l'appareil : disques ronds au centre de l'image, rognés vers les coins
      const demi = vec2(1).div(vec2(cameraProjectionMatrix.element(0).x, cameraProjectionMatrix.element(1).y)).toVar(); // tangentes des demi-champs
      const axe = vec3(centre.mul(demi), -1).transformDirection(cameraWorldMatrix).toVar(), ecart = acos(dot(d, axe).clamp(-1, 1)).div(atan(length(demi)));
      const oc = oeilDeChat(est, nord, axe, smoothstep(0.18, 1.08, ecart), flou);
      vCoin.assign(coin); vDir.assign(d); vChat.assign(vec3(oc.xy, oc.z)); vLum.assign(E.rgb.mul(force).mul(oc.w));
      const p = d.add(est.mul(coin.x.mul(flou.rayon))).add(nord.mul(coin.y.mul(flou.rayon)));
      const v = cameraViewMatrix.mul(vec4(p, 0)).xyz.mul(this.portee).toVar(), clip = cameraProjectionMatrix.mul(vec4(v, 1)).toVar();
      clip.xy.addAssign(centre.sub(cameraProjectionMatrix.element(2).xy).mul(v.z)); // même centre de vue que l'arrière-plan
      return select(force.mul(E.g).lessThan(1e-4), vec4(0, 0, -1, 1), clip); // éteint : rien à dessiner
    })();
    m.fragmentNode = Fn(() => {
      const rho = rhoChat(vCoin, vChat.xy, vChat.z).toVar(), v = profilDisque(rho, flou.lisere, vBord), rb = profilDisque(rho.mul(flou.frange.add(1)), flou.lisere, vBord);
      const d = normalize(vDir).toVar(), [est, nord] = repere(d);
      return vec4(vLum.mul(vec3(rb, v, rb)).mul(luminosite).mul(laisseVoir(appareil, d, est.mul(vCoin.x).add(nord.mul(vCoin.y)).mul(flou.rayon))), 0);
    })();
    this.objet = new THREE.Mesh(g, m); this.objet.name = 'Éclats'; this.objet.frustumCulled = false; this.objet.renderOrder = -1; this.objet.visible = false;
  }

  /**
   * Répartit les éclats pour un soleil donné.
   * @param {object} o
   * @param {{x, y, z, genre}[]} o.sources  points brillants possibles de la rive ; genre : une clé de GENRES
   * @param {(x, y, z)=>boolean} o.auSoleil  faux à l'ombre des immeubles
   * @param {number} o.variance  des pentes de l'eau   @param {number} o.rayon  du disque (radians)
   */
  semer({ S, Esoleil, sources, auSoleil, variance, rayon, graine = 7 }) {
    const r = alea(graine), omega = Math.PI * rayon * rayon, V = new THREE.Vector3(), { lieu, lumiere, vie, bord } = this; let n = 0;
    const poser = ({ x, y, z }, rive, L, { cadence, ex = 0, ez = 0, vitesse = 0, doux }) => {
      const i = n++, u = r(), or = TEINTES[rive ? RARETE.findIndex(p => u < p) : 0];
      lieu.setXYZW(i, x, y, z, rive); lumiere.setXYZW(i, ...Esoleil.map((e, c) => L * e * or[c]), 1 + Math.floor(r() * 60000)); vie.setXYZW(i, cadence, ex, ez, vitesse); bord.setX(i, Math.min(doux, BORD_MAX));
    };

    // ── l'eau : tirage proportionnel au flux de chaque dalle ──
    const dalles = []; let total = 0;
    for (let z = 4; z < 119; z += 3) for (let x = -230; x < 230; x += 5) {
      V.set(x, EAU - OEIL.y, z); const dist = V.length(); V.divideScalar(-dist);
      const L = scintillement(V, S, variance); if (L < 0.004 || !auSoleil(x, EAU, z)) continue;
      const flux = L * 15 * V.y / (dist * dist); dalles.push([x, z, flux]); total += flux; // luminance × angle solide
    }
    if (total > omega * 0.02) {
      const nb = Math.min(NB_EAU, Math.ceil(total / omega * 3)); let cumul = 0, k = 0, u = r() / nb;
      for (let i = 0; i < nb; i++, u += 1 / nb) {
        while (cumul + dalles[k][2] / total < u && k < dalles.length - 1) cumul += dalles[k++][2] / total;
        const [x, z] = dalles[k];
        poser({ x: x + (r() - 0.5) * 5, y: EAU, z: z + (r() - 0.5) * 3 }, 0, Math.min(total / nb / omega * 1.2, 1.1), { cadence: 0.9 + r() * 2.2, ex: 6, ez: 5, doux: 0.06 });
      }
    }

    // ── la rive : inclinaison que doit avoir la surface pour nous renvoyer le soleil ──
    for (const s of sources) {
      if (n >= NB_EAU + NB_RIVE) break;
      const { part, eclat, plafond: plus, bord: doux, souffle, rythme: [f0, f1] } = GENRES[s.genre], roule = s.genre === 'passant';
      if (!auSoleil(s.x, s.y, s.z) || (roule && S.z > 0)) continue; // à contre-jour, les voitures d'en face roulent à l'ombre
      V.set(-s.x, OEIL.y - s.y, -s.z).normalize();
      const h = V.clone().add(S), l = h.length(); if (l < 0.05) continue; h.divideScalar(l); if (h.y < -0.05) continue;
      const pente = Math.asin(h.y) * 180 / Math.PI, apte = s.genre === 'feuille' ? 1 : 0.10 + 0.9 * cloche(pente, 21, 15) + 0.9 * cloche(pente, 82, 14); // vitrages inclinés ; toits et capots
      if (r() > apte * part) continue;
      const plafond = plus * (0.3 + 0.7 * r()), L = plafond * (1 - Math.exp(-eclat * Math.min(fresnel(h.dot(V)) / 0.03, 8) * Math.pow(1 - r(), -PUISSANCE) / plafond)) / Math.max(...Esoleil); // un plafond doux et propre à chacun : pas deux disques vifs pareils
      poser(s, 1, L, { cadence: f0 + (f1 - f0) * r(), ez: souffle, doux: doux * (0.8 + 0.4 * r()), ...(roule ? { ex: 150, vitesse: (r() < 0.5 ? -1 : 1) * (3 + r() * 4) } : {}) });
    }
    for (const a of [lieu, lumiere, vie, bord]) a.needsUpdate = true;
    this.objet.geometry.instanceCount = n; this.objet.visible = n > 0; this.nb = n;
  }
}

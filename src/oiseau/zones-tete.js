// ─────────────────────────────────────────────────────────────────────────────
// Zones de la tête SANS plume de contour : anneau de l'œil, lores et base du bec.
// Le module de la tête (tete.js) doit recouvrir exactement ces zones. Et ce que la peau
// du corps doit au bec : les jours à y ouvrir, la part que la mandibule entraîne.
// ─────────────────────────────────────────────────────────────────────────────
import { P, MM, TETE } from './anatomie.js';
import { versBec, partMandibule } from './bec.js';

const OEIL = (() => { const [x, y] = P(...TETE.oeil.centre); return [x, y, TETE.oeil.z * MM]; })();
const contour = pts => pts.map(q => P(...q));
// Peau nue de la base du bec, vue de profil : arrière de la cire, commissure, puis bord de la mandibule
const BEC = contour([[592, 62], [575.6, 86.7], [571.7, 89.1], [568.5, 91.5], [565.6, 90.3], [563, 88.9], [560.2, 86.9], [557.3, 86.1], [555.6, 87.4], [555.5, 90.4], [557.6, 93.4], [561.7, 97.1], [565.5, 101.4], [569.9, 106], [574, 110], [579, 114.6], [630, 160]]);
// Lores et strie : de la cire à l'anneau de l'œil, les plumules tiennent lieu de plumes de contour. Le bord du haut passe au-dessus de la ligne
// où le plumage se partage devant l'œil : une plume née là pointerait droit sur lui, et couvrirait l'anneau en se gonflant.
const LORES = contour([[572.8, 87.9], [567.5, 85.3], [562.3, 81.7], [559.8, 77.4], [556, 74], [552, 71.6], [548.3, 70.4], [546.4, 79.2], [548.1, 81.4], [551.5, 84.5], [554, 87.2], [554.7, 89.9], [557.6, 92], [568.5, 92.5], [573, 90]]);

function dansPolygone(x, y, poly) {
  let dedans = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j], b = poly[i];
    if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) dedans = !dedans;
  }
  return dedans;
}

function anneauOeil(p) {
  const d = Math.hypot(p[0] - OEIL[0], p[1] - OEIL[1], Math.abs(p[2]) - OEIL[2]);
  if (d > 0.068) return false;
  // devant, les plumes de contour viendraient couvrir l'anneau : elles laissent la place aux plumules ; derrière et en bas elles sortent de dessous son dernier pli, un peu plus loin vers le haut, où les petites plumes de la paupière pendent sur un creux
  const c = (p[0] - OEIL[0]) / d, s = (p[1] - OEIL[1]) / d;
  return d < 0.0535 + 0.014 * Math.max(0, 0.88 * c + (s > 0 ? 0.35 : -0.22) * s) - 0.0055 * Math.max(0, -c) * (s > 0 ? Math.max(0, 1 - 2.5 * s) : 1);
}

/** Vrai si aucun follicule ne doit pousser au point p de la peau (repère du modèle). */
export const zoneNue = p => (p[0] > 0.64 && (dansPolygone(p[0], p[1], BEC) || dansPolygone(p[0], p[1], LORES))) || anneauOeil(p);

/** Part du point p de la peau (repère du modèle) entraînée par la mandibule : quand le bec s'ouvre, le menton et ses plumes descendent avec elle. */
export const suitMandibule = p => (p[0] > 0.55 && p[1] > 2.1 ? partMandibule(...versBec(...p)) : 0);

/** Peau du corps ajourée : les triangles pris tout entiers sous l'œil ou la base du bec disparaissent, sinon ils bouchent la gueule quand le bec s'ouvre. */
export function ajourer(positions, index) {
  const nue = new Uint8Array(positions.length / 3), garde = [];
  for (let i = 0; i < nue.length; i++) { const p = [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]]; nue[i] = (p[0] > 0.68 && dansPolygone(p[0], p[1], BEC)) || anneauOeil(p); }
  for (let k = 0; k < index.length; k += 3) if (!(nue[index[k]] && nue[index[k + 1]] && nue[index[k + 2]])) garde.push(index[k], index[k + 1], index[k + 2]);
  return new Uint32Array(garde);
}

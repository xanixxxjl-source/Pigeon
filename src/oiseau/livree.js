// ─────────────────────────────────────────────────────────────────────────────
// Livrée « bleu barré » : couleurs, motifs et iridescence, plume par plume.
// Les couleurs sont données en sRVB (hexadécimal) et converties en linéaire.
// ─────────────────────────────────────────────────────────────────────────────
import { clamp, lerp, lissage } from './surface.js';
import { neckProfile } from '../plumes/iridescence-lut.js';

const s2l = v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
export const lin = hex => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255].map(v => s2l(v / 255));
export const melanger = (a, b, t) => a.map((v, i) => lerp(v, b[i], t));
export const echelle = (a, k) => a.map(v => v * k);

export const TEINTES = {
  tete: lin(0x5a6168), calotte: lin(0x5f676f), gorge: lin(0x5a5f65),
  cou: lin(0x2b2f31), couBas: lin(0x3e3b44), jabot: lin(0x74787f), poitrine: lin(0x868b93), ventre: lin(0x91969d),
  dos: lin(0x8b939d), croupion: lin(0xd8dadd), sousCaudales: lin(0x757a80), cuisse: lin(0x888c92),
  aile: lin(0x6b747e), aileClaire: lin(0x7b848e), queue: lin(0x656b73), queueBout: lin(0x4d4f52), scapulaire: lin(0x707983),
};
// Primaires, de la plus interne (P1) à la plus externe (P10) : le vexille visible s'assombrit de l'une à l'autre
const PRIMAIRES = [0x707b88, 0x6a7582, 0x646f7c, 0x5f6976, 0x5a6470, 0x555f6b, 0x515b66, 0x4e5762, 0x4b545f, 0x49525c].map(lin), PRIMAIRE_BOUT = lin(0x2e3238);
const T = TEINTES;

// Fond de couleur le long du corps (indice de section) : [i, dos, flanc, ventre]
const FOND = [
  [0, T.tete, T.tete, T.gorge],
  [4, T.calotte, T.tete, T.gorge],
  [4.8, T.calotte, T.tete, melanger(T.gorge, T.cou, 0.08)],
  [6.2, T.calotte, T.tete, melanger(T.gorge, T.cou, 0.42)],
  [7.6, melanger(T.tete, T.cou, 0.10), melanger(T.tete, T.cou, 0.16), melanger(T.gorge, T.cou, 0.80)],
  [9.0, melanger(T.tete, T.cou, 0.42), melanger(T.tete, T.cou, 0.55), melanger(T.gorge, T.cou, 0.92)],
  [10.4, melanger(T.tete, T.cou, 0.75), melanger(T.tete, T.cou, 0.85), T.cou],
  [11.6, T.cou, T.cou, T.cou],
  [14.4, T.cou, T.cou, T.cou],
  [16.7, T.couBas, T.couBas, T.couBas],
  [18.0, melanger(T.couBas, T.dos, 0.35), melanger(T.couBas, T.jabot, 0.62), melanger(T.couBas, T.jabot, 0.72)],
  [19.4, melanger(T.couBas, T.dos, 0.90), T.poitrine, T.jabot],
  [22.0, T.dos, T.poitrine, T.poitrine],
  [25, T.dos, T.ventre, T.poitrine],
  [26.5, T.dos, T.ventre, T.ventre],
  [28, T.croupion, T.ventre, T.ventre],
  [30, T.croupion, T.ventre, T.ventre],
  [31.6, T.queue, T.sousCaudales, T.sousCaudales],
  [35, T.queue, T.queue, T.sousCaudales],
];

export function fond(i, a) {
  let k = 0;
  while (k < FOND.length - 2 && FOND[k + 1][0] < i) k++;
  const A = FOND[k], B = FOND[k + 1], t = lissage(0, 1, clamp((i - A[0]) / (B[0] - A[0])));
  const v = c => (a < 0.5 ? melanger(c[1], c[2], lissage(0, 1, a * 2)) : melanger(c[2], c[3], lissage(0, 1, a * 2 - 1)));
  return melanger(v(A), v(B), t);
}

/** Champ d'iridescence sur le cou : force (0–1) et épaisseur du film (nm). */
export function champIris(i, a) {
  // le collier descend un peu plus bas sur la nuque que sur la gorge, avec une lisière irrégulière
  const j = i - 0.6 * (1 - a);
  const g = a * a; // sous la gorge, le vert commence presque au menton
  const force = lissage(8.6 - 3.6 * g, 11.0 - 4.0 * g, j) * (1 - lissage(17.2, 18.8, j));
  // vert en haut, bascule au pourpre vers les deux tiers du cou (+6 nm : compense la variation au sein d'une plume)
  const c = neckProfile((j - 9.0) / 9.0, { top: 620, bottom: 540, low: 0.9 });
  return { force: force * c.coverage, nm: c.thickness };
}

/** Complète une plume de contour (géométrie de `plumeCorps`) : type, couleur, reflets, dynamique. */
export function habillerCorps(p, r) {
  const { i, a } = p;
  const iris = champIris(i + 0.24 * r.normale(), a);
  let type;
  if (i < 9.3 - 3.6 * a * a + 2.6 * (r() - 0.5)) type = 'tete';
  else if (i < 15.4 + 2.4 * (r() - 0.5)) type = 'cou';
  else if (i < 18.8 + 1.6 * (r() - 0.5)) type = 'collier';
  else type = 'corps';
  const cou = type === 'cou' || type === 'collier';
  const k = 1 + 0.045 * r.normale();
  const c = echelle(fond(i + (i > 15 && i < 20 ? 0.16 * r.normale() : 0), a), k);
  const clair = type === 'corps' ? 1.03 : 1.0;
  p.type = type;
  p.couleur = c;
  p.pointe = echelle(c, clair);
  p.debutPointe = 0.72;
  p.iris = iris.force * (0.9 + 0.2 * r()) * lerp(1, 0.5, lissage(16, 18, i));
  p.epaisseur = Math.min(624, iris.nm * (1 + 0.012 * r.normale()));
  p.rugosite = type === 'tete' ? 0.7 : cou ? 0.55 : 0.66;
  p.gonfleCou = lissage(lerp(5, 4.2, a), lerp(9.5, 8.5, a), i) * (1 - lissage(20, 24, i)); // le jabot se gonfle dès la gorge, la nuque dès l'occiput
  p.gonfleCorps = 0.35 + 0.65 * lissage(17, 23, i);
  p.raideur = type === 'tete' ? 48 : cou ? 30 : 24;
  p.vent = type === 'tete' ? 0.05 : 0.10;
  // cambrure : courbure du corps sous la plume, plus un léger bombé propre au cou, qui s'efface là où les plumes s'élargissent
  p.cambrure = p.largeur / (2 * lerp(0.14, 0.40, lissage(6, 21, i))) + (cou ? lerp(0.20, 0.02, lissage(13, 16.5, i)) : 0.02);
  // sous le collier, les mèches restent lisibles puis se fondent dans la nappe lisse de la poitrine
  const l = type === 'corps' ? lissage(16.5, 19, i) : lissage(15.5, 19, i) * 0.35;
  const h = type === 'corps' ? 1 : lissage(6.5, 11.5, i + 0.5 * r.normale() * (i < 14)); // de la tête au cou, sans marche
  p.ombre = type === 'collier' ? -0.55 : -lerp(0.8, lerp(0.30, 0.84, l), h);
  p.contraste = type === 'collier' ? lerp(2.2, 0.8, lissage(16.8, 18.8, i)) : lerp(0.55, lerp(0.9, 0.62, l), h);
  p.relief = lerp(0.6, lerp(1.0, 0.42, l), h); // sur la poitrine, les barbes se fondent : sans cela leurs chevrons feraient un tissage
  p.voisinage = lerp(0.03, lerp(0.012, 0.08, l), h) + 0.04 * lissage(16.5, 18.5, i) * (1 - lissage(20, 25, i)) // sous le collier, l'ombre des mèches se fond
    + 0.06 * lissage(20, 22.5, i) * (1 - lissage(24.5, 27, i)); // et quand le jabot se gonfle, son bord ne troue pas la poitrine d'ombres noires
  p.visible = cou ? clamp(1 - 1.4 * p.decouvert, 0.6, 0.86) : type === 'tete' ? 0.62 : 0.66;
  p.transmission = cou ? 0.10 : 0.22;
  p.souffle = lissage(18, 22, i) * (1 - 0.5 * lissage(29, 33, i));
  if (type === 'tete') p.biaisOmbre = 1 + 3.2 * r() * lissage(3, 6, i); // l'ombre du bec s'effiloche d'une plume à l'autre
  p.miroir = r() < 0.5;
  return p;
}

/** Quand le cou se tasse, le collier se soulève au-dessus de l'épaule : son ombre, trop nette, y ferait des trous. */
const sousCollier = p => 0.32 * lissage(-0.9, 0.5, p.chaine?.[0] ?? -1);

/** Complète une plume d'aile, de queue ou de cuisse selon sa zone. */
export function habillerZone(p, r) {
  const nappe = p.zone === 'petite' || p.zone === 'moyenne' || p.zone === 'grande' || p.zone === 'scapulaire';
  const k = 1 + clamp((nappe ? 0.037 : 0.045) * r.normale(), -0.10, 0.10), rose = nappe && r() < 0.15 ? 0.10 + 0.32 * r() : 0; // une plume sur sept, plus ancienne, tire sur le brun rosé
  const usure = r() < 0.14 ? 0.4 + 0.6 * r() : 0, user = c => c.map((v, j) => v * (1 + usure * [-0.03, -0.11, -0.20][j])); // et le bout de quelques-unes a bruni au soleil
  const pose = (c, o = {}) => Object.assign(p, { couleur: echelle(c, k), pointe: echelle(c, k), debutPointe: 0.75, ...o });
  const vieillir = c => c.map((v, j) => v * (1 + rose * [0.09, -0.02, -0.10][j]));
  const mm = p.longueur / 0.01; // longueur en millimètres
  switch (p.zone) {
    case 'petite': case 'moyenne': {
      // au bord d'attaque, sous les plumes de la poitrine, la nappe s'assombrit : c'est le pli où l'aile se glisse
      const l = lissage(1, 22, p.bord), pli = 1 - 0.30 * lissage(-6, 6, p.bord) * (1 - lissage(12, 40, p.bord)), c = vieillir(echelle(melanger(fond(p.i, p.a), T.aile, l), pli)), iris = champIris(p.i, p.a);
      pose(c, { iris: iris.force * (1 - l), epaisseur: iris.nm, voisinage: Math.max(sousCollier(p), lerp(0.05, 0.006, lissage(4, 40, p.bord))), pointe: echelle(user(c), k * 1.05), debutPointe: 0.80, frange: 0.5 + 0.5 * usure, rugosite: 0.62, visible: p.vu, raideur: 82, vent: 0.03, gonfleCorps: 0.5, ombre: -0.70, contraste: 0.24, relief: 0.21, rachis: 0.30 });
      break;
    }
    case 'scapulaire': {
      const c = vieillir(melanger(fond(p.i, p.a), T.scapulaire, lissage(18.2, 21, p.i)));
      pose(c, { voisinage: Math.max(sousCollier(p), lerp(0.10, 0.008, lissage(19.2, 22, p.i))), pointe: echelle(user(c), k * 1.05), debutPointe: 0.80, frange: 0.5 + 0.5 * usure, rugosite: 0.62, visible: p.vu, raideur: 67, vent: 0.05, gonfleCorps: 0.45, ombre: -0.70, contraste: 0.25, relief: 0.22, rachis: 0.30 });
      break;
    }
    case 'grande': {
      // la barre court du dos jusqu'au bord de l'aile, où l'alule la recouvre ; elle s'arrête sous les moyennes couvertures : ce qui dépasserait serait gris sur gris
      pose(vieillir(T.aile), { voisinage: 0.006, pointe: echelle(user(vieillir(T.aileClaire)), k * 1.05), debutPointe: 0.7, frange: 0.9 + 0.4 * usure, bande: [Math.max(p.vu - 0.09, p.w < 0.5 ? -3 : 1 - (p.clair + lerp(20, 0, lissage(0.55, 0.95, p.w))) / mm), 1 - p.clair / mm, 0.013, 0.97], rugosite: 0.60, visible: p.vu, raideur: 86, vent: 0.02, gonfleCorps: 0.4, suivi: 0.05, dentelure: 0.006, ombre: -0.70, contraste: 0.25, relief: 0.23, rachis: 0.30 });
      break;
    }
    case 'tertiaire':
      pose(T.aile, { voisinage: 0.006, pointe: echelle(user(T.aileClaire), k * 1.05), debutPointe: 0.85, frange: 0.9 + 0.4 * usure, bande: [0.42, 1 - p.clair / mm, 0.009, 0.97], dentelure: 0.004, rugosite: 0.58, visible: 0.66, gonfleCorps: 0.25, ombre: -0.70, contraste: 0.25, relief: 0.24, raideur: 82, vent: 0.03, suivi: 0.05, transmission: 0.12, rachis: 0.55 });
      break;
    case 'secondaire': { // noires jusqu'au bout, grises à la base ; S1 est le rang 6
      pose(T.aile, { pointe: echelle(T.aile, k * 0.95), frange: 0.5, bande: [1 - (p.rang > 5 ? 26 : 34) / mm, p.rang < 3 ? 1 - [5, 3, 1.2][p.rang] / mm : 1.4, p.rang < 3 ? 0.012 : 0.03, 0.97], dentelure: 0.008, rugosite: 0.60, visible: 0.75, ombre: 0.75, contraste: 0.28, relief: 0.32, raideur: 86, vent: 0.02, suivi: 0.05, transmission: 0.12, rachis: 0.55 });
      break;
    }
    case 'primaire':
      pose(echelle(PRIMAIRES[p.rang], 0.70), { voisinage: 0.008, pointe: echelle(user(PRIMAIRE_BOUT), 0.9 * k), debutPointe: lerp(0.50, 0.32, p.rang / 9), frange: 0.9, rugosite: 0.62, visible: 0.3, ombre: 0.86, contraste: 0.24, relief: 0.32, raideur: 91, vent: 0.02, suivi: 0.15, transmission: 0.10, rachis: 0.6 });
      break;
    case 'alule': case 'couverturePrimaire':
      pose(echelle(T.aile, p.zone === 'alule' ? 0.74 : 0.66), { pointe: echelle(T.aile, 0.60), debutPointe: 0.6, voisinage: 0.02, frange: 0.6, rugosite: 0.6, visible: 0.35, raideur: 82, vent: 0.02, ombre: -0.7, contraste: 0.45, relief: 0.5, transmission: 0.12, rachis: 0.4 });
      break;
    case 'rectrice':
      pose(T.queue, { pointe: echelle(T.queueBout, k), debutPointe: 0.80, frange: 0.3, bande: [1 - 27 / mm, 1 - 1.2 / mm, 0.022, 0.95], dentelure: 0.007, rugosite: 0.56, cambrure: p.creux, visible: 0.45, ombre: 0.7, contraste: 0.5, relief: 0.6, raideur: 30, vent: 0.03, suivi: 0.12, transmission: 0.14, rachis: 0.6, vexilleBlanc: p.rang > 4.5 ? 0.6 : 0 });
      break;
    case 'susCaudale':
      pose(echelle(T.queue, 0.94), { pointe: echelle(T.queue, 0.98), rugosite: 0.64, cambrure: 0.10 + 0.22 * p.w, visible: 0.5, ombre: -0.7, contraste: 0.4, relief: 0.45, rachis: 0.35, raideur: 26, vent: 0.05, gonfleCorps: 0.4 });
      break;
    case 'croupion': { // chaque plume passe de la teinte de celles d'avant à la teinte des suivantes : la tache blanche n'a pas de bord
      const teinte = i => echelle(fond(i, p.a), 1 - 0.10 * lissage(26.5, 28.5, i)); // sans jour entre les barbes, le même blanc serait plus vif
      pose(teinte(p.teinte[0]), { pointe: echelle(teinte(p.teinte[1]), k), debutPointe: 0.5, voisinage: 0.09, rugosite: 0.68, cambrure: p.largeur / 0.5 + 0.02, visible: 0.7, ombre: -0.90, contraste: 0.36, relief: 0.30, raideur: 24, vent: 0.08, gonfleCorps: p.libre, transmission: 0.22, souffle: 1 - 0.5 * lissage(29, 33, p.i) });
      break;
    }
    case 'sousCaudale':
      pose(T.sousCaudales, { voisinage: 0.05, rugosite: 0.64, cambrure: 0.10, visible: 0.5, ombre: 0.7, contraste: 0.7, raideur: 24, vent: 0.06, gonfleCorps: 0.5 * (1 - lissage(0.4, 0.9, p.w ?? 0)) });
      break;
    case 'cuisse':
      pose(T.cuisse, { voisinage: 0.16, rugosite: 0.68, cambrure: 0.14, visible: 0.6, ombre: -0.62, contraste: p.type === 'collier' ? 1.2 : 0.62, raideur: 26, vent: 0.08, gonfleCorps: 0.5 });
      break;
  }
  return p;
}

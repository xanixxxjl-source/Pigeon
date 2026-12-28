// ─────────────────────────────────────────────────────────────────────────────
// Anatomie du pigeon biset (Columba livia) — données mesurées
//
// Repère : X = avant (vers le bec), Y = haut, Z = côté DROIT de l'oiseau.
// Unité  : 1 = 100 mm. Le sol est en y = 0.
//
// Les contours proviennent d'un relevé, point par point, du profil d'un pigeon
// sauvage debout. Les tables gardent les coordonnées (u, v) du relevé (v vers le
// bas) pour rester vérifiables ; P(u, v) les convertit dans le repère du modèle.
// ─────────────────────────────────────────────────────────────────────────────

export const ECHELLE = 0.0044; // 1 unité de relevé = 0,44 mm
export const MM = 0.01; // 1 mm en unités du modèle

/** Convertit un point du relevé en coordonnées sagittales [x, y] du modèle. */
export const P = (u, v) => [(u - 400) * ECHELLE, (633 - v) * ECHELLE];

// Sections du corps, du bec vers la queue.
// Chaque section est un plan défini par un point dorsal (T) et un point ventral (B)
// du contour, une demi-largeur (mm), la position k du plus grand diamètre entre T
// et B (0 = dos, 1 = ventre) et un « carré » q (0 = ellipse).
//   [ Tu,  Tv,   Bu,  Bv,   W,    k,    q ]
export const SECTIONS = [
  [576.5, 93, 571, 104, 2.2, 0.5, 0.0],
  [577.4, 85.5, 567.5, 112.6, 5.4, 0.55, 0.05],
  [575.8, 74.5, 561.5, 115.8, 8.2, 0.56, 0.08],
  [571.6, 62.8, 554.5, 120.2, 10.4, 0.55, 0.12],
  [563, 52.4, 548.2, 126.2, 12.0, 0.54, 0.15],
  [549.5, 45.2, 543.4, 132.4, 12.9, 0.53, 0.16],
  [533.5, 41.9, 540.5, 138.8, 13.4, 0.52, 0.15],
  [517, 42.9, 538.8, 145.8, 13.6, 0.51, 0.13],
  [502, 48, 537.5, 153.6, 13.7, 0.5, 0.11],
  [490, 56.6, 536.7, 162.6, 13.8, 0.5, 0.09],
  [480, 67.6, 536.4, 172.4, 14.0, 0.5, 0.07],
  [472.3, 81.6, 536.7, 182, 14.5, 0.5, 0.05],
  [465.6, 99.6, 537.6, 191.6, 15.5, 0.5, 0.04],
  [459.4, 121, 539, 201.6, 17.0, 0.5, 0.03],
  [452.8, 144, 541, 212.6, 19.0, 0.5, 0.02],
  [444.8, 167, 543.8, 225.4, 21.6, 0.5, 0.02],
  [435, 189.4, 547.4, 241, 24.8, 0.5, 0.02],
  [423.4, 212, 551.9, 260, 28.4, 0.5, 0.03],
  [409.4, 235, 557, 282, 33.4, 0.49, 0.04],
  [393, 257.4, 560.8, 306, 38.4, 0.48, 0.05],
  [373.4, 279.4, 561.6, 331, 42.4, 0.47, 0.06],
  [351.4, 303, 557.6, 355.4, 45.4, 0.46, 0.06],
  [329.4, 329.4, 548.4, 377.4, 47, 0.45, 0.06],
  [309, 356.6, 533, 400, 47.4, 0.45, 0.06],
  [290.6, 382.4, 511, 426, 46.6, 0.45, 0.06],
  [273.4, 405.8, 484, 453.4, 44.6, 0.45, 0.05],
  [257, 426.6, 455, 480.4, 41.4, 0.46, 0.05],
  [242, 444.8, 424, 505, 37, 0.47, 0.05],
  [228.4, 460.6, 388, 522.6, 32.2, 0.48, 0.05],
  [216.4, 474.4, 348, 527.5, 27.8, 0.49, 0.06],
  [206, 486, 308, 528.5, 23.0, 0.5, 0.08],
  [197, 495.6, 271, 531, 20.0, 0.5, 0.1],
  [189.6, 503.6, 238, 535.5, 16.8, 0.5, 0.1],
  [184, 510.6, 212, 537.5, 12.4, 0.5, 0.08],
  [182.6, 517, 196, 534, 5.6, 0.5, 0.0],
];

// L'œil (relevé) : centre du globe, son écart au plan sagittal et son rayon (mm). L'iris et la pupille sont dans oeil.js, le bec dans bec.js.
export const TETE = { oeil: { centre: [535.4, 72.7], z: 11.2, rayonGlobe: 6.6 } };

// La hanche (relevé), et son écart au plan sagittal (mm). Les autres articulations sont dans REPOS (squelette.js).
export const SQUELETTE = { hanche: { point: [372, 440], z: 19 } };

// Aile repliée : contour visible de profil (relevé) et profondeur z (mm).
// Bord supérieur (dorsal) et bord inférieur (ventral), de l'épaule à la pointe.
export const AILE = {
  haut: [
    // u, v, z
    [452, 268, 24],
    [430, 259, 21],
    [404, 263, 18.5],
    [372, 285, 16.5],
    [329, 328, 15],
    [290, 373, 10],
    [253, 413, 8],
    [218, 448, 6.5],
    [186, 482, 6.5],
    [147, 507, 7.5],
    [110, 531, 8.5],
    [78, 570, 9],
  ],
  bas: [
    [503, 318, 41],
    [505, 344, 46],
    [488, 378, 49],
    [464, 413, 50],
    [438, 437, 49.5],
    [404, 462, 47],
    [360, 484, 43],
    [303, 503, 37.5],
    [255, 527, 31.5],
    [214, 546, 26],
    [150, 565, 20],
    [78, 578, 15.5],
  ],
};

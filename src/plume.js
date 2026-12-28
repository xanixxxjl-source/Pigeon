// ─────────────────────────────────────────────────────────────────────────────
// La plume de l'attente : une rémige de biset, qui pousse du calamus vers la pointe.
//
// C'est une jauge : sa longueur est la part déjà faite de l'ouverture. La plume entière
// est peinte une seule fois, hors de l'écran ; on n'en montre ensuite que ce qui a
// poussé, sur le fantôme de ce qui reste à venir.
// ─────────────────────────────────────────────────────────────────────────────
const L = 600, H = 150, LONG = 560, BARBES = 250;          // le dessin, la longueur de la plume (pixels de dessin) et le nombre de barbes par côté
const borne = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x)), mel = (a, b, t) => a + (b - a) * t, lisse = (a, b, x) => (x = borne((x - a) / (b - a)), x * x * (3 - 2 * x));
const hasard = a => () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// ── Forme : s court du calamus (0) à la pointe (1), n s'écarte du rachis ; vexille interne d'un côté (+1), externe de l'autre (-1) ──
const VEXILLE = 0.125, PLEIN = { 1: 58, '-1': 24 };
const ENTAILLES = [[0.335, 1, 5], [0.612, 1, 8], [0.52, -1, 6], [0.9, 1, 4]]; // [racine, côté, écart] : les barbes s'y décrochent, comme sur toute plume qui a servi
const axe = s => [22 + LONG * s, 70 - 30 * Math.sin(2.5 * s) + 26 * s * s];
const point = (s, n) => { const [x, y] = axe(s), d = (-75 * Math.cos(2.5 * s) + 52 * s) / LONG, k = Math.hypot(1, d); return [x - n * d / k, y + n / k]; };
const place = s => borne((s - VEXILLE) / (1 - VEXILLE));
/** Le vexille s'élargit doucement, puis se referme sur une pointe ronde. */
const montee = (s, cote) => (cote > 0 ? 1 - (1 - Math.min(1, place(s) / 0.44)) ** 2.4 : 1 - (1 - Math.min(1, place(s) / 0.3)) ** 2);
const fermeture = (s, cote) => Math.sqrt(1 - (cote > 0 ? Math.max(0, (place(s) - 0.6) / 0.4) ** 2.6 : Math.max(0, (place(s) - 0.7) / 0.3) ** 2.4));
const largeur = (s, cote) => PLEIN[cote] * montee(s, cote) * fermeture(s, cote);
/** Une barbe quitte le rachis en t, et se couche vers la pointe en s'en éloignant. */
function barbe(t, n, cote) {
  const penche = (cote > 0 ? 0.78 * n + 0.0085 * n * n : 1.4 * n + 0.02 * n * n) * (1 + 1.5 * lisse(0.72, 1, t)); let s = t + penche / LONG;
  for (const [ou, c, e] of ENTAILLES) if (c === cote) { const d = t - ou; s += (d < 0 ? -0.3 : 1) * e * Math.exp(-Math.abs(d) * 45) * (n / PLEIN[cote]) ** 1.8 / LONG; }
  return s;
}
const bout = (t, cote) => { let a = 0, b = 60; for (let i = 0; i < 14; i++) { const n = (a + b) / 2, s = barbe(t, n, cote); if (s < 1 && n < largeur(s, cote)) a = n; else b = n; } return a; };

// ── Matière : gris bleuté, la barre noire du biset près du bout, un liseré pâle ──
function teinte(s, n, cote, a) {
  const u = n / PLEIN[cote], c = cote > 0 ? [mel(158, 186, u), mel(169, 194, u), mel(179, 200, u)] : [mel(132, 152, u), mel(144, 163, u), mel(156, 173, u)];
  const barre = lisse(0.655, 0.70, s - 0.05 * u + 0.022 * a) * (1 - lisse(0.845, 0.875, s - 0.03 * u + 0.018 * a)), lisere = 0.5 * (1 - lisse(1, 6, largeur(s, cote) - n)) * lisse(0.86, 0.93, s);
  const jour = (cote > 0 ? 0.78 + 0.24 * lisse(0, 10, n) - 0.07 * lisse(0.6, 1, u) : 0.90 + 0.15 * lisse(0, 1, u)) * (1 + 0.07 * Math.sin(9 * s + 1.1) + 0.06 * a);
  return `rgb(${c.map((x, i) => Math.round(borne(mel(mel(x, [70, 76, 83][i], barre), [214, 219, 222][i], lisere) * jour, 0, 255))).join(' ')})`;
}
const tirage = graine => { const r = hasard(graine); return (a, b) => mel(a, b, r()); };
function peindreLame(g) {
  const entre = tirage(7), pas = (0.998 - VEXILLE) / BARBES;
  // vexilles : chaque barbe est une lame, qui recouvre un peu la suivante ; à la base, elles sont lâches
  for (let i = 0; i < BARBES; i++) for (const cote of [-1, 1]) {
    const t = VEXILLE + pas * i, lame = pas * mel(0.75, 1.6, lisse(VEXILLE, 0.2, t)), a = entre(-1, 1), n = bout(t, cote) - entre(0, 0.9), m = Math.min(n, bout(t + lame, cote)); if (n < 0.2) continue;
    const d = g.createLinearGradient(...point(t, 0), ...point(barbe(t, n, cote), cote * n)); for (let k = 0; k <= 8; k++) d.addColorStop(k / 8, teinte(barbe(t, n * k / 8, cote), n * k / 8, cote, a));
    g.fillStyle = d; g.beginPath();
    for (let k = 0; k <= 12; k++) g.lineTo(...point(barbe(t, n * k / 12, cote), cote * n * k / 12));
    for (let k = 12; k >= 0; k--) g.lineTo(...point(barbe(t, m * k / 12, cote) + lame, cote * m * k / 12));
    g.fill();
  }
  // rachis : ivoire au calamus, de plus en plus fin et sombre vers la pointe
  const demi = s => (s < VEXILLE ? 2.7 * borne(s / 0.05) ** 0.45 : mel(2.7, 0.35, place(s) ** 0.8)), S = Array.from({ length: 101 }, (_, i) => 0.985 * (i / 100) ** 1.7);
  const ruban = (haut, bas, couleur) => { g.fillStyle = couleur; g.beginPath(); for (const s of S) g.lineTo(...point(s, haut * demi(s))); for (const s of [...S].reverse()) g.lineTo(...point(s, bas * demi(s))); g.fill(); };
  const d = g.createLinearGradient(22, 0, 22 + LONG, 0); for (const [k, c] of [[0, '#cfc9bd'], [0.12, '#dfe2e2'], [0.5, '#b9c2c9'], [0.8, '#8e99a3'], [1, '#7d8993']]) d.addColorStop(k, c);
  ruban(0.4, 1.9, 'rgb(24 29 34 / .28)'); ruban(-1, 1, d); ruban(-0.75, -0.1, 'rgb(255 255 255 / .4)');
}
/** Des brins fous à la base du vexille, chacun dans son halo de barbules. */
function peindreDuvet(g, echelle) {
  const entre = tirage(11); g.lineCap = 'round'; g.shadowColor = 'rgb(226 230 233 / .5)'; g.shadowBlur = 5 * echelle;
  for (let i = 0; i < 120; i++) {
    const cote = i & 1 ? 1 : -1, t = entre(0.088, 0.185), long = entre(9, cote > 0 ? 34 : 24) * mel(0.55, 1, lisse(0.08, 0.13, t)), [x, y] = point(t, 4 * cote * borne(1 - (t - 0.088) / 0.1)), [X, Y] = point(t + entre(-3, 24) / LONG, cote * long);
    g.beginPath(); g.moveTo(x, y); g.bezierCurveTo(x + entre(0, 9), y + cote * long * 0.5, X + entre(-9, 9), Y - cote * long * 0.3, X, Y);
    g.lineWidth = entre(0.45, 0.8); g.strokeStyle = `rgb(226 230 233 / ${entre(0.10, 0.28)})`; g.stroke();
  }
}

/** Contour de ce qui a poussé quand la plume atteint f : à toute longueur, elle porte déjà sa pointe. */
function pousse(f) {
  const p = new Path2D(), rive = cote => Array.from({ length: 121 }, (_, i) => { const s = f * (1 - (1 - i / 120) ** 2); return point(s, cote * (2 + Math.max(PLEIN[cote] * montee(s, cote), 3) * fermeture(s + 1 - f, cote))); });
  for (const q of [point(-0.02, 0), ...rive(-1), point(f + 0.004, 0), ...rive(1).reverse()]) p.lineTo(...q); p.closePath(); return p;
}

/** Installe la plume sur un canevas ; `pousser(part)` la fait grandir jusqu'à cette part, de 0 à 1. */
export function creerPlume(toile, { calme = false } = {}) {
  const e = Math.min(4, Math.max(1, (devicePixelRatio || 1) * (toile.clientWidth || L) / L)), g = toile.getContext('2d'); // sa largeur est nulle tant que le cadre de la page est fermé
  const [lame, duvet] = [peindreLame, peindreDuvet].map(peindre => { const c = new OffscreenCanvas(L * e, H * e), h = c.getContext('2d'); h.scale(e, e); peindre(h, e); return c; });
  toile.width = L * e; toile.height = H * e; g.scale(e, e);
  let vise = 0, ici = 0, prec = 0, boucle = 0;
  const poser = (calque, opacite) => { g.globalAlpha = opacite; g.drawImage(calque, 0, 0, L, H); };
  function montrer() {
    g.clearRect(0, 0, L, H); poser(lame, 0.12);
    g.save(); g.clip(pousse(ici)); poser(lame, 1); g.restore(); poser(duvet, mel(0.12, 1, lisse(0.1, 0.24, ici)));
  }
  function avancer(t) {
    const k = calme ? 1 : 1 - Math.exp(-Math.min(t - prec, 100) / 220); prec = t; ici += (vise - ici) * k; if (vise - ici < 0.002) ici = vise;
    montrer(); boucle = ici < vise ? requestAnimationFrame(avancer) : 0;
  }
  montrer();
  return { pousser(part) { vise = Math.max(vise, part); if (!boucle && ici < vise) { prec = performance.now(); boucle = requestAnimationFrame(avancer); } } };
}

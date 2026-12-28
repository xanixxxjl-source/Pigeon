// ─────────────────────────────────────────────────────────────────────────────
// Finesse adaptative : l'image est calculée plus grande que l'écran, puis réduite.
// Plus la carte graphique a de marge, plus elle est calculée finement.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';

const PALIERS = [0.7, 0.85, 1, 1.2, 1.4, 1.6, 1.8, 2];
const VISE = 10.5, LIMITE = 15e6; // ms de carte graphique par image ; pixels calculés au plus
const RESERVE = 0.94;             // on ne monte que si la durée prévue tient dans cette part de VISE
const _t = new THREE.Vector2();

export class Qualite {
  constructor(renderer, chaine) {
    Object.assign(this, { renderer, chaine, temps: [], attente: 0, plafond: Infinity, calme: 0, forcee: null, releves: new Map(), minutee: renderer.hasFeature('timestamp-query') });
    this.rang = 2; this.redimensionner();
  }
  /** Nombre de pixels calculés par pixel d'écran et par axe, borné par la mémoire. */
  #echelle(rang) {
    const { x, y } = this.renderer.getDrawingBufferSize(_t), dpr = this.renderer.getPixelRatio();
    return Math.max(0.5, Math.min(PALIERS[rang] * (dpr > 1 ? 1 / Math.sqrt(dpr) : 1), Math.sqrt(LIMITE / (x * y))));
  }
  #appliquer() { this.chaine.echelle = this.#echelle(this.rang); this.temps.length = 0; this.attente = 12; }
  redimensionner() { this.relancer(); this.#appliquer(); }
  /** Une autre vue, un autre coût : ce qui était trop lent ne l'est peut-être plus. */
  relancer() { this.plafond = Infinity; this.calme = 0; this.releves.clear(); }

  /** Rend une image et attend la durée mesurée par la carte graphique (ms). */
  async mesurer(rendre) {
    const fond = this.renderer.backend, m = this.minutee ? fond.beginTimer() : null; if (!m) return this.#chronometrer(rendre);
    // On additionne la durée de chaque passe. De la première à la dernière, on compterait aussi les attentes, que remplissent le processeur et les autres programmes.
    let debut = 0n, somme = 0n, fin;
    Object.defineProperties(m, { begin: { get: () => null, set: t => { debut = t; } }, finish: { get: () => null, set: t => { if (t > debut) somme += t - debut; } } });
    try { rendre(); } finally { fin = fond.endTimer(m); } // une image manquée ne condamne pas les suivantes
    return (await fin) ? Number(somme) / 1e6 : null;
  }
  /**
   * Sans minuterie (Firefox), la durée se lit à l'horloge : de l'envoi de l'image, ou de la fin de la précédente, à la fin de celle-ci. L'attente de la
   * réponse la gonfle un peu : elle ne fait baisser la finesse que si les images tardent vraiment.
   */
  async #chronometrer(rendre) {
    rendre(); const envoi = performance.now(); await this.renderer.backend.device.queue.onSubmittedWorkDone();
    const fin = performance.now(), ms = fin - Math.max(envoi, this.finie ?? 0); this.finie = fin;
    return this.ecart > 20 ? ms : Math.min(ms, VISE);
  }
  /** Rend une image de la boucle ; ajuste la finesse quand assez de mesures sont là. */
  image(rendre, muet = false) {
    const t0 = performance.now(); this.ecart = t0 - this.derniere; const mesure = this.mesurer(rendre);
    if (muet) return;
    mesure.then(ms => this.#noter(ms ?? 0)); this.derniere = t0;
  }
  /** Choisit la finesse d'après les toutes premières images, avant qu'on les voie. */
  amorcer(ms) { if (ms > 0 && ms < Infinity && this.forcee === null) { this.releves.set(this.rang, ms); this.#choisir(ms); } }

  #noter(ms) {
    if (this.attente > 0) { this.attente--; return; }
    if (!(ms > 0)) return;
    this.temps.push(ms); if (this.temps.length < 24) return;
    const m = this.ms = this.temps.sort((a, b) => a - b)[14]; this.temps.length = 0;
    if (this.forcee !== null) return;
    const avant = this.releves.get(this.rang); if (avant && Math.abs(m - avant) > 0.15 * avant) this.releves.clear(); // on ne regarde plus la même chose
    this.releves.set(this.rang, m);
    if (m > VISE) this.plafond = Math.max(0, this.rang - 1);
    // un ralentissement passager (autre programme, changement de vue) ne condamne pas la finesse : après une vingtaine de secondes calmes, on retente
    else if (this.plafond < PALIERS.length - 1 && ++this.calme > 48) { this.calme = 0; this.plafond++; this.releves.delete(this.plafond); }
    this.#choisir(m);
  }
  /**
   * Va au palier le plus fin dont la durée prévue convient. Une part du coût est fixe (ombres, relief, occlusion), le reste suit le nombre de pixels :
   * deux paliers déjà mesurés donnent cette part ; à défaut, on la suppose de moitié.
   */
  #choisir(m) {
    const { rang } = this, pixels = r => this.#echelle(r) ** 2, ici = pixels(rang), moyen = m / ici; let pente = 0.5 * moyen, proche = Infinity;
    for (const [r, t] of this.releves) { const e = Math.abs(pixels(r) - ici); if (e > 0.05 && e < proche) { proche = e; pente = Math.min(0.9 * moyen, Math.max(0.15 * moyen, (m - t) / (ici - pixels(r)))); } }
    const prevu = r => m + pente * (pixels(r) - ici); let r = rang;
    if (m > VISE) while (r > 0 && prevu(r) > RESERVE * VISE) r--;
    else for (let k = rang + 1; k < PALIERS.length && k <= this.plafond && prevu(k) < RESERVE * VISE; k++) if (pixels(k) > ici) r = k;
    if (r !== rang) { this.rang = r; this.calme = 0; this.#appliquer(); }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// L'oiseau entier : squelette, peau, plumage, tête nue et pattes, réunis sous une
// seule mise à jour. Une pose entre, l'oiseau suit.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import { Squelette, OS } from './squelette.js';
import { construirePlumes, implanter, peau } from './plumes.js';
import { EVENTAIL } from './ailes.js';
import { modelerTete } from './tete.js';
import { modelerPattes } from './pattes.js';
import { creerAtlas } from '../plumes/atlas.js';
import { Plumage } from '../plumes/plumage.js';
import { creerMateriauPlume, reglagesPlumes } from '../plumes/matiere.js';
import { lutIris } from '../plumes/iridescence.js';

/** Va au bout d'une construction par étapes. Avec `souffler`, rend la main au navigateur toutes les 20 ms ; `progres` reçoit la part faite, quand l'étape la donne. */
const derouler = g => { let e; do e = g.next(); while (!e.done); return e.value; };
async function deroulerEnDouceur(g, souffler, progres = () => {}) {
  let e, t0 = performance.now();
  while (!(e = g.next()).done) if (performance.now() - t0 > 20) { if (e.value !== undefined) progres(e.value); await souffler(); t0 = performance.now(); }
  await souffler(); return e.value;
}

const GRANDES = new Set(['primaire', 'secondaire', 'rectrice']), IRISEES = new Set(['tete', 'cou', 'collier', 'corps']);

export class Pigeon {
  /**
   * @param {THREE.WebGPURenderer} renderer
   * @param {{env:THREE.Texture, panorama:THREE.Texture, dirSoleil:THREE.Vector3}} o
   */
  constructor(renderer, { env, panorama, dirSoleil }) {
    this.renderer = renderer; this.env = env; this.panorama = panorama;
    this.groupe = new THREE.Group(); this.groupe.name = 'Pigeon';
    this.squelette = new Squelette();
    this.reglages = reglagesPlumes(); this.reglages.dirSoleil.value.copy(dirSoleil);
    this.temps = 0;
  }
  get pose() { return this.squelette.pose; }

  /** Plumes, dessinées une à une dans l'atlas puis implantées sur la peau. */
  emplumer() { return this.#vetir(construirePlumes()); }
  /** La même chose sans figer la page : `souffler` rend la main au navigateur, `progres` reçoit la part faite. */
  async emplumerEnDouceur(souffler, progres) { return this.#vetir(await deroulerEnDouceur(implanter(), souffler, progres)); }
  #vetir(plumes) {
    const { renderer, squelette, env, reglages } = this, atlas = creerAtlas(renderer), lut = lutIris(), cache = {};
    const plumage = this.plumage = new Plumage(renderer, squelette, plumes, { eventail: EVENTAIL });
    this.groupe.add(peau(squelette, { cou: plumage.u.gonfleCou, corps: plumage.u.gonfleCorps }, (position, aDroite) => plumage.ceder(position, aDroite)), plumage.habiller(type => {
      const grande = GRANDES.has(type), iris = IRISEES.has(type), f = grande ? atlas.grandes : atlas.petites;
      return cache[`${grande}|${iris}`] ||= creerMateriauPlume({ plumage, atlas: f, taille: f.taille, iris, lut, env, reglages });
    }));
    return this;
  }
  /** Yeux, paupières, cire, bec, tarses, doigts et griffes. */
  modelerPartiesNues() { derouler(this.#modeler()); return this; }
  /** Les mêmes sans figer la page. */
  async modelerEnDouceur(souffler, progres) { await deroulerEnDouceur(this.#modeler(), souffler, progres); return this; }
  *#modeler() {
    const { squelette, env, panorama } = this;
    this.tete = yield* modelerTete({ squelette, env, panorama }); yield 0.6;
    this.pattes = yield* modelerPattes(squelette);
    this.groupe.add(this.tete.groupe, this.pattes);
  }

  /** Applique la pose courante. `luminosite` règle la pupille. */
  actualiser(dt, { luminosite = 0.6, regard = null } = {}) {
    this.temps += dt;
    this.squelette.resoudre(); this.squelette.appliquerSuiveurs();
    this.plumage.actualiser(dt, this.temps);
    this.tete?.actualiser(this.pose, dt, this.temps, { luminosite, regard });
  }

  /** Où se trouve maintenant un point donné sur l'oiseau au repos (unités du modèle). */
  suivre(point, os, sortie = new THREE.Vector3()) { return sortie.copy(point).applyMatrix4(this.squelette.matrices[OS[os]]); }
}

// ─────────────────────────────────────────────────────────────────────────────
// Répétition générale : une image est jouée pour rien, afin que tous ses shaders soient
// prêts avant la première. Rien ne se dessine et rien ne fige la page :
//   · les pipelines qui manquent se compilent à côté, plusieurs de front ;
//   · passé `budget` millisecondes, les objets encore à préparer attendent la répétition suivante.
// C'est l'image elle-même, avec ses cibles, ses passes et ses ombres, qui réclame ses
// shaders : on ne risque pas d'en préparer d'autres que les siens.
// ─────────────────────────────────────────────────────────────────────────────
const canal = new MessageChannel(), attentes = []; canal.port1.onmessage = () => attentes.shift()?.();
/** Laisse la page se redessiner. Dans un onglet caché, rien ne se redessine et les minuteries traînent : on enchaîne aussitôt. */
export const souffler = () => new Promise(r => { if (document.hidden) { attentes.push(r); canal.port2.postMessage(0); } else { requestAnimationFrame(() => setTimeout(r)); setTimeout(r, 120); } });

/**
 * @param {THREE.WebGPURenderer} r   @param {()=>void} jouer  rend l'image entière, d'une traite
 * @param {{budget?:number, front?:number, progres?:(part:number)=>void}} allure  relue à chaque tour : on peut presser le pas en route. `front` : pipelines compilés à la fois
 */
export async function repeter(r, jouer, allure = {}) {
  const b = r.backend, traiter = r._renderObjectDirect, enCours = new Set(); // Three passe par là pour chaque objet, ceux des ombres et des passes imbriquées compris
  let demandes = 0, prets = 0, restes = 0, avant = 0, delai = 1, part = 0;
  const compiler = (objet, promesses) => {
    const p = promesses ?? []; b.pipelineUtils.createRenderPipeline(objet, p); if (promesses) return;
    const fini = Promise.all(p).then(() => { enCours.delete(fini); allure.progres?.(part = Math.max(part, ++prets / (demandes + restes))); }); demandes++; enCours.add(fini);
  };
  for (;;) {
    const fin = performance.now() + (allure.budget ?? 12) * delai, dejaDemandes = demandes; let faits = 0; restes = 0;
    r._renderObjectDirect = (...o) => { if (performance.now() > fin) restes++; else { faits++; traiter.apply(r, o); } };
    b.createRenderPipeline = compiler; b.draw = () => {};
    try { r.updateFrame(0); jouer(); } finally { delete r._renderObjectDirect; delete b.createRenderPipeline; delete b.draw; }
    if (!restes && demandes === dejaDemandes) break; // plus rien à demander : l'image est complète
    if (restes && faits <= avant) delai *= 2; avant = faits; // processeur lent : le déjà prêt mangeait tout le délai
    do await souffler(); while (enCours.size >= (allure.front ?? 16));
  }
  await Promise.all(enCours);
}

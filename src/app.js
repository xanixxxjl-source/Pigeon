// ─────────────────────────────────────────────────────────────────────────────
// La page : attente, commandes, regard qui suit le pointeur, voix, pose longue.
// ─────────────────────────────────────────────────────────────────────────────
import { creerPlume } from './plume.js';

const $ = id => document.getElementById(id);
const calme = matchMedia('(prefers-reduced-motion: reduce)').matches;
if (window.self !== window.top) document.documentElement.classList.add('heberge'); // la page qui nous affiche pose son propre bouton en bas à droite

// ── Attente : une rémige pousse à mesure que la page s'ouvre ─────────────────
const plume = creerPlume($('plume'), { calme });
function progres(part, quoi) {
  performance.mark('progres', { detail: [part, quoi] });
  plume.pousser(part); $('plume').setAttribute('aria-valuenow', Math.round(100 * part));
  if (quoi) $('etape').textContent = quoi;
}
/** Le pigeon ne s'animera pas : sa photo, la raison, et de quoi réessayer quand cela peut servir. */
function renoncer(titre, texte, reessayer = true) {
  for (const id of ['image', 'epreuve', 'conseil', 'bande', 'rappel', 'tirage']) $(id).hidden = true;
  $('attente').hidden = false; $('attente').classList.remove('parti'); $('attente').classList.add('apercu');
  document.querySelector('#attente .titre').textContent = titre; $('etape').textContent = texte; $('reessayer').hidden = !reessayer;
}

// ── Démarrage ────────────────────────────────────────────────────────────────
window.__lance = true; // jusqu'ici, c'est index.html qui annonce les pannes
try {
  if (!navigator.gpu) throw Object.assign(new Error('WebGPU absent'), { name: 'WebGPUAbsent' });
  progres(0.01);
  const [{ Tableau, LUMIERES }, { VUES }, { roucouler }] = await Promise.all([import('./tableau.js'), import('./cadrage.js'), import('./vie/roucoulement.js')]);

  // voix : seulement après un geste du visiteur, et tant que l'on voit l'oiseau chanter
  let audio = null, voix = null, entendre = false, promis = false; // promis : on vient d'ouvrir le son, il chante dès qu'il a fini ce qu'il fait
  const taire = () => { voix?.arreter(); voix = null; };

  // chaque geste, et ce qu'il met en mouvement : quand on ne le voit pas, l'appareil recule d'abord
  const GESTES = {
    marcher: ['Marcher', 'pattes'], picorer: ['Picorer', 'oeilD', 'pattes'], chanter: ['Roucouler', 'cou'], ebrouement: ['S’ébrouer', 'cou', 'aileD'], lisser: ['Se lisser', 'oeilD', 'aileD'],
    etirerAilePatte: ['S’étirer', 'aileD', 'queue', 'pattes'], etirerAiles: ['Lever les ailes', 'oeilD', 'aileD', 'queue'], parader: ['Parader', 'oeilD', 'queue', 'pattes'], bailler: ['Bâiller', 'oeilD', 'cou'],
  };
  // le bouton allumé dit ce que fait l'oiseau, de lui-même ou parce qu'on le lui a demandé
  let allume = null;
  function allumer(nom) {
    allume = nom;
    for (const b of document.querySelectorAll('#gestes button')) { const oui = b.dataset.cle === nom; b.classList.toggle('encours', oui); if (oui) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); }
  }
  function signaler({ nom, enchaine }) {
    if (enchaine || !(nom in GESTES || nom === 'sursaut')) return;
    taire(); allumer(nom in GESTES ? nom : null);
  }

  if (!innerWidth || !innerHeight) await new Promise(r => addEventListener('resize', r, { once: true })); // la page qui nous affiche n'a pas encore ouvert son cadre
  const tableau = window.tableau = await Tableau.creer($('image'), {
    progres,
    surEvenement(nom, d) {
      if (nom === 'geste') signaler(d);
      if (nom === 'son' && entendre && audio?.ctx.state === 'running') { promis = false; voix = roucouler(audio.ctx, audio.sortie, audio.ctx.currentTime, { type: d.type, repetitions: d.appels, graine: Math.floor(performance.now()) }); }
    },
  });
  tableau.jabot = () => (voix ? voix.amplitude(audio.ctx.currentTime) : 0);
  const { vie, cadrage } = tableau;
  tableau.sobre = cadrage.calme = calme; vie.automatique = !calme;

  // ── commandes ──
  const bouton = (ou, texte, faire, cle) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = texte; if (cle) b.dataset.cle = cle;
    b.addEventListener('click', () => faire(b)); document.querySelector(`#${ou} div`).append(b); return b;
  };
  /** Amène un bouton au milieu de sa rangée, quand elle défile. */
  const centrer = b => { const d = b.parentElement, r = b.getBoundingClientRect(), q = d.getBoundingClientRect(); d.scrollBy({ left: r.left + r.width / 2 - q.left - q.width / 2, behavior: calme ? 'auto' : 'smooth' }); };
  const presser = (ou, cle) => { for (const b of document.querySelectorAll(`#${ou} button`)) { b.setAttribute('aria-pressed', b.dataset.cle === cle); if (b.dataset.cle === cle) centrer(b); } };
  let retard = 0;                                           // geste demandé, qui attend que l'appareil ait reculé
  const voir = nom => { clearTimeout(retard); tableau.voir(nom, calme ? 0 : undefined); presser('vues', nom); };
  Object.keys(VUES).forEach((nom, i) => { const b = bouton('vues', VUES[nom].nom, () => voir(nom), nom); b.title = `Touche ${i + 1}`; b.setAttribute('aria-keyshortcuts', i + 1); });
  presser('vues', 'entier');
  cadrage.surPrise = () => { presser('vues', null); vie.automatique = !tableau.sobre; };

  for (const nom in GESTES) bouton('gestes', GESTES[nom][0], b => { centrer(b); jouer(nom); }, nom);
  function jouer(nom) {
    clearTimeout(retard); if (!audio && (nom === 'chanter' || nom === 'parader')) sonoriser(true); // il chante : on l'entend, sauf si le visiteur a déjà coupé le son
    const [, ...parties] = GESTES[nom]; if (cadrage.voit(...parties)) return tableau.demander(nom);
    voir('entier'); retard = setTimeout(() => tableau.demander(nom), calme ? 0 : 800);
  }

  // ── lumière ──
  let soleilDit = '', lumiereDite = 'doree';
  for (const nom in LUMIERES) bouton('lumieres', LUMIERES[nom].nom, () => { tableau.eclairer({ lumiere: nom }); $('azimut').value = tableau.azimut; presser('lumieres', lumiereDite = nom); }, nom);
  presser('lumieres', 'doree'); $('azimut').value = tableau.azimut ?? LUMIERES.doree.azimut;
  $('azimut').addEventListener('input', e => tableau.eclairer({ azimut: +e.target.value, provisoire: true }));
  $('azimut').addEventListener('change', e => tableau.eclairer({ azimut: +e.target.value }));
  /** Où est le soleil, vu de l'appareil : les repères de la réglette tournent avec lui, et « Contre-jour » n'est allumé que si c'en est un. */
  function direLeSoleil() {
    const { camera: { position: p }, lumiere } = tableau, c = cadrage.controles.target, face = Math.round(Math.atan2(p.z - c.z, p.x - c.x) * 180 / Math.PI), azimut = +$('azimut').value;
    const cle = `${face} ${azimut} ${lumiere}`; if (cle === soleilDit) return; soleilDit = cle;
    const e = azimut - face - 360 * Math.round((azimut - face) / 360), a = Math.abs(e), place = x => `${((x + 540) % 360) / 3.6}%`;
    $('azimut').setAttribute('aria-valuetext', a < 25 ? 'de face' : a > 155 ? 'à contre-jour' : `${a < 65 ? 'de trois quarts' : a < 115 ? 'de côté' : 'presque à contre-jour'}, à ${e < 0 ? 'droite' : 'gauche'}`);
    $('soleil').style.setProperty('--face', place(face)); $('soleil').style.setProperty('--contre', place(face + 180));
    const dite = lumiere === 'contre' && a < (lumiereDite === 'contre' ? 115 : 125) ? LUMIERES.contre.ambiance : lumiere;
    if (dite !== lumiereDite) presser('lumieres', lumiereDite = dite);
  }

  // ── son ──
  async function sonoriser(oui) {
    entendre = oui; $('son').setAttribute('aria-pressed', oui); taire();
    try {
      if (!audio) { const ctx = new AudioContext(), sortie = ctx.createGain(); sortie.connect(ctx.destination); audio = { ctx, sortie }; }
      if (oui) await Promise.race([audio.ctx.resume(), new Promise((_, non) => setTimeout(non, 2000))]);
      else { await new Promise(r => setTimeout(r, 100)); if (!entendre) await audio.ctx.suspend(); }    // la voix finit de s'éteindre
    } catch { entendre = false; $('son').setAttribute('aria-pressed', false); conseiller('Le son n’est pas disponible ici.', 4000); }
    return entendre;
  }
  $('son').addEventListener('click', async () => { promis = await sonoriser(!entendre); if (promis && allume === 'chanter') tableau.demander('chanter'); }); // s'il chantait en silence, il reprend
  document.addEventListener('visibilitychange', () => { if (document.hidden) taire(); });

  // ── pose longue ──
  let pose = null, epreuve = null, bascule = -1e9;           // pose : la photo en cours ; bascule : dernière fois que les commandes ont changé de place
  const enLigne = window.claude?.use?.('downloads').catch(() => null); // page hébergée : l'enregistrement passe par elle
  const GARDER = matchMedia('(pointer: coarse)').matches ? 'Gardez le doigt sur l’image pour l’enregistrer.' : 'Faites un clic droit sur l’image pour l’enregistrer.';
  addEventListener('click', e => { if (e.detail && performance.now() - bascule < 500) { e.preventDefault(); e.stopPropagation(); } }, true); // le second clic d'un double-clic ne vaut rien sur ce qui vient d'apparaître
  /** Le bandeau laisse la place au tirage pendant la pose. */
  function basculer() {
    bascule = performance.now(); document.documentElement.classList.toggle('pose', !!pose);
    $('bande').hidden = !!pose; $('rappel').hidden = !!pose || !$('bande').inert; $('tirage').hidden = !pose; $('tirage').classList.remove('finie'); $('enregistrer').hidden = true; $('reprendre').textContent = 'Annuler';
  }
  async function photographier() {
    if (pose) return; const p = pose = { avant: document.activeElement, etape: null };
    clearTimeout(retard); taire(); $('conseil').classList.add('parti'); basculer(); poser({ etape: 'preparation', faites: 0, total: 1 }); $('reprendre').focus({ preventScroll: true });
    try { await tableau.photographier(); if (!pose) tableau.reprendre(); }
    catch (e) { console.error(e); if (pose === p) { reprendre(); conseiller('La photo n’a pas pu se faire. Vérifiez votre connexion, puis réessayez.'); } }
  }
  /** Où en est la pose, à chaque image. */
  function poser({ etape = 'pose', faites, total, finie }) {
    const focale = `Focale ${Math.round((innerHeight > innerWidth ? 18 : 12) / Math.tan(tableau.camera.fov * Math.PI / 360))} mm`; if ($('optique').textContent !== focale) $('optique').textContent = focale; // pour un capteur de 24 × 36 ; elle change si l'écran tourne
    if (etape !== pose.etape) { pose.etape = etape; $('etatPose').textContent = etape === 'preparation' ? 'Je prépare la pose.' : 'Il ne bouge plus. L’image s’affine.'; }
    if (etape === 'preparation') $('avancePose').removeAttribute('value'); else $('avancePose').value = faites / total; // sans valeur, la barre va et vient
    if (finie && !pose.finie) { pose.finie = true; developper(pose); }
    else if (!finie && pose.finie) { Object.assign(pose, { finie: false, etape: null }); montrer(null); $('tirage').classList.remove('finie'); $('enregistrer').hidden = true; $('reprendre').textContent = 'Annuler'; } // l'écran a tourné : la pose recommence
  }
  /** L'image est finie : on propose de la garder. À défaut de téléchargement, une vraie image recouvre la scène : le clic droit et l'appui long y fonctionnent. */
  async function developper(p) {
    const direct = !window.claude || await enLigne, image = direct ? null : await tableau.tirer().catch(() => null); if (pose !== p || !p.finie) return;
    $('tirage').classList.add('finie'); $('reprendre').textContent = 'Revenir au pigeon';
    $('enregistrer').hidden = !direct; montrer(image); $('etatPose').textContent = image ? `Image terminée. ${GARDER}` : 'Image terminée.';
  }
  function montrer(blob) { if (epreuve) URL.revokeObjectURL(epreuve); epreuve = blob && URL.createObjectURL(blob); $('epreuve').hidden = !blob; if (blob) $('epreuve').src = epreuve; }
  async function enregistrer() {
    const p = pose, filename = 'pigeon-biset.jpg'; if (p.garde) return; p.garde = true;
    try {
      const data = await tableau.tirer(), page = window.claude ? await enLigne : null; if (pose !== p) return;
      if (page) await page.save({ filename, data });
      else { const a = document.createElement('a'); a.href = URL.createObjectURL(data); a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
      if (pose === p) $('etatPose').textContent = 'Image enregistrée.';
    } catch (e) {
      if (e?.code === 'declined') return;
      const image = await tableau.tirer().catch(() => null); if (pose !== p) return;
      montrer(image); $('enregistrer').hidden = !!image; $('etatPose').textContent = image ? GARDER : 'L’image n’a pas pu être enregistrée.';
    } finally { p.garde = false; }
  }
  function reprendre() { const { avant } = pose; pose = null; montrer(null); tableau.reprendre(); basculer(); cadrer(); avant?.focus({ preventScroll: true }); }
  $('photo').addEventListener('click', photographier); $('reprendre').addEventListener('click', reprendre); $('enregistrer').addEventListener('click', enregistrer);

  // ── regard et sursaut ──
  const image = $('image'), souris = { x: 0, y: 0, vu: -1e9, azimut: null }, appui = { t: 0, x: 0, y: 0 };
  image.addEventListener('pointermove', e => { if (!e.buttons) Object.assign(souris, { x: e.clientX, y: e.clientY, vu: performance.now(), bouge: true }); });
  image.addEventListener('pointerdown', e => { Object.assign(appui, { t: performance.now(), x: e.clientX, y: e.clientY }); $('conseil').classList.add('parti'); });
  image.addEventListener('pointerup', e => {
    const t = performance.now(); if (pose || !e.isPrimary || e.button || t - bascule < 500) return;
    if (t - appui.t < 230 && Math.hypot(e.clientX - appui.x, e.clientY - appui.y) < 5) vie.surprendre(tableau.azimutDe(e.clientX, e.clientY));
  });
  let prochain = 0;
  function suivreDuRegard() { // un coup d'œil par seconde au plus : au-delà, l'oiseau paraîtrait mécanique
    const t = performance.now(); if (!souris.bouge || t < prochain || pose || (VUES[cadrage.vue].regard && !cadrage.libre)) return;
    souris.bouge = false; const a = tableau.azimutDe(souris.x, souris.y);
    if (souris.azimut !== null && Math.abs(a - souris.azimut) < 7) return;
    souris.azimut = a; vie.regarder(a, { delai: 0.16 + 0.2 * Math.random(), duree: 3.5 }); prochain = t + 900 + 700 * Math.random();
  }

  // ── conseil : quelques secondes, puis il s'efface ──
  function conseiller(texte, duree = 9000) {
    const c = $('conseil'); if (texte) c.textContent = texte; c.hidden = false; c.classList.remove('parti');
    clearTimeout(conseiller.t); conseiller.t = setTimeout(() => c.classList.add('parti'), duree);
  }
  image.addEventListener('focus', () => { if (!image.matches(':focus-visible') || conseiller.clavier) return; conseiller.clavier = true; conseiller('Les flèches tournent autour de lui, Page préc. et Page suiv. l’approchent et l’éloignent.'); });

  // ── clavier ──
  const PAS = { arrowleft: [-0.16, 0], arrowright: [0.16, 0], arrowup: [0, -0.1], arrowdown: [0, 0.1], '+': [0, 0, -0.12], '=': [0, 0, -0.12], '-': [0, 0, 0.12], pageup: [0, 0, -0.24], pagedown: [0, 0, 0.24] };
  addEventListener('pointerdown', () => document.documentElement.classList.add('pointeur'), true);              // le cadre du focus autour de l'image attend la touche Tab
  addEventListener('keydown', e => {
    if (e.key === 'Tab') document.documentElement.classList.remove('pointeur');
    if (e.ctrlKey || e.metaKey || e.altKey || image.hidden) return;                                            // image cachée : la page a renoncé
    const k = e.key.toLowerCase(), valide = k === 'enter' || k === ' ', vue = Object.keys(VUES)[(/^[1-9]$/.test(k) ? k : /^Digit(\d)$/.exec(e.code)?.[1]) - 1]; // le rang de la touche : sur un clavier français, les chiffres demandent Maj
    if (e.target === $('azimut') && /^(arrow|home|end|page)/.test(k)) return;                                  // la réglette garde les siennes
    if (e.repeat && !(k in PAS)) { if (valide) e.preventDefault(); return; }                                    // une touche tenue ne répète que les déplacements
    if (k === 'p') (pose ? reprendre : photographier)();
    else if (k === 's') $('son').click();
    else if (pose) { if (k === 'escape') reprendre(); }
    else if (vue) voir(vue);
    else if (k in PAS) { e.preventDefault(); cadrage.avancer(...PAS[k]); $('conseil').classList.add('parti'); }
    else if (k === 'h') masquer(!$('bande').inert);
    else if (valide && e.target === image) { e.preventDefault(); vie.surprendre(cadrage.azimut); }
  });

  // ── cadre ──
  const rangees = document.querySelectorAll('#bande [role=group]');
  /** Un fondu à chaque bout d'une rangée où il reste des boutons à découvrir. */
  const fondre = () => { for (const d of rangees) { const reste = d.scrollWidth - d.clientWidth - d.scrollLeft; d.style.setProperty('--debut', `${Math.min(44, d.scrollLeft)}px`); d.style.setProperty('--fin', `${Math.min(44, reste)}px`); } };
  for (const d of rangees) {
    d.addEventListener('scroll', fondre, { passive: true });
    d.addEventListener('focusin', e => { if (e.target.matches(':focus-visible')) centrer(e.target); });        // au clavier : le navigateur se contente d'un bouton à demi visible
    d.addEventListener('wheel', e => { if (e.ctrlKey || e.deltaX || d.scrollWidth <= d.clientWidth) return; e.preventDefault(); d.scrollLeft += e.deltaY * [1, 32, 400][e.deltaMode]; }, { passive: false }); // une souris n'a que sa molette pour faire défiler
  }
  let marge = 0, taille = '';                                 // hauteur que les commandes prennent à l'image ; format de la fenêtre
  /** Pendant une pose, l'image garde sa place ; si la fenêtre change de format, la pose recommence, et seul le tirage lui prend alors de la hauteur. */
  const cadrer = () => {
    fondre(); const avant = taille; taille = `${innerWidth}×${innerHeight}`;
    if (!pose) marge = $('bande').inert ? 0 : $('bande').offsetHeight; else if (taille !== avant) marge = $('tirage').offsetHeight;
    if (innerWidth && innerHeight) tableau.redimensionner(innerWidth, innerHeight, marge);
  };
  /** Laisse toute la place à l'image, ou rend les commandes. */
  function masquer(oui) {
    const avant = document.activeElement, dedans = $('bande').contains(avant) || avant === $('rappel'); bascule = performance.now();
    $('bande').classList.toggle('cache', oui); $('bande').inert = oui; $('rappel').hidden = !oui; cadrer();
    if (dedans) $(oui ? 'rappel' : 'masquer').focus({ preventScroll: true });
  }
  $('masquer').addEventListener('click', () => masquer(true)); $('rappel').addEventListener('click', () => masquer(false));
  $('bande').hidden = false; cadrer(); document.fonts.addEventListener('loadingdone', fondre);
  new ResizeObserver(cadrer).observe($('bande')); addEventListener('resize', cadrer);

  // ── révélation : l'image arrive floue, puis la mise au point se fait sur l'œil ──
  vie.regarder(cadrage.azimut, { delai: 0, duree: 4 });      // il observe d'abord son visiteur, d'un œil, comme le font les pigeons
  tableau.demarrer(() => {
    suivreDuRegard(); direLeSoleil(); if (allume && !vie.gestes.includes(allume)) allumer(null);
    if (promis && !pose && !vie.occupe) tableau.demander('chanter');
    const p = tableau.pose; if (pose && p) poser(p);
  });
  if (!calme) {
    tableau.faireLePoint();
    setTimeout(() => { if (!pose && !vie.gestes.length && vie.automatique) tableau.demander('ebrouement'); }, 7000); // il s'installe, puis remet son plumage en ordre
  }
  $('attente').classList.add('parti'); setTimeout(() => { $('attente').hidden = true; if (!pose) conseiller(); }, 1200);
  tableau.renderer.backend.device?.lost?.then(i => {
    if (i.reason === 'destroyed') return; tableau.renderer.setAnimationLoop(null); taire();
    renoncer('L’image s’est interrompue', 'La carte graphique a rendu la main. Réessayez pour retrouver le pigeon.');
  });
  window.__pret = true;
} catch (e) {
  console.error(e);
  if (e.name === 'WebGPUAbsent' || e.constructor?.name === 'WebGPUAbsent') renoncer('Ce pigeon a besoin de WebGPU', isSecureContext ? 'Ouvrez cette page dans une version récente de Chrome, Edge, Safari ou Firefox, avec l’accélération graphique activée.' : 'Le navigateur le réserve aux adresses en https:// et à http://localhost.', false);
  else renoncer('Le pigeon n’a pas pu s’animer', !navigator.onLine || /import|module|fetch/i.test(e.message) ? 'Une partie de la page n’est pas arrivée. Vérifiez votre connexion, puis réessayez.' : 'L’ouverture s’est arrêtée en route. Réessayez. Si cela recommence, fermez d’autres onglets pour libérer la carte graphique.');
  window.__pret = true;
}

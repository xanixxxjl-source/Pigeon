// Banc de capture : pilote Chrome (WebGPU réel) par le protocole DevTools, sans dépendance. Node 22 au moins.
// Usage : node dev/shot.mjs --url http://localhost:5173/ --wait "window.__pret" --settle 2500 --out capture.png
//   --w 1600 --h 1000 --dpr 1     taille de la fenêtre, densité de pixels
//   --wait "expression"           attend que cette expression JS soit vraie ; --timeout 90000 : pas plus longtemps (ms)
//   --eval "code"                 exécuté dans la page avant la capture ; sa valeur est affichée
//   --settle 400                  pause avant la capture (ms) ; le fondu d'ouverture en demande 2500
//   --steps etapes.json           suite d'étapes : [{ "eval": "…", "settle": 300, "out": "x.png" }, …] ; entrées réelles : sur, clic, survol, glisse, molette, touche
//   --clip x,y,l,h                ne garde que ce rectangle
//   --json journal.json           enregistre les messages de la console
//   --avant script.js             exécuté avant la page
//   --calme                       « mouvements réduits » ; --tactile : écran tactile
//   --profil profil.json          où passe le temps du processeur jusqu'à l'ouverture
// Chrome est cherché à sa place habituelle sous Windows ; ailleurs, donner son chemin dans la variable d'environnement CHROME.
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) {
    const next = process.argv[i + 1];
    if (next === undefined || next.startsWith('--')) args[a.slice(2)] = true;
    else { args[a.slice(2)] = next; i++; }
  }
}
const W = Number(args.w || 1600), H = Number(args.h || 1000), DPR = Number(args.dpr || 1);
const TIMEOUT = Number(args.timeout || 90000);
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const profile = mkdtempSync(join(tmpdir(), 'pigeon-shot-'));

const chrome = spawn(CHROME, [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--force-high-performance-gpu',
  '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--mute-audio',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  '--hide-scrollbars', `--window-size=${W},${H}`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });

chrome.once('error', e => { // introuvable
  console.error(`Chrome ne s'ouvre pas (${e.code}) : ${CHROME}\nDonnez son chemin dans la variable d'environnement CHROME.`);
  rmSync(profile, { recursive: true, force: true }); process.exit(1);
});

const logs = [];
let ws, nextId = 1;
const pending = new Map();
const sleep = ms => new Promise(r => setTimeout(r, ms));

function send(method, params = {}, sessionId) {
  const id = nextId++;
  return new Promise((res, rej) => {
    pending.set(id, { res, rej, method });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
}

async function cleanup(code) {
  const sorti = new Promise(r => { if (chrome.exitCode !== null || chrome.signalCode !== null) r(); else chrome.once('exit', r); });
  try { await Promise.race([send('Browser.close'), sleep(1500)]); } catch {}
  await Promise.race([sorti, sleep(4000)]); // tant que Chrome tourne, son profil temporaire ne s'efface pas
  try { chrome.kill(); } catch {}
  await Promise.race([sorti, sleep(1000)]);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (e) { console.error('Profil temporaire à effacer :', profile, e.code); }
  process.exit(code);
}

try {
  const wsUrl = await new Promise((res, rej) => {
    let buf = '';
    const t = setTimeout(() => rej(new Error('Chrome ne répond pas')), 20000);
    chrome.stderr.on('data', d => {
      buf += d;
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(t); res(m[1]); }
    });
  });
  ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

  let session;
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      m.error ? p.rej(new Error(`${p.method}: ${m.error.message}`)) : p.res(m.result);
      return;
    }
    if (m.method === 'Runtime.consoleAPICalled') {
      const txt = m.params.args.map(a => a.value !== undefined ? String(a.value) : (a.description || a.type)).join(' ');
      logs.push(`[${m.params.type}] ${txt}`);
    } else if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      logs.push(`[exception] ${d.exception?.description || d.text}`);
    } else if (m.method === 'Log.entryAdded') {
      logs.push(`[${m.params.entry.level}] ${m.params.entry.text} ${m.params.entry.url || ''}`);
    }
  };

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  session = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  await Promise.all([
    send('Page.enable', {}, session), send('Runtime.enable', {}, session), send('Log.enable', {}, session),
    send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: DPR, mobile: false }, session),
  ]);

  const evaluate = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, session);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = async (expr, timeout) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      let ok = false;
      try { ok = await evaluate(`!!(${expr})`); } catch {}
      if (ok) return Date.now() - t0;
      await sleep(100);
    }
    throw new Error(`Délai dépassé (${timeout} ms) en attendant : ${expr}`);
  };
  const capture = async out => {
    const params = { format: 'png', captureBeyondViewport: false };
    if (args.clip) {
      const [x, y, width, height] = args.clip.split(',').map(Number);
      params.clip = { x, y, width, height, scale: 1 };
    }
    const { data } = await send('Page.captureScreenshot', params, session);
    const file = resolve(out);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, Buffer.from(data, 'base64'));
    console.log(`capture -> ${file}`);
  };

  if (args.profil) { await send('Profiler.enable', {}, session); await send('Profiler.setSamplingInterval', { interval: 500 }, session); await send('Profiler.start', {}, session); }
  if (args.avant) await send('Page.addScriptToEvaluateOnNewDocument', { source: readFileSync(args.avant, 'utf8') }, session); // --avant script.js : exécuté avant la page
  if (args.calme) await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }, session); // --calme : mouvements réduits
  if (args.tactile) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, session); // --tactile
  await send('Page.navigate', { url: args.url || 'http://localhost:5173/' }, session);
  let failed = null;
  try {
    const ms = await waitFor(args.wait || 'document.readyState === "complete"', TIMEOUT);
    console.log(`prêt en ${ms} ms`);
  } catch (e) { failed = e; }

  if (args.profil) { // --profil sortie.json : profil du processeur jusqu'à « prêt », résumé par fonction et par fichier
    const { profile: p } = await send('Profiler.stop', {}, session); if (args.profil !== true) writeFileSync(resolve(args.profil), JSON.stringify(p));
    const par = new Map(p.nodes.map(n => [n.id, n])), parent = new Map(); for (const n of p.nodes) for (const c of n.children || []) parent.set(c, n.id);
    const propre = new Map(); p.samples.forEach((id, i) => propre.set(id, (propre.get(id) || 0) + (p.timeDeltas[i] || 0) / 1000));
    const nom = n => (n.callFrame.functionName || '(anonyme)') + ' ' + n.callFrame.url.split('/').slice(-2).join('/') + ':' + (n.callFrame.lineNumber + 1);
    const soi = new Map(), total = new Map(), fichiers = new Map();
    for (const [id, ms] of propre) {
      const n = par.get(id), k = nom(n); soi.set(k, (soi.get(k) || 0) + ms); const u = n.callFrame.url.split('/').slice(-2).join('/') || n.callFrame.functionName; fichiers.set(u, (fichiers.get(u) || 0) + ms);
      const vus = new Set(); for (let q = id; q !== undefined; q = parent.get(q)) { const c = nom(par.get(q)); if (!vus.has(c)) { vus.add(c); total.set(c, (total.get(c) || 0) + ms); } }
    }
    const haut = (m, n, filtre = () => true) => [...m].filter(([k]) => filtre(k)).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => String(Math.round(v)).padStart(7) + ' ms  ' + k).join('\n');
    console.log('— temps propre par fonction —\n' + haut(soi, 28) + '\n— temps propre par fichier —\n' + haut(fichiers, 14) + '\n— temps total (nos fichiers) —\n' + haut(total, 44, k => !/three\.|build\//.test(k)));
  }
  if (!failed) {
    if (args.eval) { const v = await evaluate(args.eval); if (v !== undefined) console.log('eval ->', typeof v === 'string' ? v : JSON.stringify(v)); }
    await sleep(Number(args.settle ?? 400));
  }
  if (args.steps && !failed) {
    // entrées réelles : sur (sélecteur à cliquer), clic [x,y], glisse [x0,y0,x1,y1,ms], molette [x,y,dy], touche 'ArrowLeft'
    const souris = (type, x, y, plus = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...plus }, session);
    const clic = async (x, y) => { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, session); await souris('mousePressed', x, y); await sleep(40); await souris('mouseReleased', x, y); };
    for (const s of JSON.parse(readFileSync(args.steps, 'utf8'))) {
      if (s.sur) { const c = await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(s.sur)});if(!e)return null;const r=e.getBoundingClientRect();return r.width?[r.x+r.width/2,r.y+r.height/2]:null})()`); if (c) await clic(...c); else console.log('étape -> introuvable ou caché : ' + s.sur); }
      if (s.clic) await clic(...s.clic);
      if (s.survol) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: s.survol[0], y: s.survol[1] }, session);
      if (s.glisse) { const [x0, y0, x1, y1, ms = 400] = s.glisse, n = Math.max(4, Math.round(ms / 16)); await souris('mouseMoved', x0, y0, { buttons: 0, button: 'none' }); await souris('mousePressed', x0, y0); for (let i = 1; i <= n; i++) { await souris('mouseMoved', x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n); await sleep(16); } await souris('mouseReleased', x1, y1); }
      if (s.molette) await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: s.molette[0], y: s.molette[1], deltaX: 0, deltaY: s.molette[2] }, session);
      if (s.touche) { const key = s.touche, code = { ArrowLeft: 37, ArrowRight: 39, ArrowUp: 38, ArrowDown: 40, Escape: 27, Tab: 9, Enter: 13 }[key] ?? key.toUpperCase().charCodeAt(0); for (let i = 0; i < (s.fois ?? 1); i++) { await send('Input.dispatchKeyEvent', { type: 'keyDown', key, windowsVirtualKeyCode: code, text: key.length === 1 ? key : undefined }, session); await send('Input.dispatchKeyEvent', { type: 'keyUp', key, windowsVirtualKeyCode: code }, session); await sleep(30); } }
      if (s.eval) { const v = await evaluate(s.eval); if (v !== undefined) console.log(`étape ->`, typeof v === 'string' ? v : JSON.stringify(v)); }
      if (s.wait) await waitFor(s.wait, s.timeout || 20000);
      await sleep(Number(s.settle ?? 300));
      if (s.out) await capture(s.out);
    }
  }
  if (args.out) await capture(args.out);
  if (args.json) writeFileSync(resolve(args.json), JSON.stringify(logs, null, 2));
  const seen = new Map();
  for (const l of logs) seen.set(l, (seen.get(l) || 0) + 1);
  if (seen.size) console.log('--- console ---\n' + [...seen].slice(0, 60).map(([l, n]) => (n > 1 ? `(×${n}) ` : '') + l.slice(0, 1500)).join('\n'));
  if (failed) { console.log('ÉCHEC :', failed.message); await cleanup(2); }
  await cleanup(0);
} catch (e) {
  console.error('ERREUR', e);
  if (logs.length) console.error(logs.slice(0, 40).join('\n'));
  await cleanup(1);
}

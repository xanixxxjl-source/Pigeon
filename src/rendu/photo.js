// ─────────────────────────────────────────────────────────────────────────────
// Mode « photo » : accumulation de plusieurs centaines d'images complètes.
//
// À chaque pose, la caméra se déplace sur l'ouverture de l'objectif, le soleil sur son
// disque apparent, et une direction du ciel est tirée selon sa luminance avec sa propre
// carte d'ombre. La moyenne donne anticrénelage, profondeur de champ, pénombre, occlusion
// du ciel et rebond du sol exacts, au lieu de leurs approximations en temps réel.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import {
  Fn, float, int, vec2, vec3, vec4, ivec2, uniform, uv, pass, mrt, normalView, normalWorld, positionWorld, screenUV, screenCoordinate, texture, shadow,
  builtinAOContext, builtinIndirectDiffuseContext, equirectDirection, dot, max, min, mix, lightShadowMatrix, shadowPositionWorld, luminance, If, select
} from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { cadrerOmbre } from './penombre.js';
import { Passe } from './passe.js';
import { repeter } from './repetition.js';

// ---------- séquences ----------
function mulberry(a) { return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
/** N points 2D bien répartis (suite R2) dans un ordre permuté : les dimensions pixel / lentille / soleil / ciel sont ainsi décorrélées */
function points2D(n, graine) {
  const r = mulberry(graine), dx = r(), dy = r(), p = [];
  for (let i = 0; i < n; i++) p.push([(dx + (i + 1) * 0.7548776662466927) % 1, (dy + (i + 1) * 0.5698402909980532) % 1]);
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  return p;
}
/** carré -> disque (application concentrique de Shirley) */
function disque([a, b]) {
  const x = 2 * a - 1, y = 2 * b - 1; if (x === 0 && y === 0) return [0, 0];
  const [r, t] = Math.abs(x) > Math.abs(y) ? [x, (Math.PI / 4) * (y / x)] : [y, Math.PI / 2 - (Math.PI / 4) * (x / y)];
  return [r * Math.cos(t), r * Math.sin(t)];
}
/** disque -> diaphragme à n lames (n = 0 : cercle parfait) */
function diaphragme(p, lames, rot = 0.3) {
  const [x, y] = disque(p); if (!lames) return [x, y];
  const r = Math.hypot(x, y), t = Math.atan2(y, x), s = 2 * Math.PI / lames, u = ((t - rot) % s + s) % s - s / 2;
  const k = Math.cos(s / 2) / Math.cos(u); return [r * k * Math.cos(t), r * k * Math.sin(t)];
}
/** décalage de pixel échantillonné selon un filtre gaussien (σ en pixels) : meilleur que la boîte, aucun poids à gérer */
function gauss([a, b], sigma) { const r = Math.min(sigma * Math.sqrt(-2 * Math.log(1 - a * 0.9999)), 1.5), t = 2 * Math.PI * b; return [r * Math.cos(t), r * Math.sin(t)]; }

/** Carte d'ombre du soleil lue hors de son propre éclairage ; elle change d'objet quand elle est redimensionnée. */
function carteVivante(lumiere, renderer) {
  const vide = new THREE.DepthTexture(1, 1); vide.compareFunction = renderer.reversedDepthBuffer ? THREE.GreaterEqualCompare : THREE.LessEqualCompare;
  const noeud = texture(vide);
  return { noeud, maj: () => { const t = lumiere.shadow.map?.depthTexture; if (t) noeud.value = t; } };
}

export class ModePhoto {
  /**
   * @param {THREE.WebGPURenderer} renderer
   * @param {object} o { scene, camera, soleil, radiance(direction) : ciel HDR, boite : Box3 des projeteurs d'ombre, phase : uniforme des bruits de découpe }
   */
  constructor(renderer, o) {
    Object.assign(this, { renderer, ...o });
    this.reglages = {
      n: 256, sigmaPixel: 0.45, ouverture: 0.06, distance: 7, lames: 9,
      rayonSoleilDeg: 0.27, dome: true, carteDome: 2048, plafond: 60,
      solAlbedo: null,          // THREE.Color : active le rebond du sol calculé (éclairé ou à l'ombre de l'oiseau) au lieu de celui, uniforme, du ciel
      solY: 0, corps: new THREE.Vector4(0.1, 1.45, 0, 0.72), ...o.reglages
    };
    this.i = 0; this.actif = false;
    const cible = () => { const t = new THREE.RenderTarget(1, 1, { type: THREE.FloatType, format: THREE.RGBAFormat, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }); t.texture.name = 'Photo'; return t; };
    this.acc = [cible(), cible()];

    // --- graphe d'un échantillon : pré-passe (normales) -> GTAO (spéculaire seulement si dôme) -> passe principale ---
    const { scene, camera } = this;
    this.pre = pass(scene, camera, { samples: 0 }); this.pre.transparent = false;
    this.pre.lighting = new THREE.Lighting(); this.pre.lighting.enabled = false;
    this.pre.setMRT(mrt({ output: normalView }));
    this.ao = ao(this.pre.getTextureNode('depth'), this.pre.getTextureNode('output'), camera);
    this.ao.useTemporalFiltering = true; this.ao.radius.value = 0.25;
    this.passe = pass(scene, camera, { samples: 4 }); // comme en direct : une plume à demi transparente couvre une part de chaque pixel, à chaque pose ; tramée, elle laisserait un damier
    let ctx = builtinAOContext(this.ao.getTextureNode().sample(screenUV).r);

    // --- dôme : une lumière directionnelle HORS scène, seule sa carte d'ombre sert ; irradiance = L/pdf · cosθ · V ---
    if (this.reglages.dome) {
      const d = this.dome = new THREE.DirectionalLight(0xffffff, 1);
      d.castShadow = true; d.shadow.mapSize.setScalar(this.reglages.carteDome); d.shadow.radius = 1; d.shadow.normalBias = 0.004;
      this.uDir = uniform(new THREE.Vector3(0, 1, 0)); this.uRad = uniform(new THREE.Vector3()); this.uInvPdf = uniform(1);
      this.uSolAlb = uniform(this.reglages.solAlbedo ?? new THREE.Color(0)); this.uEsol = uniform(new THREE.Vector3()); this.uEciel = uniform(new THREE.Vector3()); this.uCorps = uniform(this.reglages.corps);
      const V = this.ombreDome = shadow(d);
      V.setupShadowPosition = ({ material }) => { shadowPositionWorld.assign(material.positionOmbre ? material.positionOmbre(this.uDir) : positionWorld); };
      V.setup = builder => Fn(() => { V.setupShadowPosition(builder); return V._node ??= V.setupShadow(builder); })(); // comme l'original, sans l'« ombre reçue » des matières : elle est calculée pour le soleil, et priverait de ciel ce qu'il n'éclaire pas
      const carteSoleil = this.carteSoleil = carteVivante(this.soleil, renderer);
      const E = Fn(() => {
        const L = vec3(this.uRad).toVar();                                      // déjà L/pdf
        if (this.reglages.solAlbedo) {
          // direction descendante : la lumière vient du SOL, au point h touché par le rayon ; est-il au soleil ou dans l'ombre de l'oiseau ?
          If(this.uDir.y.lessThan(-0.001), () => {
            const h = positionWorld.add(this.uDir.mul(positionWorld.y.sub(this.reglages.solY).div(this.uDir.y.negate())));
            const c = lightShadowMatrix(this.soleil).mul(vec4(h, 1)).xyz.toVar();
            const dedans = c.x.greaterThan(0).and(c.x.lessThan(1)).and(c.y.greaterThan(0)).and(c.y.lessThan(1));
            const vs = select(dedans, carteSoleil.noeud.sample(vec2(c.x, c.y.oneMinus())).compare(c.z.add(0.0005)), float(1));
            const vc = this.uCorps.xyz.sub(h), d2 = dot(vc, vc);                 // occlusion du ciel par le corps ≈ sphère
            const vCiel = float(1).sub(vc.y.div(d2.sqrt()).max(0).mul(this.uCorps.w.mul(this.uCorps.w)).div(d2).min(0.9));
            L.assign(this.uSolAlb.mul(1 / Math.PI).mul(this.uEsol.mul(vs).add(this.uEciel.mul(vCiel))).mul(this.uInvPdf));
          });
        }
        return vec4(L.mul(max(dot(normalWorld, this.uDir), 0)).mul(V), 1);      // alpha = 1 : remplace entièrement l'irradiance de la PMREM
      })();
      ctx = builtinIndirectDiffuseContext(E, ctx);
    }
    this.passe.contextNode = ctx;

    // --- accumulation : moyenne glissante, sans mélange matériel (float32-blendable inutile) ; le quatrième nombre compte les poses reçues ---
    this.uSuite = uniform(0); this.uGlisse = uniform(new THREE.Vector4()); this.uPlafond = uniform(this.reglages.plafond); // uSuite : 0 à la première pose ; uGlisse : pixels, puis taille de l'image
    this.nPrec = texture(this.acc[0].texture);
    const m = new THREE.NodeMaterial(); m.name = 'Photo / accumulation';
    const c = this.passe.getTextureNode('output');
    m.fragmentNode = Fn(() => {
      const p = ivec2(screenCoordinate.xy), q = p.sub(ivec2(this.uGlisse.xy)).toVar(), avant = this.nPrec.load(p).toVar(), recues = avant.a.mul(this.uSuite).toVar();
      const vu = select(q.x.min(q.y).greaterThanEqual(0).and(q.x.lessThan(int(this.uGlisse.z))).and(q.y.lessThan(int(this.uGlisse.w))), 1, 0).toVar(); // au bord, l'image a pu glisser plus loin
      const s = c.load(q).rgb.toVar();
      const l = luminance(s); s.mulAssign(min(l, this.uPlafond).div(max(l, 1e-4)));          // anti-lucioles
      recues.addAssign(vu); return vec4(mix(avant.rgb, s, vu.div(recues)), recues);
    })();
    this.quad = new THREE.QuadMesh(m);
    this.noeud = texture(this.acc[1].texture); // la moyenne du moment
    const v = new THREE.NodeMaterial(); v.name = 'Photo / tirage'; v.fragmentNode = vec4(this.noeud.load(ivec2(screenCoordinate.xy)).rgb, 1); this.versement = new THREE.QuadMesh(v);
    if (this.reglages.dome) this.ciel = new Passe('Photo / ciel', vec4(this.radiance(equirectDirection(uv())), 1), { type: THREE.FloatType });
    this.tour = 0; this.aJour = !this.reglages.dome; // aJour : la table du ciel est celle du ciel affiché
  }

  /** Le ciel a été repeint : sa table ne vaut plus rien, on la relit. */
  relireCiel() { if (!this.ciel) return; this.tour++; this.aJour = false; this.lireCiel().catch(() => {}); }
  /** Table d'échantillonnage d'importance du ciel, relue sur la carte graphique chaque fois qu'il a changé. Une seule lecture à la fois. */
  lireCiel() { return this.lecture ??= this.#lire(new THREE.Vector2(128, 64)).finally(() => { this.lecture = null; }); }
  async #lire(taille) {
    const r = this.renderer; if (!this.table && this.ciel) await repeter(r, () => this.ciel.rendre(r, taille));
    while (!this.aJour) { const { tour } = this, table = await this.#relever(taille); if (tour === this.tour) { this.table = table; this.aJour = true; } }
  }
  async #relever(taille) {
    const { x: L, y: H } = taille, r = this.renderer; this.ciel.rendre(r, taille);
    const px = await r.readRenderTargetPixelsAsync(this.ciel.cible, 0, 0, L, H);
    const poids = new Float64Array(L * H), lignes = new Float64Array(H); let tot = 0;
    for (let y = 0; y < H; y++) {
      const dOmega = Math.cos(((y + 0.5) / H - 0.5) * Math.PI) * (Math.PI / H) * (2 * Math.PI / L);
      for (let x = 0; x < L; x++) { const k = (y * L + x) * 4, w = (0.2126 * px[k] + 0.7152 * px[k + 1] + 0.0722 * px[k + 2]) * dOmega; poids[y * L + x] = w; lignes[y] += w; }
      tot += lignes[y];
    }
    const eCiel = [0, 0, 0];                                                  // irradiance d'un sol dégagé (ciel seul)
    for (let y = H / 2; y < H; y++) { const ph = ((y + 0.5) / H - 0.5) * Math.PI, f = Math.sin(ph) * Math.cos(ph) * (Math.PI / H) * (2 * Math.PI / L); for (let x = 0; x < L; x++) for (let k = 0; k < 3; k++) eCiel[k] += px[(y * L + x) * 4 + k] * f; }
    return { L, H, px, poids, lignes, tot, eCiel };
  }
  /** (a,b) ∈ [0,1)² -> { dir, rad = L/pdf } */
  tirerCiel([a, b]) {
    const { L, H, px, poids, lignes, tot } = this.table;
    let r = a * tot, y = 0; while (y < H - 1 && r >= lignes[y]) r -= lignes[y++];
    const fy = Math.min(r / Math.max(lignes[y], 1e-12), 0.9999);
    let s = b * lignes[y], x = 0; while (x < L - 1 && s >= poids[y * L + x]) s -= poids[y * L + x++];
    const fx = Math.min(s / Math.max(poids[y * L + x], 1e-12), 0.9999);
    const th = ((x + fx) / L - 0.5) * 2 * Math.PI, ph = ((y + fy) / H - 0.5) * Math.PI, k = (y * L + x) * 4;
    const lum = 0.2126 * px[k] + 0.7152 * px[k + 1] + 0.0722 * px[k + 2], w = tot / Math.max(lum, 1e-6);   // L/pdf = L · tot / lum
    return { dir: new THREE.Vector3(Math.cos(ph) * Math.cos(th), Math.sin(ph), Math.cos(ph) * Math.sin(th)), rad: new THREE.Vector3(px[k] * w, px[k + 1] * w, px[k + 2] * w), invPdf: w };
  }

  /** `part` : taille du rendu, en fraction de l'écran. */
  demarrer(reglages = {}, part = 1) {
    Object.assign(this.reglages, reglages);
    const g = this.reglages, t = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.pre.setResolutionScale(part); this.passe.setResolutionScale(part); this.ao.resolutionScale = part;
    this.acc.forEach(a => a.setSize(Math.ceil(t.x * part), Math.ceil(t.y * part))); this.W = t.x; this.H = t.y;
    this.uCorps?.value.copy(g.corps);
    this.S = { pix: points2D(g.n, 11), len: points2D(g.n, 23), sol: points2D(g.n, 37), dom: points2D(g.n, 53), gli: points2D(g.n, 71) };
    const c = this.camera; c.updateMatrixWorld();
    const vue = c.view?.enabled ? { ...c.view } : null;
    this.base = { pos: c.position.clone(), quat: c.quaternion.clone(), vue, decalage: vue ? [vue.offsetX * t.x / vue.fullWidth, vue.offsetY * t.y / vue.fullHeight] : [0, 0], aspect: c.aspect, solPos: this.soleil.position.clone(), solCible: this.soleil.target.position.clone() };
    this.dirSoleil = this.base.solPos.clone().sub(this.base.solCible).normalize();
    this.i = 0; this.actif = true;
  }

  /** Rend UN échantillon. À appeler plusieurs fois par trame, chaque fois après renderer.updateFrame(). */
  echantillon() {
    const { renderer: r, camera: c, reglages: g, S, base: b, i } = this;
    if (i >= g.n) return false;
    // 1) lentille : la caméra glisse sur l'ouverture ; setViewOffset recale le plan de netteté ET porte le décalage sub-pixel
    const [lx, ly] = diaphragme(S.len[i], g.lames), ox = lx * g.ouverture, oy = ly * g.ouverture;
    const ty = Math.tan(THREE.MathUtils.degToRad(c.fov) / 2) / c.zoom, tx = ty * this.W / this.H;
    const [jx, jy] = gauss(S.pix[i], g.sigmaPixel);
    // l'image glisse aussi de quelques pixels entiers, rattrapés par l'accumulation : ce qui tient à la grille de l'écran (bruits, dérivées prises par carrés de quatre pixels) ne laisse pas de trame
    const [kx, ky] = i ? S.gli[i].map(x => Math.floor(10 * x) - 5) : [0, 0]; this.uGlisse.value.set(kx, ky, this.acc[0].width, this.acc[0].height);
    c.quaternion.copy(b.quat); c.position.copy(b.pos).add(new THREE.Vector3(ox, oy, 0).applyQuaternion(b.quat));
    c.setViewOffset(this.W, this.H, b.decalage[0] + jx + kx - ox * this.W / (2 * g.distance * tx), b.decalage[1] + jy + ky + oy * this.H / (2 * g.distance * ty), this.W, this.H);
    c.updateMatrixWorld();
    // 2) soleil : direction tirée sur son disque apparent
    const [sx, sy] = disque(S.sol[i]), k = Math.tan(THREE.MathUtils.degToRad(g.rayonSoleilDeg)), d = this.dirSoleil;
    const u = new THREE.Vector3(0, 1, 0).cross(d).normalize(), v = d.clone().cross(u);
    cadrerOmbre(this.soleil, this.boite, { direction: d.clone().addScaledVector(u, sx * k).addScaledVector(v, sy * k) });
    // 3) ciel : direction tirée selon sa luminance
    if (this.dome) {
      const e = this.tirerCiel(S.dom[i]);
      e.dir.applyEuler(this.scene.environmentRotation);
      this.uDir.value.copy(e.dir); this.uRad.value.copy(e.rad).multiplyScalar(this.scene.environmentIntensity);
      this.uInvPdf.value = e.invPdf; this.uEciel.value.set(...this.table.eCiel).multiplyScalar(this.scene.environmentIntensity);
      const so = this.soleil; this.uEsol.value.set(so.color.r, so.color.g, so.color.b).multiplyScalar(so.intensity * Math.max(this.dirSoleil.y, 0));
      const f = cadrerOmbre(this.dome, this.boite, { direction: e.dir }); this.dome.shadow.bias = -0.0015 / f.portee;
    }
    // 4) rendu + moyenne
    this.carteSoleil?.maj();
    if (this.phase) this.phase.value = (i * 0.618034) % 1 * 64; // la découpe des barbes et leur ombre changent à chaque pose
    this.uSuite.value = i ? 1 : 0;
    this.nPrec.value = this.acc[i & 1].texture;
    const cible = this.acc[1 - (i & 1)], prec = r.getRenderTarget();
    r.setRenderTarget(cible); this.quad.render(r); r.setRenderTarget(prec);
    this.noeud.value = cible.texture;
    this.i++;
    if (this.i === g.n) this.arreter();
    return true;
  }
  /** Recopie la moyenne du moment dans `cible`, de la taille de l'écran. */
  verser(cible) { const r = this.renderer, avant = r.getRenderTarget(); r.setRenderTarget(cible); this.versement.render(r); r.setRenderTarget(avant); }
  /** Joue une pose en vignette, sans laisser de trace : de quoi réclamer tous les shaders de la photo. */
  essayer(cible) { const { n } = this.reglages; this.demarrer({ n: 1 }, 1 / 16); this.echantillon(); this.verser(cible); this.reglages.n = n; }
  /** Rend à la carte graphique les grandes images de la photo ; elles se reforment à la suivante, sans recompiler. */
  liberer() { for (const c of [...this.acc, this.pre, this.passe, this.ao, this.ombreDome?.shadowMap]) c?.setSize(1, 1); }
  /** Rétablit caméra et soleil (l'image accumulée reste affichable) */
  arreter() {
    if (!this.actif) return; this.actif = false;
    if (this.phase) this.phase.value = 0;
    const c = this.camera, b = this.base;
    c.position.copy(b.pos); c.quaternion.copy(b.quat); c.aspect = b.aspect;
    if (b.vue) c.setViewOffset(b.vue.fullWidth, b.vue.fullHeight, b.vue.offsetX, b.vue.offsetY, b.vue.width, b.vue.height); else c.clearViewOffset();
    c.updateProjectionMatrix(); c.updateMatrixWorld();
    this.soleil.position.copy(b.solPos); this.soleil.target.position.copy(b.solCible); this.soleil.target.updateMatrixWorld(); this.soleil.updateMatrixWorld();
    cadrerOmbre(this.soleil, this.boite, { direction: this.dirSoleil });
  }
}

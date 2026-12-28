// ─────────────────────────────────────────────────────────────────────────────
// Atmosphère : diffusion de Rayleigh, aérosols et ozone, avec la diffusion multiple
// approchée d'après Hillaire (2020). Tout est calculé une fois par le processeur :
// la couleur du soleil au sol, la table du ciel et l'éclairement ambiant sortent du
// même calcul, ils sont donc cohérents entre eux par construction.
//
// Unités : le soleil hors atmosphère vaut 1 (éclairement perpendiculaire). `echelle`
// ramène ensuite l'ensemble à une exposition photographique.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import { tours } from './lointain-outils.js';
import { Fn, Loop, If, Break, vec2, vec3, float, int, abs, acos, asin, atan, dot, exp, max, mix, normalize, pow, smoothstep, sqrt, screenCoordinate } from 'three/tsl';

const RAYON = 6360, SOMMET = 100; // km
// Coefficients par km aux longueurs d'onde 680, 550 et 440 nm
const RAYLEIGH = [5.802e-3, 13.558e-3, 33.1e-3], OZONE = [0.65e-3, 1.881e-3, 0.085e-3];
const H_RAYLEIGH = 8;
const NA = 64, NE = 48; // table : azimuts (0 à π depuis le soleil) × élévations (resserrées à l'horizon)

const hg = (c, g) => (1 - g * g) / (4 * Math.PI * Math.pow(1 + g * g - 2 * g * c, 1.5));
const rayleigh = c => (3 / (16 * Math.PI)) * (1 + c * c);

/** Lobes de diffusion des aérosols : un fond large et une auréole serrée autour du soleil. */
const LOBES = { large: 0.62, serre: 0.90, part: 0.30 };
const phaseAerosols = c => hg(c, LOBES.large) * (1 - LOBES.part) + hg(c, LOBES.serre) * LOBES.part;

export class Atmosphere {
  /**
   * @param {object} o
   * @param {THREE.Vector3} o.dirSoleil  direction unitaire vers le soleil
   * @param {number} [o.masse]      allonge le trajet optique du soleil : dore la lumière sans déplacer l'astre
   * @param {number} [o.aerosols]   épaisseur optique verticale des aérosols à 550 nm (0,05 pur … 0,4 brumeux)
   * @param {number} [o.angstrom]   dépendance spectrale des aérosols (1,3 : fines particules, halo bleuté)
   */
  constructor({ dirSoleil, masse = 1, aerosols = 0.15, angstrom = 1.3, hAerosols = 1.4, albedoSol = 0.22 }) {
    this.dir = dirSoleil.clone().normalize();
    this.sinSoleil = Math.max(this.dir.y, 0.03);
    this.masse = masse;
    this.H = hAerosols;
    const spectre = [680, 550, 440].map(l => Math.pow(l / 550, -angstrom));
    this.extA = spectre.map(s => s * aerosols / hAerosols);
    this.difA = this.extA.map(e => e * 0.93); // albédo de diffusion simple
    this.albedoSol = albedoSol;
    this.#transmissions();
    this.#diffusionMultiple();
    this.#table();
  }

  densites(h) {
    return [Math.exp(-h / H_RAYLEIGH), Math.exp(-h / this.H), Math.max(0, 1 - Math.abs(h - 25) / 15)];
  }

  /** Transmission vers le soleil, tabulée selon l'altitude. */
  #transmissions() {
    const N = 40, s = this.sinSoleil;
    this.tSoleil = Array.from({ length: N + 1 }, (_, i) => {
      const h0 = SOMMET * (i / N) ** 3, r0 = RAYON + h0, b = r0 * s;
      const long = -b + Math.sqrt(b * b + (RAYON + SOMMET) ** 2 - r0 * r0), tau = [0, 0, 0];
      let prec = 0;
      for (let k = 1; k <= 32; k++) {
        const x = long * (k / 32) ** 2, m = (x + prec) / 2, dx = x - prec; prec = x;
        const h = Math.sqrt(r0 * r0 + m * m + 2 * r0 * m * s) - RAYON, d = this.densites(h);
        for (let c = 0; c < 3; c++) tau[c] += dx * (RAYLEIGH[c] * d[0] + this.extA[c] * d[1] + OZONE[c] * d[2]);
      }
      return tau.map(t => Math.exp(-t * this.masse));
    });
    this.nT = N;
  }
  versSoleil(h) {
    const x = Math.min(Math.cbrt(Math.max(h, 0) / SOMMET), 0.9999) * this.nT, i = Math.floor(x), f = x - i;
    const a = this.tSoleil[i], b = this.tSoleil[i + 1];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
  }

  /** Lumière diffusée plus d'une fois, supposée isotrope, tabulée selon l'altitude. */
  #diffusionMultiple() {
    const alts = [0, 0.4, 1, 2, 4, 7, 11, 17, 30, 60];
    this.multiple = alts.map(h0 => {
      const r0 = RAYON + h0, somme = [0, 0, 0], retour = [0, 0, 0]; let poids = 0;
      for (let i = 0; i < 10; i++) {
        const mu = -0.9 + 0.2 * i, disc = r0 * r0 * (mu * mu - 1);
        const auSol = mu < 0 && disc + RAYON * RAYON > 0;
        const long = auSol ? -r0 * mu - Math.sqrt(disc + RAYON * RAYON) : -r0 * mu + Math.sqrt(disc + (RAYON + SOMMET) ** 2);
        const tr = [1, 1, 1]; let prec = 0;
        for (let k = 1; k <= 14; k++) {
          const x = long * (k / 14) ** 2, m = (x + prec) / 2, dx = x - prec; prec = x;
          const h = Math.max(0, Math.sqrt(r0 * r0 + m * m + 2 * r0 * m * mu) - RAYON), d = this.densites(h), ts = this.versSoleil(h);
          for (let c = 0; c < 3; c++) {
            const dif = RAYLEIGH[c] * d[0] + this.difA[c] * d[1], ext = RAYLEIGH[c] * d[0] + this.extA[c] * d[1] + OZONE[c] * d[2];
            const T = Math.exp(-ext * dx), part = ext > 1e-9 ? tr[c] * dif * (1 - T) / ext : 0;
            somme[c] += part * ts[c] / (4 * Math.PI); retour[c] += part; tr[c] *= T;
          }
        }
        if (auSol) for (let c = 0; c < 3; c++) somme[c] += tr[c] * this.albedoSol / Math.PI * this.versSoleil(0)[c] * this.sinSoleil;
        poids++;
      }
      return somme.map((s, c) => (s / poids) / (1 - retour[c] / poids));
    });
    this.alts = alts;
  }
  secondaire(h) {
    const { alts, multiple } = this; let i = 0; while (i < alts.length - 2 && h > alts[i + 1]) i++;
    const f = Math.min(1, Math.max(0, (h - alts[i]) / (alts[i + 1] - alts[i])));
    return multiple[i].map((a, c) => a + (multiple[i + 1][c] - a) * f);
  }

  /** Radiance du ciel vue du sol : [Rayleigh + multiple, aérosols sans leur fonction de phase]. */
  colonne(sinE, cosSoleil) {
    const r0 = RAYON + 0.05, b = r0 * sinE, long = -b + Math.sqrt(b * b + (RAYON + SOMMET) ** 2 - r0 * r0);
    const L = [0, 0, 0], A = [0, 0, 0], tr = [1, 1, 1], pR = rayleigh(cosSoleil); let prec = 0; const N = 26;
    for (let k = 1; k <= N; k++) {
      const x = long * (k / N) ** 2.4, m = (x + prec) / 2, dx = x - prec; prec = x;
      const h = Math.sqrt(r0 * r0 + m * m + 2 * r0 * m * sinE) - RAYON, d = this.densites(h), ts = this.versSoleil(h), ms = this.secondaire(h);
      for (let c = 0; c < 3; c++) {
        const sR = RAYLEIGH[c] * d[0], sA = this.difA[c] * d[1], ext = sR + this.extA[c] * d[1] + OZONE[c] * d[2];
        const T = Math.exp(-ext * dx), part = ext > 1e-9 ? tr[c] * (1 - T) / ext : 0;
        L[c] += part * (sR * pR * ts[c] + (sR + sA) * ms[c]); A[c] += part * sA * ts[c]; tr[c] *= T;
      }
    }
    return [L, A];
  }

  #table() {
    const L = new Float32Array(NA * NE * 4), A = new Float32Array(NA * NE * 4), s = this.dir.y, c = Math.sqrt(1 - s * s);
    for (let j = 0; j < NE; j++) {
      const e = (j / (NE - 1)) ** 2 * Math.PI / 2, se = Math.sin(e), ce = Math.cos(e);
      // le trajet ne dépend que de l'élévation : seule la phase de Rayleigh change avec l'azimut
      const [a0, m0] = this.colonne(se, 0), [a1] = this.colonne(se, 1);
      for (let i = 0; i < NA; i++) {
        const cg = se * s + ce * c * Math.cos(i / (NA - 1) * Math.PI), k = (j * NA + i) * 4;
        for (let q = 0; q < 3; q++) { L[k + q] = a0[q] + (a1[q] - a0[q]) * cg * cg; A[k + q] = m0[q]; }
        L[k + 3] = A[k + 3] = 1;
      }
    }
    this.L = L; this.A = A;
  }

  /** Radiance du ciel dégagé dans une direction (sans le disque solaire). */
  radiance(d) {
    const e = Math.asin(Math.min(1, Math.max(0, d.y))), y = Math.sqrt(e / (Math.PI / 2)) * (NE - 1);
    const lh = Math.hypot(d.x, d.z) * Math.hypot(this.dir.x, this.dir.z), ca = lh > 1e-6 ? (d.x * this.dir.x + d.z * this.dir.z) / lh : 1;
    const x = Math.acos(Math.min(1, Math.max(-1, ca))) / Math.PI * (NA - 1), i = Math.min(NA - 2, Math.floor(x)), j = Math.min(NE - 2, Math.floor(y)), fx = x - i, fy = y - j;
    const lire = (t, q) => { const k = (j * NA + i) * 4 + q; return (t[k] * (1 - fx) + t[k + 4] * fx) * (1 - fy) + (t[k + NA * 4] * (1 - fx) + t[k + NA * 4 + 4] * fx) * fy; };
    const p = phaseAerosols(d.dot(this.dir));
    return [0, 1, 2].map(q => lire(this.L, q) + lire(this.A, q) * p);
  }

  /** Couleur et éclairement perpendiculaire du soleil au sol. */
  get soleil() { return this.versSoleil(0.05); }

  /** Table du ciel pour le GPU : moitié basse Rayleigh, moitié haute aérosols. */
  texture() {
    const t = new Uint16Array(NA * NE * 2 * 4), f = THREE.DataUtils.toHalfFloat;
    for (let i = 0; i < NA * NE * 4; i++) { t[i] = f(this.L[i]); t[NA * NE * 4 + i] = f(this.A[i]); }
    const tex = new THREE.DataTexture(t, NA, NE * 2, THREE.RGBAFormat, THREE.HalfFloatType);
    tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.name = 'Table du ciel'; tex.needsUpdate = true;
    return tex;
  }
}

// ── Peinture du ciel (GPU) ───────────────────────────────────────────────────
const COUCHE = 0.44, EXTINCTION = 34; // cumulus : épaisseur de la couche et extinction, l'altitude de leur base (un kilomètre et demi) étant l'unité
const PAS = 44;                       // traversée de la couche
const VERS_SOLEIL = [[0.02, 0.04], [0.06, 0.05], [0.13, 0.09], [0.26, 0.16], [0.48, 0.24]]; // sondages vers le soleil : distance, longueur représentée

/**
 * Radiance du ciel, nuages compris, pour une direction du repère ville. Le disque solaire
 * n'y est pas : seule son auréole, portée par les aérosols, y figure.
 * @param {object} c  uniformes : S, echelle, Ehaut (éclairement du soleil à l'altitude des nuages), nuages (cumulus, cirrus, voile, graine), voileCouleur
 */
export function radianceCiel(c, table, B) {
  const g = c.nuages.w, lobe = (u, k) => pow(float(1 + k * k).sub(u.mul(2 * k)), -1.5).mul((1 - k * k) / (4 * Math.PI));
  const phase = u => lobe(u, LOBES.large).mul(1 - LOBES.part).add(lobe(u, LOBES.serre).mul(LOBES.part));

  /** Bruit de valeur en volume : deux coupes du bruit plan. */
  const volume = Fn(([p]) => {
    const k = p.y.floor().toVar(), f = p.y.sub(k), coupe = i => B.lisse(p.xz.add(i.mul(vec2(37.19, 17.83))));
    return mix(coupe(k), coupe(k.add(1)), f.mul(f).mul(f.mul(-2).add(3)));
  }, { p: 'vec3', return: 'vec4' });
  /** Enveloppe des cumulus au point P (P.y : hauteur au-dessus de la base) : positive dedans. L'étendue vient d'un bruit plan, le bombé des sommets de la hauteur. */
  const enveloppe = Fn(([P]) => {
    const q = P.xz.mul(1.4).add(g.mul(1.7)), h = P.y.div(COUCHE), amas = B.lisse(q.mul(0.33).add(g.mul(5))).x.sub(0.5).mul(0.32); // des trouées et des amas
    return B.fractal(q, 3, 0.40).x.add(amas).sub(float(0.78).sub(c.nuages.x.mul(0.35))).sub(h.mul(h).mul(0.24).add(h.mul(0.05)));
  }, { P: 'vec3', return: 'float' });
  /** Bourgeons : saillies rondes, creux aigus, à toutes les échelles comme sur un chou-fleur. */
  const bourgeon = (P, k) => abs(volume(P.mul(k)).sub(0.5)).mul(2).sub(0.33);

  return Fn(([d]) => {
    const S = c.S, y = d.y.max(0), e = asin(y.min(1)), cs = dot(d, S).toVar();
    const az = acos(dot(normalize(d.xz.add(1e-5)), normalize(S.xz.add(1e-5))).clamp(-1, 1)).div(Math.PI);
    const uv = vec2(az.mul(NA - 1).add(0.5).div(NA), sqrt(e.div(Math.PI / 2)).mul(NE - 1).add(0.5).div(2 * NE));
    const pur = table.sample(uv).level(0).rgb.add(table.sample(uv.add(vec2(0, 0.5))).level(0).rgb.mul(phase(cs))).mul(c.echelle).toVar();
    const L = pur.toVar();

    // cirrus : fibres de glace étirées par le vent d'altitude, par bancs, translucides ; à peine courbées, jamais repliées
    const q = d.xz.div(y.add(0.16)).toVar(), q1 = vec2(q.x.mul(0.94).add(q.y.mul(0.34)), q.y.mul(0.94).sub(q.x.mul(0.34))).add(g.mul(3)).toVar();
    const banc = B.fractal(q1.mul(vec2(0.55, 1.1)), 4).toVar(), travers = q1.y.add(B.lisse(q1.mul(0.55)).y.mul(1.2)).add(B.lisse(q1.mul(1.7)).y.mul(0.16)).toVar();
    const fibres = B.fractal(vec2(q1.x.mul(1.1), travers.mul(4.5)), 4, 0.62).x.mul(0.65).add(B.fractal(vec2(q1.x.mul(3.1), travers.mul(23)), 3, 0.6).x.mul(0.35));
    const givre = smoothstep(0.50, 0.82, banc.x.mul(0.62).add(fibres.mul(0.45))).mul(smoothstep(0.02, 0.30, y)).mul(c.nuages.y);
    L.assign(mix(L, c.Ehaut.mul(lobe(cs, 0.7).mul(0.9).add(0.17)).add(pur.mul(0.8)), givre));

    // cumulus : traversée de la couche. La lumière du soleil y arrive par deux voies : presque droite, vers l'avant (le liseré des
    // nuages à contre-jour), ou diffusée mille fois, et elle ne s'éteint alors que lentement avec l'épaisseur franchie.
    const vu = float(1).toVar(), lum = vec3(0).toVar(), oblique = float(1).div(y.add(0.05)).toVar(), pas = oblique.mul(COUCHE / PAS).toVar();
    const trame = B.tirage(screenCoordinate.x, screenCoordinate.y).x.toVar(), avant = lobe(cs, 0.82).toVar(); // la trame décale les pas d'un pixel à l'autre : pas de strates visibles
    Loop({ start: int(0), end: tours(PAS), type: 'int' }, ({ i }) => {
      const h = float(i).add(trame).div(PAS).toVar(), haut = h.mul(COUCHE), P = vec3(d.x.mul(haut.add(1)).mul(oblique), haut, d.z.mul(haut.add(1)).mul(oblique)).toVar(), f = enveloppe(P).toVar();
      If(f.greaterThan(-0.10), () => {
        f.addAssign(bourgeon(P.add(6.3), 2.3).x.mul(0.10).add(bourgeon(P, 4.6).x.mul(0.19)).add(bourgeon(P.add(3.7), 9.7).x.mul(0.110)).add(bourgeon(P.add(9.1), 22).x.mul(0.058)).mul(h.mul(0.8).add(0.35)).sub(smoothstep(0.05, -0.05, f).mul(0.05))); // les bords s'effilochent sans semer de miettes
        const D = smoothstep(0, 0.05, f).mul(smoothstep(0, 0.05, h)).toVar();
        If(D.greaterThan(0.01), () => {
          const tau = float(0).toVar();
          for (const [s, l] of VERS_SOLEIL) { const Q = P.add(S.mul(s)).toVar(); tau.addAssign(smoothstep(-0.02 - s * 0.10, 0.05 + s * 0.40, enveloppe(Q).add(bourgeon(Q, 4.2).x.mul(0.15))).mul(l)); } // plus c'est loin, plus la lecture est floue : ni paliers ni bandes
          tau.mulAssign(EXTINCTION);
          const soleil = c.Ehaut.mul(float(0.30).div(tau.mul(0.34).add(1)).add(avant.mul(exp(tau.mul(-0.4))))), ciel = c.voileCouleur.mul(h.mul(0.9).add(0.15)).add(pur.mul(0.55));
          const a = exp(D.mul(pas).mul(-EXTINCTION)).oneMinus().toVar();
          lum.addAssign(soleil.add(ciel).mul(a).mul(vu)); vu.mulAssign(a.oneMinus());
          If(vu.lessThan(0.02), () => { Break(); });
        });
      });
    });
    const loin = exp(oblique.mul(-0.085)), dense = vu.oneMinus().mul(smoothstep(0.012, 0.09, y)); // perdus dans la brume à l'horizon
    L.assign(mix(L, mix(pur, lum.div(max(vu.oneMinus(), 1e-3)), loin), dense));

    // couche de stratus : luminance d'un ciel couvert, trois fois plus claire au zénith
    const gris = B.fractal(d.xz.div(y.add(0.22)).mul(0.55).add(g), 5, 0.55).x;
    const couvert = c.voileCouleur.mul(y.mul(2).add(1).div(3)).mul(gris.sub(0.5).mul(1.5).add(1)).mul(pow(max(cs, 0), 6).mul(0.5).add(1));
    L.assign(mix(L, couvert, c.nuages.z));
    return L.max(0);
  });
}
/** Lecture du ciel déjà peint (hémisphère supérieur). */
export const lireCiel = peint => Fn(([d]) => peint.sample(vec2(atan(d.z, d.x).mul(1 / (2 * Math.PI)).add(0.5), asin(d.y.clamp(0, 1)).mul(2 / Math.PI))).level(0).rgb);

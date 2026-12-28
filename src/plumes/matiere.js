// ─────────────────────────────────────────────────────────────────────────────
// Matière des plumes.
//
// Base : modèle physique de Three (mélanine, reflet de kératine). S'y ajoutent :
//   • un lobe IRISÉ — les barbules du cou sont de petites lamelles plates couvertes d'un film
//     de kératine d'environ 0,6 µm. Leur réflectance, calculée longueur d'onde par longueur
//     d'onde, est lue dans une table F(V·H, épaisseur) ; une distribution GGX anisotrope la
//     répartit, large dans le sens de la barbe, étroite dans celui de la barbule. La couleur ne
//     dépend que de l'angle entre lumière et regard : le relief ne fait qu'allumer ou éteindre
//     des brins, il ne les colore jamais ;
//   • une TRANSMISSION : le vexille est mince, le soleil passe au travers.
//
// Bords : l'alpha des mips EST la couverture. Sous MSAA on l'écrit tel quel (alphaToCoverage) ;
// ailleurs on découpe, par seuil net (occlusion) ou par seuil bruité (accumulation).
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import {
  Fn, If, uv, texture, uniform, vec2, vec3, vec4, float, int, uint, normalize, cross, mix, abs, max, min, clamp, pow, select, sign, smoothstep, fract, floor, sin, length, luminance, context,
  normalView, normalViewGeometry, positionView, positionViewDirection, positionWorld, TBNViewMatrix, cameraWorldMatrix, normalWorldGeometry, normalMap,
  D_GGX_Anisotropic, V_GGX_SmithCorrelated_Anisotropic, pmremTexture, materialEnvIntensity, interleavedGradientNoise, screenCoordinate, frameId, frontFacing,
} from 'three/tsl';

/** Réglages partagés, modifiables en direct. */
export function reglagesPlumes() {
  return {
    dirSoleil: uniform(new THREE.Vector3(0.5, 0.6, 0.6).normalize()),
    relief: uniform(1.0),
    biaisOmbre: uniform(0.0025), // 2 à 3 texels de la carte d'ombre, multiplié par un facteur propre à chaque plume
    phase: uniform(0), // décale les bruits d'une image à l'autre ; reste à 0 en temps réel
    transmission: uniform(1.0),
    bleuCiel: uniform(0.38), // part de couleur gardée par la lumière du ciel
    plancher: uniform(0.36), // part du ciel qui atteint toujours le fond des fentes
    forceIris: uniform(1.0),
    iris: {
      alphaT: uniform(0.2), // rugosité (alpha GGX) dans le sens de la barbe
      alphaB: uniform(0.065), // … et dans celui de la barbule
      mu: uniform(0.16), // bascule des barbules vers la base de la plume (rad)
      toit: uniform(0.12), // les deux rangs de barbules penchent de part et d'autre de la barbe
      roulisPaquet: uniform(0.12), // roulis aléatoire d'un paquet de barbes
      roulisBarbe: uniform(0.07), // … et d'une barbe
      bascule: uniform(new THREE.Vector2(0.24, 0.11)), // orientation propre à chaque plume : certaines s'allument, d'autres s'éteignent
      force: uniform(2.2), direct: uniform(1), ciel: uniform(0.28), saturation: uniform(1.2), // les brins voisins se renvoient leur couleur : elle se creuse
      neutre: uniform(0.015), neutreCiel: uniform(0.08), // part non colorée : rameaux, crochets, tranches
      paleur: uniform(1.0), pourpre: uniform(0.35), vert: uniform(0.55), // pour ternir les plumes pourpres, baisser `paleur` ; à 1, les deux autres sont sans effet
      voile: uniform(0.10), // part du reflet blanc de base conservée sous le film
    },
  };
}

const hache = x => fract(sin(x.mul(127.1)).mul(43758.5453));
/** Bruit 1D à paliers doux dans [−1, 1] : une valeur par paquet de barbes. */
const bruitPaliers = x => { const i = floor(x), f = smoothstep(0.42, 0.58, fract(x)); return mix(hache(i), hache(i.add(1)), f).mul(2).sub(1); };

class ModelePlume extends THREE.PhysicalLightingModel {
  constructor(materiau, ...options) { super(...options); this.m = materiau; }

  start(builder) {
    const m = this.m;
    this.transmise = m.couleurTransmiseNode.toVar('couleurTransmise');
    if (m.irise) {
      const R = m.reglagesIris, { barbe, rang, paquet, hb, netBarbe, netPaquet } = m.barbule;
      const p = vec2(barbe.y.negate(), barbe.x); // en travers de la barbe = axe des barbules
      const roulis = rang.mul(R.toit).add(hb.sub(0.5).mul(2).mul(R.roulisBarbe)).mul(netBarbe).add(bruitPaliers(paquet).mul(R.roulisPaquet).mul(netPaquet));
      this.N = normalize(TBNViewMatrix.mul(vec3(p.mul(roulis).sub(barbe.mul(R.mu)).add(m.barbule.bascule.mul(R.bascule)), 1))).toVar('nBarbule');
      const t = TBNViewMatrix.mul(vec3(barbe, 0));
      this.T = normalize(t.sub(this.N.mul(t.dot(this.N)))).toVar('tBarbule'); // sens large du lobe
      this.B = cross(this.N, this.T).toVar('bBarbule');
      this.aT = R.alphaT.toVar('aT');
      // motif plus fin qu'un pixel : sa dispersion d'orientation passe dans la rugosité (alpha² ≈ 2 σ²)
      const s2 = R.toit.pow2().add(R.roulisBarbe.pow2().div(3)).mul(netBarbe.oneMinus()).add(R.roulisPaquet.pow2().div(3).mul(netPaquet.oneMinus()));
      this.aB = R.alphaB.pow2().add(s2.mul(2)).sqrt().toVar('aB');
      this.F = m.forceIrisNode.mul(R.force).toVar('forceBarbule');
      this.film = m.epaisseurIrisNode.toVar('epaisseurFilm');
      this.terne = mix(R.paleur, 1, smoothstep(R.pourpre, R.vert, this.film)).toVar('ternePourpre');
    }
    super.start(builder);
  }

  teinte(c, neutre) {
    const t0 = texture(this.m.lutIris, vec2(c.clamp(0.004, 0.996), this.film)).level(0).rgb, haut = max(t0.r, max(t0.g, t0.b)), t = t0.mul(mix(0.5, 1, smoothstep(0.35, 0.65, haut.sub(min(t0.r, min(t0.g, t0.b))).div(haut.max(1e-4)))));
    return max(mix(vec3(luminance(t)), t, this.m.reglagesIris.saturation), 0).add(neutre.mul(this.terne));
  }

  direct(donnees, builder) {
    const { lightDirection: L, lightColor, reflectedLight } = donnees, V = positionViewDirection;
    // Le vexille n'est pas un vernis : le soleil n'y fait qu'un reflet éteint, alors que le ciel, venu de partout, s'y reflète en plein.
    const avant = reflectedLight.directSpecular.toVar();
    super.direct(donnees, builder);
    reflectedLight.directSpecular.assign(mix(avant, reflectedLight.directSpecular, this.m.partEclatNode));
    // à contre-jour, le duvet des bords s'allume
    const rasant = pow(normalView.dot(V).abs().oneMinus().clamp(), 4).mul(pow(V.dot(L.negate()).clamp(), 2));
    reflectedLight.directDiffuse.addAssign(lightColor.mul(this.m.lueurNode).mul(rasant));
    if (this.m.irise) {
      const { N, T, B, aT, aB, F } = this, R = this.m.reglagesIris;
      If(F.greaterThan(0.002), () => {
        const H = L.add(V).normalize().toVar(), nl = N.dot(L).clamp().toVar(), nv = N.dot(V).abs().max(0.05).toVar();
        const D = D_GGX_Anisotropic({ alphaT: aT, alphaB: aB, dotNH: N.dot(H).clamp(), dotTH: T.dot(H), dotBH: B.dot(H) });
        const G = V_GGX_SmithCorrelated_Anisotropic({ alphaT: aT, alphaB: aB, dotTV: T.dot(V), dotBV: B.dot(V), dotTL: T.dot(L), dotBL: B.dot(L), dotNV: nv, dotNL: nl });
        // À contre-jour, les rangs voisins se font de l'ombre et le film ne renvoie plus qu'une lueur : l'éclat y est plafonné bien plus bas.
        const vh = V.dot(H).toVar(), horizon = smoothstep(0.05, 0.35, normalViewGeometry.dot(L)).mul(smoothstep(0.22, 0.55, vh));
        const plafond = mix(float(0.35), 8, smoothstep(0.5, 0.9, vh)), lobe = D.mul(G).mul(nl).mul(F).mul(R.direct).toVar();
        reflectedLight.directSpecular.addAssign(lightColor.mul(this.teinte(vh, R.neutre)).mul(lobe.div(lobe.div(plafond).add(1)).mul(horizon)));
      });
    }
    // contre-jour : diffusion enveloppée par la face arrière + pic dans l'axe du soleil
    const arriere = normalView.dot(L).negate().add(0.15).div(1.15).clamp();
    const pic = pow(V.dot(L.negate()).clamp(), 10).mul(1.4);
    reflectedLight.directDiffuse.addAssign(lightColor.mul(this.transmise).mul(arriere.mul(pic.add(1)).mul(1 / Math.PI)));
  }

  indirectDiffuse(builder) {
    // l'occlusion d'écran creuse trop les fentes entre deux ailes : un peu de ciel y descend toujours
    const ao = builder.context.ambientOcclusion; ao.assign(ao.max(this.m.aoNode.mul(this.m.reglagesPlume.plancher)));
    // les plumes voisines, la pierre et la poitrine renvoient leur part de lumière : dans l'ombre, le bleu du ciel s'atténue
    const E = builder.context.irradiance, k = this.m.reglagesPlume.bleuCiel;
    E.assign(mix(vec3(1.03, 1.0, 0.97).mul(luminance(E)), E, mix(k, 1, smoothstep(0.2, -0.5, normalWorldGeometry.y)))); // sous le ventre, la pierre dorée garde sa couleur
    super.indirectDiffuse(builder);
    if (!this.m.envPlume) return;
    const dos = normalView.negate().transformDirection(cameraWorldMatrix);
    const contre = pmremTexture(this.m.envPlume, dos, float(1)).mul(materialEnvIntensity);
    builder.context.reflectedLight.indirectDiffuse.addAssign(contre.mul(this.transmise).mul(0.6).mul(builder.context.ambientOcclusion));
  }

  indirectSpecular(builder) {
    super.indirectSpecular(builder);
    if (!this.m.irise || !this.m.envPlume) return;
    const { N, T, aT, aB, F } = this, R = this.m.reglagesIris, V = positionViewDirection, K = this.m.prises;
    If(F.greaterThan(0.002), () => {
      const somme = vec3(0).toVar(), rug = aB.sqrt().max(aT.sqrt().mul(0.6)).toVar();
      for (let k = 0; k < K; k++) { // prises en éventail sur l'axe large (quantiles de la distribution)
        const x = (k + 0.5) / K * 2 - 1;
        const H = normalize(N.add(T.mul(aT.mul(x / Math.sqrt(1 - x * x))))).toVar();
        const vh = V.dot(H).toVar(), Lr = V.negate().reflect(H).toVar(), nl = N.dot(Lr).toVar(), a2 = aT.mul(aB);
        const g1 = nl.mul(2).div(nl.add(a2.add(a2.oneMinus().mul(nl.mul(nl))).sqrt())).clamp();
        const w = g1.mul(smoothstep(-0.05, 0.2, normalViewGeometry.dot(Lr))).mul(smoothstep(0, 0.1, vh));
        somme.addAssign(pmremTexture(this.m.envPlume, Lr.transformDirection(cameraWorldMatrix), rug).mul(this.teinte(vh.clamp(), R.neutreCiel)).mul(w));
      }
      // la couverture irisée tient déjà compte de l'ombre des rangs voisins : on ne la compte pas deux fois
      builder.context.reflectedLight.indirectSpecular.addAssign(somme.div(K).mul(materialEnvIntensity).mul(F).mul(R.ciel).mul(builder.context.ambientOcclusion.div(this.m.aoNode.max(0.2)).min(1)));
    });
  }
}

export class MateriauPlume extends THREE.MeshPhysicalNodeMaterial {
  constructor({ irise = false, lut = null, env = null, reglages = null, ...params } = {}) {
    super(params);
    this.irise = irise; this.lutIris = lut; this.envPlume = env; this.reglagesPlume = reglages; this.reglagesIris = reglages?.iris;
    this.prises = 4;
    this.forceIrisNode = float(0);
    this.epaisseurIrisNode = float(0.5);
    this.barbule = null; // { barbe, rang, paquet, hb, netBarbe, netPaquet }
    this.couleurTransmiseNode = vec3(0);
    this.partEclatNode = float(1); // part du reflet du soleil conservée
    this.lueurNode = vec3(0); // clarté des bords à contre-jour
  }
  setupLightingModel() {
    return new ModelePlume(this, this.useClearcoat, this.useSheen, this.useIridescence, this.useAnisotropy, this.useTransmission, this.useDispersion, this.useRetroreflection, this.useDiffuseRoughness);
  }
  customProgramCacheKey() { return super.customProgramCacheKey() + (this.irise ? '|iris' + this.prises : ''); }
}

/**
 * Construit le matériau d'une famille de plumes.
 * @param {object} o
 * @param {import('./plumage.js').Plumage} o.plumage
 * @param {{A:THREE.Texture,B:THREE.Texture}} o.atlas  famille de l'atlas (petites ou grandes)
 */
export function creerMateriauPlume({ plumage, atlas, taille, iris = false, lut = null, env = null, reglages }) {
  const m = new MateriauPlume({ irise: iris, lut, env, reglages, side: THREE.DoubleSide });
  m.name = `Plumes${iris ? ' irisées' : ''}`;
  const R = reglages;
  const D = k => plumage.donnee(k);
  const d6 = D(6), d7 = D(7), d8 = D(8), d9 = D(9), d11 = D(11), d12 = D(12), d13 = D(13), d14 = D(14);
  const code = int(d8.x).toVar('codeCouche');
  const miroir = code.bitAnd(1).equal(1).toVar('plumeMiroir');
  const couche = code.shiftRight(1).toVar('coucheAtlas');
  const u0 = uv();
  const uvP = vec2(select(miroir, u0.x.oneMinus(), u0.x), u0.y).toVar('uvPlume');
  const A = texture(atlas.A, uvP).depth(couche).toVar('atlasA');
  const B = texture(atlas.B, uvP).depth(couche).toVar('atlasB');
  const a = u0.x.mul(2).sub(1), t = u0.y;
  const g = uvP.mul(vec2(...taille)), tpp = max(length(g.dFdx()), length(g.dFdy())).max(1e-4).toVar('texelsParPixel');

  // ── Découpe ────────────────────────────────────────────────────────────────
  // En réduction l'alpha des mips est déjà la couverture ; on ne l'affûte qu'en agrandissement.
  // Vue de biais, une même barbe cache davantage : l'opacité suit l'épaisseur traversée. Sans cela, le contour de l'oiseau serait ajouré.
  const facette = normalize(cross(positionView.dFdx(), positionView.dFdy())).dot(positionViewDirection).abs().max(0.22);
  // L'aile ouverte n'a qu'une épaisseur devant le ciel, et le bas de l'aile pliée ne montre que des primaires : là, les fentes du vexille se referment, il ne reste qu'une encoche au bord.
  const vexille = Fn(() => {
    const c = A.x.toVar(), prim = atlas.couches.primaire, ferme = prim ? select(couche.lessThan(prim[0] + prim[1]), 1, plumage.aile.y) : plumage.aile.y;
    If(ferme.greaterThan(0), () => { c.assign(max(c, smoothstep(0.52, 0.66, texture(atlas.A, uvP).depth(couche).level(Math.log2(taille[1]) - 7).x).mul(ferme))); });
    return c;
  })();
  const couverture = pow(vexille.sub(0.5).mul(max(float(1).div(tpp), 1)).add(0.5).clamp().oneMinus(), float(1).div(facette)).oneMinus().toVar('couverturePlume');
  const pixel = screenCoordinate.xy.floor(), phase = float(frameId.mod(uint(64))).add(R.phase);
  // Sous MSAA, deux plumes de même couverture masquent les mêmes échantillons : le fond passerait à travers dix couches. Chacune a donc la sienne, un peu décalée.
  const etagee = couverture.add(d6.w.sub(0.35).mul(couverture.mul(couverture.oneMinus()))).clamp();
  const colorer = rgb => Fn((_, builder) => {
    const mode = builder.context.decoupe ?? (builder.renderer.currentSamples > 0 ? null : 'bruit');
    if (mode === 'nette') couverture.lessThan(0.5).discard();
    else if (mode === 'bruit') couverture.lessThanEqual(interleavedGradientNoise(pixel.add(phase.mul(5.588238))).mul(0.98).add(0.01)).discard();
    return vec4(rgb, mode ? 1 : etagee);
  })();
  m.alphaToCoverage = true; // surtout pas d'alphaTest en plus : il durcirait l'alpha
  // ombre : seuil tramé, la lecture filtrée de la carte rend l'ombre partielle des barbes fines
  m.maskShadowNode = A.x.greaterThan(interleavedGradientNoise(pixel.add(R.phase.mul(5.588238))).mul(0.9).add(0.05));

  // ── Couleur ────────────────────────────────────────────────────────────────
  const visible = d11.y, ombre = abs(d13.x).toVar('ombreBase'), fin = select(d13.x.lessThan(0), mix(float(0.45), 0.12, smoothstep(0.05, 0.5, d8.y)), 0.82); // ombre négative : dégradé court, au ras de la plume qui recouvre
  const ombrePlume = Fn(() => { // occlusion par les rangs voisins
    const v = smoothstep(visible.sub(mix(float(0.12), 0.18, smoothstep(0.05, 0.5, d8.y))), mix(visible, 1, fin), t);
    const cotes = pow(abs(a), 3).mul(smoothstep(0.55, 1, t).oneMinus()).mul(ombre.oneMinus()).mul(0.6).oneMinus();
    const creux = mix(float(1).sub(d13.y.mul(0.28)), 1, A.y);
    const bords = smoothstep(0.45, 1, abs(a)).mul(smoothstep(0.90, 1, t).oneMinus()).mul(0.7).mul(smoothstep(0.05, 0.5, d8.y)).oneMinus();
    return mix(ombre, 1, v).mul(min(cotes, bords)).mul(creux);
  })().toVar('ombrePlume');

  // Le motif suit en partie les barbes : d'où ses bords déchiquetés, à une barbe près.
  // Les barres restent parallèles à la ligne des pointes, d'une plume à l'autre.
  const y = mix(t, B.z, d12.z).add(A.z.sub(0.5).mul(d13.w)).sub(a.mul(d14.w).mul(t.mul(t).oneMinus())).toVar('ordonneeMotif');
  const bande = smoothstep(d9.x.sub(d9.z), d9.x.add(d9.z), y).mul(smoothstep(d9.y.sub(d9.z), d9.y.add(d9.z), y).oneMinus().max(select(d9.x.lessThan(-1), smoothstep(0.36, 0.44, mix(t, B.z, 0.7)).oneMinus(), 0))).mul(d9.w).toVar('bandeSombre');
  const albedo = Fn(() => {
    const col = mix(d6.rgb, d7.rgb, smoothstep(d7.w, 1.0, y)).toVar();
    // d'une plume à l'autre, la barre est plus ou moins passée ; brune en son milieu, elle fonce vers son bord arrière
    const noir = vec3(0.0108, 0.0100, 0.0102).mul(d6.w.mul(0.9).add(0.75)).mul(mix(0.65, 1.7, smoothstep(0.02, 0.24, d9.y.sub(y))));
    col.assign(mix(col, noir, bande));
    const externe = smoothstep(0.0, 0.02, A.w.oneMinus().mul(float(select(miroir, a, a.negate())).sub(0.12))); // vexille étroit
    col.assign(mix(col, vec3(0.72, 0.74, 0.76), externe.mul(d12.x).mul(smoothstep(0.10, 0.25, t)).mul(smoothstep(d9.x.sub(d9.z), d9.x.add(d9.z), y).oneMinus())));
    const lisere = mix(select(d13.x.lessThan(0), col.mul(vec3(0.70, 0.64, 0.59)), col.mul(1.35).add(0.05)), vec3(0.026, 0.0225, 0.0212), bande);              // barbes libres du bord : usées et un peu brunies sur les couvertures, plus claires ailleurs
    const usure = bruitPaliers(t.mul(11).add(d6.w.mul(57)).add(sign(a).mul(5.3))).mul(0.45).add(0.55); // le liseré s'interrompt et varie le long du bord
    col.assign(mix(col, lisere, smoothstep(0.05, 0.7, B.w).mul(d12.y).mul(usure).mul(bande.mul(0.35).oneMinus())));
    const nuage = bruitPaliers(B.z.mul(9).add(d6.w.mul(83)).add(sign(a).mul(17.3))).mul(0.045); // d'un paquet de barbes à l'autre, un soupçon de ton
    col.mulAssign(mix(float(1).sub(d13.y.mul(0.2)), 1.06, A.y).mul(A.z.sub(0.5).mul(d13.y).mul(0.20).add(1)).mul(nuage.add(1)));
    col.assign(mix(col, mix(col.mul(1.3).add(0.033), col.mul(0.35), d12.w), A.w.mul(0.6)));
    // revers de l'aile ouverte, sans barres : couvertures presque blanches, rémiges d'un gris moyen au rachis pâle, plus sombres au bout ; une sous-alaire entrevue du dehors est grise comme l'aile
    const revers = mix(mix(vec3(0.60, 0.62, 0.65), mix(vec3(0.33, 0.34, 0.36), vec3(0.12, 0.12, 0.13), smoothstep(0.3, 1, t)), smoothstep(-0.8, 0.1, d13.x)), vec3(0.62, 0.62, 0.60), A.w.mul(0.45)).mul(A.z.sub(0.5).mul(d13.y).mul(0.20).add(1)).mul(nuage.add(1));
    const dos = select(frontFacing, 0, plumage.aile.w); col.assign(mix(col, select(dos.lessThan(0), vec3(0.147, 0.174, 0.209), revers), dos.abs()));
    return col.mul(mix(ombrePlume.sqrt(), ombrePlume, smoothstep(0.05, 0.5, d8.y))).mul(smoothstep(0.35, 1, plumage.sousCou).mul(0.78).oneMinus()); // le cou renversé pose son ombre sur l'aile qu'il recouvre
  })();
  m.colorNode = colorer(albedo);
  m.aoNode = iris ? ombrePlume : mix(ombrePlume, 1, select(d13.x.lessThan(0).and(d13.y.lessThan(0.3)), 0.8, 0)); // sur l'aile (plumes peu contrastées), la couleur la porte déjà : comptée deux fois, chaque couverture se détacherait comme une tuile dès que le soleil n'y est plus
  m.roughnessNode = d8.w.add(A.y.oneMinus().mul(0.12)).clamp(0.2, 1);
  const clarte = smoothstep(0.04, 0.2, luminance(d6.rgb));
  m.specularIntensityNode = mix(mix(float(1.6), 0.6, clarte), 1.1, bande).mul(ombrePlume.mul(0.7).add(0.3)); // plus de 1 : les barbes, en tuyaux d'orgue, ramassent le ciel de tous côtés
  m.partEclatNode = mix(mix(float(0.10), 0.83, clarte), 0.06, bande); // la mélanine dense des rémiges et des barres éteint l'éclat du soleil
  m.lueurNode = albedo.sqrt().mul(0.38);
  const relief = vec2(B.x.sub(0.5).mul(select(miroir, -1, 1)), B.y.sub(0.5)).toVar('reliefPlume');
  // Sur le contour, on aperçoit le revers de quelques pointes : vues par la tranche, elles gardent l'éclairement de leur face, comme leurs voisines.
  m.normalNode = Fn(() => {
    const n = normalMap(vec3(relief.add(0.5), 1), vec2(R.relief.mul(d13.z))).toVar(), V = positionViewDirection, nv = n.dot(V);
    return select(frontFacing, n, normalize(mix(V.mul(nv.mul(2)).sub(n), n, smoothstep(0.25, 0.75, nv))));
  })();

  // ── Transmission ───────────────────────────────────────────────────────────
  // Les barres, chargées de mélanine, ne laissent presque rien passer.
  m.couleurTransmiseNode = d6.rgb.mul(bande.mul(0.94).oneMinus()).mul(d11.z).mul(A.w.mul(0.7).oneMinus()).mul(R.transmission);

  // ── Iridescence ────────────────────────────────────────────────────────────
  if (iris) {
    const cote = sign(a);
    const force = d8.y.mul(mix(float(0.35), 1.8, pow(fract(d6.w.mul(51.7)), 1.5))).mul(A.w.mul(0.85).oneMinus()).mul(smoothstep(visible.sub(0.34), visible.sub(0.02), t)).mul(mix(float(0.55), 1.1, A.y)).mul(ombrePlume).toVar('couvertureIrisee');
    m.forceIrisNode = force.mul(R.forceIris);
    const nm = d8.z.add(A.z.sub(0.5).mul(14)).add(t.sub(0.75).mul(-22)).add(abs(a).mul(-8));
    m.epaisseurIrisNode = nm.sub(480).div(200).clamp(0.003, 0.997);
    // les barbes s'écartent du rachis puis se redressent, presque parallèles ; les barbules leur sont à peu près perpendiculaires
    const barbe = normalize(vec2(cote, abs(a).mul(5).add(3))).toVar('axeBarbe');
    m.barbule = {
      barbe, hb: A.z, bascule: vec2(fract(d6.w.mul(13.7)), fract(d6.w.mul(29.3))).mul(2).sub(1),
      rang: clamp(relief.dot(vec2(barbe.y.negate(), barbe.x)).mul(7), -1, 1),
      paquet: B.z.mul(10).add(d6.w.mul(83)).add(cote.mul(17.3)),
      // une barbe couvre environ 7 texels, un paquet 21 : ils se fondent dans la rugosité avant de devenir plus fins qu'un pixel
      netBarbe: smoothstep(1.4, 4.5, tpp).oneMinus().toVar('netBarbe'),
      netPaquet: smoothstep(9, 34, tpp).oneMinus().toVar('netPaquet'),
    };
    // le film EST la surface de la barbule : on retire le reflet blanc générique là où il opère
    m.specularIntensityNode = mix(0.55, R.iris.voile.mul(0.55), smoothstep(0, 0.6, d8.y)).mul(ombrePlume.mul(0.7).add(0.3)); m.partEclatNode = float(1);
  }

  // ── Géométrie ──────────────────────────────────────────────────────────────
  m.positionNode = plumage.position;
  // Lecture d'ombre décalée vers le soleil : une plume ne s'ombre pas elle-même, et celles d'une même
  // nappe (poitrine, couvertures) ne se découpent pas en écailles sous une lumière rasante.
  m.positionOmbre = dir => { // reprise en mode photo pour chaque direction du ciel
    const face = normalWorldGeometry.dot(dir).toVar(), portee = d14.z.mul(mix(0.15, 1, smoothstep(-0.3, 0, face))); // au dos du soleil, l'oiseau est opaque : la lecture ne traverse ni la patte ni la queue
    return positionWorld.add(normalWorldGeometry.mul(sign(face)).mul(R.biaisOmbre.mul(d14.y))).add(dir.mul(portee.add(plumage.soulevement.mul(0.42))));
  };
  m.receivedShadowPositionNode = m.positionOmbre(R.dirSoleil);

  // ── Pré-passe de profondeur : même sommet, même découpe, aucune couleur ────
  // Le plumage empile une dizaine de couches : seules les barbes visibles sont ensuite éclairées.
  const pre = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide });
  pre.name = m.name + ' (profondeur)';
  pre.positionNode = m.positionNode; pre.colorNode = colorer(vec3(0));
  pre.alphaToCoverage = true; pre.colorWrite = false;
  pre.contextNode = context({ invariant: true });
  m.contextNode = context({ invariant: true, shadow: null }); // les ombres de contact en espace écran strieraient le plumage
  m.depthWrite = false;
  plumage.etager(m); plumage.etager(pre);
  m.prepasse = pre;
  return m;
}

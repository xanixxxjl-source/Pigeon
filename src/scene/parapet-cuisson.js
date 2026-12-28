// ─────────────────────────────────────────────────────────────────────────────
// Cuisson de la pierre : cartes calculées sur le GPU au démarrage.
//
// La peau du parapet est développée à plat : s court le long du quai, w suit le profil
// (0 au milieu du dessus, > 0 vers le quai, < 0 vers le fleuve). Sur ce plan, la pierre
// est un champ de hauteur en millimètres, compté le long de la normale du profil.
//
//   bruit → relief et voile → habillage (parapet-pierre.js) → éclairage : normale, ciel visible et
//   ombre que le relief se porte à lui-même (seule passe refaite si le soleil bouge)
//
// Trois emprises emboîtées : B, lâche, pour tout le parapet ; A, fine (0,2 mm), autour de l'oiseau ; C, une
// loupe (0,05 ou 0,1 mm) qui se recuit là où le regard s'approche. La recette ne dépend que du lieu : d'un
// cadrage à l'autre la loupe retombe sur les mêmes grains, on ne la voit pas bouger.
// S'y ajoute ce qui ne dépend pas du lieu : le pavé de micro-relief, un bloc de calcite et un bloc
// de mie de pain à trois dimensions, la carte d'une feuille de platane.
// Les noyaux sont compilés ensemble, hors du fil principal, et servent aux trois emprises.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import { wgsl, wgslFn, uniform, texture, sampler, storageTexture, storage, globalId } from 'three/tsl';
import { BLOC, PROFIL, PIEDS, bruit, relief, voile, habillage, micro, outils, sucre, f1 } from './parapet-pierre.js';
import { OmbreObjets, lireOmbre } from './parapet-ombre.js';
import { FEUILLE, MIE, limbe, mousseDePain } from './parapet-matiere.js';

const alentour = wgsl(/* wgsl */`
// Relief au point q (mm). Hors de la fenêtre, c'est l'emprise qui l'entoure qui répond : ce qui se dresse au-delà du bord fait encore ombre.
fn pReliefAutour( H : texture_2d<f32>, HL : texture_2d<f32>, e : sampler, q : vec2<f32>, origine : vec2<f32>, mm : vec2<f32>, cadreL : vec4<f32>, niveau : f32, crans : f32 ) -> f32 {
	let uv = ( q - origine ) * mm; if ( all( abs( uv - 0.5 ) < vec2<f32>( 0.5 ) ) ) { return textureSampleLevel( H, e, uv, niveau ).x; }
	return textureSampleLevel( HL, e, ( 0.01 * q - cadreL.xy ) * cadreL.zw, max( niveau - crans, 0.0 ) ).x;
}
`);

const eclairage = wgslFn(/* wgsl */`
fn pCuireEclairage( sN : texture_storage_2d<rgba8unorm, write>, H : texture_2d<f32>, HL : texture_2d<f32>, cadreL : vec4<f32>, pasL : f32, ech : sampler,
		id : vec3<u32>, taille : vec2<f32>, origine : vec2<f32>, pas : vec2<f32>, soleil : vec3<f32>, T : texture_2d<f32>, et : sampler, u : vec4<f32>, v : vec4<f32>, s : vec4<f32>, penombre : f32 ) -> void {
	if ( f32( id.x ) >= taille.x || f32( id.y ) >= taille.y ) { return; }
	let t = vec2<i32>( id.xy ); let m = vec2<i32>( taille ) - 1; let mm = 1.0 / ( pas * taille );
	let e = textureLoad( H, min( t + vec2<i32>( 1, 0 ), m ), 0 ).x; let o = textureLoad( H, max( t - vec2<i32>( 1, 0 ), vec2<i32>( 0 ) ), 0 ).x;
	let n = textureLoad( H, min( t + vec2<i32>( 0, 1 ), m ), 0 ).x; let b = textureLoad( H, max( t - vec2<i32>( 0, 1 ), vec2<i32>( 0 ) ), 0 ).x;
	let N = normalize( vec3<f32>( ( o - e ) / ( 2.0 * pas.x ), ( b - n ) / ( 2.0 * pas.y ), 1.0 ) );
	let h0 = textureLoad( H, t, 0 ).x; let q0 = origine + ( vec2<f32>( id.xy ) + 0.5 ) * pas; let crans = log2( pasL / pas.x );
	let fins = i32( clamp( round( log( 0.2 / pas.x ) / log( 1.85 ) ), 0.0, 3.0 ) ); // la loupe ajoute des rayons plus courts, sans toucher aux autres

	let w = q0.y; let f = clamp( ( abs( w ) - PLAT ) / ARR, 0.0, 1.5707963 ) * sign( w ); let a0 = clamp( abs( w ) - PLAT, 0.0, QUART );

	// ciel visible : horizon relevé dans dix directions, à rayons croissants lus dans des mips de plus en plus flous. Au passage de l'arête, le profil se dérobe sous l'horizon.
	var ciel = 0.0;
	for ( var k = 0; k < 10; k++ ) {
		let a = ( f32( k ) + 0.3 ) * 0.6283185; let d = vec2<f32>( cos( a ), sin( a ) ); var pente = 0.0; var r = 0.35 / pow( 1.85, f32( fins ) );
		for ( var j = 0; j < 7 + fins; j++ ) {
			let da = abs( clamp( abs( w + d.y * r ) - PLAT, 0.0, QUART ) - a0 ); let chute = da / ARR * ( 0.5 * da + select( 0.0, abs( d.y * r ) - da, a0 > 0.0 && a0 < QUART ) );
			pente = max( pente, ( pReliefAutour( H, HL, ech, q0 + d * r, origine, mm, cadreL, max( 0.0, log2( r / pas.x ) - 1.6 ), crans ) - chute - h0 ) / r ); r *= 1.85;
		}
		ciel += 0.1 / ( 1.0 + pente * pente );
	}

	// soleil = ( le long du quai, profondeur, vertical ) : on marche vers lui sur le profil réel
	let Lz = soleil.y * sin( f ) + soleil.z * cos( f ); let P = pEnrouler( vec3<f32>( q0, h0 ) ); var vis = 0.0;
	if ( Lz > -0.30 ) { // passé le bord de l'ombre, les grains qui dépassent accrochent encore le soleil
		let hz = max( sqrt( max( 1.0 - Lz * Lz, 0.0 ) ), 0.02 ); var r = pas.x * 0.9; vis = 1.0; // r : distance parcourue de côté (mm)
		for ( var j = 0; j < 44 + 8 * fins; j++ ) {
			let Q = pDerouler( P + soleil * r / hz ); let marge = Q.z - pReliefAutour( H, HL, ech, Q.xy, origine, mm, cadreL, clamp( log2( r / pas.x ) - 3.2, 0.0, 2.5 ), crans ); // hauteur du rayon au-dessus du relief
			vis = min( vis, smoothstep( -0.5, 0.5, marge / ( 0.035 + 0.014 * r ) + 0.35 ) );
			if ( vis < 0.004 || r > 34.0 || marge > 12.0 ) { break; }
			r += max( pas.x * 0.8, r * 0.085 );
		}
		if ( vis > 0.01 ) { vis *= pOmbreObjets( T, et, 0.01 * P + vec3<f32>( 0.0, ${f1(PROFIL.axe)}, 0.0 ), u, v, s, vec3<f32>( 0.002, penombre, 0.0 ) ); }
	}
	textureStore( sN, id.xy, vec4<f32>( N.xy * 0.5 + 0.5, ciel, vis ) );
}`, [outils, lireOmbre, alentour]);

const relever = wgslFn(/* wgsl */`
fn pRelever( sortie : ptr<storage, array<vec2<f32>>, read_write>, H : texture_2d<f32>, ech : sampler, C : texture_2d<f32>, ec : sampler, id : vec3<u32>, taille : vec2<f32>, niveau : f32 ) -> void {
	let uv = ( vec2<f32>( id.xy ) + 0.5 ) / taille;
	sortie[ id.y * u32( taille.x ) + id.x ] = vec2<f32>( textureSampleLevel( H, ech, uv, niveau ).x, textureSampleLevel( C, ec, uv, niveau ).w );
}`);

const nommer = (t, nom, bord, mips) => Object.assign(t, { colorSpace: THREE.NoColorSpace, generateMipmaps: mips, minFilter: mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: bord, wrapT: bord, anisotropy: mips ? 8 : 1, name: `parapet ${nom}` });
function carte(l, h, nom, { type = THREE.UnsignedByteType, format = THREE.RGBAFormat, bord = THREE.ClampToEdgeWrapping, mips = true } = {}) {
  return nommer(Object.assign(new THREE.StorageTexture(l, h), { type, format }), nom, bord, mips);
}
const HAUTEUR = { type: THREE.FloatType, format: THREE.RedFormat };

/**
 * Une emprise rectangulaire du plan développé et ses cartes. Origine et étendue en unités du modèle, pas en mm par texel.
 * `cadre` (origine, inverse de l'étendue) et `maille` (pas) sont ce que lit la matière : pour la loupe, ils ne changent qu'une fois ses cartes prêtes.
 */
class Emprise {
  constructor(nom, origine, etendue, [l, h]) {
    this.taille = new THREE.Vector2(l, h); this.origine = new THREE.Vector2(...origine); this.etendue = new THREE.Vector2(...etendue);
    this.pas = this.etendue.clone().multiplyScalar(100).divide(this.taille);
    this.cadre = uniform(new THREE.Vector4()); this.maille = uniform(1); this.publier();
    this.hauteur = carte(l, h, `hauteur ${nom}`, HAUTEUR);
    this.couleur = carte(l, h, `couleur ${nom}`);
    this.normale = carte(l, h, `normale ${nom}`);
  }
  publier() { this.cadre.value.set(this.origine.x, this.origine.y, 1 / this.etendue.x, 1 / this.etendue.y); this.maille.value = this.pas.x; }
  /** Centre l'emprise sur (s, w), calée sur un multiple de 32 texels : d'un cadrage à l'autre, texels et mips retombent sur les mêmes points de la pierre. */
  centrer(s, w, pas) {
    const caler = (x, n) => Math.round((x * 100 / pas - n / 2) / 32) * 32 * pas * 0.01;
    this.pas.setScalar(pas); this.etendue.copy(this.taille).multiplyScalar(pas * 0.01); this.origine.set(caler(s, this.taille.x), caler(w, this.taille.y));
  }
}

/** Écrase le relief sous les pieds de l'oiseau à ± 0,4 mm en gardant sa pente : le même calcul sert aux sommets et au processeur. */
export const aplanir = (h, pied) => { // h en mm
  const a = Math.abs(h), b = a < 0.2 ? a : 0.2 + 0.18 * Math.tanh((a - 0.2) / 0.18);
  return h + (Math.sign(h) * b - h) * pied;
};

/**
 * Cuit toutes les cartes de la pierre.
 * L'éclairage (normale, ciel, ombre propre) reste à lancer par « eclairer », une fois les objets posés.
 * @returns {Promise<{A:Emprise, B:Emprise, C:Emprise, grain:THREE.Texture, bloc:THREE.Texture, mie:THREE.Texture, limbe:THREE.Texture, ombre:OmbreObjets, eclairer:(dir:THREE.Vector3)=>void, approcher:(regard:object)=>void, hauteur:(s:number,w:number)=>number, mousse:(s:number,w:number)=>number}>}
 */
export async function cuirePierre(renderer, { graine = 5, qualite = 1 } = {}) {
  const k = qualite >= 1 ? 1 : 0.5;
  const A = new Emprise('A', [-4.2, -2.75], [8.192, 6.144], [4096 * k, 3072 * k]);
  const B = new Emprise('B', [-14.336, -11.2], [28.672, 22.4], [4096 * k, 2048 * k]);
  const C = new Emprise('C', [0, 0], [2.048, 1.536], [2048 * k, 1536 * k]), socle = carte(1024, 768, 'relief A réduit', HAUTEUR); C.present = uniform(0);
  const grain = carte(2048 * k, 2048 * k, 'grain', { bord: THREE.RepeatWrapping });
  const masse = (cote, nom) => Object.assign(nommer(new THREE.Storage3DTexture(cote, cote, cote), nom, THREE.RepeatWrapping, false), { wrapR: THREE.RepeatWrapping });
  const bloc = masse(BLOC, 'sucre'), mie = masse(MIE.voxels, 'mie');
  const feuille = carte(FEUILLE.texels, FEUILLE.texels, 'limbe');
  const dalle = carte(1024, 1024, 'bruit', { type: THREE.HalfFloatType, bord: THREE.RepeatWrapping, mips: false });

  // Des nœuds communs, rebranchés sur chaque emprise avant de lancer les noyaux
  const taille = uniform(A.taille), pas = uniform(A.pas), origine = uniform(new THREE.Vector2()), dir = uniform(new THREE.Vector3(0, 0, 1)), ombre = new OmbreObjets();
  const emprises = { A, B, C }, autour = { A: B, B, C: A };              // autour : l'emprise qui entoure chacune, lue au-delà de ses bords
  const brute = {}, masque = {}, thalle = {}, epais = {};              // relief nu et ses masques ; lichens et leur épaisseur
  for (const [nom, e] of Object.entries({ A, B, C })) { brute[nom] = carte(e.taille.x, e.taille.y, `relief ${nom}`, HAUTEUR); masque[nom] = carte(e.taille.x, e.taille.y, `masques ${nom}`, { mips: false }); }
  for (const nom of ['A', 'C']) { const { x, y } = emprises[nom].taille; thalle[nom] = carte(x, y, `lichens ${nom}`, { mips: false }); epais[nom] = carte(x, y, `épaisseur des lichens ${nom}`, { ...HAUTEUR, mips: false }); }
  thalle.B = thalle.A; epais.B = epais.A;                              // relus aussitôt, texel pour texel : ceux de A servent d'abord à B
  const ecr = { H0: storageTexture(brute.A), M0: storageTexture(masque.A), V0: storageTexture(thalle.A), E0: storageTexture(epais.A), H: storageTexture(A.hauteur), C: storageTexture(A.couleur), N: storageTexture(A.normale) };
  // (chaque nœud de lecture naît sur sa propre texture : Three confondrait ceux qui partagent la même)
  const lit = { H0: texture(brute.A), M0: texture(masque.A), V0: texture(thalle.A), E0: texture(epais.A), H: texture(A.hauteur), C: texture(A.couleur), BR: texture(dalle), large: texture(socle), autour: texture(B.hauteur) };
  const cadre = { id: globalId, taille, pas, origine }, cadreL = uniform(new THREE.Vector4()), pasL = uniform(1), BR = lit.BR, eb = sampler(BR), g = uniform(graine);
  const L = 1024, H = 768, n = L * H, tampon = new THREE.StorageBufferAttribute(n, 2);
  const noyau = (f, args, nom) => f(args).computeKernel([8, 8, 1]).setName(`parapet ${nom}`);
  const noyaux = {
    bruit: noyau(bruit, { sB: storageTexture(dalle), id: globalId }, 'bruit'),
    relief: noyau(relief, { ...cadre, sH: ecr.H0, sM: ecr.M0, BR, eb, graine: g }, 'relief'),
    voile: noyau(voile, { ...cadre, sE: ecr.E0, sV: ecr.V0, BR, eb, graine: g }, 'voile'),
    habillage: noyau(habillage, { ...cadre, sH: ecr.H, sC: ecr.C, H0: lit.H0, HL: lit.large, cadreL, pasL, eh: sampler(lit.H0), M0: lit.M0, E0: lit.E0, V0: lit.V0, BR, eb, graine: g }, 'habillage'),
    eclairage: noyau(eclairage, { ...cadre, sN: ecr.N, H: lit.H, HL: lit.autour, cadreL, pasL, ech: sampler(lit.H), soleil: dir, ...ombre.entrees, penombre: ombre.penombre }, 'éclairage'),
    micro: noyau(micro, { sG: storageTexture(grain), id: globalId, cote: uniform(grain.image.width) }, 'micro'),
    sucre: noyau(sucre, { sS: storageTexture(bloc), id: globalId }, 'sucre'),
    mie: noyau(mousseDePain, { sM: storageTexture(mie), id: globalId }, 'mie'),
    limbe: noyau(limbe, { sL: storageTexture(feuille), BR, eb, id: globalId }, 'limbe'),
    releve: noyau(relever, { sortie: storage(tampon, 'vec2', n), H: lit.H, ech: sampler(lit.H), C: lit.C, ec: sampler(lit.C), id: globalId, taille: uniform(new THREE.Vector2(L, H)), niveau: uniform(Math.log2(A.taille.x / L)) }, 'relevé'),
  };
  /** Cuit un étage d'une emprise : 'relief' (nu), 'voile' (lichens), 'habillage' (hauteur, couleur) ou 'eclairage' (normale, ciel, soleil). */
  const cuire = (nom, etage) => {
    const e = emprises[nom], loupe = nom === 'C', v = etage === 'eclairage' ? autour[nom] : loupe ? A : e; // v : où lire ce qui déborde de l'emprise
    taille.value = e.taille; pas.value = e.pas; origine.value.copy(e.origine).multiplyScalar(100); cadreL.value = v.cadre.value;
    ecr.H0.value = lit.H0.value = brute[nom]; ecr.M0.value = lit.M0.value = masque[nom]; ecr.V0.value = lit.V0.value = thalle[nom]; ecr.E0.value = lit.E0.value = epais[nom];
    ecr.H.value = lit.H.value = e.hauteur; ecr.C.value = lit.C.value = e.couleur; ecr.N.value = e.normale;
    lit.autour.value = v.hauteur; lit.large.value = loupe ? socle : brute[nom]; pasL.value = etage === 'habillage' && loupe ? A.etendue.x * 100 / socle.image.width : v.pas.x;
    lancer(etage, e.taille);
  };
  const lancer = (nom, { x, y }, couches = 1) => renderer.compute(noyaux[nom], [Math.ceil(x / 8), Math.ceil(y / 8), couches]);

  await renderer.compileComputeAsync(Object.values(noyaux));
  lancer('bruit', { x: 1024, y: 1024 });
  lancer('micro', { x: grain.image.width, y: grain.image.height });
  lancer('sucre', { x: BLOC, y: BLOC }, BLOC);
  lancer('mie', { x: MIE.voxels, y: MIE.voxels }, MIE.voxels);
  lancer('limbe', { x: FEUILLE.texels, y: FEUILLE.texels });
  for (const nom of ['B', 'A']) for (const etage of ['relief', 'voile', 'habillage']) cuire(nom, etage);
  lancer('releve', { x: L, y: H });                                    // hauteurs et mousse relues par le processeur, à 0,8 mm
  renderer.copyTextureToTexture(brute.A, socle, null, null, Math.log2(A.taille.x / 1024)); // de quoi habiller la loupe comme l'est l'emprise A
  const relevé = new Float32Array(await renderer.getArrayBufferAsync(tampon));
  for (const t of [brute.A, brute.B, masque.A, masque.B, thalle.A, epais.A]) t.dispose();

  // ── la loupe
  let enCours = false, part = 0;                                        // part : celle qu'elle doit prendre, 0 ou 1
  /** Où la vouloir, d'après ce que la caméra voit de la pierre ; null si elle convient déjà. Les seuils se chevauchent, pour qu'un regard hésitant ne relance rien. */
  const viser = ({ s, w, finesse }) => {                                // finesse : mm de pierre par pixel
    if (finesse > (part ? 0.19 : 0.15)) return part ? { part: 0 } : null;
    const pas = (finesse < (part && C.pas.x < 0.075 / k ? 0.080 : 0.060) ? 0.05 : 0.10) / k, dx = C.taille.x * pas * 0.005, dy = C.taille.y * pas * 0.005; // ses demi-côtés
    const borner = (x, o, e, demi) => THREE.MathUtils.clamp(x, o + 0.27 + demi, o + e - 0.27 - demi), S = borner(s, A.origine.x, A.etendue.x, dx), W = borner(w, A.origine.y, A.etendue.y, dy); // elle ne sort pas du cœur de l'emprise A
    const juste = part && Math.abs(C.pas.x - pas) < 1e-6 && Math.abs(S - C.origine.x - C.etendue.x / 2) < 0.32 * dx && Math.abs(W - C.origine.y - C.etendue.y / 2) < 0.32 * dy;
    return juste ? null : { part: 1, S, W, pas };
  };

  const lireReleve = canal => (s, w) => { // bilinéaire
    const x = THREE.MathUtils.clamp((s - A.origine.x) / A.etendue.x * L - 0.5, 0, L - 1.001), y = THREE.MathUtils.clamp((w - A.origine.y) / A.etendue.y * H - 0.5, 0, H - 1.001);
    const i = Math.floor(x), j = Math.floor(y), f = x - i, h = y - j, o = 2 * (j * L + i) + canal, b = o + 2 * L;
    return (relevé[o] * (1 - f) + relevé[o + 2] * f) * (1 - h) + (relevé[b] * (1 - f) + relevé[b + 2] * f) * h;
  };
  const mm = lireReleve(0), rugosite = lireReleve(1);
  return {
    A, B, C, grain, bloc, mie, limbe: feuille, ombre,
    /** Hauteur le long de la normale, en unités. */
    hauteur(s, w) {
      const x = s * 100 - PIEDS.s, y = w * 100 - PIEDS.w, d = Math.sqrt(x * x + y * y), h = mm(s, w);
      return (d < PIEDS.r1 ? aplanir(h, 1 - THREE.MathUtils.smoothstep(d, PIEDS.r0, PIEDS.r1)) : h) * 0.01;
    },
    /** 1 sur un coussin de mousse, 0 ailleurs (la recette y met une rugosité de 1). */
    mousse: (s, w) => THREE.MathUtils.smoothstep(rugosite(s, w), 0.950, 0.980),
    /** Refait normales, ciel visible et ombres pour un soleil donné dans le repère du parapet (le long du quai, profondeur, vertical). */
    eclairer(d) { dir.value.copy(d); ombre.dessiner(renderer, d); for (const nom of (part || C.present.value) && !enCours ? ['A', 'B', 'C'] : ['A', 'B']) cuire(nom, 'eclairage'); },
    /**
     * Amène la loupe là où l'on regarde ({ s, w, finesse }, voir Peau). À appeler à chaque image, hors d'un rendu. Le travail se partage entre deux images :
     * le relief nu et les lichens d'abord, dans des cartes que la matière ne lit pas ; puis l'habillage et l'éclairage, et la matière lit aussitôt au nouvel endroit.
     * Elle s'efface ou se montre en douze images : on ne la voit ni venir ni partir.
     */
    approcher(regard) {
      C.present.value = THREE.MathUtils.clamp(C.present.value + (part ? 1 : -1) / 12, 0, 1);
      if (enCours) { cuire('C', 'habillage'); cuire('C', 'eclairage'); C.publier(); part = 1; enCours = false; return; }
      const voulu = viser(regard); if (!voulu) return;
      if (!voulu.part) { part = 0; return; }
      C.centrer(voulu.S, voulu.W, voulu.pas); cuire('C', 'relief'); cuire('C', 'voile'); enCours = true;
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Matière des menus objets : un seul matériau pour la mie, l'écorce, la mousse, la feuille morte,
// le duvet et le gravier. Tout ce qui les distingue est porté par les sommets.
//
//   couleur : racine de la couleur linéaire (xyz), translucidité (w)
//   matiere : rugosité, occlusion, force du grain, genre (0 minéral, 1/3 mie, 2/3 fibre, 5/6 enveloppe de graine, 1 lame à deux faces)
//   trame   : fibre, coordonnées le long et en travers (mm) ; mie, rayon de la miette et profondeur sous la
//             croûte (mm) ; feuille morte, place sur le limbe (mm, + 100) ; feuille de mousse, en travers
//             (−1…1) et le long (0…1) ; coque de tournesol, le long (5 au bout rond, 6,6 à la pointe) et autour (80 au milieu) ;
//             brin plus fin qu'un pixel, son axe et son rang (sa demi-largeur : 4e composante de la normale)
//
// Deux matières ont leur propre volume ou leur propre dessin : le pain, mousse que le regard traverse et
// dont la croûte est cloquée, et le limbe du platane, qui a une carte où courent ses nervures.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import {
  Discard, Fn, If, abs, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, dFdx, dFdy, faceDirection, float, frameId, fwidth, interleavedGradientNoise, log2, materialEnvIntensity, max, min, mix, normalize, normalView, normalWorld,
  pmremTexture, positionLocal, positionView, positionWorld, sampler, screenCoordinate, screenSize, smoothstep, texture, texture3D, uint, uniform, varying, vec2, vec3, vec4, wgsl, wgslFn,
} from 'three/tsl';
import { PROFIL, PAVE, ZERO, f1, outils } from './parapet-pierre.js';
import { AXE_L, AXE_D } from './parapet-peau.js';
import { decoupe, placerBrins, versParapet } from './parapet-ombre.js';
import { cristaux } from './parapet-surface.js';

/**
 * Modèle physique, plus deux choses : le soleil qui traverse, une lame mince s'allumant quand il la frappe par derrière ; et l'ombre propre au sol.
 * L'environnement suppose une pierre partout ensoleillée, alors que le côté sombre d'un objet regarde justement l'ombre qu'il y jette : ce rebond-là, doré, ne lui parvient pas.
 */
class ModeleMince extends THREE.PhysicalLightingModel {
  constructor(m) { super(); this.m = m; }
  direct(donnees, builder) {
    super.direct(donnees, builder);
    const { lightDirection, lightColor, reflectedLight } = donnees;
    reflectedLight.directDiffuse.addAssign(lightColor.mul(this.m.transmisNode).mul(this.m.versoNode.dot(lightDirection).negate().clamp()).div(Math.PI));
  }
  indirectDiffuse(builder) {
    const E = builder.context.irradiance, ciel = builder.scene.environment;
    if (ciel) E.assign(max(E.sub(pmremTexture(ciel, vec3(0, -1, 0), float(1)).mul(materialEnvIntensity).mul(Math.PI).mul(normalWorld.y.oneMinus().mul(0.5)).mul(this.m.solSombreNode)), E.mul(0.1)));
    super.indirectDiffuse(builder);
  }
}
class MateriauObjets extends THREE.MeshStandardNodeMaterial {
  setupLightingModel() { return new ModeleMince(this); }
}

// Ombre que le relief de la pierre porte sur les objets : la lèvre d'un joint sur la mousse, une bosse sur un grain de sable.
// Marche vers le soleil au-dessus de la carte de hauteur. q : repère du parapet (unités), S : direction du soleil, même repère.
const ombrePierre = wgslFn(/* wgsl */`
fn pOmbrePierre( H : texture_2d<f32>, q : vec3<f32>, S : vec3<f32>, origine : vec2<f32>, etendue : vec2<f32> ) -> f32 {
	if ( S.z < 0.02 ) { return 0.0; }
	let hz = max( length( S.xy ), 1e-4 ); let taille = vec2<f32>( textureDimensions( H, 1 ) ); var r = 0.004; var vis = 1.0;
	for ( var k = 0; k < 14; k++ ) {
		let p = q + r * vec3<f32>( S.xy, S.z ) / hz; let w = p.y - ${f1(PROFIL.axe)}; if ( abs( w ) > ${f1(PROFIL.plat)} ) { break; }
		let uv = ( vec2<f32>( p.x, w ) - origine ) / etendue; if ( any( uv < vec2<f32>( 0.0 ) ) || any( uv > vec2<f32>( 1.0 ) ) ) { break; }
		vis = min( vis, smoothstep( -0.006, 0.006, p.z - 0.01 * textureLoad( H, vec2<i32>( uv * taille ), 1 ).x + 0.002 ) );
		r *= 1.42;
	}
	return vis;
}`);

/** Côté du bloc de mie (voxels, puis mm). */
export const MIE = { voxels: 128, mm: 9.6 };
/**
 * Noyau « mie » : une mousse périodique, quelques grosses bulles parmi beaucoup de petites, et ce qu'elles font à la croûte.
 * x : distance à la paroi la plus proche (mm, 0,5 ± 0,4), > 0,5 dans une alvéole ; y : distance à une craquelure (0,8 mm) ; z : cloques (0,5 mm) ; w : marbrures (0,5 = neutre).
 */
export const mousseDePain = wgslFn(/* wgsl */`
fn pCuireMie( sM : texture_storage_3d<rgba8unorm, write>, id : vec3<u32> ) -> void {
	pNul = i32( id.x >> 31u ); var a = -9.0; var b = -9.0; var pores = -9.0; var cloque = 0.0; var onde = vec3<f32>( 0.0 );
	var v1 = vec4<f32>( 9.0 ); var v2 = vec4<f32>( 9.0 ); var k1 = 0.0; var k2 = 0.0;
	var nb = array<i32, 4>( 7, 16, 32, 3 ); var petit = array<f32, 4>( 0.20, 0.25, 0.25, 0.0 ); var grand = array<f32, 4>( 1.00, 0.62, 0.55, 0.0 );
	for ( var o = 0; o < 4 + pNul; o++ ) {
		let N = nb[ o ]; let maille = ${f1(MIE.mm)} / f32( N ); let x = ( vec3<f32>( id ) + 0.5 ) * ${f1(MIE.mm / MIE.voxels)} / maille + select( 0.0, 0.07, o == 3 ) * onde; let i = vec3<i32>( floor( x ) );
		for ( var n = 0; n < 27 + pNul; n++ ) {
			let c = i + vec3<i32>( n % 3 - 1, ( n / 3 ) % 3 - 1, n / 9 - 1 ); let l = ( c + N ) % vec3<i32>( N ); let h = pH4( vec2<i32>( l.x + N * l.y, l.z ), 950u + u32( o ) );
			let e = x - vec3<f32>( c ) - h.xyz; let d = dot( e, e );
			if ( o == 3 ) { if ( d < v1.w ) { v2 = v1; k2 = k1; v1 = vec4<f32>( e, d ); k1 = h.w; } else if ( d < v2.w ) { v2 = vec4<f32>( e, d ); k2 = h.w; } continue; }
			let q = length( e * vec3<f32>( 1.0, 0.8 + 0.4 * h.x, 0.8 + 0.4 * h.y ) ); let r = mix( petit[ o ], grand[ o ], select( h.w, h.w * h.w * h.w, o == 0 ) ); let v = maille * ( r - q );
			if ( o > 0 ) { pores = max( pores, v ); } else if ( v > a ) { b = a; a = v; } else { b = max( b, v ); }
			if ( h.z > 0.45 ) { let R = 0.35 + h.w * ( 0.70 - 0.275 * f32( o ) ); cloque = max( cloque, 0.24 * maille * R * ( 1.0 - q * q / ( R * R ) ) ); }
			let p = max( 1.0 - d, 0.0 ); onde += p * p * p * ( h.xyz - 0.5 );
		}
	}
	let fente = 1.6 * ( v2.w - v1.w ) / max( length( v1.xyz - v2.xyz ), 1e-3 ) + step( 0.45, fract( 7.0 * ( k1 + k2 ) ) ); // plus d'une sur deux est restée close
	// entre deux grosses bulles, une paroi d'un dixième de millimètre (plus mince qu'un voxel, elle serait trouée de stries) ; les petites s'ouvrent les unes dans les autres et la percent
	textureStore( sM, id, vec4<f32>( 0.5 + max( min( a, 0.9 * ( a - b ) - 0.10 ), pores ) / 0.8, fente / 0.8, cloque / 0.5, 0.5 + 1.5 * onde.x ) );
}`, [outils]);

// Regard et soleil dans la mie. p : point de la miette (mm) ; V, N, L : vers l'œil, normale, vers le soleil (monde) ; R : rayon de la miette ; pleine : 1 dans la croûte, qui n'a pas d'alvéoles ;
// serre : de combien la mousse est resserrée, une petite miette n'ayant que de petites bulles.
// q : point du volume, h : sa profondeur sous l'enveloppe (mm). > 0 : du vide, une alvéole ou ce que la déchirure a emporté
const bulle = wgsl(/* wgsl */`fn pBulle( S : texture_3d<f32>, es : sampler, q : vec3<f32>, h : f32, serre : f32 ) -> f32 {
	let b = textureSampleLevel( S, es, q * serre / ${f1(MIE.mm)}, 0.0 ); return max( ( b.x - 0.5 ) * 0.8, 0.30 + 1.1 * ( b.w - 0.5 ) - h * serre ) / serre;
}`);
// La croûte : le gaz l'a soulevée en cloques, et en refroidissant elle s'est fendillée en polygones. → x : relief (mm), y : distance à une craquelure (mm), z : cloques, w : marbrures (0…1)
const peauDuPain = wgslFn(/* wgsl */`
fn pPeauDuPain( S : texture_3d<f32>, es : sampler, p : vec3<f32> ) -> vec4<f32> {
	let t = textureSampleLevel( S, es, p / ${f1(MIE.mm)}, 0.0 ); let d = 0.8 * t.y; return vec4<f32>( 0.17 * t.z + 0.05 * ( t.w - 0.5 ) - 0.06 * smoothstep( 0.11, 0.02, d ), d, t.z, t.w );
}`);
// Normale de la croûte. part : 0, ce n'en est pas
const bosseler = wgslFn(/* wgsl */`
fn pBosseler( S : texture_3d<f32>, es : sampler, p : vec3<f32>, N : vec3<f32>, part : f32 ) -> vec3<f32> {
	if ( part <= 0.0 ) { return N; } let d = vec2<f32>( 0.05, -0.05 );
	let g = d.xyy * pPeauDuPain( S, es, p + d.xyy ).x + d.yyx * pPeauDuPain( S, es, p + d.yyx ).x + d.yxy * pPeauDuPain( S, es, p + d.yxy ).x + d.xxx * pPeauDuPain( S, es, p + d.xxx ).x;
	let e = 100.0 * part * g; return normalize( N - e + N * dot( N, e ) );
}`, [peauDuPain]);
// → xyz : normale de la paroi rencontrée, w : longueur parcourue ; < 0 si le regard ressort sans rien toucher
const regard = wgslFn(/* wgsl */`
fn pRegard( S : texture_3d<f32>, es : sampler, p : vec3<f32>, V : vec3<f32>, N : vec3<f32>, R : f32, serre : f32, pleine : f32 ) -> vec4<f32> {
	if ( pleine > 0.6 ) { return vec4<f32>( N, 0.0 ); }
	let biais = max( dot( V, N ), 0.0 ); let corde = 1.8 * R * biais; let fin = min( corde, 2.6 ); var t = 0.0; var s = 1.0; var t0 = 0.0; var s0 = 1.0;
	for ( var k = 0; k < 30; k++ ) { s = pBulle( S, es, p - V * t, t * biais, serre ) - pleine; if ( s < 0.0 || t > fin ) { break; } t0 = t; s0 = s; t += 0.5 * s + 0.03 / serre; }
	if ( s >= 0.0 && corde < 2.6 ) { return vec4<f32>( N, -1.0 ); }
	for ( var k = 0; k < 3 && s < 0.0; k++ ) { // le point exact de la paroi : sans lui, les pas de la marche s'y liraient en hachures
		let m = mix( t0, t, s0 / ( s0 - s ) ); let v = pBulle( S, es, p - V * m, m * biais, serre ) - pleine; if ( v < 0.0 ) { t = m; s = v; } else { t0 = m; s0 = v; }
	}
	let q = p - V * t; let h = t * biais; let d = vec2<f32>( 0.08, -0.08 ) / serre;
	let g = d.xyy * pBulle( S, es, q + d.xyy, h - dot( d.xyy, N ), serre ) + d.yyx * pBulle( S, es, q + d.yyx, h - dot( d.yyx, N ), serre ) + d.yxy * pBulle( S, es, q + d.yxy, h - dot( d.yxy, N ), serre ) + d.xxx * pBulle( S, es, q + d.xxx, h - dot( d.xxx, N ), serre );
	return vec4<f32>( normalize( mix( N, normalize( g + 1e-5 * N ), smoothstep( 0.01, 0.12, t ) ) ), t );
}`, [bulle]);
const soleilMie = wgslFn(/* wgsl */`
fn pSoleilMie( S : texture_3d<f32>, es : sampler, p : vec3<f32>, V : vec3<f32>, N : vec3<f32>, L : vec3<f32>, serre : f32, t : f32 ) -> f32 {
	if ( t <= 0.0 ) { return 1.0; }
	let q = p - V * t; var r = 0.08 / serre; var vis = 1.0;
	for ( var k = 0; k < 9; k++ ) { let y = q + L * r; let h = dot( p - y, N ); if ( h < 0.0 ) { break; } vis = min( vis, smoothstep( -0.05, 0.03, pBulle( S, es, y, h, serre ) ) ); r *= 1.38; }
	return vis;
}`, [bulle]);
// Ce que le pixel voit de la mie. px, py : pas d'un pixel à l'autre (mm) ; alveole : sa taille, rapportée à la mousse. Dès qu'il s'approche de celle des alvéoles, quatre regards au lieu d'un : elles ne poivrent pas la miette.
// → xyz : normale moyenne ; w : partie entière, ciel reçu au fond (0…4095), partie décimale, part de soleil ; < 0 si le regard ressort sans rien toucher
const voirMie = wgslFn(/* wgsl */`
fn pMie( S : texture_3d<f32>, es : sampler, p : vec3<f32>, px : vec3<f32>, py : vec3<f32>, V : vec3<f32>, N : vec3<f32>, L : vec3<f32>, R : f32, serre : f32, alveole : f32, pleine : f32, part : f32 ) -> vec4<f32> {
	if ( part < 0.5 ) { return vec4<f32>( N, 4095.999 ); }
	let n = select( 1, 4, alveole > 0.08 ); var somme = vec4<f32>( 0.0 ); var jour = 0.0; var vus = 0.0;
	for ( var i = 0; i < n; i++ ) {
		let a = select( vec2<f32>( 0.0 ), vec2<f32>( f32( i & 1 ), f32( i >> 1 ) ) * 0.5 - 0.25, n > 1 ); let q = p + a.x * px + a.y * py;
		let v = pRegard( S, es, q, V, N, R, serre, pleine ); if ( v.w < 0.0 ) { continue; }
		somme += vec4<f32>( v.xyz, exp( -1.5 * v.w * dot( V, N ) ) ); jour += pSoleilMie( S, es, q, V, N, L, serre, v.w ); vus += 1.0;
	}
	if ( vus < 0.6 * f32( n ) ) { return vec4<f32>( N, -1.0 ); }
	somme /= vus; return vec4<f32>( somme.xyz, floor( 4095.0 * clamp( somme.w, 0.0, 1.0 ) ) + min( jour / vus * length( somme.xyz ), 0.999 ) );
}`, [regard, soleilMie]);

/** Feuille de platane, en mm : sa taille, le côté de sa carte et la part de celle-ci sous la base du limbe, ses lobes (direction et longueur de leur nervure). */
export const FEUILLE = { taille: 58, carte: 96, bas: 24, texels: 1024, lobes: [[0, 1, 58], [0.75, 0.66, 54], [-0.75, 0.66, 54], [1, 0.02, 38], [-1, 0.02, 38]].map(([x, y, l]) => [x / Math.sqrt(x * x + y * y), y / Math.sqrt(x * x + y * y), l]) };
/** Nervation palmée : distances à la nervure principale du lobe et à la secondaire la plus proche (mm). Base du limbe à l'origine, pointe vers +y ; même tracé que « pLimbe », au fondu près entre deux lobes. */
export function nervation(x, y) {
  const [c, s, l] = FEUILLE.lobes.reduce((a, b) => (x * b[0] + y * b[1] > x * a[0] + y * a[1] ? b : a)), u = x * c + y * s, v = x * s - y * c, a = Math.abs(v), pas = 0.135 * l;
  const f = (u - 0.80 * a - 0.010 * a * a) / pas + (v < 0 ? 0.38 : 0), g = f - Math.floor(f);
  return [a, f < 0.5 ? 9 : Math.min(g, 1 - g) * pas * 0.78];
}
/** Noyau « limbe » : la carte de la feuille. xy : pente, z : nervure (0…1), w : teinte (0,5 = neutre). */
export const limbe = wgslFn(/* wgsl */`
fn pCuireLimbe( sL : texture_storage_2d<rgba8unorm, write>, BR : texture_2d<f32>, eb : sampler, id : vec3<u32> ) -> void {
	pNul = i32( id.z ); let e = ${f1(FEUILLE.carte / FEUILLE.texels)}; let ici = ( vec2<f32>( id.xy ) + 0.5 ) * e - vec2<f32>( ${f1(FEUILLE.carte / 2)}, ${f1(FEUILLE.bas)} );
	let L = pLimbe( ici, BR, eb ); let pente = vec2<f32>( pLimbe( ici + vec2<f32>( e, 0.0 ), BR, eb ).x, pLimbe( ici + vec2<f32>( 0.0, e ), BR, eb ).x ) - L.x;
	// la feuille sèche par plaques ; une moisissure a bruni le tissu, d'abord le long des nervures
	let brun = smoothstep( 0.24, 0.52, 0.55 * pB( ici / 12.0, 93, BR, eb ) + 0.42 * pB( ici / 4.3, 94, BR, eb ) + 0.22 * pB( ici / 1.5, 95, BR, eb ) + 0.20 * exp( -L.z / 2.2 ) );
	let grain = 1.0 + 0.24 * pB( ici / 2.7, 96, BR, eb ) + 0.18 * pB( ici / 0.8, 97, BR, eb ) + 0.14 * pB( ici / 0.35, 98, BR, eb );
	textureStore( sL, id.xy, vec4<f32>( 0.5 - 0.5 * pente / e / sqrt( 1.0 + dot( pente, pente ) / ( e * e ) ), L.y, 0.5 * grain * mix( 1.0, 0.40, brun ) ) );
}`, [outils, wgsl(/* wgsl */`
// Le limbe d'une feuille de platane : cinq nervures en éventail, des secondaires qui en partent en arêtes de poisson, des barreaux
// tendus de l'une à l'autre, puis un réseau de mailles. x : relief (mm), y : présence d'une nervure, z : distance à la principale (mm)
fn pLimbe( p0 : vec2<f32>, BR : texture_2d<f32>, eb : sampler ) -> vec3<f32> {
	let p = p0 + 0.35 * vec2<f32>( pB( p0 / 7.0, 90, BR, eb ), pB( p0 / 7.0, 91, BR, eb ) ); var lobes = array<vec3<f32>, 5>( ${FEUILLE.lobes.map(l => `vec3<f32>( ${l.map(f1).join(', ')} )`).join(', ')} );
	var e = lobes[ 0 ]; var m = 0; var u = dot( p, e.xy ); var voisin = -99.0;
	for ( var k = 1; k < 5 + pNul; k++ ) { let l = lobes[ k ]; let x = dot( p, l.xy ); if ( x > u ) { voisin = u; u = x; e = l; m = k; } else { voisin = max( voisin, x ); } }
	let loin = 3.0 * smoothstep( 0.8, 0.0, u - voisin );                 // entre deux lobes, les nervures de l'un et de l'autre s'éteignent avant de se rencontrer
	let v = p.x * e.y - p.y * e.x; let a = abs( v ); let pas = 0.135 * e.z; let gauche = v < 0.0;
	let f = ( u - 0.80 * a - 0.010 * a * a ) / pas + select( 0.0, 0.38, gauche ); let k = floor( f ); let g = f - k; let d2 = loin + select( min( g, 1.0 - g ) * pas * 0.78, 9.0, f < 0.5 );
	let c = ( a + 0.49 * pas * g + 0.60 * pB( p0 / 2.9, 92, BR, eb ) ) / 2.3 + pH2( vec2<i32>( i32( k ), 2 * m + i32( gauche ) ), 800u ).x; let d3 = loin + min( fract( c ), 1.0 - fract( c ) ) * 2.0;
	let q = p0 / 0.78; let i = vec2<i32>( floor( q ) ); var c1 = vec3<f32>( 9.0 ); var c2 = vec3<f32>( 9.0 ); // les deux mailles les plus proches : position, distance
	for ( var n = 0; n < 9 + pNul; n++ ) {
		let o = i + vec2<i32>( n % 3 - 1, n / 3 - 1 ); let x = vec2<f32>( o ) + 0.1 + 0.8 * pH2( o, 801u ) - q; let d = dot( x, x );
		if ( d < c1.z ) { c2 = c1; c1 = vec3<f32>( x, d ); } else if ( d < c2.z ) { c2 = vec3<f32>( x, d ); }
	}
	let d4 = 0.39 * ( c2.z - c1.z ) / max( length( c2.xy - c1.xy ), 1e-3 );
	let t1 = smoothstep( 1.6, 0.6, a / mix( 0.42, 0.13, clamp( u / e.z, 0.0, 1.0 ) ) ); let t2 = smoothstep( 1.7, 0.6, d2 / ( 0.18 - 0.09 * clamp( 3.0 * a / e.z, 0.0, 1.0 ) ) );
	let t3 = smoothstep( 1.8, 0.6, d3 / 0.085 ); let t4 = smoothstep( 1.9, 0.6, d4 / 0.05 );
	return vec3<f32>( 0.15 * smoothstep( 0.0, 1.1, min( min( a, d2 ), d3 ) ) - 0.14 * t1 - 0.09 * t2 - 0.04 * t3 - 0.016 * t4, max( max( t1, 0.85 * t2 ), max( 0.50 * t3, 0.26 * t4 ) ), a );
}`, [outils])]);

// Raies d'une coque de tournesol : claires, d'inégale largeur, effilochées par les fibres ; elles naissent et meurent en chemin. x : tour, une raie par unité ; v : 0 au bout rond, 1 à la pointe ; fil : les fibres (−1…1) ; pas : un pixel, en raies
const raies = wgslFn(/* wgsl */`
fn pRaies( x : f32, v : f32, fil : vec2<f32>, pas : f32 ) -> f32 {
	var r = 0.0; let i = floor( x ); let bord = 0.035 + pas;
	for ( var k = -1.0; k < 1.5; k += 1.0 ) {
		let h = pH4( vec2<i32>( i32( i + k ), 3 ), 777u ); let l = mix( 0.05, 0.25, h.y * h.y ) * ( 1.0 + 0.7 * fil.x + 0.5 * fil.y );
		let c = abs( x + 0.12 * fil.x + 0.10 * fil.y - i - k - 0.5 - 0.35 * ( h.x - 0.5 ) );
		r = max( r, smoothstep( l + bord, l - bord, c ) * mix( 0.45, 1.0, h.w ) * smoothstep( 0.0, 0.12, v - 0.35 * h.z * h.z + 0.05 * fil.y ) );
	}
	return max( r * ( 0.86 + 0.5 * fil.y ) * smoothstep( 0.97, 0.80, v + 0.05 * fil.x ), 0.17 * smoothstep( 0.02, 0.34, fil.y + 0.5 * fil.x ) ); // entre les raies, des fibres grises de poussière
}`, [outils]);

// Pente « e », donnée le long de la trame, ramenée dans le monde. px, py, ux, uy : pas du point et de la trame d'un pixel à l'autre
const coucher = wgslFn(/* wgsl */`
fn pCoucher( N : vec3<f32>, px : vec3<f32>, py : vec3<f32>, ux : vec2<f32>, uy : vec2<f32>, e : vec2<f32> ) -> vec3<f32> {
	let a = cross( py, N ); let b = cross( N, px ); let T = a * ux.x + b * uy.x; let B = a * ux.y + b * uy.y;
	return ( T * e.x + B * e.y ) * sign( dot( px, a ) ) / sqrt( max( max( dot( T, T ), dot( B, B ) ), 1e-20 ) );
}`);

/**
 * @param {{A:object, grain:THREE.Texture, bloc:THREE.Texture, mie:THREE.Texture, limbe:THREE.Texture, ombre:object}} cartes  issues de « cuirePierre »
 * @param {THREE.UniformNode} soleil  direction du soleil dans le repère du parapet
 */
export function materiauObjets({ A, grain, bloc, mie: blocMie, limbe: carteLimbe, ombre }, soleil) {
  const m = new MateriauObjets({ side: THREE.DoubleSide }); m.name = 'Menus objets';
  // valeurs prises au centre de la partie couverte du pixel : sur un brin plus fin que lui, l'extrapolation donnerait des points blancs
  const porter = (n, nom) => varying(n, nom).setInterpolation(THREE.InterpolationSamplingType.PERSPECTIVE, THREE.InterpolationSamplingMode.CENTROID);
  const c = porter(attribute('couleur', 'vec4'), 'vCouleurObjet'), t = porter(attribute('matiere', 'vec4'), 'vMatiereObjet'), rug = t.x, occ = t.y, forceGrain = t.z, genre = t.w, n0 = attribute('normal', 'vec4').xyz, trame = attribute('trame', 'vec2');
  const N0 = porter(n0, 'vNormaleObjet').normalize().toVar(), P = positionWorld, mince = genre.step(0.9), fibre = genre.step(0.5), mie = genre.step(0.2).sub(fibre), coque = genre.step(0.75).sub(mince), brut = fibre.oneMinus().mul(forceGrain);

  const pixel = positionView.z.negate().mul(200).div(cameraProjectionMatrix[1][1].mul(screenSize.y)).toVar(); // sa taille, en mm
  // La mie est une vraie mousse : le regard entre dans les alvéoles, et le soleil y projette l'ombre des parois. Bien plus fines que le pixel, elles se fondent en leur valeur moyenne.
  const serre = float(6).div(trame.x.max(0.1)).clamp(1.3, 3).toVar('serreMie'), alveole = pixel.mul(serre).toVar(), fondue = smoothstep(0.20, 0.65, alveole).mul(mie).toVar('mieFondue');
  const V = normalize(cameraPosition.sub(P)).toVar(), pain = { S: texture3D(blocMie), es: sampler(texture3D(blocMie)), p: P.mul(100).add(texture3D(bloc, P.mul(100 / 6.4)).level(0).xyz.sub(0.5).mul(0.13)), V, N: N0, R: trame.x, serre }; // la mie s'effrite, grain à grain
  const lisse = { S: pain.S, es: pain.es, p: P.mul(100) }, peau = peauDuPain(lisse).toVar('peauDuPain'), croute = smoothstep(0.80, 0.55, trame.y.add(peau.w.sub(0.5).mul(0.5))).mul(mie).toVar('crouteMie'); // trame : rayon de la miette, profondeur sous la croûte (mm)
  // Au dos de la miette, toute son épaisseur fait écran : même tournée vers le soleil, une paroi n'y reçoit que ce qui a filtré à travers.
  const L = vec3(AXE_L).mul(soleil.x).add(vec3(AXE_D).mul(soleil.y)).add(vec3(0, soleil.z, 0)).toVar(), dos = smoothstep(0.35, -0.1, N0.dot(L)).mul(mie).toVar('dosMie');
  const vue = voirMie({ ...pain, L, px: dFdx(P).mul(100), py: dFdy(P).mul(100), alveole, pleine: croute, part: mie }).toVar('vueMie'), murs = mix(vue.xyz, N0, fondue).toVar();
  const N = bosseler({ ...lisse, N: murs.sub(L.mul(murs.dot(L).max(0)).mul(dos)).add(N0.mul(0.05)).normalize(), part: croute }).toVar();
  const jourMie = mix(vue.w.fract(), 0.70, max(fondue, dos)), fondMie = mix(vue.w.floor().div(4095), 0.65, fondue.mul(croute.oneMinus())).toVar('fondMie');

  // dessin des feuilles. La feuille morte, une lame au grain léger (le duvet en a plus), a sa carte ;
  // celle de la mousse (sans grain ; trame : en travers −1…1, le long 0…1), une seule nervure, et un bord pâle, épais d'une cellule
  const morte = mince.mul(smoothstep(0.7, 0.6, forceGrain)).toVar('feuilleMorte'), ux = dFdx(trame).toVar(), uy = dFdy(trame).toVar();
  const limbe = texture(carteLimbe, trame.sub(vec2(100 - FEUILLE.carte / 2, 100 - FEUILLE.bas)).div(FEUILLE.carte)).grad(ux.div(FEUILLE.carte), uy.div(FEUILLE.carte)).toVar('limbeObjet');
  const travers = abs(trame.x).toVar(), pas = fwidth(trame.x).toVar(), demi = min(trame.y.div(0.55), trame.y.oneMinus().div(0.45)).max(0.05);
  const brin = max(fibre, forceGrain).oneMinus().mul(trame.y.lessThan(1.5).select(smoothstep(0, 0.2, trame.y), 0)).mul(smoothstep(0.6, 0.15, pas)).toVar('brinMousse');
  // Une feuille de mousse n'a que six triangles : ses angles sont rognés en courbe, échantillon par échantillon. Demi-largeur du polygone, de la base au milieu, du milieu à l'épaule, puis à la pointe.
  const pans = [trame.y.div(0.55), trame.y.sub(0.55).mul(-1.226).add(1), trame.y.oneMinus().mul(4.43)].map(x => x.toVar()), fondreAngle = (a, b, k) => min(a, b).sub(max(float(k).sub(abs(a.sub(b))), 0).pow(2).div(4 * k));
  const place = travers.div(min(pans[0], 1, trame.y.oneMinus().div(0.14)).max(0.01)).toVar(), bord = fondreAngle(fondreAngle(pans[0], pans[1], 0.5), pans[2], 0.7).sub(place.mul(min(...pans))).toVar();
  const opacite = varying(float(1), 'vOpaciteBrin'), couverture = brin.greaterThan(0.5).select(bord.div(fwidth(bord).max(1e-5)).add(0.5).clamp(0, 1), opacite); m.alphaToCoverage = true;
  const dessin = mix(vec3(1), mix(vec3(1), vec3(1.5, 1.55, 1.6), limbe.z).mul(limbe.w.mul(2)), morte).mul(mix(vec3(1), vec3(1.35, 1.12, 0.75), smoothstep(pas.add(0.14), 0.04, travers).mul(brin))).mul(mix(float(1), float(1.45), smoothstep(0.62, 1, travers.div(demi)).mul(brin)));

  // grain : celui de la pierre, projeté selon les trois axes et fondu, ou couché le long des fibres ; mip explicite, sans rupture
  const lod = log2(pixel.mul(grain.image.width / PAVE)).max(0);
  const axes = abs(N).pow(4).toVar(), poids = axes.div(axes.x.add(axes.y).add(axes.z)).toVar();
  // deux lectures par axe : le relief, puis le même cinq fois plus serré
  const lire = (axe, k) => { const q = mix(axe.mul(100).mul(k), trame, fibre).div(PAVE).toVar(), g = texture(grain, q).level(lod), f = texture(grain, q.mul(4.7)).level(lod.add(Math.log2(4.7)));
    return { g, f, e: g.xy.mul(2).sub(1).mul(mix(1, 0.35, mie)).mul(mix(0.8, 0.3, fibre)).add(f.xy.mul(2).sub(1).mul(mix(0.6, 0.45, fibre))).mul(forceGrain) }; };
  const x = lire(P.zy, 0.8), y = lire(P.xz, 0.8), z = lire(P.xy, 0.8), fondre = f => f(x).mul(poids.x).add(f(y).mul(poids.y)).add(f(z).mul(poids.z)), g = fondre(a => a.g).toVar('grainObjet'), fin = fondre(a => a.f).toVar('sucreObjet');
  const cristal = cristaux({ S: texture3D(bloc), es: sampler(texture3D(bloc)), p: P.mul(100), V, N, pas: pixel }).mul(brut.mul(mix(1, 0.5, mie))).toVar('cristalObjet'); // gravier et sable : un grain n'est qu'un ou deux cristaux, dont on voit les facettes
  const pente = vec3(0, x.e.y, x.e.x).mul(poids.x).add(vec3(y.e.x, 0, y.e.y).mul(poids.y)).add(vec3(z.e, 0).mul(poids.z)).mul(mix(float(1), float(0.3), croute)); // la croûte est presque lisse
  const nervures = coucher({ N, px: dFdx(P), py: dFdy(P), ux, uy, e: mix(limbe.xy.mul(2).sub(1), vec2(0, g.y.add(fin.y.mul(2)).sub(1.5)), coque) }).mul(morte.mul(0.9).add(coque)); // celles du limbe, ou les fibres d'une graine
  m.normalNode = normalize(cameraViewMatrix.transformDirection(N.add(cristal.xyz.mul(0.4)).add(pente).add(nervures))).mul(mix(float(1), faceDirection, mince));

  const creux = mix(smoothstep(ZERO - 0.40, ZERO - 0.05, g.w).mul(0.6).add(0.4), fondMie.mul(0.85).add(0.15), mie), pore = mix(vec3(1), mix(vec3(0.95, 0.90, 0.81), vec3(1), fondMie), mie);
  // La croûte a bruni d'abord sur les cloques ; au bord et sur les lèvres des craquelures, elle est encore blonde ; la farine est restée dans les creux.
  const roussi = smoothstep(0.05, 1.55, peau.z.add(peau.w.mul(1.1))).toVar('roussiPain'), farine = smoothstep(0.40, 0.05, peau.z).mul(smoothstep(0.42, 0.80, peau.w)).mul(0.4);
  const blonde = max(smoothstep(0.05, 0.60, trame.y), smoothstep(0.15, 0.05, peau.y).mul(0.25)), cuite = mix(mix(vec3(0.58, 0.39, 0.20), vec3(0.23, 0.128, 0.068), roussi), vec3(0.85, 0.66, 0.42), blonde);
  const dore = mix(cuite, vec3(0.88, 0.78, 0.64), farine).mul(mix(float(0.35), float(1), smoothstep(0.015, 0.06, peau.y)));
  const grains = mix(float(1), g.z.mul(2).pow(fibre.mul(1.4).add(1)), max(forceGrain.mul(mie.add(morte.mul(0.75)).oneMinus()), brin.mul(0.6), croute)).mul(mix(float(1), fin.z.mul(2), max(forceGrain, brin.mul(0.6)))).mul(cristal.w.mul(0.45).add(1));
  const raie = raies({ x: trame.y.sub(80).mul(12 / (2.4 * 2 * Math.PI)).add(24), v: trame.x.sub(5).div(1.6), fil: vec2(g.z, fin.z).mul(2).sub(1), pas: abs(ux.y).add(abs(uy.y)).mul(0.8) }).mul(coque).mul(trame.y.step(60)).toVar('raieCoque');
  const teinte = c.rgb.mul(c.rgb).mul(dessin).mul(mix(vec3(1), vec3(13.5, 14, 12.5), raie)).mul(grains).mul(pore).mul(mix(vec3(1), dore, croute)).toVar(), envers = mince.mul(faceDirection.lessThan(0).select(1, 0));
  m.colorNode = Fn((_, builder) => {
    If(vue.w.lessThan(0).and(fondue.lessThan(0.5)), () => { Discard(); });
    const mode = decoupe(builder), seuil = mode === 'nette' ? float(0.5) : interleavedGradientNoise(screenCoordinate.xy.floor().add(float(frameId.mod(uint(64))).mul(5.588238))).mul(0.98).add(0.01);
    if (mode) couverture.lessThanEqual(seuil).discard();
    return vec4(mix(teinte, teinte.mul(vec3(1.05, 1.25, 1.5)).add(0.03), envers), mode ? 1 : couverture); // revers d'une feuille morte : plus pâle, plus mat
  })();
  // La lumière qui traverse une lame se colore deux fois. Celle qui filtre dans la mie s'y diffuse : elle n'en suit que la forme générale, et s'épuise avec l'épaisseur traversée (la corde de la miette, dans la direction du soleil).
  const corde = trame.x.mul(2).mul(N0.dot(L).negate().max(0)), filtre = mix(float(1), mix(float(0.9), float(0.3), croute).div(corde.mul(1.2).add(1)), mie);
  m.transmisNode = teinte.pow(mix(float(1.35), float(0.45), mie)).mul(1.7).mul(c.a).mul(filtre); m.versoNode = mix(normalView, cameraViewMatrix.transformDirection(N0), mie);
  // part du sol visible que l'objet a mise à l'ombre : l'essentiel, vu de son côté sombre ; tout, sous un objet plein, posé à même la pierre
  const dehors = N0.mul(mix(float(1), faceDirection, mince)).toVar();
  m.solSombreNode = max(smoothstep(0.6, -0.6, dehors.dot(vec3(L.x, 0, L.z).normalize())).mul(0.8), smoothstep(-0.3, -0.95, dehors.y).mul(mince.oneMinus()));
  m.roughnessNode = rug.add(raie.mul(0.2)).sub(smoothstep(0.2, 0.7, cristal.w).mul(0.5).mul(mie.oneMinus())).sub(roussi.mul(croute).mul(0.3));

  // ciel : celui de la pierre au ras du relief, tout entier quelques millimètres plus haut
  const q = versParapet(positionLocal), uv = vec2(q.x, q.y.sub(PROFIL.axe)).sub(vec2(A.origine)).div(vec2(A.etendue));
  const abri = varying(mix(texture(A.normale, uv).level(3).z, float(1), smoothstep(0, 0.05, q.z.sub(texture(A.hauteur, uv).level(3).x.mul(0.01)))), 'vAbri');
  m.aoNode = occ.mul(abri).mul(mix(float(1), creux, forceGrain));

  const parPierre = varying(ombrePierre({ H: texture(A.hauteur), q, S: soleil, origine: uniform(A.origine), etendue: uniform(A.etendue) }), 'vOmbrePierre');
  const epaisseur = dos.mul(trame.x).mul(0.022).toVar();                                     // au dos d'une miette, l'ombre se lit de l'autre côté : elle ne s'éteint pas elle-même
  m.receivedShadowPositionNode = P.add(L.mul(epaisseur));
  const parObjets = ombre.lire(versParapet(P), mix(float(0.003), float(0.012), c.a).add(epaisseur), interleavedGradientNoise(screenCoordinate.xy).mul(Math.PI * 2));
  m.positionNode = placerBrins(p => cameraPosition.sub(p), p => cameraViewMatrix.mul(vec4(p, 1)).z.negate().mul(2).div(cameraProjectionMatrix[1][1].mul(screenSize.y)), opacite);
  // La mousse et le duvet, plus fins que le flou de la carte d'ombre de la scène, n'y laisseraient qu'une trame : l'ombre cuite dans la pierre leur suffit.
  m.castShadowPositionNode = attribute('matiere', 'vec4').z.greaterThan(0.02).select(positionLocal, vec3(0, -50, 0));
  m.receivedShadowNode = Fn(([dehors]) => dehors.mul(parPierre).mul(parObjets).mul(mix(vec3(0.46, 0.36, 0.25), vec3(1), jourMie)));
  return m;
}

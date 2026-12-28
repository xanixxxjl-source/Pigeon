// ─────────────────────────────────────────────────────────────────────────────
// Atlas de plumes — textures calculées sur le GPU au chargement.
//
// Chaque plume est décrite barbe par barbe. Pour un point (x, y) du vexille on
// remonte la barbe qui y passe jusqu'à son insertion y0 sur le rachis ; on sait
// alors de quelle barbe il s'agit, où elle s'arrête sur la silhouette, si elle est
// encore accrochée à ses voisines (vexille fermé) ou déjà libre (frange), et si une
// fente l'en sépare. Aucune image n'est dessinée « à plat ».
//
// Texture A (rgba8) : couverture, hauteur (1 = crête de barbe), hachage de barbe, rachis
// Texture B (rgba8) : normale x, normale y (repère plume), insertion y0, liberté de la barbe
//
// Convention uv : u = 0…1 en travers (0 = bord gauche, pointe en haut), v = 0 base → 1 pointe.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import { wgslFn, uniform, uv } from 'three/tsl';

const outils = wgslFn(/* wgsl */`
fn hachage( p : vec2<f32> ) -> f32 {
	var q = fract( vec3<f32>( p.xyx ) * vec3<f32>( 0.1031, 0.1030, 0.0973 ) );
	q += dot( q, q.yzx + 33.33 );
	return fract( ( q.x + q.y ) * q.z );
}`);

const bruit = wgslFn(/* wgsl */`
fn bruitPlume( p : vec2<f32> ) -> f32 {
	let i = floor( p ); let f = fract( p );
	let w = f * f * ( 3.0 - 2.0 * f );
	let a = hachage( i ); let b = hachage( i + vec2<f32>( 1.0, 0.0 ) );
	let c = hachage( i + vec2<f32>( 0.0, 1.0 ) ); let d = hachage( i + vec2<f32>( 1.0, 1.0 ) );
	return mix( mix( a, b, w.x ), mix( c, d, w.x ), w.y ) * 2.0 - 1.0;
}`, [outils]);

const silhouette = wgslFn(/* wgsl */`
fn silhouettePlume( yt : f32, p : vec4<f32>, carre : f32 ) -> f32 {
	let y = yt / 0.982;                                                  // marge : la pointe ne touche pas le bord de la texture
	// p = ( fin de l'élargissement basal, exposant basal, début de l'arrondi, exposant de pointe )
	if ( y <= 0.0 || y >= 1.0 ) { return 0.0; }
	let base = pow( sin( 1.5707963 * clamp( y / p.x, 0.0, 1.0 ) ), p.y );
	let t = clamp( ( y - p.z ) / ( 1.0 - p.z ), 0.0, 1.0 );
	return base * pow( max( 0.0, 1.0 - pow( t, p.w ) ), 1.0 / carre );
}`);

// Un échantillon : renvoie A (mode 0) ou B (mode 1)
const echantillon = wgslFn(/* wgsl */`
fn echantillonPlume( uvp : vec2<f32>, P0 : vec4<f32>, P1 : vec4<f32>, P2 : vec4<f32>, P3 : vec4<f32>, P4 : vec4<f32>, P5 : vec4<f32>, P6 : vec4<f32>, P7 : vec4<f32>, mode : f32 ) -> vec4<f32> {
	let R = P0.x; let Nb = P0.y; let graine = P5.w;
	let xr = P1.y + P6.x * ( uvp.y - 0.5 ) * ( uvp.y - 0.5 ) * 0.5;   // rachis légèrement arqué
	let x = uvp.x * 2.0 - 1.0; let y = uvp.y;
	let cote = select( -1.0, 1.0, x >= xr );
	let X = abs( x - xr );
	let demi = select( 1.0 + xr, 1.0 - xr, x >= xr );                  // largeur de ce vexille
	let k1 = select( P1.x, P0.z, x >= xr ); let k2 = P0.w;
	let gx = k1 * X + k2 * X * X;                                       // remontée de la barbe (unités : demi-largeur)
	let dg = k1 + 2.0 * k2 * X;
	let onde = bruitPlume( vec2<f32>( y * R * 1.3 + graine * 7.1, cote * 5.0 + X * 1.5 ) ) * P6.y;
	let y0 = ( y * R - gx + onde ) / R;

	// barbe et paquet de barbes
	var b = y0 * Nb + 0.45 * bruitPlume( vec2<f32>( y0 * Nb * 0.31, graine * 3.7 + cote * 11.0 ) );
	let K = P4.x;
	let bc = b / K + 0.35 * bruitPlume( vec2<f32>( b / K * 0.7, graine + cote * 17.0 ) );
	let jp = floor( bc ); let lp = fract( bc ) - 0.5;
	let hp = hachage( vec2<f32>( jp + 91.0 * cote, graine * 13.0 + 5.0 ) );

	// extrémité de la barbe : intersection avec la silhouette
	var a0 = 0.0; var a1 = demi * 1.04;
	for ( var i = 0; i < 12; i++ ) {
		let m = 0.5 * ( a0 + a1 );
		let s = demi * silhouettePlume( y0 + ( k1 * m + k2 * m * m ) / R + P7.y * hp, P2, P3.x );  // chaque paquet s'arrête à sa propre longueur
		if ( m < s ) { a0 = m; } else { a1 = m; }
	}
	let Xe = max( a0, 1e-3 );
	var t = X / Xe;                                                      // 0 au rachis, 1 au bout de la barbe

	// fentes : les paquets se resserrent vers l'extérieur et laissent un jour entre eux
	let ouvre = P4.y * step( 1.0 - P4.z, hp ) * smoothstep( 0.15, 1.0, t ) * ( 0.4 + 0.6 * hp );
	var vide = 0.0;
	if ( abs( lp ) > 0.5 * ( 1.0 - ouvre ) ) { vide = 1.0; }
	b += lp * K * ouvre * 0.8;

	let id = floor( b ); let fr = fract( b ) - 0.5;
	let hb = hachage( vec2<f32>( id + 211.0 * cote, graine * 29.0 + 1.0 ) );
	let hb2 = hachage( vec2<f32>( id * 1.7 + 37.0 * cote, graine * 31.0 + 9.0 ) );
	let ronge = 0.5 + 0.5 * bruitPlume( vec2<f32>( id / 6.0, graine * 5.3 + cote * 23.0 ) ); let usure = ronge * ronge;  // l'usure ronge les barbes par touffes : entre deux, le bord est presque lisse
	t = t / ( 1.0 - P3.w * mix( hb * hb, ( 0.15 + 1.5 * usure ) * hb + 0.3 * usure + 0.9 * step( 0.97, hb2 ), P7.w ) );  // longueurs inégales

	// liberté : 0 = vexille fermé, 1 = barbe isolée
	let fp = mix( P3.y, P3.z, smoothstep( 0.45, 0.98, y0 ) ) * mix( 1.0, 0.3 + 1.6 * usure, P7.w );
	var libre = smoothstep( 1.0 - fp, 1.0 - fp * 0.25, t );
	libre = max( libre, P4.w * smoothstep( 0.0, 0.25, t ) );
	let duvet = 1.0 - smoothstep( P5.x * 0.6, P5.x + 1e-4, y0 );
	libre = max( libre, duvet );

	// épaisseur de la barbe (fraction du pas), effilée au bout
	let ep = mix( 0.56, P5.y * ( 0.75 + 0.5 * hb2 ) * ( 1.0 - P7.z * pow( clamp( t, 0.0, 1.0 ), 5.0 ) ), libre );
	let serp = duvet * 0.35 * sin( X * 21.0 + hb * 40.0 ) + libre * 0.16 * bruitPlume( vec2<f32>( X * 9.0, id * 1.31 + graine ) );
	let fr2 = fr + serp;
	var c = 1.0 - smoothstep( ep - 0.05, ep + 0.05, abs( fr2 ) );
	c *= 1.0 - smoothstep( 0.985, 1.0, t );
	c *= 1.0 - vide;
	c *= smoothstep( 0.0, 0.004, y0 );
	c *= 1.0 - smoothstep( P7.x - 0.006, P7.x + 0.006, y0 );            // plus de barbes au-delà : la pointe est échancrée

	// relief des barbes
	let haut = max( 0.0, 1.0 - 4.0 * fr2 * fr2 );
	let pente = -8.0 * fr2;                                              // d(haut)/d(b)
	let l = 1.0 / sqrt( 1.0 + dg * dg );
	var n = vec2<f32>( -( -dg * cote ) * l, -l ) * pente * 0.25 * P5.z;    // perpendiculaire à la barbe
	let tilt = ( hp - 0.5 ) * P6.z + ( hb - 0.5 ) * P6.w;
	n += vec2<f32>( dg * cote * l, -l ) * tilt;

	// rachis
	let rr = P1.z * pow( max( 0.0, 1.0 - y / P1.w ), 0.62 ) + 0.0015;
	let rac = ( 1.0 - smoothstep( rr * 0.75, rr * 1.05, X ) ) * ( 1.0 - smoothstep( P1.w * 0.97, P1.w, y ) );
	if ( rac > 0.0 ) {
		let nr = ( x - xr ) / max( rr, 1e-3 );
		n = mix( n, vec2<f32>( clamp( nr, -1.0, 1.0 ) * 0.7, 0.0 ), rac );
		c = max( c, rac * smoothstep( 0.0, 0.004, y ) );
	}
	if ( mode < 0.5 ) { return vec4<f32>( c, mix( haut, 1.0, rac ), hb, rac ); }
	return vec4<f32>( clamp( n * 0.5 + 0.5, vec2<f32>( 0.0 ), vec2<f32>( 1.0 ) ), clamp( y0, 0.0, 1.0 ), libre * ( 1.0 - rac ) );
}`, [outils, bruit, silhouette]);

const texelPlume = wgslFn(/* wgsl */`
fn texelPlume( uvp : vec2<f32>, taille : vec2<f32>, P0 : vec4<f32>, P1 : vec4<f32>, P2 : vec4<f32>, P3 : vec4<f32>, P4 : vec4<f32>, P5 : vec4<f32>, P6 : vec4<f32>, P7 : vec4<f32>, mode : f32 ) -> vec4<f32> {
	var s = vec4<f32>( 0.0 );
	for ( var j = 0; j < 5; j++ ) { for ( var i = 0; i < 5; i++ ) {
		let d = ( vec2<f32>( f32( i ), f32( j ) ) + 0.5 ) / 5.0 - 0.5;
		s += echantillonPlume( uvp + d / taille, P0, P1, P2, P3, P4, P5, P6, P7, mode );
	} }
	return s / 25.0;
}`, [echantillon]);

// ── Descriptions des plumes ──────────────────────────────────────────────────
// R : longueur / demi-largeur ; n : nombre de barbes ; kd, kg : cotangente de l'angle des
// barbes (droite, gauche) ; k2 : courbure ; xr : décalage du rachis ; rr : son épaisseur ;
// sil : [fin d'élargissement, exposant, début de pointe, exposant] ; carre : pointe plus
// carrée ; fl, fp : part libre des barbes (côté, pointe) ; jit : inégalité des longueurs ;
// K, ouv, prob : paquets et fentes ; lache : barbes disjointes partout ; duvet : base
// duveteuse ; eb : épaisseur d'une barbe libre ; relief ; arc ; onde ; tp, tb : inclinaisons
// aléatoires des paquets et des barbes ; arret : insertion de la dernière barbe (pointe échancrée) ; dents : inégalité des paquets à la pointe ;
// fil : finesse du bout des barbes ; usure : part de leur inégalité qui vient par touffes, et non d'une barbe à l'autre.
const T = {
  tete: { R: 4.2, n: 30, kd: 2.9, kg: 2.9, k2: 1.4, rr: 0.010, fin: 0.6, sil: [0.4, 0.7, 0.78, 2.4], carre: 2.4, fl: 0.32, fp: 0.42, jit: 0.10, K: 3, ouv: 0.24, prob: 0.7, lache: 0.22, duvet: 0.15, eb: 0.36, relief: 0.45, onde: 0.06, tp: 0.26, tb: 0.16, arret: 0.96, dents: 0.13 },
  cou: { R: 8.0, n: 15, kd: 4.6, kg: 4.6, k2: 3.6, rr: 0.020, fin: 0.7, sil: [0.35, 0.6, 0.78, 2.4], carre: 2.4, fl: 0.05, fp: 0.18, jit: 0.12, K: 2.6, ouv: 0.18, prob: 0.55, lache: 0.0, duvet: 0.2, eb: 0.44, relief: 0.42, onde: 0.10, tp: 0.22, tb: 0.14, arret: 0.97, dents: 0.12 },
  collier: { R: 7, n: 22, kd: 4.2, kg: 4.2, k2: 3.2, rr: 0.016, fin: 0.7, sil: [0.35, 0.6, 0.8, 2.6], carre: 2.6, fl: 0.35, fp: 0.55, jit: 0.22, K: 3.2, ouv: 0.16, prob: 0.5, lache: 0.42, duvet: 0.12, eb: 0.42, relief: 0.5, onde: 0.1, tp: 0.2, tb: 0.16, arret: 0.96, dents: 0.07 },
  corps: { R: 3.7, n: 58, kd: 1.9, kg: 1.9, k2: 1.1, rr: 0.012, fin: 0.7, sil: [0.42, 0.72, 0.68, 2.4], carre: 2.3, fl: 0.42, fp: 0.52, jit: 0.16, K: 5, ouv: 0.20, prob: 0.6, lache: 0.05, duvet: 0.26, eb: 0.30, relief: 0.38, onde: 0.09, tp: 0.18, tb: 0.14, arret: 0.96, dents: 0.05 },
  duvet: { R: 4.0, n: 34, kd: 1.5, kg: 1.5, k2: 0.25, rr: 0.025, fin: 0.82, sil: [0.35, 0.7, 0.4, 1.8], carre: 1.6, fl: 0.8, fp: 0.95, jit: 0.5, K: 4, ouv: 0.45, prob: 0.8, lache: 0.6, duvet: 0.5, eb: 0.2, relief: 0.5, onde: 0.2, tp: 0.4, tb: 0.35 },
  couverture: { R: 3.5, n: 84, kd: 1.05, kg: 1.05, k2: 0.28, rr: 0.024, fin: 0.96, sil: [0.38, 0.7, 0.72, 2.5], carre: 2.25, fl: 0.03, fp: 0.055, jit: 0.05, K: 9, ouv: 0.08, prob: 0.16, lache: 0.0, duvet: 0.24, eb: 0.5, relief: 0.42, onde: 0.03, tp: 0.1, tb: 0.1, fil: 0.25, usure: 1 },
  longue: { R: 5.6, n: 70, kd: 1.35, kg: 1.35, k2: 0.26, rr: 0.035, fin: 0.95, sil: [0.3, 0.7, 0.62, 2.2], carre: 1.95, fl: 0.14, fp: 0.24, jit: 0.16, K: 8, ouv: 0.16, prob: 0.4, lache: 0.0, duvet: 0.25, eb: 0.3, relief: 0.5, onde: 0.04, tp: 0.14, tb: 0.12 },
};
const G = {
  primaire: { R: 13.5, n: 340, kd: 1.15, kg: 2.6, k2: 0.18, xr: -0.52, rr: 0.05, fin: 0.985, sil: [0.12, 0.7, 0.8, 2.0], carre: 1.75, fl: 0.02, fp: 0.05, jit: 0.025, K: 16, ouv: 0.05, prob: 0.12, lache: 0, duvet: 0.05, eb: 0.46, relief: 0.4, arc: -0.25, onde: 0.03, tp: 0.05, tb: 0.05, fil: 0.3, usure: 1 },
  secondaire: { R: 8.4, n: 250, kd: 1.05, kg: 1.7, k2: 0.2, xr: -0.34, rr: 0.042, fin: 0.985, sil: [0.14, 0.7, 0.86, 2.6], carre: 2.3, fl: 0.02, fp: 0.04, jit: 0.025, K: 14, ouv: 0.05, prob: 0.07, lache: 0, duvet: 0.07, eb: 0.5, relief: 0.4, arc: -0.2, onde: 0.03, tp: 0.06, tb: 0.05, fil: 0.3, usure: 1 },
  rectrice: { R: 9.2, n: 280, kd: 1.1, kg: 1.35, k2: 0.2, xr: -0.14, rr: 0.045, fin: 0.985, sil: [0.12, 0.7, 0.9, 2.8], carre: 2.4, fl: 0.03, fp: 0.09, jit: 0.04, K: 12, ouv: 0.08, prob: 0.3, lache: 0, duvet: 0.06, eb: 0.44, relief: 0.42, arc: -0.12, onde: 0.03, tp: 0.07, tb: 0.06, fil: 0.35, usure: 1 },
};

/** Indices de couches : [première, nombre de variantes]. */
export const COUCHES = {
  petites: { tete: [0, 4], cou: [4, 5], corps: [9, 4], duvet: [13, 3], couverture: [16, 5], longue: [21, 3], collier: [24, 3] },
  grandes: { primaire: [0, 4], secondaire: [4, 4], rectrice: [8, 3] },
};
const NB = { petites: 27, grandes: 11 };

/** Silhouette d'un type (mêmes formules que le shader), pour ajuster la géométrie au plus près. */
export function largeurSilhouette(type, y) {
  const d = T[type] || G[type];
  y /= 0.982;
  if (y <= 0 || y >= 1) return 0;
  const [a, e, z, p] = d.sil;
  const base = Math.pow(Math.sin(Math.PI / 2 * Math.min(1, y / a)), e);
  const t = Math.max(0, (y - z) / (1 - z));
  return base * Math.pow(Math.max(0, 1 - Math.pow(t, p)), 1 / d.carre);
}

/** Demi-largeur réellement couverte à la hauteur y : sous la première barbe, la base de la plume n'est qu'un V étroit autour du rachis. */
export function largeurBarbes(type, y) {
  const { R, kd, kg = kd, k2 } = T[type] || G[type], k = Math.max(kd, kg);
  return Math.min(largeurSilhouette(type, y), (Math.sqrt(k * k + 4 * k2 * Math.max(0, y) * R) - k) / (2 * k2));
}

export function creerAtlas(renderer, { qualite = 1 } = {}) {
  const tailles = {
    petites: qualite >= 1 ? [512, 1024] : [256, 512],
    grandes: qualite >= 1 ? [512, 2048] : [256, 1024],
  };
  const P = Array.from({ length: 8 }, () => uniform(new THREE.Vector4()));
  const uMode = uniform(0), uTaille = uniform(new THREE.Vector2());
  const m = new THREE.NodeMaterial();
  m.name = 'Atlas de plumes';
  m.fragmentNode = texelPlume(uv(), uTaille, P[0], P[1], P[2], P[3], P[4], P[5], P[6], P[7], uMode);
  const quad = new THREE.QuadMesh(m);
  const alea = (i, k) => { const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return x - Math.floor(x); };

  const sortie = {};
  const avant = renderer.getRenderTarget();
  for (const [famille, defs] of [['petites', T], ['grandes', G]]) {
    const [l, h] = tailles[famille];
    const cible = nom => {
      const rt = new THREE.RenderTarget(l, h, {
        depth: NB[famille], type: THREE.UnsignedByteType, format: THREE.RGBAFormat, colorSpace: THREE.NoColorSpace,
        generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
        wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping, depthBuffer: false, anisotropy: 8,
      });
      rt.texture.name = `atlas ${famille} ${nom}`;
      return rt;
    };
    const A = cible('A'), B = cible('B');
    uTaille.value.set(l, h);
    for (const [type, [debut, nb]] of Object.entries(COUCHES[famille])) {
      const d = defs[type];
      for (let v = 0; v < nb; v++) {
        const j = k => 1 + (alea(debut + v + 1, k) - 0.5) * 0.16; // variantes
        P[0].value.set(d.R, Math.round(d.n * j(1)), d.kd * j(2), d.k2);
        P[1].value.set(d.kg * j(3), d.xr || 0, d.rr, d.fin);
        P[2].value.set(d.sil[0], d.sil[1], Math.min(0.94, d.sil[2] * (1 + (j(4) - 1) * 0.6)), d.sil[3] * j(5));
        P[3].value.set(d.carre * j(6), d.fl, Math.min(0.98, d.fp * j(7)), d.jit);
        P[4].value.set(d.K, d.ouv, d.prob, d.lache);
        P[5].value.set(d.duvet, d.eb, d.relief, debut * 3.1 + v * 7.7 + 1.3);
        P[6].value.set((d.arc || 0) + (alea(v, 8) - 0.5) * 0.12, d.onde, d.tp, d.tb);
        P[7].value.set(d.arret ? d.arret + (alea(v, 9) - 0.5) * 0.06 : 2, d.dents || 0, d.fil ?? 0.8, d.usure || 0);
        for (const [rt, mode] of [[A, 0], [B, 1]]) {
          uMode.value = mode;
          renderer.setRenderTarget(rt, debut + v);
          quad.render(renderer);
        }
      }
    }
    sortie[famille] = { A: A.texture, B: B.texture, cibles: [A, B], couches: COUCHES[famille], taille: [l, h] };
  }
  renderer.setRenderTarget(avant);
  return sortie;
}

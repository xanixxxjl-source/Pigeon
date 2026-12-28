// ─────────────────────────────────────────────────────────────────────────────
// La recette de la pierre, en WGSL, sur le parapet développé à plat
// (s le long du quai, w le long du profil, en millimètres).
//
// Calcaire grossier du Lutétien. Dehors, le « calcin », une peau grise que la pluie a durcie et que
// l'usage a lissée ; là où elle a cédé, une pierre blonde et rongée d'où sortent des débris de
// coquilles, des oolithes, des nummulites. Des vacuoles en nuées, et un siècle et demi de quai.
//
//   repère    : dans quel bloc est-on, à quelle distance du joint ; où l'arête est écornée
//   relief    : la pierre nue — ciment, grains, vacuoles, fossiles, fissures, arêtes
//   voile     : les lichens, épaisseur et couleur ; un noyau à part, pour qu'il se compile à côté
//   habillage : ce que le temps y a mis — patine, sable, mortier, mousse, lichens, croûte noire.
//               Il lit le relief nu et ses versions floues : la crasse va dans les creux,
//               l'usure éclaircit les bosses, la poussière comble les cuvettes.
//   micro     : pavé périodique de 10 cm, au vingtième de millimètre — pâte, débris, pores
//   sucre     : bloc périodique de cristaux, dans la masse, pour les vues à la loupe
// ─────────────────────────────────────────────────────────────────────────────
import { wgsl, wgslFn } from 'three/tsl';

/** Profil : demi-largeur du plat, rayon de l'arête (unités) et décalage de l'axe en profondeur. */
export const PROFIL = { plat: 1.78, rayon: 0.22, axe: -0.1, bas: 9 };
const QUART = PROFIL.rayon * Math.PI / 2;

/** Joints verticaux par assise (mm le long du quai) ; l'assise 0 est la tablette qui porte l'oiseau. */
export const JOINTS = [
  [-1000, -340, 160, 850],
  [-1230, -640, -70, 470],
  [-930, -390, 220, 760],
];
const LITS = [342, 676]; // profondeur des lits de mortier sur les faces (mm)

/** Point d'appui des pieds dans le plan développé (mm), rayon de la zone plane et de son raccord. */
export const PIEDS = { s: -10.6, w: 10.4, r0: 62, r1: 112 };

// Lichens placés à la main autour de l'oiseau (s, w, rayon en mm, sorte) : 0 gris-vert, 1 orangé, 2 crayeux, 3 noir.
const THALLES = [
  [243, -146, 33, 0], [214, 22, 12, 1], [229, 6, 6, 1], [197, -72, 8, 2], [262, -40, 15, 2],
  [-268, -92, 14, 1], [-250, -112, 6, 1], [-226, -44, 21, 0], [-152, -168, 11, 3], [-268, 8, 13, 2],
  [-58, 188, 38, 2], [64, 156, 16, 1], [87, 149, 7, 1], [-132, 158, 12, 0], [22, -172, 14, 0], [118, -150, 6, 3],
];

// Éclats de l'arête côté fleuve, celle qui se découpe sur l'eau (s, demi-largeur, profondeur en mm). Où plusieurs se chevauchent, leurs plans se coupent en crêtes vives.
const ECLATS = [[-87, 18, 8], [-64, 21, 9.5], [-78, 34, 5.5], [90, 14, 6.5], [101, 11, 4.5], [-240, 27, 9], [-219, 22, 6.5]];

// Nummulites dégagées à la main, là où l'œil passe (s, w, rayon en mm, orientation).
const LIARDS = [[-62, 96, 4.6, 0.4], [-88, 121, 6.2, 2.1], [-41, 131, 3.4, 4.0], [-104, 74, 3.1, 1.2], [38, 104, 5.4, 3.3], [66, 82, 3.6, 5.1], [112, 60, 4.8, 0.9], [-158, 88, 5.0, 2.8], [-72, -96, 5.2, 1.7], [64, -92, 4.4, 4.6], [6, 118, 2.9, 0.2], [-127, 34, 3.8, 5.7]];

export const f1 = x => { const t = String(+x.toFixed(4)); return /[.e]/.test(t) ? t : t + '.0'; };

// ── Table des bruits ─────────────────────────────────────────────────────────
// nom : [longueur d'onde en mm, domaine] ; domaine q : pierre, d : pierre déformée, p : parapet.
// Ils sont lus dans une dalle précalculée, en une seule boucle : le shader reste court et se
// compile vite. Dans le WGSL qui suit, « @nom » désigne la valeur lue (≈ −1…1).
const BRUITS = {
  creux1: [150, 'q'], creux2: [62, 'q'], rive: [210, 'p'], peau1: [78, 'd'], peau2: [31, 'd'], peau3: [11.5, 'd'], peau4: [4.3, 'q'],
  fin1: [2.7, 'q'], fin2: [1.45, 'q'], fin3: [0.82, 'q'], nuee1: [48, 'd'], nuee2: [15, 'd'],
  arete1: [83, 'p'], arete2: [17, 'p'], jeu1: [29, 'p'], jeu2: [8.5, 'p'], jeu3: [3.2, 'p'],
  veine1: [58, 'q'], veine2: [27, 'q'], veine3: [12.5, 'd'], veine4: [5.2, 'q'], ocre1: [41, 'd'], ocre2: [13, 'q'],
  pat1: [52, 'd'], pat2: [14, 'd'], pat3: [4.1, 'q'], pat4: [1.7, 'q'], teinte1: [2.3, 'q'], teinte2: [0.9, 'q'],
  sable1: [44, 'd'], sable2: [12, 'q'], sable3: [3.4, 'q'], lich1: [135, 'q'], lich2: [47, 'q'],
  mousse1: [23, 'p'], mousse2: [6.1, 'p'], mousse3: [1.9, 'p'], humide: [66, 'p'], croute1: [57, 'p'], croute2: [16, 'p'],
};
const GLOBAUX = Object.keys(BRUITS);

/** Ajoute à un morceau de WGSL la lecture groupée des bruits qu'il cite, et remplace ses @nom. */
function avecBruits(nom, code) {
  const noms = [...new Set([...code.matchAll(/@(\w+)/g)].map(m => m[1]))], n = noms.length, liste = f => noms.map(f).join(', ');
  for (const k of noms) if (!BRUITS[k]) throw new Error(`bruit inconnu : ${k}`);
  return wgsl(/* wgsl */`
const p${nom}Ech = array<f32, ${n}>( ${liste(k => f1(1 / BRUITS[k][0]))} );
const p${nom}Dom = array<i32, ${n}>( ${liste(k => 'qdp'.indexOf(BRUITS[k][1]))} );
const p${nom}Num = array<i32, ${n}>( ${liste(k => GLOBAUX.indexOf(k))} );
fn pLire${nom}( p : vec2<f32>, R : PRepere, BR : texture_2d<f32>, eb : sampler ) -> array<f32, ${n}> {
	var n : array<f32, ${n}>;
	for ( var k = 0; k < ${n} + pNul; k++ ) { let d = p${nom}Dom[ k ]; n[ k ] = pB( select( select( p, R.qd, d == 1 ), R.q, d == 0 ) * p${nom}Ech[ k ], p${nom}Num[ k ], BR, eb ); }
	return n;
}
` + code.replace(/@(\w+)/g, (_, k) => `n[ ${noms.indexOf(k)} ]`), [repere]);
}

export const outils = wgsl(/* wgsl */`
// Toujours nul, ce que le compilateur ne peut pas savoir : il renonce à dérouler les boucles, et les noyaux se compilent deux fois plus vite.
var<private> pNul : i32;
const DEUX_PI = 6.2831853;
const PLAT = ${f1(PROFIL.plat * 100)};
const ARR = ${f1(PROFIL.rayon * 100)};
const QUART = ${f1(QUART * 100)};

fn pHach( p : vec2<i32>, g : u32 ) -> u32 {
	var h = ( bitcast<u32>( p.x ) * 0x9E3779B1u ) ^ ( bitcast<u32>( p.y ) * 0x85EBCA77u ) ^ ( g * 0xC2B2AE3Du );
	h = ( h ^ ( h >> 15u ) ) * 0x2C1B3C6Du;
	h = ( h ^ ( h >> 12u ) ) * 0x297A2D39u;
	return h ^ ( h >> 15u );
}
fn pH2( p : vec2<i32>, g : u32 ) -> vec2<f32> {
	let h = pHach( p, g );
	return vec2<f32>( f32( h & 0xffffu ), f32( h >> 16u ) ) / 65536.0;
}
fn pH4( p : vec2<i32>, g : u32 ) -> vec4<f32> {
	let h = pHach( p, g ); var k = ( h ^ 0x5bd1e995u ) * 0x2C1B3C6Du; k = k ^ ( k >> 13u );
	return vec4<f32>( f32( h & 0xffffu ), f32( h >> 16u ), f32( k & 0xffffu ), f32( k >> 16u ) ) / 65536.0;
}
fn pCarre( x : f32 ) -> f32 { return x * x; }
fn pMin( a : f32, b : f32, k : f32 ) -> f32 { let h = max( k - abs( a - b ), 0.0 ) / k; return min( a, b ) - h * h * k * 0.25; }

// Du plan développé (s, w, hauteur) au profil réel (le long du quai, profondeur depuis l'axe, vertical), et retour ; en millimètres
fn pEnrouler( q : vec3<f32> ) -> vec3<f32> {
	let a = abs( q.y ); let f = clamp( ( a - PLAT ) / ARR, 0.0, 1.5707963 ); let R = ARR + q.z;
	return vec3<f32>( q.x, sign( q.y ) * ( min( a, PLAT ) + R * sin( f ) ), R * cos( f ) - ARR - max( a - PLAT - QUART, 0.0 ) );
}
fn pDerouler( P : vec3<f32> ) -> vec3<f32> {
	let t = abs( P.y ) - PLAT; if ( t <= 0.0 ) { return P; }
	let y = P.z + ARR; if ( y <= 0.0 ) { return vec3<f32>( P.x, sign( P.y ) * ( PLAT + QUART - y ), t - ARR ); }
	return vec3<f32>( P.x, sign( P.y ) * ( PLAT + ARR * atan2( t, y ) ), length( vec2<f32>( t, y ) ) - ARR );
}

// Bruit n° k, lu dans la dalle (32 mailles de période, 4 bruits indépendants)
fn pB( x : vec2<f32>, k : i32, BR : texture_2d<f32>, eb : sampler ) -> f32 {
	return textureSampleLevel( BR, eb, ( x + vec2<f32>( 3.71, 8.33 ) * f32( k ) ) / 32.0, 0.0 )[ k & 3 ];
}
`);

const repere = wgsl(/* wgsl */`
const JOINTS = array<f32, 12>( ${JOINTS.flat().map(f1).join(', ')} );

// Où l'on est : distance signée au joint vertical (dj), au lit de mortier (lit), profondeur sur la face (prof),
// hasards du bloc (ha, hb), coordonnées dans la pierre (q) et leur version déformée (qd) : rien n'est rectiligne ici.
// eclat : là où l'arête est écornée, hauteur du plan de cassure (mm), fraîcheur, présence (0…1).
struct PRepere { dj : f32, lit : f32, prof : f32, ha : vec4<f32>, hb : vec4<f32>, q : vec2<f32>, qd : vec2<f32>, w : array<vec2<f32>, 3>, eclat : vec3<f32> }

// Coupe plane de l'arête : plan à la distance D du centre de l'arrondi, normale inclinée de f0 sur la verticale ; u : abscisse développée depuis le bord du plat.
// x : hauteur du plan (mm), y : abscisse le long du plan
fn pCoupe( u : f32, D : f32, f0 : f32 ) -> vec2<f32> {
	let s = sin( f0 ); let c = cos( f0 );
	if ( u <= 0.0 ) { return vec2<f32>( ( D - u * s ) / c - ARR, u / c - D * s / c ); }
	if ( u >= QUART ) { return vec2<f32>( ( D + ( u - QUART ) * c ) / s - ARR, D * c / s + ( u - QUART ) / s ); }
	let a = u / ARR - f0; let k = max( cos( a ), 0.05 ); return vec2<f32>( D / k - ARR, D * sin( a ) / k );
}
fn pOndes( q : vec2<f32>, BR : texture_2d<f32>, eb : sampler ) -> array<vec2<f32>, 3> {
	var w : array<vec2<f32>, 3>; var e = array<f32, 3>( 24.0, 6.5, 2.2 );
	for ( var k = 0; k < 3 + pNul; k++ ) { w[ k ] = vec2<f32>( pB( q / e[ k ], 62 + 2 * k, BR, eb ), pB( q / e[ k ], 63 + 2 * k, BR, eb ) ); }
	return w;
}

fn pReperer( p : vec2<f32>, graine : f32, BR : texture_2d<f32>, eb : sampler ) -> PRepere {
	var R : PRepere;
	let onde = 0.9 * pB( p.yy / 47.0 + p.xx / 90.0, 60, BR, eb ) + 0.45 * pB( p.yy / 11.0 + p.xx / 14.0, 61, BR, eb );
	R.prof = abs( p.y ) - PLAT - QUART + ARR; R.dj = 1e6; R.lit = 1e6;
	var a = 0; if ( R.prof > ${f1(LITS[0])} ) { a = 1; } if ( R.prof > ${f1(LITS[1])} ) { a = 2; }
	var id = 0; var joints = JOINTS;
	for ( var k = 0; k < 4 + pNul; k++ ) {
		let x = p.x - joints[ a * 4 + k ] - onde - 0.012 * p.y * ( f32( k ) - 1.4 );
		if ( x > 0.0 ) { id = k + 1; }
		if ( abs( x ) < abs( R.dj ) ) { R.dj = x; }
	}
	if ( R.prof > ARR ) { R.lit = min( abs( R.prof - ${f1(LITS[0])} + onde ), abs( R.prof - ${f1(LITS[1])} + onde ) ); }
	id += a * 7 + select( 0, 31, p.y < -PLAT - QUART && a > 0 );
	R.ha = pH4( vec2<i32>( id, 17 ), 50u ); R.hb = pH4( vec2<i32>( id, 18 ), 51u );
	// la lèvre d'un joint plonge à soixante degrés : la pierre y est lue le long de la pente, sans quoi grains et creux s'étireraient en écailles
	let dans = R.ha.xy * 3000.0 + graine * 131.0; R.q = p + dans - vec2<f32>( sign( R.dj ) * 0.055 * pCarre( max( 11.0 - abs( R.dj ), 0.0 ) ), 0.0 ); R.w = pOndes( R.q, BR, eb ); R.eclat = vec3<f32>( 99.0, 0.0, 0.0 );

	// éclats francs de l'arête : la cassure est un plan ; on y lit la pierre à plat, sans quoi ses grains s'étireraient avec la pente
	let u = abs( p.y ) - PLAT; var long = 0.0;
	if ( u > -70.0 && u < QUART + 60.0 ) {
		var places = array<vec3<f32>, ${ECLATS.length}>( ${ECLATS.map(e => `vec3<f32>( ${e.map(f1).join(', ')} )`).join(', ')} );
		for ( var k = 0; k < ${6 + ECLATS.length} + pNul; k++ ) {
			let gros = k < 3; let main = k > 5; let T = select( 43.0, 118.0, gros ); var i0 = vec2<i32>( i32( floor( p.x / T ) ) + ( k % 3 ) - 1, select( 0, 1, p.y > 0.0 ) + select( 4, 0, gros ) ); if ( main ) { i0 = vec2<i32>( k, 9 ); }
			let a = pH4( i0, 95u ); if ( select( a.x > 0.58, p.y > 0.0, main ) ) { continue; }
			let e = pH4( i0, 96u ); var l = T * mix( 0.14, 0.42, a.z ); var x = p.x - ( f32( i0.x ) + 0.15 + 0.7 * a.y ) * T; var creux = select( 3.4, 6.6, gros ) * ( 0.45 + 0.75 * a.w );
			if ( main ) { let t = places[ k - 6 ]; x = p.x - t.x; l = t.y; creux = t.z; }
			let D = ARR - creux * ( 1.0 - pow( abs( x / l + 0.34 * R.w[ 0 ].x + 0.12 * R.w[ 1 ].y ), 2.6 ) ) + 1.5 * R.w[ 0 ].y + 0.45 * R.w[ 1 ].x + 0.15 * R.w[ 2 ].x;
			let z = pCoupe( u, D, 0.50 + 0.55 * e.x ); if ( z.x < R.eclat.x ) { R.eclat = vec3<f32>( z.x, e.y, 0.0 ); long = z.y + 53.0 * f32( k ); }
		}
		R.eclat.z = smoothstep( 0.0, 0.8, min( pCoupe( u, 0.95 * ARR, 0.785 ).x, -0.7 ) - R.eclat.x ); // là où le plan passe sous la pierre
		if ( R.eclat.z > 0.0 ) { R.q = vec2<f32>( p.x, sign( p.y ) * ( PLAT + long ) ) + dans; R.w = pOndes( R.q, BR, eb ); }
	}
	R.qd = R.q + 4.2 * R.w[ 0 ] + 1.4 * R.w[ 1 ];
	return R;
}
fn pPied( p : vec2<f32> ) -> f32 { return 1.0 - smoothstep( ${f1(PIEDS.r0)}, ${f1(PIEDS.r1)}, length( p - vec2<f32>( ${f1(PIEDS.s)}, ${f1(PIEDS.w)} ) ) ); }

// Formes amples : dessus bombé, rives creusées par l'usage ; chaque bloc a son niveau et ses creux, que le mortier raccorde. creux, rive : les bruits du même nom.
// Relief et habillage la calculent chacun : passée de l'un à l'autre dans une carte, elle serait arrondie, et chaque palier se verrait sur un coussin de mousse au soleil rasant.
// x : hauteur générale, sans le grain ni le joint (mm) ; y : ce que la rive a perdu
fn pAmple( p : vec2<f32>, R : PRepere, creux : vec2<f32>, rive : f32 ) -> vec2<f32> {
	let aw = abs( p.y ); let dessus = 1.0 - smoothstep( PLAT - 6.0, PLAT + 20.0, aw ); let bloc = smoothstep( 0.0, 5.0, min( abs( R.dj ), R.lit ) ); // bloc : 0 au milieu du joint
	let perte = smoothstep( 95.0, 178.0, aw ) * ( 1.0 - smoothstep( PLAT + 6.0, PLAT + QUART + 4.0, aw ) ) * ( 0.9 + 3.6 * smoothstep( -0.15, 0.65, rive + 0.35 * bloc * creux.y ) );
	return vec2<f32>( ( -2.0 * pCarre( p.y / 200.0 ) * dessus + bloc * ( 1.1 * creux.x + 0.6 * creux.y + ( R.ha.z - 0.5 ) * 1.6 ) - perte ) * ( 1.0 - 0.92 * pPied( p ) ), perte );
}
`, [outils]);

const peau = wgsl(/* wgsl */`
// Le calcin, cette croûte grise et lisse que le temps a durcie. > 0 : elle tient ; < 0 : elle est partie, et la pluie ronge la pierre blonde dessous
fn pPeau( n : vec4<f32>, aw : f32, face : f32, pied : f32, eclat : f32 ) -> f32 {
	return 0.56 * n.x + 0.50 * n.y + 0.38 * n.z + 0.22 * n.w + 0.03 + 0.08 * pied + 0.20 * face - 0.18 * smoothstep( 120.0, 178.0, aw ) * ( 1.0 - face ) - 0.9 * eclat;
}
`);

// ── 1. La pierre nue ─────────────────────────────────────────────────────────
const formes = wgsl(/* wgsl */`
// Vacuoles : au plus une par maille, de taille et d'allongement variés. x : profondeur (mm), y : pente de la paroi
fn pCavites( q : vec2<f32>, maille : f32, densite : f32, g : u32 ) -> vec2<f32> {
	let x = q / maille; let i = vec2<i32>( floor( x ) ); var m = vec2<f32>( 0.0 );
	for ( var n = 0; n < 9 + pNul; n++ ) {
		let c = i + vec2<i32>( n % 3 - 1, n / 3 - 1 ); let k = pH4( c, g );
		let vie = clamp( ( densite - k.x ) * 6.0, 0.0, 1.0 );
		if ( vie <= 0.0 ) { continue; }
		let e = pH4( c, g + 1u ); let co = cos( e.x * DEUX_PI ); let si = sin( e.x * DEUX_PI );
		let d = x - vec2<f32>( c ) - 0.2 - 0.6 * k.yz;
		let R = vie * mix( 0.10, 0.44, k.w * k.w ); let etroit = 1.0 + 1.2 * e.y * e.y;
		let v = vec2<f32>( co * d.x + si * d.y, ( co * d.y - si * d.x ) * etroit ); let l = length( v ); if ( l >= R ) { continue; }
		let t = clamp( ( l / R - 0.30 ) / 0.70, 0.0, 1.0 ); let fond = 5.0 * tanh( R * maille * ( 0.085 + 0.105 * e.z ) ); let z = fond * ( 1.0 - t * t * ( 3.0 - 2.0 * t ) ) * ( 1.0 - 0.22 * l / R );
		if ( z > m.x ) { m = vec2<f32>( z, fond * 10.0 * t * ( 1.0 - t ) / ( R * maille ) * length( vec2<f32>( v.x, v.y * etroit ) ) / max( l, 1e-4 ) ); }
	}
	return m;
}

// Débris pris dans la masse — coquilles brisées, oolithes, petits galets : des ellipsoïdes penchés, à demi noyés dans le ciment.
// x : hauteur du plus saillant au-dessus du ciment (mm), y : son hasard
fn pGrains( q : vec2<f32>, maille : f32, densite : f32, g : u32 ) -> vec2<f32> {
	let x = q / maille; let i = vec2<i32>( floor( x ) ); var m = vec2<f32>( -9.0, 0.5 );
	for ( var n = 0; n < 9 + pNul; n++ ) {
		let c = i + vec2<i32>( n % 3 - 1, n / 3 - 1 ); let k = pH4( c, g ); if ( k.x > densite ) { continue; }
		let e = pH4( c, g + 1u ); let co = cos( e.x * DEUX_PI ); let si = sin( e.x * DEUX_PI );
		let d = x - vec2<f32>( c ) - 0.1 - 0.8 * k.yz; let u = co * d.x + si * d.y; let v = co * d.y - si * d.x;
		let R = mix( 0.15, 0.48, e.y ); let large = mix( 0.42, 0.95, e.z );
		let s = 1.0 - pow( abs( u / R ), 2.4 ) - pow( abs( v / ( R * large ) ), 2.4 ); if ( s <= 0.0 ) { continue; }
		let z = maille * ( R * large * ( 1.15 * sqrt( s ) - 0.38 + 0.40 * ( k.w - 0.35 ) ) + 0.22 * ( u * ( k.w - 0.5 ) + v * ( e.w - 0.5 ) ) );
		if ( z > m.x ) { m = vec2<f32>( z, fract( e.w * 5.0 + k.y * 3.0 ) ); }
	}
	return m;
}

// Nummulites, les « liards de saint Pierre » du Lutétien : lentilles de calcite à demi dégagées ; l'usure ouvre leur spirale.
// x : hauteur au-dessus du ciment (mm), y : part de la spire (sillon), z : présence
fn pNummulite( p : vec2<f32>, o : vec4<f32>, usure : f32 ) -> vec3<f32> {
	let d = p - o.xy; let co = cos( o.w ); let si = sin( o.w ); let v = vec2<f32>( co * d.x + si * d.y, ( co * d.y - si * d.x ) * ( 1.0 + 0.5 * fract( o.w * 1.7 ) ) );
	let l = length( v ); let R = o.z; if ( l >= R ) { return vec3<f32>( -9.0, 0.0, 0.0 ); }
	let a = atan2( v.y, v.x ) / DEUX_PI; let spire = fract( pow( l / R, 0.8 ) * R * 1.05 - a );
	let sillon = usure * smoothstep( 0.34, 0.10, abs( spire - 0.5 ) ) * smoothstep( 0.05, 0.2, l / R ) * smoothstep( 1.0, 0.86, l / R );
	return vec3<f32>( 0.40 * R * ( pow( 1.0 - pCarre( l / R ), 0.62 ) - 0.12 ) - 0.13 * sillon, sillon, smoothstep( 1.0, 0.94, l / R ) );
}

// Coquilles vues en section : fins arcs de calcite, tantôt en saillie, tantôt dissous. x : relief (mm), y : présence
fn pArcs( q : vec2<f32>, maille : f32, densite : f32, g : u32 ) -> vec2<f32> {
	let i = vec2<i32>( floor( q / maille ) ); var m = vec2<f32>( 0.0 );
	for ( var n = 0; n < 9 + pNul; n++ ) {
		let c = i + vec2<i32>( n % 3 - 1, n / 3 - 1 ); let k = pH4( c, g ); if ( k.x > densite ) { continue; }
		let e = pH4( c, g + 1u ); let ca = cos( e.x * DEUX_PI ); let sa = sin( e.x * DEUX_PI ); let R = maille * mix( 0.18, 0.75, e.y );
		let d = q - ( vec2<f32>( c ) + 0.2 + 0.6 * k.yz ) * maille + R * vec2<f32>( ca, sa );
		let u = d.x * ca + d.y * sa; let v = d.y * ca - d.x * sa; if ( u < 0.0 ) { continue; }
		let demi = maille * mix( 0.08, 0.30, e.z ); let ep = maille * 0.020 * ( 0.7 + 0.8 * e.w ) * ( 1.0 - 0.75 * pCarre( min( abs( v ) / demi, 1.0 ) ) );
		let s = smoothstep( ep, ep * 0.45, abs( length( d ) - R ) ) * smoothstep( demi, demi * 0.9, abs( v ) );
		if ( s > m.y ) { m = vec2<f32>( select( 0.16, -0.5, k.w > 0.62 ) * s * maille / 26.0, s ); }
	}
	return m;
}

// Moule de cérithe (cône spiralé laissé en creux par la coquille dissoute) ou empreinte de bivalve à côtes
fn pFossile( p : vec2<f32>, o : vec4<f32>, W : f32 ) -> vec2<f32> {
	let d = p - o.xy; let co = cos( o.z ); let si = sin( o.z ); let x = co * d.x + si * d.y; let y = co * d.y - si * d.x; let L = o.w;
	if ( W > 0.0 ) {
		if ( x < 0.6 || x > L * 1.03 || abs( y ) > W ) { return vec2<f32>( 0.0 ); }
		let w = W * pow( x / L, 0.92 ); let tour = fract( log( max( x + 0.42 * y, 0.05 ) / L ) / log( 0.80 ) );
		let e = 1.0 - pCarre( y / ( w * ( 0.80 + 0.20 * sin( tour * 3.14159 ) ) ) );
		if ( e <= 0.0 ) { return vec2<f32>( 0.0 ); }
		let bout = smoothstep( L * 1.03, L * 0.97, x );
		return vec2<f32>( -0.62 * w * sqrt( e ) * ( 0.62 + 0.38 * smoothstep( 0.0, 0.16, tour ) * smoothstep( 1.0, 0.86, tour ) ) * bout, bout * smoothstep( 0.0, 0.3, e ) );
	}
	let th = atan2( x, y + 0.92 * L ); let k = length( vec2<f32>( x * 1.04, y + 0.92 * L ) ) / max( 1.85 * L * pow( max( cos( th * 0.86 ), 0.0 ), 0.42 ), 0.01 );
	if ( k >= 1.0 ) { return vec2<f32>( 0.0 ); }
	let creux = 0.30 * L * ( 1.0 - k * k ) * ( 0.25 + 0.75 * k ) + 0.11 * ( 1.0 + cos( th * 27.0 ) ) * smoothstep( 0.05, 0.5, k ) + 0.025 * cos( pow( k, 1.4 ) * 46.0 );
	return vec2<f32>( -creux, smoothstep( 1.0, 0.93, k ) );
}

`, [outils, peau]);

const nue = avecBruits('Relief', /* wgsl */`
// h : hauteur ; genre : 0 ciment, sinon hasard du grain ; cav : profondeur de vacuole ; marque : > 0 calcite ou
// cassure fraîche, < 0 fissure, sillon ou piqûre (tout en mm)
struct PNue { h : f32, genre : f32, cav : f32, marque : f32 }

fn pRelief( p : vec2<f32>, graine : f32, BR : texture_2d<f32>, eb : sampler ) -> PNue {
	let R = pReperer( p, graine, BR, eb ); let n = pLireRelief( p, R, BR, eb ); let q = R.q; let w = R.w; let pied = pPied( p );
	let aw = abs( p.y ); let face = smoothstep( PLAT + QUART * 0.6, PLAT + QUART + 10.0, aw ); let ample = pAmple( p, R, vec2<f32>( @creux1, @creux2 ), @rive );

	// ── le ciment : au ras de la peau là où elle tient, en retrait là où la pluie l'a percée
	let x = pPeau( vec4<f32>( @peau1, @peau2, @peau3, @peau4 ), aw, face, pied, R.eclat.z );
	let retrait = ( 0.42 * smoothstep( 0.0, 0.035, -x ) + 1.35 * tanh( 1.4 * max( -x, 0.0 ) ) ) * ( 1.0 - 0.5 * pied ); let ronge = smoothstep( 0.02, -0.15, x );
	let pate = -0.12 - retrait + ( 0.20 * @fin1 + 0.16 * @fin2 ) * ( 0.6 + 0.9 * ronge ); let arase = 0.20 * @peau3 + 0.12 * @peau4 + 0.06 * @fin1;
	// ── les grains en sortent, du galet de cinq millimètres à l'oolithe ; là où la peau tient, elle en cache la moitié et l'usure arase les autres à son niveau, les plus durs un peu moins
	var r = pate; var genre = 0.0; var sillon = 0.0;
	var mg = array<f32, 4>( 9.0, 4.4, 2.3, 1.25 ); var dg = array<f32, 4>( 0.24, 0.46, 0.60, 0.62 );
	for ( var k = 0; k < 4 + pNul; k++ ) {
		let t = pGrains( q + mg[ k ] * ( 0.09 * w[ 1 ] + 0.05 * w[ 2 ] ), mg[ k ], dg[ k ] * mix( 0.45, 1.0, ronge ), 200u + 3u * u32( k ) );
		let z = pMin( pate + 1.7 * tanh( t.x / 1.7 ), arase + 0.34 * ( fract( t.y * 7.0 ) - 0.30 ) + 0.42 * step( 0.88, fract( t.y * 11.0 ) ) + 0.7 * ronge, 0.14 ); if ( z > r ) { genre = 0.1 + 0.9 * t.y; r = z; }
	}
	var liards = array<vec4<f32>, ${LIARDS.length}>( ${LIARDS.map(l => `vec4<f32>( ${l.map(f1).join(', ')} )`).join(', ')} );
	for ( var k = 0; k < ${LIARDS.length} + pNul; k++ ) { let t = pNummulite( p, liards[ k ], smoothstep( -0.2, 0.3, x ) ); let z = max( pate, -0.55 ) + t.x; if ( z > r ) { r = z; genre = 0.1 + 0.3 * f32( k % 2 ); sillon = t.y; } }
	let ronde = min( -0.8 * retrait, arase ); r += 0.055 * @fin2 + 0.06 * @fin3;

	// ── les lèvres du joint s'arrondissent jusqu'à soixante degrés, puis plongent tout droit. xj : distance au bord du joint (mm), chute : ce qu'elles perdent, levre : 1 sur la pente raide
	let xj = min( abs( R.dj ), R.lit ) - 4.6 - 1.1 * @jeu1 - 0.6 * @jeu2; let ra = 6.4 + 2.4 * @jeu1; let av = max( ra - xj, 0.0 );
	let arc = min( av, 0.86 * ra ); let co = sqrt( ra * ra - arc * arc ); let chute = ra - co + 1.69 * ( av - arc ); let levre = smoothstep( 0.5, 1.4, arc / co );

	// ── vacuoles, groupées en nuées ; les plus grandes évitent les pieds
	let nuee = clamp( 0.44 + 0.62 * @nuee1 + 0.38 * @nuee2, 0.04, 1.2 );
	let qc = q + 2.8 * w[ 1 ] + 1.1 * w[ 2 ]; var cavite = vec2<f32>( 0.0 );
	var mc = array<f32, 6>( 33.0, 15.0, 6.4, 2.9, 1.5, 1.1 ); var dc = array<f32, 6>( 0.22, 0.48, 0.70, 0.74, 0.66, 0.85 ); var pc = array<f32, 6>( 1.0, 0.8, 0.3, 0.0, 0.0, 0.0 ); var pore = 0.0;
	for ( var k = 0; k < 6 + pNul; k++ ) {
		let c = pCavites( mix( q, qc, min( 1.0, mc[ k ] / 6.0 ) ), mc[ k ], dc[ k ] * nuee * ( 1.0 - pc[ k ] * pied ), 240u + 3u * u32( k ) ); if ( c.x > cavite.x ) { cavite = c; }
		if ( k == 5 ) { pore = smoothstep( 0.02, 0.16, c.x ); }        // des simples piqûres, on ne voit que le trou noir
	}
	// un grain dessiné vu de dessus s'étirerait en poils le long d'une paroi : elle reste nue, le micro-relief y mettra le sien
	let cav = cavite.x * ( 1.0 + 0.16 * @fin1 + 0.10 * @peau4 ) * ( 1.0 - 0.85 * levre ); let paroi = max( smoothstep( 0.6, 1.8, cavite.y ), levre ); r = mix( r, ronde, 0.9 * paroi ); genre *= step( paroi, 0.4 );

	// ── fossiles : arcs de coquilles partout, quatre belles pièces près de l'oiseau
	var arcs = vec2<f32>( 0.0 ); for ( var k = 0; k < 2 + pNul; k++ ) { let a = pArcs( q + ( 1.2 - 0.4 * f32( k ) ) * w[ k ], select( 10.0, 27.0, k == 0 ), 0.28, 71u + 2u * u32( k ) ); arcs = vec2<f32>( arcs.x + a.x, max( arcs.y, a.y ) ); }
	var pieces = array<vec4<f32>, 4>( vec4<f32>( -131.0, 62.0, 0.62, 27.0 ), vec4<f32>( 96.0, 118.0, 3.7, 19.0 ), vec4<f32>( 84.0, 58.0, 0.9, 7.5 ), vec4<f32>( -204.0, -26.0, -1.9, 9.5 ) );
	var larg = array<f32, 4>( 4.6, 3.4, 0.0, 0.0 ); var fos = vec2<f32>( 0.0 );
	for ( var k = 0; k < 4 + pNul; k++ ) { let f = pFossile( p + 0.5 * w[ 1 ] + 0.25 * w[ 2 ], pieces[ k ], larg[ k ] ); if ( f.y > fos.y ) { fos = f; } }

	// ── fissures : lignes de niveau d'un bruit, à largeur constante
	let xf = ( q + 3.0 * w[ 1 ] + 9.0 * w[ 0 ] + 0.8 * w[ 2 ] ) / 135.0; let f0 = pB( xf, 70, BR, eb );
	let gf = vec2<f32>( pB( xf + vec2<f32>( 0.05, 0.0 ), 70, BR, eb ), pB( xf + vec2<f32>( 0.0, 0.05 ), 70, BR, eb ) ) - f0;
	let lf = 0.22 + 0.20 * @jeu2;
	let fis = ( 1.0 - smoothstep( lf * 0.4, lf * 1.3 + 0.15, abs( f0 ) / max( length( gf ) * 20.0, 0.25 ) * 135.0 ) ) * smoothstep( 0.02, 0.30, @lich1 + 0.3 * @creux2 ) * ( 1.0 - pied );

	var h = ample.x + r - cav + arcs.x * ( 1.0 - 0.5 * pied ) + fos.x - 0.9 * fis;

	// ── arêtes : usure générale, puis éclats francs
	let u = aw - PLAT; let frais = R.eclat.y * R.eclat.z;
	if ( u > -70.0 && u < QUART + 60.0 ) {
		let coupe = min( pCoupe( u, ARR * ( 0.950 + 0.035 * @arete1 ) + 0.5 * @arete2 + 0.35 * @jeu2, 0.785 ).x, R.eclat.x );
		h = pMin( h, coupe - ample.y * 0.7 + mix( 0.6, 0.34, R.eclat.z ) * ( r - cav ), 0.8 ); // la pierre se rompt à travers ses grains : une cassure est presque plane
	}

	// ── taille ancienne, lisible seulement sur les faces : coups de ciseau obliques
	h += face * 0.42 * ( abs( fract( ( p.x * 0.42 + p.y * 0.9 ) / 6.2 + 0.35 * w[ 0 ].x ) - 0.5 ) * 2.0 - 0.5 ) * smoothstep( -0.1, 0.3, x + 0.3 * @jeu1 );

	// ── joint : lèvres ébréchées, fond laissé vide pour le mortier et la mousse
	h -= chute + 2.2 * smoothstep( 0.22, 0.50, @jeu2 + 0.5 * @jeu1 + 0.3 * w[ 1 ].x + 0.12 * w[ 2 ].x ) * smoothstep( 5.0, 1.0, xj ); h = max( h, ample.x - 8.0 );
	return PNue( h, genre, max( cav, -fos.x * 0.35 ), max( arcs.y * step( 0.0, arcs.x ), 0.4 * frais ) - max( max( fis, 0.6 * sillon ), pore * ( 1.0 - levre ) ) );
}
`);

/** Noyau « relief » : hauteur nue (mm) et masques utiles à l'habillage. */
export const relief = wgslFn(/* wgsl */`
fn pCuireRelief( sH : texture_storage_2d<r32float, write>, sM : texture_storage_2d<rgba8unorm, write>, BR : texture_2d<f32>, eb : sampler, id : vec3<u32>, taille : vec2<f32>, origine : vec2<f32>, pas : vec2<f32>, graine : f32 ) -> void {
	pNul = i32( id.z ); if ( f32( id.x ) >= taille.x || f32( id.y ) >= taille.y ) { return; }
	let P = pRelief( origine + ( vec2<f32>( id.xy ) + 0.5 ) * pas, graine, BR, eb );
	textureStore( sH, id.xy, vec4<f32>( P.h, 0.0, 0.0, 1.0 ) );
	textureStore( sM, id.xy, vec4<f32>( P.genre, P.cav / 4.0, 0.5 + 0.5 * P.marque, 1.0 ) );
}`, [formes, nue]);

// ── 2. Ce que le temps y a mis ───────────────────────────────────────────────
const amas = wgsl(/* wgsl */`
// Amas de grains arrondis, à demi soudés. x : hauteur (0…1), y : hasard du grain visible, z : 1 au sommet, 0 au contact
fn pAmas( x : vec2<f32>, g : u32 ) -> vec3<f32> {
	let i = vec2<i32>( floor( x ) ); var m = vec3<f32>( 0.0, 0.5, 0.0 );
	for ( var n = 0; n < 9 + pNul; n++ ) {
		let c = i + vec2<i32>( n % 3 - 1, n / 3 - 1 ); let k = pH4( c, g );
		let d = x - vec2<f32>( c ) - k.xy; let R = 0.42 + 0.48 * k.z; let e = 1.0 - dot( d, d ) / ( R * R );
		if ( e > 0.0 ) { let z = sqrt( e ) * ( 0.45 + 0.55 * k.w ); if ( z > m.x ) { m = vec3<f32>( z, fract( k.w * 7.0 + k.z * 3.0 ), e ); } }
	}
	return m;
}
`, [outils]);

const lichens = wgsl(/* wgsl */`
// marge : distance au bord (> 0 dedans), second : celle du voisin, d : position depuis le centre, R : rayon
struct PThalle { marge : f32, second : f32, d : vec2<f32>, R : f32, sorte : i32, hasard : f32 }
struct PLichen { h : f32, k : f32, c : vec3<f32> }

// Côté d'un texel (mm) : plus étroite, une fente se lirait en pointillé
var<private> pTexel : f32;

// Rayon d'un thalle dans une direction : contour irrégulier, sans couture (bruit lu sur un cercle)
fn pRayon( e : vec2<f32>, R : f32, h : f32, BR : texture_2d<f32>, eb : sampler ) -> f32 {
	return R * ( 1.0 + 0.26 * pB( e * 0.9 + h * 97.0, 80, BR, eb ) + 0.15 * pB( e * 2.6 + h * 57.0, 81, BR, eb ) );
}

// Le thalle qui recouvre le plus franchement un point : semis à trois tailles, puis ceux placés à la main
fn pChercher( p : vec2<f32>, q : vec2<f32>, densite : f32, BR : texture_2d<f32>, eb : sampler ) -> PThalle {
	var b = PThalle( -1e3, -1e3, vec2<f32>( 0.0 ), 1.0, 0, 0.0 );
	var ml = array<f32, 3>( 74.0, 31.0, 13.0 ); var fl = array<f32, 3>( 0.62, 0.70, 0.85 );
	var places = array<vec4<f32>, ${THALLES.length}>( ${THALLES.map(t => `vec4<f32>( ${t.map(f1).join(', ')} )`).join(', ')} );
	for ( var n = 0; n < ${27 + THALLES.length} + pNul; n++ ) {
		var d : vec2<f32>; var R : f32; var sorte = 0; var hasard : f32;
		if ( n < 27 ) {
			let t = n / 9; let c = vec2<i32>( floor( q / ml[ t ] ) ) + vec2<i32>( n % 3 - 1, ( n / 3 ) % 3 - 1 ); let k = pH4( c, 360u + 3u * u32( t ) );
			if ( k.x > densite * fl[ t ] ) { continue; }
			let e = pH4( c, 361u + 3u * u32( t ) ); d = q - ( vec2<f32>( c ) + 0.12 + 0.76 * k.yz ) * ml[ t ]; R = ml[ t ] * mix( 0.10, 0.42, e.x * e.x ); hasard = e.y;
			if ( e.z > 0.52 ) { sorte = 2; } if ( e.z > 0.72 ) { sorte = 1; } if ( e.z > 0.87 ) { sorte = 3; }
		} else { let t = places[ n - 27 ]; d = p - t.xy; R = t.z; sorte = i32( t.w ); hasard = fract( t.x * 0.137 ); }
		let l = length( d ); if ( l > R * 1.6 ) { continue; }
		let m = pRayon( d / max( l, 1e-3 ), R, hasard, BR, eb ) - l;
		if ( m > b.marge ) { b = PThalle( m, b.marge, d, R, sorte, hasard ); } else { b.second = max( b.second, m ); }
	}
	return b;
}

// Aréoles : un pavage aux bords courbes, étiré le long de l'axe. x : distance au bord (mm), y : hasard de l'aréole, z : hasard de ce bord-là
fn pAreoles( d : vec2<f32>, maille : f32, axe : vec2<f32>, etire : f32, g : u32 ) -> vec3<f32> {
	let x = d / maille; let i = vec2<i32>( floor( x ) ); var m1 = -9.0; var m2 = -9.0; var e1 = vec2<f32>( 0.0 ); var e2 = vec2<f32>( 1.0 ); var h1 = 0.5; var h2 = 0.5;
	for ( var n = 0; n < 9 + pNul; n++ ) {
		let c = i + vec2<i32>( n % 3 - 1, n / 3 - 1 ); let k = pH4( c, g ); var v = x - vec2<f32>( c ) - 0.05 - 0.90 * k.xy;
		v -= etire * dot( v, axe ) * axe; let e = v * mix( 0.70, 1.35, k.z ); let z = -dot( v, e );
		if ( z > m1 ) { m2 = m1; e2 = e1; h2 = h1; m1 = z; e1 = e; h1 = k.w; } else if ( z > m2 ) { m2 = z; e2 = e; h2 = k.w; }
	}
	return vec3<f32>( 0.5 * maille * ( m1 - m2 ) / max( length( e1 - e2 ), 0.1 ), h1, fract( 7.0 * ( h1 + h2 ) ) );
}

// Apothécies, les coupes où mûrissent les spores, serrées au cœur du thalle. e : maille, rayons extrêmes (mm), abondance.
// x : distance au centre de la plus haute (1 au bord, 9 s'il n'y en a pas), y : son niveau (0…1)
fn pCoupes( d : vec2<f32>, R : f32, e : vec4<f32>, g : u32 ) -> vec2<f32> {
	var m = vec2<f32>( 9.0, -1.0 ); let i = vec2<i32>( floor( d / e.x ) );
	for ( var n = 0; n < 9 + pNul; n++ ) {
		let c = i + vec2<i32>( n % 3 - 1, n / 3 - 1 ); let h = pH4( c, g ); let centre = e.x * ( vec2<f32>( c ) + 0.12 + 0.76 * h.xy );
		if ( h.w > e.w * smoothstep( 0.82, 0.30, length( centre ) / R ) ) { continue; }
		let q = length( d - centre ) / mix( e.y, e.z, h.z ); let z = fract( h.w * 9.0 ); if ( q < 1.0 && z > m.y ) { m = vec2<f32>( q, z ); }
	}
	return m;
}

// Xanthoria : des lobes bombés couchés en rosette, rang après rang vers le dehors ; le bout de chacun, un peu relevé, recouvre la base des suivants. d : position que de petites ondes ont déviée
fn pLobes( t : PThalle, d : vec2<f32>, v : vec2<f32>, coupe : vec2<f32>, g0 : u32, BR : texture_2d<f32>, eb : sampler ) -> PLichen {
	var r = PLichen( 0.0, 0.0, vec3<f32>( 0.0 ) ); let pas = clamp( 1.9 + 0.06 * t.R, 2.1, 3.2 );
	let l = length( d ); let a = atan2( d.y, d.x ) / DEUX_PI + 0.5; let k0 = i32( floor( l / pas ) );
	var z1 = 0.0; var z2 = 0.0; var bord = 0.0; var fil = 0.0; var hasard = 0.5;
	for ( var n = 0; n < 20 + pNul; n++ ) {
		let k = k0 + n / 5 - 2; if ( k < 0 ) { continue; }
		let nb = max( i32( round( 3.3 * pas * ( f32( k ) + 0.6 ) ) ), 4 ); let decalage = pH2( vec2<i32>( k, 7 ), g0 ).x;
		let j = i32( floor( a * f32( nb ) + decalage ) ) + n % 5 - 2; let h = pH4( vec2<i32>( k, ( j + nb ) % nb ), g0 );
		let angle = ( ( f32( j ) + 0.5 + 0.7 * ( h.x - 0.5 ) - decalage ) / f32( nb ) - 0.5 ) * DEUX_PI; let e = vec2<f32>( cos( angle ), sin( angle ) );
		let bout = pas * ( f32( k ) + 0.9 + 1.1 * h.y ); if ( bout > pRayon( e, t.R, t.hasard, BR, eb ) ) { continue; }
		let u = dot( d, e ); let demi = mix( 0.75, 1.35, h.z ); let x = ( u - bout ) / ( 2.2 * pas ) + 1.0; if ( x < 0.0 ) { continue; } // x : 0 à la base, 1 au bout
		let s = 1.0 - length( vec2<f32>( max( u - bout + demi, 0.0 ), d.x * e.y - d.y * e.x ) ) / ( demi * mix( 0.6, 1.0, smoothstep( 0.0, 0.7, x ) ) ); if ( s <= 0.0 ) { continue; }
		let z = 0.08 + 0.34 * x * x + 0.36 * sqrt( s * ( 2.0 - s ) ) + 0.18 * h.w;
		if ( z > z1 ) { z2 = z1; z1 = z; bord = s; fil = x; hasard = h.w; } else { z2 = max( z2, z ); }
	}
	if ( z1 <= 0.0 ) { return r; }
	let rr = l / pRayon( d / max( l, 1e-3 ), t.R, t.hasard, BR, eb ); let age = smoothstep( 0.80, 0.25, rr ); let usure = pB( v / 5.5, 85, BR, eb );
	let ride = pB( v / 0.62, 84, BR, eb ) + 0.6 * pB( v / 0.27, 86, BR, eb );  // la peau est mate et finement ridée
	r.k = smoothstep( 0.0, 0.16, max( bord, z2 ) ) * smoothstep( -0.72, -0.50, usure + 0.9 * rr - 0.30 ); r.h = z1 + 0.040 * ride;
	r.c = mix( vec3<f32>( 0.270, 0.156, 0.034 ), vec3<f32>( 0.385, 0.226, 0.048 ), smoothstep( 0.2, 1.0, fil + 0.25 * usure ) ) * ( 0.92 + 0.14 * hasard + 0.13 * ride );
	r.c = mix( r.c, vec3<f32>( 0.430, 0.300, 0.110 ), 0.30 * smoothstep( 0.25, 0.05, bord ) ) * mix( 0.45, 1.0, smoothstep( 0.0, 0.14, z1 - z2 ) );
	r.c = mix( r.c, vec3<f32>( 0.205, 0.172, 0.082 ), 0.55 * age * smoothstep( -0.1, 0.5, usure ) );  // les vieux lobes verdissent
	if ( coupe.x < 1.0 ) {                                            // coupes orange à bord pâle, qui dépassent des lobes
		let levre = smoothstep( 0.60, 0.80, coupe.x ); let flanc = smoothstep( 0.88, 1.0, coupe.x );
		r.h = max( r.h, 0.82 + 0.34 * coupe.y - 0.20 * ( 1.0 - levre ) - 0.40 * flanc ); r.k = max( r.k, smoothstep( 1.0, 0.92, coupe.x ) );
		r.c = mix( r.c, mix( vec3<f32>( 0.235, 0.082, 0.016 ), vec3<f32>( 0.390, 0.238, 0.066 ), levre ) * ( 0.88 + 0.22 * coupe.y + 0.10 * ride ), 1.0 - flanc );
	}
	r.h *= 0.55; return r;                                                // un demi-millimètre au plus épais
}

// Lichens en croûte : des aréoles bombées, tantôt soudées, tantôt disjointes, étirées en rayons vers la marge. Lecanora gris-vert (sorte 0), Aspicilia crayeuse (2), pellicule noire de Verrucaria (3)
fn pCroute( t : PThalle, d : vec2<f32>, v : vec2<f32>, coupe : vec2<f32>, g : u32, BR : texture_2d<f32>, eb : sampler ) -> PLichen {
	var r = PLichen( 0.0, 0.0, vec3<f32>( 0.0 ) ); let n1 = pB( v / 9.0, 86, BR, eb ); let n2 = pB( v / 3.6, 87, BR, eb ); let grain = pAmas( d / 0.34, g + 2u );
	let film = t.sorte == 3;
	let a = pAreoles( d, select( 1.25, 0.6, film ), normalize( t.d + 1e-3 ), select( 0.5 * smoothstep( 4.5, 0.5, t.marge ), 0.0, film ), g );
	let ouverte = smoothstep( 0.30, 0.65, a.z + 0.55 * n1 + 0.25 * n2 ); let bombe = 1.0 - exp( -a.x / 0.17 );
	let fente = mix( 1.0, smoothstep( 0.0, max( 0.10 + 0.14 * n2 + 0.08 * a.z, 0.9 * pTexel ), a.x ), ouverte );
	let marge = t.marge + 0.8 * n1 + 0.5 * n2 - 0.8 * ( 1.0 - bombe ); if ( marge <= 0.0 ) { return r; }
	r.k = smoothstep( 0.0, 0.4, marge );
	if ( film ) {                                                     // la pierre affleure entre les aréoles, des points noirs les piquettent, et le bord s'émiette en îlots
		let fin = smoothstep( 0.5, 0.2, pTexel ); let point = fin * step( 0.66, grain.y ) * smoothstep( 0.30, 0.70, grain.x );
		r.h = 0.02 + 0.04 * bombe + 0.06 * point;
		r.c = mix( mix( vec3<f32>( 0.034, 0.031, 0.026 ), vec3<f32>( 0.090, 0.081, 0.066 ), a.y * a.y ), vec3<f32>( 0.011, 0.010, 0.009 ), 0.9 * point );
		r.k = smoothstep( -0.10, 0.10, pB( t.d / 2.6, 82, BR, eb ) + 1.3 * t.marge / t.R - 0.40 + 1.1 * ( fract( 13.7 * a.y ) - 0.5 ) ) * mix( 0.75, smoothstep( 0.02, 0.10, a.x ), fin ); return r;
	}
	let craie = t.sorte == 2; let age = smoothstep( 0.95, 0.30, 1.0 - t.marge / t.R );
	r.h = 0.05 + 0.13 * smoothstep( 0.0, 3.0, marge ) + ( 0.12 + 0.18 * a.y ) * bombe * mix( 0.45, 1.0, ouverte ) + 0.10 * n1 + 0.060 * grain.x;
	r.c = select( vec3<f32>( 0.176, 0.178, 0.118 ), vec3<f32>( 0.270, 0.250, 0.199 ), craie ) * ( 0.78 + 0.42 * a.y ) * ( 1.0 + 0.24 * n1 + 0.16 * n2 ) * ( 0.76 + 0.26 * grain.x + 0.28 * grain.y );
	r.c *= mix( 1.24, 0.92, smoothstep( 0.2, 2.4, marge ) ) * mix( 1.0, 0.86, age * smoothstep( -0.2, 0.4, n2 ) ) * mix( 0.16, 1.0, fente ) * mix( 0.72, 1.0, bombe );
	r.c = mix( r.c, r.c * vec3<f32>( 0.62, 0.61, 0.52 ), smoothstep( 0.0, 0.7, pB( v / 21.0, 83, BR, eb ) + 0.4 * n2 ) ); // la suie et les algues la salissent par plages
	if ( coupe.x < 1.0 ) {
		let levre = smoothstep( 0.62, 0.80, coupe.x ); let dedans = smoothstep( 1.0, 0.86, coupe.x );
		if ( craie ) { r.h += dedans * mix( -0.13, 0.05, levre ); r.c = mix( r.c * ( 1.0 + 0.12 * dedans ), vec3<f32>( 0.040, 0.038, 0.035 ) * ( 1.0 + 0.9 * coupe.y ), 1.0 - levre ); } // noires, enfoncées dans la croûte
		else { r.h = mix( r.h, 0.40 + 0.14 * coupe.y - 0.09 * ( 1.0 - levre ), dedans ); r.c = mix( r.c, mix( vec3<f32>( 0.128, 0.076, 0.034 ), vec3<f32>( 0.262, 0.252, 0.172 ), levre ) * ( 0.80 + 0.24 * coupe.y + 0.16 * grain.y ), dedans ); } // brunes à bord pâle, posées dessus
	}
	r.k *= 1.0 - smoothstep( 0.33, 0.41, pB( t.d / 14.0 + t.hasard * 41.0, 88, BR, eb ) + 0.35 * ( a.y - 0.5 ) + 0.15 * n2 ) * smoothstep( 1.0, 4.0, t.marge ); // la croûte s'est détachée par places, aréole après aréole
	return r;
}

// Un point d'un thalle. especes : ses coupes, selon la sorte (voir pCoupes) ; v : place propre à ce thalle dans les bruits, sans quoi tous se ressembleraient
fn pLichen( t : PThalle, BR : texture_2d<f32>, eb : sampler ) -> PLichen {
	var especes = array<vec4<f32>, 4>( vec4<f32>( 1.20, 0.30, 0.62, 0.62 ), vec4<f32>( 2.2, 0.55, 1.35, 0.88 ), vec4<f32>( 0.95, 0.16, 0.34, 0.50 ), vec4<f32>( 1.0, 0.1, 0.1, 0.0 ) );
	let v = t.d + t.hasard * 31.0; let g = 720u + u32( t.hasard * 9999.0 ); var onde = vec2<f32>( 0.0 ); var lo = array<f32, 3>( 1.9, 0.8, 0.35 );
	for ( var k = 0; k < 3 + pNul; k++ ) { onde += 0.24 * lo[ k ] * vec2<f32>( pB( v / lo[ k ], 80 + 2 * k, BR, eb ), pB( v / lo[ k ], 81 + 2 * k, BR, eb ) ); } // aucun contour n'est net
	let coupe = pCoupes( t.d + 0.22 * onde, t.R, especes[ t.sorte ], g + 1u );
	if ( t.sorte == 1 ) { return pLobes( t, t.d + onde, v, coupe, g, BR, eb ); }
	return pCroute( t, t.d + 0.65 * onde, v, coupe, g, BR, eb );
}
`, [outils, amas]);

const voilee = avecBruits('Voile', /* wgsl */`
// Les thalles, sans savoir encore ce qu'ils recouvrent : loin des pieds, plus nombreux vers les arêtes et sur les faces
fn pVoiler( p : vec2<f32>, graine : f32, BR : texture_2d<f32>, eb : sampler ) -> PLichen {
	let R = pReperer( p, graine, BR, eb ); let n = pLireVoile( p, R, BR, eb ); let aw = abs( p.y );
	let large = smoothstep( 260.0, 420.0, abs( p.x + 10.0 ) );       // près de l'oiseau, seuls ceux placés à la main dominent
	let dense = 0.05 + 0.12 * large + 0.40 * @lich1 + 0.22 * @lich2 + 0.20 * smoothstep( 90.0, 175.0, aw ) - 0.12 * smoothstep( PLAT + QUART * 0.6, PLAT + QUART + 10.0, aw );
	let t = pChercher( p + 0.6 * R.w[ 2 ], R.q + 0.6 * R.w[ 2 ], clamp( dense, 0.0, 0.6 ) * mix( 0.35, 1.0, large ) * ( 1.0 - pPied( p ) ), BR, eb );
	if ( t.marge <= -1.2 ) { return PLichen( 0.0, 0.0, vec3<f32>( 0.0 ) ); }
	var L = pLichen( t, BR, eb ); let contact = smoothstep( 0.0, 0.8, t.marge - max( t.second, -4.0 ) ); // deux thalles qui se touchent se bordent de noir
	L.h *= mix( 0.35, 1.0, contact ); L.c *= mix( 0.45, 1.0, contact ); return L;
}
`);

/** Noyau « voile » : épaisseur des lichens (mm), couleur (racine de la valeur linéaire) et couverture. */
export const voile = wgslFn(/* wgsl */`
fn pCuireVoile( sE : texture_storage_2d<r32float, write>, sV : texture_storage_2d<rgba8unorm, write>, BR : texture_2d<f32>, eb : sampler, id : vec3<u32>, taille : vec2<f32>, origine : vec2<f32>, pas : vec2<f32>, graine : f32 ) -> void {
	pNul = i32( id.z ); if ( f32( id.x ) >= taille.x || f32( id.y ) >= taille.y ) { return; }
	pTexel = pas.x; let L = pVoiler( origine + ( vec2<f32>( id.xy ) + 0.5 ) * pas, graine, BR, eb );
	textureStore( sE, id.xy, vec4<f32>( L.h, 0.0, 0.0, 1.0 ) );
	textureStore( sV, id.xy, vec4<f32>( sqrt( clamp( L.c, vec3<f32>( 0.0 ), vec3<f32>( 1.0 ) ) ), L.k ) );
}`, [lichens, voilee]);

const habillee = avecBruits('Habit', /* wgsl */`
struct PPierre { h : f32, r : f32, c : vec3<f32> }

// h0 : hauteur nue ; m : masques du relief ; f : hauteur nue moyennée sur 3, 12 et 40 mm ; thalle : couleur et couverture des lichens, epais : leur épaisseur ; assise : 1 sur le plat, 0 sur une paroi raide, où les teintes fines s'étireraient (sauf dans un éclat, lu à plat)
fn pHabiller( p : vec2<f32>, graine : f32, h0 : f32, m : vec4<f32>, f : vec3<f32>, thalle : vec4<f32>, epais : f32, assise : f32, BR : texture_2d<f32>, eb : sampler ) -> PPierre {
	let R = pReperer( p, graine, BR, eb ); let n = pLireHabit( p, R, BR, eb ); let q = R.q; let w = R.w; let pied = pPied( p ); let plat = max( assise, R.eclat.z );
	let aw = abs( p.y ); let dessus = 1.0 - smoothstep( PLAT - 6.0, PLAT + 20.0, aw ); let face = smoothstep( PLAT + QUART * 0.6, PLAT + QUART + 10.0, aw );
	let ample = pAmple( p, R, vec2<f32>( @creux1, @creux2 ), @rive ).x; let cav = m.y * 4.0; let marque = m.z * 2.0 - 1.0; let x = min( abs( R.dj ), R.lit ) - 4.6 - 1.1 * @jeu1 - 0.6 * @jeu2;
	let saillie = clamp( ( h0 - f.x ) / 0.30, -1.0, 1.0 ) * plat; let ouvert = 1.0 - 0.8 * R.eclat.z; let bosse = ouvert * clamp( ( f.x - f.y ) / 0.55, -1.0, 1.0 ); let dome = ouvert * clamp( ( f.y - f.z ) / 0.9, -1.0, 1.0 ); // la crasse n'a pas encore noirci le creux d'un éclat
	let ronge = smoothstep( 0.03, -0.10, pPeau( vec4<f32>( @peau1, @peau2, @peau3, @peau4 ), aw, face, pied, R.eclat.z ) );
	var h = h0; var rug = 0.92;

	// ── la pâte elle-même est faite de grains, d'un demi et d'un quart de millimètre : chacun a sa teinte et son petit dôme, et la crasse passe entre eux
	// (même boucle pour le mortier et le sable, posés plus bas : le compilateur n'en développe qu'une copie)
	var amas : array<vec3<f32>, 4>; var calibre = array<f32, 4>( 0.52, 0.25, 1.3, 0.78 );
	for ( var k = 0; k < 4 + pNul; k++ ) { amas[ k ] = pAmas( ( select( q, p, k == 2 ) + 0.3 * w[ 2 ] ) / calibre[ k ], 360u + u32( k ) ); }
	let ga = amas[ 0 ]; let gb = amas[ 1 ]; let gm = amas[ 2 ]; let gs = amas[ 3 ];
	let grenu = plat * ( 0.65 * ga.x + 0.35 * gb.x - 0.42 ); h += 0.085 * grenu;

	// ── le calcaire : calcin gris veiné de blond ; dessous, la pierre fraîche, roussie par le fer
	let veine = 0.50 * @veine1 + 0.42 * @veine2 + 0.32 * @veine3 + 0.24 * @veine4;
	let calcin = mix( vec3<f32>( 0.268, 0.223, 0.156 ), vec3<f32>( 0.170, 0.154, 0.125 ), smoothstep( -0.40, 0.45, veine + 0.5 * ( R.ha.w - 0.5 ) ) );
	let fraiche = mix( vec3<f32>( 0.300, 0.240, 0.158 ), vec3<f32>( 0.246, 0.166, 0.090 ), 0.75 * smoothstep( 0.0, 0.75, @ocre1 + 0.45 * @ocre2 ) );
	var c = mix( calcin, fraiche, ronge ) * ( 0.94 + 0.12 * R.hb.y ) * ( 1.0 + ( 0.16 * @teinte1 + 0.20 * @teinte2 ) * plat );
	if ( m.x > 0.05 ) {                                              // chaque grain a sa teinte : calcite crème, ocre, gris, rarement brune
		let t = ( m.x - 0.1 ) / 0.9; var g = vec3<f32>( 0.440, 0.378, 0.280 );
		if ( t > 0.40 ) { g = vec3<f32>( 0.300, 0.228, 0.144 ); } if ( t > 0.62 ) { g = vec3<f32>( 0.205, 0.192, 0.167 ); } if ( t > 0.87 ) { g = vec3<f32>( 0.120, 0.088, 0.058 ); }
		c = mix( c, g * ( 0.82 + 0.40 * fract( t * 13.0 ) ), mix( 0.60, 0.88, ronge ) );
	}
	c = mix( c, vec3<f32>( 0.450, 0.390, 0.292 ), 0.7 * max( marque, 0.0 ) );
	c *= 1.0 + 0.18 * saillie + 0.50 * min( saillie, 0.0 ) + 0.18 * bosse + 0.10 * dome; // la crasse borde chaque grain
	c *= ( 1.0 + plat * ( 0.34 * ( ga.y - 0.5 ) + 0.24 * ( gb.y - 0.5 ) ) + 0.30 * grenu ) * mix( 1.0 - 0.34 * plat, 1.0, smoothstep( 0.0, 0.28, max( ga.z, 0.8 * gb.z ) ) );

	// ── patine : une pellicule d'algues et de suie, gris noir, par plages ; elle fuit les saillies que l'on frotte et gagne vers les rives, où l'eau séjourne
	let sale = smoothstep( 0.06, 0.72, 0.70 * @pat1 + 0.55 * @pat2 + ( 0.42 * @pat3 + 0.28 * @pat4 ) * plat - 0.34 * saillie - 0.25 * bosse - 0.20 * dome - 0.55 * grenu + 0.30 * ( ga.y - 0.5 ) + 0.22 * smoothstep( 90.0, 180.0, aw ) - 0.12 * pied - 0.45 * R.eclat.y * R.eclat.z );
	c = mix( c, c * 0.20 + vec3<f32>( 0.020, 0.0195, 0.016 ), 0.86 * sale );
	c *= mix( vec3<f32>( 1.0 ), vec3<f32>( 0.210, 0.185, 0.150 ), clamp( smoothstep( 0.10, 1.0, cav ) + max( -marque, 0.0 ), 0.0, 1.0 ) );

	// ── joint : mortier de chaux sableux, à demi parti, puis mousse
	let dedans = smoothstep( 0.3, -1.3, x + 0.5 * @jeu3 );
	if ( x < 9.0 ) {
		h = mix( h, ample - 4.3 - 1.4 * face - 1.8 * @jeu1 - 0.8 * @jeu2 - 0.7 * @jeu3 + 0.40 * gm.x, dedans );
		c = mix( c, vec3<f32>( 0.215, 0.186, 0.140 ) * ( 0.55 + 0.75 * gm.y + 0.3 * @teinte1 ) * mix( 1.0, 0.40, smoothstep( 1.4, 0.0, abs( x + 0.5 ) ) ), dedans );
		c *= mix( 1.0, 0.62, smoothstep( 9.0, 0.0, x ) * smoothstep( -0.4, 0.5, @humide ) );
	}

	// ── sable pâle et gravillons retenus dans les creux du dessus
	let mer = f.z - 0.78 + 0.42 * @sable1 + 0.24 * @sable2 + 0.12 * @sable3 - 0.35 * pied;
	let ks = smoothstep( 0.0, mix( 1.2, 0.16, plat ), mer - h0 ) * ( 1.0 - 0.85 * smoothstep( 95.0, 150.0, aw ) ) * smoothstep( 1.0, 5.0, x );
	if ( ks > 0.0 ) {
		let gg = pGrains( q, 3.3, 0.30, 344u ); let gros = step( 0.08, gg.x );
		h = mix( h, max( h0, mer - 0.12 + max( 0.24 * gs.x, gg.x + 0.06 ) ), ks );
		var s = mix( vec3<f32>( 0.350, 0.280, 0.184 ), vec3<f32>( 0.200, 0.144, 0.087 ), gs.y ) * ( 0.70 + 0.50 * fract( gs.y * 7.0 ) );
		s = mix( s, mix( vec3<f32>( 0.430, 0.385, 0.300 ), vec3<f32>( 0.170, 0.150, 0.125 ), gg.y * gg.y ), gros );
		c = mix( c, s, 0.85 * ks ); rug = 0.95;
	}

	// ── une fiente ancienne, délavée : ne reste blanche que là où la pluie n'atteint pas
	var fiente = 0.0; var gouttes = array<vec4<f32>, 5>( vec4<f32>( -166.0, 26.0, 9.5, 7.0 ), vec4<f32>( -178.0, 34.0, 4.2, 3.0 ), vec4<f32>( -154.5, 15.0, 2.6, 2.0 ), vec4<f32>( -184.0, 19.0, 2.0, 1.6 ), vec4<f32>( -159.0, 38.0, 1.6, 1.4 ) );
	for ( var k = 0; k < 5 + pNul; k++ ) { let g = gouttes[ k ]; fiente = max( fiente, 1.0 - length( ( p + 2.6 * w[ 1 ] + 1.4 * w[ 2 ] - g.xy ) / g.zw ) ); }
	if ( fiente > 0.0 ) {
		let k = smoothstep( 0.0, 0.10, fiente ) * smoothstep( -0.75, 0.05, 0.45 * @pat3 + 0.45 * @pat4 + 0.25 * @teinte2 - 0.50 * saillie - 0.45 );
		let coeur = smoothstep( 0.45, 0.70, fiente + 0.12 * @pat3 );
		c = mix( c, mix( vec3<f32>( 0.560, 0.535, 0.470 ), vec3<f32>( 0.150, 0.130, 0.080 ), coeur ) * ( 0.88 + 0.2 * @teinte2 ), 0.80 * k ); h += 0.14 * k; rug = mix( rug, 0.87, k );
	}

	// ── lichens : ni dans les trous, ni sur le mortier, ni sur une cassure fraîche
	let kl = thalle.a * smoothstep( 1.6, 0.6, cav ) * smoothstep( 1.0, 3.0, x ) * step( R.eclat.z, 0.0 );
	let nappe = smoothstep( 0.10, 0.22, epais );                      // une croûte noie le grain de la pierre, une pellicule le laisse voir
	h = mix( h, mix( h, f.x, 0.6 * nappe ) + epais, kl ); c = mix( c, thalle.rgb * thalle.rgb, kl ); rug = mix( rug, mix( 0.90, mix( 0.82, 0.84, smoothstep( 0.65, 0.80, thalle.b / max( thalle.r, 0.01 ) ) ), nappe ), kl ); // la Xanthoria est lisse, les autres crayeux

	// ── mousse du joint : coussins ; les brins sont de vrais brins, semés là où la rugosité vaut 1
	let sel = @mousse1 + 0.45 * @mousse2 + 0.34 - 0.9 * smoothstep( 0.0, 3.5, x ) - 1.4 * face; let km = smoothstep( 0.0, 0.30, sel ) * step( x, 6.0 );
	h = max( h, mix( h, ample - 3.0 + 2.2 * smoothstep( 0.0, 0.9, sel ) + 0.4 * @mousse3, km ) );
	c = mix( c, mix( vec3<f32>( 0.074, 0.056, 0.034 ), vec3<f32>( 0.036, 0.036, 0.011 ), smoothstep( 0.35, 0.75, km ) ) * ( 1.0 + 0.6 * @mousse3 ), km ); rug = mix( rug, 1.0, km );

	// ── faces : coulures d'eau, croûte noire à l'abri du ruissellement
	if ( face > 0.0 ) {
		let col = pB( vec2<f32>( p.x / 17.0 + 0.6 * w[ 0 ].x, R.prof / 210.0 ), 83, BR, eb ) + 0.5 * pB( vec2<f32>( p.x / 5.5 + 0.4 * w[ 1 ].x, R.prof / 90.0 ), 84, BR, eb );
		let noir = smoothstep( 0.10, 0.55, 0.9 * @croute1 + 0.45 * @croute2 + 0.42 * @pat3 + 0.32 * @pat4 + 0.22 * @teinte1 + 0.20 * @teinte2 - 0.55 * grenu - 0.5 * col - ( 0.40 * saillie + 0.2 * bosse ) * ( 1.0 - dedans ) );
		c = mix( c, vec3<f32>( 0.043, 0.040, 0.036 ), 0.80 * face * noir * ( 1.0 - 0.85 * R.eclat.z ) ); h += 0.35 * face * noir * ( 0.5 + 0.5 * @pat4 );
		c *= mix( 1.0, 0.62, face * smoothstep( 0.1, 0.8, -col ) );
	}
	return PPierre( h, rug, c );
}
`);

/** Noyau « habillage » : hauteur définitive (mm), couleur (racine de la valeur linéaire) et rugosité. E0, V0 : ce qu'a écrit le noyau « voile » ; HL, cadreL, pasL : la carte de relief où lire les moyennes larges, qui débordent d'une petite emprise. */
export const habillage = wgslFn(/* wgsl */`
fn pCuireHabillage( sH : texture_storage_2d<r32float, write>, sC : texture_storage_2d<rgba8unorm, write>, H0 : texture_2d<f32>, HL : texture_2d<f32>, cadreL : vec4<f32>, pasL : f32, eh : sampler,
		M0 : texture_2d<f32>, E0 : texture_2d<f32>, V0 : texture_2d<f32>, BR : texture_2d<f32>, eb : sampler, id : vec3<u32>, taille : vec2<f32>, origine : vec2<f32>, pas : vec2<f32>, graine : f32 ) -> void {
	pNul = i32( id.z ); if ( f32( id.x ) >= taille.x || f32( id.y ) >= taille.y ) { return; }
	let uv = ( vec2<f32>( id.xy ) + 0.5 ) / taille; let p = origine + ( vec2<f32>( id.xy ) + 0.5 ) * pas; var f = vec3<f32>( 0.0 );
	for ( var k = 0; k < 12 + pNul; k++ ) {                                 // trois moyennes à quatre prises, lues dans les mips
		var rayon = array<f32, 3>( 3.0, 12.0, 40.0 ); let r = rayon[ k / 4 ]; let a = 0.4 + 1.5707963 * f32( k % 4 );
		f[ k / 4 ] += 0.25 * textureSampleLevel( HL, eh, ( 0.01 * ( p + 0.55 * r * vec2<f32>( cos( a ), sin( a ) ) ) - cadreL.xy ) * cadreL.zw, max( log2( r / pasL ) - 1.0, 0.0 ) ).x;
	}
	let e = 0.7 / ( pas * taille ); let m = max( log2( 0.7 / pas.x ), 0.0 ); // pente de la pierre nue, à l'échelle du millimètre
	let pente = vec2<f32>( textureSampleLevel( H0, eh, uv + vec2<f32>( e.x, 0.0 ), m ).x - textureSampleLevel( H0, eh, uv - vec2<f32>( e.x, 0.0 ), m ).x, textureSampleLevel( H0, eh, uv + vec2<f32>( 0.0, e.y ), m ).x - textureSampleLevel( H0, eh, uv - vec2<f32>( 0.0, e.y ), m ).x ) / 1.4;
	let P = pHabiller( p, graine, textureLoad( H0, id.xy, 0 ).x, textureLoad( M0, id.xy, 0 ), f, textureLoad( V0, id.xy, 0 ), textureLoad( E0, id.xy, 0 ).x, 1.0 - 0.9 * smoothstep( 0.7, 1.6, length( pente ) ), BR, eb );
	textureStore( sH, id.xy, vec4<f32>( P.h, 0.0, 0.0, 1.0 ) );
	textureStore( sC, id.xy, vec4<f32>( sqrt( clamp( P.c, vec3<f32>( 0.0 ), vec3<f32>( 1.0 ) ) ), P.r ) );
}`, [formes, amas, habillee]);

// ── Outils de départ ─────────────────────────────────────────────────────────
/** Noyau « bruit » : dalle périodique de quatre bruits de gradient, 32 mailles de 32 texels. */
export const bruit = wgslFn(/* wgsl */`
fn pCuireBruit( sB : texture_storage_2d<rgba16float, write>, id : vec3<u32> ) -> void {
	pNul = i32( id.z ); let x = ( vec2<f32>( id.xy ) + 0.5 ) / 32.0; let i = vec2<i32>( floor( x ) ); let f = fract( x );
	let u = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 ); var v = vec4<f32>( 0.0 );
	for ( var n = 0; n < 16 + pNul; n++ ) {
		let c = vec2<i32>( n & 1, ( n >> 1u ) & 1 ); let g = pH2( ( i + c ) & vec2<i32>( 31 ), 100u + u32( n >> 2u ) ) * 2.0 - 1.0;
		let p = mix( 1.0 - u, u, vec2<f32>( c ) ); v[ n >> 2u ] += 1.75 * p.x * p.y * dot( g, f - vec2<f32>( c ) );
	}
	textureStore( sB, id.xy, v );
}`, [outils]);

/** Côté du pavé de micro-détail (mm). */
export const PAVE = 102.4;

/** Hauteur du micro-relief (mm) codée dans la quatrième voie du pavé, entre −ZERO et 1 − ZERO. */
export const ZERO = 0.55;

/** Noyau « micro » : pâte de calcite rugueuse, débris arrondis qui en sortent, pores. xy : normale, z : teinte (0,5 = neutre), w : hauteur. */
export const micro = wgslFn(/* wgsl */`
fn pCuireMicro( sG : texture_storage_2d<rgba8unorm, write>, id : vec3<u32>, cote : f32 ) -> void {
	pNul = i32( id.z ); var h : array<f32, 3>; var teinte = 1.0; let e = ${f1(PAVE)} / cote; let tour = DEUX_PI / ${f1(PAVE)};
	for ( var j = 2; j >= 0; j-- ) {                                 // deux décalages pour la pente, puis le point lui-même
		let q0 = ( vec2<f32>( id.xy ) + 0.5 + vec2<f32>( f32( j == 1 ), f32( j == 2 ) ) ) * e; let a0 = q0 * tour;
		let q = q0 + 0.14 * sin( a0.yx * vec2<f32>( 43.0, 51.0 ) + 1.4 * sin( a0 * 23.0 ) ) + 0.04 * sin( a0.yx * vec2<f32>( 131.0, 113.0 ) + 2.0 * sin( a0 * 67.0 ) ); // aucun grain n'est une ellipse parfaite
		// par plages, la pâte est soudée et lisse, ou déchaussée et rugueuse
		let plage = 0.5 + 0.25 * ( sin( a0.x * 11.0 + 2.1 * sin( a0.y * 7.0 ) ) * sin( a0.y * 13.0 + 1.7 * sin( a0.x * 9.0 ) ) + sin( a0.x * 29.0 - 1.9 * sin( a0.y * 19.0 ) ) * sin( a0.y * 31.0 + 2.3 * sin( a0.x * 17.0 ) ) );
		let rude = mix( 0.50, 1.0, smoothstep( 0.25, 0.75, plage ) );
		var z = 0.0; var nf = array<i32, 4>( 120, 256, 480, 900 ); var hf = array<f32, 4>( 0.110, 0.075, 0.046, 0.024 );
		for ( var k = 0; k < 16 + pNul; k++ ) {                          // pâte : quatre octaves de bruit de gradient, périodiques
			let N = nf[ k / 4 ]; let x = q * f32( N ) / ${f1(PAVE)}; let i = vec2<i32>( floor( x ) ); let c = vec2<i32>( k & 1, ( k >> 1u ) & 1 );
			let f = x - floor( x ); let u = f * f * ( 3.0 - 2.0 * f ); let p = mix( 1.0 - u, u, vec2<f32>( c ) );
			z += rude * hf[ k / 4 ] * 2.6 * p.x * p.y * dot( pH2( ( i + c ) % vec2<i32>( N ), 500u + u32( k / 4 ) ) * 2.0 - 1.0, f - vec2<f32>( c ) );
		}
		// débris et oolithes, de deux dixièmes à un millimètre
		teinte = 0.96; var pore = 0.0; let fond = z; var nb = array<i32, 3>( 84, 170, 330 ); var dense = array<f32, 3>( 0.30, 0.46, 0.60 );
		for ( var k = 0; k < 3 + pNul; k++ ) {
			let N = nb[ k ]; let maille = ${f1(PAVE)} / f32( N ); let x = q / maille; let i = vec2<i32>( floor( x ) );
			for ( var n = 0; n < 9 + pNul; n++ ) {
				let c = i + vec2<i32>( n % 3 - 1, n / 3 - 1 ); let m = ( c + N ) % vec2<i32>( N ); let a = pH4( m, 510u + 2u * u32( k ) ); if ( a.x > dense[ k ] ) { continue; }
				let b = pH4( m, 511u + 2u * u32( k ) ); let co = cos( b.x * DEUX_PI ); let si = sin( b.x * DEUX_PI ); let v = x - vec2<f32>( c ) - 0.1 - 0.8 * a.yz; let R = mix( 0.14, 0.44, a.w );
				let d = vec2<f32>( co * v.x + si * v.y, ( co * v.y - si * v.x ) / mix( 0.50, 1.0, b.y ) ) / R; let s = 1.0 - dot( d, d ); if ( s <= 0.0 ) { continue; }
				let y = 0.5 * fond + rude * maille * R * ( 0.90 * sqrt( s ) - 0.45 + 0.35 * d.x * ( b.w - 0.5 ) );
				if ( y > z ) { z = y; let t = fract( b.w * 7.0 + b.z * 3.0 ); teinte = 0.86 + 0.24 * t + 0.22 * step( 0.92, t ) - 0.40 * step( t, 0.06 ); }
			}
			if ( k < 2 ) {                                                    // pores
				var np = array<i32, 2>( 64, 140 ); let P = np[ k ]; let y = q * f32( P ) / ${f1(PAVE)}; let l = vec2<i32>( floor( y ) );
				for ( var n = 0; n < 9 + pNul; n++ ) {
					let c = l + vec2<i32>( n % 3 - 1, n / 3 - 1 ); let a = pH4( ( c + P ) % vec2<i32>( P ), 520u + u32( k ) ); if ( a.x > 0.24 ) { continue; }
					let r = mix( 0.10, 0.36, a.w * a.w ); pore = max( pore, r * ( 1.0 - smoothstep( 0.35, 1.0, length( y - vec2<f32>( c ) - 0.2 - 0.6 * a.yz ) / r ) ) * ${f1(PAVE)} / f32( P ) );
				}
			}
		}
		h[ j ] = max( z - 0.6 * pore, -${f1(ZERO)} );
	}
	let p = vec2<f32>( h[ 0 ] - h[ 1 ], h[ 0 ] - h[ 2 ] ) / e; let z = h[ 0 ];
	teinte *= mix( 0.72, 1.02, smoothstep( -0.40, -0.05, z ) );                 // la crasse loge dans les pores
	textureStore( sG, id.xy, vec4<f32>( 0.5 + 0.5 * p / sqrt( 1.0 + dot( p, p ) ), clamp( 0.5 * teinte, 0.0, 1.0 ), clamp( z + ${f1(ZERO)}, 0.0, 1.0 ) ) );
}`, [outils]);

/** Côté du bloc de sucre (voxels). */
export const BLOC = 128;

/** Noyau « sucre » : un petit bloc de calcite dans la masse, périodique : trois tailles de cristaux emboîtées. xyz : inclinaison de la facette, w : teinte (0,5 = neutre). */
export const sucre = wgslFn(/* wgsl */`
fn pCuireSucre( sS : texture_storage_3d<rgba8unorm, write>, id : vec3<u32> ) -> void {
	pNul = i32( id.x >> 31u ); var v = vec4<f32>( 0.0 ); var nb = array<i32, 3>( 25, 43, 64 ); var amp = array<f32, 3>( 0.46, 0.32, 0.22 );
	for ( var o = 0; o < 3 + pNul; o++ ) {
		let N = nb[ o ]; let x = ( vec3<f32>( id ) + 0.5 ) * f32( N ) / ${f1(BLOC)}; let i = vec3<i32>( floor( x ) ); var d0 = 9.0; var m = vec3<i32>( 0 );
		for ( var n = 0; n < 27 + pNul; n++ ) {
			let c = i + vec3<i32>( n % 3 - 1, ( n / 3 ) % 3 - 1, n / 9 - 1 ); let l = ( c + N ) % vec3<i32>( N );
			let e = x - vec3<f32>( c ) - pH4( vec2<i32>( l.x + N * l.y, l.z ), 900u + u32( o ) ).xyz; let d = dot( e, e ); if ( d < d0 ) { d0 = d; m = l; }
		}
		v += amp[ o ] * ( pH4( vec2<i32>( m.x + N * m.y, m.z ), 910u + u32( o ) ) * 2.0 - 1.0 );
	}
	textureStore( sS, id, 0.5 + 0.5 * v );
}`, [outils]);

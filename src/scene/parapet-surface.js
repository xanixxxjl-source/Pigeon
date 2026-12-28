// ─────────────────────────────────────────────────────────────────────────────
// La surface de la pierre : sommets déplacés par les cartes de hauteur, puis matière.
//
// La maille donne la forme et les contours ; chaque pixel cherche ensuite, dans la carte, le point du
// relief qu'il voit vraiment. À un mètre, les cartes fixes (0,2 mm) suffisent ; plus près, la loupe
// (0,05 mm) prend le relais. À quinze centimètres, un pixel couvre deux ou trois centièmes de
// millimètre : il y faut encore un pavé de micro-relief, non comme une simple normale mais comme un
// vrai relief — les grains se cachent les uns les autres et se portent ombre. Plus fin encore, des
// cristaux sont taillés dans un bloc à trois dimensions.
// Et comme la calcite laisse passer un peu de lumière, une ombre plus étroite qu'un millimètre n'est
// jamais noire, mais tiède.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import {
  Fn, abs, cameraPosition, cameraViewMatrix, dFdx, dFdy, diffuseColor, float, log2, max, min, mix, normalLocal, normalize, positionPrevious, positionWorld,
  sampler, sign, smoothstep, texture, texture3D, varying, vec2, vec3, vec4, wgsl, wgslFn,
} from 'three/tsl';
import { BLOC, PAVE, PIEDS, ZERO, f1, outils } from './parapet-pierre.js';
import { AXE_L, AXE_D, profilTSL } from './parapet-peau.js';

// ── Lire dans les trois emprises emboîtées, la loupe C dans A et A dans B ────
// Seules celles qui comptent au point voulu sont lues. q : point du plan développé (unités) ; A, B, C : origine de chacune et
// inverse de son étendue ; part : part de A, puis de C.
const TROIS = 'TA : texture_2d<f32>, TB : texture_2d<f32>, TC : texture_2d<f32>, e : sampler, q : vec2<f32>, A : vec4<f32>, B : vec4<f32>, C : vec4<f32>, part : vec2<f32>';
const emboiter = lire => /* wgsl */`{
	let c = part.y; let a = part.x * ( 1.0 - c ); let b = 1.0 - c - a; var r = vec4<f32>( 0.0 );
	if ( c > 0.0 ) { r += c * ${lire('C', 'z')}; }
	if ( a > 0.0 ) { r += a * ${lire('A', 'x')}; }
	if ( b > 0.0 ) { r += b * ${lire('B', 'y')}; }
	return r;
}`;
/** Lecture nette. dx, dy : ce que le point parcourt d'un pixel à l'autre. */
const lireNet = wgslFn(/* wgsl */`fn pLireNet( ${TROIS}, dx : vec2<f32>, dy : vec2<f32> ) -> vec4<f32> ${emboiter(n => `textureSampleGrad( T${n}, e, ( q - ${n}.xy ) * ${n}.zw, dx * ${n}.zw, dy * ${n}.zw )`)}`);
/** Lecture moyennée. largeur : celle de la moyenne, comptée en texels de A, de B et de C. */
const lireFlou = wgslFn(/* wgsl */`fn pLireFlou( ${TROIS}, largeur : vec3<f32> ) -> vec4<f32> ${emboiter((n, v) => `textureSampleLevel( T${n}, e, ( q - ${n}.xy ) * ${n}.zw, max( log2( largeur.${v} ), 0.0 ) )`)}`);
/** Hauteur seule (mm), dans A et la loupe. niveaux : mips à lire dans l'une et dans l'autre. */
const lireHauteur = wgsl(/* wgsl */`
fn pHauteur( HA : texture_2d<f32>, HC : texture_2d<f32>, e : sampler, q : vec2<f32>, A : vec4<f32>, C : vec4<f32>, part : f32, niveaux : vec2<f32> ) -> f32 {
	let u = ( q - C.xy ) * C.zw; let c = select( 0.0, part, all( abs( u - 0.5 ) < vec2<f32>( 0.5 ) ) ); var h = 0.0; // passé le bord de la loupe, A répond
	if ( c > 0.0 ) { h += c * textureSampleLevel( HC, e, u, niveaux.y ).x; }
	if ( c < 1.0 ) { h += ( 1.0 - c ) * textureSampleLevel( HA, e, ( q - A.xy ) * A.zw, niveaux.x ).x; }
	return h;
}`);

/**
 * Point du relief réellement vu. La maille ne suit la pierre qu'à quelques pixels près : ce qui est peint sur la paroi d'une
 * vacuole y zigzaguerait au rythme des triangles. Chaque pixel reprend donc la marche du regard, au voisinage, dans la carte elle-même.
 * plan : point de la maille (unités) ; haut : sa hauteur (mm) ; V : chemin latéral par millimètre de hauteur vers l'œil ; pied : part de la zone aplanie ; part : part de la loupe.
 * → xy : décalage dans le plan, z : décalage en hauteur (mm).
 */
const reliefVu = wgslFn(/* wgsl */`
fn pReliefVu( HA : texture_2d<f32>, HC : texture_2d<f32>, eh : sampler, plan : vec2<f32>, haut : f32, V : vec2<f32>, pied : f32, A : vec4<f32>, C : vec4<f32>, part : f32, niveaux : vec2<f32>, force : f32 ) -> vec3<f32> {
	if ( force <= 0.0 ) { return vec3<f32>( 0.0 ); }
	var a = 0.0; var b = 0.0; var fa = 0.0; var fb = 0.0; var pas = 0.0; var croise = false;
	for ( var k = 0; k < 10; k++ ) {
		var z = 0.0; if ( k > 0 ) { z = b + pas; if ( croise ) { z = a + ( b - a ) * fa / ( fa - fb ); } }
		let h = pHauteur( HA, HC, eh, plan + V * 0.01 * z, A, C, part, niveaux ); let m = abs( h );
		let f = mix( h, sign( h ) * select( 0.2 + 0.18 * tanh( ( m - 0.2 ) / 0.18 ), m, m < 0.2 ), pied ) - haut - z;
		if ( k == 0 ) { fa = f; fb = f; if ( abs( f ) < 0.004 ) { return vec3<f32>( 0.0 ); } pas = sign( f ) * clamp( abs( f ) * 0.4, 0.03, 0.30 ); continue; }
		if ( croise ) { if ( fa * f <= 0.0 ) { b = z; fb = f; } else { a = z; fa = f; } if ( abs( f ) < 0.006 ) { break; } continue; }
		if ( fa * f <= 0.0 ) { croise = true; b = z; fb = f; } else { a = z; fa = f; b = z; fb = f; if ( k > 6 ) { break; } }
	}
	var z = b; if ( croise ) { z = a + ( b - a ) * fa / ( fa - fb ); }
	return vec3<f32>( V * z, z ) * force;
}`, [lireHauteur]);

/**
 * Soleil au point vu, sur une paroi raide. La carte n'a qu'une valeur par cinquième de millimètre de plan : étirée là sur un ou
 * deux millimètres de hauteur, une limite d'ombre y ferait un peigne.
 * q : le point (mm) sur le plan développé ; S : direction du soleil dans le repère du parapet ; lateral : ce qui, de S, longe la surface ; loupe : part de celle-ci ;
 * fins : crans de mip qui séparent la loupe de A ; force : 0, rien n'est cherché.
 */
const soleilVu = wgslFn(/* wgsl */`
fn pSoleilVu( HA : texture_2d<f32>, HC : texture_2d<f32>, eh : sampler, q : vec3<f32>, S : vec3<f32>, lateral : f32, A : vec4<f32>, C : vec4<f32>, loupe : f32, fins : f32, force : f32 ) -> f32 {
	if ( force <= 0.0 ) { return 1.0; }
	let P = pEnrouler( q ); let l = max( lateral, 0.02 ); var vis = 1.0; var r = 0.15;
	for ( var k = 0; k < 16; k++ ) {
		let Q = pDerouler( P + S * r / l ); let h = pHauteur( HA, HC, eh, 0.01 * Q.xy, A, C, loupe, vec2<f32>( max( log2( r ), 0.0 ), max( log2( r ) + fins, 0.0 ) ) );
		vis = min( vis, smoothstep( -0.5, 0.5, ( Q.z - h ) / ( 0.05 + 0.02 * r ) + 0.35 ) ); r *= 1.33;
	}
	return vis;
}`, [outils, lireHauteur]);

/**
 * Point du micro-relief réellement vu, et soleil qu'il reçoit.
 * q : point du plan développé (mm) ; V, S : chemin latéral parcouru par millimètre de hauteur vers l'œil et vers le soleil ;
 * niveau : mip du pavé ; force : amplitude du micro-relief (0 : on ne regarde pas d'assez près, rien n'est cherché).
 * → xyz : décalage à appliquer au point (mm, z vers le dehors), w : part de soleil.
 */
const grainVu = wgslFn(/* wgsl */`
fn pGrainVu( G : texture_2d<f32>, eg : sampler, q : vec2<f32>, V : vec2<f32>, S : vec2<f32>, niveau : f32, force : f32 ) -> vec4<f32> {
	if ( force <= 0.0 ) { return vec4<f32>( 0.0, 0.0, 0.0, 1.0 ); }
	// vers l'œil : on descend le long du regard jusqu'à toucher un grain, puis on affine par une sécante
	let n = clamp( ceil( force * length( V ) / 0.08 ), 6.0, 20.0 ); let dz = force / n;
	var z = ${f1(1 - ZERO)} * force; var z1 = z; var h1 = 0.0;
	for ( var k = 0.0; k <= n; k += 1.0 ) {
		let h = ( textureSampleLevel( G, eg, ( q + V * z ) / ${f1(PAVE)}, niveau ).w - ${f1(ZERO)} ) * force;
		if ( h >= z ) { if ( k > 0.0 ) { z = mix( z1, z, ( z1 - h1 ) / max( z1 - h1 + h - z, 1e-5 ) ); } break; }
		z1 = z; h1 = h; z -= dz;
	}
	// vers le soleil : huit prises de plus en plus espacées, jusqu'à huit dixièmes de millimètre
	let ici = q + V * z; let l = max( length( S ), 1e-3 ); var vis = 1.0; var r = 0.045;
	for ( var k = 0; k < 8; k++ ) {
		let h = ( textureSampleLevel( G, eg, ( ici + S / l * r ) / ${f1(PAVE)}, niveau ).w - ${f1(ZERO)} ) * force;
		vis = min( vis, smoothstep( -0.5, 0.5, ( z + r / l - h ) / ( 0.030 + 0.07 * r ) + 0.45 ) ); r *= 1.5;
	}
	return vec4<f32>( V * z, z, vis );
}`);

/**
 * Les cristaux du calcaire, du quart au vingtième de millimètre : un vrai relief, taillé dans un bloc à trois dimensions. Le regard
 * traverse une couche épaisse d'un cristal et s'arrête au premier qui dépasse. À plat comme sur une pente, de face comme de biais,
 * un grain reste ainsi un grain ; simplement peint sur la surface, il s'écraserait en poil dès qu'on la regarde en enfilade.
 * p : point (mm) ; V : direction de l'œil ; N : normale, dans le même repère ; pas : taille d'un pixel (mm), sous laquelle les cristaux s'effacent.
 * → xyz : inclinaison de la facette, w : teinte (−1 sombre ou au creux, 0 neutre, 1 claire).
 */
export const cristaux = wgslFn(/* wgsl */`
fn pCristaux( S : texture_3d<f32>, es : sampler, p : vec3<f32>, V : vec3<f32>, N : vec3<f32>, pas : f32 ) -> vec4<f32> {
	var r = vec4<f32>( 0.0 ); var voxel = 0.050; let c = max( dot( V, N ), 0.15 );
	let biais = mat3x3<f32>( 0.8036, 0.3245, -0.4989, -0.5080, 0.8037, -0.3096, 0.3005, 0.4988, 0.8095 ); // le plan de la pierre coupe le bloc de travers : le dessin ne se répète pas
	var P = biais * p; var D = biais * V / c;                             // D : chemin parcouru par millimètre de hauteur
	for ( var o = 0; o < 2; o++ ) {
		let part = smoothstep( 3.2, 1.3, pas / voxel );
		if ( part > 0.0 ) {
			let haut = 2.2 * voxel; let n = min( ceil( 2.8 / c ), 9.0 ); var s = vec4<f32>( 0.0 ); var z = haut;
			for ( var k = 0.0; k <= n; k += 1.0 ) { z = haut * ( 1.0 - 2.0 * k / n ); s = textureSampleLevel( S, es, ( P + D * z ) / ( voxel * ${f1(BLOC)} ), 0.0 ) * 2.0 - 1.0; if ( 1.5 * haut * s.w >= z ) { break; } }
			r += part * vec4<f32>( s.xyz, 0.5 * s.w + 0.5 * z / haut ); P += D * z;
		}
		voxel *= 0.36; P = biais * P; D = biais * D;
	}
	return r;
}`);

/**
 * Modèle physique, plus la lumière qui diffuse dans la calcite autour des ombres fines.
 * L'ombre de contact de la chaîne n'y est admise que sous la mousse, dont les brins n'ont pas d'autre ombre au sol. Ailleurs, tirée du tampon de profondeur,
 * elle raserait les triangles de la maille et découperait un peigne sur chaque paroi ; la pierre a mieux : son relief et les menus objets ont leur ombre cuite, l'oiseau a la carte d'ombre.
 */
class ModelePierre extends THREE.PhysicalLightingModel {
  constructor(m) { super(false, false, false, false, false, false, false, true); this.m = m; } // seule option du modèle physique : la rugosité diffuse
  direct(donnees, builder) {
    const { visibleNode, partDiffuseNode, douxNode, contactNode } = this.m, { lightNode, reflectedLight } = donnees;
    const lumiere = lightNode.shadowColorNode ? mix(lightNode.shadowColorNode, donnees.lightColor, contactNode) : donnees.lightColor; // la première n'a que la carte d'ombre, la seconde a aussi l'ombre de contact
    const net = { directDiffuse: vec3().toVar(), directSpecular: vec3().toVar() };
    super.direct({ ...donnees, lightColor: lumiere.mul(visibleNode), reflectedLight: net }, builder);
    reflectedLight.directSpecular.addAssign(net.directSpecular);
    reflectedLight.directDiffuse.addAssign(net.directDiffuse.mul(partDiffuseNode.oneMinus()).add(lumiere.mul(diffuseColor.rgb).mul(partDiffuseNode).mul(douxNode).div(Math.PI)));
  }
}
/** visibleNode : part de soleil au point vu ; partDiffuseNode : part de la lumière qui diffuse ; douxNode : éclairement moyen autour du point ; contactNode : part de l'ombre de contact. */
class MateriauPierre extends THREE.MeshPhysicalNodeMaterial {
  setupLightingModel() { return new ModelePierre(this); }
  /** La chaîne retient son occlusion d'écran, qui salirait les plumes. La pierre la prend entière : sous un ciel couvert, c'est elle qui assoit l'oiseau. */
  setupAmbientOcclusion(builder) {
    const { ao } = builder.context;
    if (!ao) return super.setupAmbientOcclusion(builder);
    builder.context.ao = ao.pow(2); super.setupAmbientOcclusion(builder); builder.context.ao = ao;
  }
}

/**
 * @param {import('./parapet-peau.js').Peau} peau
 * @param {{A:object, B:object, C:object, grain:THREE.Texture, bloc:THREE.Texture}} cartes  issues de « cuirePierre »
 * @param {THREE.UniformNode} soleil  direction du soleil dans le repère du parapet (le long du quai, profondeur, vertical)
 * @param {object} reglages  uniformes relief, grain, ombrePropre, clarte, rugositeDiffuse
 */
export function materiauPierre(peau, { A, B, C, grain, bloc }, soleil, reglages) {
  const m = new MateriauPierre({ side: THREE.FrontSide }); m.name = 'Pierre';
  const uvDe = (e, plan) => plan.sub(e.cadre.xy).mul(e.cadre.zw);
  // part d'une emprise : 1 au cœur, fondue au bord (pour A, 15 cm le long du quai et 2,5 en travers ; un douzième de la fenêtre pour la loupe)
  const auCoeur = (u, a, x, y) => { const m = min(u, u.oneMinus()).div(vec2(x, y)).toVar(); return smoothstep(a, 1, min(m.x, m.y)); };
  const partA = plan => auCoeur(uvDe(A, plan), 0.015, 1.5 / A.etendue.x, 0.27 / A.etendue.y), partC = plan => auCoeur(uvDe(C, plan), 0.1, 0.085, 0.085).mul(C.present);
  const nappe = varying(peau.plan, 'vPlan'), haut = varying(float(0), 'vHaut'); // haut : hauteur du sommet, en mm
  const partPied = p => smoothstep(PIEDS.r0, PIEDS.r1, p.mul(100).sub(vec2(PIEDS.s, PIEDS.w)).length()).oneMinus();

  // ── sommets
  const sommet = enfonce => Fn((_, builder) => {
    const p = peau.plan.toVar(), pas = max(peau.pas.x, peau.pas.y.mul(0.4)).toVar(), F = profilTSL(p.x, p.y), N = F.N.toVar();
    const lire = (e, q) => texture(e.hauteur, uvDe(e, q)).level(max(log2(pas.mul(100 / e.pas.x)), 0)).x;
    const lisse = e => lire(e, p).add(lire(e, p.add(vec2(0, peau.pas.y.mul(0.33))))).add(lire(e, p.sub(vec2(0, peau.pas.y.mul(0.33))))).div(3);
    const h = mix(lisse(B), lisse(A), partA(p)).toVar();
    // sous les pieds, le relief est écrasé à ± 0,4 mm (même calcul que « aplanir ») ; les cartes, elles, gardent leur modelé
    const a = abs(h), pied = partPied(p);
    h.assign(mix(h, sign(h).mul(a.lessThan(0.2).select(a, a.sub(0.2).div(0.18).tanh().mul(0.18).add(0.2))), pied));
    haut.assign(h); normalLocal.assign(N);
    const P = F.P0.add(N.mul(h.mul(0.01).sub(enfonce))).toVar();
    if (builder.needsPreviousData()) positionPrevious.assign(P);
    return P;
  })();
  m.positionNode = sommet(0);
  m.castShadowPositionNode = sommet(0.012); // la pierre projette son ombre d'un millimètre plus bas : elle ne se mouchette pas elle-même

  // ── quel point du relief voit-on ? (dans l'emprise fine : ailleurs, la maille est aussi serrée que la carte)
  const k = partA(nappe).toVar('partA'), loupe = partC(nappe).toVar('partLoupe'), F = profilTSL(nappe.x, nappe.y), local = v => vec3(v.dot(F.L), v.dot(F.T), v.dot(F.N));
  const oeil = local(normalize(cameraPosition.sub(positionWorld))).toVar(), astre = local(vec3(AXE_L).mul(soleil.x).add(vec3(AXE_D).mul(soleil.y)).add(vec3(0, soleil.z, 0))).toVar();
  const maille = vec3(nappe.mul(100), haut).toVar(), traverser = v => v.sub(oeil.mul(v.dot(oeil))).toVar(), ex = traverser(dFdx(maille)), ey = traverser(dFdy(maille)); // le pas d'un pixel à l'autre, en travers du regard (mm)
  const pixel = max(ex.length(), ey.length()).toVar(), mailles = vec3(A.maille, B.maille, C.maille).toVar(); // mm par pixel, mm par texel
  const trois = nom => ({ TA: texture(A[nom]), TB: texture(B[nom]), TC: texture(C[nom]), e: sampler(texture(A[nom])), A: A.cadre, B: B.cadre, C: C.cadre });
  const flou = (nom, q, largeur, part = vec2(k, loupe)) => lireFlou({ ...trois(nom), q, largeur: vec3(largeur).div(mailles), part }); // largeur (mm) : unique, ou propre à chaque emprise
  const saut = reliefVu({
    HA: texture(A.hauteur), HC: texture(C.hauteur), eh: sampler(texture(A.hauteur)), plan: nappe, haut, V: oeil.xy.div(max(oeil.z, 0.12)), pied: partPied(nappe),
    A: A.cadre, C: C.cadre, part: loupe, niveaux: max(log2(pixel.div(mailles.xz)).add(0.5), 0), force: k,
  }).toVar('pierreSaut');
  const plan = nappe.add(saut.xy.mul(0.01)).toVar(), P = maille.add(saut).toVar(); // P : le point vu, sur la pierre développée (mm)
  // Sa pente vient de la carte, jamais du triangle : d'une facette à l'autre, le filtrage et le grain changeraient d'un coup.
  const redresser = e => vec3(e, float(1).sub(e.dot(e)).max(0.03).sqrt()).normalize();
  const versant = redresser(flou('normale', plan, pixel.mul(2)).xy.mul(2).sub(1)).toVar('pierreVersant');
  const glisser = e => e.sub(oeil.mul(e.dot(versant).div(max(oeil.dot(versant), 0.12)))).toVar(), Px = glisser(ex), Py = glisser(ey), dx = Px.xy.mul(0.01).toVar(), dy = Py.xy.mul(0.01).toVar();

  // ── le relief moyenné sur quelques texels, un millimètre dans A : normale xy, ciel visible, soleil visible
  const voisinage = max(dx.length().mul(dy.length()).sqrt().mul(100), mailles).toVar();
  const large = flou('normale', plan, voisinage.mul(5.66)).toVar('pierreLarge'), douce = redresser(large.xy.mul(2).sub(1)).toVar();

  // ── micro-relief : quel point voit-on, et le soleil y vient-il ?
  // Le pavé est posé à plat ; sur les parois raides, où il s'étirerait en coulures, il est projeté de côté. « poids » : la part de chacun des trois axes.
  const carres = versant.mul(versant).toVar(), poids = carres.mul(carres).div(carres.dot(carres)).toVar('pierrePoids');
  const niveau = log2(dx.length().mul(dy.length()).sqrt().mul(100 * grain.image.width / PAVE)).toVar(), proche = smoothstep(0.5, 2, niveau).oneMinus().toVar('pierreProche'), pres = proche.mul(smoothstep(0.35, 0.85, poids.z)).mul(reglages.grain).toVar('pres');
  // Chemin vers l'œil et vers le soleil, par millimètre de hauteur au-dessus de la pente. Trop allongé, celui du regard étirerait les grains en poils : on le borne,
  // et on décale d'autant celui du soleil. Une ombre que le grain cache à l'œil reste ainsi cachée : soleil dans le dos, on n'en voit aucune.
  const parHauteur = v => v.xy.div(max(v.dot(douce).div(douce.z), 0.1)).toVar(), borner = (d, borne) => d.div(max(d.length().div(borne), 1)).toVar();
  const chemin = parHauteur(oeil), V = borner(chemin, 1.3), S = borner(parHauteur(astre).add(V.sub(chemin)), 3.5);
  const vu = grainVu({ G: texture(grain), eg: sampler(texture(grain)), q: P.xy, V, S, niveau: max(niveau, 0), force: pres }).toVar('pierreVue'), ecart = vu.xy.mul(0.01);

  // ── lectures à ce point, avec les gradients de la surface lisse : pas de couture au bord des grains
  const carte = (nom, q) => lireNet({ ...trois(nom), q, part: vec2(k, loupe), dx, dy });
  const face = (q, du, dv, part, vers) => { const g = texture(grain, q.div(PAVE)).grad(du.div(PAVE), dv.div(PAVE)).toVar(); return { g: g.mul(part), pente: vers(g.xy.mul(2).sub(1)).mul(part) }; }; // le pavé vu selon un axe
  const faces = [
    face(P.xy.add(vu.xy), Px.xy, Py.xy, poids.z, e => vec3(e, 0)),
    face(P.yz, Px.yz, Py.yz, poids.x, e => vec3(0, e)),
    face(P.xz, Px.xz, Py.xz, poids.y, e => vec3(e.x, 0, e.y)),
  ], somme = k => faces[0][k].add(faces[1][k]).add(faces[2][k]);
  const g = somme('g').toVar('pierreGrain'), pente = somme('pente').toVar('pierrePente');
  // Une paroi raide et étroite n'a que quelques texels de large : elle garde les formes et la teinte d'ensemble, le pavé vu de côté lui donne son grain. Un éclat de l'arête, raide mais large, garde tout.
  const assise = redresser(flou('normale', plan, mailles.mul(vec3(45, 11, 45))).xy.mul(2).sub(1));
  const raide = smoothstep(0.88, 0.62, versant.dot(assise)).toVar('pierreRaide'), fondre = (nom, franc, largeur) => mix(franc, flou(nom, plan, voisinage.mul(largeur)), raide);
  const cristal = cristaux({ S: texture3D(bloc), es: sampler(texture3D(bloc)), p: P.add(vu.xyz), V: oeil, N: versant, pas: pixel }).toVar('pierreCristal');
  const nu = smoothstep(0.80, 0.90, flou('couleur', plan, pixel.mul(2)).a).mul(0.85).add(0.15).mul(reglages.grain).toVar('pierreNue'); // un lichen, une fiente recouvrent la pierre d'une peau plus lisse, sans cristaux
  const n = fondre('normale', carte('normale', plan.add(ecart)), 3.5).toVar('pierreNormale');
  const c = fondre('couleur', carte('couleur', plan.add(ecart).add(cristal.xy.mul(nu).mul(0.003))), 5.66).toVar('pierreCouleur'); // chaque cristal est d'une seule teinte : les contours de la carte s'émiettent au lieu de se diluer

  // Vue de face, la pierre ne montre que ses teintes, et la crasse entre les grains ressort. Vus de biais, ces joints sombres se resserreraient en fils de laine : ils se font discrets.
  const franchise = smoothstep(0.35, 0.8, oeil.z).toVar();
  m.colorNode = vec4(c.rgb.mul(c.rgb).mul(mix(float(1), g.z.mul(2).pow(franchise.add(1)), nu.mul(0.85))).mul(cristal.w.mul(nu).mul(franchise.mul(0.3).add(0.42)).add(1)).mul(reglages.clarte), 1);
  m.roughnessNode = c.a;
  m.aoNode = n.z.mul(mix(float(1), mix(0.62, 1, smoothstep(ZERO - 0.42, ZERO - 0.02, g.w)), nu));
  m.normalNode = Fn(() => {
    const e = n.xy.mul(2).sub(1).mul(reglages.relief).add(pente.xy.mul(nu).mul(0.9)).toVar();
    e.divAssign(max(e.length().div(0.96), 1));
    const N = normalize(vec3(e, float(1).sub(e.dot(e)).sqrt().add(pente.z.mul(nu).mul(0.9)).max(0.1)).add(cristal.xyz.mul(nu).mul(0.7))).toVar();
    // le dos d'un grain ne se voit pas, et sa tranche à peine : ce qu'on voit fait face à l'œil. Laissées telles quelles, ces facettes traceraient des poils noirs entre les grains.
    const v = N.dot(oeil).toVar(); N.addAssign(oeil.mul(v.mul(v).add(0.09).sqrt().sub(v).mul(0.5)));
    return normalize(cameraViewMatrix.transformDirection(F.L.mul(N.x).add(F.T.mul(N.y)).add(F.N.mul(N.z))));
  })();
  m.diffuseRoughnessNode = reglages.rugositeDiffuse;
  m.specularIntensityNode = float(0.6);
  const paroi = smoothstep(0.8, 0.6, versant.z).mul(k).mul(partPied(nappe).oneMinus()).toVar('pierreParoi');
  const auPoint = soleilVu({ // on part un peu en avant de la paroi : au ras de la pierre, le rayon buterait sur chaque marche de la carte
    HA: texture(A.hauteur), HC: texture(C.hauteur), eh: sampler(texture(A.hauteur)), q: P.add(versant.mul(0.25)), S: soleil, lateral: astre.xy.length(),
    A: A.cadre, C: C.cadre, loupe, fins: log2(mailles.x.div(mailles.z)), force: paroi,
  }).mul(smoothstep(0, 0.1, large.w)); // un objet ou un relief lointain peut aussi faire ombre : il éteint alors tout le voisinage
  // À la limite de l'ombre, le soleil rase la pierre : chaque aspérité y traînerait une ombre d'un texel de large, en hachures. Elles se fondent dans leur moyenne.
  const rase = smoothstep(0.42, 0.10, astre.dot(douce)).toVar('pierreRase');
  const jourNet = mix(mix(n.w, auPoint, paroi), large.w, rase).toVar('pierreSoleil'), eclaire = (jour, normale) => mix(float(1), jour, reglages.ombrePropre).mul(astre.dot(normale).max(0));
  m.contactNode = smoothstep(0.955, 0.985, c.a);                   // rugosité 1 : la terre des mousses
  m.visibleNode = mix(float(1), jourNet, reglages.ombrePropre).mul(mix(float(1), vu.w, nu));
  // La lumière chemine dans la calcite : plus un détail est fin, moins son ombre marque. Celle d'un cristal s'efface à moitié ; au-dessus du millimètre, elles restent franches.
  // Au ras du soleil, où la moindre facette bascule du plein jour à la nuit, ce cheminement compte à toutes les échelles.
  m.partDiffuseNode = vec3(0.60, 0.55, 0.50).mul(max(proche, rase)); // le rouge va plus loin que le bleu
  m.douxNode = mix(eclaire(large.w, douce), eclaire(jourNet, redresser(n.xy.mul(2).sub(1).mul(reglages.relief))), 0.55);
  return m;
}

// ─────────────────────────────────────────────────────────────────────────────
// Ombre portée des menus objets.
//
// La carte d'ombre de la scène est cadrée au plus juste sur l'oiseau : une miette ou une feuille
// posée plus loin n'aurait pas d'ombre, et semblerait flotter. On dessine donc à part, une seule
// fois (puis à chaque déplacement du soleil), l'altitude des objets vus depuis le soleil.
// La pierre la lit quand elle cuit son ombre propre, les objets pour s'ombrer les uns les autres.
//
// Repère du parapet : q = (le long du quai, profondeur, hauteur), en unités.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';
import { Fn, If, abs, attribute, cross, dot, float, floor, min, normalize, positionGeometry, sampler, select, sign, texture, uniform, varying, vec2, vec3, vec4, wgsl, wgslFn } from 'three/tsl';
import { AXE_L, AXE_D } from './parapet-peau.js';

const LARGE = 4096, HAUT = 2048;

export const lireOmbre = wgsl(/* wgsl */`
// Ce qui dépasse de z0 autour du texel c, pondéré comme un filtre linéaire. x : hauteur du dépassement, y : part couverte
fn pBloqueurs( T : texture_2d<f32>, et : sampler, c : vec2<f32>, z0 : f32 ) -> vec2<f32> {
	let i = floor( c - 0.5 ); let f = c - 0.5 - i; let z = textureGather( 0, T, et, ( i + 1.0 ) / vec2<f32>( ${LARGE}.0, ${HAUT}.0 ) ) - z0;
	let w = select( vec4<f32>( 0.0 ), vec4<f32>( ( 1.0 - f.x ) * f.y, f.x * f.y, f.x * ( 1.0 - f.y ), ( 1.0 - f.x ) * ( 1.0 - f.y ) ), z > vec4<f32>( 0.0 ) );
	return vec2<f32>( dot( w, z ), w.x + w.y + w.z + w.w );
}
// Part de soleil reçue au point q : bloqueurs cherchés autour du point, puis pénombre à la mesure de leur distance.
// u, v : passage aux texels ; s : altitude vers le soleil ; a : biais, texels de pénombre par unité de distance, angle de départ
fn pOmbreObjets( T : texture_2d<f32>, et : sampler, q : vec3<f32>, u : vec4<f32>, v : vec4<f32>, s : vec4<f32>, a : vec3<f32> ) -> f32 {
	let c = vec2<f32>( dot( q, u.xyz ) + u.w, dot( q, v.xyz ) + v.w ); let z0 = dot( q, s.xyz ) + s.w + a.x;
	if ( any( c < vec2<f32>( 8.0 ) ) || any( c > vec2<f32>( ${LARGE - 8}.0, ${HAUT - 8}.0 ) ) ) { return 1.0; }
	var b = vec2<f32>( 0.0 );
	for ( var k = 0; k < 16; k++ ) { let f = 2.3999632 * f32( k ) + a.z; b += pBloqueurs( T, et, c + 6.5 * sqrt( ( f32( k ) + 0.5 ) / 16.0 ) * vec2<f32>( cos( f ), sin( f ) ), z0 ); }
	if ( b.y == 0.0 ) { return 1.0; }
	let R = clamp( b.x / b.y * a.y, 0.7, 6.5 ); var p = 0.0;
	for ( var k = 0; k < 24; k++ ) { let f = 2.3999632 * f32( k ) + a.z; p += pBloqueurs( T, et, c + R * sqrt( ( f32( k ) + 0.5 ) / 24.0 ) * vec2<f32>( cos( f ), sin( f ) ), z0 ).y; }
	return 1.0 - p / 24.0;
}`);
const ombre = wgslFn(/* wgsl */`fn pOmbreObjetsTSL( T : texture_2d<f32>, et : sampler, q : vec3<f32>, u : vec4<f32>, v : vec4<f32>, s : vec4<f32>, a : vec3<f32> ) -> f32 { return pOmbreObjets( T, et, q, u, v, s, a ); }`, [lireOmbre]);

/** Point du monde → repère du parapet, en TSL. */
export const versParapet = P => vec3(dot(P, vec3(AXE_L)), dot(P, vec3(AXE_D)), P.y);

/** Comment tracer un bord plus fin que le pixel, selon la passe et comme les plumes : par échantillons (null), par un seuil net (pré-passe) ou par un seuil bruité, que la photo moyenne d'une pose à l'autre. */
export const decoupe = builder => builder.context.decoupe ?? (builder.renderer.currentSamples > 0 ? null : 'bruit');

/** Demi-largeur (mm) qui sert d'unité à celle des brins. */
export const LARGEUR_BRIN = 0.05;
/**
 * Position d'un sommet des objets. Un brin plus fin que le pixel (duvet, poil de mousse) s'y réduirait à des points épars : de loin, il en
 * reste moins, mais élargis face au regard, la même couverture en tout. Par sommet, normal.w : demi-largeur, signée selon le bord ;
 * trame : l'axe, projeté sur un octaèdre, le rang du brin, et 10 de plus à sa pointe, qui ne s'élargit pas. Les rangs négatifs sont ceux des barbes du duvet : toutes restent, mais plus transparentes à mesure qu'on les élargit ;
 * elles seules, et peu d'entre elles, jettent une ombre. Dans la pré-passe de la photo, qui n'a qu'un échantillon par pixel, les brins gardent leur vraie finesse : les poses décalées suffisent à les résoudre.
 * @param {(p) => Node} vers  direction de l'œil, ou du soleil
 * @param {(p) => Node} pas  côté d'un pixel en ce point, en unités
 * @param {Node} [opacite]  variable transmise aux pixels, qui reçoit celle du brin ; sans elle, c'est la carte d'ombre qu'on dessine
 */
export const placerBrins = (vers, pas, opacite = null) => Fn((_, builder) => {
  const p = positionGeometry.toVar(); if (opacite && decoupe(builder) === 'bruit') return p;
  const bord = attribute('normal', 'vec4').w, t = attribute('trame', 'vec2'), l = abs(bord).mul(LARGEUR_BRIN / 100).toVar(), voile = float(1).toVar();
  If(l.greaterThan(0), () => {
    const part = min(l.div(pas(p).mul(0.5)), 1).toVar(), n = floor(t.x.add(2).div(4)).toVar(), rang = n.div(64), pointe = t.y.greaterThan(15), a = vec2(t.x.sub(n.mul(4)), t.y.sub(select(pointe, 20, 10))).toVar(), y = abs(a.x).add(abs(a.y)).oneMinus().toVar();
    const axe = vec3(select(y.lessThan(0), abs(a.y).oneMinus().mul(sign(a.x)), a.x), y, select(y.lessThan(0), abs(a.x).oneMinus().mul(sign(a.y)), a.y));
    p.addAssign(normalize(cross(axe, vers(p))).mul(select(pointe, 0, sign(bord))).mul(l.div(part).sub(l)));
    voile.assign(opacite ? select(n.lessThan(0), part, part.mul(1.1).sub(rang).mul(10).clamp(0, 1)) : select(n.lessThan(0).and(rang.negate().lessThan(part.mul(1.5))), 1, 0));
    if (!opacite) p.assign(select(voile.greaterThan(0), p, vec3(0, -50, 0))); // la carte d'ombre ne connaît pas l'opacité : ce qui ne s'y projette pas part loin sous terre
  });
  opacite?.assign(voile); // hors du bloc conditionnel, où l'affectation d'une variable transmise reste sans effet
  return p;
})();

export class OmbreObjets {
  /** @param {number} [rayonDeg]  demi-angle apparent du soleil (le même que celui de la chaîne de rendu) */
  constructor(rayonDeg = 0.5) {
    this.cible = new THREE.RenderTarget(LARGE, HAUT, { type: THREE.FloatType, format: THREE.RedFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
    this.cible.texture.name = 'parapet ombre des objets';
    this.carte = texture(this.cible.texture);
    this.u = uniform(new THREE.Vector4()); this.v = uniform(new THREE.Vector4()); this.s = uniform(new THREE.Vector4());
    this.penombre = uniform(0); this.tan = Math.tan(THREE.MathUtils.degToRad(rayonDeg));
    this.scene = null;
  }

  /** Attache la géométrie des objets (positions en monde, boîte dans le repère du parapet). */
  attacher(geometrie, boite) {
    const S = this.s, versSoleil = vec3(AXE_L).mul(S.x).add(vec3(AXE_D).mul(S.y)).add(vec3(0, S.z, 0)), texel = this.penombre.reciprocal().mul(this.tan);
    const q = versParapet(placerBrins(() => versSoleil, () => texel)).toVar(), sur = e => dot(q, e.xyz).add(e.w), alt = sur(this.s).toVar();
    const m = new THREE.NodeMaterial(); m.side = THREE.DoubleSide; m.name = 'Ombre des objets';
    m.vertexNode = vec4(sur(this.u).mul(2 / LARGE).sub(1), sur(this.v).mul(-2 / HAUT).add(1), alt.mul(-1 / 64).add(1), 1);
    m.fragmentNode = vec4(varying(alt, 'vAltitude'), 0, 0, 1);
    const maille = new THREE.Mesh(geometrie, m); maille.frustumCulled = false;
    this.scene = new THREE.Scene(); this.scene.add(maille); this.camera = new THREE.OrthographicCamera(); this.boite = boite;
  }

  /** Redessine la carte pour une direction du soleil exprimée dans le repère du parapet. */
  dessiner(renderer, dir) {
    if (!this.scene || dir.z < 0.02) return;
    const S = dir, U = new THREE.Vector3(-S.y, S.x, 0).normalize(), V = new THREE.Vector3().crossVectors(S, U), b = [U, V, S].map(e => {
      let bas = Infinity, haut = -Infinity;
      for (let i = 0; i < 8; i++) { const d = e.x * (i & 1 ? this.boite.max : this.boite.min).x + e.y * (i & 2 ? this.boite.max : this.boite.min).y + e.z * (i & 4 ? this.boite.max : this.boite.min).z; bas = Math.min(bas, d); haut = Math.max(haut, d); }
      return [bas, haut];
    });
    const k = Math.min((LARGE - 24) / (b[0][1] - b[0][0]), (HAUT - 24) / (b[1][1] - b[1][0])); // texels par unité
    this.u.value.set(U.x * k, U.y * k, U.z * k, 12 - b[0][0] * k); this.v.value.set(V.x * k, V.y * k, V.z * k, 12 - b[1][0] * k);
    this.s.value.set(S.x, S.y, S.z, 1 - b[2][0]); this.penombre.value = this.tan * k;       // altitude ≥ 1 sur un objet, 0 où il n'y a rien
    const etat = THREE.RendererUtils.resetRendererState(renderer, {});
    renderer.setClearColor(0x000000, 0); renderer.setRenderTarget(this.cible); renderer.render(this.scene, this.camera);
    THREE.RendererUtils.restoreRendererState(renderer, etat);
  }

  /** Arguments communs au noyau de cuisson et au matériau des objets. */
  get entrees() { return { T: this.carte, et: sampler(this.carte), u: this.u, v: this.v, s: this.s }; }
  /** Part de soleil au point q (repère du parapet). */
  lire(q, biais, tour) { return ombre({ ...this.entrees, q, a: vec3(biais, this.penombre, tour) }); }
}

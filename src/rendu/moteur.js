// ─────────────────────────────────────────────────────────────────────────────
// Démarrage du moteur WebGPU. Three basculerait en silence sur WebGL 2 si WebGPU
// manquait : ici on préfère une erreur claire, que la page sait expliquer.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three/webgpu';

export class WebGPUAbsent extends Error {}

export async function creerMoteur({ canvas, inverse = false } = {}) {
  if (!navigator.gpu) throw new WebGPUAbsent('Ce navigateur ne propose pas WebGPU.');
  const adaptateur = await navigator.gpu.requestAdapter();
  if (!adaptateur) throw new WebGPUAbsent('Aucune carte graphique compatible WebGPU n’a répondu.');
  const L = adaptateur.limits, borne = (k, v) => Math.min(L[k], v); // demander plus que la carte ferait échouer le démarrage
  const renderer = new THREE.WebGPURenderer({
    canvas, antialias: false, alpha: false, reversedDepthBuffer: inverse,
    requiredLimits: {
      maxStorageBufferBindingSize: borne('maxStorageBufferBindingSize', 1 << 28), maxBufferSize: borne('maxBufferSize', 1 << 30),
      maxTextureDimension2D: borne('maxTextureDimension2D', 16384), maxStorageBuffersPerShaderStage: borne('maxStorageBuffersPerShaderStage', 10),
      maxSampledTexturesPerShaderStage: borne('maxSampledTexturesPerShaderStage', 32),
      maxColorAttachmentBytesPerSample: borne('maxColorAttachmentBytesPerSample', 64),
    },
  });
  await renderer.init();
  if (renderer.backend.isWebGPUBackend !== true) throw new WebGPUAbsent('WebGPU n’a pas pu démarrer.');
  renderer.toneMapping = THREE.NoToneMapping; // le rendu des tons est fait par la chaîne
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const { vendor, architecture, description } = adaptateur.info ?? {};
  renderer.userData = { carte: [vendor, architecture, description].filter(Boolean).join(' ') };
  return renderer;
}

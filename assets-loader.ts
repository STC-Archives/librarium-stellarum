import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';

export type LoadedEnvironment = {
  texture: THREE.Texture;
  dispose: () => void;
};

const assetUrl = (relative: string) =>
  new URL(relative.replace(/^\/+/, ''), new URL(import.meta.env.BASE_URL, location.href)).href;

/**
 * Same-origin local asset pipeline for glTF models and Radiance HDR environments.
 * Reuses one PMREMGenerator lazily and loads Draco only if a compressed GLB actually needs it.
 * Every loader fails softly so offline or missing assets fall back to procedural geometry / RoomEnvironment.
 */
export function createAssetPipeline(renderer: THREE.WebGLRenderer) {
  const gltfLoader = new GLTFLoader();
  const hdrLoader = new HDRLoader();
  const gltfCache = new Map<string, Promise<GLTF | null>>();
  const envCache = new Map<string, Promise<LoadedEnvironment | null>>();
  const owned = new Set<{ dispose(): void }>();
  let pmrem: THREE.PMREMGenerator | null = null;
  let dracoAttached: Promise<void> | null = null;
  let dracoDisposable: { dispose(): void } | null = null;

  function getPmrem(): THREE.PMREMGenerator {
    if (!pmrem) {
      pmrem = new THREE.PMREMGenerator(renderer);
      pmrem.compileEquirectangularShader();
    }
    return pmrem;
  }

  function ensureDraco(): Promise<void> {
    dracoAttached ??= import('three/addons/loaders/DRACOLoader.js').then(({ DRACOLoader }) => {
      const loader = new DRACOLoader();
      loader.setDecoderPath(assetUrl('vendor/draco/'));
      gltfLoader.setDRACOLoader(loader);
      dracoDisposable = loader;
    });
    return dracoAttached;
  }

  let disposed = false;

  function loadEnvironment(relativePath: string): Promise<LoadedEnvironment | null> {
    if (disposed) return Promise.resolve(null);
    const key = assetUrl(relativePath);
    const existing = envCache.get(key);
    if (existing) return existing;

    const promise = (async () => {
      try {
        const hdr = await hdrLoader.loadAsync(key);
        if (disposed) {
          hdr.dispose();
          return null;
        }
        hdr.mapping = THREE.EquirectangularReflectionMapping;
        const target = getPmrem().fromEquirectangular(hdr);
        hdr.dispose();
        if (disposed) {
          target.dispose();
          return null;
        }
        const entry: LoadedEnvironment = {
          texture: target.texture,
          dispose() { target.dispose(); },
        };
        owned.add(entry);
        return entry;
      } catch {
        return null;
      }
    })();

    envCache.set(key, promise);
    return promise;
  }

  function loadGltf(relativePath: string): Promise<GLTF | null> {
    const key = assetUrl(relativePath);
    const existing = gltfCache.get(key);
    if (existing) return existing;

    const promise = gltfLoader.loadAsync(key).catch(async err => {
      const msg = err instanceof Error ? err.message : String(err);
      if (/draco/iu.test(msg)) {
        try {
          await ensureDraco();
          return await gltfLoader.loadAsync(key);
        } catch {
          return null;
        }
      }
      return null;
    });
    gltfCache.set(key, promise);
    return promise;
  }

  return {
    loadEnvironment,
    loadGltf,
    dispose() {
      disposed = true;
      pmrem?.dispose();
      pmrem = null;
      dracoDisposable?.dispose();
      dracoDisposable = null;
      for (const item of owned) item.dispose();
      owned.clear();
      envCache.clear();
      gltfCache.clear();
    },
  };
}

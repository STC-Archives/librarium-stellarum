import * as THREE from 'three';

/**
 * Chrome 157+ HTML-in-Canvas WebGL helpers.
 * Spec: https://developer.chrome.com/docs/web-platform/html-in-canvas
 */

export interface CanvasPaintEvent extends Event {
  readonly changedElements: ReadonlyArray<Element>;
}

export interface ElementGeometryOptions {
  canvasTransform?: DOMMatrix;
  preserveHitTestOrder?: boolean;
}

export interface DrawableCanvasElement extends HTMLCanvasElement {
  content?: string;
  requestPaint?: () => void;
  getElementImageDefaultSize?: (element: Element) => { width: number; height: number };
  updateElementGeometry?: (element: Element, options: ElementGeometryOptions) => void;
  clearElementGeometry?: (element: Element) => void;
}

interface HtmlInCanvasWebGLContext extends WebGLRenderingContext {
  texElementSubImage2D?: (
    target: number,
    level: number,
    xoffset: number,
    yoffset: number,
    element: Element,
  ) => void;
}

function getWebGLTextureHandle(renderer: THREE.WebGLRenderer, texture: THREE.Texture): WebGLTexture | null {
  let entry = renderer.properties.get(texture);
  if (!entry || typeof entry !== 'object' || !('__webglTexture' in entry) || !entry.__webglTexture) {
    renderer.initTexture(texture);
    entry = renderer.properties.get(texture);
  }
  if (entry && typeof entry === 'object' && '__webglTexture' in entry && entry.__webglTexture instanceof WebGLTexture) {
    return entry.__webglTexture;
  }
  return null;
}

const MAX_TEXTURE_DIM = 2048;

let cachedSupport: boolean | null = null;

/** Feature detection recommended by Chrome HTML-in-Canvas docs. */
export function supportsHtmlInCanvas(): boolean {
  if (cachedSupport !== null) return cachedSupport;
  if (typeof document === 'undefined') {
    cachedSupport = false;
    return false;
  }
  const probe = document.createElement('canvas');
  probe.setAttribute('content', 'drawable');
  cachedSupport = 'content' in probe && probe.content === 'drawable';
  return cachedSupport;
}

const _cornerTL = new THREE.Vector3();
const _cornerTR = new THREE.Vector3();
const _cornerBL = new THREE.Vector3();

/**
 * Wraps a live `drawable` DOM subtree inside `<canvas content="drawable">` as a
 * Three.js WebGL texture and synchronizes its CSS-pixel hit-test geometry with
 * a planar 3D mesh.
 */
export class HtmlCanvasTexture {
  readonly element: HTMLElement;
  readonly texture: THREE.Texture;
  private allocatedWidth = 0;
  private allocatedHeight = 0;
  private disposed = false;

  constructor(element: HTMLElement) {
    this.element = element;
    this.element.setAttribute('drawable', '');
    this.texture = new THREE.Texture();
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.generateMipmaps = false;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.flipY = true;
  }

  /**
   * Uploads the current DOM paint snapshot of `this.element` into the backing
   * WebGL texture via `gl.texElementSubImage2D()`.
   * Returns true if pixels were uploaded.
   */
  upload(renderer: THREE.WebGLRenderer): boolean {
    if (this.disposed || !this.element.isConnected) return false;
    const canvas = renderer.domElement as DrawableCanvasElement;
    const gl = renderer.getContext() as HtmlInCanvasWebGLContext;
    if (typeof gl.texElementSubImage2D !== 'function') return false;

    const size = this.measureTextureSize(canvas);
    if (size.width < 1 || size.height < 1) return false;

    const glTex = getWebGLTextureHandle(renderer, this.texture);
    if (!glTex) return false;

    gl.bindTexture(gl.TEXTURE_2D, glTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    if (size.width !== this.allocatedWidth || size.height !== this.allocatedHeight) {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        size.width,
        size.height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null,
      );
      this.allocatedWidth = size.width;
      this.allocatedHeight = size.height;
    }

    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    try {
      gl.texElementSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.element);
    } finally {
      renderer.resetState();
    }
    return true;
  }

  /**
   * Projects a unit PlaneGeometry(1, 1) mesh onto CSS pixels of `canvas` and
   * updates the browser's DOM hit-testing & accessibility geometry.
   */
  syncGeometry(
    canvas: DrawableCanvasElement,
    mesh: THREE.Mesh,
    camera: THREE.Camera,
    preserveHitTestOrder = false,
  ): void {
    if (this.disposed || !this.element.isConnected) return;
    if (typeof canvas.updateElementGeometry !== 'function') return;

    const elW = this.element.offsetWidth;
    const elH = this.element.offsetHeight;
    const cssW = canvas.clientWidth;
    const cssH = canvas.clientHeight;
    if (elW < 1 || elH < 1 || cssW < 1 || cssH < 1) return;

    mesh.updateWorldMatrix(true, false);

    // Local corners of THREE.PlaneGeometry(1, 1)
    _cornerTL.set(-0.5, 0.5, 0).applyMatrix4(mesh.matrixWorld).project(camera);
    _cornerTR.set(0.5, 0.5, 0).applyMatrix4(mesh.matrixWorld).project(camera);
    _cornerBL.set(-0.5, -0.5, 0).applyMatrix4(mesh.matrixWorld).project(camera);

    const tlX = (_cornerTL.x * 0.5 + 0.5) * cssW;
    const tlY = (-_cornerTL.y * 0.5 + 0.5) * cssH;
    const trX = (_cornerTR.x * 0.5 + 0.5) * cssW;
    const trY = (-_cornerTR.y * 0.5 + 0.5) * cssH;
    const blX = (_cornerBL.x * 0.5 + 0.5) * cssW;
    const blY = (-_cornerBL.y * 0.5 + 0.5) * cssH;

    // 2D affine mapping from element CSS border-box (0..elW, 0..elH) to projected quad
    const transform = new DOMMatrix([
      (trX - tlX) / elW,
      (trY - tlY) / elW,
      (blX - tlX) / elH,
      (blY - tlY) / elH,
      tlX,
      tlY,
    ]);

    canvas.updateElementGeometry(this.element, {
      canvasTransform: transform,
      preserveHitTestOrder,
    });
  }

  clearGeometry(canvas: DrawableCanvasElement): void {
    if (typeof canvas.clearElementGeometry === 'function' && this.element.isConnected) {
      canvas.clearElementGeometry(this.element);
    }
  }

  dispose(canvas?: DrawableCanvasElement): void {
    if (this.disposed) return;
    this.disposed = true;
    if (canvas) this.clearGeometry(canvas);
    this.texture.dispose();
  }

  private measureTextureSize(canvas: DrawableCanvasElement): { width: number; height: number } {
    let width = 0;
    let height = 0;
    if (typeof canvas.getElementImageDefaultSize === 'function') {
      try {
        const defaults = canvas.getElementImageDefaultSize(this.element);
        width = Math.ceil(defaults.width);
        height = Math.ceil(defaults.height);
      } catch {
        // Fall through to CSS box * DPR estimate
      }
    }
    if (width < 1 || height < 1) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = Math.ceil(this.element.offsetWidth * dpr);
      height = Math.ceil(this.element.offsetHeight * dpr);
    }
    return {
      width: Math.min(MAX_TEXTURE_DIM, Math.max(0, width)),
      height: Math.min(MAX_TEXTURE_DIM, Math.max(0, height)),
    };
  }
}

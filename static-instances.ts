import * as THREE from 'three';

/**
 * Three culls an InstancedMesh by a single enclosing sphere. For a circular
 * gallery that sphere contains the viewer almost everywhere. Compact only
 * static, matrix-only batches, never the books with stable picking IDs or UVs.
 */
export function createStaticInstances(scene: THREE.Scene) {
  const batches: {
    mesh: THREE.InstancedMesh;
    matrices: THREE.Matrix4[];
    bounds: THREE.Sphere[];
    visible: Int32Array;
  }[] = [];
  const viewProjection = new THREE.Matrix4();
  const previous = new THREE.Matrix4();
  const frustum = new THREE.Frustum();
  let lastBake = false;
  let dirty = true;

  function add(mesh: THREE.InstancedMesh) {
    mesh.geometry.computeBoundingSphere();
    const matrices = Array.from({ length: mesh.count }, (_, i) => {
      const matrix = new THREE.Matrix4();
      mesh.getMatrixAt(i, matrix);
      return matrix;
    });
    const bounds = matrices.map(m => mesh.geometry.boundingSphere!.clone().applyMatrix4(m));
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    batches.push({ mesh, matrices, bounds, visible: new Int32Array(mesh.count).fill(-1) });
    scene.add(mesh);
    dirty = true;
  }

  function prepare(camera: THREE.Camera, bakeShadows: boolean) {
    viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (!dirty && lastBake === bakeShadows && previous.equals(viewProjection)) return;
    dirty = false;
    lastBake = bakeShadows;
    previous.copy(viewProjection);
    frustum.setFromProjectionMatrix(viewProjection);
    for (const { mesh, matrices, bounds, visible } of batches) {
      // Off-screen casters still need to contribute to the static shadow map.
      const all = bakeShadows && mesh.castShadow;
      let count = 0, changed = false;
      for (let i = 0; i < bounds.length; i++) {
        if (!all && !frustum.intersectsSphere(bounds[i])) continue;
        if (visible[count] !== i) {
          visible[count] = i;
          mesh.setMatrixAt(count, matrices[i]);
          changed = true;
        }
        count++;
      }
      mesh.count = count;
      mesh.visible = count > 0;
      if (changed) mesh.instanceMatrix.needsUpdate = true;
    }
  }
  return { add, prepare };
}

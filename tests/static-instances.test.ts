import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { createStaticInstances } from '../static-instances.ts';

const right = new THREE.Matrix4().makeRotationY(0.6).setPosition(8, 0, -6);
const front = new THREE.Matrix4().makeTranslation(0, 0, -6);
const behind = new THREE.Matrix4().makeTranslation(0, 0, 6);

function setup() {
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
  const instances = createStaticInstances(new THREE.Scene());
  function addBatch(castShadow = false) {
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 3);
    mesh.castShadow = castShadow;
    [right, front, behind].forEach((matrix, i) => mesh.setMatrixAt(i, matrix));
    instances.add(mesh);
    return mesh;
  }
  function prepare(bake = false) {
    camera.updateMatrixWorld();
    instances.prepare(camera, bake);
  }
  return { camera, addBatch, prepare };
}

function expectVisible(mesh: THREE.InstancedMesh, ...expected: THREE.Matrix4[]) {
  assert.equal(mesh.visible, expected.length > 0);
  assert.equal(mesh.count, expected.length);
  const actual = new THREE.Matrix4();
  expected.forEach((matrix, i) => {
    mesh.getMatrixAt(i, actual);
    assert.deepEqual(actual.elements, matrix.elements.map(Math.fround));
  });
}

test('moving and turning restores the original transforms even after the whole batch was hidden', () => {
  const { camera, addBatch, prepare } = setup();
  const mesh = addBatch();
  prepare();
  expectVisible(mesh, front);
  camera.position.x = 8;
  prepare();
  expectVisible(mesh, right);
  camera.position.x = 30;
  prepare();
  expectVisible(mesh);
  camera.position.x = 0;
  camera.rotation.y = Math.PI;
  prepare();
  expectVisible(mesh, behind);
  camera.rotation.y = 0;
  prepare();
  expectVisible(mesh, front);
});

test('a projection change alone updates the visible set', () => {
  const { camera, addBatch, prepare } = setup();
  const mesh = addBatch();
  prepare();
  expectVisible(mesh, front);
  camera.aspect = 3;
  camera.updateProjectionMatrix();
  prepare();
  expectVisible(mesh, right, front);
  camera.fov = 30;
  camera.updateProjectionMatrix();
  prepare();
  expectVisible(mesh, front);
});

test('a shadow bake restores every caster, then returns to camera culling at the same viewpoint', () => {
  const { addBatch, prepare } = setup();
  const caster = addBatch(true);
  const other = addBatch();
  prepare();
  expectVisible(caster, front);
  prepare(true);
  expectVisible(caster, right, front, behind);
  expectVisible(other, front);
  prepare();
  expectVisible(caster, front);
});

test('unchanged matrices avoid uploads, including when an async batch arrives', () => {
  const { camera, addBatch, prepare } = setup();
  const mesh = addBatch();
  prepare();
  const version = mesh.instanceMatrix.version;
  prepare();
  assert.equal(mesh.instanceMatrix.version, version);
  const late = addBatch();
  prepare();
  expectVisible(late, front);
  assert.equal(mesh.instanceMatrix.version, version);
  camera.position.x = 0.25;
  prepare();
  assert.equal(mesh.instanceMatrix.version, version);
  camera.position.x = 8;
  prepare();
  assert.ok(mesh.instanceMatrix.version > version);
  expectVisible(mesh, right);
});

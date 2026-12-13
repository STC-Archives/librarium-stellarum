import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

type Metalwork = {
  brass: THREE.MeshStandardMaterial;
  dark: THREE.MeshStandardMaterial;
  wood: THREE.MeshStandardMaterial;
  glass: THREE.MeshStandardMaterial;
};

/** A fixed refractor. The optical axis passes through the trunnions at 1.38 m. */
export function createTelescope({ brass, dark, wood, glass }: Metalwork, direction: THREE.Vector3): THREE.Group {
  const telescope = new THREE.Group();
  telescope.name = 'brass-observatory-refractor';
  // Assemble facing -Z. Only the optical train tilts, leaving the tripod level.
  telescope.rotation.y = Math.atan2(-direction.x, -direction.z);
  const elevation = Math.atan2(direction.y, Math.hypot(direction.x, direction.z));
  const pivotY = 1.38;
  const lens = glass.clone();
  lens.setValues({
    color: 0x165582, emissive: 0x073455, metalness: 0.55, roughness: 0.085,
    transparent: false, opacity: 1, depthWrite: true, side: THREE.FrontSide,
  });
  const enamel = new THREE.MeshStandardMaterial({ color: '#10383c', roughness: 0.32, metalness: 0.54 });
  const parts = new Map<THREE.Material, THREE.BufferGeometry[]>();
  function add(material: THREE.Material, geometry: THREE.BufferGeometry) {
    let bucket = parts.get(material);
    if (!bucket) parts.set(material, bucket = []);
    bucket.push(geometry);
  }

  // Lathe profiles are [radius, axial distance] in metres. Closely spaced
  // shoulders catch highlights on the turned edges without extra torus meshes.
  function turn(profile: [number, number][], segments = 24) {
    return new THREE.LatheGeometry(profile.map(([r, h]) => new THREE.Vector2(r, h)), segments);
  }
  function pin(radius: number, height: number, segments = 12) {
    return new THREE.CylinderGeometry(radius, radius, height, segments);
  }
  const vertical = new THREE.Vector3(0, 1, 0);
  function strut(start: THREE.Vector3, end: THREE.Vector3, radius: number) {
    const span = end.clone().sub(start);
    const rod = pin(radius, span.length(), 8);
    rod.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(vertical, span.normalize()));
    add(brass, rod.translate(...start.clone().lerp(end, 0.5).toArray()));
  }

  // Turned hardwood legs with ferrules, level foot pads and a folding spreader.
  for (let i = 0; i < 3; i++) {
    const angle = i * Math.PI * 2 / 3;
    const foot = new THREE.Vector3(0, 0.036, -0.56).applyAxisAngle(vertical, angle);
    const head = new THREE.Vector3(0, 1.075, -0.123).applyAxisAngle(vertical, angle);
    const legAxis = head.clone().sub(foot);
    const length = legAxis.length();
    const rotation = new THREE.Quaternion().setFromUnitVectors(vertical, legAxis.normalize());
    function leg(material: THREE.Material, geometry: THREE.BufferGeometry) {
      add(material, geometry.applyQuaternion(rotation).translate(...foot.toArray()));
    }
    add(dark, pin(0.052, 0.022).translate(foot.x, 0.011, foot.z));
    add(brass, pin(0.048, 0.026).translate(foot.x, 0.035, foot.z));
    leg(wood, turn([
      [0.026, 0.07], [0.034, 0.14], [0.038, 0.45], [0.052, length - 0.18],
      [0.052, length - 0.16], [0.044, length - 0.115], [0.044, length - 0.06],
    ], 10));
    leg(brass, turn([
      [0.028, -0.008], [0.036, 0.085], [0.039, 0.088], [0.039, 0.106], [0.029, 0.11],
    ], 12));
    leg(brass, pin(0.045, 0.045).translate(0, 0.45, 0));
    leg(brass, turn([
      [0.042, length - 0.108], [0.05, length - 0.105], [0.05, length - 0.081],
      [0.046, length - 0.078], [0.046, length],
    ], 12));
    strut(new THREE.Vector3(0, 0.42, 0), foot.addScaledVector(legAxis, 0.45), 0.011);
  }
  add(enamel, pin(0.073, 0.043).translate(0, 0.42, 0));
  add(brass, pin(0.035, 0.064).translate(0, 0.42, 0));
  add(brass, turn([
    [0.0, 1.032], [0.158, 1.032], [0.17, 1.042], [0.17, 1.066], [0.15, 1.071],
    [0.15, 1.103], [0.182, 1.109], [0.182, 1.126], [0.172, 1.132], [0, 1.132],
  ]));
  add(enamel, pin(0.155, 0.024, 24).translate(0, 1.087, 0));

  // Altitude fork, quadrant scale and two bearing covers on the horizontal axle.
  function axle(material: THREE.Material, radius: number, length: number, x: number, segments = 20) {
    add(material, pin(radius, length, segments).rotateZ(Math.PI / 2).translate(x, pivotY, 0));
  }
  axle(brass, 0.035, 0.41, 0);
  for (const side of [-1, 1]) {
    add(enamel, new THREE.CylinderGeometry(0.046, 0.062, 0.285, 10).translate(side * 0.15, 1.24, 0));
    axle(brass, 0.072, 0.055, side * 0.178);
    axle(enamel, 0.055, 0.013, side * 0.21);
    axle(brass, 0.027, 0.034, side * 0.224, 8);
    for (let i = 0; i < 20; i++) {
      add(brass, new THREE.BoxGeometry(0.022, 0.011, 0.012)
        .translate(side * 0.195, 0.073, 0).rotateX(i * Math.PI / 10).translate(0, pivotY, 0));
    }
  }
  const sweep = 5 * Math.PI / 6;
  const scaleX = -0.215;
  const arc = new THREE.LatheGeometry([
    new THREE.Vector2(0.202, -0.006), new THREE.Vector2(0.234, -0.006),
    new THREE.Vector2(0.234, 0.006), new THREE.Vector2(0.202, 0.006), new THREE.Vector2(0.202, -0.006),
  ], 40, (Math.PI - sweep) / 2, sweep);
  add(brass, arc.rotateZ(-Math.PI / 2).translate(scaleX, pivotY, 0));
  function radial(material: THREE.Material, x: number, angle: number, radius: number, length: number, width: number, depth: number) {
    add(material, new THREE.BoxGeometry(depth, length, width)
      .translate(x, -radius, 0).rotateX(angle).translate(0, pivotY, 0));
  }
  for (const side of [-1, 1]) radial(brass, scaleX, side * sweep / 2, 0.133, 0.202, 0.015, 0.012);
  for (let tick = -15; tick <= 15; tick++) {
    const size = tick % 3 === 0 ? 0.023 : 0.011;
    radial(dark, scaleX - 0.006, tick * sweep / 30, 0.23 - size / 2, size, 0.003, 0.002);
  }
  radial(enamel, scaleX - 0.011, elevation, 0.11, 0.213, 0.012, 0.006);

  // Optical components use local Y along the sight line and local Z toward the finder.
  function optical(material: THREE.Material, geometry: THREE.BufferGeometry) {
    add(material, geometry.rotateX(elevation - Math.PI / 2).translate(0, pivotY, 0));
  }
  optical(brass, turn([
    [0.038, -0.77], [0.067, -0.746], [0.073, -0.74], [0.073, -0.715],
    [0.069, -0.711], [0.084, -0.16], [0.096, 0.14], [0.105, 0.702],
    [0.111, 0.71], [0.111, 0.73], [0.104, 0.738],
  ], 32));
  optical(enamel, pin(0.099, 0.264, 32));
  for (const side of [-1, 1]) {
    optical(brass, pin(0.103, 0.018, 32).translate(0, side * 0.13, 0));
    optical(enamel, pin(side < 0 ? 0.076 : 0.11, 0.019, 32).translate(0, side * 0.665, 0));
  }
  // Baffled objective and rolled dew shield with a recessed blue coated lens.
  optical(enamel, turn([[0.102, 0.728], [0.123, 0.765], [0.123, 1.006], [0.115, 1.006], [0.115, 0.76]], 32));
  optical(brass, turn([
    [0.121, 0.981], [0.13, 0.987], [0.13, 1.019], [0.127, 1.024],
    [0.114, 1.024], [0.111, 1.02], [0.111, 0.986],
  ], 32));
  optical(brass, pin(0.127, 0.016, 32).translate(0, 0.775, 0));
  optical(dark, pin(0.116, 0.018, 32).translate(0, 0.865, 0));
  optical(lens, new THREE.SphereGeometry(1, 32, 8).scale(0.109, 0.015, 0.109).translate(0, 0.875, 0));
  // Drawtube, focus wheels and rubber eyecup.
  optical(brass, turn([
    [0.032, -1.0], [0.036, -0.95], [0.031, -0.941], [0.031, -0.834],
    [0.046, -0.825], [0.046, -0.76],
  ]));
  optical(dark, turn([
    [0.02, -1.014], [0.02, -1.035], [0.04, -1.035], [0.043, -1.03],
    [0.039, -1.016], [0.039, -0.988], [0.031, -0.98],
  ]));
  optical(lens, pin(0.023, 0.016, 20).translate(0, -1.007, 0));
  optical(brass, pin(0.009, 0.182).rotateZ(Math.PI / 2).translate(0, -0.794, -0.029));
  for (const side of [-1, 1]) {
    optical(enamel, pin(0.034, 0.019, 16).rotateZ(Math.PI / 2).translate(side * 0.081, -0.794, -0.029));
  }
  // Parallel finder with two mounting saddles.
  for (const station of [-0.526, -0.256]) {
    optical(brass, pin(0.013, 0.089).translate(0, 0.105, 0)
      .rotateZ(0.48).rotateX(Math.PI / 2).translate(0, station, 0));
    optical(brass, pin(0.035, 0.022, 16).translate(-0.079, station, 0.15));
  }
  optical(enamel, pin(0.028, 0.43, 16).translate(-0.079, -0.4, 0.15));
  optical(brass, pin(0.019, 0.07).translate(-0.079, -0.649, 0.15));
  optical(brass, pin(0.037, 0.058, 16).translate(-0.079, -0.181, 0.15));
  optical(lens, pin(0.03, 0.004, 16).translate(-0.079, -0.151, 0.15));

  for (const [material, pieces] of parts) {
    const geometry = mergeGeometries(pieces, false);
    for (const piece of pieces) piece.dispose();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    telescope.add(mesh);
  }
  return telescope;
}

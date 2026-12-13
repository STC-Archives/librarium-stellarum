import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const TAU = 2 * Math.PI;

// A single engraved strip wraps each moving band. Mipmaps keep the divisions
// legible at arm's length without making them flicker across the atrium.
function engravedScale() {
  const canvas = document.createElement('canvas');
  canvas.width = 4096;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#c69452';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#3c2619';
  ctx.fillRect(0, 10, canvas.width, 76);
  ctx.fillStyle = '#fff0bd';
  ctx.font = 'bold 36px Georgia, serif';
  ctx.textAlign = 'center';
  for (let i = 0; i < 360; i++) {
    const x = i * canvas.width / 360;
    const h = i % 15 === 0 ? 23 : i % 5 === 0 ? 15 : 8;
    ctx.fillRect(x - 1, 11, 2, h);
    ctx.fillRect(x - 1, 85 - h, 2, h);
    if (i % 15 === 0) ctx.fillText(String(i), x + canvas.width / 48, 60);
  }
  const map = new THREE.CanvasTexture(canvas);
  map.wrapS = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  return map;
}

const globeVertex = /* glsl */`
  varying vec3 surface;
  varying vec3 normalEye;
  varying vec3 toEye;
  void main() {
    surface = normal;
    normalEye = normalMatrix * normal;
    vec4 mv = modelViewMatrix * vec4(position, 1.);
    toEye = -mv.xyz;
    gl_Position = projectionMatrix * mv;
  }
`;

const globeFragment = /* glsl */`
  uniform float clockTime;
  uniform float pulse;
  uniform vec3 tint;
  varying vec3 surface;
  varying vec3 normalEye;
  varying vec3 toEye;
  float hairline(float d, float strength) {
    float w = max(fwidth(d), .0002);
    return 1. - smoothstep(0., w * 1.15 + strength, abs(d));
  }
  void main() {
    vec3 n = normalize(surface);
    float view = clamp(dot(normalize(normalEye), normalize(toEye)), 0., 1.);
    float t = clockTime * .08;
    // Superposed currents on a sphere, continuous across both meridian and poles.
    vec3 q = n * 2.8;
    for (int k = 1; k <= 4; k++) {
      float f = float(k);
      q += .69 / f * sin(q.zxy * (f + .6) + t + .7 * cos(q.yzx * f - t));
    }
    float river = sin(q.y * 2.6 + q.x + .9 * cos(q.z * 3.));
    float cloud = pow(1. - abs(river), 3.);
    float spark = pow(1. - abs(river), 22.);
    float rim = pow(1. - view, 3.);
    vec3 color = vec3(.003,.018,.044) + tint * (.05 + .075 * sin(q.y + q.x) + .39 * cloud + .64 * spark);
    float latitude = asin(clamp(n.y, -.99999, .99999));
    float lon = atan(n.x, n.z);
    float grid = max(hairline(sin(latitude * 9.), .012), hairline(sin(lon * 12.), .009));
    color += vec3(.78,.69,.44) * grid * (.24 + .18 * view) * (1. - smoothstep(.97, 1., abs(n.y)));
    color += tint * (rim * 3.8 + .08 * view);
    color += vec3(1.,.48,.13) * (pulse * (rim + .6 * cloud + .1) + .46 * hairline(n.y, .002));
    gl_FragColor = vec4(max(color, vec3(0.)), 1.);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** The plinth and its hit volumes stay fixed. All rings turn about the same centre. */
export function createOrrery(scene: THREE.Scene, brass: THREE.Material, dark: THREE.Material, light: THREE.Material) {
  const root = new THREE.Group();
  root.name = 'celestial-armillary';
  root.position.y = 6.92;
  scene.add(root);

  const uniforms = {
    clockTime: { value: 0 }, pulse: { value: 0 }, tint: { value: new THREE.Color('#39dcfa') },
  };
  const globe = new THREE.Mesh(new THREE.SphereGeometry(1.92, 64, 40), new THREE.ShaderMaterial({
    uniforms, vertexShader: globeVertex, fragmentShader: globeFragment,
  }));
  globe.rotation.z = 0.32;
  root.add(globe);

  // Chart stars sit just above the enamel surface. The larger stars have
  // a smaller, brighter centre in the same draw.
  const positions = [], sizes = [];
  for (let i = 0; i < 780; i++) {
    const y = 1 - 2 * (i + 0.5) / 780;
    const radius = Math.sqrt(1 - y * y);
    const angle = i * 2.39996 + Math.cos(89 * i) * 0.083;
    positions.push(1.94 * radius * Math.cos(angle), 1.94 * y, 1.94 * radius * Math.sin(angle));
    sizes.push(i % 13 === 0 ? 0.115 : 0.042);
  }
  const chart = new THREE.BufferGeometry();
  chart.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  chart.setAttribute('diameter', new THREE.Float32BufferAttribute(sizes, 1));
  const markers = new THREE.Points(chart, new THREE.ShaderMaterial({
    uniforms: { height: { value: 1 } },
    vertexShader: `
      attribute float diameter;
      uniform float height;
      void main() {
        vec4 p = modelViewMatrix * vec4(position, 1.);
        gl_Position = projectionMatrix * p;
        gl_PointSize = clamp(height * diameter * projectionMatrix[1][1] / -p.z, 1.5, 32.);
      }
    `,
    fragmentShader: `
      void main() {
        vec2 d = 2. * gl_PointCoord - 1.;
        float r = dot(d,d);
        gl_FragColor = vec4(1., .78, .4, exp(-16. * r) + .17 * exp(-5. * r));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  const size = new THREE.Vector2();
  markers.onBeforeRender = renderer => { markers.material.uniforms.height.value = renderer.getDrawingBufferSize(size).y; };
  globe.add(markers);

  const scale = engravedScale();
  const enamel = new THREE.MeshStandardMaterial({
    map: scale, emissiveMap: scale, emissive: '#f9bd65', emissiveIntensity: 0.42,
    metalness: 0.56, roughness: 0.32, side: THREE.DoubleSide,
  });
  const rings: THREE.Group[] = [];
  const inclinations = [0.32, 1.08, -0.84, 1.54];
  for (let i = 0; i < inclinations.length; i++) {
    const carrier = new THREE.Group();
    const ring = new THREE.Group();
    ring.rotation.x = inclinations[i];
    carrier.add(ring);
    root.add(carrier);
    rings.push(carrier);
    const radius = 2.38 + i * 0.53;
    const width = i === 0 || i === 3 ? 0.21 : 0.085;
    const metal = [];
    if (i !== 2) {
      const strip = new THREE.CylinderGeometry(radius, radius, width, 144, 1, true);
      ring.add(new THREE.Mesh(strip, enamel));
      for (const y of [-width / 2, width / 2]) {
        metal.push(new THREE.TorusGeometry(radius, 0.026, 6, 128).rotateX(Math.PI / 2).translate(0, y, 0));
      }
    } else {
      metal.push(new THREE.TorusGeometry(radius, 0.021, 6, 128).rotateX(Math.PI / 2));
    }
    for (const sign of [-1, 1]) {
      metal.push(new THREE.SphereGeometry(i === 2 ? 0.079 : 0.146, 12, 8).translate(radius * sign, 0, 0));
      metal.push(new THREE.CylinderGeometry(0.075, 0.075, 0.41, 12).rotateZ(Math.PI / 2).translate(radius * sign, 0, 0));
    }
    ring.add(new THREE.Mesh(mergeGeometries(metal), i === 2 ? light : brass));
    metal.forEach(part => part.dispose());
  }

  // Turned bronze drum, recessed luminous aperture and an engraved degree dial.
  const turn = (profile: [number, number][]) =>
    new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 96);
  scene.add(new THREE.Mesh(turn([
    [2.32, .755], [2.32, .82], [2.2, .92], [1.96, .92], [1.89, .99],
    [1.83, 1.05], [1.71, 1.05], [1.56, .94], [.94, .94], [.72, 1.16], [0, 1.16],
  ]), dark));
  const trims: THREE.BufferGeometry[] = [
    turn([[2.34, .77], [2.34, .82], [2.31, .85], [2.26, .85]]),
    turn([[1.95, .92], [1.89, 1.02], [1.8, 1.08], [1.69, 1.08], [1.57, .97]]),
    turn([[.95, .94], [.76, 1.2], [.7, 1.23], [.62, 1.23]]),
  ];
  for (let i = 0; i < 48; i++) {
    const a = i * TAU / 48;
    const main = i % 4 === 0;
    trims.push(new THREE.BoxGeometry(main ? .09 : .038, .038, main ? .59 : .29)
      .translate(0, .96, main ? 1.25 : 1.4).rotateY(a));
  }
  scene.add(new THREE.Mesh(mergeGeometries(trims), brass));
  trims.forEach(part => part.dispose());
  scene.add(new THREE.Mesh(new THREE.CylinderGeometry(3.46, 3.78, .25, 96, 1, true).translate(0, .32, 0), enamel));
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(.62, 48, 12, 0, TAU, 0, Math.PI / 2)
    .scale(1, .34, 1).translate(0, 1.21, 0), light));

  function update(time: number, angle: number, boost: number) {
    uniforms.clockTime.value = time;
    uniforms.pulse.value = boost * 0.7;
    globe.rotation.y = time * 0.046 + angle * .45;
    rings.forEach((carrier, i) => {
      carrier.rotation.y = i * .85 + (time * (.04 + i * .014) + angle * (.64 + i * .22)) * (i % 2 ? 1 : -1);
    });
  }
  update(0, 0, 0);
  return { update, tint: uniforms.tint.value, dispose() { scale.dispose(); } };
}

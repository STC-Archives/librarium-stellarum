import * as THREE from 'three';
import type { AmbiencePreset } from './sanctuary-scene';

// Each texel holds two adjacent Z slices of a periodic noise lattice. Bilinear
// filtering blends four vertices per slice, so 3D noise needs one texture read.
function makeNoise(random: () => number) {
  const data = new Uint8Array(256 * 256 * 2);
  for (let i = 0; i < data.length; i += 2) data[i] = random() * 256;
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      data[(y * 256 + x) * 2 + 1] = data[(((y + 17) & 255) * 256 + ((x + 37) & 255)) * 2];
    }
  }
  const map = new THREE.DataTexture(data, 256, 256, THREE.RGFormat);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

const noise = /* glsl */`
  uniform sampler2D lattice;
  float field(vec3 p) {
    vec3 i = floor(p);
    vec3 f = smoothstep(0., 1., fract(p));
    vec2 uv = i.xy + vec2(37., 17.) * i.z + f.xy;
    vec2 n = texture2D(lattice, (uv + 0.5) / 256.).rg;
    return mix(n.r, n.g, f.z) - 0.5;
  }
`;

const output = /* glsl */`
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;

// A camera-centred sky avoids star parallax when walking. Draw the opaque
// backdrop last at the clear depth so hidden sky pixels can be rejected early.
const skyVertex = /* glsl */`
  varying vec3 direction;
  void main() {
    direction = position;
    vec3 ray = mat3(modelViewMatrix) * position;
    gl_Position = (projectionMatrix * vec4(ray, 1.)).xyww;
  }
`;

const galaxyFragment = /* glsl */`
  ${noise}
  varying vec3 direction;
  uniform vec3 tint;
  void main() {
    vec3 p = normalize(direction);
    float cloud = field(p * 4.2);
    float dust = field(p * 12. + cloud * .9) + .56 * field(p * 27.)
               + .35 * field(p * 56.) + .21 * field(p * 121.) + .16 * field(p * 258.);
    float y = p.y + .16 * cloud + .078 * dust;
    float veil = exp2(-9. * y * y);
    float belt = exp2(-92. * y * y);
    float core = pow(max(0., -p.z), 4.);
    float density = exp2(3.2 * dust + 1.4 * cloud);
    float lane = y + .012 + .066 * field(p * 37.);
    float extinction = 1. - .89 * exp2(-1700. * lane * lane) * smoothstep(-.5, .21, dust);
    vec3 indigo = mix(vec3(.018,.042,.106), vec3(.076,.031,.126), .5 + cloud);
    vec3 haze = vec3(.0014,.0032,.011) + indigo * (.24 + .95 * veil) * (.4 + cloud);
    vec3 stardust = mix(vec3(.049,.104,.20), vec3(.29,.181,.14), core);
    haze += (indigo * .32 * veil + stardust * belt * .54) * density * extinction;
    gl_FragColor = vec4(haze * tint, 1.);
    ${output}
  }
`;

function makeStars(random: () => number) {
  const count = 8200;
  const xyz = new Float32Array(count * 3);
  const magnitudes = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const angle = random() * Math.PI * 2;
    // A faint background population and a second concentration in the galactic disc.
    const disc = i >= 5000;
    const y = disc ? (random() + random() - 1) * .22 : random() * 2 - 1;
    const radius = Math.sqrt(1 - y * y);
    xyz[i * 3] = Math.cos(angle) * radius;
    xyz[i * 3 + 1] = y;
    xyz[i * 3 + 2] = Math.sin(angle) * radius;
    magnitudes[i] = Math.pow(random(), 5) * (disc ? .46 : 1);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(xyz, 3));
  geometry.setAttribute('magnitude', new THREE.BufferAttribute(magnitudes, 1));
  const material = new THREE.ShaderMaterial({
    uniforms: { pixelRatio: { value: 1 }, intensity: { value: 1 } },
    vertexShader: /* glsl */`
      attribute float magnitude;
      uniform float pixelRatio;
      varying vec3 radiance;
      varying float brightness;
      void main() {
        vec3 ray = mat3(modelViewMatrix) * position;
        gl_Position = (projectionMatrix * vec4(ray, 1.)).xyww;
        brightness = magnitude;
        gl_PointSize = (2.8 + 7.8 * magnitude * magnitude) * pixelRatio;
        float temperature = fract(position.z * 123.4);
        radiance = mix(vec3(.46,.72,1.), vec3(1.,.72,.41), pow(temperature, 3.));
      }
    `,
    fragmentShader: /* glsl */`
      uniform float intensity;
      varying vec3 radiance;
      varying float brightness;
      void main() {
        vec2 uv = gl_PointCoord * 2. - 1.;
        float r2 = dot(uv, uv);
        float power = (.12 + 2.4 * brightness) * exp2(-r2 * (7. + 29. * brightness));
        power += .16 * brightness * brightness * exp2(-5. * r2);
        gl_FragColor = vec4(radiance * intensity * power, 1.);
        ${output}
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const stars = new THREE.Points(geometry, material);
  stars.onBeforeRender = renderer => { material.uniforms.pixelRatio.value = renderer.getPixelRatio(); };
  stars.frustumCulled = false;
  // Both the stars and rings are transparent. Composite them before the
  // observatory glass, regardless of their object centres relative to the eye.
  stars.renderOrder = -20;
  return stars;
}

// Work in planet radii in the equatorial frame, with a fixed light direction.
// Reuse the optical density for the rings and their shadow on the cloud tops.
const planetVertex = /* glsl */`
  varying vec3 p;
  varying vec3 eye;
  void main() {
    p = position;
    // Invert the planet's uniform scale and rotation once per vertex.
    vec3 offset = cameraPosition - modelMatrix[3].xyz;
    eye = offset * mat3(modelMatrix) / dot(modelMatrix[0].xyz, modelMatrix[0].xyz);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
  }
`;

const rings = /* glsl */`
  varying vec3 p;
  varying vec3 eye;
  const vec3 sun = normalize(vec3(-.85, .48, .34));
  float density(float r) {
    float width = max(.002, fwidth(r));
    float band = smoothstep(1.16, 1.44, r) * (1. - smoothstep(2.04, 2.085, r));
    float gap = smoothstep(.018 - width, .018 + width, abs(r - 1.77));
    float threads = .5 + .5 * sin(r * 234.) * (1. - smoothstep(.004, .024, width));
    return band * gap * (.77 + .12 * threads - .22 * smoothstep(1.8, 1.83, r));
  }
`;

const planetFragment = /* glsl */`
  ${noise}
  ${rings}
  uniform vec2 spin;
  void main() {
    vec3 n = normalize(p);
    vec3 viewDir = normalize(eye - p);
    vec3 q = n;
    q.xz = mat2(spin.x, spin.y, -spin.y, spin.x) * n.xz;
    vec3 wind = q * vec3(4., 23., 4.);
    float vortices = field(q * 8.) + .42 * field(wind * 1.7) + .18 * field(wind * 4.3);
    float latitude = q.y + .045 * vortices;
    float bands = field(vec3(2., latitude * 14., 5.)) + .48 * field(vec3(1., latitude * 54., 4.));
    float cirrus = field(wind * 8.) + .5 * sin(latitude * 166.);
    vec3 surface = mix(vec3(.047,.17,.29), vec3(.52,.74,.82), smoothstep(-.37, .3, bands));
    surface = mix(surface, vec3(.87,.54,.29), smoothstep(.19, .53, bands));
    surface *= 1. + .15 * cirrus + .22 * vortices;
    float light = dot(n, sun);
    float ringDistance = length(n - sun * (n.y / sun.y));
    float shadow = 1. - step(n.y, 0.) * .78 * density(ringDistance);
    float rim = pow(1. - clamp(dot(viewDir, n), 0., 1.), 3.6);
    vec3 atmosphere = vec3(.24,.63,1.) * rim * (.08 + 1.55 * smoothstep(-.34, .76, light));
    vec3 night = vec3(.002,.007,.021) + surface * .013;
    vec3 day = surface * sqrt(max(light, 0.)) * shadow * 1.52;
    gl_FragColor = vec4(night + day + atmosphere, 1.);
    ${output}
  }
`;

const ringFragment = /* glsl */`
  ${rings}
  void main() {
    float r = length(p);
    float shadow = step(dot(p, sun), 0.) * (1. - smoothstep(.96, 1.04, length(cross(p, sun))));
    vec3 ice = mix(vec3(.28,.37,.48), vec3(.86,.71,.46), smoothstep(1.18, 1.7, r));
    vec3 color = ice * (.78 + .12 * sin(r * 41.) + .09 * sin(r * 94.));
    gl_FragColor = vec4(mix(color, vec3(.009,.018,.036), shadow), density(r));
    ${output}
  }
`;

export function createSanctuarySky(scene: THREE.Scene, planetCenter: THREE.Vector3) {
  let seed = 9182;
  const random = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const lattice = makeNoise(random);
  const tint = new THREE.Vector3(1, 1, 1);
  const spin = new THREE.Vector2(1, 0);
  const sky = new THREE.Group();
  sky.name = 'galactic-sky';
  sky.rotation.set(.16, 0, .67, 'YXZ');
  const backdrop = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), new THREE.ShaderMaterial({
    uniforms: { lattice: { value: lattice }, tint: { value: tint } },
    vertexShader: skyVertex,
    fragmentShader: galaxyFragment,
    side: THREE.BackSide,
    depthWrite: false,
  }));
  backdrop.frustumCulled = false;
  backdrop.renderOrder = 10;
  const stars = makeStars(random);
  sky.add(backdrop, stars);

  const planet = new THREE.Group();
  planet.name = 'ringed-planet';
  planet.position.copy(planetCenter);
  planet.scale.setScalar(22);
  planet.rotation.set(-.13, Math.atan2(-planetCenter.x, -planetCenter.z), .37, 'YXZ');
  const globe = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 40), new THREE.ShaderMaterial({
    uniforms: { lattice: { value: lattice }, spin: { value: spin } },
    vertexShader: planetVertex,
    fragmentShader: planetFragment,
  }));
  const disc = new THREE.Mesh(new THREE.RingGeometry(1.16, 2.09, 128).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
    vertexShader: planetVertex,
    fragmentShader: ringFragment,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    transparent: true,
    depthWrite: false,
  }));
  disc.renderOrder = -10;
  planet.add(globe, disc);
  // The telescope uses layer 1 to see beyond the tube and the window frames.
  sky.traverse(object => object.layers.enable(1));
  planet.traverse(object => object.layers.enable(1));
  scene.add(sky, planet);

  const colours = {
    night: { tint: new THREE.Vector3(1, 1, 1), intensity: 1 },
    hearth: { tint: new THREE.Vector3(.94, .69, .58), intensity: .72 },
    cosmos: { tint: new THREE.Vector3(1.06, 1.28, 1.54), intensity: 1.25 },
  };
  const intensity = stars.material.uniforms.intensity;

  return {
    setAmbience(preset: AmbiencePreset, alpha = 1) {
      tint.lerp(colours[preset].tint, alpha);
      intensity.value = THREE.MathUtils.lerp(intensity.value, colours[preset].intensity, alpha);
    },
    update(time: number) {
      sky.rotation.y = time * .0015;
      spin.set(Math.cos(time * .012), Math.sin(time * .012));
    },
    // Mesh geometry and materials are owned by the sanctuary scene.
    dispose() { lattice.dispose(); },
  };
}

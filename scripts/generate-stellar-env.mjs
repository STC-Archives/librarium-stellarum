#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENV_DIR = resolve(ROOT, 'public/assets/env');

function floatToRgbe(r, g, b) {
  const maxVal = Math.max(r, g, b);
  if (maxVal < 1e-32) return [0, 0, 0, 0];
  let exponent = Math.floor(Math.log2(maxVal)) + 1;
  const scale = (256 / Math.pow(2, exponent));
  const rgbe = [
    Math.min(255, Math.max(0, Math.floor(r * scale))),
    Math.min(255, Math.max(0, Math.floor(g * scale))),
    Math.min(255, Math.max(0, Math.floor(b * scale))),
    Math.min(255, Math.max(0, exponent + 128)),
  ];
  return rgbe;
}

function generateStellarHdr(width, height, warm) {
  const header = `#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`;
  const headerBytes = Buffer.from(header, 'ascii');
  const pixels = Buffer.alloc(width * height * 4);
  let offset = 0;

  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    const phi = v * Math.PI; // 0 = zenith, pi = nadir
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);

    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const theta = u * Math.PI * 2;
      const dx = sinPhi * Math.cos(theta);
      const dy = cosPhi;
      const dz = sinPhi * Math.sin(theta);

      // Base dome gradient: deep starlight ceiling fading into rich architectural floor bounce
      // so slab undersides and brass surfaces never crush to black.
      const skyWeight = Math.max(0, dy);
      const floorWeight = Math.max(0, -dy);
      const horizonBand = Math.exp(-Math.pow(dy / 0.32, 2));
      let r = warm
        ? 0.14 + skyWeight * 0.24 + floorWeight * 0.18 + horizonBand * 0.12
        : 0.08 + skyWeight * 0.16 + floorWeight * 0.14 + horizonBand * 0.08;
      let g = warm
        ? 0.12 + skyWeight * 0.19 + floorWeight * 0.14 + horizonBand * 0.09
        : 0.12 + skyWeight * 0.24 + floorWeight * 0.16 + horizonBand * 0.12;
      let b = warm
        ? 0.10 + skyWeight * 0.14 + floorWeight * 0.10 + horizonBand * 0.06
        : 0.17 + skyWeight * 0.34 + floorWeight * 0.20 + horizonBand * 0.16;

      // Overhead oculus light ring (crisp specular highlight on brass & brushed metal).
      const oculus = Math.exp(-Math.pow((dy - 0.86) / 0.09, 2));
      const oculusBoost = warm ? [3.2, 2.4, 1.5] : [2.0, 2.9, 3.4];
      r += oculus * oculusBoost[0];
      g += oculus * oculusBoost[1];
      b += oculus * oculusBoost[2];

      // Equatorial gallery rim lights (architectural cove strips around the rotunda).
      const horizon = Math.exp(-Math.pow((dy - 0.04) / 0.09, 2));
      const ribMod = 0.45 + 0.55 * Math.cos(theta * 12);
      const rimColor = warm ? [1.65, 1.05, 0.48] : [0.55, 1.15, 1.25];
      r += horizon * ribMod * rimColor[0];
      g += horizon * ribMod * rimColor[1];
      b += horizon * ribMod * rimColor[2];

      // Warm architectural lower cove bounce band (gives brass handrails & soffits golden depth).
      const lowerCove = Math.exp(-Math.pow((dy + 0.26) / 0.16, 2));
      const lowerColor = warm ? [0.95, 0.62, 0.30] : [0.55, 0.44, 0.28];
      r += lowerCove * lowerColor[0];
      g += lowerCove * lowerColor[1];
      b += lowerCove * lowerColor[2];

      // Key studio directional specular lobe for sharp metallic catchlights.
      const keyDot = Math.max(0, dx * 0.36 + dy * 0.72 + dz * 0.59);
      const keyLobe = Math.pow(keyDot, 28) * 6.4;
      r += keyLobe * (warm ? 1.2 : 0.9);
      g += keyLobe * (warm ? 0.96 : 1.02);
      b += keyLobe * (warm ? 0.64 : 1.16);

      // Warm fill accent opposite the key for rich gold/brass reflections.
      const fillDot = Math.max(0, dx * -0.74 + dy * 0.38 + dz * 0.54);
      const fillLobe = Math.pow(fillDot, 14) * 3.0;
      r += fillLobe * 1.22;
      g += fillLobe * 0.86;
      b += fillLobe * 0.48;
      const [re, ge, be, exp] = floatToRgbe(r, g, b);
      pixels[offset++] = re;
      pixels[offset++] = ge;
      pixels[offset++] = be;
      pixels[offset++] = exp;
    }
  }
  return Buffer.concat([headerBytes, pixels]);
}

await mkdir(ENV_DIR, { recursive: true });
await writeFile(resolve(ENV_DIR, 'stellar-night.hdr'), generateStellarHdr(512, 256, false));
await writeFile(resolve(ENV_DIR, 'stellar-warm.hdr'), generateStellarHdr(512, 256, true));
console.log('Generated stellar-night.hdr and stellar-warm.hdr in public/assets/env/');

import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  build: {
    rolldownOptions: {
      input: {
        archive: fileURLToPath(new URL('./index.html', import.meta.url)),
        admin: fileURLToPath(new URL('./admin.html', import.meta.url)),
      },
      output: {
        codeSplitting: {
          groups: [
            { name: 'vendor-pdfjs', test: /pdfjs-dist/, priority: 50, minSize: 0 },
            { name: 'vendor-pdfium', test: /@embedpdf[\\/]pdfium/, priority: 45, minSize: 0 },
            { name: 'vendor-three-core', test: /three\.core\.js/, priority: 40, minSize: 0 },
            { name: 'vendor-three-gl', test: /three\.module\.js/, priority: 35, minSize: 0 },
            { name: 'vendor-three-addons', test: /three[\\/]examples/, priority: 30, minSize: 0 },
            { name: 'vendor-postfx', test: /(?:postprocessing|three-mesh-bvh)/, priority: 25, minSize: 0 },
          ],
        },
      },
    },
  },
});

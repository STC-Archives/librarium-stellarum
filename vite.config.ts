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
            { name: 'vite-preload', test: /preload-helper/, priority: 100, minSize: 0 },
            { name: 'vendor-pdfjs', test: /node_modules[\\/]pdfjs-dist[\\/]/, priority: 50, minSize: 0 },
            { name: 'vendor-pdfium', test: /node_modules[\\/]@embedpdf[\\/]pdfium[\\/]/, priority: 45, minSize: 0 },
            { name: 'vendor-three-core', test: /node_modules[\\/]three[\\/]build[\\/]three\.core\.js/, priority: 40, minSize: 0 },
            { name: 'vendor-three-gl', test: /node_modules[\\/]three[\\/]build[\\/]three\.module\.js/, priority: 35, minSize: 0 },
            { name: 'vendor-three-addons', test: /node_modules[\\/]three[\\/]examples[\\/]/, priority: 30, minSize: 0 },
            { name: 'vendor-postfx', test: /node_modules[\\/](?:postprocessing|three-mesh-bvh)[\\/]/, priority: 25, minSize: 0 },
          ],
        },
      },
    },
  },
});

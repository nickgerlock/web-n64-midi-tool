import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [svelte()],
  // Relative URLs, so the site works from any folder (GitHub Pages serves it from /web-n64-midi-tool/).
  base: './',
  // The worker is an ES module: the Emscripten build uses import.meta.url to find its .wasm.
  worker: { format: 'es' },
  build: {
    outDir: '../_site',
    emptyOutDir: true,
  },
  server: {
    port: 8064,
    // The ini is read from the N64MidiTool submodule, outside this folder.
    fs: { allow: ['..'] },
  },
});

import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// EveryLVS is a zero-backend, single-file app. The production build inlines
// every script, stylesheet and dependency into dist/index.html so it can run
// offline from file:// or any static host.
export default defineConfig({
  base: './',
  plugins: [viteSingleFile()],
  build: {
    target: 'es2022',
    cssCodeSplit: false,
    assetsInlineLimit: 100000000,
    chunkSizeWarningLimit: 2000,
  },
  server: {
    host: '127.0.0.1',
  },
  preview: {
    host: '127.0.0.1',
  },
});

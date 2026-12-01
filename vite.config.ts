import { defineConfig } from 'vite';

// GitHub Pages serves the site from https://<user>.github.io/ReadAloud/
export default defineConfig({
  base: process.env.BASE_PATH ?? '/ReadAloud/',
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  test: { environment: 'node' },
} as any);

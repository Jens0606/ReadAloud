import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// GitHub Pages serves the site from https://<user>.github.io/ReadAloud/.
// `vite build --mode app` builds the Android app instead (served at / inside
// the app, no service worker, voice files downloaded from the website).
export default defineConfig(({ mode }) => {
  const app = mode === 'app';
  const base = app ? '/' : (process.env.BASE_PATH ?? '/ReadAloud/');
  return {
  base,
  build: { target: 'es2022', chunkSizeWarningLimit: 1500, outDir: app ? 'dist-app' : 'dist' },
  define: {
    'import.meta.env.VITE_VOICES_BASE': JSON.stringify(app ? 'https://jens0606.github.io/ReadAloud/voices/' : ''),
    // Shown in the settings so it is easy to tell which version is running.
    'import.meta.env.VITE_BUILD': JSON.stringify(
      (process.env.GITHUB_RUN_NUMBER ? `1.0.${process.env.GITHUB_RUN_NUMBER}` : 'dev') +
        ` · ${new Date().toISOString().slice(0, 10)}` +
        (process.env.GITHUB_SHA ? ` · ${process.env.GITHUB_SHA.slice(0, 7)}` : ''),
    ),
  },
  // Workers load parts of the voice engine on demand.
  worker: { format: 'es' },
  plugins: app ? [] : [
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      injectRegister: false,
      manifest: {
        name: 'ReadAloud',
        short_name: 'ReadAloud',
        description: 'Audiobook-style PDF reader. Everything stays on your device.',
        start_url: base,
        scope: base,
        display: 'standalone',
        orientation: 'any',
        background_color: '#f7f7f5',
        theme_color: '#1f4e79',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      injectManifest: {
        globPatterns: ['**/*.{js,mjs,css,html,svg,png,webmanifest,woff2}'],
        globIgnores: ['voices/**', 'tts/**', 'ocr/**', 'pdfjs/**'],
        maximumFileSizeToCacheInBytes: 6_000_000,
      },
    }),
  ],
  test: { environment: 'node' },
  } as any;
});

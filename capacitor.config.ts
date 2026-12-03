import type { CapacitorConfig } from '@capacitor/cli';

// The Android app wraps the same web app (built into dist-app/).
const config: CapacitorConfig = {
  appId: 'io.github.jens0606.readaloud',
  appName: 'ReadAloud',
  webDir: 'dist-app',
  android: {
    // Large PDFs and voice files are handled in the WebView.
    allowMixedContent: false,
  },
};

export default config;

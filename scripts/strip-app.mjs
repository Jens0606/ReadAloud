// The Android app downloads voice models from the website when needed, so
// they are not packed into the app.
import { rmSync } from 'node:fs';
rmSync('dist-app/voices', { recursive: true, force: true });
console.log('dist-app ready (voices excluded)');

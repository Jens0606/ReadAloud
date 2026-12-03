import { Capacitor } from '@capacitor/core';

/** True inside the installed Android app (as opposed to the website). */
export const isApp = Capacitor.isNativePlatform();

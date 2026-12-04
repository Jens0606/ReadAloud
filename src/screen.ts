// The tablet's own bars (clock, battery, navigation) and full-screen reading.
import { SystemBars, SystemBarsStyle } from '@capacitor/core';
import { isApp } from './platform';

/** Makes the clock and battery icons readable on the chosen background (null: follow the tablet). */
export function setBarStyle(dark: boolean | null) {
  if (!isApp) return;
  const style = dark === null ? SystemBarsStyle.Default : dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light;
  SystemBars.setStyle({ style }).catch(() => {});
}

/** Hides the tablet's bars (app) or the browser's bars (website). */
export async function enterFullScreen(): Promise<void> {
  try {
    if (isApp) await SystemBars.hide();
    else if (!document.fullscreenElement) await document.documentElement.requestFullscreen?.({ navigationUI: 'hide' });
  } catch {
    /* not allowed here: the app's own bars are still hidden */
  }
}

export async function leaveFullScreen(): Promise<void> {
  try {
    if (isApp) await SystemBars.show();
    else if (document.fullscreenElement) await document.exitFullscreen();
  } catch {
    /* nothing to undo */
  }
}

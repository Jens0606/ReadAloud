import { describe, expect, it } from 'vitest';
import { runningDetail } from '../src/tts/preparer';
import type { NativeStatus } from '../src/tts/native-plugin';

const base = { rtf: 100 / 60, threads: 6, busy: 88, effort: 'fast', engines: 2 } as unknown as NativeStatus;

describe('the grey line on a card', () => {
  it('gives the speed of all engines together', () => {
    expect(runningDetail(base)).toContain('speed 1.2× (an hour of audio takes about 50 min)');
    expect(runningDetail({ ...base, engines: 1 })).toContain('speed 0.6×');
  });
  it('says first what holds the tablet back', () => {
    expect(runningDetail({ ...base, powerSave: true, charging: false })).toMatch(/^⚠ Power saving is on.*plug in the charger/);
    expect(runningDetail({ ...base, powerSave: false, charging: true })).toMatch(/^speed/);
  });
});

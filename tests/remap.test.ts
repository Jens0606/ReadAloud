import { describe, expect, it } from 'vitest';
import { sentenceMap } from '../src/tts/remap';

describe('keeping prepared audio when the text is read again', () => {
  it('matches sentences by what they say, wherever they moved to', () => {
    const was = ['One.', 'Two.', 'Three.', 'Four.'];
    const now = ['Intro.', 'One.', 'Two changed.', 'Three.', 'Four.', 'Extra.'];
    expect(sentenceMap(was, now)).toEqual([-1, 0, -1, 2, 3, -1]);
  });
  it('matches repeated sentences in order, each old one once', () => {
    const was = ['Yes.', 'No.', 'Yes.'];
    const now = ['Yes.', 'No.', 'Yes.', 'Yes.'];
    expect(sentenceMap(was, now)).toEqual([0, 1, 2, -1]);
  });
  it('ignores differences in spacing only', () => {
    expect(sentenceMap(['A  b\n c.'], ['A b c.'])).toEqual([0]);
  });
});

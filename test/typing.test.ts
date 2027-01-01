import { describe, expect, it } from 'vitest';
import { typing, WAITING_WORDS } from '../src/ui/typing.ts';
import type { Frame } from '../src/ui/typing.ts';

// The same "random" numbers every time.
function seeded(seed: number) {
  let x = seed;
  return () => (x = (x * 16807) % 2147483647) / 2147483647;
}

function take(language: 'en' | 'nl' | 'pl', words: number, seed = 1): { frames: Frame[]; words: string[] } {
  const frames: Frame[] = [];
  const seen: string[] = [];

  for (const frame of typing(language, seeded(seed))) {
    frames.push(frame);

    if (frame.text.endsWith('...')) {
      seen.push(frame.text.slice(0, -3));
    } else if (frame.text === '' && seen.length === words) {
      break;
    }
  }

  return { frames, words: seen };
}

describe.each(['en', 'nl', 'pl'] as const)('the waiting text in %s', (language) => {
  const all = WAITING_WORDS[language];

  it('starts with the plain word, and uses every word before one comes back', () => {
    for (let seed = 1; seed < 30; seed++) {
      const { words } = take(language, 3 * all.length, seed);
      expect(words[0]).toBe(all[0]);
      for (let i = 0; i < words.length; i += all.length) {
        expect([...words.slice(i, i + all.length)].sort()).toEqual([...all].sort());
      }
      expect(words.every((word, i) => word !== words[i + 1])).toBe(true);
    }
  });

  it('shows another order every time', () => {
    const orders = new Set(Array.from({ length: 20 }, (_, seed) => take(language, all.length, seed + 1).words.join()));
    expect(orders.size).toBeGreaterThan(5);
  });

  it('shows at least two words while an average line is written', () => {
    for (let seed = 1; seed < 30; seed++) {
      const { frames, words } = take(language, 1, seed);
      const second = take(language, 2, seed);
      const typed = second.frames.slice(frames.length).findIndex(({ text }) => text === second.words[1]);
      const ms = [...frames, ...second.frames.slice(frames.length, frames.length + typed + 1)].reduce((sum, frame) => sum + frame.ms, 0);
      expect(words).toHaveLength(1);
      expect(ms).toBeLessThan(5500);
    }
  });
});

it('changes one letter or dot at a time, and erases faster than it types', () => {
  const { frames } = take('pl', 2);
  expect(frames.slice(0, 9).map(({ text }) => text)).toEqual(['P', 'Pi', 'Pis', 'Pisz', 'Pisze', 'Pisze.', 'Pisze..', 'Pisze...', 'Pisze..']);
  frames.slice(1).forEach(({ text }, i) => {
    const before = frames[i].text;
    expect(Math.abs(text.length - before.length)).toBe(1);
    expect(text.startsWith(before) || before.startsWith(text)).toBe(true);
  });
  expect(frames[8].ms).toBeLessThan(frames[0].ms);
  expect(frames.every(({ ms }) => ms > 0)).toBe(true);
});

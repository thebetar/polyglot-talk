import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { conversationsIn, CONVERSATIONS, pictureUrl } from '../src/conversations.ts';
import { quickCheck } from '../src/judge.ts';

const unique = (values: string[]) => new Set(values).size === values.length;

describe('the conversations', () => {
  it.each(['en', 'nl', 'pl'] as const)('has ten in %s, in the folder of that language', (language) => {
    expect(conversationsIn(language)).toHaveLength(10);
    expect(readdirSync(new URL(`../src/conversations/${language}`, import.meta.url))).toHaveLength(10);
    expect(conversationsIn(language).filter((c) => c.picture)).toHaveLength(2);
  });

  it('uses every id and every title once', () => {
    expect(unique(CONVERSATIONS.map((c) => c.id))).toBe(true);
    expect(unique(CONVERSATIONS.map((c) => c.title.toLowerCase()))).toBe(true);
  });

  it('uses every picture once and has no others', () => {
    const used = CONVERSATIONS.flatMap((c) => c.picture?.file ?? []);
    expect(readdirSync(new URL('../src/pictures', import.meta.url)).sort()).toEqual(used.sort());
  });
});

describe.each(CONVERSATIONS.map((c) => [c.id, c] as const))('%s', (_id, c) => {
  it('is complete', () => {
    expect(c.id.startsWith(`${c.language}-`)).toBe(true);
    expect(c.turns.length).toBeGreaterThanOrEqual(5);
    expect(c.turns.length).toBeLessThanOrEqual(7);

    for (const text of [c.title, c.description, c.scene]) {
      expect(text.trim()).toBeTruthy();
    }

    for (const turn of c.turns) {
      for (const text of [turn.say, turn.goal, turn.example]) {
        expect(text.trim()).toBeTruthy();
      }

      // English lines need no English translation.
      expect(Boolean(turn.translation?.trim())).toBe(c.language !== 'en');
    }
  });

  it('has one or two wrong replies for the eval', () => {
    const wrong = c.turns.filter((t) => t.wrong?.trim());
    expect(wrong.length).toBeGreaterThanOrEqual(1);
    expect(wrong.length).toBeLessThanOrEqual(2);
  });

  it('never gives the line itself as the example', () => {
    for (const turn of c.turns) {
      expect(quickCheck(turn.say, turn.example)).toBeNull();
    }
  });

  if (c.picture) {
    const picture = c.picture;

    it('has a picture with a description and alt text', () => {
      expect(pictureUrl(picture.file)).toBeTruthy();
      expect(picture.alt.trim()).toBeTruthy();
      expect(picture.description.length).toBeGreaterThan(80);
    });
  }
});

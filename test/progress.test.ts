import { describe, expect, it } from 'vitest';
import { DEFAULT_MODEL } from '../src/ollama.ts';
import { loadProgress, saveProgress } from '../src/progress.ts';

const fresh = { language: 'en', model: DEFAULT_MODEL, done: [] };

describe('progress', () => {
  it('remembers what was saved', () => {
    let saved: string | null = null;
    const storage = { getItem: () => saved, setItem: (_key: string, value: string) => void (saved = value) };
    expect(loadProgress(storage)).toEqual(fresh);
    saveProgress({ language: 'pl', model: 'd1', done: ['pl-cafe'] }, storage);
    expect(loadProgress(storage)).toEqual({ language: 'pl', model: 'd1', done: ['pl-cafe'] });
  });

  it.each(['{broken', 'null', '[]', '{"language":"fr","model":"gone","done":"x"}'])('starts fresh from %j', (text) => {
    expect(loadProgress({ getItem: () => text })).toEqual(fresh);
  });

  it('works when storage is blocked', () => {
    const blocked = () => {
      throw new Error('blocked');
    };
    expect(loadProgress({ getItem: blocked })).toEqual(fresh);
    expect(() => saveProgress(loadProgress({ getItem: blocked }), { setItem: blocked })).not.toThrow();
  });
});

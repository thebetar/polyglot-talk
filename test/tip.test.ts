import { describe, expect, it } from 'vitest';
import { suggest } from '../src/tip.ts';

const GOOD = { repairs: 1, same: 1, grammar: 0 };
const HALF = { repairs: 1, same: 1, grammar: 1 };
const DIFFERENT = { repairs: 0, same: 1, grammar: 0 };

// Both models: what the writer suggests, and what the judge thinks of it.
function fakeModels(...tries: [text: string, answers: Record<string, number>][]) {
  let written = 0;
  let judged = 0;
  const fetch = (async (url: string, init: RequestInit) => {
    if (url.endsWith('/api/chat')) {
      return new Response(JSON.stringify({ message: { content: tries[written++][0] } }));
    }
    judged++;
    const { questions } = JSON.parse(String(init.body));
    const answers = Object.keys(questions).map((key) => [key, { type: 'noul', noul: tries[written - 1][1][key] }]);
    return new Response(JSON.stringify({ answers: Object.fromEntries(answers) }));
  }) as typeof globalThis.fetch;
  return { counts: () => ({ written, judged }), tip: (reply: string, mistake = false) => suggest('nl', 'Wat zoekt u?', reply, mistake, { fetch }) };
}

describe('a suggestion', () => {
  it('is shown when it repairs a mistake, also one that the judge did not see before', async () => {
    const { counts, tip } = fakeModels(['Ik zoek een blauwe broek.', GOOD]);
    expect(await tip('Ik zoek een blauw broek.')).toBe('Ik zoek een blauwe broek.');
    expect(counts()).toEqual({ written: 1, judged: 2 });
  });

  it('gets a second try when it repairs only half', async () => {
    const { tip } = fakeModels(['Gisteren heb ik gegaan.', HALF], ['Gisteren ben ik gegaan.', GOOD]);
    expect(await tip('Gisteren ik heb gegaan.')).toBe('Gisteren ben ik gegaan.');
  });

  it('is not shown when it stays wrong', async () => {
    const { counts, tip } = fakeModels(['Gisteren heb ik gegaan.', HALF], ['Gisteren heb gegaan ik.', HALF]);
    expect(await tip('Gisteren ik heb gegaan.', true)).toBeNull();
    expect(counts().written).toBe(2);
  });

  it('is not shown when it only says it differently', async () => {
    const { counts, tip } = fakeModels(['Heeft u oliebollen?', DIFFERENT]);
    expect(await tip('Hallo heeft u oliebollen?')).toBeNull();
    expect(counts().written).toBe(1);
  });

  it('is not needed when only capitals and punctuation differ, unless there surely is a mistake', async () => {
    const { counts, tip } = fakeModels(['Nee, dank u.', GOOD]);
    expect(await tip('nee dank u')).toBeNull();
    expect(counts()).toEqual({ written: 1, judged: 0 });
    expect(await fakeModels(['Ik werken daar.', GOOD], ['Ik werk daar.', GOOD]).tip('ik werken daar', true)).toBe('Ik werk daar.');
  });

  it.each([
    ['Vier graag', 'Ik wil er vier graag'],
    ['Vier graag', 'Ik wil graag vier.'],
    ['Die blauwe graag', 'Ik wil graag die blauwe.'],
  ])('is not shown when it only makes a whole sentence of a short answer: %j', async (reply, text) => {
    for (const mistake of [false, true]) {
      const { counts, tip } = fakeModels([text, GOOD]);
      expect(await tip(reply, mistake)).toBeNull();
      expect(counts()).toEqual({ written: 1, judged: 0 });
    }
  });

  it.each([
    ['Ik fiets huren', 'Ik wil een fiets huren'],
    ['Twee brood graag', 'Ik wil graag twee broden'], // also repairs a word
    ['Woon in Utrecht', 'Ik woon in Utrecht'], // had a verb, but no "ik"
    ['Morgen ik ga naar het strand', 'Morgen ga ik naar het strand'],
  ])('is shown when words were really missing or wrong: %j', async (reply, text) => {
    expect(await fakeModels([text, GOOD]).tip(reply, true)).toBe(text);
  });

  it('is not looked for when there is only one word', async () => {
    const { counts, tip } = fakeModels();
    expect(await tip('Pinnen!')).toBeNull();
    expect(counts().written).toBe(0);
  });

  it.each(['', 'Ik zoek **een** broek.', 'Ik zoek een blauwe broek.\nUitleg: het is de broek, dus het is blauwe.'])('is not shown when it is no plain line: %j', async (text) => {
    expect(await fakeModels([text, GOOD], [text, GOOD]).tip('Ik zoek een blauw broek.', true)).toBeNull();
  });
});

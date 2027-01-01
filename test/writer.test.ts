import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CONVERSATIONS, INSTRUCTIONS } from '../src/conversations.ts';
import type { Conversation, Said } from '../src/types.ts';
import { lineProblem, parseInstructions, translateLine, Writer, writeExample } from '../src/writer.ts';

const instructions = parseInstructions(readFileSync(new URL('../src/writer/instructions.md', import.meta.url), 'utf8'));
const cafe = CONVERSATIONS.find((c) => c.id === 'pl-w-kawiarni')!;
const [ORDER, WHERE, PAY] = instructions.briefs.get('pl-w-kawiarni')!.doneWhen;
const scene = CONVERSATIONS.find((c) => c.id === 'nl-wat-zie-je')!;

const said = (...texts: string[]): Said[] => texts.map((text, i) => ({ who: i % 2 ? 'learner' : 'they', text }));
const history = said('Dzień dobry! Co podać?', 'Poproszę kawę.');

// A writer model that gives these lines, and keeps what it was asked.
function fakeModel(...lines: (string | number)[]) {
  const asked: { model: string; messages: { role: string; content: string }[]; options: Record<string, number>; think: boolean }[] = [];
  const fetch = (async (_url: string, init: RequestInit) => {
    asked.push(JSON.parse(String(init.body)));
    const line = lines.shift();
    return typeof line === 'number'
      ? new Response(JSON.stringify({ error: 'broken' }), { status: line })
      : new Response(JSON.stringify({ message: { role: 'assistant', content: line ?? '' } }));
  }) as typeof globalThis.fetch;
  return { asked, fetch };
}

const writer = (conversation: Conversation, fetch: typeof globalThis.fetch) => new Writer(conversation, instructions, { fetch });

describe('the instructions file', () => {
  it.each(CONVERSATIONS.map((c) => [c.id, c] as const))('has a complete brief for %s', (id, c) => {
    const brief = INSTRUCTIONS.briefs.get(id);
    expect(brief, 'no brief').toBeDefined();
    expect(brief!.text).toMatch(/^You: \S/m);
    expect(brief!.text.match(/^Ask: (.*)$/m)![1].split('|').length).toBeGreaterThanOrEqual(3);
    expect(brief!.text).not.toContain('Done when');
    expect(brief!.doneWhen.length).toBeGreaterThanOrEqual(2);
    expect(INSTRUCTIONS.languages[c.language]).toBeTruthy();
  });

  it('has no briefs without a conversation', () => {
    expect([...INSTRUCTIONS.briefs.keys()].sort()).toEqual(CONVERSATIONS.map((c) => c.id).sort());
  });

  it('says what is missing when it is broken', () => {
    expect(() => parseInstructions('## Rules\n\nx')).toThrow(/no part "Picture"/);
    const brief = (items: string) => `## Conversation: en-x\n\nAsk: What? | Where?\nDone when: ${items}`;
    expect(() => parseInstructions(brief('ordered something'))).toThrow(/en-x: "ordered something" needs the number/);
    expect(() => parseInstructions(brief('ordered something (3)'))).toThrow(/needs the number/);
  });

  it('links each item of "Done when" to its question', () => {
    const { doneWhen, questions } = instructions.briefs.get('pl-w-kawiarni')!;
    expect(doneWhen).toEqual(['ordered something', 'said if they stay here or take it away', 'chosen a way to pay, such as by card or in cash']);
    expect(doneWhen.map((item) => questions.get(item))).toEqual(['Co podać?', 'Na miejscu czy na wynos?', 'Płatność kartą czy gotówką?']);
  });
});

describe('Writer', () => {
  it('sends the rules, one language and one brief, and keeps "Done when" to itself', async () => {
    const { asked, fetch } = fakeModel('Jasne. Na miejscu czy na wynos?');
    expect(await writer(cafe, fetch).next(history, [WHERE, PAY])).toBe('Jasne. Na miejscu czy na wynos?');
    const [{ messages, options, think, model }] = asked;
    const system = messages[0].content;
    expect(system).toContain('The learner practises Polish with you');
    expect(system).not.toMatch(/\{\{|Done when|Language: |Conversation: |In the picture/);
    expect(system).toContain('You: a barista in a café.');
    expect(system).not.toContain('Kees');
    expect(messages.slice(1)).toEqual([
      { role: 'user', content: '(The conversation starts.)' },
      { role: 'assistant', content: 'Dzień dobry! Co podać?' },
      {
        role: 'user',
        content: `Poproszę kawę.\n\n(The learner has already ${ORDER}: do not ask that. OPEN: the learner has not yet ${WHERE}; ${PAY}. React to the learner or answer their question first.)`,
      },
    ]);
    expect({ model, think, ...options }).toEqual({ model: 'gemma4:e4b', think: false, temperature: 0.3, num_predict: 80, num_ctx: 4096, num_gpu: 0 });
  });

  it('adds what the picture shows', async () => {
    const { asked, fetch } = fakeModel('Ja. Wat doet de vrouw?');
    await writer(scene, fetch).next(said('Wat zie je?', 'Een boot.'), ['x']);
    expect(asked[0].messages[0].content).toContain(`In the picture: ${scene.picture!.description}`);
    expect(asked[0].messages[0].content).toContain('You both see the picture.');
  });

  it('asks for something else after a skipped line', async () => {
    const { asked, fetch } = fakeModel('Mała czy duża?');
    await writer(cafe, fetch).next([{ who: 'they', text: 'Co podać?' }], ['x']);
    expect(asked[0].messages.at(-1)!.content).toMatch(/^\(The learner skips this question\. Ask the next one\.\)\n\n\(.*OPEN: /);
  });

  it('asks for what is open from the third good reply on, also when it was asked before', async () => {
    const { asked, fetch } = fakeModel('Kartą?', 'Kartą?', 'Kartą?');
    const talk = said('Co podać?', 'Kawę.', 'Mała czy duża?', 'Duża.', 'Kartą czy gotówką?', 'Ile to kosztuje?');
    const open = [ORDER, WHERE, PAY];
    await writer(cafe, fetch).next(talk.slice(0, 4), open);
    await writer(cafe, fetch).next(talk, open);
    // Not right after a skip.
    await writer(cafe, fetch).next([...talk, { who: 'they', text: 'Płatność kartą?' }], open);
    const notes = asked.map(({ messages }) => messages.at(-1)!.content.split('\n\n').at(-1));
    const all = `(OPEN: the learner has not yet ${ORDER}; ${WHERE}; ${PAY}. React to the learner or answer their question first.)`;
    expect(notes).toEqual([
      all,
      '(React to the learner or answer their question first. Then ask only this: "Co podać?")',
      all,
    ]);
  });

  it('asks for the last open item after two good replies', async () => {
    const { asked, fetch } = fakeModel('Kartą?', 'Kartą?');
    await writer(cafe, fetch).next(said('Co podać?', 'Kawę na wynos.'), [PAY]);
    await writer(cafe, fetch).next(said('Co podać?', 'Kawę na wynos.', 'Mała czy duża?', 'Duża.'), [PAY]);
    const given = asked.map(({ messages }) => messages.at(-1)!.content.includes('"Płatność kartą czy gotówką?"'));
    expect(given).toEqual([false, true]);
  });

  it('closes without a question', async () => {
    const { asked, fetch } = fakeModel('Dziękuję! Coś jeszcze?', 'Dziękuję, miłego dnia!');
    expect(await writer(cafe, fetch).close(history)).toBe('Dziękuję, miłego dnia!');
    expect(asked[0].messages.at(-1)!.content).toBe('Poproszę kawę.\n\n(CLOSE)');
  });

  it.each([['', 'an empty line'], ['Dzień dobry! Co podać?', 'a repeated line'], [500, 'an error']])('tries once more after %j (%s)', async (bad, _what) => {
    const { asked, fetch } = fakeModel(bad, 'Na miejscu czy na wynos?');
    expect(await writer(cafe, fetch).next(history, ['x'])).toBe('Na miejscu czy na wynos?');
    expect(asked).toHaveLength(2);
  });

  it('gives up after the second try', async () => {
    const { asked, fetch } = fakeModel('', '', 'Too late');
    await expect(writer(cafe, fetch).next(history, ['x'])).rejects.toMatchObject({ kind: 'bad-line' });
    expect(asked).toHaveLength(2);
  });

  it('rather shows a line with "pani" than none', async () => {
    const { fetch } = fakeModel('Czy pani płaci kartą?', 'Jak pani płaci?');
    expect(await writer(cafe, fetch).next(history, ['x'])).toBe('Jak pani płaci?');
  });

  it('rather repeats an earlier question than get stuck, and varies more on the second try', async () => {
    const talk = said('Mała czy duża?', 'Ile to kosztuje?', 'Dwanaście złotych. Kartą?', 'A co jest słodkiego?');
    const { asked, fetch } = fakeModel('Mała czy duża?', 'Mała czy duża?');
    expect(await writer(cafe, fetch).next(talk, ['x'])).toBe('Mała czy duża?');
    expect(asked.map(({ options }) => options.temperature)).toEqual([0.3, 0.7]);
  });

  it('stops when the learner leaves, without another try', async () => {
    const controller = new AbortController();
    let calls = 0;
    const fetch = ((_url: string, init: RequestInit) => {
      calls++;
      return new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)));
    }) as typeof globalThis.fetch;
    const pending = new Writer(cafe, instructions, { fetch, signal: controller.signal }).next(history, ['x']);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toBe(1);
  });
});

describe('lineProblem', () => {
  const check = (text: string, close = false) => lineProblem(text, { language: 'pl', earlier: ['Na wynos?', 'Co podać?'], close });

  it.each(['Jasne. Kartą czy gotówką?', 'To będzie 12 zł. Kartą?', 'O, fajnie! Rozumiem. A co jeszcze lubisz?'])('accepts %j', (text) => {
    expect(check(text)).toBeNull();
  });

  it.each([
    ['', 'hard'],
    ['co podać', 'hard'],
    ['Raz. Dwa. Trzy. Cztery?', 'hard'],
    ['**Jasne!** Co podać dziś?', 'hard'],
    ['Barista: Jasne. Kartą?', 'hard'],
    ['Jasne. Kartą? (OPEN)', 'hard'],
    ['Na wynos?', 'soft'],
    ['Czy chce pan kawę?', 'soft'],
    ['Co robiłaś wczoraj?', 'soft'],
  ])('rejects %j (%s)', (text, problem) => {
    expect(check(text)).toBe(problem);
  });

  it('only looks for "pan" in Polish, and for questions when closing', () => {
    expect(lineProblem('Is the pan hot?', { language: 'en', earlier: [], close: false })).toBeNull();
    expect(check('Miłego dnia! Coś jeszcze?', true)).toBe('hard');
  });
});

describe('help on request', () => {
  it('translates a line and writes an example answer', async () => {
    const one = fakeModel('"For here or to take away?"');
    expect(await translateLine('pl', 'Na miejscu czy na wynos?', 'Poproszę kawę.', { fetch: one.fetch })).toBe('For here or to take away?');
    expect(one.asked[0].messages[0].content).toContain('Poproszę kawę.');
    const two = fakeModel('Na wynos, proszę.');
    expect(await writeExample(cafe, [...history, { who: 'they', text: 'Na miejscu czy na wynos?' }], { fetch: two.fetch })).toBe('Na wynos, proszę.');
    expect(two.asked[0].messages.at(-1)!.content).toContain('They: Na miejscu czy na wynos?');
    expect(two.asked[0].messages[0].content).toContain('called Robin'); // without a name it writes "[your name]"
  });
});

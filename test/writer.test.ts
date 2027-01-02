import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CONVERSATIONS, INSTRUCTIONS } from '../src/conversations.ts';
import type { Conversation, Said } from '../src/types.ts';
import { correctReply, lineProblem, parseInstructions, translateLine, Writer, writeExample, withoutSameQuestion } from '../src/writer.ts';

const instructions = parseInstructions(readFileSync(new URL('../src/writer/instructions.md', import.meta.url), 'utf8'));
const cafe = CONVERSATIONS.find((c) => c.id === 'pl-w-kawiarni')!;
const [ORDER, WHERE, PAY] = instructions.briefs.get('pl-w-kawiarni')!.doneWhen;
const scene = CONVERSATIONS.find((c) => c.id === 'nl-wat-zie-je')!;

const toDo = (...open: string[]) => ({ open, stalled: 0, waiting: null });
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

// About 900 tokens. Polish takes more tokens for the same text.
const MAX_CHARS = { en: 3600, nl: 3400, pl: 3400 };

describe('the instructions file', () => {
  it.each(CONVERSATIONS.map((c) => [c.id, c] as const))('has a complete brief for %s', (id, c) => {
    const brief = INSTRUCTIONS.briefs.get(id);
    expect(brief, 'no brief').toBeDefined();
    expect(brief!.text).toMatch(/^You: \S/m);
    expect(brief!.text.match(/^Topics: (.*)$/m)![1].split('|').length).toBeGreaterThanOrEqual(3);
    expect(brief!.goodbye).toBeTruthy();
    expect(brief!.text).not.toMatch(/Done when|Goodbye/);
    expect(brief!.doneWhen.length).toBeGreaterThanOrEqual(3); // with two, a talk can end after two replies
    expect(brief!.doneWhen.length).toBeLessThanOrEqual(4);
    expect(INSTRUCTIONS.languages[c.language]).toBeTruthy();
  });

  it('has no briefs without a conversation', () => {
    expect([...INSTRUCTIONS.briefs.keys()].sort()).toEqual(CONVERSATIONS.map((c) => c.id).sort());
  });

  it('has questions that the check of a written line accepts', () => {
    for (const { id, language } of CONVERSATIONS) {
      const { text } = INSTRUCTIONS.briefs.get(id)!;
      const topics = text.match(/^Topics: (.*)$/m)![1].split('|').map((question) => question.replace(/\([^)]*\)\s*$/, '').trim());
      const bad = topics.filter((question) => lineProblem(question, { language, earlier: [], close: false, formal: /^You: .*\bFormal\b/m.test(text) }));
      expect(bad, id).toEqual([]);
    }
  });

  it('has phrases that the check of a written line accepts, 6 to 10 per conversation', () => {
    for (const { id, language } of CONVERSATIONS) {
      const { text } = INSTRUCTIONS.briefs.get(id)!;
      const phrases = text.match(/^Phrases: (.*)$/m)![1].split('|').map((phrase) => phrase.replace(/\([^)]*\)\s*$/, '').trim());
      const bad = phrases.filter((phrase) => lineProblem(phrase, { language, earlier: [], close: false, formal: /^You: .*\bFormal\b/m.test(text) }));
      expect(bad, id).toEqual([]);
      expect(phrases.length, id).toBeGreaterThanOrEqual(6);
      expect(phrases.length, id).toBeLessThanOrEqual(10);
      expect(new Set(phrases).size, id).toBe(phrases.length);
    }
  });

  // A longer one takes longer to read, and leaves less room for the talk.
  it('stays short: what the writer gets for one conversation', async () => {
    for (const conversation of CONVERSATIONS) {
      const { asked, fetch } = fakeModel('');
      await new Writer(conversation, INSTRUCTIONS, { fetch }).warmUp().catch(() => {});
      expect(asked[0].messages[0].content.length, conversation.id).toBeLessThan(MAX_CHARS[conversation.language]);
    }
  });

  it('says what is missing when it is broken', () => {
    expect(() => parseInstructions('## Rules\n\nx')).toThrow(/no part "Picture"/);
    const brief = (items: string) => `## Conversation: en-x\n\nTopics: What? | Where? (only for bread)\nPhrases: Sure.\nGoodbye: Bye!\nDone when: ${items}`;
    expect(() => parseInstructions(brief('ordered something'))).toThrow(/en-x: "ordered something" needs the number/);
    expect(() => parseInstructions(brief('ordered something (3)'))).toThrow(/needs the number/);
    expect(() => parseInstructions(brief('ordered something (1)').replace('Goodbye: Bye!\n', ''))).toThrow(/en-x: there is no "Goodbye"/);
    expect(() => parseInstructions(brief('ordered something (1)').replace('Phrases: Sure.\n', ''))).toThrow(/en-x: there are no "Phrases"/);
    expect(() => parseInstructions(brief('ordered something (1)').replace('Bye!', ''))).toThrow(/there is no "Goodbye"/);
  });

  it('links each item of "Done when" to its question', () => {
    const conditional = [...INSTRUCTIONS.briefs.values()].flatMap(({ questions }) => [...questions.values()]).filter((question) => /[()]/.test(question));
    expect(conditional).toEqual([]);
    const { doneWhen, questions } = instructions.briefs.get('pl-w-kawiarni')!;
    expect(doneWhen).toEqual(['ordered something', 'said if they stay here or take it away', 'chosen a way to pay, such as by card or in cash']);
    expect(doneWhen.map((item) => questions.get(item))).toEqual(['Co podać?', 'Na miejscu czy na wynos?', 'Płatność kartą czy gotówką?']);
  });
});

describe('Writer', () => {
  it('sends the rules, one language and one brief, and keeps "Done when" to itself', async () => {
    const { asked, fetch } = fakeModel('Jasne. Na miejscu czy na wynos?');
    expect(await writer(cafe, fetch).next(history, toDo(WHERE, PAY))).toBe('Jasne. Na miejscu czy na wynos?');
    const [{ messages, options, think, model }] = asked;
    const system = messages[0].content;
    expect(system).toContain('a beginner who practises Polish');
    expect(system).not.toMatch(/\{\{|Done when|Language: |Conversation: |In the picture/);
    expect(system).toContain('You: a barista in a café.');
    expect(system).not.toContain('Kees');
    expect(messages.slice(1)).toEqual([
      { role: 'user', content: '(The conversation starts.)' },
      { role: 'assistant', content: 'Dzień dobry! Co podać?' },
      {
        role: 'user',
        content: `Poproszę kawę.\n\n(First respond to what was just said. Still open in this talk, for when it fits: ${WHERE}; ${PAY}. They have already ${ORDER}: do not ask that.)`,
      },
    ]);
    expect({ model, think, ...options }).toEqual({ model: 'gemma4:12b', think: false, temperature: 0.3, num_predict: 80, num_ctx: 4096, num_gpu: 0 });
  });

  it.each([
    ['Sorry to hear that. Would you like a big bed or two small beds?', 'Nice. Would you like a big bed or two small beds?', 'Sorry to hear that.'],
    ['Would you like a big bed?', 'Would you like a big bed?', 'Would you like a big bed?'], // nothing else to say
    ['Good. Would you like breakfast?', 'Would you like a big bed?', 'Good. Would you like breakfast?'],
    ['Good. Breakfast is at seven.', 'Breakfast?', 'Good. Breakfast is at seven.'],
  ])('drops the question it has just asked: %j', (line, before, result) => {
    expect(withoutSameQuestion(line, before)).toBe(result);
  });

  it('says what was wrong before the second try in Polish, and forgets it after', async () => {
    const { asked, fetch } = fakeModel('Czy chce Pani kawę?', 'Może kawa?', 'Jasne.');
    const talker = writer(cafe, fetch);
    const talk = [...said('Co podać?'), { who: 'learner' as const, text: 'Hm.' }];
    expect(await talker.next(talk, toDo(ORDER))).toBe('Może kawa?');
    await talker.next([...talk, { who: 'they', text: 'Może kawa?' }, { who: 'learner', text: 'Tak.' }], toDo(WHERE));
    expect(asked[1].messages.slice(0, -2)).toEqual(asked[0].messages);
    expect(asked[1].messages.at(-1)!.content).toMatch(/^\(Say that again/);
    expect(asked[2].messages.slice(0, asked[0].messages.length)).toEqual(asked[0].messages);
  });

  it('begins every request with exactly the messages of the one before', async () => {
    const { asked, fetch } = fakeModel('ok', 'A tea! Milk?', 'Anything else?', '', 'Here or to go?', 'Bye!');
    const talker = writer(cafe, fetch);
    const talk = said('Co podać?');
    await talker.warmUp();
    const turn = async (direction: Parameters<Writer['next']>[1]) => talk.push({ who: 'they', text: await talker.next(talk, direction) });
    talk.push({ who: 'learner', text: 'Herbatę.' });
    await turn(toDo(ORDER, WHERE));
    talk.push({ who: 'learner', text: 'Dlaczego?' });
    await turn({ open: [WHERE], stalled: 1, waiting: 'question' });
    await turn(toDo(WHERE)); // skipped, and the first try was empty
    talk.push({ who: 'learner', text: 'Na wynos.' });
    await talker.close(talk, 'question');

    const requests = asked.map(({ messages }) => messages);
    expect(requests).toHaveLength(6);
    expect(requests[4]).toEqual(requests[3]); // the second try asks the same
    for (const [i, next] of requests.entries()) {
      const before = requests[i - 1];
      if (before && i !== 4) {
        expect(next.length).toBeGreaterThan(before.length);
        expect(next.slice(0, before.length)).toEqual(before);
      }
    }
  });

  it('adds what the picture shows', async () => {
    const { asked, fetch } = fakeModel('Ja. Wat doet de vrouw?');
    await writer(scene, fetch).next(said('Wat zie je?', 'Een boot.'), toDo('x'));
    expect(asked[0].messages[0].content).toContain(`In the picture: ${scene.picture!.description}`);
    expect(asked[0].messages[0].content).toContain('You both see the picture.');
  });

  it('asks for something else after a skipped line', async () => {
    const { asked, fetch } = fakeModel('Mała czy duża?');
    await writer(cafe, fetch).next([{ who: 'they', text: 'Co podać?' }], toDo('x'));
    expect(asked[0].messages.at(-1)!.content).toMatch(/^\(The learner skips this question\. Ask another one\.\)\n\n\(.*Still open in this talk/);
  });

  it('gives a question only when the talk stalls, and never to someone who waits for an answer', async () => {
    const { asked, fetch } = fakeModel('Kartą?', 'Kartą?', 'Kartą?', 'Kartą?');
    const talk = said('Co podać?', 'Kawę na wynos.', 'Coś słodkiego?', 'dlaczego');
    const open = [PAY];
    for (const [stalled, waiting] of [[1, null], [2, null], [1, 'question'], [5, 'lost']] as const) {
      await writer(cafe, fetch).next(talk, { open, stalled, waiting });
    }
    const notes = asked.map(({ messages }) => messages.at(-1)!.content.split('\n\n').at(-1)!);
    expect(notes.map((note) => note.includes('"Płatność kartą czy gotówką?"'))).toEqual([false, true, false, false]);
    expect(notes.map((note) => note.match(/They ask you|They did not understand/)?.[0])).toEqual([undefined, undefined, 'They ask you', 'They did not understand']);
  });

  it('closes without a question', async () => {
    const { asked, fetch } = fakeModel('O szóstej. Coś jeszcze?', 'O szóstej. Miłego dnia!');
    expect(await writer(cafe, fetch).close(history, 'question')).toBe('O szóstej. Miłego dnia!');
    expect(asked).toHaveLength(2);
  });

  it('still says goodbye when the answer cannot be written', async () => {
    const { fetch } = fakeModel('O szóstej. Coś jeszcze?', 500);
    expect(await writer(cafe, fetch).close(history, 'question')).toBe('Dziękuję, miłego dnia!');
  });

  it('says the goodbye itself when nobody waits for an answer', async () => {
    const { asked, fetch } = fakeModel();
    expect(await writer(cafe, fetch).close(history, null)).toBe('Dziękuję, miłego dnia!');
    expect(asked).toHaveLength(0);
  });

  it('closes with an answer to who waits for one', async () => {
    const { asked, fetch } = fakeModel('O szóstej. Miłego dnia!');
    await writer(cafe, fetch).close(history, 'question');
    expect(asked[0].messages.at(-1)!.content).toMatch(/\(They ask you something\..* Then say exactly this, and nothing more: "Dziękuję, miłego dnia!"\)$/);
  });

  it.each([['', 'an empty line'], ['Dzień dobry! Co podać?', 'a repeated line'], [500, 'an error']])('tries once more after %j (%s)', async (bad, _what) => {
    const { asked, fetch } = fakeModel(bad, 'Na miejscu czy na wynos?');
    expect(await writer(cafe, fetch).next(history, toDo('x'))).toBe('Na miejscu czy na wynos?');
    expect(asked).toHaveLength(2);
  });

  it('gives up after the second try', async () => {
    const { asked, fetch } = fakeModel('', '', 'Too late');
    await expect(writer(cafe, fetch).next(history, toDo('x'))).rejects.toMatchObject({ kind: 'bad-line' });
    expect(asked).toHaveLength(2);
  });

  it('rather shows a line with "pani" than none', async () => {
    const { fetch } = fakeModel('Czy pani płaci kartą?', 'Jak pani płaci?');
    expect(await writer(cafe, fetch).next(history, toDo('x'))).toBe('Jak pani płaci?');
  });

  it('rather repeats an earlier question than get stuck, and varies more on the second try', async () => {
    const talk = said('Mała czy duża?', 'Ile to kosztuje?', 'Dwanaście złotych. Kartą?', 'A co jest słodkiego?');
    const { asked, fetch } = fakeModel('Mała czy duża?', 'Mała czy duża?');
    expect(await writer(cafe, fetch).next(talk, toDo('x'))).toBe('Mała czy duża?');
    expect(asked.map(({ options }) => options.temperature)).toEqual([0.3, 0.7]);
  });

  it('stops when the learner leaves, without another try', async () => {
    const controller = new AbortController();
    let calls = 0;
    const fetch = ((_url: string, init: RequestInit) => {
      calls++;
      return new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)));
    }) as typeof globalThis.fetch;
    const pending = new Writer(cafe, instructions, { fetch, signal: controller.signal }).next(history, toDo('x'));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toBe(1);
  });
});

describe('lineProblem', () => {
  it('wants one question at most', () => {
    const check = (text: string) => lineProblem(text, { language: 'pl', earlier: [], close: false });
    expect(check('Jasne. Może kawa? Kartą czy gotówką?')).toBe('soft');
    expect(check('Jasne. Kartą czy gotówką?')).toBeNull();
  });

  const check = (text: string, close = false) => lineProblem(text, { language: 'pl', earlier: ['Na wynos?', 'Co podać?'], close });

  it.each(['Jasne. Kartą czy gotówką?', 'To będzie 12 zł. Kartą?', 'O, fajnie! Rozumiem. A co jeszcze lubisz?'])('accepts %j', (text) => {
    expect(check(text)).toBeNull();
  });

  it.each([
    ['', 'hard'],
    ['co podać', 'hard'],
    ['Raz. Dwa. Trzy. Cztery?', 'soft'],
    ['Raz. Dwa. Trzy. Cztery. Pięć. Sześć.', 'hard'],
    ['Thank you, Mr. Robin. Let me have a look. One big bed or two small beds?', null],
    ['**Jasne!** Co podać dziś?', 'hard'],
    ['Barista: Jasne. Kartą?', 'hard'],
    ['Jasne. Kartą? (First respond)', 'hard'],
    ['Na wynos?', 'soft'],
    ['Czy chce pan kawę?', 'soft'],
    ['Co robiłaś wczoraj?', 'soft'],
    ['Czy chciałby coś do picia?', 'soft'],
    ['Czy chce herbatę?', 'soft'],
  ])('rejects %j (%s)', (text, problem) => {
    expect(check(text)).toBe(problem);
  });

  it.each([
    ['Może wolisz szarlotkę?', 'soft'],
    ['Podać ci herbatę?', 'soft'],
    ['Płacicie kartą?', 'soft'],
    ['Takie jest życie. Co podać?', null],
    ['Nasz sernik jest świeży. Kartą czy gotówką?', null],
  ])('allows "ty" only in an informal talk: %j', (text, problem) => {
    expect(lineProblem(text, { language: 'pl', earlier: [], close: false, formal: true })).toBe(problem);
    expect(check(text)).toBeNull();
  });

  it('only looks for "pan" in Polish, and for questions when closing', () => {
    expect(lineProblem('Is the pan hot?', { language: 'en', earlier: [], close: false })).toBeNull();
    expect(check('Miłego dnia! Coś jeszcze?', true)).toBe('hard');
  });
});

describe('correctReply', () => {
  it('asks only for the sentence, and says what is known about it', async () => {
    const { asked, fetch } = fakeModel('Beginner: "Ik heb een hond."', 'Gisteren heb ik gegaan.', 'Gisteren ben ik gegaan.');
    const wrong = 'Gisteren ik heb gegaan.';
    expect(await correctReply('nl', 'Heb je een hond?', 'Ik heb een hond.', { mistake: false }, { fetch })).toBe('Ik heb een hond.');
    expect(await correctReply('nl', 'Wat deed je?', wrong, { mistake: true }, { fetch })).toBe('Gisteren heb ik gegaan.');
    expect(await correctReply('nl', 'Wat deed je?', wrong, { mistake: true, rejected: 'Gisteren heb ik gegaan.' }, { fetch })).toBe('Gisteren ben ik gegaan.');
    const systems = asked.map(({ messages }) => messages[0].content);
    expect(systems.map((system) => system.includes('repeat the sentence exactly'))).toEqual([true, false, false]);
    expect(systems.map((system) => system.includes('"Gisteren heb ik gegaan." is not right yet'))).toEqual([false, false, true]);
    expect(asked.map(({ options }) => options.temperature)).toEqual([0, 0, 0.7]);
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

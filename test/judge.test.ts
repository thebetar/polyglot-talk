import { describe, expect, it, vi } from 'vitest';
import { buildProgressRequest, buildRequest, checkCorrection, checkProgress, decide, hasOwnWords, judge, quickCheck, readScores, THRESHOLDS } from '../src/judge.ts';
import type { JudgeInput, Scores } from '../src/judge.ts';

const input: JudgeInput = { language: 'nl', scene: 'A bakery.', say: 'Goedemorgen! Wat mag het zijn?', reply: ' Een brood, graag. ' };
const good: Scores = { fits: 0.9, talk: 0, belongs: 0, lang: 'dutch', name: 0, form: 1.9, grammar: 0 };
const fine = { result: 'good', mistake: false };

const answers = (s: Scores) => ({
  fits: { type: 'noul', noul: s.fits },
  talk: { type: 'noul', noul: s.talk },
  belongs: { type: 'noul', noul: s.belongs },
  lang: { type: 'choice', choice: s.lang, probabilities: {} },
  name: { type: 'noul', noul: s.name },
  form: { type: 'score', score: s.form },
  grammar: { type: 'noul', noul: s.grammar },
});

describe('quickCheck', () => {
  it.each(['', '   ', '...', '?!'])('asks for a reply when nothing was typed: %j', (reply) => {
    expect(quickCheck(input.say, reply)).toEqual({ result: 'retry', reason: 'empty' });
  });

  it.each(['Goedemorgen! Wat mag het zijn?', 'goedemorgen wat mag het zijn', 'Wat mag het zijn?', '  WAT MAG HET ZIJN '])(
    'spots the line typed back: %j',
    (reply) => {
      expect(quickCheck(input.say, reply)).toEqual({ result: 'retry', reason: 'echo' });
    },
  );

  it('ignores how Polish letters are encoded', () => {
    expect(quickCheck('Proszę, dokąd?', 'Proszę, dokąd?'.normalize('NFD'))).toEqual({ result: 'retry', reason: 'echo' });
  });

  it.each(['Goedemorgen!', 'Een brood.', 'Wat mag het zijn? Een brood!', '2'])('leaves real replies to the model: %j', (reply) => {
    expect(quickCheck(input.say, reply)).toBeNull();
  });
});

describe('buildRequest', () => {
  it('sends the scene, the line and the trimmed reply', () => {
    const request = buildRequest(input);
    expect(request.state).toEqual({ scene: 'A bakery.', they_said: input.say, learner_reply: 'Een brood, graag.' });
    expect(Object.entries(request.questions).map(([key, q]) => [key, q.type])).toEqual([
      ['fits', 'noul'],
      ['talk', 'noul'],
      ['belongs', 'noul'],
      ['lang', 'choice'],
      ['name', 'noul'],
      ['form', 'score'],
      ['grammar', 'noul'],
    ]);
    expect(request.questions.form.instructions).toContain('Dutch');
    expect(request.questions.grammar.instructions).toContain('Dutch grammar mistake');
  });

  it('adds the description of a picture and asks whether the reply agrees with it', () => {
    const request = buildRequest({ ...input, picture: 'A red boat.' });
    expect(request.state).toMatchObject({ picture: 'A red boat.' });
    expect(request.questions.fits.instructions).toContain('`picture`');
    expect(buildRequest(input).questions.fits.instructions).not.toContain('`picture`');
  });
});

describe('decide', () => {
  it.each<[string, Partial<Scores>, unknown]>([
    ['good', {}, fine],
    ['good, with a mistake', { grammar: THRESHOLDS.grammar }, { result: 'good', mistake: true }],
    ['not so well formed is fine too', { form: 1 }, fine],
    ['small talk instead of an answer', { fits: 0, talk: 0.5 }, fine],
    ['no answer, but it belongs here', { fits: 0, belongs: 0.5 }, fine],
    ['small talk in another language', { fits: 0, talk: 1, lang: 'english' }, { result: 'retry', reason: 'language' }],
    ['does not fit, whatever its grammar', { fits: 0, grammar: 1 }, { result: 'retry', reason: 'fit' }],
    ['wrong language', { lang: 'english' }, { result: 'retry', reason: 'language' }],
    // The three ways to pass the language check. "Lars" is a good answer to
    // "Na jakie imię zapisać zamówienie?".
    ['the right language', { lang: 'dutch', name: 0 }, fine],
    ['a word that is in no language', { lang: 'neutral', name: 0 }, fine],
    ['a name from another language', { lang: 'polish', name: 0.5 }, fine],
    ['probably not a name', { lang: 'polish', name: 0.49 }, { result: 'retry', reason: 'language' }],
    ['a name must still fit', { lang: 'neutral', name: 0.9, fits: 0.1 }, { result: 'retry', reason: 'fit' }],
    ['a name must still be well formed', { lang: 'neutral', name: 0.9, form: 0.2 }, { result: 'retry', reason: 'form' }],
    ['does not fit', { fits: 0.2 }, { result: 'retry', reason: 'fit' }],
    ['not understandable', { form: 0.3 }, { result: 'retry', reason: 'form' }],
    ['belongs, but maybe only a name from another language', { fits: 0, belongs: 0.9, lang: 'polish', name: 0.6, form: 0.4 }, { result: 'retry', reason: 'form' }],
    ['belongs, but is no answer: the form says nothing', { fits: 0, belongs: 0.9, form: 0.2, grammar: 0.9 }, fine],
    ['wrong language comes first', { lang: 'other', fits: 0, form: 0 }, { result: 'retry', reason: 'language' }],
    ['does not fit comes before form', { fits: 0, form: 0 }, { result: 'retry', reason: 'fit' }],
    ['exactly on the lower limits', { fits: THRESHOLDS.fits, form: THRESHOLDS.form }, fine],
  ])('%s', (_name, change, verdict) => {
    expect(decide({ ...good, ...change }, 'nl')).toEqual(verdict);
  });
});

describe('judge', () => {
  it('asks the model and returns the verdict', async () => {
    const fake = vi.fn(async () => new Response(JSON.stringify({ answers: answers({ ...good, grammar: 0.8 }) })));
    expect(await judge(input, { fetch: fake as typeof fetch })).toEqual({ verdict: { result: 'good', mistake: true }, scores: { ...good, grammar: 0.8 } });
    expect(fake).toHaveBeenCalledOnce();
  });

  it('does not ask the model when plain code can decide', async () => {
    const fake = vi.fn();
    expect(await judge({ ...input, reply: input.say }, { fetch: fake })).toEqual({ verdict: { result: 'retry', reason: 'echo' } });
    expect(fake).not.toHaveBeenCalled();
  });

  it('never turns an incomplete answer into a verdict', () => {
    expect(() => readScores({ fits: { type: 'noul', noul: 1 } })).toThrow(/every question/);
  });
});

describe('a long conversation', () => {
  const line = (i: number, text = 'x'.repeat(80)) => ({ who: i % 2 ? ('learner' as const) : ('they' as const), text: `${i} ${text}` });
  const sent = (history: ReturnType<typeof line>[]) => (buildProgressRequest('A shop.', history, ['paid']).state as Record<string, string>).conversation;

  it('sends only the last lines, whole ones', () => {
    const conversation = sent(Array.from({ length: 40 }, (_, i) => line(i)));
    expect(conversation.length).toBeLessThanOrEqual(600);
    expect(conversation.split('\n').length).toBeGreaterThanOrEqual(5);
    expect(conversation).toMatch(/^(They|Learner): \d+ x/);
    expect(conversation).toContain('Learner: 39 ');
  });

  it('always sends the last reply and the line before it', () => {
    const conversation = sent([line(0), line(1), line(2, 'y'.repeat(400)), line(3, 'z'.repeat(300))]);
    expect(conversation).toMatch(/^They: 2 y+\nLearner: 3 z+$/);
  });
});

it('does not take plain words of another language for a name', async () => {
  const check = async (reply: string) => {
    const fake = (async () => new Response(JSON.stringify({ answers: answers({ ...good, lang: 'polish', name: 0.6 }) }))) as typeof fetch;
    return (await judge({ ...input, reply }, { fetch: fake })).verdict.result;
  };
  expect(await check('Dwa, proszę')).toBe('retry');
  expect(await check('Małgorzata Kowalska')).toBe('good');
});

describe('doubt about the language', () => {
  it.each([[0.42, 'good'], [0.01, 'retry']])('%d for the right language, but most for another: %s', async (dutch, result) => {
    const given = { ...answers({ ...good, lang: 'other' }), lang: { type: 'choice', choice: 'other', probabilities: { other: 1 - dutch, dutch } } };
    const fake = (async () => new Response(JSON.stringify({ answers: given }))) as typeof fetch;
    expect((await judge({ ...input, reply: 'Groen' }, { fetch: fake })).verdict.result).toBe(result);
  });
});

describe('words of one language only', () => {
  it.each([
    ['Is dat vers?', 'nl', true],
    ['Was het open?', 'nl', true],
    ['Ok, dwa.', 'pl', true],
    ['Is that fresh?', 'nl', false],
    ['Is it warm?', 'nl', false],
    ['Is dat vers?', 'en', false],
    ['Ik want the bread', 'nl', false], // mixed: the model decides
    ['Water', 'nl', false],
  ] as const)('%j in %s: %s', (reply, language, own) => {
    expect(hasOwnWords(reply, language)).toBe(own);
  });

  it.each([['english', 'good'], ['other', 'retry']])('wins when the model says %s: %s', async (lang, result) => {
    const fake = (async () => new Response(JSON.stringify({ answers: answers({ ...good, lang }) }))) as typeof fetch;
    expect((await judge({ ...input, reply: 'Is dat vers?' }, { fetch: fake })).verdict.result).toBe(result);
  });
});

describe('checkCorrection', () => {
  // `alone`: the grammar question without the reply beside it.
  async function check(repairs: number, same: number, grammar: number, alone: number) {
    const states: Record<string, string>[] = [];
    const fake = (async (_url: string, init: RequestInit) => {
      const { state } = JSON.parse(String(init.body));
      states.push(state);
      const values = 'corrected' in state ? { repairs, same, grammar } : { grammar: alone };
      return new Response(JSON.stringify({ answers: Object.fromEntries(Object.entries(values).map(([k, noul]) => [k, { type: 'noul', noul }])) }));
    }) as typeof fetch;
    return { result: await checkCorrection('pl', 'Dokąd?', 'Do Warszawa.', 'Do Warszawy.', { fetch: fake }), states };
  }

  it('looks at the correction beside the reply, and then alone', async () => {
    const { result, states } = await check(0.9, 0.9, 0.1, 0.1);
    expect(result).toEqual({ repairs: true, good: true });
    expect(states).toEqual([
      { they_said: 'Dokąd?', learner_reply: 'Do Warszawa.', corrected: 'Do Warszawy.' },
      { they_said: 'Dokąd?', learner_reply: 'Do Warszawy.' },
    ]);
  });

  it.each([
    ['only says it differently', [0.49, 1, 0, 0], { repairs: false, good: false }],
    ['means something else', [1, 0.49, 0, 0], { repairs: true, good: false }],
    ['still has a mistake', [1, 1, 0.5, 0], { repairs: true, good: false }],
    ['is only half repaired', [1, 1, 0, 0.5], { repairs: true, good: false }],
  ] as const)('refuses a correction that %s', async (_what, [repairs, same, grammar, alone], result) => {
    expect((await check(repairs, same, grammar, alone)).result).toEqual(result);
  });
});

describe('checkProgress', () => {
  const history = [
    { who: 'they', text: 'Wat mag het zijn?' },
    { who: 'learner', text: 'Een brood.' },
  ] as const;
  const open = ['ordered something', 'said how they pay'];

  it('asks about every open item, about leaving and about waiting for an answer', () => {
    const { state, questions } = buildProgressRequest('A bakery.', [...history], open);
    expect(state).toEqual({ scene: 'A bakery.', conversation: 'They: Wat mag het zijn?\nLearner: Een brood.' });
    expect(Object.keys(questions)).toEqual(['leaving', 'question', 'lost', 'item0', 'item1']);
    expect(questions.item1.instructions).toBe('Look at `conversation`. Has the learner said how they pay?');
  });

  const reply = (values: Record<string, number>) =>
    (async () => new Response(JSON.stringify({ answers: Object.fromEntries(Object.entries(values).map(([k, noul]) => [k, { type: 'noul', noul }])) }))) as typeof fetch;

  it('returns what was done', async () => {
    expect(await checkProgress('x', [...history], open, { fetch: reply({ leaving: 0.1, question: 0.5, lost: 0.1, item0: 0.9, item1: 0.49 }) })).toEqual({
      achieved: ['ordered something'],
      leaving: false,
      waiting: 'question',
    });
    expect(await checkProgress('x', [...history], open, { fetch: reply({ leaving: 0.5, question: 1, lost: 0.5, item0: 0, item1: 0 }) })).toEqual({ achieved: [], leaving: true, waiting: 'lost' });
  });

  it('never guesses when an answer is missing', async () => {
    await expect(checkProgress('x', [...history], open, { fetch: reply({ leaving: 1, question: 0, lost: 0, item0: 1 }) })).rejects.toThrow(/every question/);
  });
});

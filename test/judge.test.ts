import { describe, expect, it, vi } from 'vitest';
import { buildProgressRequest, buildRequest, checkProgress, decide, judge, quickCheck, readScores, THRESHOLDS } from '../src/judge.ts';
import type { JudgeInput, Scores } from '../src/judge.ts';

const input: JudgeInput = { language: 'nl', scene: 'A bakery.', say: 'Goedemorgen! Wat mag het zijn?', goal: 'Order bread.', reply: ' Een brood, graag. ' };
const good: Scores = { fits: 0.9, lang: 'dutch', name: 0, form: 1.9 };

const answers = (s: Scores) => ({
  fits: { type: 'noul', noul: s.fits },
  lang: { type: 'choice', choice: s.lang, probabilities: {} },
  name: { type: 'noul', noul: s.name },
  form: { type: 'score', score: s.form },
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
  it('sends the scene, the line, the goal and the trimmed reply', () => {
    const request = buildRequest(input);
    expect(request.state).toEqual({ scene: 'A bakery.', they_said: input.say, goal: 'Order bread.', learner_reply: 'Een brood, graag.' });
    expect(Object.entries(request.questions).map(([key, q]) => [key, q.type])).toEqual([['fits', 'noul'], ['lang', 'choice'], ['name', 'noul'], ['form', 'score']]);
    expect(request.questions.form.instructions).toContain('Dutch');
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
    ['good', {}, { result: 'good' }],
    ['with mistakes', { form: 1 }, { result: 'mistakes' }],
    ['wrong language', { lang: 'english' }, { result: 'retry', reason: 'language' }],
    // The three ways to pass the language check. "Lars" is a good answer to
    // "Na jakie imię zapisać zamówienie?".
    ['the right language', { lang: 'dutch', name: 0 }, { result: 'good' }],
    ['a word that is in no language', { lang: 'neutral', name: 0 }, { result: 'good' }],
    ['a name from another language', { lang: 'polish', name: 0.5 }, { result: 'good' }],
    ['probably not a name', { lang: 'polish', name: 0.49 }, { result: 'retry', reason: 'language' }],
    ['a name must still fit', { lang: 'neutral', name: 0.9, fits: 0.1 }, { result: 'retry', reason: 'fit' }],
    ['a name must still be well formed', { lang: 'neutral', name: 0.9, form: 0.2 }, { result: 'retry', reason: 'form' }],
    ['does not fit', { fits: 0.2 }, { result: 'retry', reason: 'fit' }],
    ['not understandable', { form: 0.3 }, { result: 'retry', reason: 'form' }],
    ['wrong language comes first', { lang: 'other', fits: 0, form: 0 }, { result: 'retry', reason: 'language' }],
    ['does not fit comes before form', { fits: 0, form: 0 }, { result: 'retry', reason: 'fit' }],
    ['exactly on the lower limits', { fits: THRESHOLDS.fits, form: THRESHOLDS.form }, { result: 'mistakes' }],
    ['exactly on the upper limit', { form: THRESHOLDS.correct }, { result: 'good' }],
  ])('%s', (_name, change, verdict) => {
    expect(decide({ ...good, ...change }, 'nl')).toEqual(verdict);
  });
});

describe('judge', () => {
  it('asks the model and returns the verdict', async () => {
    const fake = vi.fn(async () => new Response(JSON.stringify({ answers: answers({ ...good, form: 1.1 }) })));
    expect(await judge(input, { fetch: fake as typeof fetch })).toEqual({ verdict: { result: 'mistakes' }, scores: { ...good, form: 1.1 } });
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

describe('checkProgress', () => {
  const history = [
    { who: 'they', text: 'Wat mag het zijn?' },
    { who: 'learner', text: 'Een brood.' },
  ] as const;
  const open = ['ordered something', 'said how they pay'];

  it('asks about every open item, and about leaving', () => {
    const { state, questions } = buildProgressRequest('A bakery.', [...history], open);
    expect(state).toEqual({ scene: 'A bakery.', conversation: 'They: Wat mag het zijn?\nLearner: Een brood.' });
    expect(Object.keys(questions)).toEqual(['leaving', 'item0', 'item1']);
    expect(questions.item1.instructions).toBe('Look at `conversation`. Has the learner said how they pay?');
  });

  const reply = (values: Record<string, number>) =>
    (async () => new Response(JSON.stringify({ answers: Object.fromEntries(Object.entries(values).map(([k, noul]) => [k, { type: 'noul', noul }])) }))) as typeof fetch;

  it('returns what was done', async () => {
    expect(await checkProgress('x', [...history], open, { fetch: reply({ leaving: 0.1, item0: 0.9, item1: 0.49 }) })).toEqual({ achieved: ['ordered something'], leaving: false });
    expect(await checkProgress('x', [...history], open, { fetch: reply({ leaving: 0.5, item0: 0, item1: 0 }) })).toEqual({ achieved: [], leaving: true });
  });

  it('never guesses when an answer is missing', async () => {
    await expect(checkProgress('x', [...history], open, { fetch: reply({ leaving: 1, item0: 1 }) })).rejects.toThrow(/every question/);
  });
});

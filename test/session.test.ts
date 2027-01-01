import { describe, expect, it, vi } from 'vitest';
import type { TalkProgress, Verdict } from '../src/judge.ts';
import { MAX_REPLIES, Session } from '../src/session.ts';
import type { Partner, Said, SessionState } from '../src/session.ts';
import type { Conversation } from '../src/types.ts';

const turn = (say: string) => ({ say, goal: 'g', example: 'e' });
const conversation: Conversation = { id: 'x', language: 'en', title: 't', description: 'd', scene: 's', turns: [turn('One?'), turn('Two?')] };
const good: Verdict = { result: 'good' };
const retry: Verdict = { result: 'retry', reason: 'fit' };

// Answers that the test gives by hand.
function byHand<T>() {
  const waiting: { resolve: (v: T) => void; reject: (e: unknown) => void; signal: AbortSignal }[] = [];
  const ask = (signal: AbortSignal) => new Promise<T>((resolve, reject) => waiting.push({ resolve, reject, signal }));
  return { waiting, ask };
}

const fixed = (judge: Partner['judge'], onChange?: (s: SessionState) => void) => new Session(conversation, { judge }, onChange);
const kinds = (session: Session) => session.state.entries.map((e) => e.kind);
const lines = (session: Session) => session.state.entries.flatMap((e) => (e.kind === 'line' ? e.line.say : []));

describe('a dialogue with fixed lines', () => {
  it('goes on after a good reply and finishes with a count', async () => {
    const verdicts: Verdict[] = [good, { result: 'mistakes' }];
    const session = fixed(async () => verdicts.shift()!);
    expect(kinds(session)).toEqual(['line']);
    await session.send('a');
    expect(session.state).toMatchObject({ position: 1, phase: 'ready' });
    expect(kinds(session)).toEqual(['line', 'reply', 'line']);
    await session.send('b');
    expect(session.state).toMatchObject({ phase: 'finished', counts: { good: 1, mistakes: 1, skipped: 0 } });
  });

  it('stays on the same line after a reply that is not good', async () => {
    const session = fixed(async () => retry);
    expect(await session.send('a')).toEqual(retry);
    expect(session.state).toMatchObject({ position: 0, phase: 'ready', counts: { good: 0 } });
    expect(session.state.entries[1]).toMatchObject({ kind: 'reply', text: 'a', verdict: retry });
  });

  it('blocks sending and skipping while a reply is being checked', async () => {
    const { waiting, ask } = byHand<Verdict>();
    const session = fixed((_line, _reply, signal) => ask(signal));
    const first = session.send('a');
    expect(session.state.phase).toBe('checking');
    expect(await session.send('a')).toBeNull();
    await session.skip();
    expect(waiting).toHaveLength(1);
    waiting[0].resolve(good);
    await first;
    expect(session.state).toMatchObject({ position: 1, counts: { good: 1, skipped: 0 } });
  });

  it('never counts a failure, and allows another try', async () => {
    const { waiting, ask } = byHand<Verdict>();
    const session = fixed((_line, _reply, signal) => ask(signal));
    const first = session.send('a');
    const problem = new Error('Ollama is not running');
    waiting[0].reject(problem);
    expect(await first).toBeNull();
    expect(session.state).toMatchObject({ position: 0, phase: 'ready', error: problem });
    expect(kinds(session)).toEqual(['line']);
    const second = session.send('a');
    expect(session.state.error).toBeNull();
    waiting[1].resolve(good);
    expect(await second).toEqual(good);
  });

  it.each(['resolve', 'reject'] as const)('ignores a late answer after the learner left (%s)', async (how) => {
    const { waiting, ask } = byHand<Verdict>();
    const onChange = vi.fn();
    const session = fixed((_line, _reply, signal) => ask(signal), onChange);
    const pending = session.send('a');
    session.close();
    expect(waiting[0].signal.aborted).toBe(true);
    onChange.mockClear();
    waiting[0][how](good);
    expect(await pending).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('can skip to the end', async () => {
    const session = fixed(async () => good);
    await session.skip();
    await session.skip();
    await session.skip();
    expect(kinds(session)).toEqual(['line', 'skipped', 'line', 'skipped']);
    expect(session.state).toMatchObject({ phase: 'finished', counts: { skipped: 2 } });
  });
});

describe('a free conversation', () => {
  const nothing: TalkProgress = { achieved: [], leaving: false };

  function free(change: Partial<Partner> & { progress?: TalkProgress[] } = {}, doneWhen = ['a', 'b']) {
    const asked: { open: string[]; history: Said[] }[] = [];
    const notes: (string[] | 'close')[] = [];
    let n = 0;
    const progress = change.progress ?? [];
    const session = new Session(conversation, {
      judge: async () => good,
      free: {
        doneWhen,
        progress: async (history, open) => {
          asked.push({ history, open });
          return progress.shift() ?? nothing;
        },
        next: async (_history, open) => {
          notes.push(open);
          return `Line ${++n}?`;
        },
        close: async () => {
          notes.push('close');
          return 'Bye!';
        },
        ...change.free,
      },
      ...(change.judge && { judge: change.judge }),
    });
    return { session, asked, notes };
  }

  it('starts with the scripted line, and goes on with written ones', async () => {
    const { session, asked, notes } = free();
    expect(session.state.position).toBeNull();
    await session.send('hello');
    expect(lines(session)).toEqual(['One?', 'Line 1?']);
    expect(asked[0]).toEqual({ open: ['a', 'b'], history: [{ who: 'they', text: 'One?' }, { who: 'learner', text: 'hello' }] });
    expect(notes).toEqual([['a', 'b']]);
  });

  it('keeps what was done, and asks only about the rest', async () => {
    const { session, asked, notes } = free({ progress: [{ achieved: ['a'], leaving: false }, nothing, { achieved: ['b'], leaving: false }] });
    await session.send('1');
    await session.send('2');
    await session.send('3');
    expect(asked.map((a) => a.open)).toEqual([['a', 'b'], ['b'], ['b']]);
    expect(notes).toEqual([['b'], ['b'], 'close']);
    expect(session.state.phase).toBe('finished');
    expect(lines(session).at(-1)).toBe('Bye!');
  });

  it('ends when the learner says goodbye', async () => {
    const { session, notes } = free({ progress: [{ achieved: [], leaving: true }] });
    await session.send('Sorry, I have to go. Bye!');
    expect(notes).toEqual(['close']);
    expect(session.state.phase).toBe('finished');
  });

  it('never ends, or goes on, after a rejected reply', async () => {
    const { session, asked } = free({ judge: async () => retry, progress: [{ achieved: ['a', 'b'], leaving: true }] });
    await session.send('nonsense');
    expect(asked).toEqual([]);
    expect(session.state.phase).toBe('ready');
    expect(lines(session)).toEqual(['One?']);
  });

  it('leaves rejected replies out of the conversation', async () => {
    const verdicts = [retry, good];
    const { session, asked } = free({ judge: async () => verdicts.shift()! });
    await session.send('nonsense');
    await session.send('fine');
    expect(asked[0].history.map((h) => h.text)).toEqual(['One?', 'fine']);
  });

  it('stops by itself after many replies', async () => {
    const { session, notes } = free();
    for (let i = 0; i < MAX_REPLIES + 3; i++) {
      await session.send(`reply ${i}`);
    }
    expect(session.state).toMatchObject({ phase: 'finished', counts: { good: MAX_REPLIES } });
    expect(notes.filter((n) => n === 'close')).toHaveLength(1);
  });

  it('shows the verdict while the next line is written, and blocks sending', async () => {
    const { waiting, ask } = byHand<string>();
    const { session } = free({ free: { doneWhen: ['a'], progress: async () => nothing, next: (_h, _o, signal) => ask(signal), close: async () => '' } });
    const pending = session.send('hello');
    await vi.waitFor(() => expect(waiting).toHaveLength(1));
    expect(session.state.phase).toBe('writing');
    expect(session.state.entries.at(-1)).toMatchObject({ kind: 'reply', verdict: good });
    expect(await session.send('again')).toBeNull();
    waiting[0].resolve('Next?');
    expect(await pending).toEqual(good);
    expect(session.state.phase).toBe('ready');
  });

  it('asks for another line after a skip, without looking if it is done', async () => {
    const { session, asked, notes } = free();
    await session.skip();
    expect(asked).toEqual([]);
    expect(notes).toEqual([['a', 'b']]);
    expect(kinds(session)).toEqual(['line', 'skipped', 'line']);
    expect(session.state.counts.skipped).toBe(1);
  });

  describe('when the writer fails', () => {
    const broken = new Error('no line');

    function failing() {
      let fails = true;
      const result = free({
        free: {
          doneWhen: ['a'],
          progress: async () => nothing,
          next: async () => {
            if (fails) {
              throw broken;
            }
            return 'Written?';
          },
          close: async () => 'Bye!',
        },
      });
      return { ...result, repair: () => (fails = false) };
    }

    it('keeps what was said and can try again', async () => {
      const { session, repair } = failing();
      expect(await session.send('hello')).toEqual(good); // the reply was judged, and that stays
      expect(session.state).toMatchObject({ phase: 'stuck', error: broken, counts: { good: 1 } });
      expect(kinds(session)).toEqual(['line', 'reply']);
      expect(await session.send('more')).toBeNull();
      repair();
      await session.resume();
      expect(lines(session)).toEqual(['One?', 'Written?']);
      expect(session.state).toMatchObject({ phase: 'ready', error: null, counts: { good: 1 } });
    });

    it('can go on with the fixed lines', async () => {
      const { session } = failing();
      await session.send('hello');
      session.useFixedLines();
      expect(lines(session)).toEqual(['One?', 'Two?']);
      expect(session.state).toMatchObject({ phase: 'ready', error: null, position: 1 });
      await session.send('bye');
      expect(session.state.phase).toBe('finished');
    });
  });

  it('finishes without a last line when only that one fails', async () => {
    const { session } = free({
      free: {
        doneWhen: ['a'],
        progress: async () => ({ achieved: ['a'], leaving: false }),
        next: async () => 'x',
        close: async () => {
          throw new Error('no line');
        },
      },
    });
    await session.send('hello');
    expect(session.state).toMatchObject({ phase: 'finished', error: null });
    expect(kinds(session)).toEqual(['line', 'reply']);
  });
});

import { describe, expect, it, vi } from 'vitest';
import type { TalkProgress, Verdict } from '../src/judge.ts';
import { MAX_REPLIES, Session } from '../src/session.ts';
import type { Partner, Said, SessionState } from '../src/session.ts';
import type { Opening } from '../src/types.ts';

const opening: Opening = { say: 'One?', example: 'e' };
const good: Verdict = { result: 'good' };
const retry: Verdict = { result: 'retry', reason: 'fit' };

// Answers that the test gives by hand.
function byHand<T>() {
  const waiting: { resolve: (v: T) => void; reject: (e: unknown) => void; signal: AbortSignal }[] = [];
  const ask = (signal: AbortSignal) => new Promise<T>((resolve, reject) => waiting.push({ resolve, reject, signal }));
  return { waiting, ask };
}

const kinds = (session: Session) => session.state.entries.map((e) => e.kind);
const lines = (session: Session) => session.state.entries.flatMap((e) => (e.kind === 'line' ? e.line.say : []));

describe('a conversation', () => {
  const nothing: TalkProgress = { achieved: [], leaving: false };

  // `found` is what the judge finds after each good reply, and then nothing.
  function start({ found = [], onChange, ...change }: Partial<Partner> & { found?: TalkProgress[]; onChange?: (s: SessionState) => void } = {}) {
    const asked: { open: string[]; history: Said[] }[] = [];
    const notes: (string[] | 'close')[] = [];
    let n = 0;
    const partner: Partner = {
      judge: async () => good,
      doneWhen: ['a', 'b'],
      progress: async (history, open) => {
        asked.push({ history, open });
        return found.shift() ?? nothing;
      },
      next: async (_history, open) => {
        notes.push(open);
        return `Line ${++n}?`;
      },
      close: async () => {
        notes.push('close');
        return 'Bye!';
      },
      ...change,
    };
    return { session: new Session(opening, partner, onChange), asked, notes };
  }

  it('goes on after a good reply, and counts what had mistakes', async () => {
    const verdicts: Verdict[] = [good, { result: 'mistakes' }];
    const { session } = start({ judge: async () => verdicts.shift()!, found: [nothing, { achieved: ['a', 'b'], leaving: false }] });
    expect(kinds(session)).toEqual(['line']);
    await session.send('a');
    expect(session.state.phase).toBe('ready');
    expect(kinds(session)).toEqual(['line', 'reply', 'line']);
    await session.send('b');
    expect(session.state).toMatchObject({ phase: 'finished', counts: { good: 1, mistakes: 1, skipped: 0 } });
    expect(await session.send('c')).toBeNull();
  });

  it('stays on the same line after a reply that is not good', async () => {
    const { session, notes } = start({ judge: async () => retry });
    expect(await session.send('a')).toEqual(retry);
    expect(session.state).toMatchObject({ phase: 'ready', line: opening, counts: { good: 0 } });
    expect(session.state.entries[1]).toMatchObject({ kind: 'reply', text: 'a', verdict: retry });
    expect(notes).toEqual([]);
  });

  it('blocks sending and skipping while a reply is being checked', async () => {
    const { waiting, ask } = byHand<Verdict>();
    const { session } = start({ judge: (_line, _reply, signal) => ask(signal) });
    const first = session.send('a');
    expect(session.state.phase).toBe('checking');
    expect(await session.send('a')).toBeNull();
    await session.skip();
    expect(waiting).toHaveLength(1);
    waiting[0].resolve(good);
    await first;
    expect(session.state).toMatchObject({ phase: 'ready', counts: { good: 1, skipped: 0 } });
  });

  it('never counts a failed check, and allows another try', async () => {
    const { waiting, ask } = byHand<Verdict>();
    const { session } = start({ judge: (_line, _reply, signal) => ask(signal) });
    const first = session.send('a');
    const problem = new Error('Ollama is not running');
    waiting[0].reject(problem);
    expect(await first).toBeNull();
    expect(session.state).toMatchObject({ phase: 'ready', error: problem, counts: { good: 0 } });
    expect(kinds(session)).toEqual(['line']);
    const second = session.send('a');
    expect(session.state.error).toBeNull();
    waiting[1].resolve(good);
    expect(await second).toEqual(good);
  });

  describe.each(['resolve', 'reject'] as const)('ignores a late answer after the learner left (%s)', (how) => {
    it('from the judge', async () => {
      const { waiting, ask } = byHand<Verdict>();
      const onChange = vi.fn();
      const { session } = start({ judge: (_line, _reply, signal) => ask(signal), onChange });
      const pending = session.send('a');
      session.close();
      expect(waiting[0].signal.aborted).toBe(true);
      onChange.mockClear();
      waiting[0][how](good);
      expect(await pending).toBeNull();
      expect(onChange).not.toHaveBeenCalled();
    });

    it('from the writer', async () => {
      const { waiting, ask } = byHand<string>();
      const onChange = vi.fn();
      const { session } = start({ next: (_history, _open, signal) => ask(signal), onChange });
      const pending = session.send('a');
      await vi.waitFor(() => expect(waiting).toHaveLength(1));
      session.close();
      expect(waiting[0].signal.aborted).toBe(true);
      onChange.mockClear();
      waiting[0][how]('Late?');
      await pending;
      expect(onChange).not.toHaveBeenCalled();
      expect(lines(session)).toEqual(['One?']);
    });
  });

  it('starts with the opening, and goes on with written lines', async () => {
    const { session, asked, notes } = start();
    expect(session.state.line).toBe(opening);
    await session.send('hello');
    expect(lines(session)).toEqual(['One?', 'Line 1?']);
    expect(asked[0]).toEqual({ open: ['a', 'b'], history: [{ who: 'they', text: 'One?' }, { who: 'learner', text: 'hello' }] });
    expect(notes).toEqual([['a', 'b']]);
  });

  it('keeps what was done, and asks only about the rest', async () => {
    const { session, asked, notes } = start({ found: [{ achieved: ['a'], leaving: false }, nothing, { achieved: ['b'], leaving: false }] });
    await session.send('1');
    await session.send('2');
    await session.send('3');
    expect(asked.map((a) => a.open)).toEqual([['a', 'b'], ['b'], ['b']]);
    expect(notes).toEqual([['b'], ['b'], 'close']);
    expect(session.state.phase).toBe('finished');
    expect(lines(session).at(-1)).toBe('Bye!');
  });

  it('ends when the learner says goodbye', async () => {
    const { session, notes } = start({ found: [{ achieved: [], leaving: true }] });
    await session.send('Sorry, I have to go. Bye!');
    expect(notes).toEqual(['close']);
    expect(session.state.phase).toBe('finished');
  });

  it('never ends, or goes on, after a rejected reply', async () => {
    const { session, asked } = start({ judge: async () => retry, found: [{ achieved: ['a', 'b'], leaving: true }] });
    await session.send('nonsense');
    expect(asked).toEqual([]);
    expect(session.state.phase).toBe('ready');
    expect(lines(session)).toEqual(['One?']);
  });

  it('leaves rejected replies out of the conversation', async () => {
    const verdicts = [retry, good];
    const { session, asked } = start({ judge: async () => verdicts.shift()! });
    await session.send('nonsense');
    await session.send('fine');
    expect(asked[0].history.map((h) => h.text)).toEqual(['One?', 'fine']);
  });

  it('stops by itself after many replies', async () => {
    const { session, notes } = start();
    for (let i = 0; i < MAX_REPLIES + 3; i++) {
      await session.send(`reply ${i}`);
    }
    expect(session.state).toMatchObject({ phase: 'finished', counts: { good: MAX_REPLIES } });
    expect(notes.filter((n) => n === 'close')).toHaveLength(1);
  });

  it('shows the verdict while the next line is written, and blocks sending', async () => {
    const { waiting, ask } = byHand<string>();
    const { session } = start({ next: (_history, _open, signal) => ask(signal) });
    const pending = session.send('hello');
    await vi.waitFor(() => expect(waiting).toHaveLength(1));
    expect(session.state.phase).toBe('writing');
    expect(session.state.entries.at(-1)).toMatchObject({ kind: 'reply', verdict: good });
    expect(await session.send('again')).toBeNull();
    await session.skip();
    expect(waiting).toHaveLength(1);
    waiting[0].resolve('Next?');
    expect(await pending).toEqual(good);
    expect(session.state.phase).toBe('ready');
  });

  it('asks for another line after a skip, without looking if it is done', async () => {
    const { session, asked, notes } = start();
    await session.skip();
    expect(asked).toEqual([]);
    expect(notes).toEqual([['a', 'b']]);
    expect(kinds(session)).toEqual(['line', 'skipped', 'line']);
    expect(session.state.counts.skipped).toBe(1);
  });

  it('can be skipped to the end', async () => {
    const { session, notes } = start();
    for (let i = 0; i < MAX_REPLIES + 3; i++) {
      await session.skip();
    }
    expect(session.state).toMatchObject({ phase: 'finished', counts: { good: 0, skipped: MAX_REPLIES } });
    expect(notes.at(-1)).toBe('close');
  });

  describe('when the writer fails', () => {
    const broken = new Error('no line');

    function failing() {
      let fails = true;
      const result = start({
        next: async () => {
          if (fails) {
            throw broken;
          }
          return 'Written?';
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

    it('can try again after a skip too', async () => {
      const { session, asked, repair } = failing();
      await session.skip();
      expect(session.state).toMatchObject({ phase: 'stuck', error: broken, counts: { skipped: 1 } });
      repair();
      await session.resume();
      expect(asked).toEqual([]);
      expect(session.state).toMatchObject({ phase: 'ready', counts: { skipped: 1 } });
    });

    it('asks the judge again what is done when that is what failed', async () => {
      const answers: (TalkProgress | Error)[] = [broken, { achieved: ['a', 'b'], leaving: false }];
      const { session } = start({
        progress: async () => {
          const answer = answers.shift()!;
          if (answer instanceof Error) {
            throw answer;
          }
          return answer;
        },
      });
      await session.send('hello');
      expect(session.state).toMatchObject({ phase: 'stuck', error: broken });
      await session.resume();
      expect(session.state).toMatchObject({ phase: 'finished', counts: { good: 1 } });
    });
  });

  it('finishes without a last line when only that one fails', async () => {
    const { session } = start({
      found: [{ achieved: ['a', 'b'], leaving: false }],
      close: async () => {
        throw new Error('no line');
      },
    });
    await session.send('hello');
    expect(session.state).toMatchObject({ phase: 'finished', error: null });
    expect(kinds(session)).toEqual(['line', 'reply']);
  });
});

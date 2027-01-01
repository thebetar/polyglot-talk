import { describe, expect, it, vi } from 'vitest';
import type { Verdict } from '../src/judge.ts';
import { Session } from '../src/session.ts';
import type { Judge } from '../src/session.ts';
import type { Conversation } from '../src/types.ts';

const turn = (say: string) => ({ say, goal: 'g', example: 'e' });
const conversation: Conversation = { id: 'x', language: 'en', title: 't', description: 'd', scene: 's', turns: [turn('One?'), turn('Two?')] };
const good: Verdict = { result: 'good' };
const retry: Verdict = { result: 'retry', reason: 'fit' };

// A judge whose answers the test gives by hand.
function byHand() {
  const waiting: { resolve: (v: Verdict) => void; reject: (e: unknown) => void; signal: AbortSignal }[] = [];
  const judge: Judge = (_turn, _reply, signal) => new Promise((resolve, reject) => waiting.push({ resolve, reject, signal }));
  return { waiting, judge };
}

const kinds = (session: Session) => session.state.entries.map((e) => e.kind);

describe('Session', () => {
  it('goes on after a good reply and finishes with a count', async () => {
    const verdicts: Verdict[] = [good, { result: 'mistakes' }];
    const session = new Session(conversation, async () => verdicts.shift()!);
    expect(kinds(session)).toEqual(['line']);
    await session.send('a');
    expect(session.state).toMatchObject({ turn: 1, phase: 'ready' });
    expect(kinds(session)).toEqual(['line', 'reply', 'line']);
    await session.send('b');
    expect(session.state).toMatchObject({ phase: 'finished', counts: { good: 1, mistakes: 1, skipped: 0 } });
  });

  it('stays on the same line after a reply that is not good', async () => {
    const session = new Session(conversation, async () => retry);
    expect(await session.send('a')).toEqual(retry);
    expect(session.state).toMatchObject({ turn: 0, phase: 'ready', counts: { good: 0 } });
    expect(session.state.entries[1]).toMatchObject({ kind: 'reply', text: 'a', verdict: retry });
  });

  it('blocks sending and skipping while a reply is being checked', async () => {
    const { waiting, judge } = byHand();
    const session = new Session(conversation, judge);
    const first = session.send('a');
    expect(session.state.phase).toBe('checking');
    expect(await session.send('a')).toBeNull();
    session.skip();
    expect(waiting).toHaveLength(1);
    waiting[0].resolve(good);
    await first;
    expect(session.state).toMatchObject({ turn: 1, counts: { good: 1, skipped: 0 } });
  });

  it('never counts a failure, and allows another try', async () => {
    const { waiting, judge } = byHand();
    const session = new Session(conversation, judge);
    const first = session.send('a');
    const problem = new Error('Ollama is not running');
    waiting[0].reject(problem);
    expect(await first).toBeNull();
    expect(session.state).toMatchObject({ turn: 0, phase: 'ready', error: problem });
    expect(kinds(session)).toEqual(['line']);
    const second = session.send('a');
    expect(session.state.error).toBeNull();
    waiting[1].resolve(good);
    expect(await second).toEqual(good);
  });

  it.each(['resolve', 'reject'] as const)('ignores a late answer after the learner left (%s)', async (how) => {
    const { waiting, judge } = byHand();
    const onChange = vi.fn();
    const session = new Session(conversation, judge, onChange);
    const pending = session.send('a');
    session.close();
    expect(waiting[0].signal.aborted).toBe(true);
    onChange.mockClear();
    waiting[0][how](good);
    expect(await pending).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('can skip to the end', () => {
    const session = new Session(conversation, async () => good);
    session.skip();
    session.skip();
    session.skip();
    expect(kinds(session)).toEqual(['line', 'skipped', 'line', 'skipped']);
    expect(session.state).toMatchObject({ phase: 'finished', counts: { skipped: 2 } });
  });
});

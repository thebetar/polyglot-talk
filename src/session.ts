// One run through a conversation, without any screen code. Every change makes a
// new state object, so the screen only redraws what changed.

import type { Verdict } from './judge.ts';
import type { Conversation, Turn } from './types.ts';

export type Entry =
  | { kind: 'line'; turn: Turn }
  | { kind: 'reply'; turn: Turn; text: string; verdict: Verdict | null } // null: still being checked
  | { kind: 'skipped'; turn: Turn };

export interface SessionState {
  turn: number; // index of the current line
  phase: 'ready' | 'checking' | 'finished';
  entries: Entry[];
  error: unknown; // why the last check failed; a failure is never a verdict
  counts: { good: number; mistakes: number; skipped: number };
}

export type Judge = (turn: Turn, reply: string, signal: AbortSignal) => Promise<Verdict>;

export class Session {
  state: SessionState;
  private readonly conversation: Conversation;
  private readonly judge: Judge;
  private readonly onChange: (state: SessionState) => void;
  private readonly controller = new AbortController();

  constructor(conversation: Conversation, judge: Judge, onChange: (state: SessionState) => void = () => {}) {
    this.conversation = conversation;
    this.judge = judge;
    this.onChange = onChange;
    this.state = {
      turn: 0,
      phase: 'ready',
      entries: [{ kind: 'line', turn: conversation.turns[0] }],
      error: null,
      counts: { good: 0, mistakes: 0, skipped: 0 },
    };
  }

  // Returns the verdict, or null when there is none: the check failed, one was
  // already running, or the learner left.
  async send(text: string): Promise<Verdict | null> {
    if (this.state.phase !== 'ready' || this.closed) {
      return null;
    }

    const turn = this.conversation.turns[this.state.turn];
    const before = this.state.entries;
    this.update({ phase: 'checking', error: null, entries: [...before, { kind: 'reply', turn, text, verdict: null }] });

    try {
      const verdict = await this.judge(turn, text, this.controller.signal);

      if (this.closed) {
        return null;
      }

      this.update({ phase: 'ready', entries: [...before, { kind: 'reply', turn, text, verdict }] });

      if (verdict.result !== 'retry') {
        this.next(verdict.result);
      }

      return verdict;
    } catch (error) {
      if (!this.closed) {
        this.update({ phase: 'ready', entries: before, error });
      }

      return null;
    }
  }

  skip(): void {
    if (this.state.phase === 'ready' && !this.closed) {
      this.update({ error: null, entries: [...this.state.entries, { kind: 'skipped', turn: this.conversation.turns[this.state.turn] }] });
      this.next('skipped');
    }
  }

  // The learner leaves: stop the running check and ignore whatever still comes.
  close(): void {
    this.controller.abort();
  }

  private get closed(): boolean {
    return this.controller.signal.aborted;
  }

  private next(result: keyof SessionState['counts']): void {
    const { turns } = this.conversation;
    const turn = this.state.turn + 1;
    const counts = { ...this.state.counts, [result]: this.state.counts[result] + 1 };

    if (turn === turns.length) {
      this.update({ phase: 'finished', counts });
    } else {
      this.update({ turn, counts, entries: [...this.state.entries, { kind: 'line', turn: turns[turn] }] });
    }
  }

  private update(change: Partial<SessionState>): void {
    this.state = { ...this.state, ...change };
    this.onChange(this.state);
  }
}

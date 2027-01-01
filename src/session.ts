// One run through a conversation, without any screen code. Every change makes a
// new state object, so the screen only redraws what changed.
//
// Fixed lines: the next line comes from the conversation's file.
// Free: after a good reply the judge looks what is still open, and the writer
// writes the next line, or a last one when everything is done.

import type { TalkProgress, Verdict } from './judge.ts';
import type { Conversation, Said, Turn } from './types.ts';

export type { Said } from './types.ts';

export const MAX_REPLIES = 20; // a free conversation never goes on forever

export interface Line {
  say: string;
  turn?: Turn; // only for lines from the file: their translation, goal and example
  before?: string; // only for written lines: what the learner had said
}

export type Entry =
  | { kind: 'line'; line: Line }
  | { kind: 'reply'; line: Line; text: string; verdict: Verdict | null } // null: still being checked
  | { kind: 'skipped'; line: Line };

export interface SessionState {
  phase:
    | 'ready' // the learner's turn
    | 'checking'
    | 'writing' // the verdict is there, the next line is not
    | 'stuck' // the next line failed; see resume() and useFixedLines()
    | 'finished';
  entries: Entry[];
  line: Line; // the one to reply to
  position: number | null; // which of the fixed lines, or null in a free conversation
  error: unknown; // why the last step failed; a failure is never a verdict
  counts: { good: number; mistakes: number; skipped: number };
}

export interface Partner {
  judge: (line: Line, reply: string, signal: AbortSignal) => Promise<Verdict>;
  free?: {
    doneWhen: string[];
    progress: (history: Said[], open: string[], signal: AbortSignal) => Promise<TalkProgress>;
    next: (history: Said[], open: string[], signal: AbortSignal) => Promise<string>;
    close: (history: Said[], signal: AbortSignal) => Promise<string>;
  };
}

// What was really said: rejected replies are not part of the conversation.
export function historyOf(entries: Entry[]): Said[] {
  return entries.flatMap((entry): Said[] => {
    if (entry.kind === 'line') {
      return [{ who: 'they', text: entry.line.say }];
    }

    const accepted = entry.kind === 'reply' && entry.verdict !== null && entry.verdict.result !== 'retry';
    return accepted ? [{ who: 'learner', text: entry.text }] : [];
  });
}

export class Session {
  state: SessionState;
  private readonly turns: Turn[];
  private readonly partner: Partner;
  private readonly onChange: (state: SessionState) => void;
  private readonly controller = new AbortController();
  private open: string[]; // what the learner still has to do; an item never comes back
  private unchecked = false; // a good reply that progress() did not look at yet
  private closing = false;

  constructor(conversation: Conversation, partner: Partner, onChange: (state: SessionState) => void = () => {}) {
    this.turns = conversation.turns;
    this.partner = partner;
    this.onChange = onChange;
    this.open = partner.free?.doneWhen ?? [];
    const line = this.fixedLine(0);
    this.state = {
      phase: 'ready',
      entries: [{ kind: 'line', line }],
      line,
      position: partner.free ? null : 0,
      error: null,
      counts: { good: 0, mistakes: 0, skipped: 0 },
    };
  }

  // Returns the verdict once the next line is there too, or null when there is
  // none: the check failed, something was still going on, or the learner left.
  async send(text: string): Promise<Verdict | null> {
    if (this.state.phase !== 'ready' || this.closed) {
      return null;
    }

    const { entries: before, line } = this.state;
    this.update({ phase: 'checking', error: null, entries: [...before, { kind: 'reply', line, text, verdict: null }] });
    let verdict: Verdict;

    try {
      verdict = await this.partner.judge(line, text, this.controller.signal);
    } catch (error) {
      this.update({ phase: 'ready', entries: before, error });
      return null;
    }

    if (this.closed) {
      return null;
    }

    const entries: Entry[] = [...before, { kind: 'reply', line, text, verdict }];

    if (verdict.result === 'retry') {
      this.update({ phase: 'ready', entries });
    } else {
      this.unchecked = true;
      await this.goOn(verdict.result, entries);
    }

    return verdict;
  }

  async skip(): Promise<void> {
    if (this.state.phase === 'ready' && !this.closed) {
      await this.goOn('skipped', [...this.state.entries, { kind: 'skipped', line: this.state.line }]);
    }
  }

  // After 'stuck': tries the same step again. The reply is not judged again.
  async resume(): Promise<void> {
    if (this.state.phase === 'stuck') {
      await this.writeNext();
    }
  }

  // After 'stuck': goes on with the lines from the file, and keeps what was said.
  useFixedLines(): void {
    if (this.state.phase === 'stuck') {
      this.showFixedLine(this.total);
    }
  }

  // The learner leaves: stop what is running and ignore whatever still comes.
  close(): void {
    this.controller.abort();
  }

  private get closed(): boolean {
    return this.controller.signal.aborted;
  }

  private get total(): number {
    const { good, mistakes, skipped } = this.state.counts;
    return good + mistakes + skipped;
  }

  private fixedLine(position: number): Line {
    const turn = this.turns[position];
    return { say: turn.say, turn };
  }

  private async goOn(result: keyof SessionState['counts'], entries: Entry[]): Promise<void> {
    const counts = { ...this.state.counts, [result]: this.state.counts[result] + 1 };
    const { position } = this.state;
    this.update({ counts, entries, error: null });

    if (position === null) {
      await this.writeNext();
    } else {
      this.showFixedLine(position + 1);
    }
  }

  private showFixedLine(position: number): void {
    if (position >= this.turns.length) {
      this.update({ phase: 'finished', error: null });
    } else {
      this.say(this.fixedLine(position), { position, error: null, phase: 'ready' });
    }
  }

  private async writeNext(): Promise<void> {
    const { free } = this.partner;
    const { signal } = this.controller;

    if (!free) {
      return;
    }

    this.update({ phase: 'writing', error: null });
    const history = historyOf(this.state.entries);
    const last = history.at(-1);
    const before = last?.who === 'learner' ? last.text : undefined;

    try {
      if (this.unchecked && !this.closing) {
        const { achieved, leaving } = await free.progress(history, this.open, signal);
        this.open = this.open.filter((item) => !achieved.includes(item));
        this.closing = leaving || this.open.length === 0;
        this.unchecked = false;
      }

      this.closing ||= this.total >= MAX_REPLIES;

      if (!this.closing) {
        this.say({ say: await free.next(history, this.open, signal), before }, { phase: 'ready' });
        return;
      }
    } catch (error) {
      this.update({ phase: 'stuck', error });
      return;
    }

    try {
      this.say({ say: await free.close(history, signal), before }, { phase: 'finished' });
    } catch {
      this.update({ phase: 'finished' }); // everything was done; only the goodbye is missing
    }
  }

  private say(line: Line, change: Partial<SessionState>): void {
    this.update({ ...change, line, entries: [...this.state.entries, { kind: 'line', line }] });
  }

  private update(change: Partial<SessionState>): void {
    if (!this.closed) {
      this.state = { ...this.state, ...change };
      this.onChange(this.state);
    }
  }
}

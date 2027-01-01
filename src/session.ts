// One run through a conversation, without any screen code. Every change makes a
// new state object, so the screen only redraws what changed.
//
// The first line comes from the conversation's file. After a good reply the judge
// looks what is still open, and the writer writes the next line, or a last one
// when everything is done.

import type { TalkProgress, Verdict, Waiting } from './judge.ts';
import type { Opening, Said } from './types.ts';
import type { Direction } from './writer.ts';

export type { Said } from './types.ts';

export const MAX_REPLIES = 20; // a conversation never goes on forever

export interface Line {
  say: string;
  translation?: string; // this and the example: only for the opening
  example?: string;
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
    | 'stuck' // the next line failed; see resume()
    | 'finished';
  entries: Entry[];
  line: Line; // the one to reply to
  error: unknown; // why the last step failed; a failure is never a verdict
  counts: { good: number; skipped: number };
  tips: Record<number, string>; // a better way to say it, by the place of the reply in `entries`
}

export interface Partner {
  judge: (line: Line, reply: string, signal: AbortSignal) => Promise<Verdict>;
  doneWhen: string[];
  progress: (history: Said[], open: string[], signal: AbortSignal) => Promise<TalkProgress>;
  next: (history: Said[], direction: Direction, signal: AbortSignal) => Promise<string>;
  close: (history: Said[], waiting: Waiting, signal: AbortSignal) => Promise<string>;
  tip: (line: Line, reply: string, mistake: boolean, signal: AbortSignal) => Promise<string | null>; // null: nothing to show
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
  private readonly partner: Partner;
  private readonly onChange: (state: SessionState) => void;
  private readonly controller = new AbortController();
  private open: string[]; // what the learner still has to do; an item never comes back
  private stalled = 0; // good replies since the last one that did an item
  private waiting: Waiting = null;
  private unchecked = false; // a good reply that progress() did not look at yet
  private closing = false;
  private tipsWanted: { place: number; line: Line; text: string; mistake: boolean }[] = []; // every good reply
  private tipping: AbortController | null = null;

  constructor(opening: Opening, partner: Partner, onChange: (state: SessionState) => void = () => {}) {
    this.partner = partner;
    this.onChange = onChange;
    this.open = partner.doneWhen;
    this.state = {
      phase: 'ready',
      entries: [{ kind: 'line', line: opening }],
      line: opening,
      error: null,
      counts: { good: 0, skipped: 0 },
      tips: {},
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
      this.tipsWanted.push({ place: entries.length - 1, line, text, mistake: verdict.mistake });
      await this.goOn(verdict.result, entries);
    }

    return verdict;
  }

  async skip(): Promise<void> {
    if (this.state.phase === 'ready' && !this.closed) {
      this.waiting = null;
      await this.goOn('skipped', [...this.state.entries, { kind: 'skipped', line: this.state.line }]);
    }
  }

  // After 'stuck': tries the same step again. The reply is not judged again.
  async resume(): Promise<void> {
    if (this.state.phase === 'stuck') {
      await this.writeNext();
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
    const { good, skipped } = this.state.counts;
    return good + skipped;
  }

  private async goOn(result: keyof SessionState['counts'], entries: Entry[]): Promise<void> {
    const counts = { ...this.state.counts, [result]: this.state.counts[result] + 1 };
    this.update({ counts, entries, error: null });
    await this.writeNext();
  }

  // The next line goes before the tips: a tip that is still being written stops,
  // and starts again when the line is there.
  private async writeNext(): Promise<void> {
    this.tipping?.abort();
    await this.write();
    void this.writeTips();
  }

  private async writeTips(): Promise<void> {
    const { signal } = (this.tipping = new AbortController());
    const stop = AbortSignal.any([signal, this.controller.signal]);

    while (this.tipsWanted.length > 0 && !stop.aborted) {
      const { place, line, text, mistake } = this.tipsWanted[0];
      const tip = await this.partner.tip(line, text, mistake, stop).catch(() => null); // a tip is an extra, so no error

      if (stop.aborted) {
        return;
      }

      this.tipsWanted.shift();

      if (tip) {
        this.update({ tips: { ...this.state.tips, [place]: tip } });
      }
    }
  }

  private async write(): Promise<void> {
    const { progress, next, close } = this.partner;
    const { signal } = this.controller;
    this.update({ phase: 'writing', error: null });
    const history = historyOf(this.state.entries);
    const last = history.at(-1);
    const before = last?.who === 'learner' ? last.text : undefined;

    try {
      if (this.unchecked && !this.closing) {
        const { achieved, leaving, waiting } = await progress(history, this.open, signal);
        this.stalled = achieved.length > 0 ? 0 : this.stalled + 1;
        this.waiting = waiting;
        this.open = this.open.filter((item) => !achieved.includes(item));
        this.closing = leaving || this.open.length === 0;
        this.unchecked = false;
      }

      this.closing ||= this.total >= MAX_REPLIES;

      if (!this.closing) {
        this.say({ say: await next(history, { open: this.open, stalled: this.stalled, waiting: this.waiting }, signal), before }, { phase: 'ready' });
        return;
      }
    } catch (error) {
      this.update({ phase: 'stuck', error });
      return;
    }

    try {
      this.say({ say: await close(history, this.waiting, signal), before }, { phase: 'finished' });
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

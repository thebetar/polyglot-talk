// The setup screen's logic, without any screen code: is Ollama there, is it new
// enough, which models are installed? Nothing is downloaded until download() is
// called.

import { getVersion, installedModels, isNewEnough, JUDGE, pull, warmUp, WRITER } from './ollama.ts';
import type { AskOptions } from './ollama.ts';

const LOOK_EVERY_MS = 3000;

export interface Found {
  ollama: 'missing' | 'ready';
  version: string | null;
  newEnough: boolean;
  installed: string[]; // of the two models this app uses
}

export interface SetupState extends Omit<Found, 'ollama'> {
  ollama: 'checking' | Found['ollama'];
  task: { kind: 'download'; model: string; completed: number; total: number } | { kind: 'load' } | null;
  paused: { model: string; percent: number } | null; // a download that can go on
  error: unknown; // why the last task failed
}

export async function inspect(options?: AskOptions): Promise<Found> {
  let version: string | null = null;

  try {
    version = await getVersion(options);
    return { ollama: 'ready', version, newEnough: isNewEnough(version), installed: await installedModels(options) };
  } catch {
    options?.signal?.throwIfAborted();
    return { ollama: 'missing', version: null, newEnough: false, installed: [] };
  }
}

// The judge is enough to start. The writer is optional.
export const isReady = (found: Pick<SetupState, keyof Found>): boolean => found.ollama === 'ready' && found.newEnough && found.installed.includes(JUDGE.name);

export const hasWriter = (found: Pick<Found, 'installed'>): boolean => found.installed.includes(WRITER.name);

interface Options {
  onReady: () => void; // the judge is installed and in memory
  onChange?: (state: SetupState) => void;
  fetch?: typeof fetch;
}

export class Setup {
  state: SetupState = { ollama: 'checking', version: null, newEnough: false, installed: [], task: null, paused: null, error: null };
  private readonly options: Options;
  private readonly closing = new AbortController();
  private downloading: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: Options) {
    this.options = options;
  }

  async check(): Promise<void> {
    try {
      const found = await inspect({ fetch: this.options.fetch, signal: this.closing.signal });

      if (!this.state.task) {
        this.update(found);
      }
    } catch {
      // Closed while looking.
    }
  }

  // Looks now, and again every few seconds until close().
  watch(): void {
    void this.check().then(() => {
      if (!this.closing.signal.aborted) {
        this.timer = setTimeout(() => this.watch(), LOOK_EVERY_MS);
      }
    });
  }

  // Loads the judge, and then the app is ready.
  async start(): Promise<void> {
    if (this.state.task || !isReady(this.state)) {
      return;
    }

    await this.run({ kind: 'load' }, async () => {
      await warmUp({ fetch: this.options.fetch, signal: this.closing.signal });

      if (!this.closing.signal.aborted) {
        this.options.onReady();
      }
    });
  }

  async download(model: string): Promise<void> {
    if (this.state.task) {
      return;
    }

    const percent = this.state.paused?.model === model ? this.state.paused.percent : 0;

    await this.run({ kind: 'download', model, completed: percent, total: 100 }, async () => {
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, this.closing.signal]);
      this.downloading = controller;

      try {
        // Look first: what is already here is never downloaded again.
        if (!(await installedModels({ fetch: this.options.fetch, signal })).includes(model)) {
          await pull(model, (completed, total) => this.update({ task: { kind: 'download', model, completed, total } }), { fetch: this.options.fetch, signal });
        }
      } catch (error) {
        const { task } = this.state;

        if (task?.kind === 'download') {
          this.update({ paused: { model, percent: Math.floor((100 * task.completed) / task.total) } });
        }

        if (controller.signal.aborted) {
          return; // the learner chose this, so it is not an error
        }

        throw error;
      } finally {
        this.downloading = null;
      }

      this.update({ paused: null, installed: [...new Set([...this.state.installed, model])] });
    });
  }

  cancel(): void {
    this.downloading?.abort();
  }

  // The screen goes away: stop everything and ignore what still comes.
  close(): void {
    this.closing.abort();
    clearTimeout(this.timer);
  }

  private async run(task: NonNullable<SetupState['task']>, work: () => Promise<void>): Promise<void> {
    this.update({ task, error: null });

    try {
      await work();
      this.update({ task: null });
    } catch (error) {
      this.update({ task: null, error });
    }
  }

  private update(change: Partial<SetupState>): void {
    if (!this.closing.signal.aborted) {
      this.state = { ...this.state, ...change };
      this.options.onChange?.(this.state);
    }
  }
}

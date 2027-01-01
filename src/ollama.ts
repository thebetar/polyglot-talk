// Everything that talks to Ollama. No screen code in here, so that a setup
// screen (or another app around this one) can use it and react to the errors.

export const DEFAULT_BASE_URL = 'http://127.0.0.1:11434';

// The two models; the app needs both. The judge decides if a reply works and if a
// conversation is done. The writer writes the next line.
export const JUDGE = { name: 'nemotron-3.5-decision:8b', size: '8.9 GB' } as const;
export const WRITER = { name: 'qwen3.5:9b', size: '6.6 GB' } as const;
export const BOTH_SIZE = '15.5 GB';

export const MIN_VERSION = '0.40.4'; // the first Ollama with decision models

const KEEP_ALIVE = '10m'; // how long Ollama keeps the model in memory
const TIMEOUT_MS = 180_000; // the first request also loads the model
const LOOK_TIMEOUT_MS = 5_000; // questions that Ollama answers without a model

let baseUrl = DEFAULT_BASE_URL;

// The address can change while the app runs, for example when a desktop app
// starts its own Ollama on another port.
export function setBaseUrl(url: string): void {
  baseUrl = url.replace(/\/+$/, '');
}

export function getBaseUrl(): string {
  return baseUrl;
}

export type Question =
  | { type: 'noul'; instructions: string; criteria?: { true: string; false: string } }
  | { type: 'choice'; instructions: string; criteria: Record<string, string> }
  | { type: 'score'; instructions: string; criteria: string[] };

export type Answer =
  | { type: 'noul'; noul: number }
  | { type: 'choice'; choice: string; probabilities: Record<string, number> }
  | { type: 'score'; score: number };

export interface DecisionRequest {
  state: string | Record<string, string>;
  questions: Record<string, Question>;
}

export type OllamaErrorKind =
  | 'not-running' // nothing answers at the base URL
  | 'model-missing' // the model is not downloaded
  | 'too-old' // no decision endpoint, or this Ollama cannot load the model
  | 'timeout'
  | 'download-failed' // can go on later where it stopped
  | 'bad-line' // the writer wrote something we cannot show
  | 'failed'; // anything else

export class OllamaError extends Error {
  readonly kind: OllamaErrorKind;
  readonly fix: string; // what the learner can do about it

  constructor(kind: OllamaErrorKind, message: string, fix: string) {
    super(message);
    this.name = 'OllamaError';
    this.kind = kind;
    this.fix = fix;
  }
}

function httpError(status: number, message: string, model: string): OllamaError {
  if (status === 404 && /model .* not found/.test(message)) {
    return new OllamaError('model-missing', `The model "${model}" is not downloaded.`, `Get it with: ollama pull ${model}`);
  }

  if (status === 404) {
    return new OllamaError('too-old', 'This version of Ollama cannot run decision models.', 'Update Ollama and try again.');
  }

  if (status === 500 && /llama-server process has terminated|unsupported/.test(message)) {
    return new OllamaError('too-old', `Ollama could not load "${model}": ${message}`, 'Your Ollama may be too old for this model. Update Ollama and try again.');
  }

  return new OllamaError('failed', `Ollama returned an error (HTTP ${status}): ${message}`, 'Try again. If it keeps failing, restart Ollama.');
}

export interface AskOptions {
  signal?: AbortSignal; // stops the request, for example when the learner leaves
  fetch?: typeof fetch; // tests pass a fake one
  timeoutMs?: number;
}

// Sends one request and turns "nobody answers" into an OllamaError. Throws the
// abort reason when `options.signal` stopped it.
async function send<T>(path: string, body: object | null, signal: AbortSignal, options: AskOptions, read: (response: Response) => Promise<T>): Promise<T> {
  const url = baseUrl;

  try {
    const response = await (options.fetch ?? fetch)(`${url}${path}`, {
      ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      signal,
    });
    return await read(response);
  } catch (error) {
    options.signal?.throwIfAborted();

    if (error instanceof OllamaError) {
      throw error;
    }

    if (signal.aborted) {
      throw new OllamaError('timeout', 'Ollama took too long to answer.', 'Try again. If it keeps failing, restart Ollama.');
    }

    throw new OllamaError('not-running', `Could not reach Ollama at ${url}.`, 'Start it with "ollama serve" or open the Ollama app, then try again.');
  }
}

async function sendJson<T>(path: string, body: object | null, model: string, timeoutMs: number, options: AskOptions): Promise<T> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const { status, text } = await send(path, body, signal, options, async (response) => ({ status: response.status, text: await response.text() }));
  let answer: unknown = null;

  try {
    answer = JSON.parse(text);
  } catch {
    // Not JSON: an error page, handled below.
  }

  if (status !== 200) {
    const error = (answer as { error?: unknown } | null)?.error;
    throw httpError(status, typeof error === 'string' ? error : text.slice(0, 200).trim(), model);
  }

  if (typeof answer !== 'object' || answer === null) {
    throw new OllamaError('failed', 'Ollama gave an answer this app does not understand.', 'Update Ollama and try again.');
  }

  return answer as T;
}

// Asks the judge. Throws an OllamaError, or the abort reason when `signal`
// stopped the request.
export async function ask(request: DecisionRequest, options: AskOptions = {}): Promise<Record<string, Answer>> {
  const body = { model: JUDGE.name, keep_alive: KEEP_ALIVE, ...request };
  const { answers } = await sendJson<{ answers?: Record<string, Answer> }>('/v1/systemone', body, JUDGE.name, TIMEOUT_MS, options);

  if (!answers) {
    throw new OllamaError('failed', 'Ollama gave an answer this app does not understand.', 'Update Ollama and try again.');
  }

  return answers;
}

export interface Message {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

// The writer runs on the processor (num_gpu 0), so that the judge can stay on a
// small graphics card. Ollama loads it again when these two change.
const WRITER_PLACE = { num_ctx: 4096, num_gpu: 0 };

// Loads the writer without writing, which can take long. Without it the first
// conversation would wait.
export async function loadWriter(options: AskOptions = {}): Promise<void> {
  await sendJson('/api/chat', { model: WRITER.name, keep_alive: KEEP_ALIVE, stream: false, messages: [], options: WRITER_PLACE }, WRITER.name, TIMEOUT_MS, options);
}

// Asks the writer.
export async function chat(messages: Message[], options: AskOptions & { maxTokens?: number; temperature?: number } = {}): Promise<string> {
  const body = {
    model: WRITER.name,
    keep_alive: KEEP_ALIVE,
    stream: false,
    think: false,
    messages,
    // The model's own presence penalty (1.5) makes it avoid words it has used, and
    // so invent wrong endings.
    options: { temperature: options.temperature ?? 0.3, presence_penalty: 0, num_predict: options.maxTokens ?? 80, ...WRITER_PLACE },
  };
  const { message } = await sendJson<{ message?: { content?: string } }>('/api/chat', body, WRITER.name, TIMEOUT_MS, options);
  return message?.content ?? '';
}

// Sends one tiny request, so the judge is in memory before the first reply.
export async function warmUp(options?: AskOptions): Promise<void> {
  await ask({ state: 'Hello', questions: { ready: { type: 'noul', instructions: 'Is this a greeting?' } } }, options);
}

export async function getVersion(options: AskOptions = {}): Promise<string> {
  const { version } = await sendJson<{ version?: unknown }>('/api/version', null, '', LOOK_TIMEOUT_MS, options);
  return String(version ?? '');
}

// A version we cannot read, or 0.0.0 (built from source), gets the benefit of
// the doubt: a real request still says so when it is too old.
export function isNewEnough(version: string): boolean {
  const found = version.match(/^v?(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number);

  if (!found || found.every((n) => n === 0)) {
    return true;
  }

  const needed = MIN_VERSION.split('.').map(Number);
  const i = needed.findIndex((n, k) => n !== found[k]);
  return i === -1 || found[i] > needed[i];
}

// Which of the two models are on this computer.
export async function installedModels(options: AskOptions = {}): Promise<string[]> {
  const { models } = await sendJson<{ models?: { name: string }[] }>('/api/tags', null, '', LOOK_TIMEOUT_MS, options);
  const names = new Set((models ?? []).map((m) => m.name));
  return [JUDGE.name, WRITER.name].filter((name) => names.has(name) || names.has(`${name}:latest`));
}

// Downloads a model. Ollama keeps what it has, so a stopped download goes on
// where it was. Progress is in bytes, over all the parts seen so far.
export async function pull(model: string, onProgress: (completed: number, total: number) => void, options: AskOptions = {}): Promise<void> {
  const fix = 'Check your internet connection and free disk space, then continue the download.';
  const parts = new Map<string, { completed: number; total: number }>();
  let started = false;
  let finished = false;

  const readLine = (line: string) => {
    if (!line.trim()) {
      return;
    }

    const { status, error, digest, completed = 0, total } = JSON.parse(line) as { status?: string; error?: string; digest?: string; completed?: number; total?: number };

    if (error) {
      throw /newer version of Ollama/i.test(error)
        ? new OllamaError('too-old', `Your Ollama is too old for "${model}".`, 'Update Ollama and try again.')
        : new OllamaError('download-failed', `The download stopped: ${error}`, fix);
    }

    finished ||= status === 'success';

    if (digest && total) {
      parts.set(digest, { completed, total });
      const all = [...parts.values()];
      onProgress(all.reduce((sum, p) => sum + p.completed, 0), all.reduce((sum, p) => sum + p.total, 0));
    }
  };

  // No time limit: a download can take hours. `options.signal` stops it.
  const signal = options.signal ?? new AbortController().signal;

  try {
    await send('/api/pull', { model }, signal, options, async (response) => {
      if (response.status !== 200 || !response.body) {
        const text = await response.text();
        throw new OllamaError('download-failed', `Ollama could not start the download (HTTP ${response.status}): ${text.slice(0, 200).trim()}`, fix);
      }

      started = true;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let rest = '';

      for (;;) {
        const { value, done } = await reader.read();
        const lines = (rest + decoder.decode(value, { stream: !done })).split('\n');
        rest = done ? '' : lines.pop()!;
        lines.forEach(readLine);

        if (done) {
          return;
        }
      }
    });
  } catch (error) {
    if (started && error instanceof OllamaError && error.kind === 'not-running') {
      throw new OllamaError('download-failed', 'The download was cut off.', fix);
    }

    throw error;
  }

  if (!finished) {
    throw new OllamaError('download-failed', 'The download stopped before it was complete.', fix);
  }
}

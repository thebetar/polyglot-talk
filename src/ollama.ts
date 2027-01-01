// Everything that talks to Ollama. No screen code in here, so that a setup
// screen (or another app around this one) can use it and react to the errors.

export const DEFAULT_BASE_URL = 'http://127.0.0.1:11434';

// The models the learner can choose from. The first one is the default.
export const MODELS = [
  { name: 'nemotron-3.5-decision:8b', note: 'most careful' },
  { name: 'd1', note: 'fastest' },
] as const;
export const DEFAULT_MODEL: string = MODELS[0].name;

const KEEP_ALIVE = '10m'; // how long Ollama keeps the model in memory
const TIMEOUT_MS = 180_000; // the first request also loads the model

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
  | 'not-a-decision-model'
  | 'timeout'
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

  if (status === 400 && message.includes('decision model')) {
    return new OllamaError('not-a-decision-model', `"${model}" is not a decision model.`, 'Choose another model in the menu.');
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

// Asks the decision model. Throws an OllamaError, or the abort reason when
// `signal` stopped the request.
export async function ask(model: string, request: DecisionRequest, options: AskOptions = {}): Promise<Record<string, Answer>> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const url = baseUrl;
  let status: number;
  let text: string;

  try {
    const response = await (options.fetch ?? fetch)(`${url}/v1/systemone`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, keep_alive: KEEP_ALIVE, ...request }),
      signal,
    });
    status = response.status;
    text = await response.text();
  } catch (error) {
    options.signal?.throwIfAborted();

    if (timeout.aborted) {
      throw new OllamaError('timeout', 'Ollama took too long to answer.', 'Try again. If it keeps failing, restart Ollama or choose a smaller model.');
    }

    throw new OllamaError('not-running', `Could not reach Ollama at ${url}.`, 'Start it with "ollama serve" or open the Ollama app, then try again.');
  }

  let body: { answers?: Record<string, Answer>; error?: unknown } | null = null;

  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: an error page, handled below.
  }

  if (status !== 200) {
    throw httpError(status, typeof body?.error === 'string' ? body.error : text.slice(0, 200).trim(), model);
  }

  if (!body?.answers) {
    throw new OllamaError('failed', 'Ollama gave an answer this app does not understand.', 'Update Ollama and try again.');
  }

  return body.answers;
}

// Sends one tiny request, so the model is in memory before the first reply.
export async function warmUp(model: string, options?: AskOptions): Promise<void> {
  await ask(model, { state: 'Hello', questions: { ready: { type: 'noul', instructions: 'Is this a greeting?' } } }, options);
}

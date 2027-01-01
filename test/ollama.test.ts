import { afterEach, describe, expect, it } from 'vitest';
import { ask, DEFAULT_BASE_URL, getBaseUrl, OllamaError, setBaseUrl } from '../src/ollama.ts';
import type { DecisionRequest } from '../src/ollama.ts';

const request: DecisionRequest = { state: 'Hi', questions: { a: { type: 'noul', instructions: 'Is this a greeting?' } } };

const reply = (status: number, body: unknown) =>
  (async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) as typeof fetch;

async function failure(fake: typeof fetch, timeoutMs?: number): Promise<OllamaError> {
  const error = await ask('d1', request, { fetch: fake, timeoutMs }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(OllamaError);
  return error as OllamaError;
}

// A server that never answers, but does stop when it is told to.
const hanging = ((_url: string, init: RequestInit) =>
  new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))) as typeof fetch;

afterEach(() => setBaseUrl(DEFAULT_BASE_URL));

describe('ask', () => {
  it('posts the request to the base URL, which can change while running', async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ answers: { a: { type: 'noul', noul: 0.9 } } }));
    }) as typeof fetch;

    expect(await ask('d1', request, { fetch: fake })).toEqual({ a: { type: 'noul', noul: 0.9 } });
    setBaseUrl('http://127.0.0.1:12000/');
    await ask('d1', request, { fetch: fake });

    expect(getBaseUrl()).toBe('http://127.0.0.1:12000');
    expect(calls.map((c) => c.url)).toEqual(['http://127.0.0.1:11434/v1/systemone', 'http://127.0.0.1:12000/v1/systemone']);
    expect(calls[0].body).toMatchObject({ model: 'd1', ...request });
    expect(calls[0].body.keep_alive).toBeTruthy();
  });

  // The bodies are what Ollama 0.40.24 really answers.
  it.each([
    [404, { error: "model 'd1' not found" }, 'model-missing', /ollama pull d1/],
    [404, '404 page not found', 'too-old', /Update Ollama/],
    [400, { error: 'model "d1" is not a llama.cpp decision model' }, 'not-a-decision-model', /another model/],
    [500, { error: 'llama-server process has terminated: exit status 1' }, 'too-old', /Update Ollama/],
    [500, { error: 'out of memory' }, 'failed', /Try again/],
    [200, 'not json', 'failed', /Update Ollama/],
    [200, {}, 'failed', /Update Ollama/],
  ])('turns HTTP %i %j into "%s"', async (status, body, kind, fix) => {
    const error = await failure(reply(status, body));
    expect(error.kind).toBe(kind);
    expect(error.fix).toMatch(fix);
  });

  it('says so when nothing answers', async () => {
    const error = await failure((async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch);
    expect(error.kind).toBe('not-running');
    expect(error.message).toContain(DEFAULT_BASE_URL);
  });

  it('gives up after the timeout', async () => {
    expect((await failure(hanging, 5)).kind).toBe('timeout');
  });

  it('does not report a stopped request as an Ollama problem', async () => {
    const controller = new AbortController();
    const pending = ask('d1', request, { fetch: hanging, signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

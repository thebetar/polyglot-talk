import { afterEach, describe, expect, it, vi } from 'vitest';
import { BOTH_SIZE, isNewEnough, JUDGE, OllamaError, pull, WRITER } from '../src/ollama.ts';
import { inspect, isReady, Setup } from '../src/setup.ts';

const first = JUDGE.name;
const second = WRITER.name;

// A small Ollama. `pull` gives the lines of the download, one by one.
interface Fake {
  running: boolean;
  version: string;
  models: string[];
  pull: (signal: AbortSignal) => AsyncGenerator<object>;
  calls: string[];
}

function fakeOllama(change: Partial<Fake> = {}) {
  const fake: Fake = {
    running: true,
    version: '0.40.24',
    models: [],
    calls: [],
    async *pull() {
      yield { status: 'success' };
    },
    ...change,
  };

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  const fetch = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    fake.calls.push(path);

    if (!fake.running) {
      throw new TypeError('Failed to fetch');
    }

    if (path === '/api/version') {
      return json({ version: fake.version });
    }

    if (path === '/api/tags') {
      return json({ models: fake.models.map((name) => ({ name })) });
    }

    if (path === '/v1/systemone') {
      return json({ answers: { ready: { type: 'noul', noul: 1 } } });
    }

    const { model } = JSON.parse(String(init!.body)) as { model: string };
    const lines = fake.pull(init!.signal!);

    return new Response(
      new ReadableStream({
        async pull(controller) {
          try {
            const { value, done } = await lines.next();

            if (done) {
              controller.close();
              return;
            }

            if ((value as { status?: string }).status === 'success') {
              fake.models.push(model.includes(':') ? model : `${model}:latest`);
            }

            controller.enqueue(new TextEncoder().encode(`${JSON.stringify(value)}\n`));
          } catch (error) {
            controller.error(error);
          }
        },
      }),
    );
  }) as typeof globalThis.fetch;

  return { fake, fetch };
}

const layer = (digest: string, completed: number, total: number) => ({ status: `pulling ${digest}`, digest, completed, total });
const stopped = (signal: AbortSignal) => new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));

function open(change?: Partial<Fake>) {
  const { fake, fetch } = fakeOllama(change);
  const onReady = vi.fn();
  const states: Setup['state'][] = [];
  const setup = new Setup({ fetch, onReady, onChange: (s) => states.push(s) });
  return { fake, setup, onReady, states };
}

afterEach(() => vi.useRealTimers());

it('says how big both models are together', () => {
  expect(parseFloat(BOTH_SIZE)).toBeCloseTo(parseFloat(JUDGE.size) + parseFloat(WRITER.size));
});

describe('isNewEnough', () => {
  it.each([
    ['0.40.4', true],
    ['0.40.24', true],
    ['0.41.0', true],
    ['1.0.0', true],
    ['0.40.4-rc1', true],
    ['0.0.0', true], // a build of Ollama's own source code
    ['0.40.3', false],
    ['0.9.9', false],
  ])('%s: %s', (version, expected) => {
    expect(isNewEnough(version)).toBe(expected);
  });
});

describe('inspect', () => {
  it('finds what is there', async () => {
    const found = await inspect({ fetch: fakeOllama({ models: [second, first, 'another:1b'] }).fetch });
    expect(found).toMatchObject({ ollama: 'ready', version: '0.40.24', newEnough: true, installed: [first, second] });
    expect(isReady(found)).toBe(true);
  });

  it.each<[string, Partial<Fake>, object]>([
    ['no Ollama', { running: false }, { ollama: 'missing', version: null, installed: [] }],
    ['an old Ollama', { version: '0.39.0', models: [first, second] }, { ollama: 'ready', version: '0.39.0', newEnough: false }],
    ['no model', { models: ['another:1b'] }, { ollama: 'ready', newEnough: true, installed: [] }],
    ['only the judge', { models: [first] }, { installed: [first] }],
    ['only the writer', { models: [second] }, { installed: [second] }],
  ])('is not ready with %s', async (_name, change, expected) => {
    const found = await inspect({ fetch: fakeOllama(change).fetch });
    expect(found).toMatchObject(expected);
    expect(isReady(found)).toBe(false);
  });
});

describe('pull', () => {
  it('adds up the progress of all the parts, also when lines are cut in two', async () => {
    const text = [layer('a', 0, 80), layer('a', 80, 80), layer('b', 10, 20), { status: 'success' }].map((l) => JSON.stringify(l)).join('\n');
    const bytes = new TextEncoder().encode(text);
    const fetch = (async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            for (let i = 0; i < bytes.length; i += 7) {
              controller.enqueue(bytes.slice(i, i + 7));
            }
            controller.close();
          },
        }),
      )) as typeof globalThis.fetch;
    const seen: [number, number][] = [];
    await pull(first, (completed, total) => seen.push([completed, total]), { fetch });
    expect(seen).toEqual([[0, 80], [80, 80], [90, 100]]);
  });

  it('says so when Ollama is too old for the model', async () => {
    const { fetch } = fakeOllama({
      async *pull() {
        yield { error: 'pull model manifest: 412: this model requires a newer version of Ollama' };
      },
    });
    await expect(pull(first, () => {}, { fetch })).rejects.toMatchObject({ kind: 'too-old' });
  });
});

describe('Setup', () => {
  it('keeps looking by itself until Ollama runs, and never downloads by itself', async () => {
    vi.useFakeTimers();
    const { fake, setup } = open({ running: false });
    setup.watch();
    await vi.advanceTimersByTimeAsync(0);
    expect(setup.state.ollama).toBe('missing');
    fake.running = true;
    await vi.advanceTimersByTimeAsync(3000);
    expect(setup.state).toMatchObject({ ollama: 'ready', newEnough: true, installed: [] });
    setup.close();
    const calls = fake.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fake.calls).toHaveLength(calls);
    expect(fake.calls).not.toContain('/api/pull');
  });

  it('downloads with progress, and loads the judge on start', async () => {
    const { fake, setup, onReady, states } = open({
      async *pull() {
        yield { status: 'pulling manifest' };
        yield layer('a', 25, 100);
        yield layer('a', 100, 100);
        yield { status: 'success' };
      },
    });
    await setup.check();
    await setup.start();
    expect(onReady).not.toHaveBeenCalled(); // there is nothing to start yet
    await setup.download(first);
    expect(states.map((s) => s.task)).toContainEqual({ kind: 'download', model: first, completed: 25, total: 100 });
    expect(setup.state).toMatchObject({ task: null, error: null, installed: [first] });
    await setup.start();
    expect(fake.calls).not.toContain('/v1/systemone'); // the writer is still missing
    await setup.download(second);
    expect(onReady).not.toHaveBeenCalled(); // not by itself
    await setup.start();
    expect(states.map((s) => s.task)).toContainEqual({ kind: 'load' });
    expect(fake.calls.at(-1)).toBe('/v1/systemone');
    expect(onReady).toHaveBeenCalledOnce();
  });

  it('never downloads a model that is already there', async () => {
    const { fake, setup } = open({ models: [first] }); // installed, but the screen did not look yet
    await setup.download(first);
    expect(fake.calls).not.toContain('/api/pull');
    expect(setup.state.installed).toEqual([first]);
  });

  it('can be cancelled, and goes on later', async () => {
    let attempt = 0;
    const { setup } = open({
      async *pull(signal) {
        if (attempt++ === 0) {
          yield layer('a', 40, 100);
          await stopped(signal);
        }
        yield layer('a', 60, 100);
        yield { status: 'success' };
      },
    });
    const pending = setup.download(first);
    await vi.waitFor(() => expect(setup.state.task).toMatchObject({ completed: 40 }));
    await setup.download(second); // one at a time
    setup.cancel();
    await pending;
    expect(setup.state).toMatchObject({ task: null, error: null, paused: { model: first, percent: 40 } });
    await setup.download(first);
    expect(setup.state).toMatchObject({ paused: null, installed: [first] });
  });

  it.each<[string, Fake['pull']]>([
    [
      'the connection breaks',
      async function* () {
        yield layer('a', 40, 100);
        throw new TypeError('network error');
      },
    ],
    [
      'the download ends too early',
      async function* () {
        yield layer('a', 40, 100);
      },
    ],
    [
      'Ollama reports an error',
      async function* () {
        yield layer('a', 40, 100);
        yield { error: 'no space left on device' };
      },
    ],
  ])('keeps its place when %s', async (_name, lines) => {
    const { setup } = open({ pull: lines });
    await setup.download(first);
    expect(setup.state.error).toBeInstanceOf(OllamaError);
    expect(setup.state).toMatchObject({ task: null, paused: { model: first, percent: 40 }, error: { kind: 'download-failed' } });
  });

  it('ignores everything after it was closed', async () => {
    const { setup, onReady, states } = open({
      async *pull(signal) {
        yield layer('a', 40, 100);
        await stopped(signal);
      },
    });
    const pending = setup.download(first);
    await vi.waitFor(() => expect(setup.state.task).toMatchObject({ completed: 40 }));
    setup.close();
    const count = states.length;
    await pending;
    expect(states).toHaveLength(count);
    expect(onReady).not.toHaveBeenCalled();
  });
});

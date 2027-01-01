import { createSignal, Match, onCleanup, onMount, Show, Switch } from 'solid-js';
import type { JSX } from 'solid-js';
import { getBaseUrl, JUDGE, MIN_VERSION, OllamaError, WRITER } from '../ollama.ts';
import { hasWriter, isReady, Setup } from '../setup.ts';

interface Props {
  onReady: (hasWriter: boolean) => void;
  onBack?: (hasWriter: boolean) => void; // only when there is a working menu to go back to
}

type StepState = 'done' | 'needs you' | 'optional' | 'busy' | 'later';

export function SetupScreen(props: Props) {
  const setup = new Setup({ onReady: () => props.onReady(hasWriter(setup.state)), onChange: (next) => setState(next) });
  const [state, setState] = createSignal(setup.state);

  const running = () => state().ollama === 'ready';
  const usable = () => running() && state().newEnough;
  const task = () => state().task;
  const download = (model: string) => {
    const current = task();
    return current?.kind === 'download' && current.model === model ? current : null;
  };

  let heading!: HTMLHeadingElement;

  onMount(() => {
    heading.focus();
    setup.watch();
  });
  onCleanup(() => setup.close());

  const runningStep = (): StepState => (running() ? 'done' : state().ollama === 'checking' ? 'busy' : 'needs you');
  const versionStep = (): StepState => (!running() ? 'later' : state().newEnough ? 'done' : 'needs you');
  const modelStep = (model: string, missing: StepState): StepState => {
    if (!usable()) {
      return 'later';
    }
    return download(model) ? 'busy' : state().installed.includes(model) ? 'done' : missing;
  };

  // The button or the progress of one model.
  const Download = (model: { name: string; size: string }) => (
    <Show when={usable() && !state().installed.includes(model.name)}>
      <Show
        when={download(model.name)}
        fallback={
          <button
            type="button"
            class={model.name === JUDGE.name ? 'primary' : undefined}
            aria-disabled={Boolean(task())}
            onClick={() => void setup.download(model.name)}
          >
            {state().paused?.model === model.name ? `Continue the download at ${state().paused!.percent}%` : `Download (${model.size})`}
          </button>
        }
      >
        {(current) => {
          const percent = () => Math.floor((100 * current().completed) / (current().total || 1));
          return (
            <>
              <label class="download">
                Downloading: {percent()}%
                <progress max="100" value={percent()} />
              </label>
              <button type="button" onClick={() => setup.cancel()}>
                Cancel
              </button>
            </>
          );
        }}
      </Show>
    </Show>
  );

  return (
    <main class="setup">
      <Show when={props.onBack}>
        <button type="button" class="quiet back" onClick={() => props.onBack?.(hasWriter(state()))}>
          <span aria-hidden="true">← </span>Back
        </button>
      </Show>
      <h1 ref={heading} tabindex="-1">
        Set up Polyglot Talk
      </h1>
      <p class="intro">The models run on your own computer. What you type stays here.</p>

      <ol class="steps">
        <Step title="Ollama is running" state={runningStep()}>
          <Show when={state().ollama === 'missing'}>
            <p>Ollama is the free program that runs the models. This page looks for it at {getBaseUrl()} every few seconds.</p>
            <ul>
              <li>
                Not installed yet? Get it at{' '}
                <a href="https://ollama.com/download" target="_blank" rel="noreferrer">
                  ollama.com/download
                </a>
                .
              </li>
              <li>
                Installed? Open the Ollama app, or run <code>ollama serve</code> in a terminal.
              </li>
            </ul>
          </Show>
        </Step>

        <Step title="Ollama is new enough" state={versionStep()}>
          <Show when={versionStep() === 'needs you'}>
            <p>
              You have version {state().version}. This app needs {MIN_VERSION} or later. Install the newest version from{' '}
              <a href="https://ollama.com/download" target="_blank" rel="noreferrer">
                ollama.com/download
              </a>{' '}
              over the old one, and start it again.
            </p>
          </Show>
        </Step>

        <Step title="The judge is installed" state={modelStep(JUDGE.name, 'needs you')}>
          <p class="about">{JUDGE.name} checks your replies and decides when a conversation is done.</p>
          {Download(JUDGE)}
        </Step>

        <Step title="The writer is installed" state={modelStep(WRITER.name, 'optional')}>
          <p class="about">
            {WRITER.name} writes the other person's lines, so that they react to what you say. It needs about 9 GB of free memory. Without it you practise
            with fixed lines.
          </p>
          {Download(WRITER)}
        </Step>
      </ol>

      <Show when={state().error}>
        {(problem) => (
          <div class="problem" role="alert">
            <ProblemText problem={problem()} fallback="Something went wrong." />
          </div>
        )}
      </Show>

      <Switch>
        <Match when={task()?.kind === 'load'}>
          <p role="status">Loading the judge. This can take half a minute.</p>
        </Match>
        <Match when={isReady(state())}>
          <button type="button" class="primary" aria-disabled={Boolean(task())} onClick={() => void setup.start()}>
            Start practising
          </button>
        </Match>
      </Switch>
    </main>
  );
}

function Step(props: { title: string; state: StepState; children?: JSX.Element }) {
  return (
    <li>
      <h2>
        {props.title}{' '}
        <span class="step-state" classList={{ done: props.state === 'done', needed: props.state === 'needs you' }}>
          {{ done: 'Done', 'needs you': 'Needs you', optional: 'Optional', busy: 'Busy…', later: 'Later' }[props.state]}
        </span>
      </h2>
      {props.children}
    </li>
  );
}

export function ProblemText(props: { problem: unknown; fallback: string }) {
  const known = () => (props.problem instanceof OllamaError ? props.problem : null);

  return (
    <div>
      <p>
        <strong>{known()?.message ?? props.fallback}</strong>
      </p>
      <p>{known()?.fix ?? 'Try again.'}</p>
    </div>
  );
}

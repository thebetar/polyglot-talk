import { createEffect, createSignal, createUniqueId, For, Match, onCleanup, onMount, Show, Switch } from 'solid-js';
import { INSTRUCTIONS, pictureUrl } from '../conversations.ts';
import { checkProgress, judge } from '../judge.ts';
import type { RetryReason, Verdict } from '../judge.ts';
import { OllamaError, warmUp } from '../ollama.ts';
import { historyOf, Session } from '../session.ts';
import type { Entry, Line, SessionState } from '../session.ts';
import type { Conversation, Language } from '../types.ts';
import { translateLine, Writer, writeExample } from '../writer.ts';
import { ProblemText } from './Setup.tsx';

const LANGUAGE_NAMES: Record<Language, string> = { en: 'English', nl: 'Dutch', pl: 'Polish' };
const WRITING: Record<Language, string> = { en: 'Writing…', nl: 'Aan het typen…', pl: 'Pisze…' };
const SLOW_MS = { judge: 2500, writer: 7000 }; // after this long, the model is probably still loading

interface Props {
  conversation: Conversation;
  free: boolean; // the writer writes the lines
  onFinish: () => void;
  onAgain: () => void;
  onLeave: () => void;
  onSetup: () => void;
}

export function Dialogue(props: Props) {
  // One dialogue belongs to one conversation and one way of playing it.
  const { conversation } = props;
  const { id, language, scene, turns } = conversation;
  const picture = conversation.picture?.description;
  const leaving = new AbortController();
  const writer = props.free ? new Writer(conversation, INSTRUCTIONS, { signal: leaving.signal }) : null;

  const session = new Session(
    conversation,
    {
      judge: async (line, reply, signal) => (await judge({ language, scene, say: line.say, goal: line.turn?.goal, picture, reply }, { signal })).verdict,
      free: writer
        ? {
            doneWhen: INSTRUCTIONS.briefs.get(id)?.doneWhen ?? [],
            progress: (history, open, signal) => checkProgress(scene, history, open, { signal }),
            next: (history, open) => writer.next(history, open),
            close: (history) => writer.close(history),
          }
        : undefined,
    },
    follow,
  );
  const [state, setState] = createSignal(session.state);
  const [warming, setWarming] = createSignal(false);
  const [warmUpError, setWarmUpError] = createSignal<unknown>(null);
  const [slow, setSlow] = createSignal(false);
  const [hint, setHint] = createSignal('');
  const [example, setExample] = createSignal<string | null>(null);
  const [announced, setAnnounced] = createSignal<{ verdict?: string; line?: string }>({});

  const phase = () => state().phase;
  const finished = () => phase() === 'finished';
  const free = () => state().position === null;
  const error = () => state().error ?? warmUpError();
  const replies = () => state().counts.good + state().counts.mistakes;

  let input!: HTMLInputElement;
  let transcript!: HTMLDivElement;
  let summary: HTMLDivElement | undefined;

  async function prepare() {
    setWarmUpError(null);
    setWarming(true);
    // Only a head start: when the writer fails, the first line says so.
    writer?.warmUp(session.state.line.say).catch(() => {});

    try {
      await warmUp({ signal: leaving.signal });
    } catch (problem) {
      if (!leaving.signal.aborted) {
        setWarmUpError(problem);
      }
    } finally {
      setWarming(false);
    }
  }

  onMount(() => {
    input.focus();
    void prepare();
  });

  onCleanup(() => {
    session.close();
    leaving.abort();
  });

  const waitingFor = () => (phase() === 'checking' || warming() ? 'judge' : phase() === 'writing' ? 'writer' : null);

  createEffect(() => {
    setSlow(false);
    const model = waitingFor();

    if (model) {
      const timer = setTimeout(() => setSlow(true), SLOW_MS[model]);
      onCleanup(() => clearTimeout(timer));
    }
  });

  const status = () => {
    if (slow() && waitingFor() === 'judge') {
      return 'Loading the model. The first time can take half a minute.';
    }
    return slow() && waitingFor() === 'writer' ? 'This line takes a bit longer.' : hint();
  };

  // Keep the newest line in view, also when a phone keyboard takes half the screen.
  const scrollToEnd = () => transcript.scrollTo({ top: transcript.scrollHeight });

  createEffect(() => {
    state();
    error();
    requestAnimationFrame(scrollToEnd);
  });

  onMount(() => {
    const observer = new ResizeObserver(scrollToEnd);
    observer.observe(transcript);
    onCleanup(() => observer.disconnect());
  });

  // Reacts to what is new since the last state.
  function follow(next: SessionState) {
    const before = state();
    setState(next);

    for (const entry of next.entries.filter((e) => !before.entries.includes(e))) {
      if (entry.kind === 'line') {
        setExample(null);
        setAnnounced({ ...announced(), line: entry.line.say });
      } else if (entry.kind === 'skipped') {
        setAnnounced({ verdict: 'Skipped.' });
      } else if (entry.verdict) {
        setAnnounced({ verdict: verdictText(entry.verdict, language) });

        if (entry.verdict.result === 'retry') {
          queueMicrotask(() => input.select());
        } else {
          input.value = '';
          setExample(null);
        }
      }
    }

    if (next.phase === 'finished' && before.phase !== 'finished') {
      props.onFinish();
      summary?.focus();
    }
  }

  function send(event?: Event) {
    event?.preventDefault();

    if (phase() !== 'ready') {
      return;
    }

    const text = input.value.trim();
    input.focus();

    if (!text) {
      setHint('Type a reply first.');
      return;
    }

    setHint('');
    setWarmUpError(null);
    void session.send(text);
  }

  function skip() {
    if (phase() === 'ready') {
      setHint('');
      input.value = '';
      input.focus();
      void session.skip();
    }
  }

  async function toggleExample() {
    if (example() !== null) {
      setExample(null);
      return;
    }

    const { line, entries } = state();

    if (line.turn) {
      setExample(line.turn.example);
      return;
    }

    setHint('Writing an example…');

    try {
      const text = await writeExample(conversation, historyOf(entries), { signal: leaving.signal });

      if (state().line === line && phase() !== 'writing') {
        setExample(text);
      }
      setHint('');
    } catch {
      setHint('That did not work. Try again.');
    }
  }

  const tryAgain = () => (phase() === 'stuck' ? void session.resume() : input.value.trim() ? send() : void prepare());

  return (
    <main class="dialogue">
      <header>
        <button type="button" class="quiet" onClick={() => props.onLeave()}>
          <span aria-hidden="true">← </span>Back
        </button>
        <h1 lang={language}>{conversation.title}</h1>
        <span class="count">
          <Show when={!free()} fallback={replies() > 0 && `${replies()} ${replies() === 1 ? 'reply' : 'replies'}`}>
            {state().position! + 1} of {turns.length}
          </Show>
        </span>
      </header>

      <Show when={conversation.picture}>{(picture) => <img class="picture" src={pictureUrl(picture().file)} alt={picture().alt} />}</Show>

      <div class="transcript" ref={transcript} tabindex="0" role="group" aria-label="Dialogue">
        <For each={state().entries}>{(entry) => <EntryView entry={entry} language={language} />}</For>

        <Show when={phase() === 'writing'}>
          <div class="theirs">
            <p class="bubble writing" lang={language}>
              {WRITING[language]}
            </p>
          </div>
        </Show>

        <Show when={finished()}>
          <div class="summary" ref={(element) => (summary = element)} tabindex="-1">
            <h2>Finished</h2>
            <p>{summaryText(state().counts)}</p>
            <p class="note">The model checks whether a reply works, not every detail. It can miss grammar mistakes.</p>
            <div class="actions">
              <button type="button" class="primary" onClick={() => props.onAgain()}>
                Again
              </button>
              <button type="button" onClick={() => props.onLeave()}>
                Back to the menu
              </button>
            </div>
          </div>
        </Show>

        <Show when={error()}>
          {(problem) => (
            <div class="problem" role="alert">
              <ProblemText problem={problem()} fallback="Something went wrong while checking your reply." />
              <div class="actions">
                <button type="button" onClick={tryAgain}>
                  Try again
                </button>
                <Show when={phase() === 'stuck'}>
                  <button type="button" onClick={() => session.useFixedLines()}>
                    Go on with fixed lines
                  </button>
                </Show>
                <Show when={needsSetup(problem())}>
                  <button type="button" onClick={() => props.onSetup()}>
                    Open the setup
                  </button>
                </Show>
              </div>
            </div>
          )}
        </Show>
      </div>

      <div class="visually-hidden" aria-live="polite">
        <p>{announced().verdict}</p>
        <p lang={language}>{phase() === 'writing' ? WRITING[language] : announced().line}</p>
      </div>

      <Show when={!finished()}>
        <form class="composer" onSubmit={send}>
          <p class="status" role="status">
            {status()}
          </p>

          <Show when={example() !== null}>
            <p class="example">
              Example: <span lang={language}>{example()}</span>
            </p>
          </Show>

          <div class="row">
            <input
              ref={input}
              type="text"
              lang={language}
              aria-label={`Your reply in ${LANGUAGE_NAMES[language]}`}
              placeholder={`Reply in ${LANGUAGE_NAMES[language]}`}
              autocomplete="off"
              spellcheck={false}
              maxlength="300"
              readOnly={phase() === 'checking'}
              onInput={() => setHint('')}
            />
            <button type="submit" class="primary" aria-disabled={phase() !== 'ready'}>
              Send
            </button>
          </div>

          <div class="row extras">
            <button type="button" class="quiet" aria-expanded={example() !== null} aria-disabled={phase() !== 'ready'} onClick={() => phase() === 'ready' && void toggleExample()}>
              {example() !== null ? 'Hide the example answer' : 'Show an example answer'}
            </button>
            <button type="button" class="quiet" aria-disabled={phase() !== 'ready'} onClick={skip}>
              Skip
            </button>
          </div>
        </form>
      </Show>
    </main>
  );
}

// Trying again does not help with these; the setup screen does.
const needsSetup = (problem: unknown) => problem instanceof OllamaError && ['model-missing', 'too-old'].includes(problem.kind);

function EntryView(props: { entry: Entry; language: Language }) {
  const { entry } = props; // an entry never changes, a new one takes its place

  return (
    <Switch>
      <Match when={entry.kind === 'line'}>
        <LineView line={entry.line} language={props.language} />
      </Match>
      <Match when={entry.kind === 'reply' && entry}>
        {(reply) => (
          <div class="mine">
            <p class="bubble" lang={props.language}>
              {reply().text}
            </p>
            <Show when={reply().verdict} fallback={<p class="verdict">Checking…</p>}>
              {(verdict) => (
                <p class={`verdict ${verdict().result}`}>
                  {verdictText(verdict(), props.language)}
                  <Show when={verdict().result === 'mistakes' && entry.line.turn}>
                    {' '}
                    For example: <span lang={props.language}>{entry.line.turn!.example}</span>
                  </Show>
                </p>
              )}
            </Show>
          </div>
        )}
      </Match>
      <Match when={entry.kind === 'skipped'}>
        <p class="skipped">
          Skipped.
          <Show when={entry.line.turn}>
            {' '}
            For example: <span lang={props.language}>{entry.line.turn!.example}</span>
          </Show>
        </p>
      </Match>
    </Switch>
  );
}

function LineView(props: { line: Line; language: Language }) {
  const [open, setOpen] = createSignal(false);
  const [written, setWritten] = createSignal(''); // for a line that came from the writer
  const id = createUniqueId();
  const leaving = new AbortController();
  onCleanup(() => leaving.abort());

  const translation = () => props.line.turn?.translation ?? written();

  async function toggle() {
    setOpen(!open());

    if (open() && !translation()) {
      setWritten('Translating…');

      try {
        setWritten(await translateLine(props.language, props.line.say, props.line.before, { signal: leaving.signal }));
      } catch {
        setWritten('');
        setOpen(false);
      }
    }
  }

  return (
    <div class="theirs">
      <p class="bubble" lang={props.language}>
        {props.line.say}
      </p>
      <Show when={props.language !== 'en'}>
        <button type="button" class="quiet small" aria-expanded={open()} aria-controls={id} onClick={() => void toggle()}>
          {open() ? 'Hide translation' : 'Translate'}
        </button>
        <p id={id} class="translation" hidden={!open()}>
          {translation()}
        </p>
      </Show>
    </div>
  );
}

function retryText(reason: RetryReason, language: Language): string {
  const name = LANGUAGE_NAMES[language];

  switch (reason) {
    case 'empty':
      return 'Type a reply first.';
    case 'echo':
      return 'That only repeats the line. Give an answer to it.';
    case 'language':
      return `I think that is another language. Can you say it in ${name}?`;
    case 'fit':
      return "I don't see how that answers it. Try it another way?";
    case 'form':
      return "I don't quite understand. Try it more simply?";
  }
}

function verdictText(verdict: Verdict, language: Language): string {
  if (verdict.result === 'retry') {
    return retryText(verdict.reason, language);
  }

  // Not "Correct!": the model misses many small grammar mistakes (see README).
  return verdict.result === 'good' ? 'That works!' : 'Understandable, with mistakes.';
}

function summaryText({ good, mistakes, skipped }: { good: number; mistakes: number; skipped: number }): string {
  const parts = [`${good} went well`, mistakes ? `${mistakes} with mistakes` : '', skipped ? `${skipped} skipped` : ''];
  return `${good + mistakes + skipped} lines: ${parts.filter(Boolean).join(', ')}.`;
}

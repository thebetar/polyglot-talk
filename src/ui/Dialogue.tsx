import { createEffect, createSignal, createUniqueId, For, Match, onCleanup, onMount, Show, Switch } from 'solid-js';
import { INSTRUCTIONS, pictureUrl } from '../conversations.ts';
import { checkProgress, judge } from '../judge.ts';
import type { RetryReason, Verdict } from '../judge.ts';
import { OllamaError, warmUp } from '../ollama.ts';
import { historyOf, Session } from '../session.ts';
import type { Entry, Line, SessionState } from '../session.ts';
import { suggest } from '../tip.ts';
import type { Conversation, Language } from '../types.ts';
import { translateLine, Writer, writeExample } from '../writer.ts';
import { ProblemText } from './Setup.tsx';
import { typing, WAITING_WORDS } from './typing.ts';

const LANGUAGE_NAMES: Record<Language, string> = { en: 'English', nl: 'Dutch', pl: 'Polish' };
const TIP = 'Better:';
const SLOW_MS = { judge: 6000, writer: 14_000 }; // a normal answer takes less

interface Props {
  conversation: Conversation;
  onFinish: () => void;
  onAgain: () => void;
  onLeave: () => void;
  onSetup: () => void;
}

export function Dialogue(props: Props) {
  // One dialogue belongs to one conversation.
  const { conversation } = props;
  const { id, language, scene } = conversation;
  const picture = conversation.picture?.description;
  const leaving = new AbortController();
  const writer = new Writer(conversation, INSTRUCTIONS, { signal: leaving.signal });

  const session = new Session(
    conversation.opening,
    {
      judge: async (line, reply, signal) => (await judge({ language, scene, say: line.say, picture, reply }, { signal })).verdict,
      doneWhen: INSTRUCTIONS.briefs.get(id)?.doneWhen ?? [],
      progress: (history, open, signal) => checkProgress(scene, history, open, { signal }),
      next: (history, direction) => writer.next(history, direction),
      close: (history, waiting) => writer.close(history, waiting),
      tip: (line, reply, mistake, signal) => suggest(language, line.say, reply, mistake, { signal }),
    },
    follow,
  );
  const [state, setState] = createSignal(session.state);
  const [warming, setWarming] = createSignal(false);
  const [warmUpError, setWarmUpError] = createSignal<unknown>(null);
  const [writerReady, setWriterReady] = createSignal(false); // it is loaded and has read the instructions
  const [slow, setSlow] = createSignal(false);
  const [hint, setHint] = createSignal('');
  const [example, setExample] = createSignal<string | null>(null);
  const [announced, setAnnounced] = createSignal<{ verdict?: string; line?: string; tip?: string }>({});

  const phase = () => state().phase;
  const finished = () => phase() === 'finished';
  const error = () => state().error ?? warmUpError();
  const replies = () => state().counts.good;

  let input!: HTMLInputElement;
  let transcript!: HTMLDivElement;
  let summary: HTMLDivElement | undefined;

  async function prepare() {
    setWarmUpError(null);
    setWarming(true);
    // Only a head start: when the writer fails, the first line says so.
    writer
      .warmUp(session.state.line.say)
      .catch(() => {})
      .finally(() => setWriterReady(true));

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

    if (slow() && waitingFor() === 'writer') {
      return writerReady() ? 'This line takes a bit longer.' : 'The writer is still loading. Only the first line takes this long.';
    }

    return hint();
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
        setAnnounced({ verdict: verdictText(entry.verdict, conversation) });

        if (entry.verdict.result === 'retry') {
          queueMicrotask(() => input.select());
        } else {
          input.value = '';
          setExample(null);
        }
      }
    }

    for (const [place, tip] of Object.entries(next.tips)) {
      if (!(place in before.tips)) {
        setAnnounced({ ...announced(), tip });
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

    if (line.example) {
      setExample(line.example);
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
          <Show when={replies() > 0}>
            {replies()} {replies() === 1 ? 'reply' : 'replies'}
          </Show>
        </span>
      </header>

      <Show when={conversation.picture}>{(picture) => <img class="picture" src={pictureUrl(picture().file)} alt={picture().alt} />}</Show>

      <div class="transcript" ref={transcript} tabindex="0" role="group" aria-label="Dialogue">
        <For each={state().entries}>{(entry, i) => <EntryView entry={entry} tip={state().tips[i()]} conversation={conversation} />}</For>

        <Show when={phase() === 'writing'}>
          <div class="theirs">
            <WritingBubble language={language} />
          </div>
        </Show>

        <Show when={finished()}>
          <div class="summary" ref={(element) => (summary = element)} tabindex="-1">
            <h2>Finished</h2>
            <p>{summaryText(state().counts)}</p>
            <p class="note">The grey tips come from a small model. It misses some mistakes, and a tip can be wrong.</p>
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
        <p>
          <Show when={announced().tip}>
            {TIP} <span lang={language}>{announced().tip}</span>
          </Show>
        </p>
        <p lang={language}>{phase() === 'writing' ? `${WAITING_WORDS[language][0]}…` : announced().line}</p>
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

function EntryView(props: { entry: Entry; tip?: string; conversation: Conversation }) {
  const { language } = props.conversation;
  const { entry } = props; // an entry never changes, a new one takes its place

  return (
    <Switch>
      <Match when={entry.kind === 'line'}>
        <LineView line={entry.line} language={language} />
      </Match>
      <Match when={entry.kind === 'reply' && entry}>
        {(reply) => (
          <div class="mine">
            <p class="bubble" lang={language}>
              {reply().text}
            </p>
            <Show when={reply().verdict} fallback={<p class="verdict">Checking…</p>}>
              {(verdict) => (
                <p class={`verdict ${verdict().result}`}>{verdictText(verdict(), props.conversation)}</p>
              )}
            </Show>
            <Show when={props.tip}>
              <p class="tip">
                {TIP} <span lang={language}>{props.tip}</span>
              </p>
            </Show>
          </div>
        )}
      </Match>
      <Match when={entry.kind === 'skipped'}>
        <p class="skipped">
          Skipped.
          <Show when={entry.line.example}>
            {' '}
            For example: <span lang={language}>{entry.line.example}</span>
          </Show>
        </p>
      </Match>
    </Switch>
  );
}

// Hidden for screen readers: they hear one constant text from the live region.
function WritingBubble(props: { language: Language }) {
  const constant = `${WAITING_WORDS[props.language][0]}…`;
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  const [text, setText] = createSignal(constant);
  let timer: ReturnType<typeof setTimeout> | undefined;

  function start() {
    clearTimeout(timer);

    if (calm.matches) {
      setText(constant);
      return;
    }

    const frames = typing(props.language);
    const step = () => {
      const { text, ms } = frames.next().value;
      setText(text);
      timer = setTimeout(step, ms);
    };
    step();
  }

  onMount(() => {
    start();
    calm.addEventListener('change', start);
  });
  onCleanup(() => {
    clearTimeout(timer);
    calm.removeEventListener('change', start);
  });

  return (
    <p class="bubble writing" lang={props.language} aria-hidden="true">
      {text()}
      <span class="caret" />
    </p>
  );
}

function LineView(props: { line: Line; language: Language }) {
  const [open, setOpen] = createSignal(false);
  const [written, setWritten] = createSignal(''); // for a line that came from the writer
  const id = createUniqueId();
  const leaving = new AbortController();
  onCleanup(() => leaving.abort());

  const translation = () => props.line.translation ?? written();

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

function retryText(reason: RetryReason, { language, picture }: Conversation): string {
  const name = LANGUAGE_NAMES[language];

  switch (reason) {
    case 'empty':
      return 'Type a reply first.';
    case 'echo':
      return 'That only repeats the line. Give an answer to it.';
    case 'language':
      return `I think that is another language. Can you say it in ${name}?`;
    case 'fit':
      return picture ? 'That does not seem to fit the picture. Take another look?' : "I don't see how that answers it. Try it another way?";
    case 'form':
      return "I don't quite understand. Try it more simply?";
  }
}

function verdictText(verdict: Verdict, conversation: Conversation): string {
  if (verdict.result === 'retry') {
    return retryText(verdict.reason, conversation);
  }

  // Also with a mistake in it: then a tip follows. Not "Correct!", because the
  // model misses some mistakes (see README).
  return 'That works!';
}

function summaryText({ good, skipped }: SessionState['counts']): string {
  return `${good + skipped} lines: ${good} went well${skipped ? `, ${skipped} skipped` : ''}.`;
}

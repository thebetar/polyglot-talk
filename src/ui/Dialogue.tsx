import { createEffect, createSignal, createUniqueId, For, Match, onCleanup, onMount, Show, Switch } from 'solid-js';
import { pictureUrl } from '../conversations.ts';
import { judge } from '../judge.ts';
import type { RetryReason, Verdict } from '../judge.ts';
import { OllamaError, warmUp } from '../ollama.ts';
import { Session } from '../session.ts';
import type { Entry } from '../session.ts';
import type { Conversation, Language, Turn } from '../types.ts';

const LANGUAGE_NAMES: Record<Language, string> = { en: 'English', nl: 'Dutch', pl: 'Polish' };
const SLOW_MS = 2500; // after this long, the model is probably still loading

interface Props {
  conversation: Conversation;
  model: string;
  onFinish: () => void;
  onAgain: () => void;
  onLeave: () => void;
}

export function Dialogue(props: Props) {
  // One dialogue belongs to one conversation and one model.
  const { conversation, model } = props;
  const { language, turns } = conversation;
  const leaving = new AbortController();

  const session = new Session(
    conversation,
    async (turn, reply, signal) => {
      const input = { language, scene: conversation.scene, say: turn.say, goal: turn.goal, picture: conversation.picture?.description, reply };
      return (await judge(model, input, { signal })).verdict;
    },
    (next) => setState(next),
  );
  const [state, setState] = createSignal(session.state);
  const [warming, setWarming] = createSignal(false);
  const [warmUpError, setWarmUpError] = createSignal<unknown>(null);
  const [slow, setSlow] = createSignal(false);
  const [hint, setHint] = createSignal('');
  const [showExample, setShowExample] = createSignal(false);
  const [announced, setAnnounced] = createSignal<{ verdict: string; line?: string }>({ verdict: '' });

  const turn = () => turns[state().turn];
  const checking = () => state().phase === 'checking';
  const finished = () => state().phase === 'finished';
  const error = () => state().error ?? warmUpError();
  const waiting = () => checking() || warming();

  let input!: HTMLInputElement;
  let transcript!: HTMLDivElement;
  let summary: HTMLDivElement | undefined;

  async function prepare() {
    setWarmUpError(null);
    setWarming(true);

    try {
      await warmUp(model, { signal: leaving.signal });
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

  createEffect(() => {
    setSlow(false);

    if (waiting()) {
      const timer = setTimeout(() => setSlow(true), SLOW_MS);
      onCleanup(() => clearTimeout(timer));
    }
  });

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

  function afterTurn() {
    setShowExample(false);
    input.value = '';

    if (finished()) {
      props.onFinish();
      summary?.focus();
    } else {
      input.focus();
    }
  }

  async function send(event?: Event) {
    event?.preventDefault();

    if (checking()) {
      return;
    }

    const text = input.value.trim();

    if (!text) {
      setHint('Type a reply first.');
      input.focus();
      return;
    }

    setHint('');
    setWarmUpError(null);
    const answered = turn();
    const verdict = await session.send(text);

    if (!verdict) {
      return; // it failed (the reply stays in the box) or the learner left
    }

    setAnnounced({ verdict: verdictText(verdict, answered, language), line: verdict.result !== 'retry' && !finished() ? turn().say : undefined });

    if (verdict.result === 'retry') {
      input.focus();
      input.select();
    } else {
      afterTurn();
    }
  }

  function skip() {
    setHint('');
    session.skip();
    setAnnounced({ verdict: 'Skipped.', line: finished() ? undefined : turn().say });
    afterTurn();
  }

  const tryAgain = () => (input.value.trim() ? void send() : void prepare());

  return (
    <main class="dialogue">
      <header>
        <button type="button" class="quiet" onClick={() => props.onLeave()}>
          <span aria-hidden="true">← </span>Back
        </button>
        <h1 lang={language}>{conversation.title}</h1>
        <span class="count">
          {state().turn + 1} of {turns.length}
        </span>
      </header>

      <Show when={conversation.picture}>{(picture) => <img class="picture" src={pictureUrl(picture().file)} alt={picture().alt} />}</Show>

      <div class="transcript" ref={transcript} tabindex="0" role="group" aria-label="Dialogue">
        <For each={state().entries}>{(entry) => <EntryView entry={entry} language={language} />}</For>

        <Show when={finished()}>
          <div class="summary" ref={(element) => (summary = element)} tabindex="-1">
            <h2>Finished</h2>
            <p>{summaryText(state().counts)}</p>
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
              <ProblemText problem={problem()} />
              <button type="button" onClick={tryAgain}>
                Try again
              </button>
            </div>
          )}
        </Show>
      </div>

      <div class="visually-hidden" aria-live="polite">
        <p>{announced().verdict}</p>
        <p lang={language}>{announced().line}</p>
      </div>

      <Show when={!finished()}>
        <form class="composer" onSubmit={send}>
          <p class="status" role="status">
            {waiting() && slow() ? 'Loading the model. The first time can take half a minute.' : hint()}
          </p>

          <Show when={showExample()}>
            <p class="example">
              Example: <span lang={language}>{turn().example}</span>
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
              readOnly={checking()}
              onInput={() => setHint('')}
            />
            <button type="submit" class="primary" aria-disabled={checking()}>
              Send
            </button>
          </div>

          <div class="row extras">
            <button type="button" class="quiet" aria-expanded={showExample()} onClick={() => setShowExample(!showExample())}>
              {showExample() ? 'Hide the example answer' : 'Show an example answer'}
            </button>
            <button type="button" class="quiet" aria-disabled={checking()} onClick={() => !checking() && skip()}>
              Skip
            </button>
          </div>
        </form>
      </Show>
    </main>
  );
}

function EntryView(props: { entry: Entry; language: Language }) {
  const { entry } = props; // an entry never changes, a new one takes its place

  return (
    <Switch>
      <Match when={entry.kind === 'line'}>
        <Line turn={entry.turn} language={props.language} />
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
                  {verdictText(verdict(), entry.turn, props.language, false)}
                  <Show when={verdict().result === 'mistakes'}>
                    <span lang={props.language}>{entry.turn.example}</span>
                  </Show>
                </p>
              )}
            </Show>
          </div>
        )}
      </Match>
      <Match when={entry.kind === 'skipped'}>
        <p class="skipped">
          Skipped. For example: <span lang={props.language}>{entry.turn.example}</span>
        </p>
      </Match>
    </Switch>
  );
}

function Line(props: { turn: Turn; language: Language }) {
  const [open, setOpen] = createSignal(false);
  const id = createUniqueId();

  return (
    <div class="theirs">
      <p class="bubble" lang={props.language}>
        {props.turn.say}
      </p>
      <Show when={props.turn.translation}>
        <button type="button" class="quiet small" aria-expanded={open()} aria-controls={id} onClick={() => setOpen(!open())}>
          {open() ? 'Hide translation' : 'Translate'}
        </button>
        <p id={id} class="translation" hidden={!open()}>
          {props.turn.translation}
        </p>
      </Show>
    </div>
  );
}

function ProblemText(props: { problem: unknown }) {
  const known = () => (props.problem instanceof OllamaError ? props.problem : null);

  return (
    <div>
      <p>
        <strong>{known()?.message ?? 'Something went wrong while checking your reply.'}</strong>
      </p>
      <p>{known()?.fix ?? 'Try again.'}</p>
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

function verdictText(verdict: Verdict, turn: Turn, language: Language, withExample = true): string {
  if (verdict.result === 'retry') {
    return retryText(verdict.reason, language);
  }

  return verdict.result === 'good' ? 'Good!' : `Understandable, with mistakes. For example: ${withExample ? turn.example : ''}`;
}

function summaryText({ good, mistakes, skipped }: { good: number; mistakes: number; skipped: number }): string {
  const parts = [`${good} good`, mistakes ? `${mistakes} with mistakes` : '', skipped ? `${skipped} skipped` : ''];
  return `${good + mistakes + skipped} lines: ${parts.filter(Boolean).join(', ')}.`;
}

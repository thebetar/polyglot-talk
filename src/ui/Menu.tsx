import { For, onMount, Show } from 'solid-js';
import { conversationsIn } from '../conversations.ts';
import { WRITER } from '../ollama.ts';
import type { Progress } from '../progress.ts';
import type { Conversation, Language } from '../types.ts';

const LANGUAGES: [Language, string][] = [
  ['en', 'English'],
  ['nl', 'Nederlands'],
  ['pl', 'Polski'],
];

interface Props {
  progress: Progress;
  hasWriter: boolean;
  onChange: (part: Partial<Progress>) => void;
  onOpen: (conversation: Conversation) => void;
  onSetup: () => void;
  focusOn?: string; // the conversation the learner just left
}

export function Menu(props: Props) {
  const mode = () => (props.hasWriter ? props.progress.mode : 'fixed');

  onMount(() => {
    if (props.focusOn) {
      document.getElementById(props.focusOn)?.focus();
    }
  });

  return (
    <main class="menu">
      <h1>Polyglot Talk</h1>
      <p class="intro">Choose a language and a conversation. Reply in your own words.</p>

      <div class="languages" role="group" aria-label="Language to practise">
        <For each={LANGUAGES}>
          {([language, name]) => (
            <button type="button" lang={language} aria-pressed={props.progress.language === language} onClick={() => props.onChange({ language })}>
              {name}
            </button>
          )}
        </For>
      </div>

      <div class="modes">
        <div role="group" aria-label="Kind of conversation">
          <button
            type="button"
            aria-pressed={mode() === 'free'}
            aria-disabled={!props.hasWriter}
            onClick={() => props.hasWriter && props.onChange({ mode: 'free' })}
          >
            Free conversation
          </button>
          <button type="button" aria-pressed={mode() === 'fixed'} onClick={() => props.onChange({ mode: 'fixed' })}>
            Fixed lines
          </button>
        </div>
        <Show
          when={props.hasWriter}
          fallback={
            <p>
              A free conversation needs a second model ({WRITER.size}).
              <button type="button" class="quiet" onClick={() => props.onSetup()}>
                Set it up
              </button>
            </p>
          }
        >
          <p>{mode() === 'free' ? 'The other person reacts to what you say.' : 'The other person says the same checked lines every time.'}</p>
        </Show>
      </div>

      <ul class="conversations">
        <For each={conversationsIn(props.progress.language)}>
          {(conversation) => (
            <li>
              <button type="button" id={conversation.id} onClick={() => props.onOpen(conversation)}>
                <span class="title" lang={conversation.language}>
                  {conversation.title}
                </span>
                <span class="description">{conversation.description}</span>
                <Show when={props.progress.done.includes(conversation.id)}>
                  <span class="done">Done</span>
                </Show>
              </button>
            </li>
          )}
        </For>
      </ul>
    </main>
  );
}

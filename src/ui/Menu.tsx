import { For, onMount, Show } from 'solid-js';
import { conversationsIn } from '../conversations.ts';
import { MODELS } from '../ollama.ts';
import type { Progress } from '../progress.ts';
import type { Conversation, Language } from '../types.ts';

const LANGUAGES: [Language, string][] = [
  ['en', 'English'],
  ['nl', 'Nederlands'],
  ['pl', 'Polski'],
];

interface Props {
  progress: Progress;
  onChange: (part: Partial<Progress>) => void;
  onOpen: (conversation: Conversation) => void;
  focusOn?: string; // the conversation the learner just left
}

export function Menu(props: Props) {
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

      <label class="model">
        Decision model
        <select onChange={(event) => props.onChange({ model: event.currentTarget.value })}>
          <For each={MODELS}>
            {(model) => (
              <option value={model.name} selected={model.name === props.progress.model}>
                {model.name} ({model.note})
              </option>
            )}
          </For>
        </select>
      </label>
    </main>
  );
}

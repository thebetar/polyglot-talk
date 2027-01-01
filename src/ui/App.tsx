import { createSignal, Show } from 'solid-js';
import { loadProgress, saveProgress } from '../progress.ts';
import type { Progress } from '../progress.ts';
import type { Conversation } from '../types.ts';
import { Dialogue } from './Dialogue.tsx';
import { Menu } from './Menu.tsx';

export function App() {
  const [progress, setProgress] = createSignal(loadProgress());
  // A new object for every run, so "Again" starts a fresh dialogue.
  const [open, setOpen] = createSignal<{ conversation: Conversation } | null>(null);
  let lastOpened: string | undefined;

  const change = (part: Partial<Progress>) => saveProgress(setProgress({ ...progress(), ...part }));

  const start = (conversation: Conversation) => {
    lastOpened = conversation.id;
    setOpen({ conversation });
    window.scrollTo(0, 0);
  };

  return (
    <Show when={open()} keyed fallback={<Menu progress={progress()} onChange={change} onOpen={start} focusOn={lastOpened} />}>
      {({ conversation }) => (
        <Dialogue
          conversation={conversation}
          model={progress().model}
          onFinish={() => change({ done: [...new Set([...progress().done, conversation.id])] })}
          onAgain={() => start(conversation)}
          onLeave={() => setOpen(null)}
        />
      )}
    </Show>
  );
}

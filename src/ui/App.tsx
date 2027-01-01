import { createSignal, Match, onMount, Switch } from 'solid-js';
import { loadProgress, saveProgress } from '../progress.ts';
import type { Progress } from '../progress.ts';
import { inspect, isReady } from '../setup.ts';
import type { Conversation } from '../types.ts';
import { Dialogue } from './Dialogue.tsx';
import { Menu } from './Menu.tsx';
import { SetupScreen } from './Setup.tsx';

type Screen = { name: 'starting' | 'setup' | 'menu' } | { name: 'dialogue'; conversation: Conversation };

export function App() {
  const [progress, setProgress] = createSignal(loadProgress());
  const [screen, setScreen] = createSignal<Screen>({ name: 'starting' });
  let lastOpened: string | undefined;

  const change = (part: Partial<Progress>) => saveProgress(setProgress({ ...progress(), ...part }));

  const show = (next: Screen) => {
    setScreen(next);
    window.scrollTo(0, 0);
  };

  onMount(async () => {
    show({ name: isReady(await inspect()) ? 'menu' : 'setup' });
  });

  const dialogue = () => {
    const current = screen();
    return current.name === 'dialogue' && current;
  };

  return (
    <Switch>
      <Match when={screen().name === 'setup'}>
        <SetupScreen onReady={() => show({ name: 'menu' })} />
      </Match>
      <Match when={screen().name === 'menu'}>
        <Menu
          progress={progress()}
          onChange={change}
          onOpen={(conversation) => {
            lastOpened = conversation.id;
            show({ name: 'dialogue', conversation });
          }}
          focusOn={lastOpened}
        />
      </Match>
      {/* Keyed: "Again" shows a new screen object, and so a fresh dialogue. */}
      <Match when={dialogue()} keyed>
        {({ conversation }) => (
          <Dialogue
            conversation={conversation}
            onFinish={() => change({ done: [...new Set([...progress().done, conversation.id])] })}
            onAgain={() => show({ name: 'dialogue', conversation })}
            onLeave={() => show({ name: 'menu' })}
            onSetup={() => show({ name: 'setup' })}
          />
        )}
      </Match>
    </Switch>
  );
}

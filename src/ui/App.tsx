import { createSignal, Match, onMount, Switch } from 'solid-js';
import { loadProgress, saveProgress } from '../progress.ts';
import type { Progress } from '../progress.ts';
import { hasWriter, inspect, isReady } from '../setup.ts';
import type { Conversation } from '../types.ts';
import { Dialogue } from './Dialogue.tsx';
import { Menu } from './Menu.tsx';
import { SetupScreen } from './Setup.tsx';

type Screen =
  | { name: 'starting' }
  | { name: 'setup'; canGoBack: boolean }
  | { name: 'menu' }
  | { name: 'dialogue'; conversation: Conversation; free: boolean };

export function App() {
  const [progress, setProgress] = createSignal(loadProgress());
  const [screen, setScreen] = createSignal<Screen>({ name: 'starting' });
  const [writer, setWriter] = createSignal(false); // is the writer installed?
  let lastOpened: string | undefined;

  const change = (part: Partial<Progress>) => saveProgress(setProgress({ ...progress(), ...part }));

  const show = (next: Screen) => {
    setScreen(next);
    window.scrollTo(0, 0);
  };

  onMount(async () => {
    const found = await inspect();
    setWriter(hasWriter(found));
    show(isReady(found) ? { name: 'menu' } : { name: 'setup', canGoBack: false });
  });

  const as = <Name extends Screen['name']>(name: Name) => {
    const current = screen();
    return current.name === name ? (current as Extract<Screen, { name: Name }>) : null;
  };

  const toMenu = (withWriter: boolean) => {
    setWriter(withWriter);
    show({ name: 'menu' });
  };

  return (
    <Switch>
      <Match when={as('setup')} keyed>
        {({ canGoBack }) => <SetupScreen onReady={toMenu} onBack={canGoBack ? toMenu : undefined} />}
      </Match>
      <Match when={as('menu')}>
        <Menu
          progress={progress()}
          hasWriter={writer()}
          onChange={change}
          onOpen={(conversation) => {
            lastOpened = conversation.id;
            show({ name: 'dialogue', conversation, free: writer() && progress().mode === 'free' });
          }}
          onSetup={() => show({ name: 'setup', canGoBack: true })}
          focusOn={lastOpened}
        />
      </Match>
      {/* Keyed: "Again" shows a new screen object, and so a fresh dialogue. */}
      <Match when={as('dialogue')} keyed>
        {({ conversation, free }) => (
          <Dialogue
            conversation={conversation}
            free={free}
            onFinish={() => change({ done: [...new Set([...progress().done, conversation.id])] })}
            onAgain={() => show({ name: 'dialogue', conversation, free })}
            onLeave={() => show({ name: 'menu' })}
            onSetup={() => show({ name: 'setup', canGoBack: false })}
          />
        )}
      </Match>
    </Switch>
  );
}

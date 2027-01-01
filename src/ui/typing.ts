// The text in the bubble while the other person writes: a word is typed, gets its
// dots, is erased, and the next word comes. No screen code and no timers.

import type { Language } from '../types.ts';

// One word, two at most. The first is the plain one. All fit a man and a woman.
export const WAITING_WORDS: Record<Language, [first: string, ...others: string[]]> = {
  en: ['Writing', 'Thinking', 'Considering', 'Contemplating', 'Pondering', 'Reflecting'],
  nl: ['Schrijven', 'Denken', 'Peinzen', 'Overwegen', 'Nadenken', 'Formuleren'],
  pl: ['Pisze', 'Myśli', 'Rozważa', 'Rozmyśla', 'Zastanawia się', 'Dobiera słowa'],
};

const MS = { letter: 60, dot: 350, hold: 500, erase: 25, pause: 200 };

export interface Frame {
  text: string;
  ms: number; // how long it stays
}

function shuffled(words: string[], random: () => number): string[] {
  const rest = [...words];
  return words.map(() => rest.splice(Math.floor(random() * rest.length), 1)[0]);
}

// The plain word first, then the others, then all of them again and again. Every
// word has its turn before one comes back, and none comes twice in a row.
function* wordOrder([first, ...others]: string[], random: () => number): Generator<string, never> {
  yield first;
  let round = shuffled(others, random);

  for (;;) {
    yield* round;
    const last = round.at(-1)!;
    const next = shuffled([first, ...others], random);
    round = next[0] === last ? [...next.slice(1), last] : next;
  }
}

// Never ends: stop asking when the line is there.
export function* typing(language: Language, random: () => number = Math.random): Generator<Frame, never> {
  for (const word of wordOrder(WAITING_WORDS[language], random)) {
    for (let i = 1; i <= word.length; i++) {
      yield { text: word.slice(0, i), ms: i < word.length ? MS.letter : MS.dot };
    }

    yield { text: `${word}.`, ms: MS.dot };
    yield { text: `${word}..`, ms: MS.dot };
    yield { text: `${word}...`, ms: MS.hold };

    for (let i = word.length + 2; i >= 0; i--) {
      yield { text: `${word}...`.slice(0, i), ms: i > 0 ? MS.erase : MS.pause };
    }
  }

  throw new Error('unreachable');
}

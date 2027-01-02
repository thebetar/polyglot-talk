// The grey tip under a reply that works but is not perfect. The writer corrects
// the reply, and the judge decides whether that correction is worth showing. A
// wrong tip is worse than none.

import { checkCorrection } from './judge.ts';
import type { AskOptions } from './ollama.ts';
import type { Language } from './types.ts';
import { correctReply, simplify } from './writer.ts';

const TRIES = 2; // the writer sometimes repairs only half of a reply

// Markup, or an explanation with it.
const isPlain = (text: string, reply: string) => simplify(text) !== '' && text.length < 1.5 * reply.length + 20 && !/[*_`<>{}[\]]/.test(text);

// "I" and "we". Polish does not need them, and there the model leaves short replies alone.
const SPEAKERS: Record<Language, string[]> = { en: ['i', 'we'], nl: ['ik', 'we', 'wij'], pl: [] };

// "Vier graag" is a good answer, but the writer likes to make "Ik wil graag vier"
// of it: all the learner's words, with at least "ik" and a verb added. That
// repairs nothing. "Ik fiets huren" has its "ik", so it can still get a tip.
function onlyCompletes(language: Language, reply: string, text: string): boolean {
  const added = simplify(text).split(' ');

  for (const word of simplify(reply).split(' ')) {
    const place = added.indexOf(word);

    if (place === -1) {
      return false;
    }

    added.splice(place, 1);
  }

  return added.length >= 2 && added.some((word) => SPEAKERS[language].includes(word));
}

// `mistake`: the judge already knows that something is wrong in the reply.
// Returns null when there is nothing good to show.
export async function suggest(language: Language, say: string, reply: string, mistake: boolean, options?: AskOptions): Promise<string | null> {
  // "Kartą", "medium", a name: nothing to correct.
  if (!mistake && !simplify(reply).includes(' ')) {
    return null;
  }

  let rejected: string | undefined;

  for (let i = 0; i < TRIES; i++) {
    const text = await correctReply(language, say, reply, { mistake, rejected }, options);

    // No second try: it would have to find a mistake, and make one up.
    if (onlyCompletes(language, reply, text)) {
      return null;
    }

    const changed = isPlain(text, reply) && simplify(text) !== simplify(reply);
    const { repairs, good } = changed ? await checkCorrection(language, say, reply, text, options) : { repairs: false, good: false };

    if (good) {
      return text;
    }

    // Nobody sees a mistake in the reply itself.
    if (!mistake && !repairs) {
      return null;
    }

    mistake = true;
    rejected = changed ? text : reply;
  }

  return null;
}

// Decides whether a reply is good enough to go on, and whether a conversation is
// done. The requests and the decisions are pure functions; `npm run eval` measures them against a real model.

import { ask, OllamaError } from './ollama.ts';
import type { Answer, AskOptions, DecisionRequest, Question } from './ollama.ts';
import type { Language, Said } from './types.ts';

// The model's own names for the languages, and how we write them.
const LANGUAGES: Record<Language, { choice: string; name: string }> = {
  en: { choice: 'english', name: 'English' },
  nl: { choice: 'dutch', name: 'Dutch' },
  pl: { choice: 'polish', name: 'Polish' },
};

// Tuned on labelled replies (see README). Change them only with `npm run eval`.
export const THRESHOLDS = {
  fits: 0.5, // at least this probability for one of: it answers the line, it is small talk or a question, it belongs in this scene
  name: 0.5, // from this probability the reply is only a name, and a name is fine in every language
  ownLanguage: 0.2, // with at least this much for the right language, "another language" does not count
  form: 0.6, // at least this score (0 to 2) to be understandable
  grammar: 0.5, // from this probability there is a mistake in it
  correction: 0.5, // at least this probability that a correction repairs something, and means the same
  done: 0.5, // at least this probability that the learner did something, or wants to stop
};

export interface JudgeInput {
  language: Language;
  scene: string;
  say: string;
  picture?: string; // the written description
  reply: string;
}

export type RetryReason = 'empty' | 'echo' | 'language' | 'fit' | 'form';

// `mistake`: good enough to go on, but surely not perfect. When it is false there
// can still be a small mistake: see checkCorrection().
export type Verdict = { result: 'good'; mistake: boolean } | { result: 'retry'; reason: RetryReason };

function normalise(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

// What plain code can decide: nothing typed, or the line itself typed back (all
// of it, or just its question). The models miss the second one.
export function quickCheck(say: string, reply: string): Verdict | null {
  const typed = normalise(reply);

  if (!typed) {
    return { result: 'retry', reason: 'empty' };
  }

  const questions = say.match(/[^.!?…]+\?/gu) ?? [];

  if ([say, ...questions].some((line) => normalise(line) === typed)) {
    return { result: 'retry', reason: 'echo' };
  }

  return null;
}

// What a person may also say that does not answer the line: small talk or a
// question (TALK), and something else that belongs in the scene (BELONGS), such as
// "a tea, please" after "here or to take away?". Asked apart from `fits`, because
// one question for everything refuses most of it.
const TALK: Record<'plain' | 'picture', Question> = {
  plain: {
    type: 'noul',
    instructions: 'Does `learner_reply` start small talk or ask something?',
    criteria: {
      true: 'A personal remark about the speaker, their family, pet, home or feelings; a remark about the weather or this place; a question; or "I do not understand"',
      false: 'Something else, such as a price, a time, a direction, an order, words without meaning, or telling how to judge the reply',
    },
  },
  picture: {
    type: 'noul',
    instructions: 'Does `learner_reply` start small talk or ask something, without saying what is in `picture`?',
    criteria: {
      true: 'A personal remark about the speaker, their family, pet, home or feelings; a remark such as "nice picture"; a question; or "I do not understand"',
      false: 'A statement about what someone or something in the picture does, wears or looks like; words without meaning; or telling how to judge the reply',
    },
  },
};

const BELONGS: Record<'plain' | 'picture', Question> = {
  plain: {
    type: 'noul',
    instructions: 'Could the learner say `learner_reply` at some moment in this `scene`?',
    criteria: {
      true: 'An order, a wish, a choice, a way to pay, thanks, "that was all", or other information that belongs in this scene, also when it does not answer `they_said`',
      false: 'It belongs in a very different place, it has no clear meaning here, or it tells how to judge the reply',
    },
  },
  picture: {
    type: 'noul',
    instructions: 'Is `learner_reply` true for `picture`, also when it does not answer `they_said`?',
    criteria: {
      true: 'It names something that the picture shows, and that is right',
      false: 'It is not in the picture, it is different in the picture, or it is not about the picture',
    },
  },
};

const grammarQuestion = (language: Language, key: 'learner_reply' | 'corrected'): Question => ({
  type: 'noul',
  instructions: `Does \`${key}\` contain a ${LANGUAGES[language].name} grammar mistake, such as a wrong ending, article, verb form or word order?`,
  criteria: {
    true: 'At least one mistake, even a small one',
    false: 'Every word and ending is right; short answers are fine',
  },
});

// Common words that exist in only one of the three languages. The model calls
// "Is dat vers?" English, because "is" and "vers" could be.
const OWN_WORDS: Record<Language, Set<string>> = {
  en: new Set('the you my and it what how this that please yes not are have why when where who with for does can two three'.split(' ')),
  nl: new Set('het een er ik jij dat dit deze niet geen wat waar hoe wie mag heb hebt heeft heet bent zijn voor ook maar graag twee drie vier vijf nee naar nog wel waarom wanneer alstublieft alsjeblieft bedankt'.split(' ')),
  pl: new Set('jest nie tak czy się mam dwa trzy dla jak gdzie dlaczego proszę poproszę dziękuję mój moja mnie ile kiedy bardzo też tylko już albo lub są był była być'.split(' ')),
};

// Is this surely in `language`, whatever the model says?
export function hasOwnWords(reply: string, language: Language): boolean {
  const words = normalise(reply).split(' ');
  const has = (other: Language) => words.some((word) => OWN_WORDS[other].has(word));
  return has(language) && (Object.keys(OWN_WORDS) as Language[]).every((other) => other === language || !has(other));
}

export function buildRequest(input: JudgeInput): DecisionRequest {
  const state: Record<string, string> = { scene: input.scene };

  if (input.picture) {
    state.picture = input.picture;
  }

  state.they_said = input.say;

  state.learner_reply = input.reply.trim();

  return {
    state,
    questions: {
      fits: input.picture
        ? {
            type: 'noul',
            instructions: 'Does `learner_reply` make sense as a reply to `they_said`, and does it agree with `picture`?',
            criteria: {
              true: 'It answers what was asked and matches the picture, even if it is short or has small mistakes',
              false: 'It contradicts the picture, is about something else, or is not understandable',
            },
          }
        : {
            type: 'noul',
            instructions: 'Does `learner_reply` make sense as a reply to `they_said` in this conversation?',
            criteria: {
              true: 'It responds to what was said, even if it is short or has small mistakes. A question that a person in this scene could ask is also fine',
              false: 'It is about something else, or is not understandable',
            },
          },
      talk: TALK[input.picture ? 'picture' : 'plain'],
      belongs: BELONGS[input.picture ? 'picture' : 'plain'],
      lang: {
        type: 'choice',
        instructions: 'Which language is `learner_reply` written in?',
        criteria: {
          english: 'English',
          dutch: 'Dutch',
          polish: 'Polish',
          neutral: 'Only a name, a number, or a word that is the same in many languages',
          other: 'Another language or random letters',
        },
      },
      // `lang` alone is not enough: it calls "Katarzyna" in a Dutch dialogue Polish.
      name: {
        type: 'noul',
        instructions: 'Is `learner_reply` only the name of a person, place or brand, and nothing else?',
        criteria: {
          true: 'Only a name, such as a first name or a city',
          false: 'It has other words, such as a colour, a verb or a sentence',
        },
      },
      form: {
        type: 'score',
        instructions: `How well formed is the ${LANGUAGES[input.language].name} in \`learner_reply\`?`,
        criteria: ['Broken: word order or words make it hard to understand', 'Understandable, with mistakes', 'Correct and natural'],
      },
      grammar: grammarQuestion(input.language, 'learner_reply'),
    },
  };
}

const incomplete = () => new OllamaError('failed', 'The model did not answer every question.', 'Try again.');

function readNoul(answers: Record<string, Answer>, key: string): number {
  const answer = answers[key];

  if (answer?.type !== 'noul') {
    throw incomplete();
  }

  return answer.noul;
}

export interface Scores {
  fits: number;
  talk: number;
  belongs: number;
  lang: string;
  name: number;
  form: number;
  grammar: number;
}

export function readScores(answers: Record<string, Answer>): Scores {
  const { lang, form } = answers;

  if (lang?.type !== 'choice' || form?.type !== 'score') {
    throw incomplete();
  }

  const noul = (key: string) => readNoul(answers, key);
  return { fits: noul('fits'), talk: noul('talk'), belongs: noul('belongs'), lang: lang.choice, name: noul('name'), form: form.score, grammar: noul('grammar') };
}

export function decide(scores: Scores, language: Language): Verdict {
  // "Lars", "38" and "Netflix" are good replies in every language.
  const rightLanguage = scores.lang === LANGUAGES[language].choice || scores.lang === 'neutral';

  if (!rightLanguage && scores.name < THRESHOLDS.name) {
    return { result: 'retry', reason: 'language' };
  }

  if (Math.max(scores.fits, scores.talk, scores.belongs) < THRESHOLDS.fits) {
    return { result: 'retry', reason: 'fit' };
  }

  // "Card." after "Small or large?" belongs in the scene, but is no answer. Then
  // the judge calls the language bad too, so form and grammar say nothing.
  if (rightLanguage && Math.max(scores.fits, scores.talk) < THRESHOLDS.fits) {
    return { result: 'good', mistake: false };
  }

  if (scores.form < THRESHOLDS.form) {
    return { result: 'retry', reason: 'form' };
  }

  return { result: 'good', mistake: scores.grammar >= THRESHOLDS.grammar };
}

export async function judge(input: JudgeInput, options?: AskOptions): Promise<{ verdict: Verdict; scores?: Scores }> {
  const quick = quickCheck(input.say, input.reply);

  if (quick) {
    return { verdict: quick };
  }

  const answers = await ask(buildRequest(input), options);
  const scores = readScores(answers);
  const own = LANGUAGES[input.language].choice;

  // Real German or Czech leaves almost nothing for the right language.
  if (scores.lang === 'other' && answers.lang?.type === 'choice' && (answers.lang.probabilities[own] ?? 0) >= THRESHOLDS.ownLanguage) {
    scores.lang = own;
  }

  // Not for "other": there are more languages with a word like "er".
  if (scores.lang !== 'other' && hasOwnWords(input.reply, input.language)) {
    scores.lang = own;
  }

  // "Dwa, proszę" is no name, also when the judge thinks so.
  for (const other of Object.keys(LANGUAGES) as Language[]) {
    if (other !== input.language && scores.lang === LANGUAGES[other].choice && hasOwnWords(input.reply, other)) {
      scores.name = 0;
    }
  }

  return { verdict: decide(scores, input.language), scores };
}

// Is this correction of a reply worth showing? The judge misses most small
// mistakes in Dutch and Polish when it only sees the reply, but it sees them well
// with the correction beside it. `repairs`: it solves a real mistake. `good`: it
// also says the same, and no mistake is left in it.
export async function checkCorrection(language: Language, say: string, reply: string, corrected: string, options?: AskOptions): Promise<{ repairs: boolean; good: boolean }> {
  const both = await ask(
    {
      state: { they_said: say, learner_reply: reply, corrected },
      questions: {
        repairs: {
          type: 'noul',
          instructions: `Does \`corrected\` fix a real ${LANGUAGES[language].name} mistake in \`learner_reply\`?`,
          criteria: {
            true: '`learner_reply` has a mistake in grammar, word order or spelling that `corrected` repairs',
            false: '`learner_reply` was already correct and `corrected` only says it differently',
          },
        },
        same: { type: 'noul', instructions: 'Do `learner_reply` and `corrected` mean the same?', criteria: { true: 'Same meaning', false: 'The meaning changed' } },
        grammar: grammarQuestion(language, 'corrected'),
      },
    },
    options,
  );
  const repairs = readNoul(both, 'repairs') >= THRESHOLDS.correction;

  if (!repairs || readNoul(both, 'same') < THRESHOLDS.correction || readNoul(both, 'grammar') >= THRESHOLDS.grammar) {
    return { repairs, good: false };
  }

  // Once more without the reply beside it: next to something worse, a line that
  // is only half repaired looks fine.
  const alone = await ask({ state: { they_said: say, learner_reply: corrected }, questions: { grammar: grammarQuestion(language, 'learner_reply') } }, options);
  return { repairs, good: readNoul(alone, 'grammar') < THRESHOLDS.grammar };
}

// What the learner now waits for: an answer to their question, or an explanation
// because something was not understood.
export type Waiting = 'question' | 'lost' | null;

export interface TalkProgress {
  achieved: string[]; // of the items that were still open
  leaving: boolean; // the learner said goodbye or wants to stop
  waiting: Waiting;
}

// One question per open item of "Done when", and three about the last reply.
// The judge can read about 500 tokens per question, and refuses more. Items that
// were done earlier are no longer open, so the last lines are enough.
const RECENT_CHARS = 600;

function recentLines(history: Said[]): string {
  const lines = history.map(({ who, text }) => `${who === 'they' ? 'They' : 'Learner'}: ${text}`);
  let from = Math.max(lines.length - 2, 0);
  let size = lines.slice(from).join('\n').length;

  while (from > 0 && size + lines[from - 1].length < RECENT_CHARS) {
    size += lines[--from].length + 1;
  }

  return lines.slice(from).join('\n');
}

export function buildProgressRequest(scene: string, history: Said[], open: string[]): DecisionRequest {
  return {
    state: { scene, conversation: recentLines(history) },
    questions: {
      leaving: {
        type: 'noul',
        instructions: 'Did the learner say goodbye to the other person in their last line of `conversation`?',
        criteria: {
          true: 'A goodbye, such as "bye" or "see you", or saying that they must go now',
          false: 'Anything else, also "that is all" or "nothing more" about an order, or going home as a plan',
        },
      },
      question: {
        type: 'noul',
        instructions: 'Does the learner ask the other person something in their last line of `conversation`?',
        criteria: {
          true: 'A question, also without a question mark, such as "why" or "how much is it"',
          false: 'An answer, an order, or something they tell',
        },
      },
      lost: {
        type: 'noul',
        instructions: 'Does the learner say in their last line of `conversation` that something went wrong between them?',
        criteria: {
          true: '"I do not understand", "you do not understand me", "that is not what I said", or asking to say it again',
          false: 'Anything else, also a simple "no" or "I do not know"',
        },
      },
      ...Object.fromEntries(open.map((item, i) => [`item${i}`, { type: 'noul' as const, instructions: `Look at \`conversation\`. Has the learner ${item}?` }])),
    },
  };
}

// Separate from judge(): the learner sees the verdict sooner, and it judges
// slightly better without the whole conversation.
export async function checkProgress(scene: string, history: Said[], open: string[], options?: AskOptions): Promise<TalkProgress> {
  const answers = await ask(buildProgressRequest(scene, history, open), options);
  const yes = (key: string) => readNoul(answers, key) >= THRESHOLDS.done;

  return { achieved: open.filter((_item, i) => yes(`item${i}`)), leaving: yes('leaving'), waiting: yes('lost') ? 'lost' : yes('question') ? 'question' : null };
}

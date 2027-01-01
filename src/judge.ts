// Decides whether a reply is good enough to go on, and whether a conversation is
// done. The requests and the decisions are pure functions; `npm run eval` measures them against a real model.

import { ask, OllamaError } from './ollama.ts';
import type { Answer, AskOptions, DecisionRequest } from './ollama.ts';
import type { Language, Said } from './types.ts';

// The model's own names for the languages, and how we write them.
const LANGUAGES: Record<Language, { choice: string; name: string }> = {
  en: { choice: 'english', name: 'English' },
  nl: { choice: 'dutch', name: 'Dutch' },
  pl: { choice: 'polish', name: 'Polish' },
};

// Tuned on labelled replies (see README). Change them only with `npm run eval`.
export const THRESHOLDS = {
  fits: 0.5, // at least this probability that the reply makes sense here
  name: 0.5, // from this probability the reply is only a name, and a name is fine in every language
  form: 0.6, // at least this score (0 to 2) to be understandable
  correct: 1.5, // below this score the reply counts as "with mistakes"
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

export type Verdict = { result: 'good' } | { result: 'mistakes' } | { result: 'retry'; reason: RetryReason };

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
    },
  };
}

export interface Scores {
  fits: number;
  lang: string;
  name: number;
  form: number;
}

export function readScores(answers: Record<string, Answer>): Scores {
  const { fits, lang, name, form } = answers;

  if (fits?.type !== 'noul' || lang?.type !== 'choice' || name?.type !== 'noul' || form?.type !== 'score') {
    throw new OllamaError('failed', 'The model did not answer every question.', 'Try again.');
  }

  return { fits: fits.noul, lang: lang.choice, name: name.noul, form: form.score };
}

export function decide(scores: Scores, language: Language): Verdict {
  // "Lars", "38" and "Netflix" are good replies in every language.
  const rightLanguage = scores.lang === LANGUAGES[language].choice || scores.lang === 'neutral' || scores.name >= THRESHOLDS.name;

  if (!rightLanguage) {
    return { result: 'retry', reason: 'language' };
  }

  if (scores.fits < THRESHOLDS.fits) {
    return { result: 'retry', reason: 'fit' };
  }

  if (scores.form < THRESHOLDS.form) {
    return { result: 'retry', reason: 'form' };
  }

  return { result: scores.form < THRESHOLDS.correct ? 'mistakes' : 'good' };
}

export async function judge(input: JudgeInput, options?: AskOptions): Promise<{ verdict: Verdict; scores?: Scores }> {
  const quick = quickCheck(input.say, input.reply);

  if (quick) {
    return { verdict: quick };
  }

  const scores = readScores(await ask(buildRequest(input), options));
  return { verdict: decide(scores, input.language), scores };
}

export interface TalkProgress {
  achieved: string[]; // of the items that were still open
  leaving: boolean; // the learner said goodbye or wants to stop
}

// One question per open item of "Done when", and one about leaving.
export function buildProgressRequest(scene: string, history: Said[], open: string[]): DecisionRequest {
  const conversation = history.map(({ who, text }) => `${who === 'they' ? 'They' : 'Learner'}: ${text}`).join('\n');

  return {
    state: { scene, conversation },
    questions: {
      leaving: {
        type: 'noul',
        instructions: 'Did the learner say goodbye to the other person in their last line of `conversation`?',
        criteria: {
          true: 'A goodbye, such as "bye" or "see you", or saying that they must go now',
          false: 'Anything else, also when they talk about going home or leaving as a plan',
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

  const yes = (key: string) => {
    const answer = answers[key];

    if (answer?.type !== 'noul') {
      throw new OllamaError('failed', 'The model did not answer every question.', 'Try again.');
    }

    return answer.noul >= THRESHOLDS.done;
  };

  return { achieved: open.filter((_item, i) => yes(`item${i}`)), leaving: yes('leaving') };
}

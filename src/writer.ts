// Writes the next line of a conversation with the writer model. What it is
// told is in writer/instructions.md; this file only picks the right parts of it.

import type { Waiting } from './judge.ts';
import { chat, OllamaError } from './ollama.ts';
import type { AskOptions, Message } from './ollama.ts';
import type { Conversation, Language, Said } from './types.ts';

const LANGUAGE_NAMES: Record<Language, string> = { en: 'English', nl: 'Dutch', pl: 'Polish' };

export interface Instructions {
  rules: string;
  picture: string;
  languages: Record<Language, string>;
  briefs: Map<string, Brief>; // per conversation id
}

export interface Brief {
  text: string;
  doneWhen: string[];
  goodbye: string; // the last line
  questions: Map<string, string>; // the question from "Topics" for each item of "Done when"
}

export function parseInstructions(markdown: string): Instructions {
  const parts = new Map(
    markdown
      .split(/^## /m)
      .slice(1)
      .map((part) => {
        const [heading, ...lines] = part.split('\n');
        return [heading.trim(), lines.join('\n').trim()] as const;
      }),
  );

  const need = (heading: string) => {
    const text = parts.get(heading);

    if (!text) {
      throw new Error(`instructions.md has no part "${heading}".`);
    }

    return text;
  };

  const briefs: Instructions['briefs'] = new Map();

  for (const [heading, text] of parts) {
    if (heading.startsWith('Conversation: ')) {
      const id = heading.slice('Conversation: '.length);
      // Without the "(only for bread)" that may come after a question.
      const topics = (text.match(/^Topics: (.*)$/m)?.[1] ?? '').split('|').map((question) => question.replace(/\([^)]*\)\s*$/, '').trim());
      const questions: Brief['questions'] = new Map();

      for (const item of (text.match(/^Done when: (.*)$/m)?.[1] ?? '').split(';').filter((part) => part.trim())) {
        const [, name, number] = item.match(/^(.*)\((\d+)\)\s*$/) ?? [];
        const question = topics[Number(number) - 1];

        if (!question) {
          throw new Error(`instructions.md, ${id}: "${item.trim()}" needs the number of a question in "Topics", such as (1).`);
        }

        questions.set(name.trim(), question);
      }

      // "Done when" is for the judge: the writer hears what is still open. "Goodbye"
      // is for the app.
      const goodbye = text.match(/^Goodbye:(.*)$/m)?.[1].trim();

      if (!goodbye) {
        throw new Error(`instructions.md, ${id}: there is no "Goodbye".`);
      }

      if (!/^Phrases: *\S/m.test(text)) {
        throw new Error(`instructions.md, ${id}: there are no "Phrases".`);
      }

      briefs.set(id, { goodbye, text: text.replace(/^(?:Goodbye|Done when):.*$/gm, '').trim(), doneWhen: [...questions.keys()], questions });
    }
  }

  return {
    rules: need('Rules'),
    picture: need('Picture'),
    languages: { en: need('Language: en'), nl: need('Language: nl'), pl: need('Language: pl') },
    briefs,
  };
}

// Without capitals and punctuation.
export const simplify = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

// What is wrong with a written line. "hard": never show it. "soft": better to
// ask for another one. It was said earlier in the talk, it is long, it asks two
// questions, or in Polish it speaks to the learner in a wrong way: as a man or a
// woman, as "he or she" ("Czy chce...?"), or as "ty" or "wy" in a formal talk.
export function lineProblem(line: string, { language, earlier, close, formal = false }: { language: Language; earlier: string[]; close: boolean; formal?: boolean }): 'hard' | 'soft' | null {
  const sentences = line.split(/(?<!\b(?:Mrs?|Ms|Dr))[.!?…]+(?:\s|$)/u).filter((s) => s.trim()).length;
  const said = earlier.map(simplify);
  const markup = /[*_#`<>{}[\]]|[(|]|^\p{L}+:\s/u;

  if (!simplify(line) || sentences > 5 || markup.test(line) || said.at(-1) === simplify(line) || (close && line.includes('?'))) {
    return 'hard';
  }

  const gendered = /(?<!\p{L})(?:pan|pani|pana|panu|panią|państwo|państwa|państwu)(?!\p{L})|\p{L}ł[ae]?(?:by)?ś(?!\p{L})/iu;
  const heOrShe = /(?<!\p{L})(?:chciał[ab]?by|czy (?:chce|ma|woli|płaci|może))(?!\p{L})/iu;
  const asTy = /(?<!\p{L})(?!nasz(?!\p{L})|wasz(?!\p{L}))(?:\p{L}+[aeiy]sz|(?!życie)\p{L}+[aiy]cie|(?:chce|bierze|pije|je)cie|cię|ciebie|tobie|ci|tw[oó]\p{L}+)(?!\p{L})/iu;
  const wrongPolish = language === 'pl' && (gendered.test(line) || heOrShe.test(line) || (formal && asTy.test(line)));
  const twoQuestions = line.split('?').length > 2;
  return said.includes(simplify(line)) || sentences > 3 || twoQuestions || wrongPolish ? 'soft' : null;
}

const clean = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“„”]+|["'“”]+$/gu, '');

const questionIn = (line: string) => line.match(/[^.!?]+\?(?=\s*$)/u)?.[0].trim() ?? '';

// Four of the five words are the same.
function sameQuestion(a: string, b: string): boolean {
  const [one, two] = [a, b].map((text) => new Set(simplify(text).split(' ')));
  const shared = [...one].filter((word) => two.has(word)).length;
  return Boolean(a && b) && shared / (one.size + two.size - shared) >= 0.8;
}

// The model likes to end with the question it has just asked. Telling it not to
// does not help, so that question goes. What they said before it stays.
export function withoutSameQuestion(line: string, before: string): string {
  const question = questionIn(line);
  const rest = line.slice(0, line.length - question.length).trim();
  return rest && !simplify(before).startsWith(simplify(rest)) && sameQuestion(question, questionIn(before)) ? rest : line;
}

// What the writer hears about the conversation so far.
export interface Direction {
  open: string[]; // the items of "Done when" that the learner has not done yet
  stalled: number; // good replies since the last one that did an item
  waiting: Waiting; // for an answer or an explanation
}

// After this many good replies without progress, the note gives a question.
const STALLED_AFTER = 2;

const RESPOND = 'First respond to what was just said.';
const ANSWER = {
  question: 'They ask you something. Answer exactly that, in a full sentence. "Do you have ...?" gets a yes. "Why?" asks about your last line: answer with "because" and a reason that makes sense.',
  lost: 'They did not understand you, or you got them wrong. Say sorry in a few words, then put it right or say it again in simpler words.',
};

// The learner's last line always comes first; what is still open is only a
// direction. A question is given only when the talk stalls, and never to someone
// who is waiting for an answer. `before` is the writer's own last line.
function directionNote({ open, stalled, waiting }: Direction, questions: Brief['questions'], before: string): string {
  if (waiting) {
    return `(${ANSWER[waiting]} Still open in this talk, for later: ${open.join('; ')}.)`;
  }

  if (stalled >= STALLED_AFTER) {
    const question = open.map((item) => questions.get(item) ?? '').find((q) => !sameQuestion(q, questionIn(before))) ?? '';
    return `(${RESPOND} Then lead back with this question, word for word if it fits: "${question}")`;
  }

  const settled = [...questions.keys()].filter((item) => !open.includes(item));
  const known = settled.length > 0 ? ` They have already ${settled.join('; ')}: do not ask that.` : '';
  return `(${RESPOND} Still open in this talk, for when it fits: ${open.join('; ')}.${known})`;
}

// Only for a second try: these messages are not in the next request.
const SAY_FORMAL = '(Say that again, but without a word for the learner: no pan, pani, chce, chcesz, macie, ci. Use an infinitive or no verb.)';
const SAY_INFORMAL = '(Say that again with "ty" in the present tense: no pan, pani, chciałby, and nothing that shows if the learner is a man or a woman.)';

const SKIPPED = '(The learner skips this question. Ask another one.)';

export class Writer {
  private readonly language: Language;
  private readonly formal: boolean;
  private readonly system: string;
  private readonly questions: Brief['questions'];
  private readonly goodbye: string;
  private readonly options: AskOptions;
  private readonly notes = new Map<number, string>(); // what went with each turn, by its place in the history

  constructor(conversation: Conversation, instructions: Instructions, options: AskOptions = {}) {
    const { id, language, picture } = conversation;
    this.language = language;
    this.formal = /^You: .*\bFormal\b/m.test(instructions.briefs.get(id)?.text ?? '');
    this.questions = instructions.briefs.get(id)?.questions ?? new Map();
    this.goodbye = instructions.briefs.get(id)?.goodbye ?? '';
    this.options = options;
    this.system = [
      instructions.rules.replaceAll('{{language}}', LANGUAGE_NAMES[language]),
      instructions.languages[language],
      instructions.briefs.get(id)?.text ?? '',
      picture ? `${instructions.picture}\nIn the picture: ${picture.description}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  // Loads the model and lets it read the instructions, which takes long. The first
  // real line then comes quickly. It stops before the opening line: the model goes
  // on with a last line of its own, and could then not go back to it.
  async warmUp(): Promise<void> {
    await chat(this.start(), { ...this.options, maxTokens: 1 });
  }

  next(history: Said[], direction: Direction): Promise<string> {
    const before = history.findLast((h) => h.who === 'they')?.text ?? '';
    // Who is lost may need the same question again.
    const tidy = direction.waiting === 'lost' ? undefined : (line: string) => withoutSameQuestion(line, before);
    return this.write(history, directionNote(direction, this.questions, before), false, tidy);
  }

  // The goodbye itself is fixed: with a free sentence before it, the model often
  // plays the wrong person ("I pay with your card").
  async close(history: Said[], waiting: Waiting): Promise<string> {
    if (!waiting) {
      return this.goodbye;
    }

    try {
      return await this.write(history, `(${ANSWER[waiting]} Then say exactly this, and nothing more: "${this.goodbye}")`, true);
    } catch {
      this.options.signal?.throwIfAborted();
      return this.goodbye; // better than a talk that just stops
    }
  }

  private start(): Message[] {
    return [
      { role: 'system', content: this.system },
      { role: 'user', content: '(The conversation starts.)' },
    ];
  }

  // Every request begins with exactly what the last one had, also with its notes.
  // The model then reads only what is new, in about 3 seconds. It cannot go back to
  // any other point: without the old notes it read everything again, 15 seconds.
  private messages(history: Said[], note: string): Message[] {
    this.notes.set(history.length - 1, note);
    const messages = this.start();

    history.forEach(({ who, text }, i) => {
      const noted = (said: string) => messages.push({ role: 'user', content: [said, this.notes.get(i)].filter(Boolean).join('\n\n') });

      if (who === 'learner') {
        noted(text);
        return;
      }

      messages.push({ role: 'assistant', content: text });

      if (history[i + 1]?.who !== 'learner') {
        noted(SKIPPED);
      }
    });

    return messages;
  }

  // Two tries, the second with more variation. In Polish it hears what was wrong.
  // A "soft" problem is still better than no line at all.
  private async write(history: Said[], note: string, close: boolean, tidy = (line: string) => line): Promise<string> {
    const earlier = history.filter((h) => h.who === 'they').map((h) => h.text);
    let problem: unknown;
    let usable: string | null = null;
    const messages = this.messages(history, note);
    const temperatures = [0.3, 0.7];

    for (let attempt = 0; attempt < temperatures.length; attempt++) {
      try {
        const line = tidy(clean(await chat(messages, { ...this.options, temperature: temperatures[attempt] })));
        const wrong = lineProblem(line, { language: this.language, earlier, close, formal: this.formal });

        if (!wrong) {
          return line;
        }

        if (wrong === 'soft') {
          usable = line;

          if (this.language === 'pl') {
            messages.push({ role: 'assistant', content: line }, { role: 'user', content: this.formal ? SAY_FORMAL : SAY_INFORMAL });
          }
        } else {
          problem = new OllamaError('bad-line', 'The next line could not be written.', 'Try again.');
        }
      } catch (error) {
        this.options.signal?.throwIfAborted();
        problem = error;
      }
    }

    if (usable !== null) {
      return usable;
    }

    throw problem;
  }
}

// `before` is what the learner had said: a short line can mean little without it.
export async function translateLine(language: Language, line: string, before?: string, options?: AskOptions): Promise<string> {
  const system = [
    `Translate what someone says in ${LANGUAGE_NAMES[language]} into simple, natural English. Answer with the translation only.`,
    before ? `It is an answer to: "${before}". Do not translate that part.` : '',
  ]
    .filter(Boolean)
    .join('\n');
  return clean(await chat([{ role: 'system', content: system }, { role: 'user', content: line }], options));
}

// What the writer gets wrong without a reminder. Keep it short: with a longer
// list it starts to use the examples.
const REMINDERS: Record<Language, string> = {
  en: '',
  nl: '"Gaan", "komen", "rijden" and "blijven" go with "zijn": "ik ben gegaan", never "ik heb gegaan".',
  pl: 'After "widzę" or "mam", a person or an animal is accusative: "widzę psa". After "szukam" and "słucham" comes the genitive.',
};

// The learner's own reply without its mistakes, or the same reply when nothing is
// wrong. `mistake`: there surely is one. `rejected`: an earlier try that was not right.
export async function correctReply(language: Language, say: string, reply: string, { mistake, rejected }: { mistake: boolean; rejected?: string }, options?: AskOptions): Promise<string> {
  const system = [
    `You correct the ${LANGUAGE_NAMES[language]} of a beginner. Fix only real mistakes: grammar, word order, a wrong word, a wrong ending, spelling.`,
    REMINDERS[language],
    'Keep their words, meaning and length, and add nothing. Short answers without a verb and everyday spoken language are fine. Ignore capitals and punctuation.',
    mistake ? 'There is at least one mistake in it.' : 'If nothing is wrong, repeat the sentence exactly.',
    rejected ? `"${rejected}" is not right yet: look at every verb, ending and article again.` : '',
    'Answer with the sentence only.',
  ]
    .filter(Boolean)
    .join(' ');
  const text = await chat([{ role: 'system', content: system }, { role: 'user', content: `Question: ${say}\nBeginner: ${reply}` }], { ...options, temperature: rejected ? 0.7 : 0 });
  return clean(text.trim().replace(/^Beginner:\s*/, ''));
}

export async function writeExample(conversation: Conversation, history: Said[], options?: AskOptions): Promise<string> {
  const name = LANGUAGE_NAMES[conversation.language];
  const system = [
    `You help someone who learns ${name} at level A1-A2. Write one short, natural and correct reply that the learner could give to the last line.`,
    `Only the reply itself, in ${name}, at most 10 words. No question, no quotes, no slashes, no brackets, no explanation. Only if they ask for a name: the learner is called Robin.`,
    `The situation: ${conversation.scene}`,
    conversation.picture ? `In the picture: ${conversation.picture.description}` : '',
    conversation.language === 'pl' ? 'You do not know if the learner is a man or a woman. Use words that fit both.' : '',
  ]
    .filter(Boolean)
    .join('\n');
  const talk = history.map(({ who, text }) => `${who === 'they' ? 'They' : 'Learner'}: ${text}`).join('\n');
  return clean(await chat([{ role: 'system', content: system }, { role: 'user', content: `${talk}\nLearner:` }], options)).replace(/^Learner:\s*/, '');
}

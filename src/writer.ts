// Writes the next line of a conversation with the writer model. What it is
// told is in writer/instructions.md; this file only picks the right parts of it.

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
  questions: Map<string, string>; // the question from "Ask" for each item of "Done when"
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
      const ask = (text.match(/^Ask: (.*)$/m)?.[1] ?? '').split('|').map((question) => question.trim());
      const questions: Brief['questions'] = new Map();

      for (const item of (text.match(/^Done when: (.*)$/m)?.[1] ?? '').split(';').filter((part) => part.trim())) {
        const [, name, number] = item.match(/^(.*)\((\d+)\)\s*$/) ?? [];
        const question = ask[Number(number) - 1];

        if (!question) {
          throw new Error(`instructions.md, ${id}: "${item.trim()}" needs the number of a question in "Ask", such as (1).`);
        }

        questions.set(name.trim(), question);
      }

      // "Done when" is for the judge. The writer only hears what is still open.
      briefs.set(id, { text: text.replace(/^Done when:.*$/m, '').trim(), doneWhen: [...questions.keys()], questions });
    }
  }

  return {
    rules: need('Rules'),
    picture: need('Picture'),
    languages: { en: need('Language: en'), nl: need('Language: nl'), pl: need('Language: pl') },
    briefs,
  };
}

const simplify = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

// What is wrong with a written line. "hard": never show it. "soft": better to
// ask for another one. It was said earlier in the talk, or it guesses whether
// the learner is a man or a woman.
export function lineProblem(line: string, { language, earlier, close }: { language: Language; earlier: string[]; close: boolean }): 'hard' | 'soft' | null {
  const sentences = line.split(/[.!?…]+(?:\s|$)/u).filter((s) => s.trim()).length;
  const said = earlier.map(simplify);
  const markup = /[*_#`<>{}[\]]|\((?:OPEN|CLOSE)|^\p{L}+:\s/u;

  if (!simplify(line) || sentences > 3 || markup.test(line) || said.at(-1) === simplify(line) || (close && line.includes('?'))) {
    return 'hard';
  }

  const gendered = /(?<!\p{L})(?:pan|pani|pana|panu|panią|państwo|państwa|państwu)(?!\p{L})|\p{L}ł[ae]?(?:by)?ś(?!\p{L})/iu;
  return said.includes(simplify(line)) || (language === 'pl' && gendered.test(line)) ? 'soft' : null;
}

const clean = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“„”]+|["'“”]+$/gu, '');

// After this many good replies the writer returns to what is still open. One
// reply sooner when only one thing is left.
const RETURN_AFTER = 3;

// What the writer must work towards. It easily asks again what it was told, and
// it cannot count, so the note does both: it says what is settled, and after a
// few good replies it gives the question for the first open item. Never right
// after a skip: the learner does not want that question now.
function openNote(history: Said[], open: string[], questions: Brief['questions']): string {
  const replies = history.filter((h) => h.who === 'learner').length;
  const first = 'React to the learner or answer their question first.';

  if (replies >= (open.length === 1 ? RETURN_AFTER - 1 : RETURN_AFTER) && history.at(-1)?.who === 'learner') {
    return `(${first} Then ask only this: "${questions.get(open[0]) ?? ''}")`;
  }

  const settled = [...questions.keys()].filter((item) => !open.includes(item));
  const known = settled.length > 0 ? `The learner has already ${settled.join('; ')}: do not ask that. ` : '';
  return `(${known}OPEN: the learner has not yet ${open.join('; ')}. ${first})`;
}

const SKIPPED = '(The learner skips this question. Ask the next one.)';

export class Writer {
  private readonly language: Language;
  private readonly system: string;
  private readonly questions: Brief['questions'];
  private readonly options: AskOptions;

  constructor(conversation: Conversation, instructions: Instructions, options: AskOptions = {}) {
    const { id, language, picture } = conversation;
    this.language = language;
    this.questions = instructions.briefs.get(id)?.questions ?? new Map();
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

  // Loads the model and lets it read the instructions, which takes several
  // seconds. The first real line then comes quickly.
  async warmUp(opening: string): Promise<void> {
    await chat(this.messages([{ who: 'they', text: opening }], ''), { ...this.options, maxTokens: 1 });
  }

  next(history: Said[], open: string[]): Promise<string> {
    return this.write(history, openNote(history, open, this.questions), false);
  }

  close(history: Said[]): Promise<string> {
    return this.write(history, '(CLOSE)', true);
  }

  private messages(history: Said[], note: string): Message[] {
    const messages: Message[] = [
      { role: 'system', content: this.system },
      { role: 'user', content: '(The conversation starts.)' },
    ];

    for (const { who, text } of history) {
      if (who === 'they' && messages.at(-1)!.role === 'assistant') {
        messages.push({ role: 'user', content: SKIPPED });
      }

      messages.push({ role: who === 'they' ? 'assistant' : 'user', content: text });
    }

    const last = messages.at(-1)!;

    if (last.role === 'assistant') {
      messages.push({ role: 'user', content: `${SKIPPED}\n\n${note}`.trim() });
    } else {
      last.content = `${last.content}\n\n${note}`;
    }

    return messages;
  }

  // Two tries, the second with more variation. A "soft" problem is still better
  // than no line at all.
  private async write(history: Said[], note: string, close: boolean): Promise<string> {
    const earlier = history.filter((h) => h.who === 'they').map((h) => h.text);
    let problem: unknown;
    let usable: string | null = null;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const line = clean(await chat(this.messages(history, note), { ...this.options, temperature: attempt ? 0.7 : undefined }));
        const wrong = lineProblem(line, { language: this.language, earlier, close });

        if (!wrong) {
          return line;
        }

        if (wrong === 'soft') {
          usable = line;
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

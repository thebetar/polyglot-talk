// Plays conversations with the real models and prints them, to read them
// through. It uses the app's own code.
//
//   npm run play -- --lang pl
//   npm run play -- --id nl-bij-de-bakker --replies "Een brood|Nee, dank u|Pinnen"
//
// Without --replies the writer also plays the learner, with the code behind
// "Show an example answer".

import { parseArgs } from 'node:util';
import { checkProgress, judge } from '../src/judge.ts';
import { OllamaError, warmUp } from '../src/ollama.ts';
import { historyOf, Session } from '../src/session.ts';
import { suggest } from '../src/tip.ts';
import type { Conversation } from '../src/types.ts';
import { lineProblem, Writer, writeExample } from '../src/writer.ts';
import { readConversations, readInstructions } from './files.ts';

const { values: args } = parseArgs({ options: { lang: { type: 'string' }, id: { type: 'string' }, replies: { type: 'string' } } });
const instructions = readInstructions();
const chosen = readConversations().filter((c) => (!args.lang || c.language === args.lang) && (!args.id || args.id.split(',').includes(c.id)));
const notes: string[] = [];
const waits: number[] = [];

async function play(conversation: Conversation) {
  const { id, language, scene, picture } = conversation;
  const writer = new Writer(conversation, instructions);
  const timed = async (line: Promise<string>) => {
    const start = performance.now();
    await line;
    waits.push(performance.now() - start);
    return line;
  };

  let tip: Promise<string | null> = Promise.resolve(null);
  const session = new Session(conversation.opening, {
    judge: async (line, reply) => (await judge({ language, scene, say: line.say, picture: picture?.description, reply })).verdict,
    doneWhen: instructions.briefs.get(id)!.doneWhen,
    progress: async (history, open) => {
      const progress = await checkProgress(scene, history, open);
      console.log(`        [done: ${progress.achieved.join('; ') || '-'}${progress.leaving ? ' | leaving' : ''}${progress.waiting ? ` | ${progress.waiting}` : ''}]`);
      return progress;
    },
    next: (history, direction) => timed(writer.next(history, direction)),
    close: (history, waiting) => timed(writer.close(history, waiting)),
    tip: (line, reply, mistake, signal) => (tip = suggest(language, line.say, reply, mistake, { signal })),
  });

  console.log(`\n### ${id}\nThey:    ${session.state.line.say}`);
  await writer.warmUp(session.state.line.say);
  const replies = args.replies?.split('|');
  let rejected = 0;

  for (let i = 0; session.state.phase === 'ready' && i < 30; i++) {
    const reply = replies ? replies[i] : await writeExample(conversation, historyOf(session.state.entries));

    if (!reply) {
      break;
    }

    console.log(`Learner: ${reply}`);
    const verdict = await session.send(reply);

    if (verdict?.result === 'retry') {
      rejected++;
      console.log(`        [rejected: ${verdict.reason}]`);

      if (!replies && rejected > 2) {
        console.log('        [skipped]');
        await session.skip();
      }
    }

    const last = session.state.entries.at(-1)!;

    const better = await tip;
    tip = Promise.resolve(null);

    if (better) {
      console.log(`        [better: ${better}]`);
    }

    if (last.kind === 'line') {
      const problem = lineProblem(last.line.say, { language, earlier: [], close: false });
      console.log(`They:    ${last.line.say}${problem ? `   <-- ${problem}` : ''}`);
    }
  }

  const { phase, counts, error } = session.state;
  notes.push(`${id}: ${phase}, ${counts.good} replies, ${rejected} rejected, ${counts.skipped} skipped${error ? `, ${error}` : ''}`);
}

try {
  await warmUp();

  for (const conversation of chosen) {
    await play(conversation);
  }
} catch (error) {
  console.error(error instanceof OllamaError ? `${error.message}\n${error.fix}` : error);
  process.exitCode = 2;
}

waits.sort((a, b) => a - b);
console.log(`\n${notes.join('\n')}`);
console.log(`next line: median ${(waits[waits.length >> 1] / 1000).toFixed(1)} s, slowest ${((waits.at(-1) ?? 0) / 1000).toFixed(1)} s`);

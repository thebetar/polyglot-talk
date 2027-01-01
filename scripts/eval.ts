// Measures the judge with the real model, with the app's own code.
//
//   npm run eval
//   npm run eval -- --lang pl --only examples --verbose
//
// --only: labelled (test/data/labelled.json), examples or wrong (the openings and
// test/data/scripted.json), done (test/data/done.json: is the conversation done?),
// or tips (labelled replies with and without a mistake: is there a right tip?)

import { parseArgs } from 'node:util';
import { checkProgress, judge } from '../src/judge.ts';
import type { JudgeInput, Scores, Verdict, Waiting } from '../src/judge.ts';
import { DEFAULT_BASE_URL, JUDGE, OllamaError, setBaseUrl, warmUp } from '../src/ollama.ts';
import { suggest } from '../src/tip.ts';
import type { Language, Said } from '../src/types.ts';
import { simplify } from '../src/writer.ts';
import { LANGUAGES, readConversations, readInstructions, readJson } from './files.ts';

const GROUPS = ['labelled', 'examples', 'wrong'] as const;

interface Case extends JudgeInput {
  group: (typeof GROUPS)[number];
  from: string;
  accept: boolean;
  better?: string[]; // for a reply with a mistake: every right correction
  correct?: boolean; // a reply without a mistake
}

interface Labelled {
  set: string;
  kind: string;
  language: Language;
  scene: string;
  picture?: string;
  say: string;
  reply: string;
  accept: boolean;
  better?: string[];
}

// A line that fits a conversation, and a good or clearly wrong reply to it.
interface Scripted {
  conversation: string;
  say: string;
  reply: string;
  accept: boolean;
}

// A conversation, and whether it is done after the last reply.
interface Talk {
  conversation: string;
  name: string;
  said: string[]; // they, learner, they, ...
  done: boolean;
  waiting?: Waiting; // what the learner now waits for
}

function loadCases(): Case[] {
  const cases: Case[] = readJson<Labelled[]>('test/data/labelled.json').map(({ set, kind, ...item }) => ({
    ...item,
    group: 'labelled',
    from: `${set}: ${kind}`,
    correct: kind === 'correct',
  }));

  const scripted = readJson<Scripted[]>('test/data/scripted.json');

  for (const { id, language, scene, picture, opening } of readConversations()) {
    const own = scripted.filter(({ conversation }) => conversation === id);

    for (const { say, reply, accept } of [{ say: opening.say, reply: opening.example, accept: true }, ...own]) {
      cases.push({ group: accept ? 'examples' : 'wrong', from: id, language, scene, picture: picture?.description, say, reply, accept });
    }
  }

  return cases;
}

const describe = (verdict: Verdict) => (verdict.result === 'retry' ? `retry (${verdict.reason})` : verdict.result);
const numbers = (s?: Scores) => (s ? `fits=${s.fits.toFixed(2)} talk=${s.talk.toFixed(2)} belongs=${s.belongs.toFixed(2)} lang=${s.lang} form=${s.form.toFixed(2)} grammar=${s.grammar.toFixed(2)}` : 'plain code');

const { values: args } = parseArgs({
  options: {
    url: { type: 'string', default: DEFAULT_BASE_URL },
    lang: { type: 'string' },
    only: { type: 'string' },
    verbose: { type: 'boolean', default: false },
  },
});

const cases = loadCases().filter((c) => (!args.lang || c.language === args.lang) && (!args.only || c.group === args.only));

const sentences = args.only && args.only !== 'tips' ? [] : loadCases().filter((c) => (c.better || c.correct) && (!args.lang || c.language === args.lang));
const talks = args.only && args.only !== 'done' ? [] : readJson<Talk[]>('test/data/done.json').filter((t) => !args.lang || t.conversation.startsWith(args.lang));
const total = cases.length + talks.length;

if (total + sentences.length === 0) {
  console.error(`Nothing to test. --lang is one of ${LANGUAGES.join(', ')}; --only is one of ${GROUPS.join(', ')}, done, tips.`);
  process.exit(2);
}

const right = new Map<string, [correct: number, total: number]>();
const tips = new Map<string, { mistakes: number; right: number; wrong: number; correct: number; needless: number }>();
const times: number[] = [];
let misses = 0;
let flagged = 0;

try {
  setBaseUrl(args.url);
  await warmUp();

  for (const item of cases) {
    const start = performance.now();
    const { verdict, scores } = await judge(item);

    if (scores) {
      times.push(performance.now() - start);
    }

    const correct = (verdict.result !== 'retry') === item.accept;
    const marked = verdict.result === 'good' && verdict.mistake;
    const withMistakes = item.group === 'examples' && marked;
    const key = `${item.language} ${item.group}`;
    const [n, total] = right.get(key) ?? [0, 0];
    right.set(key, [n + Number(correct), total + 1]);
    misses += Number(!correct);

    flagged += Number(withMistakes);

    if (!correct || withMistakes || args.verbose) {
      const label = correct ? (withMistakes ? 'note' : 'ok  ') : 'MISS';
      console.log(`${label} ${item.language} ${item.group} [${item.from}] want=${item.accept ? 'accept' : 'reject'} got=${describe(verdict)} ${numbers(scores)}\n       ${item.say}\n       > ${item.reply}`);
    }
  }
  const instructions = readInstructions();
  const scenes = new Map(readConversations().map((c) => [c.id, c.scene]));

  for (const talk of talks) {
    const history = talk.said.map((text, i): Said => ({ who: i % 2 ? 'learner' : 'they', text }));
    const open = instructions.briefs.get(talk.conversation)!.doneWhen;
    const { achieved, leaving, waiting } = await checkProgress(scenes.get(talk.conversation)!, history, open);
    const correct = (leaving || achieved.length === open.length) === talk.done && (talk.waiting === undefined || talk.waiting === waiting);
    const key = `${talk.conversation.slice(0, 2)} done`;
    const [n, all] = right.get(key) ?? [0, 0];
    right.set(key, [n + Number(correct), all + 1]);
    misses += Number(!correct);

    if (!correct || args.verbose) {
      console.log(`${correct ? 'ok  ' : 'MISS'} ${talk.conversation} "${talk.name}" want=${talk.done ? 'done' : 'not done'} leaving=${leaving} waiting=${waiting} achieved=${achieved.join('; ')}`);
    }
  }

  // Prints every tip that is not on the list of right ones: it can still be right.
  for (const item of sentences) {
    const { language, say, reply, better } = item;
    const { verdict } = await judge(item);
    const tip = verdict.result === 'good' ? await suggest(language, say, reply, verdict.mistake) : null;
    const right = tip !== null && Boolean(better?.map(simplify).includes(simplify(tip)));
    const counts = tips.get(language) ?? { mistakes: 0, right: 0, wrong: 0, correct: 0, needless: 0 };
    counts.mistakes += Number(Boolean(better));
    counts.correct += Number(!better);
    counts.right += Number(right);
    counts.wrong += Number(Boolean(better) && tip !== null && !right);
    counts.needless += Number(!better && tip !== null);
    tips.set(language, counts);

    if (args.verbose || (better ? !right : tip)) {
      console.log(`tip ${language} ${better ? (tip ? 'NOT ON THE LIST' : 'none') : tip ? 'NEEDLESS' : 'none needed'}: ${reply}\n       -> ${tip ?? '-'}`);
    }
  }
} catch (error) {
  console.error(error instanceof OllamaError ? `${error.message}\n${error.fix}` : error);
  process.exit(2);
}

times.sort((a, b) => a - b);
if (total) {
  console.log(`\n${JUDGE.name}: ${total - misses}/${total} correct`);
}

for (const [key, [n, total]] of right) {
  console.log(`  ${key.padEnd(12)} ${n}/${total}`);
}

if (flagged) {
  console.log(`  ${flagged} example(s) accepted, but marked as not perfect (see the notes above)`);
}

for (const [language, { mistakes, right, wrong, correct, needless }] of tips) {
  console.log(`  ${language} replies with a mistake: ${right}/${mistakes} got a right tip, ${wrong} another tip; replies without: ${needless}/${correct} got a needless tip`);
}

if (times.length) {
  console.log(`  time per reply: median ${Math.round(times[Math.floor(times.length / 2)] ?? 0)} ms, slowest ${Math.round(times.at(-1) ?? 0)} ms`);
}
process.exitCode = misses ? 1 : 0;

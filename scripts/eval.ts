// Measures the judge with the real model, with the app's own code.
//
//   npm run eval
//   npm run eval -- --lang pl --only examples --verbose
//
// --only: labelled (test/data/labelled.json), examples or wrong (the openings and
// test/data/scripted.json), or done (test/data/done.json: is the conversation done?)

import { parseArgs } from 'node:util';
import { checkProgress, judge } from '../src/judge.ts';
import type { JudgeInput, Scores, Verdict } from '../src/judge.ts';
import { DEFAULT_BASE_URL, JUDGE, OllamaError, setBaseUrl, warmUp } from '../src/ollama.ts';
import type { Language, Said } from '../src/types.ts';
import { LANGUAGES, readConversations, readInstructions, readJson } from './files.ts';

const GROUPS = ['labelled', 'examples', 'wrong'] as const;

interface Case extends JudgeInput {
  group: (typeof GROUPS)[number];
  from: string;
  accept: boolean;
  grammar?: 'mistake' | 'correct'; // a sentence with one small mistake, or without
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
}

function loadCases(): Case[] {
  const cases: Case[] = readJson<Labelled[]>('test/data/labelled.json').map(({ set, kind, ...item }) => ({
    ...item,
    group: 'labelled',
    from: `${set}: ${kind}`,
    grammar: set === 'smallmistake' ? (kind as Case['grammar']) : undefined,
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
const numbers = (s?: Scores) => (s ? `fits=${s.fits.toFixed(2)} lang=${s.lang} form=${s.form.toFixed(2)}` : 'plain code');

const { values: args } = parseArgs({
  options: {
    url: { type: 'string', default: DEFAULT_BASE_URL },
    lang: { type: 'string' },
    only: { type: 'string' },
    verbose: { type: 'boolean', default: false },
  },
});

const cases = loadCases().filter((c) => (!args.lang || c.language === args.lang) && (!args.only || c.group === args.only));

const talks = args.only && args.only !== 'done' ? [] : readJson<Talk[]>('test/data/done.json').filter((t) => !args.lang || t.conversation.startsWith(args.lang));
const total = () => cases.length + talks.length;

if (total() === 0) {
  console.error(`Nothing to test. --lang is one of ${LANGUAGES.join(', ')}; --only is one of ${GROUPS.join(', ')}, done.`);
  process.exit(2);
}

const right = new Map<string, [correct: number, total: number]>();
const grammar = new Map<string, [flagged: number, total: number]>();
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
    const withMistakes = item.group === 'examples' && verdict.result === 'mistakes';
    const key = `${item.language} ${item.group}`;
    const [n, total] = right.get(key) ?? [0, 0];
    right.set(key, [n + Number(correct), total + 1]);
    misses += Number(!correct);

    if (item.grammar) {
      const name = `${item.language} ${item.grammar}`;
      const [k, all] = grammar.get(name) ?? [0, 0];
      grammar.set(name, [k + Number(verdict.result === 'mistakes'), all + 1]);
    }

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
    const { achieved, leaving } = await checkProgress(scenes.get(talk.conversation)!, history, open);
    const correct = (leaving || achieved.length === open.length) === talk.done;
    const key = `${talk.conversation.slice(0, 2)} done`;
    const [n, all] = right.get(key) ?? [0, 0];
    right.set(key, [n + Number(correct), all + 1]);
    misses += Number(!correct);

    if (!correct || args.verbose) {
      console.log(`${correct ? 'ok  ' : 'MISS'} ${talk.conversation} "${talk.name}" want=${talk.done ? 'done' : 'not done'} leaving=${leaving} achieved=${achieved.join('; ')}`);
    }
  }
} catch (error) {
  console.error(error instanceof OllamaError ? `${error.message}\n${error.fix}` : error);
  process.exit(2);
}

times.sort((a, b) => a - b);
console.log(`\n${JUDGE.name}: ${total() - misses}/${total()} correct`);

for (const [key, [n, total]] of right) {
  console.log(`  ${key.padEnd(12)} ${n}/${total}`);
}

for (const [name, [n, total]] of grammar) {
  const [language, kind] = name.split(' ');
  console.log(`  ${language} ${kind === 'mistake' ? 'small grammar mistakes noticed' : 'correct sentences wrongly flagged'}: ${n}/${total}`);
}

if (flagged) {
  console.log(`  ${flagged} example(s) accepted, but marked "with mistakes" (see the notes above)`);
}

if (times.length) {
  console.log(`  time per reply: median ${Math.round(times[Math.floor(times.length / 2)] ?? 0)} ms, slowest ${Math.round(times.at(-1) ?? 0)} ms`);
}
process.exitCode = misses ? 1 : 0;

// Measures the judge against a real model in Ollama, with the app's own code.
//
//   npm run eval -- --model d1
//   npm run eval -- --lang pl --only examples --verbose
//
// --only: labelled (test/data/labelled.json), examples or wrong (both from the conversations)

import { readdirSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { judge } from '../src/judge.ts';
import type { JudgeInput, Scores, Verdict } from '../src/judge.ts';
import { DEFAULT_BASE_URL, DEFAULT_MODEL, OllamaError, setBaseUrl, warmUp } from '../src/ollama.ts';
import type { Conversation, Language } from '../src/types.ts';

const GROUPS = ['labelled', 'examples', 'wrong'] as const;
const LANGUAGES = ['en', 'nl', 'pl'] as const;

interface Case extends JudgeInput {
  group: (typeof GROUPS)[number];
  from: string;
  accept: boolean;
}

interface Labelled {
  kind: string;
  language: Language;
  scene: string;
  picture?: string;
  say: string;
  reply: string;
  accept: boolean;
}

const root = new URL('../', import.meta.url);
const readJson = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, root), 'utf8')) as T;

function loadCases(): Case[] {
  const cases: Case[] = readJson<Labelled[]>('test/data/labelled.json').map(({ kind, ...item }) => ({ ...item, group: 'labelled', from: kind }));

  for (const language of LANGUAGES) {
    for (const file of readdirSync(new URL(`src/conversations/${language}/`, root)).sort()) {
      const conversation = readJson<Conversation>(`src/conversations/${language}/${file}`);

      conversation.turns.forEach((turn, i) => {
        const common = { language, scene: conversation.scene, say: turn.say, goal: turn.goal, picture: conversation.picture?.description, from: `${conversation.id} ${i + 1}` };
        cases.push({ ...common, group: 'examples', reply: turn.example, accept: true });

        if (turn.wrong) {
          cases.push({ ...common, group: 'wrong', reply: turn.wrong, accept: false });
        }
      });
    }
  }

  return cases;
}

const describe = (verdict: Verdict) => (verdict.result === 'retry' ? `retry (${verdict.reason})` : verdict.result);
const numbers = (s?: Scores) => (s ? `fits=${s.fits.toFixed(2)} lang=${s.lang} form=${s.form.toFixed(2)}` : 'plain code');

const { values: args } = parseArgs({
  options: {
    model: { type: 'string', default: DEFAULT_MODEL },
    url: { type: 'string', default: DEFAULT_BASE_URL },
    lang: { type: 'string' },
    only: { type: 'string' },
    verbose: { type: 'boolean', default: false },
  },
});

const cases = loadCases().filter((c) => (!args.lang || c.language === args.lang) && (!args.only || c.group === args.only));

if (cases.length === 0) {
  console.error(`Nothing to test. --lang is one of ${LANGUAGES.join(', ')}; --only is one of ${GROUPS.join(', ')}.`);
  process.exit(2);
}

const right = new Map<string, [correct: number, total: number]>();
const times: number[] = [];
let misses = 0;
let flagged = 0;

try {
  setBaseUrl(args.url);
  await warmUp(args.model);

  for (const item of cases) {
    const start = performance.now();
    const { verdict, scores } = await judge(args.model, item);

    if (scores) {
      times.push(performance.now() - start);
    }

    const correct = (verdict.result !== 'retry') === item.accept;
    const withMistakes = item.group === 'examples' && verdict.result === 'mistakes';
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
} catch (error) {
  console.error(error instanceof OllamaError ? `${error.message}\n${error.fix}` : error);
  process.exit(2);
}

times.sort((a, b) => a - b);
console.log(`\n${args.model}: ${cases.length - misses}/${cases.length} correct`);

for (const [key, [n, total]] of right) {
  console.log(`  ${key.padEnd(12)} ${n}/${total}`);
}

if (flagged) {
  console.log(`  ${flagged} example(s) accepted, but marked "with mistakes" (see the notes above)`);
}

console.log(`  time per reply: median ${Math.round(times[Math.floor(times.length / 2)] ?? 0)} ms, slowest ${Math.round(times.at(-1) ?? 0)} ms`);
process.exitCode = misses ? 1 : 0;

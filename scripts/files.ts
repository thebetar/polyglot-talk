// Reads the content from disk, for the scripts. The app itself uses Vite for this.

import { readdirSync, readFileSync } from 'node:fs';
import type { Conversation, Language } from '../src/types.ts';
import { parseInstructions } from '../src/writer.ts';

export const LANGUAGES = ['en', 'nl', 'pl'] as const satisfies Language[];

const root = new URL('../', import.meta.url);
const readText = (path: string) => readFileSync(new URL(path, root), 'utf8');

export const readJson = <T>(path: string): T => JSON.parse(readText(path)) as T;

export const readConversations = (): Conversation[] =>
  LANGUAGES.flatMap((language) =>
    readdirSync(new URL(`src/conversations/${language}/`, root))
      .sort()
      .map((file) => readJson<Conversation>(`src/conversations/${language}/${file}`)),
  );

export const readInstructions = () => parseInstructions(readText('src/writer/instructions.md'));

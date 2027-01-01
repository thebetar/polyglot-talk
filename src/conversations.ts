// Every conversation in src/conversations, in the order of the file names, and
// the pictures they use. A new file is picked up by itself. Also the instructions
// for the writer, which have a brief for each conversation.

import type { Conversation, Language } from './types.ts';
import { parseInstructions } from './writer.ts';
import instructionsText from './writer/instructions.md?raw';

const files = import.meta.glob<Conversation>('./conversations/*/*.json', { eager: true, import: 'default' });
const pictures = import.meta.glob<string>('./pictures/*.svg', { eager: true, query: '?url', import: 'default' });

export const CONVERSATIONS: Conversation[] = Object.keys(files)
  .sort()
  .map((path) => files[path]);

export const conversationsIn = (language: Language) => CONVERSATIONS.filter((c) => c.language === language);

export const pictureUrl = (file: string): string | undefined => pictures[`./pictures/${file}`];

export const INSTRUCTIONS = parseInstructions(instructionsText);

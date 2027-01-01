export type Language = 'en' | 'nl' | 'pl';

export interface Turn {
  say: string; // the other person's line
  translation?: string; // in English, shown on request; left out in English conversations
  goal: string; // what a reply should achieve, in English, read by the judge
  example: string; // a good reply
  wrong?: string; // a clearly wrong reply in the right language, only used by `npm run eval`
}

export interface Picture {
  file: string; // a file in src/pictures
  alt: string; // for screen readers; must not give the answers away
  description: string; // everything the picture shows, in English, read by the judge
}

export interface Conversation {
  id: string;
  language: Language;
  title: string; // in the language itself
  description: string; // in English
  scene: string; // who talks to whom and where, in English, read by the judge
  picture?: Picture;
  turns: Turn[];
}

// One accepted line of a conversation, in order.
export interface Said {
  who: 'they' | 'learner';
  text: string;
}

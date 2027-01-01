export type Language = 'en' | 'nl' | 'pl';

// How a conversation starts. The writer model writes the lines after it.
export interface Opening {
  say: string; // the other person's line
  translation?: string; // in English, shown on request; left out in English conversations
  example: string; // a good reply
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
  opening: Opening;
}

// One accepted line of a conversation, in order.
export interface Said {
  who: 'they' | 'learner';
  text: string;
}

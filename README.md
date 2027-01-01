# Polyglot Talk

Practise everyday conversations in English, Dutch or Polish by typing your own replies. One small AI model on your computer plays the other person, and a second one decides whether your reply works.

There is no list of right answers: "A cappuccino, please", "Just water" and "Nothing for me, thanks" can all be good. What you type stays on your computer.

| Menu | Conversation | Setup |
| --- | --- | --- |
| ![Menu with three language buttons and ten conversations](docs/screenshots/menu.png) | ![A Dutch conversation: replies, verdicts, and the next line being written](docs/screenshots/dialogue.png) | ![Setup screen with four steps and two models to download](docs/screenshots/setup.png) |

There are 30 conversations, ten per language: ordering in a café, renting a bike, buying a train ticket, describing a picture, and more. The level is beginner (A1 to A2).

## Quick start

You need:

- [Node.js](https://nodejs.org) 22.18 or later
- [Ollama](https://ollama.com/download) 0.40.4 or later, the free program that runs the models
- 15.5 GB of disk space for the two models
- about 7 GB of free memory for the writer; the judge runs on your graphics card, if you have one

```
git clone https://github.com/thebetar/polyglot-talk.git
cd polyglot-talk
npm install
npm start
```

Your browser opens http://localhost:5173. If something is missing, a setup screen says what it is. It downloads a model only when you click Download. You need both models to start.

## How it works

Every conversation is free. The other person reacts to what you say, and it ends when everything is settled or when you say goodbye. Only the first line and the goodbye are the same every time.

| Model | Job |
| --- | --- |
| `nemotron-3.5-decision:8b`, the judge | Answers fixed questions with a probability. It writes no text. |
| `qwen3.5:9b`, the writer | Writes the other person's next line, the tip under your reply, a translation or an example answer. |

**Is the reply good?** Plain code first stops an empty reply, and a reply that only repeats the question. Then the judge gets the scene, the line and your reply, and answers a few fixed questions. Does it answer the line, is it small talk or a question, or does it belong in this scene in another way? One yes is enough. Which language is it, is it only a name, and can you understand it? Fixed rules turn the answers into a verdict, in this order: wrong language, does not fit, hard to understand. Otherwise the conversation goes on, also when your reply has a mistake in it. A reply that belongs in the scene but is no answer, such as "Card." after "Small or large?", is always clear enough.

For example, in the café, after "Good morning! What can I get you?":

| Reply | Answers it | Small talk or question | Belongs here | Language | Verdict |
| --- | --- | --- | --- | --- | --- |
| How much is a tea? | 1.00 | 1.00 | 1.00 | English | That works! |
| I want drink a coffee | 1.00 | 0.00 | 1.00 | English | That works! Better: I want to drink a coffee. |
| My brother lives in Spain. | 0.00 | 1.00 | 0.22 | English | That works! |
| The moon is made of glass. | 0.00 | 0.17 | 0.05 | English | I don't see how that answers it. Try it another way? |
| Een koffie, alstublieft. | 1.00 | 0.00 | 1.00 | Dutch | I think that is another language. Can you say it in English? |

The first reply also got a tip in this test, "How much is a cup of tea?", although nothing is wrong with it.

**Can it be better?** After the next line is there, the writer looks for mistakes in your reply. The judge then compares the two: does this repair a real mistake, does it still mean the same, and is no mistake left? Only then you see it in grey under your reply, as "Better: ...". It is a tip: the reply still counts as good.

**Is the conversation done?** Every conversation has a short list, such as "ordered something" and "said if they stay here or take it away". After each good reply the judge checks what you have done, and whether you asked something or did not understand. The writer always responds to that first. What is still open is only a direction. If a line only repeats the last question, the app removes that question; if a line breaks the rules, the writer gets a second try. When the list is done, or when you say goodbye, the other person says a fixed goodbye. If you still wait for an answer, the writer gives that first.

The questions and limits are in [src/judge.ts](src/judge.ts).

## How good is it?

Measured on 1 January 2027 with `npm run eval` and Ollama 0.40.24:

| Test | English | Dutch | Polish |
| --- | --- | --- | --- |
| Labelled replies: good, wrong, small talk, another language, names, questions back | 125/126 | 144/146 | 132/134 |
| Good example replies are accepted | 61/61 | 64/64 | 63/63 |
| Clearly wrong replies are refused | 19/20 | 20/20 | 19/20 |
| Is the conversation done? | 11/11 | 18/19 | 14/14 |
| Mistakes that got a tip | 21/21 | 19/21 | 18/21 |
| ...and the tip was fully right | 21/21 | 18/21 | 17/21 |
| Correct sentences that got a tip | 0/21 | 0/21 | 0/21 |

Read these numbers with care. The tests are small, and they were written by the AI assistant that also wrote the questions for the judge. The wording was tuned on many of the same replies, so expect more mistakes with real learners.

Most misses are wrong replies that pass, such as only "Yes." to "What can I get you?". That is a choice: a good reply that is refused is worse for a learner. In test conversations, a few correct replies did get a needless tip.

The lines of the writer are not scored. They were only read through.

On a laptop with an Intel i9-13900H, 32 GB of memory and an NVIDIA RTX 4050 with 6 GB (Linux, balanced power profile), a verdict takes about 3 seconds. In three conversations in the browser, the next line was there 9 to 12.5 seconds after Send, and a tip 3 to 6 seconds after that. The judge runs mostly on the graphics card, the writer on the processor. Other hardware was not tested.

## Limits

- **It does not find every mistake, and a tip can be wrong.** That is why a good reply gets "That works!" and not "Correct!". See the numbers above.
- It does not explain grammar. You get a verdict, a tip and an example answer, no more.
- The lines are written on the spot, so the other person can say something odd, count wrong or make a mistake. Polish has the most mistakes, and there the other person sometimes says "ty" where that is too informal.
- In the picture conversations, the other person sometimes names things before you do.
- An example answer in Polish can be in the male or the female form.
- No native speaker has checked the Dutch and Polish yet. Corrections are welcome.
- No speech.

## Changing what the conversations are about

[src/writer/instructions.md](src/writer/instructions.md) holds everything the writer knows: general rules, a part per language, and a brief for each conversation. You can edit it without touching the code.

```
## Conversation: nl-bij-de-bakker

You: the baker, behind the counter. Formal.
Topics: Wat mag het zijn? | Wilt u het brood gesneden? (only if they order bread) | Mag het anders nog iets zijn? | Wilt u pinnen of contant betalen?
Facts: whatever bread, cake, pastry or snack they ask for, you have it today. Example prices: brood 3 euro, appeltaart 4 euro.
Goodbye: Dank u wel, fijne dag nog!
Done when: ordered something (1); said that their order is complete (3); chosen a way to pay, such as by card or in cash (4)
```

- The judge reads each item of `Done when` as "Has the learner ...?". Be exact: with "said how they pay", a question about the price counted as paying.
- `Topics` is a guide for the writer, not a list to finish. Text in ( ) says when a question fits.
- The number after an item is its question in `Topics`. When nothing new was done in two good replies, the app gives the writer the question of the first open item. It never does that when you asked something or did not understand.
- Use three or four items: with two, a conversation can end after two replies.

To read how a conversation goes, let the writer play both sides, or give the replies yourself. A reply that no longer fits what was asked is rejected and passed over:

```
npm run play -- --id nl-bij-de-bakker
npm run play -- --id nl-bij-de-bakker --replies "Een brood|Nee, dank u|Pinnen"
```

## Adding a conversation

Add a brief to the instructions file, and a JSON file with the opening to `src/conversations/en`, `nl` or `pl`. The number in the file name sets its place in the menu.

```json
{
  "id": "nl-op-de-markt",
  "language": "nl",
  "title": "Op de markt",
  "description": "Buy fruit at the market",
  "scene": "A market. The seller talks to the learner, who is a customer.",
  "opening": {
    "say": "Goedemorgen! Wat mag het zijn?",
    "translation": "Good morning! What can I get you?",
    "example": "Een kilo appels, alstublieft."
  }
}
```

- `scene` is in English. The models read it, the learner does not see it.
- `example` is a good reply to the opening. English conversations have no `translation`.
- For the eval, add a few lines with a good and a clearly wrong reply to `test/data/scripted.json`.
- For a picture, add an SVG to `src/pictures` and a `picture` with `file`, `alt` and `description`. The models cannot see the picture: they only read the description, so describe everything a learner could mention.

The tests expect ten conversations per language, so replace one, or change the number in `test/conversations.test.ts`. Then check it:

```
npm run check
npm run eval -- --lang nl --only examples
npm run play -- --id nl-op-de-markt
```

## Commands

| Command | What it does |
| --- | --- |
| `npm start` | Build the app, serve it on localhost and open the browser |
| `npm run dev` | The same while you change the code |
| `npm run check` | Types, unit tests and build |
| `npm run eval` | Measure the judge. Options: `--lang`, `--only labelled\|examples\|wrong\|done\|tips`, `--verbose` |
| `npm run play` | Play conversations in the terminal. Options: `--lang`, `--id`, `--replies` |

## Troubleshooting

- **"Ollama is running" stays on "Needs you".** Open http://127.0.0.1:11434 in your browser. It should say "Ollama is running". If not, open the Ollama app or run `ollama serve`.
- **Ollama runs, but the page cannot reach it.** Use the address http://localhost:5173. Ollama refuses pages from other addresses unless you allow them with its `OLLAMA_ORIGINS` setting.
- **Ollama is at another address.** Set `VITE_OLLAMA_URL`, for example `http://127.0.0.1:12000`, before `npm start`, or put it in a file named `.env.local`.
- **The first line takes long.** The writer is still loading. It starts as soon as you see the menu. Right after a restart of the laptop above, loading took 16 seconds and reading the instructions 9 seconds. After ten minutes without a reply, Ollama removes the models from memory again.
- **The next line cannot be written.** The writer needs about 7 GB of free memory. Close other programs and click Try again.
- **Port 5173 is in use.** Stop the other program. The port is fixed because the browser keeps your progress per address.
- **A good reply is refused.** Try other words or use Skip. An example that is refused is a bug: please report it.

## Privacy

The page talks only to Ollama on your own computer. Your language and the finished conversations are saved in your browser. Your replies are not saved.

## Licence

[MIT](LICENSE). The models have their own licences; see their pages on [ollama.com](https://ollama.com).

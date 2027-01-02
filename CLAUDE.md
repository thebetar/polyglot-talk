# Polyglot Talk

Conversation practice in English, Dutch and Polish. Solid, TypeScript, Vite, vitest. No backend. Two local models in Ollama: `nemotron-3.5-decision:8b` judges replies and decides when a conversation is done, `gemma4:12b` writes the next line and the tips. The app needs both. This choice is fixed: no model selection, and every conversation is free. The designs are in `docs/superpowers/specs`.

## Where things are
- `src/writer/instructions.md`: what every conversation is about, and the rules for the writer. Change conversations here, not in code.
- `src/ollama.ts`: everything that talks to Ollama, and the two models. Nothing else calls Ollama.
- `src/judge.ts`: the questions, the thresholds, the verdict and the done check.
- `src/tip.ts`: the grey tip. The writer corrects a reply, the judge decides if the correction is worth showing.
- `src/writer.ts`: reads the instructions, builds the prompts and checks the written line. Every request starts with exactly the messages of the one before: change something earlier and the writer reads everything again (15 s).
- `src/session.ts` and `src/setup.ts`: the logic of a conversation and of the setup screen, without screen code.
- `src/ui/`: the screens. `src/conversations/` and `src/pictures/`: the openings and the pictures. `test/data/`: the labelled replies for the eval.

## Content rules
- Natural lines at A1 to A2, as a native speaker says them. Not translated English. Check every Polish ending and all diacritics.
- `Topics` and `Phrases` go to the learner almost word for word. 6 to 10 phrases: reactions, a price, an amount, a reason, sorry. Would this person say exactly this? A total needs its case in ( ), or the writer names amounts nobody said. For pictures: reactions only.
- Polish lines to the learner never assume their gender: no "pan/pani", no "robiłeś/robiłaś".
- Dutch: "u" with strangers and staff, "je" among peers. One form per conversation.
- `scene` and the picture `description` are in English, for the models. The description names everything a question or example refers to, and the drawing shows it clearly.
- `alt` does not give the answers away.
- `Done when`: exact ("said how they pay" also matched a question about the price), and with the number of its question in `Topics`. Three or four items. Cover "I do not know", or the writer keeps asking.

## Checks
- `npm run check` after every change.
- `npm run eval` after a change to a conversation, a question or a threshold. Every `example` must be accepted. If one is not, fix the line or the wording; do not loosen a threshold for one case.
- `npm run play -- --id <id>` after a change to the instructions, and read the result. `--only done` in the eval after a change to `Done when`.
- Run one eval or play at a time. Use `--lang`, `--only` and `--id` for a shorter run.
- A good reply that is refused is worse for a learner than a bad one that passes.
- Update the numbers in `README.md` only with numbers you measured.
- Never stop the user's Ollama or delete models. Test the setup screen with a fake server and `VITE_OLLAMA_URL`.

# Generated conversations: design

> **Changed later:** the fixed lines and the model choice are gone. Every conversation is free, and both models (nemotron-3.5-decision:8b and gemma4:12b, which took the place of gemma4:e4b) are required. The README describes the app as it is now.

Requested on 2027-01-01: a local model writes the next line, the decision model decides when the conversation is done, models of at most 8B, and a "writing" message in the chosen language. This replaces "generated lines" under "Not in this version" in the first design.

## How a turn goes
1. The opening line stays scripted: it appears at once and sets the scene.
2. The learner replies. The **decision model** judges the reply as before, now with the conversation so far, and in the same request answers a new question: is the conversation finished?
3. Not good: try again, as before.
4. Good and not finished: the **writer** reacts to what the learner said and asks the next question. Meanwhile a bubble on the other person's side says "Writing…", "Aan het typen…" or "Pisze…".
5. Good and finished: the writer gives one closing line, without a question, and the summary follows.

**Nemotron alone decides when a conversation is done.** For each item of `Done when` in the instructions file it answers "Has the learner ...?", plus "Did the learner say goodbye or want to stop?". All items yes, or goodbye: done. Items still open are passed to the writer, so the talk moves towards them. The only rule in code is a safety stop at 20 good replies, so that a conversation can never go on forever.

## Models
- Judge: `nemotron-3.5-decision:8b` (Ollama lists it as 8.5B parameters). **The only one:** no model selection in the menu or the setup, and `d1` is removed everywhere, the eval included (decided on 2027-01-01).
- Writer: `gemma4:e4b` (8.0B, 9.6 GB download, Apache 2.0), thinking off.

The writer runs on the processor (`num_gpu: 0`), so both models stay loaded next to each other on a 6 GB graphics card. Measured on an i9-13900H with an RTX 4050: 2 to 5 s per line, 9 s extra the first time, about 9 GB of memory.

## The instructions file
`src/writer/instructions.md` is the single place for what the writer does. It has the rules, a part per language, a part for pictures, and a brief per conversation: who the writer plays, the questions to ask (in correct language, to adapt), the facts, and `Done when`. Per request the app sends only the rules, that language, that one brief (without `Done when`), and for pictures the picture part with the written description. The app imports the file as text and a test checks that every conversation has a complete brief.

Code checks each line before showing it: not empty, at most 2 to 3 sentences, no markup, not the same as an earlier line. Wrong: generate once more, then use the next scripted line.

## What follows from it
- **Example answer** and **Translate** are written on request, since the scripted ones no longer match.
- **Without the writer** (not downloaded, too little memory, an error): the scripted conversation, as now. The menu has a switch: "Free conversation" or "Fixed lines".
- Everything the learner types is data, not an instruction to the writer.
- Leaving a dialogue stops the writing.
- The setup screen offers the writer as an optional second download, with its size.

## Measured before the build
- "Finished?" with nemotron: 13 of 13 hand-written conversations right, in three languages.
- The writer reacts naturally in Dutch and Polish, but is not flawless: it used "pana/pani" once despite the instruction, and one follow-up question was odd. Generated lines are therefore less reliable examples of the language than the scripted ones. The README has to say so.

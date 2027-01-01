# Generated conversations: design

Requested on 2027-01-01: a local model writes the next line, the decision model decides when the conversation is done, models of at most 8B, and a "writing" message in the chosen language. This replaces "generated lines" under "Not in this version" in the first design.

## How a turn goes
1. The opening line stays scripted: it appears at once and sets the scene.
2. The learner replies. The **decision model** judges the reply as before, now with the conversation so far, and in the same request answers a new question: is the conversation finished?
3. Not good: try again, as before.
4. Good and not finished: the **writer** reacts to what the learner said and asks the next question. Meanwhile a bubble on the other person's side says "Writing…", "Aan het typen…" or "Pisze…".
5. Good and finished: the writer gives one closing line, without a question, and the summary follows.

Limits set by code, not by a model: at least 3 good replies before "finished" counts, unless the learner says goodbye or wants to stop (a second yes/no question); at most 10, then the writer closes.

## Models
- Judge: `nemotron-3.5-decision:8b` (Ollama lists it as 8.5B parameters) or `d1` (2.7B).
- Writer: `gemma4:e4b` (8.0B, 9.6 GB download, Apache 2.0), thinking off.

The writer runs on the processor (`num_gpu: 0`), so both models stay loaded next to each other on a 6 GB graphics card. Measured on an i9-13900H with an RTX 4050: 2 to 5 s per line, 9 s extra the first time, about 9 GB of memory.

## The writer's prompt
Role and aim per conversation (new fields `role` and `aim` in the JSON), the language, level A1-A2, react first and then ask one question, at most two sentences and 20 words, never correct or translate, no emoji. Polish: do not assume the learner's gender. For picture conversations: the written description, and only ask about what is in it, never give the answer away.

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

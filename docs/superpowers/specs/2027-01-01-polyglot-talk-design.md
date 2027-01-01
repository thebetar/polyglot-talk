# Polyglot Talk: design

> **Changed later:** the fixed lines and the model choice are gone. Every conversation is free, and both models (nemotron-3.5-decision:8b and gemma4:e4b) are required. The README describes the app as it is now.

Status: approved by Lars on 2027-01-01 (plan and menu mockup, then extended from 5 to 10 conversations per language).

## Why
Practise a dialogue in English, Dutch or Polish by typing your own replies. A local decision model decides whether a reply is good enough to go on. It combines the ideas of `decision-tagger` (a local decision model) and `polyglot-express` (learning a language as a game).

## Goals
- Free-form replies: any sensible answer counts, not one fixed sentence.
- Runs on the learner's own computer with Ollama. Nothing typed leaves it.
- Small and easy to extend: a conversation is one JSON file.

## Not in this version
Speech, branching stories, accounts, hosting, generated lines, grammar explanations. A decision model cannot write text, so all lines and examples are written in advance.

## Approaches
1. **New small app: scripted lines, decision model as judge (chosen).** Fast, predictable, same stack as Polyglot Express.
2. Build it into Polyglot Express. Rejected: that game is one file that works anywhere, and this needs Ollama.
3. A chat model as partner. Could improvise and correct, but slower, less predictable, and not the decision model that was asked for.

## Screens
**Menu.** Three language buttons on top (English, Nederlands, Polski). Clicking one only highlights it and changes the ten conversations below; there is no next menu. Each conversation shows its title in the language itself, a short English description, and "done" once finished. The chosen language and the finished conversations are remembered in localStorage.

**Dialogue.** Back button, title, "2 of 6". The other person's line on the left, the learner's reply on the right, the verdict under it. An input with Send (Enter works), "Show an example answer", and "Skip". Picture conversations show the picture above the dialogue. At the end: a short summary, "Again" and "Back to the menu".

If Ollama is not running, the model is missing, or a request fails: say what is wrong and how to fix it, keep the typed reply, and allow a retry. Never count a failure as a good or bad answer.

## Conversations: 10 per language, about 6 turns each
Five set in the country, five shared themes written naturally per language (not word-for-word translations).

| | English | Dutch | Polish |
| --- | --- | --- | --- |
| 1 | At the café | Bij de bakker | W kawiarni |
| 2 | Asking the way | Een fiets huren | Na dworcu |
| 3 | Hotel check-in | Bij de huisarts | W aptece |
| 4 | At the doctor | De nieuwe buren | Na targu |
| 5 | Meeting someone new | Op een verjaardag | Kolacja u rodziny |
| 6 | In the clothing store | In de kledingwinkel | W sklepie z ubraniami |
| 7 | What does she/he look like? (picture) | Hoe ziet hij/zij eruit? (picture) | Jak wygląda ta osoba? (picture) |
| 8 | Your hobbies | Je hobby's | Twoje hobby |
| 9 | What do you see? (picture) | Wat zie je? (picture) | Co widzisz? (picture) |
| 10 | Plans for the weekend | Plannen voor het weekend | Plany na weekend |

Each turn: the spoken line (`say`), the English translation shown on request, what a reply should achieve (`goal`, English, used by the judge), and an `example` reply. **The next line must fit any good reply**, so it never assumes what the learner said. Level: A1 to A2, natural and polite. In Polish, lines addressed to the learner must not assume the learner's gender.

## The judge
Endpoint: `POST http://127.0.0.1:11434/v1/systemone`, called straight from the page (Ollama allows localhost origins). Default model `nemotron-3.5-decision:8b`; `d1` as the faster option. Model choice is a small setting on the menu.

One request per reply, with the state (scene, line, goal, reply, and for pictures a written description) and three questions:
1. `fits` (yes/no): does the reply make sense here (and agree with the picture)?
2. `lang` (choice): english / dutch / polish / other.
3. `form` (score 0 to 2): broken / understandable with mistakes / correct.

Ordinary code checks first: an empty reply, and a reply that only repeats the line (ignoring case and punctuation). The models miss that second one.

Verdict, in this order: wrong language, does not fit, not understandable → try again, with that reason. Otherwise good; with a low `form`, "understandable, with mistakes" plus the example answer. Starting thresholds: fits >= 0.5, form >= 0.6 to pass, form < 1.5 counts as "with mistakes". Tune them on the labelled replies, not by feel.

## Measured before the build (RTX 4050 laptop, 6 GB)
| Model | Correct on hand-written replies | Time per reply |
| --- | --- | --- |
| nemotron-3.5-decision:8b | 60/63 (all misses: echo) + 11/11 pictures | 1.3 s |
| d1 | 59/63 + 11/11 pictures | 0.1 s |
| tev1:4b | 55/63 | 0.4 s |
| tev1:0.8b / laya | 26/42 / 25/42 | 0.2 s / 0.1 s |

The replies were written for this test, so this is a sign, not a benchmark.

# Basic setup for the web version: design

> **Changed later:** the fixed lines and the model choice are gone. Every conversation is free, and both models (nemotron-3.5-decision:8b and gemma4:12b) are required. The README describes the app as it is now.

Status: approved on 2027-01-01, as the step before the desktop app.

## Why
Someone who clones the repo should be practising after one command and one click, without reading about decision models.

## Starting
`npm install`, then `npm start`: builds the app, serves it on http://localhost:5173 only, and opens the browser. Ollama accepts requests from localhost pages by default.

## Setup screen
Shown instead of the menu only when something is missing, and reachable from the menu to change the model. Three steps, each with a clear state (done / needs you / busy):

1. **Ollama is running.** If not: a link to ollama.com/download, how to start it, and it checks again by itself every few seconds.
2. **Ollama is new enough** (decision models need 0.40.4 or later). If not: say which version was found, and how to update.
3. **A model is installed.** Choose one, each with its size and one line about it, and click Download. Nothing is downloaded before that click. Shows progress, can be cancelled, and continues where it stopped. Uses Ollama's `/api/pull`, `/api/tags` and `/api/version`.

When all three are done: load the model once, then show the menu. A model that is already installed is never downloaded again.

## Not in this step
Installing Ollama itself (that is the desktop app), removing models, and disk-space checks (a web page cannot see free space; show the size instead).

## Testing
Unit tests with a fake Ollama: absent, too old, no model, download with progress, cut off, cancelled, error from Ollama. "No Ollama" is simulated with another address; the real service is never stopped.

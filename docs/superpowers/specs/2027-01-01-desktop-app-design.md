# Desktop app: design

Status: direction approved on 2027-01-01, postponed the same day. The web version with a basic setup screen (`2027-01-01-setup-screen-design.md`) comes first. Builds on `2027-01-01-polyglot-talk-design.md`.

## Why
The app must be easy to set up for someone who has never heard of Ollama: install, click "Set up", wait for the download, practise. After that it works offline.

## Approaches
1. **Tauri app that downloads Ollama and the model on first start (chosen).** Small installer, reuses the web app.
2. Model inside the installer. Rejected: 3.7 to 8.9 GB, over GitHub's limit per release file, and downloaded again with every update.
3. Local web app with a setup screen only. Too technical for other people. Its setup screen is still step one of this design.
4. Docker (GPU setup is hard, no GPU on a Mac) and a hosted site (server cost, replies leave the computer). Rejected.

## First start
1. Look for Ollama on 127.0.0.1:11434. If it runs and knows `/v1/systemone`, use it and change nothing about it.
2. Otherwise offer to download Ollama. Show the size first. Nothing is downloaded before the user clicks.
3. Choose a model: each with its size and a one-line description. Show free disk space, and refuse clearly if there is too little.
4. Download with progress, cancel and resume. Then load the model once, and open the menu.

Later starts skip this, unless something is missing.

## The app's own Ollama
- The official release from github.com/ollama/ollama, one pinned version, with its SHA-256 in the app. A file that does not match is deleted and not run.
- Stored in the app's data folder, models included. No admin rights, no system service, nothing outside that folder.
- Started as a child process on its own free port, bound to 127.0.0.1, with `OLLAMA_HOST`, `OLLAMA_MODELS` and `OLLAMA_ORIGINS` set. Stopped when the app closes, also after a crash of the window.
- `OLLAMA_ORIGINS` is needed for Windows: Tauri pages there have the origin `http://tauri.localhost`, which Ollama refuses by default (measured: 403). `tauri://localhost` (Linux, Mac) is accepted.

## Model
Proposed default: `d1` (3.7 GB, 0.1 s per reply, 59/63 in the first test). `nemotron-3.5-decision:8b` (8.9 GB, 60/63) as the more accurate choice. Confirm after the full evaluation. Models come from the Ollama library and are not redistributed by this app. Read d1's licence before sharing the app.

## Settings screen
Shows the model, lets you switch or remove it, shows disk use, and has "Remove all downloads".

## Order
1. Setup screen in the web app, working with a running Ollama (`/api/pull` gives progress).
2. Tauri wrapper for Linux: `.deb` and AppImage.
3. The app's own Ollama.
4. Windows and Mac: need a build and a test on those systems. Not part of the first version.

## Security
Strict content security policy: the window may only connect to the local Ollama. Only the Tauri commands the app needs are allowed. No telemetry.

## Testing
- Unit tests for the setup steps (fake Ollama: absent, too old, model missing, download cut off, disk full, checksum wrong).
- "No Ollama" is simulated with another address. Never stop or change the Ollama service on the developer's computer.
- Install the `.deb` or run the AppImage, and go through a first start for real.

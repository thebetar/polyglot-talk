import { render } from 'solid-js/web';
import './style.css';
import { setBaseUrl } from './ollama.ts';
import { App } from './ui/App.tsx';

// For an Ollama at another address, e.g. VITE_OLLAMA_URL=http://127.0.0.1:12000
if (import.meta.env.VITE_OLLAMA_URL) {
  setBaseUrl(import.meta.env.VITE_OLLAMA_URL);
}

render(() => <App />, document.getElementById('root')!);

import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';

export default defineConfig({
  plugins: process.env.VITEST ? [] : [solid()], // the tests cover the logic and the content, not the screens
  base: './', // relative paths, so the build also works inside a desktop app
  // A fixed port: localStorage (your progress) belongs to one address.
  server: { port: 5173, strictPort: true },
  build: { target: 'es2022' },
});

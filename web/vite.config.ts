import { defineConfig } from 'vite';
import process from 'node:process';
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

// The MediaPipe WASM runtime is copied next to the build (served by the local server, no CDN).
function copyMediapipeWasm() {
  return {
    name: 'copy-mediapipe-wasm',
    buildStart() {
      const src = resolve(__dirname, 'node_modules/@mediapipe/tasks-vision/wasm');
      const dst = resolve(__dirname, 'public/mediapipe/wasm');
      if (!existsSync(src)) throw new Error('npm install first: @mediapipe/tasks-vision is missing');
      mkdirSync(dst, { recursive: true });
      // only the classic (non-module) runtime is used by FilesetResolver.forVisionTasks(path)
      cpSync(src, dst, { recursive: true, filter: (f) => !/module_internal/.test(f) });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [copyMediapipeWasm()],
  build: {
    outDir: '../app',
    emptyOutDir: true,
    chunkSizeWarningLimit: 4000,
    target: 'es2022',
    sourcemap: false,
  },
  server: {
    port: 5173,
    proxy: {
      // the launcher prints the port; 8790 unless it was busy
      '/api': 'http://127.0.0.1:' + (process.env.MOCAPILOT_PORT || 8790),
      '/models': 'http://127.0.0.1:' + (process.env.MOCAPILOT_PORT || 8790),
    },
  },
});

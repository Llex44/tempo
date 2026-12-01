import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

const root = path.dirname(new URL(import.meta.url).pathname);

export default defineConfig({
  root: decodeURIComponent(root),
  plugins: [react()],
  resolve: { alias: { '@shared': path.resolve(decodeURIComponent(root), '../shared') } },
  server: { port: 5173, strictPort: false, proxy: { '/api': { target: process.env.TEMPO_API ?? 'http://127.0.0.1:5175', changeOrigin: false } }, fs: { allow: ['..'] } },
  build: { outDir: 'dist', emptyOutDir: true },
});

import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { extensions } from './vite-extensions.ts';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

export default defineConfig({
  plugins: [extensions(process.env.CCPAINT_EXTENSIONS ?? path('./extensions'))],
  resolve: { alias: { ccpaint: path('./src/extension/api.ts') } },
  // アプリの中だけで読むので、開発サーバーが後から見つけて画面を読み込み直さないようにする
  optimizeDeps: { include: ['sucrase'] },
  // WSL2 から Windows 側の localhost に確実に転送されるよう IPv4 で待ち受ける
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
});

import { existsSync, readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

const VIRTUAL = 'virtual:ccpaint-extensions';
const FILE = /^(brushes|filters)\/[^/]+\.ts$/;

/** Vite のファイル監視は、直前の変更からこの時間内(ミリ秒)の変更を捨ててしまう */
const WATCHER_BLIND_TIME = 50;

/**
 * 拡張のフォルダを読み込み、保存されたらそのファイルだけを差し替えさせる。
 *
 * Vite の標準の更新に任せるとページ全体が再読み込みされ、描いている絵が消えることがある。
 * 拡張の変更はここで横取りし、差し替えは src/extension/registry.ts に任せる。
 */
export function extensions(directory: string): Plugin {
  const root = resolve(directory).replaceAll('\\', '/');
  const nameOf = (path: string) => {
    const name = path.replaceAll('\\', '/').slice(root.length + 1);
    return path.replaceAll('\\', '/').startsWith(`${root}/`) && FILE.test(name) ? name : null;
  };

  return {
    name: 'ccpaint-extensions',

    resolveId(id) {
      return id === VIRTUAL ? `\0${VIRTUAL}` : null;
    },

    load(id) {
      if (id !== `\0${VIRTUAL}`) return null;
      const files = ['brushes', 'filters'].flatMap((kind) =>
        existsSync(`${root}/${kind}`) ? readdirSync(`${root}/${kind}`).map((name) => `${kind}/${name}`) : []);
      const entries = files.filter((name) => FILE.test(name)).sort().map((name) =>
        `  ${JSON.stringify(name)}: () => import(${JSON.stringify(`${root}/${name}`)}),`);
      return `export const files = {\n${entries.join('\n')}\n};`;
    },

    configureServer(server) {
      server.ws.on('ccpaint:extension-error', ({ file, message }: { file: string; message: string }) => {
        server.config.logger.error(`[拡張] ${file}: ${message}`, { timestamp: true });
      });
    },

    hotUpdate: {
      order: 'pre',
      async handler({ type, file, timestamp, server }) {
        if (this.environment.name !== 'client') return;
        const name = nameOf(file);
        if (!name) return;
        // 次にページを開いたときの一覧にも反映する
        const list = this.environment.moduleGraph.getModuleById(`\0${VIRTUAL}`);
        if (list) this.environment.moduleGraph.invalidateModule(list);

        const url = `/@fs/${file.replace(/^\//, '')}?t=${timestamp}`;
        let error: string | undefined;
        if (type !== 'delete') {
          // 保存した直後に整形ツールなどが書き直しても、最後の内容が反映されるようにする
          const saved = modifiedAt(file);
          setTimeout(() => {
            const latest = modifiedAt(file);
            if (latest !== null && latest !== saved) server.watcher.emit('change', file);
          }, WATCHER_BLIND_TIME * 2);
          try {
            await this.environment.transformRequest(url);
          } catch (e) {
            error = e instanceof Error ? e.message : String(e);
          }
        }
        this.environment.hot.send('ccpaint:extension', { file: name, url, deleted: type === 'delete', error });
        return [];
      },
    },
  };
}

/** 消されていれば null */
function modifiedAt(file: string): number | null {
  return statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? null;
}

import { describe, expect, it } from 'vitest';
import { evaluate } from '../src/extension/evaluate';

const load = <T>(modules: Record<string, T>) => Object.entries(modules).map(([path, value]) => [path.split('/').slice(-2).join('/'), value] as const);
const sources = load(import.meta.glob<string>('../extensions/*/*.ts', { eager: true, query: '?raw', import: 'default' }));
const modules = new Map(load(import.meta.glob<{ default: object }>('../extensions/*/*.ts', { eager: true })));

describe('アプリの中で拡張を読み込む', () => {
  it.each(sources)('%s が、開発サーバーで読んだときと同じになる', async (file, code) => {
    const plain = (value: unknown) => JSON.stringify(value);
    const { default: loaded } = await evaluate(file, code);
    expect(loaded).toBeTruthy();
    expect(plain(loaded)).toBe(plain(modules.get(file)!.default));
    expect(Object.keys(loaded as object)).toEqual(Object.keys(modules.get(file)!.default));
  });

  it('間違いの場所と、使えない import を知らせる', async () => {
    await expect(evaluate('brushes/a.ts', 'export default {\n  name: ,\n};')).rejects.toThrow(/brushes\/a\.ts.*2:/s);
    await expect(evaluate('brushes/a.ts', "import fs from 'fs';\nexport default fs;")).rejects.toThrow("'fs'");
  });
});

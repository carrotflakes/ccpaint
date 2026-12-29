import { files } from 'virtual:ccpaint-extensions';
import type { Brush, Filter, Param } from './api';
import { evaluate } from './evaluate';
import type { BrushProgram, FilterProgram } from './programs';

export interface LoadedBrush {
  /** 拡張子を除いたファイル名。設定の保存に使う */
  id: string;
  brush: Brush;
  program: BrushProgram;
}

export interface LoadedFilter {
  id: string;
  filter: Filter;
  program: FilterProgram;
}

export interface Compiler {
  brush(brush: Brush): Promise<BrushProgram>;
  filter(filter: Filter): Promise<FilterProgram>;
}

/** 標準の拡張に重ねる、利用者のフォルダ。同じ名前のファイルは、こちらを使う */
export interface ExtensionFolder {
  /** version は、書き換えられると変わる */
  list(): Promise<{ file: string; version: string }[]>;
  read(file: string): Promise<string>;
}

/** フォルダの変更を調べる間隔(ミリ秒)。通知の届かない WSL のフォルダでも使えるよう、自分で見に行く */
const SCAN_INTERVAL = 1000;
/** フォルダの応答がなくても、これだけ待ったら描き始められるようにする */
const FOLDER_PATIENCE = 3000;
const FOLDER = '拡張のフォルダ';

type Kind = 'brushes' | 'filters';
type Loader = () => Promise<{ default?: unknown }>;

/** extensions/ のファイルを読み込み、書き換えられたら差し替える */
export class ExtensionRegistry {
  private readonly brushMap = new Map<string, LoadedBrush>();
  private readonly filterMap = new Map<string, LoadedFilter>();
  /** 直っていない間違い。ファイルごとに 1 つ */
  private readonly errorMap = new Map<string, string>();
  /** 読み込みが前後しても、最後に保存した内容が残るようにする */
  private readonly versions = new Map<string, number>();

  /** 利用者のフォルダで見つけたファイルと、読んだ版 */
  private readonly found = new Map<string, string>();
  private scanning = false;

  constructor(
    private readonly compiler: Compiler,
    private readonly onChange: () => void,
    private readonly folder: ExtensionFolder | null = null,
  ) {}

  get brushes(): LoadedBrush[] {
    return [...this.brushMap.values()].sort((a, b) => compare(a.brush, b.brush, a.id, b.id));
  }

  get filters(): LoadedFilter[] {
    return [...this.filterMap.values()].sort((a, b) => compare(a.filter, b.filter, a.id, b.id));
  }

  get errors(): [file: string, message: string][] {
    return [...this.errorMap].sort(([a], [b]) => a.localeCompare(b));
  }

  brush(id: string): LoadedBrush | undefined {
    return this.brushMap.get(id);
  }

  filter(id: string): LoadedFilter | undefined {
    return this.filterMap.get(id);
  }

  /** 起動時に全部読む。間違いのあるファイルは飛ばし、残りは使えるようにする */
  async start(): Promise<void> {
    // 読み込んでいる間の保存も取りこぼさないよう、先に待ち受ける
    this.watch();
    await Promise.all(Object.entries(files).map(([file, loader]) => this.load(file, loader)));
    const { folder } = this;
    if (!folder) return;
    await Promise.race([this.scan(folder), new Promise((r) => setTimeout(r, FOLDER_PATIENCE))]);
    setInterval(() => {
      if (!document.hidden) void this.scan(folder);
    }, SCAN_INTERVAL);
  }

  /** 前に見たときから変わったファイルを読む */
  private async scan(folder: ExtensionFolder): Promise<void> {
    if (this.scanning) return;
    this.scanning = true;
    try {
      const listed = new Map((await folder.list()).map(({ file, version }) => [file, version]));
      if (this.errorMap.delete(FOLDER)) this.onChange();
      const gone = [...this.found.keys()].filter((file) => !listed.has(file));
      const changed = [...listed].filter(([file, version]) => this.found.get(file) !== version);
      for (const file of gone) this.found.delete(file);
      for (const [file, version] of changed) this.found.set(file, version);
      await Promise.all([
        ...changed.map(([file]) => this.load(file, async () => evaluate(file, await folder.read(file)))),
        // 重ねていたファイルが消えたら、標準の拡張に戻す
        ...gone.map((file) => (files[file] ? this.load(file, files[file]) : this.remove(file))),
      ]);
    } catch (error) {
      const message = messageOf(error);
      if (this.errorMap.get(FOLDER) !== message) {
        this.report(FOLDER, message);
        this.onChange();
      }
    } finally {
      this.scanning = false;
    }
  }

  /** 描いている途中に起きた、拡張のコードの例外を記録する */
  reportRuntimeError(brush: LoadedBrush, error: unknown): void {
    this.report(`brushes/${brush.id}.ts`, `描画中のエラー: ${messageOf(error)}`);
    this.onChange();
  }

  private async load(file: string, loader: Loader): Promise<void> {
    const version = (this.versions.get(file) ?? 0) + 1;
    this.versions.set(file, version);
    const { kind, id } = parse(file);
    try {
      const definition = (await loader()).default;
      if (kind === 'brushes') {
        const brush = checkBrush(definition);
        const program = await this.compiler.brush(brush);
        if (this.versions.get(file) === version) this.brushMap.set(id, { id, brush, program });
      } else {
        const filter = checkFilter(definition);
        const program = await this.compiler.filter(filter);
        if (this.versions.get(file) === version) this.filterMap.set(id, { id, filter, program });
      }
      if (this.versions.get(file) !== version) return;
      this.errorMap.delete(file);
    } catch (error) {
      if (this.versions.get(file) !== version) return;
      // 前の版が動いていれば、それを使い続ける
      this.report(file, messageOf(error));
    }
    this.onChange();
  }

  private remove(file: string): void {
    this.versions.set(file, (this.versions.get(file) ?? 0) + 1);
    const { kind, id } = parse(file);
    (kind === 'brushes' ? this.brushMap : this.filterMap).delete(id);
    this.errorMap.delete(file);
    this.onChange();
  }

  private report(file: string, message: string): void {
    this.errorMap.set(file, message);
    // 拡張を書いている AI や人が端末でも気づけるように、開発サーバーにも送る
    import.meta.hot?.send('ccpaint:extension-error', { file, message });
  }

  private watch(): void {
    import.meta.hot?.on('ccpaint:extension', ({ file, url, deleted, error }) => {
      if (deleted) this.remove(file);
      else if (error) void this.load(file, () => Promise.reject(new Error(error)));
      else void this.load(file, () => import(/* @vite-ignore */ url));
    });
  }
}

function parse(file: string): { kind: Kind; id: string } {
  const [kind, name] = file.split('/');
  return { kind: kind as Kind, id: name.replace(/\.ts$/, '') };
}

function compare(a: { order?: number; name: string }, b: { order?: number; name: string }, idA: string, idB: string): number {
  return (a.order ?? 100) - (b.order ?? 100) || a.name.localeCompare(b.name, 'ja') || idA.localeCompare(idB);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// --- 定義の確認。型チェックを通していないコードでも、何が悪いか分かるようにする ---

function checkBrush(value: unknown): Brush {
  const brush = checkCommon(value, 'defineBrush') as unknown as Brush;
  if (typeof brush.step !== 'function') throw new Error('step 関数が必要です');
  if (brush.blend !== undefined && brush.blend !== 'max' && brush.blend !== 'build') {
    throw new Error("blend は 'max' か 'build' にしてください");
  }
  if (brush.shader !== undefined && typeof brush.shader !== 'string') throw new Error('shader は文字列にしてください');
  return brush;
}

function checkFilter(value: unknown): Filter {
  const filter = checkCommon(value, 'defineFilter') as unknown as Filter;
  if (typeof filter.shader !== 'string') throw new Error('shader(WGSL の文字列)が必要です');
  const passes = filter.passes ?? 1;
  if (!Number.isInteger(passes) || passes < 1 || passes > 8) throw new Error('passes は 1〜8 の整数にしてください');
  if (filter.colorOnly && passes !== 1) throw new Error('colorOnly のフィルタでは passes を使えません');
  return filter;
}

function checkCommon(value: unknown, definer: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) throw new Error(`export default ${definer}({ … }) が必要です`);
  const definition = value as Record<string, unknown>;
  if (typeof definition.name !== 'string' || !definition.name) throw new Error('name(画面に出す名前)が必要です');
  for (const [key, param] of Object.entries((definition.params ?? {}) as Record<string, Param>)) {
    if (!/^[a-z][A-Za-z0-9]*$/.test(key)) {
      throw new Error(`params の名前「${key}」は、英小文字で始まる英数字にしてください`);
    }
    if (param?.type === 'color') {
      if (definer !== 'defineFilter') throw new Error(`params.${key}: color() はフィルタだけで使えます`);
      if (!/^#[0-9a-f]{6}$/.test(param.default)) throw new Error(`params.${key} の色は '#rrggbb'(小文字)で書いてください`);
      continue;
    }
    if (param?.type !== 'slider' && param?.type !== 'toggle') {
      throw new Error(`params.${key} は slider()、toggle()、color() のどれかで作ってください`);
    }
    if (param.type === 'slider' && !(param.min < param.max && param.step > 0
      && param.default >= param.min && param.default <= param.max)) {
      throw new Error(`params.${key} の範囲と初期値が合っていません(${param.min}〜${param.max}、初期値 ${param.default})`);
    }
  }
  return definition;
}

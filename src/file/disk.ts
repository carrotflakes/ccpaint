/** ファイルの選択と読み書き。Windows アプリでは Windows の画面を、ブラウザではブラウザの機能を使う */
import { type AppFile, askNative, isApp, pickOpenFiles, pickSaveFile, readFile, writeFile } from '../app';

interface PickerOptions {
  suggestedName?: string;
  multiple?: boolean;
  types: { description: string; accept: Record<string, string[]> }[];
}

declare global {
  interface Window {
    showOpenFilePicker(options: PickerOptions): Promise<FileSystemFileHandle[]>;
    showSaveFilePicker(options: PickerOptions): Promise<FileSystemFileHandle>;
  }
  interface DataTransferItem {
    getAsFileSystemHandle(): Promise<FileSystemHandle | null>;
  }
}

/** 上書き保存の相手。アプリでも、ドロップされたファイルは FileSystemFileHandle になる */
export type DiskFile = FileSystemFileHandle | AppFile;

const TYPES = {
  ora: { description: 'OpenRaster', mime: 'image/openraster', extensions: ['ora'] },
  png: { description: 'PNG 画像', mime: 'image/png', extensions: ['png'] },
  image: { description: '画像', mime: 'image/*', extensions: ['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'bmp'] },
  json: { description: '設定', mime: 'application/json', extensions: ['json'] },
};

/** 取り消したら null。near があれば、同じフォルダから選び始める */
export async function pickSave(kind: 'ora' | 'png' | 'json', suggestedName: string, near: DiskFile | null = null): Promise<DiskFile | null> {
  if (isApp) {
    const folder = near && isAppFile(near) ? near.path.slice(0, -near.name.length) : '';
    return pickSaveFile(TYPES[kind].description, TYPES[kind].extensions[0], suggestedName, folder);
  }
  return unlessCancelled(() => window.showSaveFilePicker({ suggestedName, types: pickerTypes(kind) }));
}

/** 取り消したら空 */
export async function pickImages(): Promise<File[]> {
  const files = await pickMany('image', true);
  return Promise.all(files.map(async (file) => new File([await read(file)], file.name)));
}

/** 取り消したら null */
export async function pickOpen(kind: 'ora' | 'json'): Promise<DiskFile | null> {
  return (await pickMany(kind, false))[0] ?? null;
}

async function pickMany(kind: keyof typeof TYPES, multiple: boolean): Promise<DiskFile[]> {
  if (isApp) return pickOpenFiles(TYPES[kind].description, TYPES[kind].extensions, multiple);
  return await unlessCancelled(() => window.showOpenFilePicker({ multiple, types: pickerTypes(kind) })) ?? [];
}

export async function read(file: DiskFile): Promise<Blob> {
  return isAppFile(file) ? new Blob([await readFile(file.path)]) : file.getFile();
}

/** 書き終えるまで元のファイルは置き換わらない */
export async function write(file: DiskFile, data: Blob): Promise<void> {
  if (isAppFile(file)) return writeFile(file.path, new Uint8Array(await data.arrayBuffer()));
  const stream = await file.createWritable();
  try {
    await stream.write(data);
  } catch (error) {
    await stream.abort();
    throw error;
  }
  await stream.close();
}

/** yes は、進めるほうのボタンの名前(ブラウザでは OK になる) */
export async function ask(message: string, yes: string): Promise<boolean> {
  return isApp ? askNative(message, yes) : confirm(message);
}

function isAppFile(file: DiskFile): file is AppFile {
  return 'path' in file;
}

function pickerTypes(kind: keyof typeof TYPES): PickerOptions['types'] {
  const { description, mime, extensions } = TYPES[kind];
  return [{ description, accept: { [mime]: extensions.map((e) => `.${e}`) } }];
}

async function unlessCancelled<T>(pick: () => Promise<T>): Promise<T | null> {
  try {
    return await pick();
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null;
    throw error;
  }
}

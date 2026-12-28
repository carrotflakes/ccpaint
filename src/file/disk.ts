/** ファイルの選択と読み書き。デスクトップアプリ化するときは、このファイルを差し替える */
import type { Bytes } from './png';

interface PickerOptions {
  suggestedName?: string;
  types: { description: string; accept: Record<string, string[]> }[];
}

declare global {
  interface Window {
    showOpenFilePicker(options: PickerOptions): Promise<FileSystemFileHandle[]>;
    showSaveFilePicker(options: PickerOptions): Promise<FileSystemFileHandle>;
  }
}

export type FileKind = 'ora' | 'png';

const TYPES: Record<FileKind, PickerOptions['types']> = {
  ora: [{ description: 'OpenRaster', accept: { 'image/openraster': ['.ora'] } }],
  png: [{ description: 'PNG 画像', accept: { 'image/png': ['.png'] } }],
};

/** 取り消したら null */
export async function pickSave(kind: FileKind, suggestedName: string): Promise<FileSystemFileHandle | null> {
  return unlessCancelled(() => window.showSaveFilePicker({ suggestedName, types: TYPES[kind] }));
}

/** 取り消したら null */
export async function pickOpen(): Promise<FileSystemFileHandle | null> {
  const handles = await unlessCancelled(() => window.showOpenFilePicker({ types: TYPES.ora }));
  return handles?.[0] ?? null;
}

/** 書き終えるまで元のファイルは置き換わらない */
export async function write(handle: FileSystemFileHandle, data: Bytes): Promise<void> {
  const stream = await handle.createWritable();
  try {
    await stream.write(data);
  } catch (error) {
    await stream.abort();
    throw error;
  }
  await stream.close();
}

async function unlessCancelled<T>(pick: () => Promise<T>): Promise<T | null> {
  try {
    return await pick();
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null;
    throw error;
  }
}

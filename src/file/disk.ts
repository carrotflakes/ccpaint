/** ファイルの選択と読み書き。デスクトップアプリ化するときは、このファイルを差し替える */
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

export type FileKind = 'ora' | 'png';

const TYPES: Record<FileKind, PickerOptions['types']> = {
  ora: [{ description: 'OpenRaster', accept: { 'image/openraster': ['.ora'] } }],
  png: [{ description: 'PNG 画像', accept: { 'image/png': ['.png'] } }],
};

/** 取り消したら null */
export async function pickSave(kind: FileKind, suggestedName: string): Promise<FileSystemFileHandle | null> {
  return unlessCancelled(() => window.showSaveFilePicker({ suggestedName, types: TYPES[kind] }));
}

/** 取り消したら空 */
export async function pickImages(): Promise<File[]> {
  const types = [{ description: '画像', accept: { 'image/*': ['.png', '.jpg', '.jpeg', '.webp', '.avif', '.gif', '.bmp'] } }];
  const handles = await unlessCancelled(() => window.showOpenFilePicker({ multiple: true, types }));
  return Promise.all((handles ?? []).map((handle) => handle.getFile()));
}

/** 取り消したら null */
export async function pickOpen(): Promise<FileSystemFileHandle | null> {
  const handles = await unlessCancelled(() => window.showOpenFilePicker({ types: TYPES.ora }));
  return handles?.[0] ?? null;
}

/** 書き終えるまで元のファイルは置き換わらない */
export async function write(handle: FileSystemFileHandle, data: Blob): Promise<void> {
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

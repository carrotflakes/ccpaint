/** 自動保存した絵の置き場所。ブラウザの中の保存領域を使い、利用者のファイルには触らない */
import type { Pixels } from '../renderer';
import type { DiskFile } from './disk';

export interface Backup {
  id: string;
  /** 元のファイルの名前と、上書き保存の相手 */
  name: string;
  handle: DiskFile | null;
  savedAt: Date;
  /** アルファ非乗算 */
  thumbnail: Pixels;
  ora: Blob;
}

const STORE = 'backups';

export async function putBackup(backup: Backup): Promise<void> {
  await transact('readwrite', (store) => store.put(backup));
}

export async function deleteBackup(id: string): Promise<void> {
  await transact('readwrite', (store) => store.delete(id));
}

/** 閉じた画面が残した絵を、新しい順に返す。ほかの画面で開いている絵は含まない */
export async function leftBackups(): Promise<Backup[]> {
  const all = await transact<Backup[]>('readonly', (store) => store.getAll());
  const mine = await Promise.all(all.map(({ id }) => holdBackup(id)));
  return all.filter((_, i) => mine[i]).sort((a, b) => b.savedAt.getTime() - a.savedAt.getTime());
}

/**
 * この画面が閉じるまで、自分のものだと示しておく。急に落ちても、印はブラウザが外す。
 * 再読み込みの直後は前の画面の印が残っていることがあるので、少し待つ。
 */
export function holdBackup(id: string): Promise<boolean> {
  return new Promise((resolve) => {
    navigator.locks.request(`ccpaint-backup-${id}`, { signal: AbortSignal.timeout(500) }, () => {
      resolve(true);
      return new Promise<never>(() => {});
    }).catch(() => resolve(false));
  });
}

let database: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('ccpaint', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** 途中で落ちても、前の内容か新しい内容のどちらかが丸ごと残る */
async function transact<T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await (database ??= open().catch((error: unknown) => {
    database = null;
    throw error;
  }));
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE, mode, { durability: 'strict' });
    const request = act(transaction.objectStore(STORE));
    transaction.oncomplete = () => resolve(request.result as T);
    transaction.onabort = () => reject(transaction.error ?? new Error('保存領域に書き込めません'));
  });
}

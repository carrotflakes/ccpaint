/** 自動保存した絵の置き場所。ブラウザの中の保存領域を使い、利用者のファイルには触らない */
import type { Pixels } from '../renderer';
import type { DiskFile } from './disk';
import { openStore } from './store';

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

const transact = openStore('ccpaint', 'backups');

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

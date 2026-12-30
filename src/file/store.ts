/** ブラウザの中の保存領域を使う。返り値の関数で、読み書きを 1 つ頼む。途中で落ちても、前の内容か新しい内容のどちらかが丸ごと残る */
export function openStore(name: string, store: string) {
  let database: Promise<IDBDatabase> | null = null;
  const open = () => new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(store, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  return async <T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest): Promise<T> => {
    const db = await (database ??= open().catch((error: unknown) => {
      database = null;
      throw error;
    }));
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(store, mode, { durability: 'strict' });
      const request = act(transaction.objectStore(store));
      transaction.oncomplete = () => resolve(request.result as T);
      transaction.onabort = () => reject(transaction.error ?? new Error('保存領域に書き込めません'));
    });
  };
}

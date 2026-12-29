/** Windows アプリとして動いているときに、窓(src-tauri/)へ頼むこと。ブラウザで開いているときは使わない */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export const isApp = '__TAURI_INTERNALS__' in window;

/** 場所の分かっているファイル。自動保存の控えにも、そのまま入れられる */
export interface AppFile {
  path: string;
  name: string;
}

export const pickOpenFiles = (title: string, extensions: string[], multiple: boolean) =>
  invoke<AppFile[]>('pick_open', { title, extensions, multiple });

/** folder は、最初に見せる場所。空なら Windows に任せる */
export const pickSaveFile = (title: string, extension: string, name: string, folder: string) =>
  invoke<AppFile | null>('pick_save', { title, extension, name, folder });

export const readFile = (path: string) => invoke<ArrayBuffer>('read_file', { path });

/** 書き終えるまで元のファイルは置き換わらない */
export const writeFile = (path: string, data: Uint8Array) =>
  invoke<void>('write_file', data, { headers: { path: encodeURIComponent(path) } });

/** ダブルクリックなどで渡されたファイル。1 度だけ返る */
export const takeOpened = () => invoke<AppFile | null>('take_opened');
export const onOpened = (act: () => void) => listen('opened', act);

export const askNative = (message: string, yes: string) => invoke<boolean>('ask', { message, yes });

/** 切り替えた後に、全画面になったか */
export const toggleWindowFullscreen = () => invoke<boolean>('toggle_fullscreen');

/** 窓の題名の帯を、画面の配色に合わせる */
export const setWindowTheme = (light: boolean) => invoke<void>('set_theme', { light });

/** 保存していない変更があると伝えておくと、閉じる前に尋ねられる */
export const setModified = (modified: boolean) => invoke<void>('set_modified', { modified });

export const onClosing = (act: () => void) => listen('closing', () => {
  void invoke('closing_received'); // 返さないと、もう一度閉じたときに、止まっているとみなされる
  act();
});

export const closeWindow = () => invoke<void>('close_window');

/** folder が空なら、標準の場所 */
export const listExtensions = (folder: string) => invoke<{ file: string; version: string }[]>('list_extensions', { folder });
export const readExtension = (folder: string, file: string) => invoke<string>('read_extension', { folder, file });
export const openExtensionFolder = (folder: string) => invoke<void>('open_extension_folder', { folder });
export const pickFolder = () => invoke<string | null>('pick_folder');

export const isAssociated = () => invoke<boolean>('is_associated');
export const setAssociated = (on: boolean) => invoke<void>('set_associated', { on });

/** 再読み込みや印刷など、描いている途中に押すと困るブラウザのキーと、右クリックのメニューを止める */
export function silenceBrowser(): void {
  window.addEventListener('keydown', (e) => {
    const editing = e.target instanceof HTMLInputElement && ['a', 'c', 'v', 'x', 'z', 'y'].includes(e.key.toLowerCase());
    // Ctrl+V は、絵を貼り付けるときに paste を起こす
    const paste = e.key.toLowerCase() === 'v';
    if (/^F\d+$/.test(e.key) && e.key !== 'F4') e.preventDefault();
    else if ((e.ctrlKey || e.metaKey) && !editing && !paste) e.preventDefault();
    else if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) e.preventDefault();
  });
  window.addEventListener('contextmenu', (e) => {
    if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
  });
}

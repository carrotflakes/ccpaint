import { isApp, toggleWindowFullscreen } from './app';

/** 押した Esc をページに届けてもらう機能。Chrome と Edge にだけあり、TypeScript の型にはまだない */
interface KeyboardLock {
  lock(keys: string[]): Promise<void>;
}

/** 全画面を切り替える。ボタンは今の状態に合わせる(Esc など、ここを通らずに抜けることもある) */
export function bindFullscreen(button: HTMLElement, onError: (error: unknown) => void): () => void {
  const show = (full: boolean) => button.setAttribute('aria-pressed', String(full));
  show(false);
  // アプリでは窓ごと切り替える。Esc やファイルを選ぶ画面で抜けることはない
  if (isApp) return () => void toggleWindowFullscreen().then(show).catch(onError);
  document.addEventListener('fullscreenchange', () => show(document.fullscreenElement !== null));
  return () => void toggle().catch(onError);
}

async function toggle(): Promise<void> {
  if (document.fullscreenElement) return document.exitFullscreen();
  await document.documentElement.requestFullscreen();
  // Esc はフィルタや小窓をやめるのにも使うので、1 回押しただけでは全画面を抜けないようにする。
  // 使えないブラウザでは Esc で抜けるだけなので、失敗しても困らない
  const { keyboard } = navigator as Navigator & { keyboard?: KeyboardLock };
  await keyboard?.lock?.(['Escape']).catch(() => {});
}

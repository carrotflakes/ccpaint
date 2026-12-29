/** 押した Esc をページに届けてもらう機能。Chrome と Edge にだけあり、TypeScript の型にはまだない */
interface KeyboardLock {
  lock(keys: string[]): Promise<void>;
}

/** 全画面を切り替える。ボタンは今の状態に合わせる(Esc など、ここを通らずに抜けることもある) */
export function bindFullscreen(button: HTMLElement, onError: (error: unknown) => void): () => void {
  const sync = () => button.setAttribute('aria-pressed', String(document.fullscreenElement !== null));
  document.addEventListener('fullscreenchange', sync);
  sync();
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

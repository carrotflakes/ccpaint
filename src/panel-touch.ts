import type { Settings } from './settings';

/**
 * 液タブで描くとき、パネルに載せた手で操作してしまわないよう、キャンバス以外に触れた指を無視する。
 * 手はペンより先に画面に着くので、ペンとの時間差では見分けられない。そのためペンを使う人には、ずっと無視する。
 */
export function guardPanels(settings: Settings, change: (patch: Partial<Settings>) => void): void {
  const seePen = (e: PointerEvent) => {
    if (e.pointerType === 'pen' && settings.panelTouch === 'auto') change({ panelTouch: 'ignore' });
  };
  window.addEventListener('pointermove', seePen, true);
  window.addEventListener('pointerdown', seePen, true);

  const ignored = new Set<number>();
  /** 最後に触れたのが無視する指か。touchstart は、同じ指の pointerdown のすぐ後に届く */
  let ignoring = false;
  window.addEventListener('pointerdown', (e) => {
    ignoring = e.pointerType === 'touch' && settings.panelTouch === 'ignore' && onPanel(e.target);
    if (!ignoring) return;
    ignored.add(e.pointerId);
    e.stopImmediatePropagation();
  }, true);
  for (const type of ['pointermove', 'pointerup', 'pointercancel'] as const) {
    window.addEventListener(type, (e) => {
      if (!ignored.has(e.pointerId)) return;
      e.stopImmediatePropagation();
      if (type !== 'pointermove') ignored.delete(e.pointerId);
    }, true);
  }
  // クリック、スクロール、スライダーの操作は、ここで止める
  window.addEventListener('touchstart', (e) => {
    if (ignoring && onPanel(e.target)) e.preventDefault();
  }, { capture: true, passive: false });
}

/** 復元などの確認画面は、描いている間には出ないので指でも押せる */
function onPanel(target: EventTarget | null): boolean {
  return target instanceof Element && target.id !== 'canvas' && !target.closest('dialog');
}

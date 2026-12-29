import type { Settings } from './settings';

/** 解除ボタンを出しておく時間(ms) */
const OFFER_TIME = 4000;
/** 解除ボタンにこれより長く触れていたら、載せた手とみなす(ms) */
const TAP_TIME = 500;

/**
 * 液タブで描くとき、色とレイヤーのパネルに載せた手で操作してしまわないよう、そこに触れた指を無視する。
 * 手はペンより先に画面に着くので、ペンとの時間差では見分けられない。そのためペンを使う人には、ずっと無視する。
 * 指で触れて離すと解除ボタンを出し、解除したら、次にペンで描き始めるまで指で操作できる。
 */
export function guardPanel(
  panel: HTMLElement,
  unlock: HTMLElement,
  settings: Settings,
  change: (patch: Partial<Settings>) => void,
): void {
  let unlocked = false;
  let lastPen = -Infinity;
  let timer = 0;
  const hideOffer = () => {
    clearTimeout(timer);
    unlock.hidden = true;
  };
  const offer = () => {
    hideOffer();
    void unlock.offsetWidth; // もう出ているときも、消したことを反映させて、もう一度振動させる
    unlock.hidden = false;
    timer = window.setTimeout(hideOffer, OFFER_TIME);
  };

  const seePen = (e: PointerEvent) => {
    if (e.pointerType !== 'pen') return;
    lastPen = e.timeStamp;
    if (settings.panelTouch === 'auto') change({ panelTouch: 'ignore' });
    if (e.type === 'pointerdown' && e.target instanceof Element && e.target.id === 'canvas') {
      unlocked = false;
      hideOffer();
    }
  };
  window.addEventListener('pointermove', seePen, true);
  window.addEventListener('pointerdown', seePen, true);

  /** 無視している指と、触れた時刻 */
  const ignored = new Map<number, number>();
  /** 最後に触れたのが無視する指か。touchstart は、同じ指の pointerdown のすぐ後に届く */
  let ignoring = false;
  const onPanel = (target: EventTarget | null) => target instanceof Node && panel.contains(target);
  window.addEventListener('pointerdown', (e) => {
    ignoring = e.pointerType === 'touch' && settings.panelTouch === 'ignore' && !unlocked && onPanel(e.target);
    if (!ignoring) return;
    ignored.set(e.pointerId, e.timeStamp);
    e.stopImmediatePropagation();
  }, true);
  for (const type of ['pointermove', 'pointerup', 'pointercancel'] as const) {
    window.addEventListener(type, (e) => {
      const since = ignored.get(e.pointerId);
      if (since === undefined) return;
      e.stopImmediatePropagation();
      if (type === 'pointermove') return;
      ignored.delete(e.pointerId);
      // 触れている間にペンも使っていたら、描くために載せた手なので、ボタンは出さない
      if (type === 'pointerup' && lastPen < since) offer();
    }, true);
  }
  // クリック、スクロール、スライダーの操作は、ここで止める
  window.addEventListener('touchstart', (e) => {
    if (ignoring && onPanel(e.target)) e.preventDefault();
  }, { capture: true, passive: false });

  let pressed = -Infinity;
  unlock.addEventListener('pointerdown', (e) => (pressed = e.timeStamp));
  unlock.addEventListener('click', (e) => {
    if (e.timeStamp - pressed > TAP_TIME) return;
    unlocked = true;
    hideOffer();
  });
}

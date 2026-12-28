import { hexToHsv, hsvToHex, normalizeHex, type Hsv } from './color';
import type { Settings } from './settings';
import { element, icon } from './ui';

const MAX_RECENT = 6;

/** 今の色、最近使った色、パレットと、色を作る小窓 */
export class ColorPanel {
  private readonly current = element('color-current');
  private readonly recent = element('recent-colors');
  private readonly palette = element('palette');
  private readonly keep = element('palette-keep');
  private readonly field = element('color-field');
  private readonly hue = element<HTMLInputElement>('color-hue');
  private readonly text = element<HTMLInputElement>('color');
  /** 灰色や黒にしても色相を忘れないよう、別に持つ */
  private hsv: Hsv = { h: 0, s: 0, v: 0 };
  /** 小窓を開いたときの色。見比べたり戻したりできる */
  private before: string;

  constructor(private readonly settings: Settings, private readonly onChange: () => void) {
    this.before = settings.color;
    for (const list of [this.recent, this.palette]) {
      list.addEventListener('click', (e) => {
        const color = (e.target as Element).closest<HTMLElement>('[data-color]')?.dataset.color;
        if (color) this.set(color);
      });
    }
    element('color-popover').addEventListener('beforetoggle', (e) => {
      if ((e as ToggleEvent).newState !== 'open') return;
      this.before = settings.color;
      this.render();
    });
    element('color-before').addEventListener('click', () => this.set(this.before));
    this.keep.addEventListener('click', () => this.togglePalette());
    element('palette-add').addEventListener('click', () => this.togglePalette());

    this.field.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.field.setPointerCapture(e.pointerId);
      this.pickField(e);
    });
    this.field.addEventListener('pointermove', (e) => {
      if (this.field.hasPointerCapture(e.pointerId)) this.pickField(e);
    });
    this.hue.addEventListener('input', () => this.setHsv({ ...this.hsv, h: Number(this.hue.value) }));
    this.text.addEventListener('input', () => {
      const color = normalizeHex(this.text.value);
      if (color) this.set(color);
    });
    this.text.addEventListener('change', () => (this.text.value = settings.color));
    this.text.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.text.blur();
    });
    this.render();
  }

  set(color: string): void {
    if (color === this.settings.color) return;
    this.settings.color = color;
    this.changed();
  }

  /** 実際に塗った色を覚える。並びが毎回動くと押しにくいので、すでにある色はその場に残す */
  used(color: string): void {
    const { recent } = this.settings;
    if (recent.includes(color)) return;
    this.settings.recent = [color, ...recent].slice(0, MAX_RECENT);
    this.changed();
  }

  render(): void {
    const { color, recent, palette } = this.settings;
    if (hsvToHex(this.hsv) !== color) {
      const next = hexToHsv(color);
      this.hsv = next.s === 0 ? { ...next, h: this.hsv.h } : next;
    }
    this.current.style.background = color;
    this.current.title = `色を作る(今は ${color})`;
    fillSwatches(this.recent, recent, color, MAX_RECENT);
    fillSwatches(this.palette, palette, color, 0, this.keep);
    const kept = palette.includes(color);
    const label = kept ? '今の色をパレットから外す' : '今の色をパレットに足す';
    this.keep.title = label;
    this.keep.setAttribute('aria-label', label);
    this.keep.replaceChildren(icon(kept ? 'minus' : 'plus'));
    element('palette-add').textContent = kept ? 'パレットから外す' : 'パレットに足す';

    const { h, s, v } = this.hsv;
    this.field.style.setProperty('--hue', String(h));
    const thumb = element('color-thumb');
    thumb.style.left = `${s * 100}%`;
    thumb.style.top = `${(1 - v) * 100}%`;
    thumb.style.background = color;
    this.hue.value = String(h);
    if (document.activeElement !== this.text) this.text.value = color;
    element('color-before').style.background = this.before;
    element('color-after').style.background = color;
  }

  private togglePalette(): void {
    const { color, palette } = this.settings;
    this.settings.palette = palette.includes(color) ? palette.filter((c) => c !== color) : [...palette, color];
    this.changed();
  }

  private pickField(e: PointerEvent): void {
    const { left, top, width, height } = this.field.getBoundingClientRect();
    const ratio = (value: number) => Math.min(1, Math.max(0, value));
    this.setHsv({ h: this.hsv.h, s: ratio((e.clientX - left) / width), v: 1 - ratio((e.clientY - top) / height) });
  }

  private setHsv(hsv: Hsv): void {
    this.hsv = hsv;
    this.settings.color = hsvToHex(hsv);
    this.changed();
  }

  private changed(): void {
    this.render();
    this.onChange();
  }
}

/** 色のボタンを並べる。minimum に足りない分は、場所だけを空けておく */
function fillSwatches(list: HTMLElement, colors: string[], current: string, minimum: number, last?: HTMLElement): void {
  const key = colors.join();
  if (list.dataset.colors !== key) {
    list.dataset.colors = key;
    const buttons: HTMLElement[] = colors.map((color) => {
      const button = document.createElement('button');
      button.className = 'swatch';
      button.dataset.color = color;
      button.title = color;
      button.setAttribute('aria-label', `色 ${color}`);
      button.style.background = color;
      return button;
    });
    while (buttons.length < minimum) {
      const empty = document.createElement('span');
      empty.className = 'swatch empty';
      buttons.push(empty);
    }
    list.replaceChildren(...buttons, ...(last ? [last] : []));
  }
  for (const button of list.querySelectorAll<HTMLElement>('[data-color]')) {
    button.setAttribute('aria-pressed', String(button.dataset.color === current));
  }
}

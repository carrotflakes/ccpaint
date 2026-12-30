import { guardPanel } from './panel-touch';
import type { Settings } from './settings';
import type { ToolName } from './tool';
import type { View } from './view';

/** ボタンの id と同じ名前にしておく */
const ACTIONS = [
  'useInk', 'useEraser', 'undo', 'redo', 'redraw',
  'create', 'open', 'save', 'saveAs', 'exportPng', 'importImage',
  'exportSettings', 'importSettings',
  'zoomIn', 'zoomOut', 'actualSize', 'fit', 'rotateLeft', 'rotateRight', 'flip', 'fullscreen',
  'selectAll', 'deselect', 'invertSelection', 'fillSelection', 'clearSelection',
] as const;

const TOOL_KEYS: Record<string, ToolName> = { g: 'fill', w: 'wand', l: 'lasso', m: 'rect', q: 'selectPen', v: 'move', y: 'warp' };

export interface Actions extends Record<(typeof ACTIONS)[number], () => void> {
  useTool(tool: ToolName): void;
  /** 次に押した所の色を拾う。もう一度呼ぶとやめる */
  togglePick(): void;
  groupLayer(): void;
  stepSize(direction: 1 | -1): void;
  /** 絵を横にずらす(CSS ピクセル) */
  shiftPicture(dx: number): void;
  /** 資料の窓を開く・閉じる */
  toggleReference(): void;
  themeChanged(): void;
}

export interface UiState {
  canUndo: boolean;
  canRedo: boolean;
  canRedraw: boolean;
  selected: boolean;
}

/** 設定パネルとショートカット。設定を書き換えたら onChange を呼ぶ */
export class Ui {
  private readonly panels = [element('tools'), element('sidebar'), element('view-bar')];
  private readonly syncs: (() => void)[] = [];

  constructor(
    private readonly settings: Settings,
    private readonly actions: Actions,
    private readonly onChange: () => void,
  ) {
    this.bindRange('pressureCurve', (v) => (v === 0 ? '標準' : v < 0 ? `柔 ${-v}` : `硬 ${v}`));
    this.bindRange('mouseSpeed', (v) => `${v}%`);

    const target = element<HTMLInputElement>('taperTarget');
    target.addEventListener('change', () => this.change({ taperTarget: target.checked ? 'all' : 'mouse' }));
    this.syncs.push(() => (target.checked = settings.taperTarget === 'all'));

    const ignoreTouch = element<HTMLInputElement>('ignorePanelTouch');
    ignoreTouch.addEventListener('change', () => this.change({ panelTouch: ignoreTouch.checked ? 'ignore' : 'allow' }));
    this.syncs.push(() => (ignoreTouch.checked = settings.panelTouch === 'ignore'));

    const mirrored = element<HTMLInputElement>('mirrored');
    mirrored.addEventListener('change', () => {
      // パネルの間で同じ所に見えるよう、絵も一緒にずらす
      const middle = () => (this.freeArea.left + this.freeArea.right) / 2;
      const before = middle();
      this.change({ mirrored: mirrored.checked });
      this.actions.shiftPicture(middle() - before);
    });
    this.syncs.push(() => {
      mirrored.checked = settings.mirrored;
      document.documentElement.classList.toggle('mirrored', settings.mirrored);
    });
    const light = element<HTMLInputElement>('lightTheme');
    light.addEventListener('change', () => {
      this.change({ theme: light.checked ? 'light' : 'dark' });
      this.actions.themeChanged();
    });
    this.syncs.push(() => (light.checked = settings.theme === 'light'));
    guardPanel(element('sidebar'), element('unlock-touch'), settings, (patch) => this.change(patch));

    for (const name of ACTIONS) element(name).addEventListener('click', () => actions[name]());
    element('pick').addEventListener('click', () => actions.togglePick());
    const menu = element('menu');
    const settingsMenu = element('settings-menu');
    const popups = [menu, settingsMenu, element('view-menu'), element('color-popover'), element('brush-popover'), element('layer-menu')];
    for (const panel of [...this.panels, ...popups, element('selection-bar'), element('adjust-panel'), element('resize-panel'), element('selection-panel'), element('reference')]) {
      // 操作後にフォーカスが残ると、次のキー操作がスライダーに効いてしまう
      panel.addEventListener('change', () => blur());
      panel.addEventListener('click', (e) => {
        if (e.target instanceof HTMLButtonElement) blur();
      });
      panel.addEventListener('contextmenu', (e) => e.preventDefault());
    }
    // 1 回で済む操作を選んだら閉じる。スライダーなどを触っている間は開いたままにする
    for (const popup of [menu, settingsMenu, element('layer-menu'), element('brush-popover')]) {
      popup.addEventListener('click', (e) => {
        if ((e.target as Element).closest('button')) popup.hidePopover();
      });
    }
    window.addEventListener('keydown', (e) => this.onKey(e));
    this.sync();
  }

  setState(state: UiState): void {
    element<HTMLButtonElement>('undo').disabled = !state.canUndo;
    element<HTMLButtonElement>('redo').disabled = !state.canRedo;
    element<HTMLButtonElement>('redraw').disabled = !state.canRedraw;
    element('selection-bar').hidden = !state.selected;
  }

  setView(view: View): void {
    const degrees = Math.round((view.angle * 180) / Math.PI);
    element('view-state').textContent = `${formatZoom(view.zoom)} / ${degrees}°`;
    element('flip').setAttribute('aria-pressed', String(view.flip));
  }

  /** パネルに隠れていない横方向の範囲(CSS ピクセル) */
  get freeArea(): { left: number; right: number } {
    const [tools, sidebar] = this.panels;
    if (tools.hidden) return { left: 0, right: innerWidth };
    const [left, right] = this.settings.mirrored ? [sidebar, tools] : [tools, sidebar];
    return { left: left.getBoundingClientRect().right, right: right.getBoundingClientRect().left };
  }

  private change(patch: Partial<Settings>): void {
    Object.assign(this.settings, patch);
    this.sync();
    this.onChange();
  }

  private sync(): void {
    for (const sync of this.syncs) sync();
  }

  private bindRange(
    key: 'pressureCurve' | 'mouseSpeed',
    format: (value: number) => string,
  ): void {
    const input = element<HTMLInputElement>(key);
    const output = element<HTMLOutputElement>(`${key}-value`);
    input.addEventListener('input', () => this.change({ [key]: Number(input.value) }));
    this.syncs.push(() => {
      input.value = String(this.settings[key]);
      output.value = format(this.settings[key]);
    });
  }

  private onKey(e: KeyboardEvent): void {
    // 文字入力やダイアログの操作を横取りしない
    if (e.target instanceof HTMLInputElement && e.target.type !== 'range') return;
    if (document.querySelector('dialog[open]')) return;
    const key = e.key.toLowerCase();
    // Alt を押しながら選択範囲を削った後に、ブラウザのメニューへ移ってしまうのを防ぐ
    if (key === 'alt') e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      if (key === 'z') e.shiftKey ? this.actions.redo() : this.actions.undo();
      else if (key === 'y') this.actions.redo();
      else if (key === 's') e.shiftKey ? this.actions.saveAs() : this.actions.save();
      else if (key === 'o') this.actions.open();
      else if (key === 'e' && e.shiftKey) this.actions.exportPng();
      // ブラウザの拡大縮小はパネルまで変わってしまうので、絵の拡大縮小に置き換える
      else if (key === '+' || key === ';' || key === '=') this.actions.zoomIn();
      else if (key === '-') this.actions.zoomOut();
      else if (key === '0') this.actions.fit();
      else if (key === 'a') this.actions.selectAll();
      else if (key === 'd') this.actions.deselect();
      else if (key === 'g') this.actions.groupLayer();
      else if (key === 'i' && e.shiftKey) this.actions.invertSelection();
      else return;
    } else if (e.altKey) {
      return;
    } else if (key === 'b') this.actions.useInk();
    else if (key === 'e') this.actions.useEraser();
    else if (key === '[') this.actions.stepSize(-1);
    else if (key === ']') this.actions.stepSize(1);
    else if (key === 'r') this.actions.redraw();
    else if (key === 'i') this.actions.togglePick();
    else if (key === 's') this.actions.toggleReference();
    else if (key in TOOL_KEYS) this.actions.useTool(TOOL_KEYS[key]);
    else if (key === 'delete' || key === 'backspace') this.actions.clearSelection();
    else if (key === 'h') this.actions.flip();
    else if (key === 'f' || key === 'f11') {
      // 押したままにしても、何度も切り替わらないようにする
      if (!e.repeat) this.actions.fullscreen();
    } else if (key === '0') this.actions.fit();
    else if (key === '1') this.actions.actualSize();
    else if (key === ',') this.actions.rotateLeft();
    else if (key === '.') this.actions.rotateRight();
    else if (key === 'tab') for (const panel of this.panels) panel.hidden = !panel.hidden;
    else return;
    e.preventDefault();
  }
}

export function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`#${id} がありません`);
  return found as T;
}

/** object-fit: contain で余った所を切り落とし、背景の市松模様を絵の範囲だけに出す。box は表示する枠の縦横比 */
export function trimToPicture(canvas: HTMLCanvasElement, box: number): void {
  const ratio = canvas.width / canvas.height / box;
  const cut = (shown: number) => `${Math.max(0, (1 - shown) * 50)}%`;
  canvas.style.clipPath = `inset(${cut(1 / ratio)} ${cut(ratio)} round 3px)`;
}

/** index.html の #icons にある絵 */
export function icon(name: string): SVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

function formatZoom(zoom: number): string {
  const percent = zoom * 100;
  return `${percent < 10 ? percent.toFixed(1) : Math.round(percent)}%`;
}

function blur(): void {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

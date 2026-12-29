import { isApp, setWindowTheme } from './app';
import type { Settings } from './settings';

/** 配色を切り替える。色そのものは style.css にある */
export function showTheme(theme: Settings['theme']): void {
  document.documentElement.classList.toggle('light', theme === 'light');
  if (isApp) void setWindowTheme(theme === 'light');
}

/** 紙の外の明るさ(0〜1)。キャンバスの中も、style.css の背景と同じにする */
export function outsideGray(): number {
  return Number(/\d+/.exec(getComputedStyle(document.body).backgroundColor)![0]) / 255;
}

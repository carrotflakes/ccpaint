import type { StrokeRecord } from './brush-tool';
import type { PaintDocument } from './document';
import type { PointerInfo } from './input';
import type { Renderer } from './renderer';
import type { Sample } from './stroke';
import type { View } from './view';

export type Picture = PaintDocument<StrokeRecord>;

export type ToolName = 'brush' | 'fill' | 'wand' | 'lasso' | 'rect' | 'selectPen' | 'move' | 'warp' | 'pick';

/** キャンバスの上で押してから離すまでの操作。座標は紙の px */
export interface Tool {
  /** 離した後も処理が続いている間を含む。その間は、ほかの操作で絵を変えさせない */
  readonly busy: boolean;
  begin(sample: Sample, info: PointerInfo): void;
  move(samples: Sample[], info: PointerInfo): void;
  end(): void;
}

/** 道具が使う、アプリ側の機能 */
export interface ToolHost {
  renderer: Renderer;
  view: View;
  document(): Picture;
  /** 絵や履歴が変わったことを、パネルと画面に反映する */
  changed(): void;
  requestFrame(): void;
  notify(message: string, important?: boolean): void;
  /** GPU からの読み出しを待っている間かどうかを知らせる */
  waiting(on: boolean): void;
}

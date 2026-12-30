import { clip, union, type Bounds } from './bounds';
import { slider, type Values } from './extension/api';
import type { Surface, WarpField } from './renderer';
import type { Sample } from './stroke';
import type { Snapshot } from './tiles';
import type { Tool, ToolHost } from './tool';
import { movable } from './move-tool';
import type { Point } from './view';

export const WARP_PARAMS = {
  size: slider('大きさ', 10, 600, 150, { step: 5, unit: 'px' }),
  strength: slider('強さ', 5, 100, 100, { step: 5, unit: '%' }),
};
export type WarpValues = Values<typeof WARP_PARAMS>;

export interface WarpHost extends ToolHost {
  values(): WarpValues;
}

/** 1 回に押す量の、半径に対する上限。大きすぎると、絵が折り重なる */
const STEP = 0.2;
/** 何回前の状態まで戻しても、元の絵から計算し直せるようにするか */
const MOST_STATES = 5;

/**
 * 続けてゆがめている間の状態。押すたびに画素を動かすと線がぼけていくので、
 * 元の絵とずれの量を別に持ち、いつも元の絵から 1 回だけで作り直す。
 */
interface Session {
  /** 今の絵と、ゆがめる前の写し。並びは同じ */
  surfaces: Surface[];
  bases: Surface[];
  field: WarpField;
  /** 履歴の位置ごとの、ずれの量。元に戻した所からも続けられる */
  states: { position: object; field: WarpField }[];
}

interface Drag {
  session: Session;
  /** 最後に押した所 */
  at: Point;
  waiting: Point[];
  radius: number;
  strength: number;
  snapshots: (Snapshot | null)[];
}

/** ブラシで絵を押して、少しずつずらす。グループなら、中のものを一緒にゆがめる */
export class WarpTool implements Tool {
  private session: Session | null = null;
  private drag: Drag | null = null;

  constructor(private readonly host: WarpHost) {}

  get busy(): boolean {
    return this.drag !== null;
  }

  begin({ x, y }: Sample): void {
    const { size, strength } = this.host.values();
    const session = this.resume();
    this.drag = {
      session, at: { x, y }, waiting: [], radius: size / 2, strength: strength / 100, snapshots: session.surfaces.map(() => null),
    };
  }

  move(samples: Sample[]): void {
    if (!this.drag) return;
    this.drag.waiting.push(...samples);
    this.host.requestFrame();
  }

  /** 画面を更新する直前に呼ぶ */
  flush(): void {
    const { drag, host: { renderer } } = this;
    if (!drag || drag.waiting.length === 0) return;
    const { session, radius, strength, snapshots } = drag;
    const document = this.host.document();
    let area: Bounds | null = null;
    drag.waiting.forEach((to, i) => {
      const { at } = drag;
      const length = Math.hypot(to.x - at.x, to.y - at.y);
      // 細かく刻みすぎると、ずれの量がなまる
      if (length === 0 || (length < radius * 0.1 && i < drag.waiting.length - 1)) return;
      const steps = Math.ceil(length / (radius * STEP));
      const shift = { x: ((to.x - at.x) / steps) * strength, y: ((to.y - at.y) / steps) * strength };
      for (let step = 1; step <= steps; step++) {
        const center = { x: at.x + ((to.x - at.x) * step) / steps, y: at.y + ((to.y - at.y) * step) / steps };
        const reach = radius + 2;
        const pushed = clip({
          left: center.x - reach, top: center.y - reach, right: center.x + reach, bottom: center.y + reach,
        }, document.width, document.height);
        if (!pushed) continue;
        renderer.pushWarp(session.field, center, shift, radius, pushed);
        area = union(area, pushed);
      }
      drag.at = { x: to.x, y: to.y };
    });
    drag.waiting = [];
    const visible = area && within(area, document.structure.selection?.bounds);
    if (!visible) return;
    session.surfaces.forEach((surface, i) => {
      snapshots[i] = renderer.drawWarp(session.field, session.bases[i], surface, visible, snapshots[i]);
    });
  }

  end(): void {
    const { drag } = this;
    if (!drag) return;
    this.flush();
    this.drag = null;
    const { session, snapshots } = drag;
    const parts = session.surfaces.flatMap((surface, i) => {
      const snapshot = snapshots[i];
      return snapshot ? [{ surface, snapshot }] : [];
    });
    if (parts.length > 0) {
      const document = this.host.document();
      document.paintedAll(parts, null);
      this.remember(session, document.position);
    }
    this.host.changed();
  }

  /** ほかの道具に替えたら、写しを持ち続けない */
  release(): void {
    const { session } = this;
    if (!session || this.drag) return;
    this.session = null;
    for (const base of session.bases) this.host.renderer.destroySurface(base);
    for (const field of [session.field, ...session.states.map((s) => s.field)]) field.destroy();
  }

  /** 前にゆがめた続きなら、そのときの元の絵を使う。間にほかの操作をしていれば、今の絵から始める */
  private resume(): Session {
    const { renderer } = this.host;
    const document = this.host.document();
    const { structure, active, position } = document;
    const { layers, masks } = movable(active, structure.editMask, structure.selection);
    const surfaces = [...layers, ...masks];
    const { session } = this;
    if (session && surfaces.length === session.surfaces.length && surfaces.every((s, i) => s === session.surfaces[i])) {
      const index = session.states.findIndex((state) => state.position === position);
      if (index >= 0) {
        for (const undone of session.states.splice(index + 1)) undone.field.destroy();
        renderer.copyWarp(session.states[index].field, session.field);
        return session;
      }
    }
    this.release();
    const next: Session = {
      surfaces,
      bases: surfaces.map((surface) => renderer.copySurface(surface)),
      field: renderer.createWarp(),
      states: [{ position, field: renderer.createWarp() }],
    };
    this.session = next;
    return next;
  }

  private remember(session: Session, position: object): void {
    const { renderer } = this.host;
    const field = renderer.createWarp();
    renderer.copyWarp(session.field, field);
    session.states.push({ position, field });
    if (session.states.length > MOST_STATES) session.states.shift()!.field.destroy();
  }
}

function within(area: Bounds, limit: Bounds | undefined): Bounds | null {
  if (!limit) return area;
  const both = {
    left: Math.max(area.left, limit.left), top: Math.max(area.top, limit.top),
    right: Math.min(area.right, limit.right), bottom: Math.min(area.bottom, limit.bottom),
  };
  return both.left < both.right && both.top < both.bottom ? both : null;
}

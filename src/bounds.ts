/** 左上を含み、右下を含まない整数の範囲 */
export interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function union(a: Bounds | null, b: Bounds | null): Bounds | null {
  if (!a || !b) return a ?? b;
  return {
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  };
}

/** 画素を囲む範囲に広げ、紙の中に収める。何も残らなければ null */
export function clip({ left, top, right, bottom }: Bounds, width: number, height: number): Bounds | null {
  const bounds = {
    left: Math.max(0, Math.floor(left)),
    top: Math.max(0, Math.floor(top)),
    right: Math.min(width, Math.ceil(right)),
    bottom: Math.min(height, Math.ceil(bottom)),
  };
  return bounds.left < bounds.right && bounds.top < bounds.bottom ? bounds : null;
}

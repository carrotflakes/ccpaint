declare module 'virtual:ccpaint-extensions' {
  /** 「brushes/pen.ts」のような名前から、その拡張を読む関数を引く */
  export const files: Record<string, () => Promise<{ default?: unknown }>>;
}

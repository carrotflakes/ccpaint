import 'vite/types/customEvent.d.ts';

interface ExtensionUpdate {
  file: string;
  url: string;
  deleted: boolean;
  /** 構文の間違いなど、読み込む前に分かったもの */
  error?: string;
}

declare module 'vite/types/customEvent.d.ts' {
  interface CustomEventMap {
    'ccpaint:extension': ExtensionUpdate;
    'ccpaint:extension-error': { file: string; message: string };
  }
}

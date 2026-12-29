import { deleteBackup, holdBackup, putBackup } from './file/backups';
import type { DiskFile } from './file/disk';
import type { Encoder, LayerImage } from './file/encoder';
import { writeOra } from './file/ora';
import { toStraight } from './file/pixels';
import { surfacesOf } from './layer-tree';
import type { Renderer, Surface } from './renderer';
import type { Picture } from './tool';

/** 手が止まってから保存するまで(ミリ秒) */
const QUIET = 2000;
/** 描き続けていても、これだけ経ったら保存する */
const LONGEST = 20000;
/** 絵を変える操作の途中だったとき、次に試すまで */
const RETRY = 300;
const THUMBNAIL_SIZE = 240;

export interface AutosaveHost {
  renderer: Renderer;
  encoder: Encoder;
  document(): Picture;
  file(): { name: string; handle: DiskFile | null };
  /** 今は読み出せないか。late なら、線を描いている途中でも読み出す */
  isBusy(late: boolean): boolean;
  saved(at: Date): void;
  failed(error: unknown): void;
}

/**
 * 保存していない変更を、落ちても復元できるように控えておく。
 * 前の控えから変わったレイヤーだけを読み出し、圧縮は別のスレッドで行う。
 */
export class Autosave {
  private id: string = crypto.randomUUID();
  private held = false;
  /** 控えが残っているか */
  private stored = false;
  /** 控えにある状態 */
  private done: { picture: Picture; position: object } | null = null;
  private readonly images = new WeakMap<Surface, { revision: number; image: LayerImage }>();
  /** 控えていない変更が、いつからあるか */
  private since = 0;
  private timer = 0;
  private queue = Promise.resolve();
  private failing = false;
  private stopped = false;

  constructor(private readonly host: AutosaveHost) {
    // 隠れた画面は、そのまま閉じられることがある
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.since) this.schedule(0);
    });
  }

  /** 絵が変わったかもしれないときに呼ぶ */
  changed(): void {
    const picture = this.host.document();
    if (!picture.modified) {
      clearTimeout(this.timer);
      this.since = 0;
      if (this.stored) this.enqueue(() => this.clear());
    } else if (!this.has(picture)) {
      this.since ||= Date.now();
      this.schedule(Math.max(0, Math.min(QUIET, this.since + LONGEST - Date.now())));
    }
  }

  /** 残っていた控えから開いた絵を、続きとして受け持つ */
  adopt(id: string, picture: Picture): void {
    this.id = id;
    this.held = true;
    this.stored = true;
    this.done = { picture, position: picture.position };
  }

  /** GPU が落ちた後は、正しく読み出せないので控えを書き換えない */
  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  /** 残っている処理が終わるまで待つ。閉じる直前に使う */
  finish(): Promise<void> {
    return this.queue;
  }

  /** 変更を捨てて閉じるときに、控えも消す */
  discard(): Promise<void> {
    this.stop();
    this.queue = this.queue.then(async () => {
      if (this.stored) await deleteBackup(this.id);
    });
    return this.queue;
  }

  private has(picture: Picture): boolean {
    return this.done?.picture === picture && this.done.position === picture.position;
  }

  private schedule(delay: number): void {
    clearTimeout(this.timer);
    if (!this.stopped) this.timer = window.setTimeout(() => this.enqueue(() => this.save()), delay);
  }

  /** 保存と削除が前後しないよう、1 つずつ行う */
  private enqueue(task: () => Promise<void>): void {
    this.queue = this.queue.then(task).then(
      () => {
        this.failing = false;
      },
      (error: unknown) => {
        console.error(error);
        if (!this.failing && !this.stopped) this.host.failed(error);
        this.failing = true;
      },
    );
  }

  private async clear(): Promise<void> {
    if (!this.stored || this.host.document().modified) return;
    await deleteBackup(this.id);
    this.stored = false;
    this.done = null;
  }

  private async save(): Promise<void> {
    const { host, images } = this;
    const { renderer, encoder } = host;
    for (;;) {
      const picture = host.document();
      if (this.stopped || !picture.modified || this.has(picture)) return;
      if (host.isBusy(Date.now() - this.since >= LONGEST)) {
        this.schedule(RETRY);
        return;
      }
      const { structure, position, width, height } = picture;
      const surfaces = [...surfacesOf(structure.layers)];
      // 描いている手を止めず、メモリも使いすぎないように、1 枚ずつ読み出す
      const [next, ...rest] = surfaces.filter((s) => images.get(s)?.revision !== s.revision)
        .sort((a, b) => Number(images.has(a)) - Number(images.has(b)));
      const read = async (surface: Surface) => {
        const { revision } = surface;
        images.set(surface, { revision, image: await encoder.run('layer', await renderer.readSurface(surface, true)) });
      };
      if (rest.length > 0) {
        await read(next);
        continue; // 待っている間に絵が変わったかもしれないので、残りを調べ直す
      }
      // 最後の 1 枚を、ほかの処理を挟まずに読み出し始めるので、全体で 1 つの時点の絵が揃う
      const [small] = await Promise.all([
        renderer.readShrunkPicture(structure, Math.ceil(Math.max(width, height) / THUMBNAIL_SIZE)),
        next && read(next),
      ]);
      const ora = await writeOra(structure, { width, height }, new Map(surfaces.map((s) => [s, images.get(s)!.image])));
      this.held ||= await holdBackup(this.id);
      // 待っている間に、保存したり別の絵を開いたりしたかもしれない
      if (this.stopped || host.document() !== picture || !picture.modified) return;
      this.stored = true;
      const savedAt = new Date();
      const { name, handle } = host.file();
      await putBackup({ id: this.id, name, handle, savedAt, ora, thumbnail: { ...small, data: toStraight(small, structure.paper) } });
      this.done = { picture, position };
      this.since = this.has(host.document()) ? 0 : Date.now();
      host.saved(savedAt);
      return;
    }
  }
}

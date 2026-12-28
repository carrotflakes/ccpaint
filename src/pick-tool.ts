import { toHex } from './color';
import { toStraight } from './file/pixels';
import type { Sample } from './stroke';
import type { Tool, ToolHost } from './tool';

export interface PickHost extends ToolHost {
  picked(color: string): void;
}

/** 絵から色を拾う。押したまま動かすと、下の色に追いかけて変わる */
export class PickTool implements Tool {
  private held = false;
  private reading = false;
  /** 次に調べる画素。読み出しを待っている間に動いたら、最後の位置だけを調べる */
  private next: { x: number; y: number } | null = null;

  constructor(private readonly host: PickHost) {}

  get busy(): boolean {
    return this.held || this.reading;
  }

  begin(sample: Sample): void {
    this.held = true;
    this.look(sample);
  }

  move(samples: Sample[]): void {
    this.look(samples[samples.length - 1]);
  }

  end(): void {
    this.held = false;
  }

  private look(sample: Sample): void {
    const { width, height } = this.host.document();
    const x = Math.floor(sample.x);
    const y = Math.floor(sample.y);
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    this.next = { x, y };
    if (!this.reading) void this.read();
  }

  private async read(): Promise<void> {
    const { host } = this;
    this.reading = true;
    host.waiting(true);
    try {
      while (this.next) {
        const { x, y } = this.next;
        this.next = null;
        const { structure } = host.document();
        const [r, g, b, a] = toStraight(await host.renderer.readPoint(structure, x, y), structure.paper);
        if (a > 0) host.picked(toHex(r, g, b));
      }
    } catch (error) {
      console.error(error);
      host.notify('色を拾えませんでした', true);
    } finally {
      this.reading = false;
      host.waiting(false);
    }
  }
}

import { BLEND_MODES, blendOptions } from './blend';
import type { PaintDocument, Structure } from './document';
import type { ExtensionRegistry } from './extension/registry';
import { DropFinder, type Drop } from './layer-drop';
import { LayerThumbnails } from './layer-thumbnails';
import {
  chainsOf, changeSiblings, copyNode, createLayer, isLocked, newId, pathTo, placeOf, replaceNode, walk,
  type Chain, type Group, type LayerNode, type LayerNodes, type NodeId,
} from './layer-tree';
import type { Renderer, Surface } from './renderer';
import { paramValues } from './settings';
import { element, icon } from './ui';

export interface LayerHost {
  renderer: Renderer;
  registry: ExtensionRegistry;
  document(): PaintDocument<unknown>;
  /** 描いている最中はレイヤーを変えない */
  isBusy(): boolean;
  /** 描いている最中か。isBusy と違い、断る理由を知らせない */
  isWorking(): boolean;
  /** 変更を画面全体に反映する。LayerPanel.render もここから呼ばれる */
  changed(): void;
  notify(message: string): void;
}

/** 結合できるなら結合した後の並び。できなければ、その理由 */
type Merge = { layers: () => { nodes: LayerNodes; active: NodeId } } | { reason: string };

/** 字下げはここまで。深くしすぎると名前が読めなくなる */
const MAX_INDENT = 4;

/** レイヤーの一覧と操作。一覧は上のレイヤーを上に出すので、並びは Structure.layers と逆 */
export class LayerPanel {
  private readonly list = element('layers');
  private readonly opacity = element<HTMLInputElement>('layerOpacity');
  private readonly opacityValue = element<HTMLOutputElement>('layerOpacity-value');
  private readonly mode = element<HTMLSelectElement>('layerMode');
  private readonly through = new Option('通過', 'through');
  private readonly paper = element<HTMLInputElement>('paper');
  private readonly adjustments = element('adjustments');
  /** 畳んでいるグループ。見せ方だけのことなので、履歴にもファイルにも残さない */
  private readonly folded = new Set<NodeId>();
  private drag: { id: NodeId; editMask: boolean; startY: number; y: number; moved: boolean; drop: Drop | null } | null = null;
  private readonly drops: DropFinder;
  /** ダブルクリックの判定用。一覧を作り直すと dblclick が届かないので自前で調べる */
  private lastTap: { id: NodeId; time: number } | null = null;
  private renaming = false;
  private readonly thumbnails: LayerThumbnails;
  /** 最後に一覧の中で見せた、選んでいるレイヤー */
  private shown: NodeId | null = null;

  constructor(private readonly host: LayerHost) {
    this.thumbnails = new LayerThumbnails({
      renderer: host.renderer,
      nodes: () => [...walk(this.nodes)],
      isBusy: () => host.isWorking(),
    });
    this.drops = new DropFinder(this.list, () => this.nodes, (id) => this.folded.has(id));
    this.bind('layerAdd', () => this.insert(createLayer(host.renderer.createSurface(), this.freshName('レイヤー'))));
    this.bind('layerGroup', () => this.group());
    this.bind('layerCopy', () => this.duplicate());
    this.bind('layerMerge', () => this.merge());
    this.bind('layerDelete', () => this.remove());
    this.bind('layerClear', () => this.clear());
    this.bind('layerUngroup', () => this.ungroup());
    this.bind('maskAdd', () => this.addMask());
    this.bind('maskDelete', () => {
      if (this.mayChange()) this.document.apply({ ...this.withActive({ mask: null }), editMask: false });
    });
    this.bind('layerClip', () => this.document.apply(this.withActive({ clip: !this.document.active.clip })));
    this.bind('layerLock', () => this.document.apply(this.withActive({ locked: !this.document.active.locked })));
    this.bind('layerAlphaLock', () => {
      const { active } = this.document;
      if (active.kind === 'layer') this.document.apply(this.withActive({ alphaLocked: !active.alphaLocked }));
    });
    this.adjustments.addEventListener('click', (e) => {
      const button = (e.target as Element).closest<HTMLElement>('button');
      if (!button || host.isBusy()) return;
      this.addAdjustment(button.dataset.adjust!);
      host.changed();
    });

    this.opacity.addEventListener('input', () => {
      if (host.isBusy()) return;
      this.document.preview(this.withActive({ opacity: Number(this.opacity.value) / 100 }));
      host.changed();
    });
    this.opacity.addEventListener('change', () => {
      if (host.isBusy()) return;
      this.document.apply(this.withActive({ opacity: Number(this.opacity.value) / 100 }));
      host.changed();
    });
    this.mode.append(this.through, ...blendOptions());
    this.mode.addEventListener('change', () => {
      if (!host.isBusy()) this.document.apply(this.withActive({ mode: this.mode.value as LayerNode['mode'] }));
      host.changed();
    });
    this.paper.addEventListener('change', () => {
      if (!host.isBusy()) this.document.apply({ ...this.structure, paper: this.paper.checked });
      host.changed();
    });

    this.list.addEventListener('click', (e) => {
      const eye = (e.target as Element).closest<HTMLElement>('.eye');
      if (eye && !host.isBusy()) {
        const node = this.nodeOf(eye);
        this.document.apply(this.withNode(node.id, { visible: !node.visible }));
        host.changed();
      }
      const fold = (e.target as Element).closest<HTMLElement>('.fold');
      if (fold && !this.renaming) {
        const { id } = this.nodeOf(fold);
        if (!this.folded.delete(id)) this.folded.add(id);
        this.render();
      }
    });
    this.list.addEventListener('pointerdown', (e) => this.onDown(e));
    this.list.addEventListener('pointermove', (e) => this.onMove(e));
    this.list.addEventListener('pointerup', () => this.onUp(true));
    this.list.addEventListener('pointercancel', () => this.onUp(false));
  }

  render(): void {
    const { layers, active: id, editMask, paper } = this.structure;
    const { active } = this.document;
    if (!this.renaming && !this.drag?.moved) {
      this.list.replaceChildren(...this.rows(layers, 0));
      if (this.shown !== id) this.reveal(this.list.querySelector<HTMLElement>('.active'));
      this.shown = id;
    }
    this.thumbnails.update();
    const percent = Math.round(active.opacity * 100);
    this.opacity.value = String(percent);
    this.opacityValue.value = `${percent}%`;
    this.through.hidden = this.through.disabled = active.kind !== 'group';
    this.mode.value = active.mode;
    this.paper.checked = paper;

    const { siblings, index, parent } = placeOf(layers, id);
    const disable = (button: string, disabled: boolean) => (element<HTMLButtonElement>(button).disabled = disabled);
    const press = (button: string, on: boolean) => element(button).setAttribute('aria-pressed', String(on));
    press('layerClip', active.clip);
    disable('layerClip', !active.clip && !canClip(siblings, index));
    press('layerLock', active.locked);
    press('layerAlphaLock', active.kind === 'layer' && active.alphaLocked);
    disable('layerAlphaLock', active.kind !== 'layer');
    disable('layerDelete', !parent && siblings.length === 1);
    const merge = element<HTMLButtonElement>('layerMerge');
    merge.title = this.mergeName();
    merge.setAttribute('aria-label', merge.title);
    merge.disabled = this.planMerge() === null;
    disable('layerClear', !this.document.target);
    disable('layerUngroup', active.kind !== 'group' || (!parent && siblings.length === 1 && active.children.length === 0));
    disable('maskAdd', active.mask !== null);
    disable('maskDelete', active.mask === null);
    element('maskAdd').textContent = this.structure.selection ? '選択範囲からマスクを作る' : 'マスクを作る';
    element('mask-note').hidden = !editMask;

    const filters = this.host.registry.filters.filter(({ filter }) => filter.colorOnly);
    this.adjustments.replaceChildren(...filters.map(({ id: name, filter }) => {
      const button = document.createElement('button');
      button.dataset.adjust = name;
      button.textContent = filter.name;
      return button;
    }));
  }

  private get document(): PaintDocument<unknown> {
    return this.host.document();
  }

  private get structure(): Structure {
    return this.document.structure;
  }

  private get nodes(): LayerNodes {
    return this.structure.layers;
  }

  private bind(id: string, action: () => void): void {
    element(id).addEventListener('click', () => {
      if (this.host.isBusy()) return;
      action();
      this.host.changed();
    });
  }

  // --- 一覧 ---

  /** 上のレイヤーから順に並べた行。グループは、中身の上に出す */
  private rows(nodes: LayerNodes, depth: number): HTMLElement[] {
    return nodes.flatMap((node, i) => {
      const row = this.row(node, depth, node.clip && canClip(nodes, i));
      const open = node.kind === 'group' && !this.folded.has(node.id);
      return [open ? [row, ...this.rows(node.children, depth + 1)] : [row]];
    }).reverse().flat();
  }

  private row(node: LayerNode, depth: number, clipped: boolean): HTMLElement {
    const { active, editMask } = this.structure;
    const folded = this.folded.has(node.id);
    const row = document.createElement('li');
    row.dataset.id = String(node.id);
    row.style.setProperty('--depth', String(Math.min(depth, MAX_INDENT)));
    row.classList.toggle('active', node.id === active);
    row.classList.toggle('hidden-layer', !node.visible);
    row.classList.toggle('holds-active', node.kind === 'group' && folded && pathTo(node.children, active).length > 0);

    const eye = document.createElement('button');
    eye.className = 'eye';
    eye.title = node.visible ? '隠す' : '表示する';
    eye.setAttribute('aria-label', `${node.name}を${eye.title}`);
    eye.setAttribute('aria-pressed', String(node.visible));
    eye.append(icon(node.visible ? 'eye' : 'eye-off'));
    row.append(eye);

    if (clipped) {
      const mark = document.createElement('span');
      mark.className = 'clip-mark';
      mark.title = '下のレイヤーにクリッピング';
      row.append(mark);
    }
    if (node.kind === 'group') {
      const fold = document.createElement('button');
      fold.className = 'fold';
      fold.title = folded ? '開く' : '畳む';
      fold.setAttribute('aria-label', `${node.name}を${fold.title}`);
      fold.setAttribute('aria-expanded', String(!folded));
      fold.append(icon(folded ? 'folder' : 'folder-open'));
      row.append(fold);
    } else if (node.kind === 'layer') {
      row.append(this.thumbnails.canvas(node.surface));
    } else {
      const mark = document.createElement('span');
      mark.className = 'adjust-mark';
      mark.append(icon('adjust'));
      row.append(mark);
    }
    if (node.mask) {
      const mask = document.createElement('span');
      mask.className = 'mask';
      mask.classList.toggle('editing', node.id === active && editMask);
      mask.title = '押すと、マスクに描く';
      mask.append(this.thumbnails.canvas(node.mask));
      row.append(mask);
    }

    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = node.name;
    name.title = 'ドラッグで並べ替え、ダブルクリックで名前を変更';
    const label = document.createElement('div');
    label.className = 'label';
    label.append(name);
    const notes = [
      ...(node.kind === 'adjust' && !this.host.registry.filter(node.filter) ? ['フィルタがありません'] : []),
      ...(node.mode !== 'normal' && node.mode !== 'through' ? [BLEND_MODES[node.mode].name] : []),
      ...(node.opacity < 1 ? [`${Math.round(node.opacity * 100)}%`] : []),
    ];
    if (notes.length > 0) {
      const note = document.createElement('span');
      note.className = 'mode';
      note.textContent = notes.join(' ');
      label.append(note);
    }
    row.append(label);
    if (node.kind === 'layer' && node.alphaLocked) row.append(icon('alpha'));
    if (node.locked) row.append(icon('lock'));
    return row;
  }

  /** 一覧の中だけで送る。scrollIntoView はパネル全体まで動かしてしまう */
  private reveal(row: HTMLElement | null): void {
    if (!row) return;
    const frame = this.list.getBoundingClientRect();
    const { top, bottom } = row.getBoundingClientRect();
    this.list.scrollTop += Math.min(0, top - frame.top) + Math.max(0, bottom - frame.bottom);
  }

  private nodeOf(child: Element): LayerNode {
    return this.find(Number(child.closest<HTMLElement>('li')!.dataset.id));
  }

  private find(id: NodeId): LayerNode {
    return pathTo(this.nodes, id).at(-1)!;
  }

  // --- 構成を変える ---

  private withNode(id: NodeId, patch: Partial<Omit<LayerNode, 'kind'>> & { alphaLocked?: boolean }): Structure {
    return { ...this.structure, layers: replaceNode(this.nodes, id, { ...this.find(id), ...patch } as LayerNode) };
  }

  private withActive(patch: Parameters<LayerPanel['withNode']>[1]): Structure {
    return this.withNode(this.document.active.id, patch);
  }

  /** 続き番号の付いた、まだ使っていない名前 */
  private freshName(kind: string): string {
    const numbers = [...walk(this.nodes)].map(({ name }) => Number(new RegExp(`^${kind} (\\d+)$`).exec(name)?.[1] ?? 0));
    return `${kind} ${Math.max(0, ...numbers) + 1}`;
  }

  /** 選んでいるものの絵やマスクを変えてよいか。ロックしていれば断る。whole なら、中のものも調べる */
  private mayChange(whole = false): boolean {
    if (!isLocked(this.nodes, this.document.active.id, whole)) return true;
    this.host.notify('ロックしたレイヤーは変えられません');
    return false;
  }

  /** 選んでいるレイヤーの上に、読み込んだ画像を足す。全体を動かせるよう、選択範囲は外す */
  addImage(surface: Surface, name: string): void {
    this.insert(createLayer(surface, name), { selection: null });
  }

  /**
   * 選んでいるレイヤーのすぐ上に入れて選ぶ。開いているグループを選んでいれば、その中の一番上に入れる。
   * ロックしたグループの中に入れると描けないので、その外に出す。
   */
  private insert(node: LayerNode, more: Partial<Structure> = {}): void {
    const { active } = this.document;
    const closed = pathTo(this.nodes, active.id).find((n) => n.kind === 'group' && n.locked);
    if (active.kind === 'group' && !closed && !this.folded.has(active.id)) {
      this.place(node, active.id, active.children.length, more);
    } else {
      const { parent, index } = placeOf(this.nodes, (closed ?? active).id);
      this.place(node, parent?.id ?? null, index + 1, more);
    }
  }

  private place(node: LayerNode, parent: NodeId | null, index: number, more: Partial<Structure> = {}): void {
    const layers = changeSiblings(this.nodes, parent, (all) => joinAt(all, index, node));
    this.document.apply({ ...this.structure, layers, active: node.id, editMask: false, ...more });
  }

  private addAdjustment(filter: string): void {
    const loaded = this.host.registry.filter(filter);
    if (!loaded) return;
    this.insert({
      kind: 'adjust', id: newId(), name: loaded.filter.name, opacity: 1, visible: true, mode: 'normal',
      clip: false, mask: null, locked: false, filter, params: paramValues(loaded.filter.params ?? {}),
    });
  }

  /** 選んでいるレイヤーと、その上にクリップしたレイヤーを、1 つのグループにまとめる */
  private group(): void {
    const { active } = this.document;
    const { siblings, parent } = placeOf(this.nodes, active.id);
    const chain = chainsOf(siblings).find(({ base }) => base.id === active.id);
    const members = chain && !active.clip ? [chain.base, ...chain.clips] : [{ ...active, clip: false }];
    const group: Group = {
      kind: 'group', id: newId(), name: this.freshName('グループ'), opacity: 1, visible: true, mode: 'through',
      clip: active.clip, mask: null, locked: false, children: members,
    };
    const ids = new Set(members.map((n) => n.id));
    const layers = changeSiblings(this.nodes, parent?.id ?? null, (all) =>
      all.flatMap((node) => (node.id === active.id ? [group] : ids.has(node.id) ? [] : [node])));
    this.document.apply({ ...this.structure, layers });
  }

  private ungroup(): void {
    const { active } = this.document;
    if (active.kind !== 'group') return;
    // グループの表示と濃さとロックは、中のレイヤーに引き継ぐ
    const children = active.children.map((node) => ({
      ...node,
      visible: node.visible && active.visible,
      opacity: node.opacity * active.opacity,
      clip: node.clip || active.clip,
      locked: node.locked || active.locked,
    }));
    const { siblings, index, parent } = placeOf(this.nodes, active.id);
    const next = children.at(-1) ?? siblings[index - 1] ?? siblings[index + 1] ?? parent!;
    const layers = replaceNode(this.nodes, active.id, ...children);
    this.document.apply({ ...this.structure, layers, active: next.id, editMask: false });
  }

  private duplicate(): void {
    const { renderer } = this.host;
    const { active } = this.document;
    const { siblings, index, parent } = placeOf(this.nodes, active.id);
    // 選択範囲があれば、絵はその中だけを写す。マスクはそのまま写す
    const masks = new Set([...walk([active])].map((n) => n.mask));
    const copy = copyNode(active, (s) => (masks.has(s) ? renderer.copySurface(s) : renderer.copySelected(s)));
    const chain = chainsOf(siblings).find(({ base }) => base.id === active.id);
    const above = index + 1 + (chain?.clips.length ?? 0);
    // 元を守りながら写しに手を入れられるよう、ロックは写さない
    this.place({ ...copy, name: `${active.name} のコピー`, locked: false }, parent?.id ?? null, above);
  }

  private remove(): void {
    const { active } = this.document;
    const { siblings, index, parent } = placeOf(this.nodes, active.id);
    const next = siblings[index - 1] ?? siblings[index + 1] ?? parent;
    if (!next || !this.mayChange(true)) return;
    this.document.apply({ ...this.structure, layers: replaceNode(this.nodes, active.id), active: next.id, editMask: false });
  }

  private clear(): void {
    const { target } = this.document;
    if (!target || !this.mayChange()) return;
    if (target.alphaLocked) {
      this.host.notify('透明部分を保護しているので消せません');
      return;
    }
    this.document.painted(target.surface, this.host.renderer.fillSelected(target.surface, null), null);
  }

  private addMask(): void {
    if (!this.mayChange()) return;
    const { renderer } = this.host;
    const mask = renderer.createSurface();
    renderer.release(renderer.fillSelected(mask, [1, 1, 1]));
    this.document.apply({ ...this.withActive({ mask }), editMask: true, selection: null });
  }

  // --- 結合 ---

  /** 選んでいるレイヤーから始まるクリッピングのまとまり。上に何もクリップしていなければ null */
  private get activeChain(): Chain | null {
    const { active } = this.document;
    const chain = chainsOf(placeOf(this.nodes, active.id).siblings).find(({ base }) => base.id === active.id);
    return chain && chain.clips.length > 0 ? chain : null;
  }

  private mergeName(): string {
    if (this.document.active.kind === 'group') return 'グループを 1 枚にまとめる';
    return this.activeChain ? 'クリップしたレイヤーをまとめる' : '下のレイヤーと結合';
  }

  /** 結合する相手がなければ null */
  private planMerge(): Merge | null {
    const { active } = this.document;
    const { siblings, index } = placeOf(this.nodes, active.id);
    const chains = chainsOf(siblings);
    const own = chains.findIndex(({ base, clips }) => [base, ...clips].includes(active));

    // 一番下になるものの重ね方は、そのさらに下に対するものなので、結合した後に残す
    const loose = (node: LayerNode) => ({ ...node, clip: false });
    const plain = (node: LayerNode) => ({ ...node, clip: false, mode: 'normal' as const });
    const bare = (node: LayerNode) => ({ ...plain(node), opacity: 1, mask: null });
    if (active.kind === 'group') return this.merged([active], active.children, active);
    const chain = this.activeChain;
    if (chain) return this.merged([chain.base, ...chain.clips], [bare(chain.base), ...chain.clips], chain.base);
    if (index === 0) return null;
    const { base, clips } = chains[own];
    const at = clips.indexOf(active);
    if (at === 0) return this.merged([base, active], [bare(base), active], base);
    if (at > 0) {
      const lower = clips[at - 1];
      return this.merged([lower, active], [plain(lower), loose(active)], { ...lower, opacity: 1, mask: null });
    }
    const lower = chains[own - 1];
    return this.merged(
      [lower.base, ...lower.clips, active],
      [plain(lower.base), ...lower.clips, loose(active)],
      { ...lower.base, opacity: 1, mask: null },
    );
  }

  /** parts を重ねて 1 枚にし、sources と置き換える。見た目の設定は look から取る */
  private merged(sources: LayerNode[], parts: LayerNodes, look: LayerNode): Merge {
    const all = [...walk(sources)];
    if (all.some((n) => !n.visible)) return { reason: '非表示のレイヤーは結合できません' };
    if (sources.some(({ id }) => isLocked(this.nodes, id, true))) return { reason: 'ロックしたレイヤーは結合できません' };
    if (look.kind === 'adjust') return { reason: '調整レイヤーには結合できません' };
    const isGroup = sources.length === 1;
    if (!isGroup && all.some((n) => n.kind === 'group')) {
      return { reason: 'グループとは結合できません。先にグループを 1 枚にまとめてください' };
    }
    return {
      layers: () => {
        const { name, opacity, mask, clip, mode } = look;
        const layer = createLayer(this.host.renderer.flatten(parts), name, {
          opacity, mask, clip, mode: mode === 'through' ? 'normal' : mode,
          alphaLocked: look.kind === 'layer' && look.alphaLocked,
        });
        const [first, ...rest] = sources;
        const nodes = rest.reduce<LayerNodes>((left, { id }) => replaceNode(left, id), replaceNode(this.nodes, first.id, layer));
        return { nodes, active: layer.id };
      },
    };
  }

  private merge(): void {
    const plan = this.planMerge();
    if (!plan) return;
    if ('reason' in plan) {
      this.host.notify(plan.reason);
      return;
    }
    const { nodes, active } = plan.layers();
    this.document.apply({ ...this.structure, layers: nodes, active, editMask: false });
  }

  // --- 名前と並べ替え ---

  private rename(name: HTMLElement): void {
    const { id, name: before } = this.nodeOf(name);
    const input = document.createElement('input');
    input.type = 'text';
    input.value = before;
    input.setAttribute('aria-label', 'レイヤーの名前');
    name.replaceWith(input);
    this.renaming = true;
    input.focus();
    input.select();

    const finish = (accept: boolean) => {
      if (!this.renaming) return;
      this.renaming = false;
      const after = input.value.trim();
      if (accept && after && after !== before) this.document.apply(this.withNode(id, { name: after }));
      this.host.changed();
    };
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return; // 変換を確定する Enter では終えない
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') finish(false);
    });
  }

  private onDown(e: PointerEvent): void {
    const target = e.target as Element;
    if (e.button !== 0 || this.renaming || this.host.isBusy()) return;
    if (!target.closest('li') || target.closest('.eye, .fold')) return;
    const { id, mask } = this.nodeOf(target);
    const editMask = mask !== null && target.closest('.mask') !== null;
    this.drag = { id, editMask, startY: e.clientY, y: e.clientY, moved: false, drop: null };
    this.list.setPointerCapture(e.pointerId);
    this.document.select(id, editMask);
    this.host.changed();
  }

  private onMove(e: PointerEvent): void {
    const { drag } = this;
    if (!drag || (!drag.moved && Math.abs(e.clientY - drag.startY) < 5)) return;
    if (!drag.moved) this.scrollWhileDragging();
    drag.moved = true;
    drag.y = e.clientY;
    drag.drop = this.drops.find(drag.y, drag.id);
  }

  /** 一覧の端の外で止めている間、見えていない所まで送る */
  private scrollWhileDragging(): void {
    requestAnimationFrame(() => {
      const { drag } = this;
      if (!drag) return;
      const { top, bottom } = this.list.getBoundingClientRect();
      const before = this.list.scrollTop;
      if (drag.y < top) this.list.scrollTop -= 6;
      else if (drag.y > bottom) this.list.scrollTop += 6;
      if (this.list.scrollTop !== before) drag.drop = this.drops.find(drag.y, drag.id);
      this.scrollWhileDragging();
    });
  }

  private tap(id: NodeId): void {
    const now = performance.now();
    if (this.lastTap?.id === id && now - this.lastTap.time < 400) {
      this.lastTap = null;
      this.rename(this.list.querySelector<HTMLElement>(`li[data-id="${id}"] .name`)!);
    } else {
      this.lastTap = { id, time: now };
    }
  }

  private onUp(accept: boolean): void {
    const { drag } = this;
    if (!drag) return;
    this.drag = null;
    if (!drag.moved) {
      if (accept) this.tap(drag.id);
      return;
    }
    this.lastTap = null;
    this.drops.clear();
    if (accept && drag.drop && !this.host.isBusy()) this.moveTo(drag.id, drag.drop);
    this.host.changed();
  }

  private moveTo(id: NodeId, { parent, index }: Drop): void {
    const from = placeOf(this.nodes, id);
    const same = (from.parent?.id ?? null) === parent;
    // 同じ並びで自分より上へ動かすと、抜いた分だけ行き先がずれる
    const target = same && index > from.index ? index - 1 : index;
    if (same && target === from.index) return;
    const node = this.find(id);
    const layers = changeSiblings(replaceNode(this.nodes, id), parent, (all) => joinAt(all, target, node));
    this.document.apply({ ...this.structure, layers });
  }
}

/** 並びに 1 枚加える。クリップしたレイヤーのすぐ下に入って土台が変わるなら、一緒にクリップする */
function joinAt(siblings: LayerNodes, index: number, node: LayerNode): LayerNodes {
  const clip = node.clip || Boolean(siblings[index]?.clip && canClip(siblings, index));
  return siblings.toSpliced(index, 0, { ...node, clip });
}

/** 下に、クリッピングの土台になるものがあるか */
function canClip(siblings: LayerNodes, index: number): boolean {
  const base = siblings.slice(0, index).findLast((n) => !n.clip);
  return base !== undefined && base.kind !== 'adjust';
}

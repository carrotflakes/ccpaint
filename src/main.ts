import { AdjustPanel } from './adjust-panel';
import {
  closeWindow, isApp, listExtensions, onClosing, onOpened, readExtension, setModified, silenceBrowser, takeOpened,
} from './app';
import { bindAppMenu } from './app-menu';
import { Autosave } from './autosave';
import { BrushPanel } from './brush-panel';
import { BrushTool } from './brush-tool';
import { PaintDocument } from './document';
import { ColorPanel } from './color-panel';
import type { Color } from './extension/api';
import { compileBrush, compileFilter, paramNumbers } from './extension/programs';
import { ExtensionRegistry } from './extension/registry';
import { leftBackups, type Backup } from './file/backups';
import { ask, type DiskFile, pickImages, pickOpen, pickSave, read, write } from './file/disk';
import { Encoder } from './file/encoder';
import { readImage } from './file/image';
import { readOra, writeOra } from './file/ora';
import { FilterPanel } from './filter-panel';
import { bindFullscreen } from './fullscreen';
import { listenPointer } from './input';
import { LayerPanel } from './layer-panel';
import { isLocked, pathTo, surfacesOf } from './layer-tree';
import { movable, MoveTool } from './move-tool';
import { Navigation } from './navigation';
import { PickTool } from './pick-tool';
import { showRecovery } from './recovery-dialog';
import { ReferencePanel } from './reference-panel';
import { RegionTool, type RegionHost } from './region-tool';
import { Renderer } from './renderer';
import { ResizePanel } from './resize-panel';
import { SelectPen } from './select-pen';
import { SelectTool, type SelectHost } from './select-tool';
import { invert, selectAll } from './selection';
import { SelectionPanel } from './selection-panel';
import { loadSettings, paramValues, parseColor, replaceSettings, saveSettings } from './settings';
import { Stats } from './stats';
import type { Picture, Tool, ToolHost, ToolName } from './tool';
import { outsideGray, showTheme } from './theme';
import { ToolPanel } from './tool-panel';
import { element, Ui } from './ui';
import { View, type Point } from './view';
import { WarpTool } from './warp-tool';

const ROTATE_STEP = Math.PI / 12;
const ZOOM_STEP = Math.SQRT2;

async function start(): Promise<void> {
  const canvas = element<HTMLCanvasElement>('canvas');
  const settings = loadSettings();
  showTheme(settings.theme);
  const renderer = await Renderer.create(canvas, ({ filter: id, params: saved }) => {
    const found = registry.filter(id);
    if (!found?.filter.colorOnly) return undefined;
    const params = found.filter.params ?? {};
    return { program: found.program, params: paramNumbers(params, paramValues(params, saved)) };
  });
  // 自分からは破棄しないので、理由によらず異常。GPU プロセスが落ちたときも 'destroyed' で届く
  void renderer.device.lost.then((info) => {
    autosave.stop();
    showError(`GPU との接続が切れました。再読み込みすると、自動保存した所から続けられます。(${info.message})`);
  });
  renderer.device.addEventListener('uncapturederror', (e) => {
    console.error(e.error);
    showError(`描画エラー: ${e.error.message}`);
  });

  renderer.outside = outsideGray();
  const stats = new Stats(element('stats'));
  const view = new View();
  let picture: Picture = new PaintDocument(renderer, settings.paperWidth, settings.paperHeight);
  /** 上書き保存の相手。まだ保存していなければ null */
  let file: DiskFile | null = null;
  /** 窓に伝えてある、保存していない変更の有無 */
  let toldModified = false;
  let fileBusy = false;
  let frame = 0;
  /** view が合わせてある、紙の左上 */
  let origin: Point = picture.origin;

  const encoder = new Encoder();
  const autosave = new Autosave({
    renderer,
    encoder,
    document: () => picture,
    file: () => ({ name: fileName(), handle: file }),
    isBusy: (late) => filterPanel.open || selectionPanel.open || moveTool.busy || (!late && (working() || fileBusy)),
    saved: (at) => {
      element('autosave-state').textContent = `${at.toLocaleTimeString('ja', { timeStyle: 'short' })} に自動保存しました`;
    },
    failed: (error) => notify(`自動保存できません。こまめに保存してください: ${messageOf(error)}`, true),
  });

  const requestFrame = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      brushTool.flush();
      selectPen.flush();
      moveTool.flush();
      warpTool.flush();
      if (toolPanel.tool !== 'warp') warpTool.release();
      filterPanel.flush();
      selectionPanel.flush();
      resizePanel.render();
      renderer.present(picture.structure, view);
      moveTool.render(toolPanel.tool === 'move' && !resizePanel.open);
      brushTool.presented();
      if (toolPanel.tool === 'brush') brushTool.prepare();
    });
  };

  const fileName = () => file?.name ?? '名称未設定.ora';

  /** 絵や履歴が変わった後に、パネルと画面を合わせる */
  const refresh = () => {
    if (picture.origin !== origin) {
      // 紙の大きさが変わった(元に戻したときも含む)。絵は画面の同じ所に見せ続ける
      view.shiftOrigin({ x: picture.origin.x - origin.x, y: picture.origin.y - origin.y });
      origin = picture.origin;
      ui.setView(view);
    }
    ui.setState({
      canUndo: picture.canUndo,
      canRedo: picture.canRedo,
      canRedraw: picture.lastSource !== null,
      selected: picture.structure.selection !== null && !selectionPanel.open, // 調整している間は使えない
    });
    brushPanel.render();
    layerPanel.render();
    adjustPanel.render();
    document.title = `${picture.modified ? '● ' : ''}${fileName()} - ccpaint`;
    element('paper-size').textContent = `${picture.width} × ${picture.height}`;
    if (!picture.modified) element('autosave-state').textContent = '';
    autosave.changed();
    if (isApp && picture.modified !== toldModified) {
      toldModified = picture.modified;
      void setModified(toldModified);
    }
    requestFrame();
  };

  // --- 表示 ---

  const viewChanged = () => {
    ui.setView(view);
    updateCursor();
    requestFrame();
  };

  /** パネルに隠れていない範囲 */
  const visibleArea = () => {
    const { left, right } = ui.freeArea;
    return {
      x: Math.round(left * devicePixelRatio),
      y: 0,
      width: Math.max(1, Math.round((right - left) * devicePixelRatio)),
      height: canvas.height,
    };
  };

  const center = (): Point => {
    const area = visibleArea();
    return { x: area.x + area.width / 2, y: area.y + area.height / 2 };
  };

  const fit = () => {
    view.fit(picture.width, picture.height, visibleArea());
    viewChanged();
  };

  const transform = (zoom: number, turn: number) => () => {
    if (working()) return;
    view.transformAt(center(), view.zoom * zoom, view.angle + turn);
    viewChanged();
  };

  // --- ファイル ---

  const replacePicture = (next: () => Picture) => {
    picture.destroy();
    picture = next();
    origin = picture.origin;
    view.flip = false;
    fit();
    refresh();
  };

  const mayDiscard = async () => !picture.modified || ask('保存していない変更があります。破棄しますか?', '破棄する');

  /** 時間のかかるファイル操作を 1 つずつ行い、失敗を知らせる */
  const fileTask = (name: string, task: () => Promise<void>) => async () => {
    if (working() || fileBusy || filtering()) return;
    fileBusy = true;
    try {
      await task();
    } catch (error) {
      console.error(error);
      notify(`${name}に失敗しました: ${messageOf(error)}`, true);
    } finally {
      fileBusy = false;
      refresh();
    }
  };

  const saveTo = async (handle: DiskFile) => {
    notify('保存しています…');
    // 書き出している間も描けるよう、この時点の状態を写し取る
    const { position, structure, width, height } = picture;
    const target = picture;
    const [whole, ...images] = await Promise.all([
      renderer.readPicture(structure).then((pixels) => encoder.run('picture', pixels, structure.paper)),
      ...[...surfacesOf(structure.layers)].map(async (surface) =>
        [surface, await encoder.run('layer', await renderer.readSurface(surface))] as const),
    ]);
    await write(handle, await writeOra(structure, { width, height }, new Map(images), whole));
    if (picture === target) {
      picture.markSaved(position);
      file = handle;
    }
    notify(`${handle.name} に保存しました`);
  };

  const save = (as: boolean) => fileTask('保存', async () => {
    const handle = (!as && file) || await pickSave('ora', fileName(), file);
    if (handle) await saveTo(handle);
  });

  /** 読み込んでいる間に描き始めた線があれば、描き終わるのを待つ */
  const untilIdle = async () => {
    while (working()) await new Promise(requestAnimationFrame);
  };

  /** handle は上書き保存の相手 */
  const load = async (data: Blob, handle: DiskFile | null, backup?: Backup) => {
    const loaded = await readOra(new Uint8Array(await data.arrayBuffer()));
    if (Math.max(loaded.width, loaded.height) > renderer.maxSize) {
      throw new Error(`この GPU で扱えるのは ${renderer.maxSize}px までです`);
    }
    await untilIdle();
    file = handle;
    replacePicture(() => {
      const next: Picture = new PaintDocument(renderer, loaded.width, loaded.height, loaded.build);
      if (backup) {
        next.markSaved({}); // どこまで戻しても、ファイルに保存した状態にはならない
        autosave.adopt(backup.id, next);
      }
      return next;
    });
    if (loaded.warnings.length > 0) {
      file = null; // 上書きして元の情報を失わないようにする
      notify(`再現できない部分があります: ${loaded.warnings.join('、')}`, true);
    }
  };

  const open = fileTask('読み込み', async () => {
    if (!await mayDiscard()) return;
    const handle = await pickOpen('ora');
    if (handle) await load(await read(handle), handle);
  });

  const restore = (backup: Backup) => fileTask('復元', async () => {
    await load(backup.ora, backup.handle, backup);
    notify('復元しました。続けて使うには、ファイルに保存してください');
  })();

  const exportPng = fileTask('書き出し', async () => {
    const handle = await pickSave('png', fileName().replace(/\.ora$/i, '.png'), file);
    if (!handle) return;
    const { structure } = picture;
    const { data } = await encoder.run('flat', await renderer.readPicture(structure), structure.paper);
    await write(handle, data);
    notify(`${handle.name} に書き出しました`);
  });

  /** 画像を 1 枚ずつ、紙の中央に置いたレイヤーにする */
  const addImages = async (files: readonly File[], name?: string) => {
    let shrunk = false;
    for (const image of files) {
      const { bitmap, shrunk: small } = await readImage(image, picture.width, picture.height);
      await untilIdle();
      const surface = renderer.createSurface();
      const middle = (paper: number, size: number) => Math.round((paper - size) / 2);
      renderer.writeImage(surface, bitmap, middle(picture.width, bitmap.width), middle(picture.height, bitmap.height));
      bitmap.close();
      layerPanel.addImage(surface, name ?? image.name.replace(/\.[^.]+$/, ''));
      shrunk ||= small;
    }
    if (files.length === 0) return;
    toolPanel.use('move'); // 続けて、大きさと位置を決められるようにする
    notify(shrunk ? '紙に収まるように縮めて読み込みました' : 'レイヤーに読み込みました');
  };
  const importImages = (pick: () => Promise<readonly File[]> | readonly File[], name?: string) =>
    fileTask('画像の読み込み', async () => addImages(await pick(), name))();

  /** 絵の画面を開いていて、受け取ったファイルを読み込めるか */
  const accepting = () => ready && !document.querySelector('dialog[open]');

  window.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (!accepting() || (files.length === 0 && e.target instanceof HTMLInputElement)) return;
    e.preventDefault();
    if (files.length === 0) notify('クリップボードに画像がありません');
    else if (referencePanel.hovered) referencePanel.receive(files);
    else void importImages(() => files, files[0].name === 'image.png' ? '貼り付けた画像' : undefined);
  });

  // 受け取らないときも止める。ブラウザに任せると、描いている絵の代わりにそのファイルが開いてしまう
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!accepting() || files.length === 0) return;
    if (referencePanel.accepts(e.target)) {
      referencePanel.receive(files);
      return;
    }
    const index = files.findIndex(({ name }) => /\.ora$/i.test(name));
    if (index < 0) {
      void importImages(() => files);
      return;
    }
    const items = [...e.dataTransfer!.items].filter(({ kind }) => kind === 'file');
    const handle = items[index].getAsFileSystemHandle(); // この場で頼まないと受け取れない
    void fileTask('読み込み', async () => {
      if (await mayDiscard()) await load(files[index], await handle as FileSystemFileHandle | null);
    })();
  });

  const dialog = element<HTMLDialogElement>('new-dialog');
  const widthInput = element<HTMLInputElement>('new-width');
  const heightInput = element<HTMLInputElement>('new-height');
  const preset = element<HTMLSelectElement>('new-preset');
  widthInput.max = heightInput.max = String(renderer.maxSize);
  preset.addEventListener('change', () => {
    if (!preset.value) return;
    const [width, height] = preset.value.split('x');
    widthInput.value = width;
    heightInput.value = height;
  });
  element('new-cancel').addEventListener('click', () => dialog.close());
  element<HTMLFormElement>('new-form').addEventListener('submit', () => {
    settings.paperWidth = widthInput.valueAsNumber;
    settings.paperHeight = heightInput.valueAsNumber;
    saveSettings(settings);
    file = null;
    replacePicture(() => new PaintDocument(renderer, settings.paperWidth, settings.paperHeight));
  });
  const create = async () => {
    if (working() || fileBusy || filtering() || !await mayDiscard()) return;
    widthInput.value = String(settings.paperWidth);
    heightInput.value = String(settings.paperHeight);
    preset.selectedIndex = 0;
    dialog.showModal();
  };

  let leaving = false;
  window.addEventListener('beforeunload', (e) => {
    if (picture.modified && !leaving) e.preventDefault();
  });

  const exportSettings = fileTask('設定の書き出し', async () => {
    const handle = await pickSave('json', 'ccpaint設定.json');
    if (!handle) return;
    await write(handle, new Blob([JSON.stringify(settings, null, 2)]));
    notify(`${handle.name} に設定を書き出しました`);
  });

  const importSettings = fileTask('設定の読み込み', async () => {
    if (picture.modified) throw new Error('先に絵を保存してください。読み込むと、新しい絵から始まります');
    const handle = await pickOpen('json');
    if (!handle) return;
    replaceSettings(await (await read(handle)).text());
    leaving = true;
    location.reload();
  });

  /** ダブルクリックなどで渡されたファイルを開く */
  const openGiven = async () => {
    const given = await takeOpened();
    if (!given) return;
    while (working() || fileBusy) await new Promise(requestAnimationFrame);
    if (!accepting()) {
      notify(`開いている画面を閉じてから、もう一度 ${given.name} を開いてください`, true);
      return;
    }
    await fileTask('読み込み', async () => {
      if (await mayDiscard()) await load(await read(given), given);
    })();
  };

  /** 窓を閉じようとしたときに、保存していない変更をどうするか尋ねる */
  const closing = () => {
    const closeDialog = element<HTMLDialogElement>('close-dialog');
    if (closeDialog.open) return;
    closeDialog.returnValue = '';
    closeDialog.onclose = async () => {
      if (closeDialog.returnValue === 'save') {
        await save(false)();
        if (picture.modified) return; // 取り消したか、失敗した
        await autosave.finish(); // 控えが残ると、次に開いたときに復元を勧めてしまう
      } else if (closeDialog.returnValue === 'discard') {
        await autosave.discard().catch(console.error);
      } else return;
      await closeWindow();
    };
    closeDialog.showModal();
  };

  // --- 操作の受け付け ---

  // 描いている途中の履歴操作は、線と履歴の対応が崩れるので受け付けない
  const whenIdle = (action: () => void) => () => {
    if (working() || filtering()) return;
    action();
    refresh();
  };

  const undo = whenIdle(() => picture.undo());
  const redo = whenIdle(() => picture.redo());

  const select = (change: () => Picture['structure']['selection']) => whenIdle(() => {
    const { structure } = picture;
    const selection = change();
    if (selection !== structure.selection) picture.apply({ ...structure, selection });
  });

  /** 選択範囲の中を塗る。color が null なら消す */
  const fillSelected = (color: () => Color | null) => whenIdle(() => {
    const painted = color();
    if (!picture.structure.selection || !mayPaint(painted === null)) return;
    const { surface, alphaLocked } = picture.target!;
    picture.painted(surface, renderer.fillSelected(surface, painted, alphaLocked), null);
    if (painted) colorPanel.used(settings.color);
  });

  const toggleFullscreen = bindFullscreen(element('fullscreen'), (error) => notify(`全画面にできませんでした: ${messageOf(error)}`, true));
  const ui = new Ui(
    settings,
    {
      undo,
      redo,
      redraw: whenIdle(() => brushTool.redraw()),
      groupLayer: () => element('layerGroup').click(),
      create: () => void create(),
      open,
      save: save(false),
      saveAs: save(true),
      exportPng,
      exportSettings,
      importSettings,
      importImage: () => void importImages(pickImages),
      zoomIn: transform(ZOOM_STEP, 0),
      zoomOut: transform(1 / ZOOM_STEP, 0),
      rotateLeft: transform(1, -ROTATE_STEP),
      rotateRight: transform(1, ROTATE_STEP),
      actualSize: () => {
        if (working()) return;
        view.transformAt(center(), 1, view.angle);
        viewChanged();
      },
      fit: () => {
        if (!working()) fit();
      },
      flip: () => {
        if (working()) return;
        view.flipAt(center());
        viewChanged();
      },
      fullscreen: () => {
        if (!working()) toggleFullscreen();
      },
      useInk: () => brushPanel.useKind('ink'),
      useEraser: () => brushPanel.useKind('eraser'),
      useTool: (tool) => toolPanel.use(tool),
      togglePick: () => setPicking(!picking),
      toggleReference: () => referencePanel.toggle(),
      stepSize: (direction) => (toolPanel.tool === 'warp' ? toolPanel.stepWarp(direction) : brushPanel.stepSize(direction)),
      shiftPicture: (dx) => {
        view.pan(Math.round(dx * devicePixelRatio), 0);
        viewChanged();
        referencePanel.sync();
      },
      themeChanged: () => {
        showTheme(settings.theme);
        renderer.outside = outsideGray();
        brushPanel.render();
        requestFrame();
      },
      selectAll: select(() => selectAll(picture.width, picture.height)),
      deselect: select(() => null),
      // 何も選んでいないときは紙全体に描けるので、反転しても選ぶ所がない
      invertSelection: select(() => picture.structure.selection && invert(picture.structure.selection)),
      fillSelection: fillSelected(() => parseColor(settings.color)),
      clearSelection: fillSelected(() => null),
    },
    () => saveSettings(settings),
  );

  const registry = new ExtensionRegistry(
    {
      brush: (brush) => compileBrush(renderer.device, renderer.paperUniform, brush),
      filter: (filter) => compileFilter(renderer.device, filter),
    },
    () => {
      brushPanel.render();
      filterPanel.render();
      layerPanel.render();
      adjustPanel.render();
      renderer.invalidate(); // 調整レイヤーの効き目が変わったかもしれない
      requestFrame();
      showExtensionErrors(registry.errors);
      updateCursor();
    },
    isApp ? {
      list: () => listExtensions(settings.extensionFolder),
      read: (name) => readExtension(settings.extensionFolder, name),
    } : null,
  );

  const colorPanel = new ColorPanel(settings, () => saveSettings(settings));

  const referencePanel = new ReferencePanel({
    settings,
    save: () => saveSettings(settings),
    freeArea: () => ui.freeArea,
    pick: pickImages,
    picks: (alt) => picking || alt,
    picked: (color) => {
      colorPanel.set(color);
      setPicking(false);
    },
    notify,
  });

  const toolPanel = new ToolPanel(settings, () => {
    setPicking(false);
    saveSettings(settings);
    brushPanel.render();
    updateCursor();
    requestFrame();
  });

  const brushPanel = new BrushPanel(
    renderer.device,
    settings,
    registry,
    () => toolPanel.tool === 'brush',
    () => toolPanel.tool === 'selectPen',
    () => toolPanel.use('brush'),
    () => {
      saveSettings(settings);
      updateCursor();
      requestFrame();
    },
  );

  const filterPanel = new FilterPanel({
    renderer,
    registry,
    document: () => picture,
    isBusy: () => working() || fileBusy || filtering(),
    changed: refresh,
    requestFrame,
    notify,
  });

  const resizePanel = new ResizePanel({
    view,
    document: () => picture,
    renderer,
    showAll(panel) {
      const { left, right } = ui.freeArea;
      const [from, to] = settings.mirrored ? [panel.right, right] : [left, panel.left];
      const [x, width] = [from * devicePixelRatio, Math.max(1, (to - from) * devicePixelRatio)];
      const { y, height } = visibleArea();
      const [mx, my] = [width * 0.1, height * 0.1];
      view.fit(picture.width, picture.height, { x: x + mx, y: y + my, width: width - mx * 2, height: height - my * 2 });
      viewChanged();
    },
    isBusy: () => working() || fileBusy || filtering(),
    changed() {
      refresh();
      viewChanged();
    },
    requestFrame,
    notify,
  });

  const selectionPanel = new SelectionPanel({
    renderer,
    document: () => picture,
    isBusy: () => working() || fileBusy || filtering(),
    changed: refresh,
    requestFrame,
  });

  /** フィルタやキャンバスサイズなどを決めている間は、絵を変える操作を断る */
  const filtering = () => {
    if (filterPanel.open) notify('先にフィルタを適用するか、やめてください');
    if (resizePanel.open) notify('先にキャンバスサイズを決めるか、やめてください');
    if (selectionPanel.open) notify('先に選択範囲の調整を適用するか、やめてください');
    return filterPanel.open || resizePanel.open || selectionPanel.open;
  };

  const adjustPanel = new AdjustPanel({
    registry,
    document: () => picture,
    isBusy: () => working() || fileBusy,
    changed: refresh,
  });

  const layerPanel = new LayerPanel({
    renderer,
    registry,
    document: () => picture,
    isBusy: () => working() || filtering(),
    isWorking: () => working(),
    changed: refresh,
    notify,
  });

  // --- 道具 ---

  const host: ToolHost = {
    renderer,
    view,
    document: () => picture,
    changed: refresh,
    requestFrame,
    notify,
    waiting(on) {
      canvas.ariaBusy = String(on);
      updateCursor();
    },
  };
  const selecting: SelectHost = { ...host, selectMode: (info) => toolPanel.selectMode(info) };
  const region: RegionHost = {
    ...selecting,
    values: () => toolPanel.region,
    color: () => settings.color,
  };
  const brushTool = new BrushTool({
    ...host,
    registry,
    settings,
    stats,
    choose: (eraserEnd) => (eraserEnd && registry.brush(settings.eraser)) || brushPanel.drawing,
  });
  const selectPen = new SelectPen({ ...selecting, registry, settings, choose: () => brushPanel.current });
  const moveTool = new MoveTool(host);
  const warpTool = new WarpTool({ ...host, values: () => toolPanel.warp });
  const tools: Record<ToolName, Tool> = {
    brush: brushTool,
    fill: new RegionTool(region, 'fill'),
    wand: new RegionTool(region, 'select'),
    lasso: new SelectTool(selecting, 'lasso'),
    rect: new SelectTool(selecting, 'rect'),
    selectPen,
    move: moveTool,
    warp: warpTool,
    pick: new PickTool({ ...host, picked: (color) => colorPanel.set(color) }),
  };

  /** 描いている途中など、絵や表示を変えてはいけない間 */
  const working = () => resizePanel.busy || Object.values(tools).some((tool) => tool.busy);

  /** 断る理由があれば知らせる */
  const allow = (refused: string | null | false) => {
    if (refused) notify(refused);
    return !refused;
  };
  const hidden = () => {
    const path = pathTo(picture.structure.layers, picture.structure.active);
    return path.every((n) => n.visible) ? null
      : path.at(-1)!.visible ? '非表示のグループの中には描けません' : '非表示のレイヤーには描けません';
  };

  /** whole なら、グループの中のものも調べる */
  const locked = (whole = false) => {
    const { layers, active } = picture.structure;
    return isLocked(layers, active, whole) ? 'ロックしたレイヤーは変えられません' : null;
  };

  /** 選んでいるレイヤーに描けるか */
  const mayPaint = (erases = false) => {
    const { active, target } = picture;
    return allow(hidden() ?? locked() ?? (
      target ? erases && target.alphaLocked && '透明部分を保護しているので消せません'
      : active.kind === 'group' ? 'グループには描けません。中のレイヤーを選んでください'
      : '調整レイヤーには描けません。効かせる場所は、マスクを作って描きます'
    ));
  };
  /** 動かしたり、ゆがめたりできるか */
  const mayMove = () => {
    const { active, structure: { editMask, selection } } = picture;
    return allow(hidden() ?? locked(!editMask) ?? (movable(active, editMask, selection).layers.length === 0 && '動かせるものがありません'));
  };

  const flip = (x: number, y: number) => whenIdle(() => {
    if (mayMove()) moveTool.flip(x, y);
  });
  element('flipSideways').addEventListener('click', flip(-1, 1));
  element('flipUpright').addEventListener('click', flip(1, -1));

  /** 次に押した所の色を拾う */
  let picking = false;
  let altHeld = false;
  const setPicking = (on: boolean) => {
    picking = on;
    element('pick').setAttribute('aria-pressed', String(on));
    showPicking();
    updateCursor();
  };
  // 選択の道具では、Alt は範囲を削るのに使う
  const showPicking = () => (element('reference-canvas').style.cursor = picking || altHeld ? PICK_CURSOR : 'grab');
  const picksWith = (alt: boolean) => picking || (alt && ['brush', 'fill'].includes(toolPanel.tool));
  const watchAlt = (held: boolean) => {
    if (held === altHeld) return;
    altHeld = held;
    showPicking();
    updateCursor();
  };
  window.addEventListener('keydown', (e) => watchAlt(e.altKey));
  window.addEventListener('keyup', (e) => watchAlt(e.altKey));
  window.addEventListener('blur', () => watchAlt(false));

  let navigationCursor: string | null = null;
  /** つまみに乗っているかを調べたり、大きな輪を出したりするための位置 */
  let pointer: Point = { x: 0, y: 0 };
  let over = false;
  const ring = element('ring');
  canvas.addEventListener('pointerleave', () => {
    over = false;
    ring.hidden = true;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch' || (!['move', 'warp'].includes(toolPanel.tool) && !resizePanel.open)) return;
    over = true;
    pointer = { x: e.clientX * devicePixelRatio, y: e.clientY * devicePixelRatio };
    updateCursor();
  });
  let ready = false;
  const updateCursor = () => {
    if (!ready) {
      canvas.style.cursor = 'wait';
      return;
    }
    const { tool } = toolPanel;
    const size = tool === 'warp' ? toolPanel.warp.size : brushPanel.currentSettings?.size ?? 1;
    const diameter = (size * view.zoom) / devicePixelRatio;
    ring.hidden = tool !== 'warp' || !over || diameter <= MOST_CURSOR || navigationCursor !== null || picking || resizePanel.open;
    if (!ring.hidden) {
      ring.style.width = ring.style.height = `${diameter}px`;
      ring.style.translate = `${pointer.x / devicePixelRatio - diameter / 2}px ${pointer.y / devicePixelRatio - diameter / 2}px`;
    }
    canvas.style.cursor = navigationCursor ?? (tools.fill.busy || tools.wand.busy ? 'progress'
      : resizePanel.open ? resizePanel.cursorAt(pointer)
      : picksWith(altHeld) ? PICK_CURSOR
      : tool === 'move' ? moveTool.cursorAt(pointer)
      : ['brush', 'selectPen', 'warp'].includes(tool) ? brushCursor(diameter)
      : 'crosshair');
  };

  new Navigation(
    { canvas, view, isBusy: working, changed: viewChanged, taps: { 2: undo, 3: redo } },
    (cursor) => {
      navigationCursor = cursor;
      updateCursor();
    },
  );

  /** 押している間の操作を受け持つ道具 */
  let current: Tool | null = null;
  /** 今の操作で塗っている色 */
  let painting: string | null = null;
  listenPointer(canvas, {
    begin(sample, info) {
      // メニューの外を押したのは、閉じるため
      if (!ready || document.querySelector('#menu:popover-open, #settings-menu:popover-open')) return;
      if (resizePanel.open) {
        current = resizePanel;
        resizePanel.begin(sample);
        return;
      }
      if (filtering()) return;
      // 選択ペンでは、ペンの消しゴム側は選択範囲を削る
      const name = info.eraserEnd && toolPanel.tool !== 'selectPen' ? 'brush' : picksWith(info.alt) ? 'pick' : toolPanel.tool;
      // 素早く続けて描いた線を取りこぼさないよう、同じ道具で描き続けるなら前の線の処理を待たない
      const next = name === 'brush' || name === 'selectPen' ? tools[name] : null;
      if (Object.values(tools).some((tool) => tool.busy && tool !== next)) return;
      const erases = name === 'brush' && (info.eraserEnd || Boolean(brushPanel.drawing?.brush.erase));
      if (['brush', 'fill'].includes(name) && !mayPaint(erases)) return;
      if ((name === 'move' || name === 'warp') && !mayMove()) return;
      current = tools[name];
      painting = name === 'fill' || (name === 'brush' && !erases) ? settings.color : null;
      current.begin(sample, info);
    },
    move: (samples, info) => current?.move(samples, info),
    end() {
      current?.end();
      if (current === tools.pick) setPicking(false);
      if (painting) colorPanel.used(painting);
      current = null;
      painting = null;
    },
    mouseSpeed: () => settings.mouseSpeed / 100,
    toPaper: (p) => view.toPaper(p),
    toPaperDirection: (v) => view.toPaperDirection(v),
  });

  let sized = false;
  new ResizeObserver(([entry]) => {
    // 画面の拡大率が端数でもにじまないよう、実ピクセル数に合わせる
    const box = entry.devicePixelContentBoxSize[0];
    const width = Math.max(1, box.inlineSize);
    const height = Math.max(1, box.blockSize);
    // ウィンドウの大きさが変わっても、中央に映っていた所を中央に保つ
    if (sized) view.pan((width - canvas.width) / 2, (height - canvas.height) / 2);
    canvas.width = width;
    canvas.height = height;
    if (sized) viewChanged();
    else fit();
    sized = true;
  }).observe(canvas, { box: 'device-pixel-content-box' });

  refresh();
  // 保存していた設定のブラシが揃ってから描き始められるようにする
  const [backups] = await Promise.all([
    leftBackups().catch((error: unknown) => {
      console.error(error);
      return [];
    }),
    registry.start(),
  ]);
  // 画面の大きさに合わせた紙を描いてから、パネルの中身と一緒に見せる
  await nextFrame();
  await nextFrame();
  document.documentElement.classList.remove('loading');
  ready = true;
  updateCursor();
  if (isApp) {
    silenceBrowser();
    bindAppMenu(settings, () => saveSettings(settings), (error) => notify(messageOf(error), true));
    await Promise.all([onOpened(() => void openGiven()), onClosing(closing)]);
    await openGiven();
  }
  if (backups.length > 0) showRecovery(backups, restore, (error) => notify(`捨てられませんでした: ${messageOf(error)}`, true));
}

const nextFrame = () => new Promise(requestAnimationFrame);

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const PICK_CURSOR = (() => {
  const path = (color: string, width: number) => '<path d="m3 21 1-4 8-8 3 3-8 8zM11 8l5 5M13 9l3-4c2-2 5 1 3 3l-4 3" '
    + `fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24">${path('white', 4)}${path('#1a1a1a', 1.6)}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 3 21, crosshair`;
})();

/** カーソルの絵にできる輪の大きさ(CSS ピクセル) */
const MOST_CURSOR = 120;

/** OS が描くカーソルに輪を使う。画面更新を待たずに動くので、線の遅れを見比べる基準にもなる */
function brushCursor(diameter: number): string {
  if (diameter > MOST_CURSOR) return 'crosshair';
  const r = Math.max(1.5, diameter / 2);
  const size = Math.ceil(r * 2 + 4);
  const c = size / 2;
  const ring = (radius: number, color: string) =>
    `<circle cx="${c}" cy="${c}" r="${radius}" fill="none" stroke="${color}"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">`
    + `${ring(r + 0.5, 'white')}${ring(r, '#333')}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${Math.floor(c)} ${Math.floor(c)}, crosshair`;
}

/** 直すまで残る、拡張の間違いの一覧 */
function showExtensionErrors(errors: [file: string, message: string][]): void {
  const box = element('extension-errors');
  box.hidden = errors.length === 0;
  box.replaceChildren(...errors.map(([file, message]) => {
    const item = document.createElement('div');
    const name = document.createElement('b');
    name.textContent = `extensions/${file}`;
    item.append(name, `\n${message}`);
    return item;
  }));
}

let notifyTimer = 0;

/** しばらくすると消える通知 */
function notify(message: string, important = false): void {
  const box = element('notice');
  box.textContent = message;
  box.hidden = false;
  clearTimeout(notifyTimer);
  notifyTimer = window.setTimeout(() => (box.hidden = true), important ? 10000 : 2500);
}

/** 続行できない異常。消えずに残る */
function showError(message: string): void {
  const box = element('error');
  box.textContent = message;
  box.hidden = false;
}

start().catch((error: unknown) => {
  console.error(error);
  showError(error instanceof Error ? error.message : String(error));
});

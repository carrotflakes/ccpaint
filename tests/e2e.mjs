// 実際のブラウザで線を描き、画面のピクセルで確かめる。GPU がなくてもソフトウェア描画で動く。
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
await server.listen();
const url = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch({
  channel: 'chromium',
  // 画面合成も Vulkan に揃えないと、数フレームで GPU プロセスが落ちる
  args: [
    '--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader',
    '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=vulkan',
  ],
});

const LEFT = 64; // 両側のパネルの幅。その間が紙(800×700)とぴったり重なる
const RIGHT = 264;
const WIDTH = 800;

async function open(settings = {}, address = url, shared = null) {
  const context = shared ?? await browser.newContext({ viewport: { width: WIDTH + LEFT + RIGHT, height: 700 } });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => {
    // テストが見本の画素を何度も調べることへの助言は、アプリの問題ではない
    if (['error', 'warning'].includes(m.type()) && !m.text().includes('willReadFrequently')) problems.push(m.text());
  });
  await page.addInitScript((s) => {
    if (!localStorage.getItem('ccpaint.settings')) localStorage.setItem('ccpaint.settings', JSON.stringify(s));
  }, { paperWidth: WIDTH, paperHeight: 700, ...settings });
  await page.goto(address);
  await page.waitForFunction(() => !['', 'wait'].includes(document.getElementById('canvas').style.cursor));
  await page.keyboard.press('1');
  const cdp = await context.newCDPSession(page);
  const frames = () => page.evaluate(() => new Promise((r) =>
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 60)))));
  const settle = async () => {
    await frames();
    // 塗りつぶしや、下の色を拾うブラシが、GPU からの読み出しを待っていることがある
    if (await page.evaluate(() => document.getElementById('canvas').ariaBusy !== 'true')) return;
    await page.waitForFunction(() => document.getElementById('canvas').ariaBusy !== 'true');
    await frames();
  };

  const mouse = (type, x, y, extra = {}) => cdp.send('Input.dispatchMouseEvent', {
    type, x: x + LEFT, y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse', ...extra,
  });

  return {
    context,
    page,
    cdp,
    problems,
    settle,
    async press(...keys) {
      for (const key of keys) await page.keyboard.press(key);
      await settle();
    },
    async click(...ids) {
      for (const id of ids) await page.click(`#${id}`);
      await settle();
    },
    async drag([x0, y0], [x1, y1], modifiers = 0) {
      await mouse('mousePressed', x0, y0, { modifiers });
      await mouse('mouseMoved', (x0 + x1) / 2, (y0 + y1) / 2, { modifiers });
      await mouse('mouseMoved', x1, y1, { modifiers });
      await mouse('mouseReleased', x1, y1, { buttons: 0, modifiers });
      await settle();
    },
    /** メニューの中のボタンを押す */
    async menu(selector) {
      await page.click('[popovertarget=menu]');
      await page.click(`#menu ${selector}`);
      await settle();
    },
    /** メニューから設定を開く */
    async settings() {
      await page.click('[popovertarget=menu]');
      await page.click('#menu [popovertarget=settings-menu]');
    },
    /** レイヤーの「そのほかの操作」の中のボタンを押す */
    async layerMenu(selector) {
      await page.click('#layer-more');
      await page.click(`#layer-menu ${selector}`);
      await settle();
    },
    /** 名前でレイヤーを選ぶ */
    async select(name) {
      await page.locator('#layers .name', { hasText: new RegExp(`^${name}$`) }).click();
      await settle();
    },
    /** レイヤーの行を、別の行の上から at(0〜1)の高さへ動かす */
    async dragRow(from, to, at) {
      const row = (name) => page.locator('#layers li', { has: page.locator('.name', { hasText: new RegExp(`^${name}$`) }) });
      const start = await row(from).locator('.name').boundingBox();
      const end = await row(to).boundingBox();
      await page.mouse.move(start.x + 5, start.y + 5);
      await page.mouse.down();
      await page.mouse.move(start.x + 5, end.y + end.height * at, { steps: 4 });
      await page.mouse.up();
      await settle();
    },
    depth: (name) => page.locator('#layers li', { hasText: name }).last()
      .evaluate((row) => row.style.getPropertyValue('--depth')),
    /** 小窓を開いて色を作る */
    async color(hex) {
      await page.click('#color-current');
      await page.fill('#color', hex);
      await page.keyboard.press('Enter');
      await page.keyboard.press('Escape');
      await settle();
    },
    /** 拡張の設定項目を動かし、手を離したところまで再現する */
    async param(box, key, value) {
      await page.$eval(`#${box} [data-param=${key}]`, (input, v) => {
        input.value = v;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }, String(value));
      await settle();
    },
    /** ブラシの一覧を開いて選ぶ */
    async brush(id) {
      await page.click('#brush-current');
      await page.click(`#brushes [data-brush="${id}"]`);
      await settle();
    },
    filter(id) {
      return this.menu(`[data-filter=${id}]`);
    },
    layerNames: () => page.locator('#layers .name').allTextContents(),
    /** 値を入れ、スライダーを離したところまで再現する */
    slide: (id, value) => page.evaluate(([i, v]) => {
      const input = document.getElementById(i);
      input.value = v;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, [id, String(value)]).then(settle),
    /** points: [x, y, 筆圧]。座標はキャンバス左上から */
    async stroke(points, { pointerType = 'pen', release = true, modifiers = 0, wait = true } = {}) {
      const send = (type, [x, y, force = 0.5, tiltX = 0], buttons) => cdp.send('Input.dispatchMouseEvent', {
        type, x: x + LEFT, y, force, tiltX, buttons, button: type === 'mouseMoved' ? 'none' : 'left',
        clickCount: 1, pointerType, modifiers,
      });
      // 応答は描画 1 フレームごとにしか返らないので、待たずに順番どおり送る
      const sent = [send('mousePressed', points[0], 1)];
      for (const p of points.slice(1)) sent.push(send('mouseMoved', p, 1));
      if (release) sent.push(send('mouseReleased', points.at(-1), 0));
      await Promise.all(sent);
      if (wait) await settle();
    },
    release: (x, y) => cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased', x: x + LEFT, y, buttons: 0, button: 'left', clickCount: 1, pointerType: 'pen',
    }).then(settle),
    /** 画面の [x, y] ごとの色 */
    async colors(points) {
      const png = await page.screenshot({
        clip: { x: LEFT, y: 0, width: 800, height: 700 },
        style: '.message, .float, .bar, .popup, #frame, #ring { visibility: hidden }',
      });
      return page.evaluate(async ([b64, all]) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d', { willReadFrequently: true });
        c.drawImage(bitmap, 0, 0);
        return all.map(([x, y]) => [...c.getImageData(x, y, 1, 1).data.slice(0, 3)]);
      }, [png.toString('base64'), points]);
    },
    touch: (type, points) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: points.map(([x, y], id) => ({ x: x + LEFT, y, id })),
    }),
    /** キャンバス部分の画素。dark(x, y) は 0(白)〜1(黒) */
    async pixels(name) {
      const png = await page.screenshot({
        clip: { x: LEFT, y: 0, width: 800, height: 700 },
        style: '.message, .float, .bar, .popup, #frame, #ring { visibility: hidden }', // 絵の上に重なるものを画素に含めない
      });
      if (shots && name) writeFileSync(`${shots}/${name}.png`, png);
      const data = await page.evaluate(async (b64) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
        c.drawImage(bitmap, 0, 0);
        const rgba = c.getImageData(0, 0, bitmap.width, bitmap.height).data;
        let out = '';
        for (let i = 0; i < rgba.length; i += 4) out += String.fromCharCode(rgba[i]);
        return btoa(out);
      }, png.toString('base64'));
      const gray = Buffer.from(data, 'base64');
      const dark = (x, y) => 1 - gray[y * 800 + x] / 255;
      return {
        gray,
        dark,
        ink: gray.reduce((sum, v) => sum + (255 - v) / 255, 0),
        /** 縦に切ったときのインクの量 = 横線の太さ */
        width: (x, y0, y1) => {
          let sum = 0;
          for (let y = y0; y < y1; y++) sum += dark(x, y);
          return sum;
        },
      };
    },
    async done() {
      assert.deepEqual(problems, []);
      assert.equal(await page.isHidden('#error'), true, 'エラー表示が出ている');
      await context.close();
    },
  };
}

/** ファイル選択の代わりに、ブラウザ内の仮想ファイルを使わせる */
const fakeDisk = (page) => page.evaluate(() => {
  window.showSaveFilePicker = async ({ suggestedName }) =>
    (await navigator.storage.getDirectory()).getFileHandle(suggestedName, { create: true });
  window.showOpenFilePicker = async () =>
    [await (await navigator.storage.getDirectory()).getFileHandle(window.openName)];
});
const readFile = async (page, name) => Buffer.from(await page.evaluate(async (n) => {
  const file = await (await (await navigator.storage.getDirectory()).getFileHandle(n)).getFile();
  const bytes = new Uint8Array(await file.arrayBuffer());
  let out = '';
  for (let i = 0; i < bytes.length; i += 32768) out += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(out);
}, name), 'base64');
const autosaved = async (app) => {
  await app.page.evaluate(() => { document.getElementById('autosave-state').textContent = ''; });
  await app.page.waitForFunction(() => document.getElementById('autosave-state').textContent.includes('自動保存しました'));
};
const same = (a, b, message, tolerance = 0) => {
  const worst = a.gray.reduce((max, v, i) => Math.max(max, Math.abs(v - b.gray[i])), 0);
  assert.ok(worst <= tolerance, `${message}: 最大の差 ${worst}`);
};

const line = (y, pressure, x0 = 100, x1 = 700, count = 60) => Array.from({ length: count + 1 }, (_, i) => {
  const t = i / count;
  return [x0 + (x1 - x0) * t, y, typeof pressure === 'function' ? pressure(t) : pressure];
});
const near = (actual, expected, tolerance, message) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual}(期待値 ${expected}±${tolerance})`);

/** 角を順に通る線。角ごとにペンを離すので、手ぶれ補正で丸くならない */
const polyline = async (app, ...corners) => {
  for (let i = 1; i < corners.length; i++) {
    const [[x0, y0], [x1, y1]] = [corners[i - 1], corners[i]];
    await app.stroke(Array.from({ length: 21 }, (_, k) => [x0 + ((x1 - x0) * k) / 20, y0 + ((y1 - y0) * k) / 20, 1]));
  }
};
/** 太さの変わらない 100px の帯を描く設定 */
const BAND = { penSize: 100, eraserSize: 100, minSize: 100, smoothing: 0 };
/** 上から下までの縦の帯 */
const column = (x) => Array.from({ length: 21 }, (_, i) => [x, 100 + i * 25, 1]);
/** その列で、線がある高さの真ん中 */
const middle = (p, x) => {
  let [sum, all] = [0, 0];
  for (let y = 100; y < 600; y++) { sum += y * p.dark(x, y); all += p.dark(x, y); }
  return sum / all;
};
const SHIFT = 8;
const ALT = 1;

const BLACK = { color: '#000000', smoothing: 30 };

/** 拡張のフォルダだけを差し替えたサーバー。開いている他の画面には影響しない */
async function serveExtensions(name, files) {
  const directory = fileURLToPath(new URL(`./.tmp/${name}`, import.meta.url));
  rmSync(directory, { recursive: true, force: true });
  const save = (file, content) => writeFileSync(`${directory}/${file}`, content);
  for (const kind of ['brushes', 'filters']) mkdirSync(`${directory}/${kind}`, { recursive: true });
  for (const [file, content] of Object.entries(files)) save(file, content);
  process.env.CCPAINT_EXTENSIONS = directory;
  const custom = await createServer({ server: { port: 0, strictPort: false }, logLevel: 'silent' });
  delete process.env.CCPAINT_EXTENSIONS;
  await custom.listen();
  return {
    url: `http://127.0.0.1:${custom.httpServer.address().port}/`,
    save,
    remove: (file) => rmSync(`${directory}/${file}`),
    async close() {
      await custom.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
const brushFile = (name, body, more = '') =>
  `import { defineBrush } from 'ccpaint';\nexport default defineBrush({ name: '${name}', defaults: { size: 20, minSize: 100, smoothing: 0 }, ${more}\n  step({ prev, point, line, stamp }) { ${body} },\n});\n`;

/** Windows アプリの窓(src-tauri/)の代わり。window.fake で、中身と次に選ぶ答えを変えられる */
const fakeWindow = () => {
  const callbacks = new Map();
  const fake = {
    files: {}, extensions: {}, answers: {}, calls: [], listeners: {}, opened: null, modified: false,
    emit: (event) => fake.listeners[event]({ event, payload: null }),
  };
  window.fake = fake;
  const commands = {
    'plugin:event|listen': ({ event, handler }) => { fake.listeners[event] = callbacks.get(handler); },
    read_file: ({ path }) => fake.files[path].slice().buffer,
    write_file: (body, { headers }) => { fake.files[decodeURIComponent(headers.path)] = body.slice(); },
    take_opened: () => { const { opened } = fake; fake.opened = null; return opened; },
    set_modified: ({ modified }) => { fake.modified = modified; },
    list_extensions: () => Object.entries(fake.extensions).map(([file, code]) => ({ file, version: code })),
    read_extension: ({ file }) => fake.extensions[file],
    is_associated: () => false,
  };
  window.__TAURI_INTERNALS__ = {
    transformCallback(callback) {
      callbacks.set(callbacks.size + 1, callback);
      return callbacks.size;
    },
    async invoke(command, args, options) {
      if (command !== 'list_extensions') fake.calls.push([command, args instanceof Uint8Array ? null : args]);
      return command in commands ? commands[command](args, options) : fake.answers[command] ?? null;
    },
  };
};
const openApp = async (settings) => {
  const context = await browser.newContext({ viewport: { width: WIDTH + LEFT + RIGHT, height: 700 } });
  await context.addInitScript(fakeWindow);
  return open(settings, url, context);
};

const tests = {
  async 筆圧で太さが変わる() {
    const app = await open({ ...BLACK, penSize: 20 });
    await app.stroke(line(100, 1));
    await app.stroke(line(200, 0.25));
    await app.stroke(line(300, (t) => Math.sin(t * Math.PI)));
    const p = await app.pixels('pressure');
    near(p.width(400, 80, 120), 20, 0.3, '筆圧 1');
    near(p.width(400, 180, 220), 5, 0.3, '筆圧 0.25');
    near(p.width(400, 270, 330), 20, 0.5, '山なりの中央');
    assert.ok(p.width(110, 270, 330) < 3, '山なりの端は細い');
    await app.done();
  },

  async 確定の前後で見た目が変わらない() {
    const app = await open({ ...BLACK, penSize: 14 });
    const wave = Array.from({ length: 90 }, (_, i) => [80 + i * 7, 350 + Math.sin(i / 8) * 150, 0.6]);
    await app.stroke(wave, { release: false });
    const live = await app.pixels('live');
    await app.release(wave.at(-1)[0], wave.at(-1)[1]);
    const committed = await app.pixels('committed');
    assert.ok(live.ink > 5000);
    const worst = live.gray.reduce((max, v, i) => Math.max(max, Math.abs(v - committed.gray[i])), 0);
    assert.ok(worst <= 1, `最大の差 ${worst}`);
    await app.done();
  },

  async 消しゴムと履歴() {
    const app = await open({ ...BLACK, penSize: 20, eraserSize: 40, minSize: 100 });
    await app.stroke(line(255, 1)); // タイル(256px)の境目をまたぐ
    const drawn = await app.pixels();
    await app.page.keyboard.press('e');
    await app.stroke([[400, 200, 1], [400, 255, 1], [400, 310, 1]]);
    const erased = await app.pixels('erased');
    near(erased.width(400, 230, 280), 0, 0.01, '消した所');
    near(erased.width(300, 230, 280), 20, 0.3, '残した所');

    await app.page.keyboard.press('Control+z');
    await app.settle();
    assert.ok((await app.pixels()).gray.equals(drawn.gray), '元に戻すと消す前と一致する');
    await app.page.keyboard.press('Control+Shift+z');
    await app.settle();
    assert.ok((await app.pixels()).gray.equals(erased.gray), 'やり直すと消した後と一致する');

    await app.layerMenu('#layerClear');
    await app.settle();
    assert.equal((await app.pixels()).ink, 0, '全部消す');
    for (let i = 0; i < 3; i++) await app.page.keyboard.press('Control+z');
    await app.settle();
    assert.equal((await app.pixels()).ink, 0, '最初まで戻す');
    assert.equal(await app.page.isDisabled('#undo'), true);
    for (let i = 0; i < 2; i++) await app.page.keyboard.press('Control+y');
    await app.settle();
    assert.ok((await app.pixels()).gray.equals(erased.gray), '2 回やり直す');
    await app.done();
  },

  async 今の設定で描き直す() {
    const app = await open({ ...BLACK, penSize: 10 });
    await app.stroke(line(100, 1));
    await app.stroke(line(200, 1));
    await app.page.fill('#size', '1000'); // 200px
    await app.page.keyboard.press('[');
    await app.page.keyboard.press('r');
    await app.settle();
    const p = await app.pixels();
    near(p.width(400, 0, 700), 200, 10, '直前の線だけ太くなる');
    await app.page.keyboard.press('Control+z');
    await app.settle();
    near((await app.pixels()).width(400, 0, 700), 10, 0.3, '履歴は 1 段のまま');
    await app.done();
  },

  async マウスでも入り抜きが付く() {
    const app = await open({ ...BLACK, penSize: 16, mouseSpeed: 0, taperIn: 100, taperOut: 200 });
    await app.stroke(line(100, 0.5), { pointerType: 'mouse' });
    const p = await app.pixels('mouse');
    near(p.width(400, 70, 130), 16, 0.3, '中央');
    near(p.width(150, 70, 130), 12, 1, '入り');
    near(p.width(600, 70, 130), 12, 1, '抜き');
    await app.done();
  },

  async 極細の線が途切れない() {
    const app = await open({ ...BLACK, penSize: 1, minSize: 100 });
    const slope = Array.from({ length: 61 }, (_, i) => [100 + i * 10, 100 + i * 3.3, 1]);
    await app.stroke(slope);
    const p = await app.pixels('thin');
    const widths = [];
    for (let x = 110; x < 690; x++) widths.push(p.width(x, 90, 310));
    near(Math.min(...widths), 1.05, 0.25, '最も薄い列');
    near(Math.max(...widths), 1.05, 0.25, '最も濃い列');
    await app.done();
  },

  async 拡大と回転と反転をしても_カーソルの位置に描ける() {
    const app = await open({ ...BLACK, penSize: 10, minSize: 100 });
    await app.press('.', '.', 'h', 'Control+=', 'Control+='); // 30° 回して反転し、2 倍に拡大
    assert.match(await app.page.textContent('#view-state'), /200% \/ -30°/);
    await app.stroke(line(350, 1, 200, 600));
    const turned = await app.pixels('view');
    for (const x of [250, 400, 550]) {
      near(turned.width(x, 300, 400), 20, 0.5, `画面の x=${x} で 2 倍の太さ`);
      near(turned.dark(x, 350), 1, 0.01, 'カーソルを通した所が塗られている');
    }
    await app.press('h', '0', '1');
    const straight = await app.pixels('view-reset');
    // 画面で水平だった線は、紙の上では 30° 傾いた長さ 200 の線になる
    near(straight.ink, 200 * 10 + Math.PI * 25, 25, '面積');
    near(straight.dark(400, 350), 1, 0.01, '紙の中央を通る');
    await app.done();
  },

  async 縮小しても細い線が消えない() {
    const app = await open({ ...BLACK, penSize: 2, minSize: 100, paperWidth: 3200, paperHeight: 2800 });
    await app.press('0');
    for (const y of [101, 202, 303.5, 404.3]) await app.stroke(line(y, 1));
    const p = await app.pixels('small');
    // 全体表示は 0.2375 倍なので、太さ 2px の線は画面で約 0.475px
    for (const y of [101, 202, 303, 404]) near(p.width(400, y - 5, y + 6), 0.475, 0.06, `y=${y}`);
    await app.done();
  },

  async 移動と拡大の操作() {
    const app = await open({ ...BLACK, penSize: 20, minSize: 100 });
    await app.stroke(line(100, 1));
    await app.page.keyboard.down('Space');
    await app.drag([400, 300], [400, 450]);
    await app.page.keyboard.up('Space');
    let p = await app.pixels();
    near(p.width(400, 220, 280), 20, 0.3, 'スペース+ドラッグで 150px 下がる');
    near(p.dark(400, 100), 0.76, 0.01, '元の位置は紙の外になる');

    await app.press('0', '1');
    await app.page.mouse.move(LEFT + 400, 100);
    await app.page.mouse.wheel(0, -100);
    await app.settle();
    p = await app.pixels();
    near(p.width(400, 50, 150), 20 * Math.exp(0.2), 0.5, 'ホイールでカーソルの所を中心に拡大');

    await app.press('0', '1');
    const { touch } = app;
    await touch('touchStart', [[300, 100]]);
    await touch('touchStart', [[300, 100], [500, 100]]);
    await touch('touchMove', [[250, 100], [550, 100]]);
    await touch('touchMove', [[200, 100], [600, 100]]);
    await touch('touchEnd', []);
    await app.settle();
    p = await app.pixels();
    near(p.width(400, 50, 150), 40, 0.5, '2 本指を広げて 2 倍');
    assert.match(await app.page.textContent('#view-state'), /200% \/ 0°/);
    await app.done();
  },

  async レイヤーの操作と履歴() {
    const app = await open({ ...BLACK, penSize: 40, eraserSize: 60, minSize: 100 });
    await app.stroke(line(200, 1)); // レイヤー 1: 横線
    await app.click('layerAdd');
    await app.stroke([[400, 100, 1], [400, 200, 1], [400, 300, 1]]); // レイヤー 2: 縦線
    assert.deepEqual(await app.layerNames(), ['レイヤー 2', 'レイヤー 1']);
    const both = await app.pixels('layers');

    await app.slide('layerOpacity', 50);
    let p = await app.pixels();
    near(p.dark(400, 120), 0.5, 0.01, '上のレイヤーだけ半透明');
    near(p.dark(200, 200), 1, 0.01, '下のレイヤーはそのまま');
    const half = p;

    await app.click('layerMerge');
    assert.deepEqual(await app.layerNames(), ['レイヤー 1']);
    same(await app.pixels(), half, '結合しても見た目は同じ', 1);
    await app.press('Control+z');
    same(await app.pixels(), half, '結合を戻す');
    await app.press('Control+z');
    same(await app.pixels(), both, '不透明度を戻す(スライダー 1 回で履歴 1 段)');

    await app.press('e');
    await app.stroke([[400, 180, 1], [400, 200, 1], [400, 220, 1]]);
    near((await app.pixels()).dark(400, 200), 1, 0.01, '消しゴムは選んだレイヤーだけに効く');
    await app.page.click('#layers li:last-child .eye');
    await app.settle();
    p = await app.pixels();
    assert.equal(p.dark(200, 200), 0, '下のレイヤーを隠す');
    assert.equal(p.dark(400, 200), 0, '上のレイヤーは消えている');
    near(p.dark(400, 120), 1, 0.01, '上のレイヤーの残り');

    await app.press('Control+z', 'Control+z');
    same(await app.pixels(), both, '表示と消しゴムを戻す');

    await app.click('layerCopy', 'layerDelete', 'layerDelete');
    assert.deepEqual(await app.layerNames(), ['レイヤー 1']);
    near((await app.pixels()).dark(400, 120), 0, 0.01, '削除');
    assert.equal(await app.page.isDisabled('#layerDelete'), true, '最後の 1 枚は消せない');
    await app.press('Control+z', 'Control+z', 'Control+z');
    assert.deepEqual(await app.layerNames(), ['レイヤー 2', 'レイヤー 1']);
    same(await app.pixels(), both, '削除と複製を戻す');
    await app.press('Control+z', 'Control+z', 'Control+z');
    assert.equal((await app.pixels()).ink, 0, '最初まで戻す');
    assert.equal(await app.page.isDisabled('#undo'), true);
    await app.press('Control+y', 'Control+y', 'Control+y');
    same(await app.pixels(), both, '全部やり直す');
    await app.done();
  },

  async 二本指でたたくと元に戻り_三本指でやり直す() {
    const app = await open({ ...BLACK, penSize: 20, minSize: 100 });
    const { touch, page } = app;
    for (const y of [100, 200, 300, 400]) await app.stroke(line(y, 1));
    const lines = async () => {
      const p = await app.pixels();
      return [100, 200, 300, 400].filter((y) => p.dark(400, y) > 0.5).length;
    };
    const tap = async (points, moved = points) => {
      // 1 つずつ応答を待つと、混んでいるときに、たたいたとみなす時間を超える
      await Promise.all([
        touch('touchStart', points.slice(0, 1)),
        touch('touchStart', points),
        touch('touchMove', moved),
        touch('touchEnd', []),
      ]);
      await app.settle();
    };
    const two = [[300, 500], [420, 480]];
    // ペンを離してすぐにたたく。400 に重ねて引いた 5 本目だけが戻る
    await Promise.all([app.stroke(line(400, 1), { wait: false }), tap(two)]);
    assert.equal(await lines(), 4);
    assert.equal(await page.isDisabled('#redo'), false, 'ペンを離してすぐに元に戻せる');

    const view = await page.textContent('#view-state');
    await tap(two, [[304, 503], [422, 476]]); // わずかにずれても、たたいたとみなす
    assert.equal(await lines(), 3);
    assert.equal(await page.textContent('#view-state'), view, '表示は動かない');
    await tap(two);
    assert.equal(await lines(), 2, '続けてたたける');

    const three = [...two, [540, 500]];
    await tap(three, [[304, 503], [422, 476], [538, 503]]);
    assert.equal(await lines(), 3, '3 本指でやり直す');
    assert.equal(await page.textContent('#view-state'), view, '3 本指でも表示は動かない');
    await tap(three);
    assert.equal(await lines(), 4, '続けてやり直せる');
    await tap(three); // 400 に重ねて引いた 5 本目
    assert.equal(await page.isDisabled('#redo'), true);
    await tap(three);
    assert.equal(await lines(), 4, 'やり直すものがなければ何もしない');
    for (let i = 0; i < 3; i++) await tap(two);
    assert.equal(await lines(), 2);

    await tap(two.slice(0, 1));
    await tap([...three, [660, 480]]);
    await tap(two, [[300, 540], [420, 520]]);
    await tap(three, [[300, 540], [420, 520], [540, 540]]);
    await app.press('0', '1');
    await touch('touchStart', two);
    await page.waitForTimeout(500);
    await touch('touchEnd', []);
    assert.equal(await lines(), 2, '1 本、4 本、動かしたとき、長く置いたときは何もしない');

    // 処理が遅れて届いても、実際に触れた時刻で判定する
    const late = (events) => page.evaluate((list) => {
      const canvas = document.getElementById('canvas');
      const now = performance.now();
      for (const [type, pointerType, pointerId, ago, buttons = 0] of list) {
        const event = new PointerEvent(type, { pointerType, pointerId, buttons, clientX: 300 + pointerId * 60, clientY: 500, bubbles: true });
        Object.defineProperty(event, 'timeStamp', { value: now - ago });
        canvas.dispatchEvent(event);
        const until = performance.now() + 150;
        while (performance.now() < until); // 1 つの処理に 150ms かかる
      }
    }, events).then(app.settle);
    const tapAt = (ago) => [
      ['pointerdown', 'touch', 11, ago], ['pointerdown', 'touch', 12, ago - 10],
      ['pointerup', 'touch', 11, ago - 80], ['pointerup', 'touch', 12, ago - 90],
    ];
    await late([...tapAt(1100).slice(0, 2), ['pointermove', 'pen', 10, 1050, 1], ...tapAt(1100).slice(2)]);
    assert.equal(await lines(), 2, '触れている間にペンで描いていたら、置いた手とみなす');
    await late(tapAt(100));
    assert.equal(await lines(), 1, '処理が遅れても、すばやくたたいたと分かる');

    // ペンをかざしている間
    const pen = (type, buttons = 0) => page.evaluate(([t, b]) => {
      document.getElementById('canvas').dispatchEvent(new PointerEvent(t, {
        pointerType: 'pen', pointerId: 10, buttons: b, clientX: 500, clientY: 300, bubbles: true,
      }));
    }, [type, buttons]);
    const hoverTap = (points, moved = points) => Promise.all([
      pen('pointermove'),
      touch('touchStart', points.slice(0, 1)),
      touch('touchStart', points),
      pen('pointermove'),
      touch('touchMove', moved),
      touch('touchEnd', []),
    ]).then(app.settle);
    await hoverTap(three);
    assert.equal(await lines(), 2, 'ペンをかざしながら、3 本指でやり直せる');
    await hoverTap(two);
    assert.equal(await lines(), 1, 'ペンをかざしながら、2 本指で元に戻せる');
    const before = await page.textContent('#view-state');
    await hoverTap(two, [[200, 500], [520, 480]]);
    const moved = await page.textContent('#view-state');
    assert.notEqual(moved, before, 'ペンをかざしながら、2 本指で動かせる');

    // 手を置いたまま描いて、その間に手がずれても、表示は動かない
    await touch('touchStart', two);
    await app.stroke([[500, 300, 1], [520, 300, 1]], { release: false, wait: false });
    await touch('touchMove', [[200, 500], [520, 480]]);
    await app.release(520, 300);
    await touch('touchMove', [[190, 500], [530, 480]]);
    await touch('touchEnd', []);
    await app.settle();
    assert.equal(await page.textContent('#view-state'), moved, '描いた後に表示が跳ばない');
    await app.done();
  },

  async 合成モードの色が正しい() {
    const app = await open({ ...BLACK, penSize: 100, minSize: 100, smoothing: 0 });
    const { page } = app;
    // 縦に 3 本の下地と、それを横切る 1 本。交わる所と、紙だけの所を調べる
    const lower = ['#c86432', '#3c78dc', '#282828'];
    const upper = '#b4c83c';
    for (const [i, color] of lower.entries()) {
      await app.slide('color', color);
      await app.stroke([[150 + i * 200, 150, 1], [150 + i * 200, 300, 1], [150 + i * 200, 450, 1]]);
    }
    await app.click('layerAdd');
    await app.slide('color', upper);
    await app.stroke(line(300, 1, 60, 740));
    await app.slide('layerOpacity', 60);
    const points = [[150, 300], [350, 300], [550, 300], [700, 300], [150, 180]];
    // ブラウザ自身の合成を答えにする
    const operations = {
      normal: 'source-over', add: 'lighter', multiply: 'multiply', screen: 'screen', overlay: 'overlay', darken: 'darken',
      lighten: 'lighten', colorDodge: 'color-dodge', colorBurn: 'color-burn', hardLight: 'hard-light',
      softLight: 'soft-light', difference: 'difference', hue: 'hue', saturation: 'saturation', color: 'color', luminosity: 'luminosity',
    };
    const modes = await page.locator('#layerMode option:enabled').evaluateAll((all) => all.map((o) => o.value));
    assert.deepEqual([...modes].sort(), Object.keys(operations).sort());
    for (const mode of modes) {
      await page.selectOption('#layerMode', mode);
      await app.settle();
      const expected = await page.evaluate(([operation, below, above]) => below.map((color) => {
        const c = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
        c.fillStyle = color;
        c.fillRect(0, 0, 1, 1);
        if (above) {
          c.globalAlpha = 0.6;
          c.globalCompositeOperation = operation;
          c.fillStyle = above;
          c.fillRect(0, 0, 1, 1);
        }
        return [...c.getImageData(0, 0, 1, 1).data.slice(0, 3)];
      }), [operations[mode], [...lower, '#ffffff'], upper]);
      expected.push([0xc8, 0x64, 0x32]);
      (await app.colors(points)).forEach((actual, i) => actual.forEach((v, k) =>
        near(v, expected[i][k], 2, `${mode} の ${i + 1} か所目(${actual} と ${expected[i]})`)));
    }
    await app.done();
  },

  async 合成モードの操作と保存() {
    const app = await open({ ...BLACK, penSize: 100, minSize: 100, smoothing: 0, color: '#c86432' });
    const { page } = app;
    await fakeDisk(page);
    await app.stroke(line(300, 1));
    const plain = await app.pixels();
    await app.click('layerAdd');
    await page.selectOption('#layerMode', 'multiply');
    assert.equal(await page.textContent('#layers li.active .mode'), '乗算');
    assert.deepEqual(await app.layerNames(), ['レイヤー 2', 'レイヤー 1']);

    // 描いている途中から、描き終えた後と同じ色で見える
    const across = [[400, 150, 1], [400, 300, 1], [400, 450, 1]];
    await app.stroke(across, { release: false });
    const live = await app.pixels();
    await app.release(400, 450);
    const drawn = await app.pixels('multiply');
    same(live, drawn, '描いている途中と描き終わり', 1);
    near(drawn.dark(400, 300), 1 - (0xc8 / 255) ** 2, 0.01, '重なりは濃くなる');
    near(drawn.dark(400, 200), 1 - 0xc8 / 255, 0.01, '紙の上は元の色');

    await app.press('i');
    await app.stroke([[400, 300, 1]]);
    assert.match(await page.inputValue('#color'), /^#9d2[678]0[9ab]$/, '見えている色を拾う');

    await app.press('Control+z', 'Control+z');
    assert.equal(await page.inputValue('#layerMode'), 'normal', '合成モードも元に戻せる');
    await app.press('Control+y', 'Control+y');
    same(await app.pixels(), drawn, 'やり直す');

    // 一番下のレイヤーにも効く。スクリーンは白い紙の上では見えなくなる
    await page.click('#layers li:last-child .name');
    await page.selectOption('#layerMode', 'screen');
    await app.settle();
    assert.equal((await app.pixels()).dark(200, 300), 0, '紙も下の絵に含める');
    await page.uncheck('#paper');
    await app.settle();
    near((await app.pixels()).dark(200, 300), 1 - 0xc8 / 255, 0.01, '紙を隠すと、下に何もないので元の色');
    await app.press('Control+z', 'Control+z');
    same(await app.pixels(), drawn, '戻す');

    await page.evaluate(() => { document.getElementById('notice').textContent = ''; });
    await app.press('Control+s');
    await page.waitForFunction(() => document.getElementById('notice').textContent.includes('に保存しました'));
    assert.ok((await readFile(page, '名称未設定.ora')).includes('svg:multiply'), 'OpenRaster の名前で保存する');
    await page.evaluate(() => { window.openName = '名称未設定.ora'; });
    await app.press('Control+o');
    await page.waitForFunction(() => document.getElementById('undo').disabled);
    await app.press('1');
    same(await app.pixels(), drawn, '開き直しても同じ');
    assert.equal(await page.textContent('#layers .mode'), '乗算');

    await page.click('#layers li:first-child .name');
    await app.click('layerMerge');
    same(await app.pixels(), drawn, '結合しても同じ', 1);
    assert.equal(await page.inputValue('#layerMode'), 'normal');
    assert.ok(plain.ink < drawn.ink);
    await app.done();
  },

  async グループにまとめる() {
    const app = await open({ ...BLACK, ...BAND, color: '#808080' });
    const { page } = app;
    await app.stroke(line(200, 1));
    await app.click('layerAdd');
    await app.stroke(column(400));
    await page.selectOption('#layerMode', 'multiply');
    await app.settle();
    const flat = await app.pixels('group');
    near(flat.dark(400, 200), 0.75, 0.01, '重なった所は乗算');

    await app.press('Control+g');
    assert.deepEqual(await app.layerNames(), ['グループ 1', 'レイヤー 2', 'レイヤー 1']);
    same(await app.pixels(), flat, 'まとめただけでは変わらない');
    await app.select('グループ 1');
    await page.selectOption('#layerMode', 'normal');
    await app.settle();
    near((await app.pixels()).dark(400, 200), 0.5, 0.01, '通過でなければ、中の乗算は外に効かない');
    await app.dragRow('レイヤー 1', 'レイヤー 2', 0.8);
    assert.equal(await app.depth('レイヤー 1'), '1', 'グループの中に入る');
    same(await app.pixels(), flat, '一緒に入れば乗算が効く');
    await app.select('グループ 1');
    await app.slide('layerOpacity', 50);
    near((await app.pixels()).dark(400, 200), 0.375, 0.01, 'まとめて半透明');
    near((await app.pixels()).dark(200, 200), 0.25, 0.01, '重なっていない所も半透明');
    await page.selectOption('#layerMode', 'through');
    await app.settle();
    near((await app.pixels()).dark(400, 200), 0.375, 0.01, '通過でもまとめて半透明');
    await app.press('Control+z', 'Control+z');
    same(await app.pixels(), flat, '戻す');

    // グループには描けないが、まとめて動かせる
    await app.select('グループ 1');
    await app.stroke(line(600, 1));
    assert.match(await page.textContent('#notice'), /グループには描けません/);
    same(await app.pixels(), flat, 'グループには描かない');
    await app.press('v');
    await app.drag([100, 600], [150, 670]);
    const moved = await app.pixels();
    near(moved.dark(450, 270), 0.75, 0.01, '2 枚とも動く');
    near(moved.dark(400, 140), 0, 0.01, '元の所には残らない');
    await app.press('Control+z', 'b');

    await page.click('#layers .fold');
    assert.deepEqual(await app.layerNames(), ['グループ 1'], '畳む');
    await app.click('layerCopy');
    assert.deepEqual(await app.layerNames(), ['グループ 1 のコピー', 'レイヤー 2', 'レイヤー 1', 'グループ 1']);
    await app.press('Control+z');
    await page.click('#layers .fold');

    await app.click('layerMerge');
    assert.deepEqual(await app.layerNames(), ['グループ 1']);
    same(await app.pixels(), flat, '1 枚にまとめても同じ', 1);
    await app.press('Control+z');
    await app.layerMenu('#layerUngroup');
    assert.deepEqual(await app.layerNames(), ['レイヤー 2', 'レイヤー 1']);
    same(await app.pixels(), flat, '解除しても同じ');
    await app.press('Control+z');
    await app.select('グループ 1');
    assert.equal(await page.isDisabled('#layerDelete'), true, '最後の 1 つは消せない');
    await page.click('#layers li:first-child .eye');
    await app.select('レイヤー 2');
    assert.equal((await app.pixels()).ink, 0, 'グループごと隠す');
    await app.stroke(line(600, 1));
    assert.match(await page.textContent('#notice'), /非表示のグループの中には描けません/);
    await app.done();
  },

  async 下のレイヤーにクリッピングする() {
    const app = await open({ ...BLACK, ...BAND, color: '#808080' });
    const { page } = app;
    assert.equal(await page.isDisabled('#layerClip'), true, '一番下のレイヤーには土台がない');
    await app.stroke(line(200, 1));
    await app.click('layerAdd', 'layerClip');
    await app.color('#000000');
    await app.stroke(column(400), { release: false });
    const live = await app.pixels();
    await app.release(400, 600);
    const drawn = await app.pixels('clip');
    same(live, drawn, '描いている途中と描き終わり', 1);
    near(drawn.dark(400, 200), 1, 0.01, '下に絵がある所には見える');
    assert.equal(drawn.dark(400, 400), 0, '下に絵がない所には見えない');

    // 下の絵を後から変えても付いてくる
    await app.select('レイヤー 1');
    await app.stroke(line(400, 1), { release: false });
    near((await app.pixels()).dark(400, 400), 1, 0.01, '下に描いている途中から見える');
    await app.release(700, 400);
    await app.press('Control+z');
    await app.slide('layerOpacity', 50);
    near((await app.pixels()).dark(400, 200), 0.5, 0.01, '下の不透明度は、まとめて効く');
    await app.press('Control+z');
    await page.click('#layers li:last-child .eye');
    await app.settle();
    assert.equal((await app.pixels()).ink, 0, '下を隠すと一緒に隠れる');
    await app.press('Control+z');

    // 合成モード。下が不透明な所では、クリッピングしないときと同じ色になる
    const at = [[400, 200]];
    await app.select('レイヤー 1');
    await app.color('#c86432');
    await app.stroke(line(200, 1));
    await app.select('レイヤー 2');
    await app.color('#4696dc');
    await app.stroke(column(400));
    for (const mode of ['multiply', 'add', 'overlay', 'luminosity', 'colorBurn']) {
      await page.selectOption('#layerMode', mode);
      await app.settle();
      const [clipped] = await app.colors(at);
      await app.click('layerClip');
      const [free] = await app.colors(at);
      await app.click('layerClip');
      free.forEach((v, i) => near(clipped[i], v, 1, `${mode} の色`));
    }
    const before = await app.pixels();
    // 間に足したレイヤーは、クリッピングの並びに加わる
    await app.select('レイヤー 1');
    await app.click('layerAdd');
    assert.equal(await page.getAttribute('#layerClip', 'aria-pressed'), 'true');
    same(await app.pixels(), before, '足しただけでは変わらない');
    await app.select('レイヤー 1');
    await app.click('layerGroup');
    assert.deepEqual(await app.layerNames(), ['グループ 1', 'レイヤー 2', 'レイヤー 3', 'レイヤー 1']);
    same(await app.pixels(), before, 'まとまりごとグループに入る');
    await app.select('レイヤー 1');
    await app.click('layerMerge');
    assert.deepEqual(await app.layerNames(), ['グループ 1', 'レイヤー 1']);
    same(await app.pixels(), before, 'まとめても同じ', 1);
    await app.done();
  },

  async 透明な所を保護する() {
    const app = await open({ ...BLACK, ...BAND, color: '#808080' });
    const { page } = app;
    await app.stroke(line(200, 1));
    const plain = await app.pixels();
    await app.click('layerAlphaLock');
    await app.color('#000000');
    await app.stroke(column(400), { release: false });
    const live = await app.pixels();
    await app.release(400, 600);
    const drawn = await app.pixels('lock');
    same(live, drawn, '描いている途中と描き終わり', 1);
    near(drawn.dark(400, 200), 1, 0.01, '描いてある所は塗れる');
    assert.equal(drawn.dark(400, 400), 0, '透明な所は変わらない');
    for (let y = 140; y < 260; y++) {
      if (plain.dark(400, y) < 0.5) near(drawn.dark(400, y), plain.dark(400, y) * 2, 0.02, `縁の濃さ y=${y}`);
    }
    await app.press('Control+z', 'g');
    await app.stroke([[200, 200, 1]]);
    const filled = await app.pixels();
    near(filled.dark(200, 200), 1, 0.01, '塗りつぶしは色だけを変える');
    for (let y = 100; y < 300; y++) near(filled.dark(200, y), Math.min(1, plain.dark(200, y) * 2), 0.02, `塗った縁 y=${y}`);
    await app.press('e');
    await app.stroke(column(400));
    assert.match(await page.textContent('#notice'), /保護しているので消せません/);
    same(await app.pixels(), filled, '消えない');
    await app.done();
  },

  async 編集ロックで守る() {
    const app = await open({ ...BLACK, ...BAND });
    const { page } = app;
    await app.stroke(line(200, 1));
    await app.click('layerAdd');
    await app.select('レイヤー 1');
    await app.click('layerGroup'); // グループ 1 > レイヤー 1
    await app.select('グループ 1');
    await app.click('layerLock');
    const before = await app.pixels();
    const refused = async (what, act) => {
      await page.evaluate(() => { document.getElementById('notice').textContent = ''; });
      await act();
      await app.settle();
      assert.match(await page.textContent('#notice'), /ロックしたレイヤー/, what);
      same(await app.pixels(), before, what);
    };
    await refused('グループの削除', () => app.click('layerDelete'));
    await refused('グループの結合', () => app.click('layerMerge'));
    await app.select('レイヤー 1');
    await refused('描く', () => app.stroke(line(400, 1)));
    await refused('消す', async () => { await app.press('e'); await app.stroke(line(200, 1)); });
    await refused('塗りつぶし', async () => { await app.press('g'); await app.stroke([[400, 500, 1]]); });
    await refused('動かす', async () => { await app.press('v'); await app.drag([400, 200], [400, 300]); });
    await refused('反転', () => app.click('flipUpright'));
    await refused('フィルタ', () => app.filter('color'));
    await refused('削除', () => app.click('layerDelete'));
    await refused('中身を消す', () => app.layerMenu('#layerClear'));
    await refused('マスクを作る', () => app.layerMenu('#maskAdd'));
    assert.deepEqual(await app.layerNames(), ['レイヤー 2', 'グループ 1', 'レイヤー 1']);

    // 見せ方は変えられる。足したレイヤーは、描けるようにグループの外に出る
    await app.slide('layerOpacity', 50);
    near((await app.pixels()).dark(400, 200), 0.5, 0.01, '不透明度');
    await app.press('Control+z', 'b');
    await app.click('layerAdd');
    assert.equal(await app.depth('レイヤー 3'), '0');
    await app.stroke(line(500, 1));
    near((await app.pixels('edit-lock')).dark(400, 500), 1, 0.01, '足したレイヤーには描ける');
    if (shots) await page.screenshot({ path: `${shots}/edit-lock-ui.png` });
    // 写しはロックされない
    await app.select('グループ 1');
    await app.click('layerCopy', 'layerDelete');
    assert.deepEqual(await app.layerNames(), ['レイヤー 2', 'レイヤー 3', 'グループ 1', 'レイヤー 1']);
    await app.select('グループ 1');
    await app.click('layerLock');
    await app.select('レイヤー 1');
    await app.stroke(line(350, 1));
    near((await app.pixels()).dark(400, 350), 1, 0.01, '外せばまた描ける');

    // 調整レイヤーは、設定を変えられない
    await app.layerMenu('[data-adjust=color]');
    await app.click('layerLock');
    assert.equal(await page.$eval('#adjust-params', (n) => n.inert), true);
    await app.done();
  },

  async 選択ペンで塗った所を選ぶ() {
    const app = await open({ ...BLACK, penSize: 10, minSize: 100, smoothing: 0, brushes: {
      pen: { size: 10, minSize: 100, smoothing: 0 }, 'select/pen': { size: 100, minSize: 100, smoothing: 0 },
    } });
    const { page } = app;
    await app.stroke(line(600, 1));
    const plain = await app.pixels();
    await app.press('q');
    assert.equal(await page.textContent('#size-value'), '100px', '太さは描くときと別');
    // 塗っている途中は、絵を変えずに色を重ねて見せる
    await app.stroke(line(200, 1), { release: false });
    const [[r, g, b]] = await app.colors([[400, 200]]);
    assert.ok(b > r + 80 && g > r, `足す色 ${[r, g, b]}`);
    if (shots) await page.screenshot({ path: `${shots}/select-pen-ui.png` });
    await app.release(700, 200);
    assert.equal(await page.isVisible('#selection-bar'), true);
    // 続けて塗ると足され、Alt を押しながらだと削られる。待たずに続けて描いても抜けない
    await app.stroke(line(400, 1), { wait: false });
    await app.stroke(column(600), { modifiers: ALT, release: false });
    const [red] = await app.colors([[600, 300]]);
    assert.ok(red[0] > red[2] + 80, `削る色 ${red}`);
    await app.release(600, 600);
    await app.click('fillSelection');
    await app.press('Control+d');
    const p = await app.pixels('select-pen');
    near(p.width(300, 100, 300), 100, 1, '1 本目');
    near(p.width(300, 300, 500), 100, 1, '2 本目');
    near(p.width(600, 100, 500), 0, 0.5, '削った所');
    near(p.width(300, 550, 650), 10, 0.5, '選択ペンの線は絵に残らない');
    await app.press('Control+z', 'Control+z', 'Control+z', 'Control+z', 'Control+z');
    assert.equal(await page.isVisible('#selection-bar'), false, '1 本ずつ元に戻せる');
    same(await app.pixels(), plain, '元に戻すと、描いた絵だけが残る');

    // 描き直しには、選択ペンのブラシを使わない
    await app.press('r');
    near((await app.pixels()).width(300, 550, 650), 10, 0.5);
    // ざらついたブラシも選べる。色を混ぜるブラシは出さない
    await page.click('#brush-current');
    assert.equal(await page.locator('#brushes [data-brush=mix]').count(), 0);
    await page.click('#brushes [data-brush=pencil]');
    await app.settle();
    await app.press('b');
    assert.match(await page.textContent('#brush-current'), /ペン/, '描くブラシは変わらない');
    await app.done();
  },

  async キャンバスサイズを変える() {
    const app = await open({ ...BLACK, ...BAND });
    const { page } = app;
    await fakeDisk(page);
    await app.stroke(line(200, 1)); // x は 50〜750
    await app.layerMenu('#maskAdd');
    await app.click('layerAdd');
    await app.stroke(column(200));
    const before = await app.pixels();
    const size = () => page.textContent('#paper-size');

    // 右下の角を内側へ動かして切り取る。絵は画面の同じ所に残る
    await app.menu('#resize');
    await app.stroke(line(300, 1)); // 開いている間は描けない(枠が動く)
    await page.click('#resizeCancel');
    same(await app.pixels(), before, 'やめると何も変わらない');
    await app.menu('#resize');
    if (shots) await page.screenshot({ path: `${shots}/resize-open.png` });
    await app.press('0', '1');
    await app.drag([797, 697], [600, 500]);
    assert.deepEqual([await page.inputValue('#resize-width'), await page.inputValue('#resize-height')], ['603', '503']);
    if (shots) await page.screenshot({ path: `${shots}/resize-ui.png` });
    await page.fill('#resize-width', '600'); // 両側から縮むので、左が 2 だけずれる(端数は切り上げ)
    await page.keyboard.press('Enter');
    await app.settle();
    assert.equal(await size(), '600 × 503');
    const cut = await app.pixels('resized');
    near(cut.dark(400, 200), 1, 0.01, '残した所は動かない');
    near(cut.dark(200, 400), 1, 0.01);
    near(cut.dark(650, 200), before.dark(-1, 0) || 0.76, 0.02, '切り取った所は紙の外');
    near(cut.dark(400, 600), 0.76, 0.02);
    // ここからは紙を中央に映して比べる
    const centered = async (name) => {
      await app.press('0', '1');
      return app.pixels(name);
    };
    const small = await centered();

    // 広げると、余白が付く。切り取った絵は戻らない
    await app.menu('#resize');
    await page.fill('#resize-width', '760');
    await page.click('#resizeApply');
    await app.settle();
    const wide = await centered('resized-wide'); // 元の (x, y) が (x + 98, y + 98) に映る
    near(wide.dark(738, 298), 0, 0.01, '余白は白い');
    near(wide.dark(498, 298), 1, 0.01);
    near(wide.dark(790, 298), 0.76, 0.02, '紙の外');
    // 広げた所にも描ける。マスクは端の見せ方のまま広がる
    await app.select('レイヤー 1');
    await app.stroke(line(498, 1));
    const drawn = await centered();
    near(drawn.dark(738, 498), 1, 0.01, '広げた所に描ける');

    // 保存できて、履歴は紙の大きさごと戻る
    await app.press('Control+s');
    await page.waitForFunction(() => document.getElementById('notice').textContent.includes('に保存しました'));
    await app.press('Control+z', 'Control+z');
    assert.equal(await size(), '600 × 503');
    same(await centered(), small, '1 つ戻す');
    await app.press('Control+z');
    assert.equal(await size(), '800 × 700');
    same(await centered(), before, '切り取る前に戻す');
    await app.press('Control+z');
    near((await app.pixels()).dark(200, 400), 0, 0.01, 'さらに前の線も戻せる');
    await app.press('Control+y', 'Control+y', 'Control+y', 'Control+y');
    same(await centered(), drawn, '全部やり直す');

    // 選択範囲に合わせて切り取る
    await app.press('Control+z', 'Control+z', 'Control+z', '0', '1', 'm');
    await app.stroke([[100, 100, 1], [300, 300, 1]]);
    await app.menu('#resize');
    await page.click('#resizeToSelection');
    await page.click('#resizeApply');
    await app.settle();
    assert.equal(await size(), '200 × 200');
    assert.equal(await page.isVisible('#selection-bar'), false);
    const square = await centered(); // 元の (x, y) が (x + 200, y + 150) に映る
    near(square.dark(400, 350), 1, 0.01);
    near(square.dark(320, 270), 0, 0.01);
    near(square.dark(280, 350), 0.76, 0.02);

    await page.evaluate(() => { window.openName = '名称未設定.ora'; });
    page.once('dialog', (d) => d.accept());
    await app.press('Control+o');
    await page.waitForFunction(() => document.getElementById('paper-size').textContent === '760 × 503');
    await app.done();
  },

  async マスクで見せる所を限る() {
    const app = await open({ ...BLACK, ...BAND });
    const { page } = app;
    await app.stroke(line(200, 1));
    const plain = await app.pixels();
    await app.press('m');
    await app.drag([0, 0], [400, 700]);
    await app.layerMenu('#maskAdd');
    assert.equal(await page.isVisible('#selection-bar'), false, '選択範囲はマスクに変わる');
    const masked = await app.pixels('mask');
    near(masked.dark(300, 200), 1, 0.01, '選んだ所は見える');
    assert.equal(masked.dark(500, 200), 0, '選んでいない所は隠れる');

    // ペンで見せ、消しゴムで隠す。下の絵は変わらない
    await app.press('b');
    await app.stroke(column(600), { release: false });
    const live = await app.pixels();
    await app.release(600, 600);
    const shown = await app.pixels();
    same(live, shown, '描いている途中と描き終わり', 1);
    near(shown.dark(600, 200), 1, 0.01, '描くと見える');
    assert.equal(shown.dark(600, 500), 0, '絵のない所には何も出ない');
    await app.press('e');
    await app.stroke(column(200));
    assert.equal((await app.pixels()).dark(200, 200), 0, '消すと隠れる');
    await app.press('Control+z');
    same(await app.pixels(), shown, '元に戻す');

    // 縮小表示を押し分けて、レイヤーとマスクのどちらに描くかを選ぶ
    await page.click('#layers .thumbnail');
    assert.equal(await page.isVisible('#mask-note'), false);
    await app.press('b');
    await app.stroke(line(400, 1));
    near((await app.pixels()).dark(300, 400), 1, 0.01, 'レイヤーに描く');
    assert.equal((await app.pixels()).dark(450, 400), 0, 'マスクの外は見えない');
    await app.press('Control+z');
    await page.click('#layers .mask');
    assert.equal(await page.isVisible('#mask-note'), true);
    await app.layerMenu('#maskDelete');
    same(await app.pixels(), plain, 'マスクを外すと全体が見える');
    await app.done();
  },

  async 調整レイヤーで下の色を変える() {
    const app = await open({ ...BLACK, ...BAND, color: '#808080' });
    const { page } = app;
    const adjust = async (filter, values) => {
      await app.layerMenu(`[data-adjust=${filter}]`);
      for (const [key, value] of Object.entries(values)) await app.param('adjust-params', key, value);
    };
    await app.stroke(line(200, 1));
    const plain = await app.pixels();
    await adjust('curve', { middle: 100 });
    assert.equal(await page.isVisible('#adjust-panel'), true);
    // 128/255 は 4 次の曲線で 0.502 + 0.1875 になる
    near((await app.pixels('adjust')).dark(400, 200), 1 - 0.6895, 0.006, 'カーブを上げると明るくなる');
    // 同じフィルタを別の値で重ねる
    await adjust('curve', { middle: -100 });
    const y = 0.6895;
    near((await app.pixels()).dark(400, 200), 1 - (y - 3 * y * y * (1 - y) * (1 - y)), 0.008, '2 枚目は 2 枚目の値で効く');
    await app.press('Control+z', 'Control+z');
    assert.deepEqual(await app.layerNames(), ['トーンカーブ', 'レイヤー 1']);

    // 下に描いている途中も、画面の全体を合成し直したときと同じになる
    await adjust('color', { brightness: 40, hue: 90 });
    await app.slide('layerOpacity', 60);
    await page.selectOption('#layerMode', 'multiply');
    await app.select('レイヤー 1');
    await app.color('#c83214');
    await app.stroke(column(400), { release: false });
    const live = await app.pixels();
    await app.release(400, 600);
    same(live, await app.pixels(), '描いている途中と描き終わり', 1);
    const partial = await app.pixels();
    await page.click('#layers li:first-child .eye');
    await page.click('#layers li:first-child .eye');
    await app.settle();
    same(await app.pixels(), partial, '全体を合成し直しても同じ');
    await app.press(...Array(10).fill('Control+z'));

    // 紙の色も変わる。クリッピングすれば、すぐ下のレイヤーだけに効く
    await app.press(...Array(3).fill('Control+y'));
    await app.select('トーンカーブ');
    await app.param('adjust-params', 'middle', 0);
    await adjust('gradient-map', { light: '#000000', dark: '#ffffff', middle: '#808080' });
    near((await app.pixels()).dark(400, 500), 1, 0.01, '白い紙も置き換わる');
    near((await app.pixels()).dark(400, 200), plain.dark(400, 200), 0.02, '中間はほぼ同じ');
    await app.dragRow('グラデーションマップ', 'トーンカーブ', 0.8);
    await app.click('layerClip');
    assert.equal((await app.pixels()).dark(400, 500), 0, 'クリッピングすると紙には効かない');
    await app.stroke(line(600, 1));
    assert.match(await page.textContent('#notice'), /調整レイヤーには描けません/);
    await app.layerMenu('#maskAdd');
    await app.press('e');
    await app.stroke(column(200));
    near((await app.pixels()).dark(200, 200), plain.dark(200, 200), 0.02, 'マスクで効かせる所を限る');
    await app.done();
  },

  async グループや調整レイヤーを保存する() {
    const app = await open({ ...BLACK, ...BAND, color: '#c86432' });
    const { page } = app;
    await fakeDisk(page);
    await app.stroke(line(200, 1));
    await app.click('layerAdd', 'layerClip');
    await app.color('#4696dc');
    await app.stroke(column(400));
    await page.selectOption('#layerMode', 'multiply');
    await app.click('layerAlphaLock', 'layerLock');
    await app.select('レイヤー 1');
    await app.click('layerGroup');
    await app.select('グループ 1');
    await app.slide('layerOpacity', 70);
    await app.press('m');
    await app.drag([0, 0], [600, 700]);
    await app.layerMenu('#maskAdd');
    await app.layerMenu('[data-adjust=gradient-map]');
    await app.param('adjust-params', 'dark', '#0a6432');
    await page.click('#layers .fold');
    await app.click('layerAdd');
    const before = await app.pixels('nested');
    const names = await app.layerNames();
    const state = () => page.$$eval('#layers li', (rows) => rows.map((r) => `${r.style.cssText} ${r.className} ${r.textContent}`
      + ` ${r.querySelectorAll('.clip-mark, .mask, .adjust-mark, li > svg').length}`));
    await page.click('#layers .fold');
    const rows = await state();
    const save = async () => {
      await page.evaluate(() => { document.getElementById('notice').textContent = ''; });
      await app.press('Control+s');
      await page.waitForFunction(() => document.getElementById('notice').textContent.includes('に保存しました'));
      return readFile(page, '名称未設定.ora');
    };
    const first = await save();
    await page.evaluate(() => { window.openName = '名称未設定.ora'; });
    await app.press('Control+o');
    await page.waitForFunction(() => document.getElementById('undo').disabled);
    await app.press('1');
    same(await app.pixels(), before, '開き直した絵');
    assert.deepEqual(await state(), rows, `構成も同じ(畳んでいたとき ${names})`);
    assert.equal(await page.textContent('#notice').then((t) => t.includes('再現できない')), false);
    assert.ok(first.equals(await save()), '保存し直すと同じファイルになる');
    await app.done();
  },

  async 動かしながら変形する() {
    const app = await open({ ...BLACK, ...BAND, color: '#808080' });
    const { page } = app;
    await app.stroke(line(350, 1, 350, 450)); // 横 300〜500、縦 300〜400
    const plain = await app.pixels();
    /** 描いてある範囲の端。左、上、右、下 */
    const edges = ({ dark }) => {
      const on = (n, inside) => { for (let i = 0; i < n; i++) if (inside(i)) return i; return -1; };
      const column = (x) => Array.from({ length: 700 }, (_, y) => dark(x, y)).some((v) => v > 0.25);
      const row = (y) => Array.from({ length: 800 }, (_, x) => dark(x, y)).some((v) => v > 0.25);
      return [on(800, column), on(700, row), 800 - on(800, (x) => column(799 - x)), 700 - on(700, (y) => row(699 - y))];
    };
    const sides = (p, expected, message) =>
      edges(p).forEach((v, i) => near(v, expected[i], 2, `${message} ${['左', '上', '右', '下'][i]}`));
    sides(plain, [300, 300, 500, 400], '元');

    await app.press('v');
    await page.waitForFunction(() => document.querySelectorAll('#frame rect').length === 8);
    const frame = () => page.locator('#frame rect').evaluateAll((all) => all.slice(-4).map((r) =>
      [r.x.baseVal.value + 5 - 64, r.y.baseVal.value + 5]));
    const [topLeft, , bottomRight] = await frame();
    near(topLeft[0], 300, 4, '枠は絵を囲む');
    near(bottomRight[1], 400, 4, '枠は絵を囲む');

    // 角で、縦横の比を保って半分に。続けて 2 倍にすると、元の絵そのものに戻る
    await app.drag(bottomRight, [bottomRight[0] - 100, bottomRight[1] - 50]);
    const half = await app.pixels('transform-half');
    sides(half, [300, 300, 400, 350], '半分');
    const small = (await frame())[2];
    await app.drag(small, [small[0] + 100, small[1] + 50]);
    same(await app.pixels(), plain, '縮めてから戻しても、ぼけない', 1);
    await app.press('Control+z', 'Control+z');
    same(await app.pixels(), plain, '元に戻す');

    // 上の丸で回す。Shift で切りのよい角度に止まる
    await page.waitForFunction(() => document.querySelector('#frame circle') !== null);
    const knob = await page.$eval('#frame circle', (c) => [c.cx.baseVal.value - 64, c.cy.baseVal.value]);
    await app.drag(knob, [560, 340], SHIFT);
    sides(await app.pixels('transform-turn'), [350, 250, 450, 450], '90 度');
    assert.equal(await page.locator('#frame circle').count(), 1);
    await app.press('Control+z');

    await app.drag([400, 350], [500, 250]);
    await app.click('flipUpright');
    sides(await app.pixels(), [400, 200, 600, 300], '反転しても場所は変わらない');
    await app.press('Control+z', 'Control+z');

    // 選択範囲だけを変形し、範囲も一緒に変わる。残りはそのまま
    await app.press('m');
    await app.drag([400, 250], [600, 450]);
    await app.press('v');
    const corners = await frame();
    assert.deepEqual(corners[0].map(Math.round), [400, 250]);
    await app.drag(corners[2], [500, 450], SHIFT);
    await app.press('Control+d'); // 選択範囲の破線を写さない
    const part = await app.pixels('transform-selection');
    await app.press('Control+z');
    sides(part, [300, 300, 450, 400], '横だけ半分');
    near(part.dark(350, 350), 0.5, 0.01, '残りはそのまま');
    await app.press('Delete', 'Control+d');
    sides(await app.pixels(), [300, 300, 400, 400], '変形した範囲が選ばれている');
    await app.press('b');
    assert.equal(await page.locator('#frame rect').count(), 0, '道具を替えると枠が消える');
    await app.done();
  },

  async ゆがみで線を押す() {
    const app = await open({ ...BLACK, penSize: 20, minSize: 100, smoothing: 0, warp: { size: 200 } });
    const { page } = app;
    await app.stroke(line(300, 1));
    const plain = await app.pixels();
    await app.press('y');
    // 押した真ん中はペンに付いてきて、ブラシの外は 1 画素も変わらない
    await app.drag([400, 300], [400, 360]);
    const pushed = await app.pixels('warp');
    near(middle(pushed, 400), middle(plain, 400) + 60, 2, '真ん中');
    near(middle(pushed, 250), middle(plain, 250), 0, '外');
    assert.ok(middle(pushed, 350) > 310 && middle(pushed, 350) < 355, 'なだらかにつながる');
    if (shots) await page.screenshot({ path: `${shots}/warp-ui.png` });

    // 何度押しても、線の縁はぼけない。縁の画素の数で比べる
    const blurred = (p) => p.gray.filter((v) => v > 12 && v < 243).length;
    for (let i = 0; i < 5; i++) {
      await app.drag([400, 360], [400, 300]);
      await app.drag([400, 300], [400, 360]);
    }
    const many = await app.pixels('warp-many');
    assert.ok(blurred(many) < blurred(pushed) * 1.5, `縁 ${blurred(pushed)} → ${blurred(many)}`);
    for (let i = 0; i < 10; i++) await app.press('Control+z');
    same(await app.pixels(), pushed, '1 回ずつ元に戻せる');

    // 元に戻してから押し直しても、続けてやり直しても同じ
    await app.press('Control+z');
    same(await app.pixels(), plain, '元に戻す');
    await app.press('Control+y');
    same(await app.pixels(), pushed, 'やり直す');
    await app.press('Control+z');
    await app.drag([400, 300], [400, 360]);
    same(await app.pixels(), pushed, '戻して押し直しても、ぼけが増えない');
    await app.done();
  },

  async ゆがみは選択範囲とグループに従う() {
    const app = await open({ ...BLACK, penSize: 20, minSize: 100, smoothing: 0, warp: { size: 200 } });
    const { page } = app;
    await app.stroke(line(300, 1));
    const plain = await app.pixels();

    // 選択範囲の外は変わらない
    await app.press('m');
    await app.drag([400, 100], [700, 600]);
    await app.press('y');
    await app.drag([400, 300], [400, 360]);
    await app.press('Control+d');
    const part = await app.pixels('warp-selection');
    for (const x of [390, 399]) near(middle(part, x), middle(plain, x), 0, `範囲の外 ${x}`);
    assert.ok(middle(part, 402) > 350, '範囲の中');
    await app.press('Control+z', 'Control+z', 'Control+z');

    // グループなら、中のレイヤーをまとめてゆがめ、1 回で戻せる
    await app.click('layerAdd');
    await app.press('b');
    await app.stroke(line(330, 1));
    const two = await app.pixels();
    await app.press('Control+g');
    await app.select('レイヤー 1');
    await app.dragRow('レイヤー 1', 'グループ 1', 0.5);
    await app.select('グループ 1');
    await app.press('y');
    await app.drag([400, 315], [400, 375]);
    const both = await app.pixels('warp-group');
    near(both.width(400, 100, 335), 0, 0.1, '2 本とも元の場所から動く');
    near(both.width(400, 335, 500), 40, 8, '2 本とも残る'); // 押した所は少し伸びる
    await app.press('Control+z');
    same(await app.pixels(), two, 'まとめて戻る');

    // [ と ] は、ゆがみの大きさに効く。ロックしたレイヤーはゆがめない
    await app.press(']');
    assert.equal(await page.inputValue('#warp-params [data-param=size]'), '250');
    await app.click('layerLock');
    await app.drag([400, 315], [400, 375]);
    same(await app.pixels(), two, 'ロック');
    await app.done();
  },

  async 資料を小窓に出す() {
    const app = await open({ ...BLACK });
    const { page } = app;
    await app.stroke(line(600, 1));
    const plain = await app.pixels();
    /** 左半分が赤、右半分が青の画像を、窓か絵へドロップする */
    const drop = (target, colors) => page.evaluate(async ([id, [a, b]]) => {
      const c = new OffscreenCanvas(400, 200);
      const g = c.getContext('2d');
      g.fillStyle = a;
      g.fillRect(0, 0, 200, 200);
      g.fillStyle = b;
      g.fillRect(200, 0, 200, 200);
      const data = new DataTransfer();
      data.items.add(new File([await c.convertToBlob()], '資料.png', { type: 'image/png' }));
      document.getElementById(id).dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    }, [target, colors]);
    const box = () => page.locator('#reference').boundingBox();
    const color = () => page.evaluate(() => JSON.parse(localStorage.getItem('ccpaint.settings')).color);
    const spot = async (x, y) => {
      const b = await page.locator('#reference-canvas').boundingBox();
      return [b.x + b.width * x, b.y + b.height * y];
    };
    const shown = async (x, y) => page.evaluate(([u, v]) => {
      const c = document.getElementById('reference-canvas');
      return [...c.getContext('2d').getImageData(Math.floor(c.width * u), Math.floor(c.height * v), 1, 1).data];
    }, [x, y]);

    await app.press('s');
    assert.equal(await page.isVisible('#reference-empty'), true);
    await drop('reference-canvas', ['#c02030', '#2040d0']);
    await page.waitForFunction(() => document.getElementById('reference-empty').hidden);
    await app.settle();
    if (shots) await page.screenshot({ path: `${shots}/reference.png` });
    assert.deepEqual(await app.layerNames(), ['レイヤー 1'], 'レイヤーにはならない');
    assert.deepEqual(await shown(0.25, 0.5), [192, 32, 48, 255]);
    assert.deepEqual(await shown(0.75, 0.5), [32, 64, 208, 255]);
    assert.equal((await shown(0.5, 0.02))[3], 0, '縦横の比を保って、全体が映る');

    // 色を拾う。1 度拾うと、描く操作に戻る
    await app.press('i');
    await page.mouse.click(...await spot(0.25, 0.5));
    assert.equal(await page.getAttribute('#pick', 'aria-pressed'), 'false');
    await page.keyboard.down('Alt');
    await page.mouse.click(...await spot(0.75, 0.5));
    await page.keyboard.up('Alt');
    await app.settle();
    const picked = await page.$eval('#color-current', (e) => getComputedStyle(e).backgroundColor);
    assert.equal(picked, 'rgb(32, 64, 208)');
    if (await color() !== '#2040d0') assert.fail(`覚えた色 ${await color()}`);

    // 拡大して動かしても、絵の表示も絵も変わらない
    await page.mouse.move(...await spot(0.25, 0.5));
    await page.mouse.wheel(0, -600);
    await app.settle();
    assert.deepEqual(await shown(0.75, 0.5), [192, 32, 48, 255], 'カーソルの所を中心に大きくなる');
    await page.mouse.down();
    await page.mouse.move(...await spot(-1, 0.5), { steps: 4 });
    await page.mouse.up();
    await app.settle();
    assert.deepEqual(await shown(0.75, 0.5), [32, 64, 208, 255], 'ドラッグで動く');
    await app.click('referenceFit');
    assert.deepEqual(await shown(0.25, 0.5), [192, 32, 48, 255]);

    // 動かして大きさを変えても、画面の外やパネルの下には行かない
    const at = await box();
    await page.mouse.move(at.x + 20, at.y + 20);
    await page.mouse.down();
    await page.mouse.move(at.x + 220, at.y + 120, { steps: 3 });
    await page.mouse.up();
    const moved = await box();
    assert.deepEqual([moved.x, moved.y], [at.x + 200, at.y + 100]);
    await page.mouse.move(moved.x + moved.width - 5, moved.y + moved.height - 5);
    await page.mouse.down();
    await page.mouse.move(moved.x + moved.width + 55, moved.y + moved.height + 25, { steps: 3 });
    await page.mouse.up();
    const large = await box();
    assert.deepEqual([large.width, large.height], [moved.width + 60, moved.height + 30]);
    await page.mouse.move(large.x + 20, large.y + 20);
    await page.mouse.down();
    await page.mouse.move(2000, -500, { steps: 3 });
    await page.mouse.up();
    const pushed = await box();
    assert.ok(pushed.x + pushed.width <= LEFT + WIDTH && pushed.y >= 0, `はみ出さない ${JSON.stringify(pushed)}`);

    // 2 枚目を足し、開き直しても残る。外せば消える
    await drop('reference-canvas', ['#00aa00', '#00aa00']);
    await page.waitForFunction(() => document.getElementById('reference-count').textContent === '2 / 2');
    await app.press('s');
    same(await app.pixels(), plain, '絵は変わらない');
    await app.press('s', 'Control+z'); // 保存していない変更があると、閉じる前に尋ねられる
    await page.reload();
    await page.waitForFunction(() => document.getElementById('reference-count').textContent === '1 / 2');
    await app.settle();
    assert.deepEqual(await box(), pushed, '場所と大きさも残る');
    assert.deepEqual(await shown(0.25, 0.5), [192, 32, 48, 255]);
    await app.click('referenceNext');
    await page.waitForFunction(() => document.getElementById('reference-count').textContent === '2 / 2');
    await app.click('referenceRemove', 'referenceRemove');
    await page.waitForFunction(() => !document.getElementById('reference-empty').hidden);

    // 左右を入れ替えても、調整のパネルは資料の窓に隠れない
    await page.evaluate(() => document.getElementById('mirrored').click());
    await app.press('Control+a');
    await app.click('adjustSelection', 'adjustSelectionCancel');
    await app.press('Control+d');

    // 絵の上に落とすと、レイヤーになる
    await drop('canvas', ['#c02030', '#2040d0']);
    await page.waitForFunction(() => document.querySelectorAll('#layers .name').length === 2);
    await app.done();
  },

  async レイヤーの並べ替えと名前() {
    const app = await open(BLACK);
    await app.click('layerAdd', 'layerAdd');
    const rows = app.page.locator('#layers li');
    const from = await rows.nth(0).locator('.name').boundingBox();
    const to = await rows.nth(2).boundingBox();
    await app.page.mouse.move(from.x + 10, from.y + 5);
    await app.page.mouse.down();
    await app.page.mouse.move(from.x + 10, to.y + 5, { steps: 4 });
    await app.page.mouse.up();
    await app.settle();
    assert.deepEqual(await app.layerNames(), ['レイヤー 2', 'レイヤー 3', 'レイヤー 1']);

    await rows.nth(0).locator('.name').dblclick();
    await app.page.keyboard.type('sen & <b>'); // b と e を含むが、道具は切り替わらない
    await app.page.keyboard.press('Enter');
    await app.settle();
    assert.deepEqual(await app.layerNames(), ['sen & <b>', 'レイヤー 3', 'レイヤー 1']);
    await app.press('Control+z', 'Control+z');
    assert.deepEqual(await app.layerNames(), ['レイヤー 3', 'レイヤー 2', 'レイヤー 1']);
    await app.done();
  },

  async 保存して開き直すと元どおりになる() {
    const app = await open({ ...BLACK, color: '#c83214', penSize: 30 });
    await fakeDisk(app.page);
    await app.stroke(line(150, (t) => t));
    await app.click('layerAdd');
    await app.stroke(line(170, (t) => 1 - t, 50, 790)); // 紙の端の近くまで
    await app.slide('layerOpacity', 37);
    await app.click('layerAdd'); // 空のレイヤー
    await app.page.click('#layers li:first-child .eye');
    await app.page.click('#layers li:nth-child(2) .name');
    await app.settle();
    const before = await app.pixels('before-save');
    assert.match(await app.page.title(), /^● /);

    const saved = () => app.page.waitForFunction(() => document.getElementById('notice').textContent.includes('に保存しました'));
    await app.press('Control+s');
    await saved();
    await app.settle();
    assert.equal(await app.page.title(), '名称未設定.ora - ccpaint');
    const first = await readFile(app.page, '名称未設定.ora');
    if (shots) writeFileSync(`${shots}/saved.ora`, first);

    await app.layerMenu('#layerClear');
    app.page.once('dialog', (d) => d.accept());
    await app.page.evaluate(() => { window.openName = '名称未設定.ora'; });
    await app.press('Control+o');
    await app.page.waitForFunction(() => document.querySelectorAll('#layers li').length === 3 && document.getElementById('undo').disabled);
    await app.press('1');
    same(await app.pixels('after-load'), before, '開き直した絵');
    assert.deepEqual(await app.layerNames(), ['レイヤー 3', 'レイヤー 2', 'レイヤー 1']);
    assert.equal(await app.page.textContent('#layers li.active .name'), 'レイヤー 2');
    assert.equal(await app.page.textContent('#layerOpacity-value'), '37%');
    assert.equal(await app.page.getAttribute('#layers li:first-child .eye', 'aria-pressed'), 'false');

    // もう一度保存しても 1 ビットも変わらない = 半透明の色も劣化しない
    await app.page.evaluate(() => { document.getElementById('notice').textContent = ''; });
    await app.press('Control+s');
    await saved();
    assert.ok(first.equals(await readFile(app.page, '名称未設定.ora')), '保存し直すと同じファイルになる');
    await app.done();
  },

  async 落ちても自動保存から復元できる() {
    const first = await open({ ...BLACK, color: '#c83214', penSize: 30 });
    await fakeDisk(first.page);
    await first.stroke(line(150, (t) => t));
    await first.click('layerAdd');
    await first.stroke(line(170, 1));
    await first.press('Control+s');
    await first.page.waitForFunction(() => document.getElementById('notice').textContent.includes('に保存しました'));
    await first.slide('layerOpacity', 40);
    await first.layerMenu('#maskAdd');
    await first.press('e');
    await first.stroke(line(170, 1, 400, 700));
    await autosaved(first);
    const before = await first.pixels('before-crash');

    // 開いている絵を、別の画面に出してはいけない
    const second = await open({}, url, first.context);
    assert.equal(await second.page.isVisible('#recovery-dialog'), false, '使っている絵は尋ねない');
    void second.page.close();

    await first.page.close(); // 保存するか尋ねる間もなく閉じる
    const third = await open({}, url, first.context);
    await third.page.waitForSelector('#recovery-dialog li');
    if (shots) await third.page.screenshot({ path: `${shots}/recovery.png` });
    assert.match(await third.page.textContent('#recovery-list li'), /名称未設定\.ora.*まで/);
    await third.page.click('#recovery-list button:has-text("復元する")');
    await third.page.waitForFunction(() => document.querySelectorAll('#layers li').length === 2);
    await third.press('1');
    same(await third.pixels('recovered'), before, '復元した絵');
    assert.match(await third.page.title(), /^● 名称未設定\.ora/, '保存していないことが分かる');

    // 続きも控えに残り、元のファイルに上書き保存したら消える
    await third.press('b');
    await third.click('layerAdd');
    await third.stroke(line(400, 1));
    await autosaved(third);
    const after = await third.pixels();
    await third.page.reload();
    await third.page.waitForSelector('#recovery-dialog li');
    await third.page.keyboard.press('Enter'); // 初めに選ばれているのは、復元のほう
    await third.page.waitForFunction(() => document.querySelectorAll('#layers li').length === 3);
    await third.press('1');
    same(await third.pixels(), after, '2 度目に復元した絵');
    const old = await readFile(third.page, '名称未設定.ora');
    await third.press('Control+s');
    await third.page.waitForFunction(() => document.getElementById('notice').textContent.includes('に保存しました'));
    assert.ok(!old.equals(await readFile(third.page, '名称未設定.ora')), '元のファイルに保存される');
    await third.page.waitForFunction(() => new Promise((resolve) => {
      indexedDB.open('ccpaint').onsuccess = ({ target }) => {
        target.result.transaction('backups').objectStore('backups').count().onsuccess = (e) => resolve(e.target.result === 0);
      };
    }));
    await third.done();
  },

  async 残っていた絵を捨てる() {
    const app = await open(BLACK);
    await app.stroke(line(150, 1));
    await autosaved(app);
    await app.page.reload();
    await app.page.click('#recovery-later');
    await app.page.reload();
    await app.page.waitForSelector('#recovery-dialog li');
    app.page.once('dialog', (d) => d.accept());
    await app.page.click('#recovery-list button:has-text("捨てる")');
    await app.page.waitForSelector('#recovery-dialog', { state: 'hidden' });
    await app.page.reload();
    await app.page.waitForFunction(() => !['', 'wait'].includes(document.getElementById('canvas').style.cursor));
    assert.equal(await app.page.isVisible('#recovery-dialog'), false);
    await app.done();
  },

  async 画像をレイヤーに読み込む() {
    const app = await open(BLACK);
    await fakeDisk(app.page);
    await app.page.evaluate(async () => {
      window.picture = async (name, width, height, color) => {
        const canvas = new OffscreenCanvas(width, height);
        const c = canvas.getContext('2d');
        c.fillStyle = color;
        c.fillRect(0, 0, width, height);
        return new File([await canvas.convertToBlob()], name, { type: 'image/png' });
      };
      const handle = await (await navigator.storage.getDirectory()).getFileHandle('下描き.png', { create: true });
      const stream = await handle.createWritable();
      await stream.write(await window.picture('下描き.png', 200, 100, '#3264c8'));
      await stream.close();
      window.openName = '下描き.png';
    });
    const count = (n) => app.page.waitForFunction((k) => document.querySelectorAll('#layers li').length === k, n).then(app.settle);

    await app.press('Control+a'); // 選んでいても、全体が見えて全体を動かせる
    await app.menu('#importImage');
    await count(2);
    assert.deepEqual(await app.layerNames(), ['下描き', 'レイヤー 1']);
    assert.deepEqual(await app.colors([[400, 350], [301, 301], [499, 399], [298, 350], [400, 298]]),
      [[50, 100, 200], [50, 100, 200], [50, 100, 200], [255, 255, 255], [255, 255, 255]], '元の大きさで中央に置く');
    await app.drag([400, 350], [500, 350]);
    assert.deepEqual(await app.colors([[350, 350], [590, 350]]), [[255, 255, 255], [50, 100, 200]], '続けて動かせる');

    // 紙より大きければ縮める(1600×700 → 800×350)
    await app.page.evaluate(async () => {
      const clipboardData = new DataTransfer();
      clipboardData.items.add(await window.picture('image.png', 1600, 700, '#c86432'));
      window.dispatchEvent(new ClipboardEvent('paste', { clipboardData, cancelable: true }));
    });
    await count(3);
    assert.equal((await app.layerNames())[0], '貼り付けた画像');
    assert.deepEqual(await app.colors([[2, 350], [797, 350], [400, 178], [400, 172]]),
      [[200, 100, 50], [200, 100, 50], [200, 100, 50], [255, 255, 255]]);
    await app.press('Control+z');
    await count(2);

    const drop = (make) => app.page.evaluate(async (source) => {
      const dataTransfer = new DataTransfer();
      for (const file of await eval(source)()) dataTransfer.items.add(file);
      window.dispatchEvent(new DragEvent('drop', { dataTransfer, cancelable: true }));
    }, String(make));
    await drop(async () => [await window.picture('a.png', 10, 10, 'red'), await window.picture('b.png', 10, 10, 'red')]);
    await count(4);
    assert.deepEqual((await app.layerNames()).slice(0, 2), ['b', 'a']);

    await drop(() => [new File(['文章'], 'x.txt')]);
    await app.page.waitForFunction(() => document.getElementById('notice').textContent.includes('「x.txt」は画像として読めません'));
    assert.match(app.problems.pop(), /画像として読めません/);

    await app.press('Control+s');
    await app.page.waitForFunction(() => document.getElementById('notice').textContent.includes('に保存しました'));
    await app.click('layerDelete');
    app.page.once('dialog', (d) => d.accept());
    await drop(async () => [await (await (await navigator.storage.getDirectory()).getFileHandle('名称未設定.ora')).getFile()]);
    await count(4);
    assert.equal(await app.page.isDisabled('#undo'), true, '.ora は絵として開く');
    await app.done();
  },

  async PNGに書き出す() {
    const app = await open({ ...BLACK, penSize: 20, minSize: 100 });
    await fakeDisk(app.page);
    await app.stroke(line(100, 1));
    const decode = async () => {
      await app.page.evaluate(() => { document.getElementById('notice').textContent = ''; });
      await app.press('Control+Shift+e');
      await app.page.waitForFunction(() => document.getElementById('notice').textContent.includes('書き出しました'));
      return app.page.evaluate(async () => {
        const handle = await (await navigator.storage.getDirectory()).getFileHandle('名称未設定.png');
        const bitmap = await createImageBitmap(await handle.getFile());
        const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d', { willReadFrequently: true });
        c.drawImage(bitmap, 0, 0);
        const at = (x, y) => [...c.getImageData(x, y, 1, 1).data];
        return { size: [bitmap.width, bitmap.height], line: at(400, 100), blank: at(400, 300) };
      });
    };
    assert.deepEqual(await decode(), { size: [800, 700], line: [0, 0, 0, 255], blank: [255, 255, 255, 255] });
    await app.page.uncheck('#paper');
    assert.deepEqual(await decode(), { size: [800, 700], line: [0, 0, 0, 255], blank: [0, 0, 0, 0] });
    await app.done();
  },

  async 新しい絵を作る() {
    const app = await open(BLACK);
    await app.menu('#create');
    await app.page.selectOption('#new-preset', '1600x2400');
    await app.page.click('#new-form button[type=submit]');
    await app.settle();
    assert.equal(await app.page.textContent('#paper-size'), '1600 × 2400');
    await app.stroke(line(300, 1));
    assert.ok((await app.pixels('new')).dark(400, 300) > 0.9, '新しい紙に描ける');
    await app.done();
  },

  async 非表示のレイヤーには描かない() {
    const app = await open(BLACK);
    await app.page.click('#layers .eye');
    await app.stroke(line(300, 1));
    assert.equal(await app.page.textContent('#notice'), '非表示のレイヤーには描けません');
    await app.press('Control+z');
    assert.equal((await app.pixels()).ink, 0);
    assert.equal(await app.page.isDisabled('#undo'), true);
    await app.done();
  },

  async 線で囲まれた所を塗りつぶす() {
    // dark は赤の成分だけを見るので、緑で塗ると線と同じ 1 になり、白いすき間だけが目立つ
    const app = await open({ ...BLACK, penSize: 4, minSize: 100, smoothing: 0 });
    await polyline(app, [500, 200], [200, 200], [200, 400], [500, 400], [500, 306]);
    await polyline(app, [500, 200], [500, 294]); // 右の辺に、見た目で約 8px の途切れ
    const drawn = await app.pixels();
    await app.click('layerAdd');
    await app.slide('color', '#00c800');
    await app.press('g');

    await app.stroke([[300, 300, 1]]);
    const filled = await app.pixels('fill');
    near(filled.width(300, 0, 700), 204, 0.6, '線の内側がすき間なく塗られる');
    assert.equal(filled.dark(600, 300), 0, '途切れから漏れない');
    assert.equal(filled.dark(205, 205), 1, '角の奥まで塗られる');
    for (let y = 199; y < 401; y++) assert.equal(filled.dark(300, y), 1, `線との境目 y=${y}`);
    await app.press('Control+z');
    same(await app.pixels(), drawn, '元に戻す');

    await app.page.locator('[data-param=gap]').fill('2');
    await app.stroke([[300, 300, 1]]);
    assert.equal((await app.pixels()).dark(600, 300), 1, '閉じる幅を狭めると漏れる');
    await app.press('Control+z');

    // 線と同じレイヤーを塗っても、線は変わらない
    await app.page.click('#layers li:last-child .name');
    await app.slide('color', '#ffff00');
    await app.stroke([[600, 600, 1]]);
    const same_layer = await app.pixels('fill-same-layer');
    for (let y = 180; y < 420; y++) near(same_layer.dark(300, y), drawn.dark(300, y), 0.005, `線の濃さ y=${y}`);
    await app.done();
  },

  async 選択範囲の中だけに描く() {
    const app = await open({ ...BLACK, penSize: 40, eraserSize: 40, minSize: 100, smoothing: 0 });
    const { page } = app;
    const bar = () => page.isVisible('#selection-bar');
    await app.press('m');
    await app.stroke([[200, 100, 1], [300, 200, 1], [400, 500, 1]]);
    assert.equal(await bar(), true);
    await app.press('b');
    await app.stroke(line(300, 1));
    await app.press('Control+d');
    assert.equal(await bar(), false);
    let p = await app.pixels('selection');
    near(p.ink, 200 * 40, 1, '長方形の中だけに描かれる');
    assert.equal(p.dark(199, 300), 0);
    assert.equal(p.dark(200, 300), 1);
    const inside = p;

    // 選択は履歴で戻せる。戻した選択も効く
    await app.press('Control+z');
    assert.equal(await bar(), true);
    await app.press('Control+Shift+I');
    await app.stroke(line(400, 1));
    await app.press('Control+d');
    near((await app.pixels()).width(300, 350, 450), 0, 0, '反転すると中には描けない');
    near((await app.pixels()).width(500, 350, 450), 40, 0.1, '外には描ける');
    await app.press('Control+z', 'Control+z', 'Control+z');

    // 消しゴム、フィルタ、塗る、消すも中だけに効く
    await app.press('Control+d', 'l');
    const half = [[290, 250], [410, 250], [410, 350], [290, 350], [290, 250]].map(([x, y]) => [x, y, 1]);
    await app.stroke(half);
    await app.press('e');
    await app.stroke(line(300, 1));
    p = await app.pixels();
    assert.deepEqual([p.dark(250, 300), p.dark(350, 300)], [1, 0], '消しゴム');
    await app.press('Control+z');
    await app.filter('color');
    await page.locator('[data-param=brightness]').fill('100');
    await app.press('Enter');
    p = await app.pixels();
    assert.deepEqual([p.dark(250, 300), p.dark(350, 300)], [1, 0], 'フィルタ');
    await app.press('Control+z');
    await app.click('fillSelection');
    p = await app.pixels();
    assert.deepEqual([p.dark(250, 260), p.dark(350, 260)], [0, 1], '塗る');
    await app.press('Control+z', 'Delete');
    p = await app.pixels();
    assert.deepEqual([p.dark(250, 300), p.dark(350, 300)], [1, 0], '消す');
    await app.press('Control+z', 'Control+z');
    same(await app.pixels(), inside, '全部戻すと元どおり');
    await app.done();
  },

  async 選択範囲を広げてぼかす() {
    const app = await open({ ...BLACK, ...BAND });
    const { page } = app;
    await app.press('m');
    await app.drag([300, 200], [500, 400]);
    await app.click('adjustSelection');
    await app.param('selection-params', 'grow', 20);
    // 選んでいない所には色が付く
    const [outside, within] = await app.colors([[100, 300], [400, 300]]);
    assert.ok(outside[0] > outside[2] + 50, `外の色 ${outside}`);
    assert.deepEqual(within, [255, 255, 255]);
    if (shots) await page.screenshot({ path: `${shots}/selection-adjust.png` });
    // 調整している間は、描いたり履歴を動かしたりできない
    await app.press('Control+z', 'Delete');
    assert.equal(await page.isVisible('#selection-panel'), true);
    await app.press('Enter');
    await app.click('fillSelection');
    await app.press('Control+d');
    near((await app.pixels()).ink, 240 * 240, 30 * 30, '広げた所まで塗る');
    await app.press('Control+z', 'Control+z', 'Control+z');

    // 履歴を 1 つ戻すと、調整する前の範囲になっている
    await app.click('adjustSelection');
    await app.param('selection-params', 'blur', 30);
    await app.click('adjustSelectionApply');
    await app.click('fillSelection');
    await app.press('Control+d');
    const soft = await app.pixels('selection-soft');
    near(soft.dark(400, 300), 1, 0, '中');
    near(soft.dark(300, 300), 0.5, 0.05, '境目');
    near(soft.dark(268, 300), 0, 0, '外');
    near(soft.width(400, 100, 500), 200, 1, 'ぼかしても大きさは変わらない');
    await app.press('Control+z', 'Control+z', 'Control+z');

    // 狭めすぎたら適用できず、やめると元の範囲が残る
    await app.click('adjustSelection');
    await app.param('selection-params', 'grow', -100);
    assert.equal(await page.isVisible('#selection-empty'), true);
    assert.equal(await page.isDisabled('#adjustSelectionApply'), true);
    await app.press('Escape');
    await app.click('fillSelection');
    await app.press('Control+d');
    near((await app.pixels()).ink, 200 * 200, 1, 'やめると元のまま');
    await app.done();
  },

  async 選択範囲を足し引きする() {
    const app = await open({ ...BLACK, penSize: 4, minSize: 100, smoothing: 0 });
    /** 選択の中を塗って、どこが選ばれていたかを調べる */
    const selected = async (...points) => {
      await app.click('fillSelection');
      await app.press('Control+d');
      const p = await app.pixels('selection-modes');
      await app.press('Control+z', 'Control+z');
      return points.map(([x, y]) => p.dark(x, y));
    };
    await app.press('m');
    await app.stroke([[100, 100, 1], [300, 300, 1]]);
    await app.stroke([[400, 100, 1], [600, 300, 1]], { modifiers: SHIFT });
    await app.stroke([[250, 150, 1], [450, 250, 1]], { modifiers: ALT });
    assert.deepEqual(await selected([150, 200], [550, 200], [290, 200], [410, 200], [350, 200]), [1, 1, 0, 0, 0]);

    // ボタンでも選べる。押しただけでは、足す・削るのときに選択は消えない
    await app.page.click('[data-mode=add]');
    await app.stroke([[320, 400, 1], [380, 500, 1]]);
    await app.stroke([[700, 600, 1]]);
    assert.deepEqual(await selected([150, 200], [350, 450]), [1, 1]);
    await app.page.click('[data-mode=new]');
    await app.stroke([[700, 600, 1]]);
    assert.equal(await app.page.isVisible('#selection-bar'), false, '新しく: 押しただけなら選択をやめる');

    // 自動選択は、線で囲まれた所を選ぶ
    await app.press('b');
    await polyline(app, [200, 200], [400, 200], [400, 400], [200, 400], [200, 200]);
    await app.press('w');
    await app.stroke([[300, 300, 1]]);
    assert.deepEqual(await selected([300, 300], [203, 203], [500, 300]), [1, 1, 0]);

    // 回転して表示していても、画面に対してまっすぐに選べる
    await app.press('Control+d', '.', '.', 'm');
    await app.stroke([[300, 250, 1], [500, 450, 1]]);
    await app.click('fillSelection');
    await app.press('Control+d');
    const turned = await app.pixels('selection-turned');
    near(turned.width(400, 220, 480), 200, 1.5, '縦');
    near(turned.dark(310, 260), 1, 0.01, '左上の角');
    await app.done();
  },

  async 選んだ所を動かす() {
    const app = await open({ ...BLACK, penSize: 40, minSize: 100, smoothing: 0 });
    await app.stroke(line(200, 1, 100, 300));
    await app.stroke(line(400, 1, 100, 700));
    const before = await app.pixels();
    await app.press('m');
    await app.stroke([[60, 150, 1], [340, 250, 1]]);
    await app.press('v');
    await app.stroke([[200, 200, 1], [250, 300, 1], [350, 400, 1]]); // 2 本目の線の上に重ねる
    await app.stroke([[350, 400, 1], [400, 450, 1], [450, 300, 1]]); // 続けて動かす
    await app.press('Control+d');
    const moved = await app.pixels('moved');
    near(moved.width(200, 150, 250), 0, 0, '元の所は空く');
    near(moved.width(450, 250, 350), 40, 0.1, '動かした先');
    near(moved.width(350, 370, 430), 40, 0.1, '途中で重なった線は無傷');
    near(moved.ink, before.ink, 1, 'インクの量は変わらない');

    await app.press('Control+z', 'Control+z', 'Control+z');
    assert.equal(await app.page.isVisible('#selection-bar'), true);
    await app.press('Control+d');
    same(await app.pixels(), before, '元に戻す');

    // 選んでいなければ全体が動く。いったん紙の外に出しても失われない
    await app.stroke([[400, 300, 1], [400, 500, 1], [400, 650, 1]]);
    near((await app.pixels()).width(200, 500, 700), 40, 0.1, '1 本目だけ紙の中に残る');
    await app.stroke([[400, 650, 1], [400, 500, 1], [400, 300, 1]]);
    same(await app.pixels(), before, '戻すと全部ある');

    // 複製は、選んだ所だけを新しいレイヤーに写す
    await app.press('m');
    await app.stroke([[60, 150, 1], [340, 250, 1]]);
    await app.click('layerCopy');
    await app.press('Control+d');
    await app.page.click('#layers li:last-child .eye');
    await app.settle();
    near((await app.pixels()).ink, 200 * 40 + Math.PI * 400, 15, '1 本目だけの写し');
    await app.done();
  },

  async 混色ブラシで続けて描いても線が抜けない() {
    const app = await open({ ...BLACK, brushes: { mix: { size: 30, minSize: 100, smoothing: 0, params: { paint: 100, density: 100 } } } });
    await app.brush('mix');
    // 前の線の処理を待たずに、色を変えながら次々に描く
    const rows = [100, 160, 220, 280, 340, 400];
    for (const [i, y] of rows.entries()) {
      await app.page.evaluate((v) => {
        const input = document.getElementById('color');
        input.value = v;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }, i % 2 ? '#800000' : '#000000');
      await app.stroke(line(y, 1, 100, 700, 20), { wait: false });
    }
    await app.settle();
    const p = await app.pixels('mix-queue');
    rows.forEach((y, i) => near(p.dark(400, y), i % 2 ? 0.5 : 1, 0.03, `${i + 1} 本目`));
    for (let i = 0; i < rows.length; i++) await app.press('Control+z');
    assert.equal((await app.pixels()).ink, 0, '1 本ずつ元に戻せる');
    assert.equal(await app.page.isDisabled('#undo'), true);
    await app.done();
  },

  async 拡張_ぼかしが正しい濃さになる() {
    const app = await open({ ...BLACK, penSize: 100, minSize: 100 });
    await app.stroke(line(300, 1));
    await app.filter('blur');
    await app.page.locator('[data-param=radius]').fill('20');
    await app.settle();
    const p = await app.pixels();
    near(p.width(400, 150, 450), 100, 1, 'ぼかしてもインクの総量は同じ');
    near(p.dark(400, 250), 0.5, 0.03, '縁はちょうど半分の濃さ');
    assert.ok(p.dark(400, 240) > 0.05 && p.dark(400, 240) < 0.45, '縁の外へなだらかに広がる');
    await app.press('Enter');
    await app.done();
  },

  async 拡張_保存するとすぐ反映される() {
    const files = await serveExtensions('reload', {
      'brushes/pen.ts': brushFile('ペン', 'line(prev ?? point, point);'),
    });
    try {
      const app = await open({ color: '#000000' }, files.url);
      const { page } = app;
      const names = () => page.locator('#brushes button').allTextContents();
      const until = (check, arg) => page.waitForFunction(check, arg, { timeout: 8000 });
      const error = async (pattern) => {
        await until(() => !document.getElementById('extension-errors').hidden);
        await until((p) => new RegExp(p).test(document.getElementById('extension-errors').textContent), pattern);
        return page.textContent('#extension-errors');
      };
      const fixed = () => until(() => document.getElementById('extension-errors').hidden);
      await page.evaluate(() => { window.samePage = true; });
      await app.stroke(line(100, 1));
      near((await app.pixels()).width(400, 50, 150), 20, 0.3, '最初の太さ');

      // 書き換えると、次の線から変わる。R で直前の線にも反映できる
      // 保存した直後に整形ツールが書き直したときのように、続けて 2 回保存しても最後の内容になる
      files.save('brushes/pen.ts', brushFile('途中', ''));
      await page.waitForTimeout(20);
      files.save('brushes/pen.ts', brushFile('太ペン', 'line({ ...(prev ?? point), size: 40 }, { ...point, size: 40 });'));
      await until(() => document.querySelector('#brushes button').textContent === '太ペン');
      near((await app.pixels()).width(400, 50, 150), 20, 0.3, '描いてある線は変わらない');
      await app.press('r');
      near((await app.pixels()).width(400, 50, 150), 40, 0.3, 'R で新しい内容になる');

      // 新しいファイル
      files.save('brushes/dots.ts', brushFile('点々', 'stamp({ ...point, size: 10 });', 'spacing: 40,'));
      await until(() => document.querySelectorAll('#brushes button').length === 2);
      assert.deepEqual((await names()).sort(), ['太ペン', '点々'].sort());

      // 構文の間違い: 前の版のまま描ける
      files.save('brushes/pen.ts', 'export default {{{');
      assert.match(await error('pen.ts'), /pen\.ts/);
      await app.stroke(line(300, 1));
      near((await app.pixels()).width(400, 250, 350), 40, 0.3, '壊れていても前の版で描ける');

      // WGSL の間違い: 拡張の中での行番号が出る
      files.save('brushes/pen.ts', brushFile('ペン', 'line(prev ?? point, point);',
        'shader: `\nfn shade(m: Mark) -> vec4f {\n  return vec4f(m.colour, 1.0);\n}`,'));
      assert.match(await error('colour'), /3 行目「return vec4f\(m\.colour, 1\.0\);」/);
      files.save('brushes/pen.ts', brushFile('ペン', 'line(prev ?? point, point);', 'shader: `fn other() {}`,'));
      assert.match(await error('fn shade'), /「fn shade\(m: Mark\) -> vec4f/);

      // 描画中の例外: 線は捨てられ、アプリは動き続ける
      files.save('brushes/pen.ts', brushFile('ペン', 'if (point.distance > 100) point.missing.oops(); line(prev ?? point, point);'));
      await fixed();
      const before = await app.pixels();
      await app.stroke(line(500, 1));
      assert.match(await error('描画中'), /描画中のエラー/);
      same(await app.pixels(), before, '失敗した線は残らない');

      files.save('brushes/pen.ts', brushFile('ペン', 'line(prev ?? point, point);'));
      await fixed();
      await app.stroke(line(500, 1));
      near((await app.pixels()).width(400, 450, 550), 20, 0.3, '直すと描ける');

      // フィルタは、調整している最中でも新しい内容でかけ直される
      const filter = (body) => `import { defineFilter, slider } from 'ccpaint';\nexport default defineFilter({ name: '試し', params: { a: slider('A', 0, 1, 1) }, shader: \`fn render(p: vec2f) -> vec4f { ${body} }\` });\n`;
      files.save('filters/test.ts', filter('return source(p);'));
      await until(() => document.querySelector('[data-filter=test]'));
      await app.filter('test');
      await page.fill('[data-param=a]', '0.5');
      files.save('filters/test.ts', filter('return source(p) * params.a;'));
      for (let i = 0; i < 40 && (await app.pixels()).dark(400, 500) > 0.6; i++) await app.settle();
      near((await app.pixels()).dark(400, 500), 0.5, 0.01, '保存した内容と今の値でかけ直す');
      await app.press('Escape');

      // ファイルを消す
      files.remove('brushes/pen.ts');
      await until(() => document.querySelectorAll('#brushes button').length === 1);
      assert.deepEqual(await names(), ['点々']);
      assert.equal(await page.evaluate(() => window.samePage), true, 'ページが再読み込みされていない');
      app.problems.length = 0; // わざと起こした間違いの記録
      await app.done();
    } finally {
      await files.close();
    }
  },

  async 以前の設定を引き継ぐ() {
    const app = await open({ ...BLACK, penSize: 23, eraserSize: 57, smoothing: 41, taperIn: 15 });
    const shown = () => app.page.evaluate(() => ['size', 'smoothing', 'taperIn'].map((id) => document.getElementById(`${id}-value`).value));
    assert.deepEqual(await shown(), ['23px', '41', '15px']);
    await app.press('e');
    assert.deepEqual(await shown(), ['57px', '41', '0px']);
    await app.press(']', 'b', '[');
    await app.page.reload();
    await app.page.waitForFunction(() => !['', 'wait'].includes(document.getElementById('canvas').style.cursor));
    assert.deepEqual(await shown(), ['22px', '41', '15px'], '開き直しても残る');
    await app.press('e');
    assert.deepEqual(await shown(), ['62px', '41', '0px'], 'ブラシごとに別々に残る');
    await app.done();
  },

  async 絵から色を拾う() {
    const app = await open({ ...BLACK, penSize: 60, minSize: 100, smoothing: 0 });
    const { page } = app;
    const color = () => page.inputValue('#color');
    await app.slide('color', '#c86432');
    await app.stroke(line(200, 1));
    await app.slide('color', '#2040a0');
    await app.stroke(line(400, 1));
    const drawn = await app.pixels();

    await app.stroke([[400, 200, 1]], { modifiers: ALT });
    assert.equal(await color(), '#c86432', 'Alt を押しながら');
    await app.click('pick');
    assert.equal(await page.getAttribute('#pick', 'aria-pressed'), 'true');
    await app.stroke([[400, 200, 1], [400, 300, 1], [400, 400, 1]]);
    assert.equal(await color(), '#2040a0', 'ボタンを押してから。動かすと最後の所の色になる');
    assert.equal(await page.getAttribute('#pick', 'aria-pressed'), 'false', '1 回で元の道具に戻る');
    same(await app.pixels(), drawn, '拾うだけで絵は変わらない');

    // 半透明に重なった所は、見えているとおりの色になる
    await app.slide('layerOpacity', 50);
    await app.press('i');
    await app.stroke([[400, 200, 1]]);
    assert.match(await color(), /^#e[34]b[12]9[89]$/, `薄くした色 ${await color()}`);
    await app.press('i');
    await app.stroke([[400, 600, 1]]);
    assert.equal(await color(), '#ffffff', '紙の色');
    await app.stroke([[400, 200, 1], [600, 200, 1]]);
    near((await app.pixels()).dark(500, 200), 0, 0.01, '拾った色ですぐ描ける');
    await app.done();
  },

  async 色を作って_使った色とパレットに残す() {
    const app = await open({ ...BLACK, palette: ['#ff0000', '#00ff00'] });
    const { page } = app;
    const colors = (id) => page.locator(`#${id} [data-color]`).evaluateAll((all) => all.map((b) => b.dataset.color));
    await app.stroke(line(100, 1));
    await app.page.click('#palette [data-color="#ff0000"]');
    await app.stroke(line(200, 1));
    await app.page.click('#recent-colors [data-color="#000000"]');
    await app.stroke(line(300, 1));
    assert.deepEqual(await colors('recent-colors'), ['#ff0000', '#000000'], '塗った色が並び、使い直しても動かない');
    await app.press('e');
    await app.stroke(line(100, 1));
    assert.equal((await colors('recent-colors')).length, 2, '消しゴムでは増えない');

    // 四角の右上は、その色相でいちばん鮮やかな色
    await app.click('color-current');
    await app.slide('color-hue', 240);
    const box = await page.locator('#color-field').boundingBox();
    await page.mouse.move(box.x + 50, box.y + 50);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width + 30, box.y - 5, { steps: 3 });
    await page.mouse.up();
    assert.equal(await page.inputValue('#color'), '#0000ff');
    await page.mouse.move(box.x + 50, box.y + 50);
    await page.mouse.down();
    await page.mouse.move(box.x - 5, box.y + box.height + 5);
    assert.equal(await page.inputValue('#color'), '#000000');
    await page.mouse.move(box.x + box.width + 5, box.y - 5);
    await page.mouse.up();
    assert.equal(await page.inputValue('#color'), '#0000ff', '黒を通っても色相を忘れない');
    await page.fill('#color', 'e8582f');
    await page.keyboard.press('Enter');
    assert.equal(await page.inputValue('#color'), '#e8582f');
    await app.click('palette-add');
    assert.deepEqual(await colors('palette'), ['#ff0000', '#00ff00', '#e8582f']);
    await app.click('color-before');
    assert.equal(await page.inputValue('#color'), '#000000', '開いたときの色に戻す');
    await page.keyboard.press('Escape');

    await page.click('#palette [data-color="#00ff00"]');
    await app.click('palette-keep');
    await page.reload();
    await page.waitForFunction(() => !['', 'wait'].includes(document.getElementById('canvas').style.cursor));
    assert.deepEqual(await colors('palette'), ['#ff0000', '#e8582f'], '外した色と足した色が、開き直しても残る');
    assert.deepEqual(await colors('recent-colors'), ['#ff0000', '#000000']);
    await app.done();
  },

  async ブラシの見本とレイヤーの縮小表示() {
    const app = await open({ ...BLACK, penSize: 10 });
    const { page } = app;
    /** 見本や縮小表示に描かれている量。0〜1 */
    const drawn = (selector) => page.$eval(selector, (canvas) => {
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      let sum = 0;
      for (let i = 3; i < data.length; i += 4) sum += data[i];
      return sum / (data.length / 4) / 255;
    });
    for (const id of await page.locator('#brushes button').evaluateAll((all) => all.map((b) => b.dataset.brush))) {
      const amount = await drawn(`[data-brush=${id}] canvas`);
      assert.ok(amount > 0.02 && amount < 0.9, `${id} の見本 ${amount}`);
    }
    const thin = await drawn('[data-brush=pen] canvas');
    await app.slide('size', 100);
    assert.ok(await drawn('[data-brush=pen] canvas') < thin / 2, '設定を変えると見本も変わる');

    await app.slide('size', 900);
    await app.stroke(line(350, 1));
    const full = (await app.pixels()).ink / (800 * 700);
    const shows = (selector, amount) => page.waitForFunction(([s, expected]) => {
      const canvas = document.querySelector(s);
      if (canvas.width < 10) return false;
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      let sum = 0;
      for (let i = 3; i < data.length; i += 4) sum += (data[i] / 255) ** 2; // 濃くしてある分を戻す
      return Math.abs(sum / (data.length / 4) - expected) < 0.01;
    }, [selector, amount], { timeout: 8000 });
    await shows('#layers li canvas', full);
    await app.click('layerAdd');
    await shows('#layers li:first-child canvas', 0);
    await shows('#layers li:last-child canvas', full);
    await app.press('Control+z', 'Control+z');
    await shows('#layers li canvas', 0);
    await app.done();
  },

  async 透明な所は市松模様で見せる() {
    for (const [paperWidth, paperHeight] of [[600, 400], [300, 600]]) {
      const app = await open({ ...BLACK, penSize: 40, minSize: 100, paperWidth, paperHeight });
      const { page } = app;
      await app.press('0');
      await app.stroke(line(350, 1));
      await page.waitForFunction(() => document.querySelector('#layers li canvas').width > 10, null, { timeout: 8000 });
      await app.settle();
      const { x, y, width, height } = await page.locator('#layers li canvas').boundingBox();
      const png = await page.screenshot({ clip: { x, y, width, height } });
      if (shots) writeFileSync(`${shots}/clear-${paperWidth}.png`, await page.screenshot());
      // 枠の中央の高さから少し外れた、線のない行の明るさ
      const row = await page.evaluate(async (b64) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
        c.drawImage(bitmap, 0, 0);
        const { data } = c.getImageData(0, 7, bitmap.width, 1);
        return Array.from({ length: bitmap.width }, (_, i) => data[i * 4]);
      }, png.toString('base64'));
      const count = (level) => row.filter((v) => Math.abs(v - level) < 4).length;
      const shown = Math.min(45, 30 * paperWidth / paperHeight);
      near(count(0xb9), shown / 2, 5, '暗います目');
      near(count(0xe9), shown / 2, 5, '明るいます目');
      near(count(0xb9) + count(0xe9), shown, 3, '絵の範囲だけに出す');
      await app.done();
    }
  },

  async パネルに載せた手では操作しない() {
    const app = await open(BLACK);
    const { page, touch } = app;
    const at = async (selector) => {
      await page.locator(selector).scrollIntoViewIfNeeded();
      const box = await page.locator(selector).boundingBox();
      return [box.x + box.width / 2 - LEFT, box.y + box.height / 2];
    };
    const tap = async (selector) => {
      await touch('touchStart', [await at(selector)]);
      await touch('touchEnd', []);
      await app.settle();
    };
    const layers = () => page.locator('#layers li').count();
    const eye = () => page.innerHTML('#layers li:first-child .eye');
    await tap('#layerAdd');
    assert.equal(await layers(), 2, 'ペンを使うまでは指で押せる');

    await app.stroke(line(300, 1)); // ペンで描く
    const [shown, opacity] = [await eye(), await page.inputValue('#layerOpacity')];
    await tap('#layerAdd');
    await tap('#layers li:first-child .eye');
    await tap('#layerOpacity');
    const [x, y] = await at('#layerOpacity');
    await touch('touchStart', [[x, y]]);
    await touch('touchMove', [[x - 40, y]]);
    await touch('touchEnd', []);
    await app.settle();
    assert.equal(await layers(), 2, 'ペンを使ったら、ボタンは効かない');
    assert.equal(await eye(), shown);
    assert.equal(await page.inputValue('#layerOpacity'), opacity, 'スライダーも動かない');

    // ほかのパネルは指で押せる
    await tap('#useEraser');
    assert.equal(await page.getAttribute('#useEraser', 'aria-pressed'), 'true', '道具は指で押せる');
    await tap('#useInk');

    // 中央に出るボタンで解除でき、次に描くとまた無視する
    const unlock = page.locator('#unlock-touch');
    assert.equal(await unlock.isVisible(), true, '無視したら解除ボタンを出す');
    const shakes = () => unlock.evaluate((e) => e.getAnimations().filter((a) => a.animationName === 'shake').length);
    await unlock.evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)));
    assert.equal(await shakes(), 0, '振動は止まる');
    await unlock.evaluate((e) => {
      e.dataset.shakes = '0';
      e.addEventListener('animationstart', () => e.dataset.shakes++);
    });
    await tap('#layerAdd');
    assert.equal(await unlock.getAttribute('data-shakes'), '1', '触れるたびに振動する');
    await unlock.evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)));
    const [button, side] = [await unlock.boundingBox(), await page.locator('#sidebar').boundingBox()];
    near(button.x + button.width / 2, side.x + side.width / 2, 1, 'パネルの左右の中央');
    near(button.y + button.height / 2, side.y + side.height / 2, 1, 'パネルの上下の中央');
    if (shots) await page.screenshot({ path: `${shots}/unlock-touch.png` });
    await tap('#unlock-touch');
    assert.equal(await unlock.isVisible(), false);
    await tap('#layers li:first-child .eye');
    assert.notEqual(await eye(), shown, '解除すると指で押せる');
    await tap('#layers li:first-child .eye');
    await app.stroke(line(400, 1));
    await tap('#layers li:first-child .eye');
    assert.equal(await eye(), shown, 'ペンで描くと、また無視する');
    await app.stroke(line(450, 1));
    assert.equal(await unlock.isVisible(), false, '描き始めたらボタンを消す');

    // 手を載せたまま、ペンで描ける。パネルもペンで押せる
    const before = (await app.pixels()).ink;
    await touch('touchStart', [await at('#layers')]);
    await app.stroke(line(500, 1));
    await touch('touchEnd', []);
    assert.ok((await app.pixels()).ink > before + 100, '手を載せたまま描ける');
    assert.equal(await unlock.isVisible(), false, '描くために載せた手では、解除ボタンを出さない');
    const [px, py] = await at('#layerAdd');
    for (const type of ['mousePressed', 'mouseReleased']) {
      await app.cdp.send('Input.dispatchMouseEvent', {
        type, x: px + LEFT, y: py, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1, pointerType: 'pen',
      });
    }
    await app.settle();
    assert.equal(await layers(), 3, 'ペンでは押せる');

    // 設定で戻せて、その後にペンを使っても勝手に変わらない
    await app.settings();
    assert.equal(await page.isChecked('#ignorePanelTouch'), true);
    await page.click('#ignorePanelTouch');
    await page.keyboard.press('Escape');
    await app.stroke(line(600, 1));
    await tap('#layerAdd');
    assert.equal(await layers(), 4, '指でも押せるように戻せる');
    await app.done();
  },
  async 道具とパネルの左右を入れ替える() {
    const app = await open(BLACK);
    const { page } = app;
    const box = async (selector) => {
      const { x, width } = await page.locator(selector).boundingBox();
      return [x, x + width];
    };
    const full = WIDTH + LEFT + RIGHT;
    await app.stroke(line(300, 1));
    await app.settings();
    await page.click('#mirrored');
    assert.deepEqual(await box('#sidebar'), [0, RIGHT]);
    assert.deepEqual(await box('#tools'), [full - LEFT, full]);
    const [, menuEnd] = await box('#settings-menu');
    assert.ok(menuEnd <= full - LEFT, '設定は道具の内側に出る');
    if (shots) await page.screenshot({ path: `${shots}/mirrored-menu.png` });
    await page.keyboard.press('Escape');
    await app.settle();

    // 絵はパネルの間に収まったまま。線の端の位置も、パネルとの間で変わらない
    const ink = async (x0, x1) => {
      const png = await page.screenshot({ clip: { x: x0, y: 250, width: x1 - x0, height: 100 } });
      return page.evaluate(async (b64) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
        c.drawImage(bitmap, 0, 0);
        const { data } = c.getImageData(0, 0, bitmap.width, bitmap.height);
        let white = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i] > 250) white++;
        return white / (data.length / 4);
      }, png.toString('base64'));
    };
    assert.ok(await ink(RIGHT + 2, RIGHT + 40) > 0.99, '紙の左端がパネルのすぐ右にある');
    assert.ok(await ink(full - LEFT - 40, full - LEFT - 2) > 0.99, '紙の右端が道具のすぐ左にある');
    assert.ok(await ink(RIGHT + 200, RIGHT + 600) < 0.99, '線が見える');

    // 小窓は、パネルの右に出る
    for (const [button, popup] of [['#color-current', '#color-popover'], ['#brush-current', '#brush-popover'], ['#view-state', '#view-menu'], ['#layer-more', '#layer-menu']]) {
      await page.click(button);
      const [from, to] = await box(popup);
      assert.ok(from >= RIGHT && to <= full - LEFT, `${popup} ${from}〜${to}`);
      if (shots) await page.screenshot({ path: `${shots}/mirrored${popup.replace('#', '-')}.png` });
      await page.keyboard.press('Escape');
    }
    await page.click('[popovertarget=menu]');
    await page.click('#resize');
    await app.settle();
    const [from, to] = await box('#resize-panel');
    assert.ok(from >= RIGHT && to <= full - LEFT);
    const [frameStart, frameEnd] = await page.locator('#resize-frame rect').evaluateAll((all) => {
      const boxes = all.map((r) => r.getBoundingClientRect());
      return [Math.min(...boxes.map((b) => b.left)), Math.max(...boxes.map((b) => b.right))];
    });
    assert.ok(frameStart > to && frameEnd < full - LEFT, `枠がパネルに隠れない ${frameStart}`);
    if (shots) await page.screenshot({ path: `${shots}/mirrored-resize.png` });
    await page.keyboard.press('Escape');

    await app.settings();
    const again = await open({}, url, app.context);
    assert.equal((await again.page.locator('#sidebar').boundingBox()).x, 0, '開き直しても覚えている');
    await again.page.close();
    await page.click('#mirrored');
    assert.deepEqual(await box('#tools'), [0, LEFT], '元に戻せる');
    await app.done();
  },
  async 開く途中の画面を見せない() {
    const context = await browser.newContext({ viewport: { width: WIDTH + LEFT + RIGHT, height: 700 } });
    await context.addInitScript(() => localStorage.setItem('ccpaint.settings', '{"theme":"light"}'));
    const page = await context.newPage();
    let go;
    const gate = new Promise((resolve) => { go = resolve; });
    await page.route('**/src/main.ts*', async (route) => { await gate; await route.continue(); });
    await page.goto(url, { waitUntil: 'commit' });
    await page.waitForSelector('#close-dialog', { state: 'attached' });
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(184, 184, 184)', '初めから選んだ配色');
    assert.equal((await page.locator('#tools').boundingBox()).width, LEFT, '枠は初めから同じ所にある');
    for (const id of ['#tool-list', '#color-row', '#layer-actions', '#view-bar', '#canvas']) {
      assert.equal(await page.isVisible(id), false, id);
    }
    go();
    await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
    assert.deepEqual(await page.evaluate(() => [
      document.querySelector('#brush-current span').textContent !== '',
      document.querySelectorAll('#layers li').length,
      document.getElementById('view-state').textContent !== '',
    ]), [true, 1, true], '中身が揃ってから見せる');
    for (const id of ['#tool-list', '#color-row', '#layer-actions', '#view-bar', '#canvas']) {
      assert.equal(await page.isVisible(id), true, id);
    }

    // 始められないときは、理由が見える
    await context.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
    const broken = await context.newPage();
    await broken.goto(url);
    await broken.waitForSelector('#error', { state: 'visible' });
    assert.match(await broken.textContent('#error'), /WebGPU に対応していません/);
    await context.close();
  },
  async 明るい配色に切り替える() {
    const app = await open({ ...BLACK, paperWidth: 400 });
    const { page } = app;
    await app.press('0');
    const outside = async () => (await app.colors([[20, 350]]))[0];
    const styled = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor.match(/\d+/g).map(Number));
    /** ブラシの見本の、線の明るさ */
    const sample = () => page.locator('#brush-current canvas').evaluate((c) => {
      const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
      const inked = data.findIndex((v, i) => i % 4 === 3 && v > 250);
      return data[inked - 1];
    });
    await app.stroke(line(300, 1, 250, 550));
    assert.deepEqual(await outside(), [61, 61, 61]);
    assert.ok(await sample() > 200);
    const picture = [[400, 300], [400, 200], [300, 300]];
    const before = await app.colors(picture);

    await app.settings();
    await page.click('#lightTheme');
    await app.settle();
    if (shots) await page.screenshot({ path: `${shots}/light-menu.png` });
    await page.keyboard.press('Escape');
    await app.settle();
    const light = await outside();
    assert.ok(light[0] > 150 && light[0] < 220);
    assert.deepEqual(light, await styled(), 'キャンバスの中も、画面の背景と同じ');
    assert.ok(await sample() < 60, '見本は暗い線になる');
    assert.deepEqual(await app.colors(picture), before, '絵の色は変わらない');

    const again = await open({}, url, app.context);
    assert.deepEqual(await again.page.evaluate(() => [document.documentElement.className, document.getElementById('lightTheme').checked]),
      ['light', true], '開き直しても覚えている');
    await again.page.close();
    await app.settings();
    await page.click('#lightTheme');
    await app.settle();
    await page.keyboard.press('Escape');
    await app.settle();
    assert.deepEqual(await outside(), [61, 61, 61], '元に戻せる');
    await app.done();
  },
  async アプリで保存して閉じる() {
    const app = await openApp({ ...BLACK, penSize: 20, minSize: 100 });
    const { page } = app;
    const fake = (act, arg) => page.evaluate(act, arg);
    const calls = (name) => fake((n) => window.fake.calls.filter(([c]) => c === n).map(([, args]) => args), name);
    const path = String.raw`C:\絵\猫 1.ora`;
    await app.stroke(line(200, 1));
    assert.equal(await fake(() => window.fake.modified), true);

    // 閉じようとして、やめる
    await fake(() => window.fake.emit('closing'));
    assert.equal((await calls('closing_received')).length, 1);
    await page.click('#close-dialog button[value=""]');
    assert.equal((await calls('close_window')).length, 0);

    // 保存先を選ばなければ、閉じない
    await fake(() => window.fake.emit('closing'));
    await page.click('#close-dialog button[value=save]');
    await app.settle();
    assert.equal((await calls('close_window')).length, 0);

    // 保存して閉じると、自動保存の控えも残らない。ここまでの間に、もう自動保存されていることもある
    await page.waitForFunction(() => document.getElementById('autosave-state').textContent.includes('自動保存しました'));
    await fake((p) => { window.fake.answers.pick_save = { path: p, name: '猫 1.ora' }; }, path);
    await fake(() => window.fake.emit('closing'));
    await page.click('#close-dialog button[value=save]');
    await page.waitForFunction(() => window.fake.calls.some(([c]) => c === 'close_window'));
    assert.equal(await fake((p) => window.fake.files[p].length > 1000, path), true);
    assert.equal(await fake(() => window.fake.modified), false);
    assert.match(await page.title(), /^猫 1\.ora/);
    const backups = () => fake(() => new Promise((resolve) => {
      indexedDB.open('ccpaint').onsuccess = ({ target: { result } }) => {
        result.transaction('backups').objectStore('backups').count().onsuccess = (e) => resolve(e.target.result);
      };
    }));
    assert.equal(await backups(), 0);

    // 続けて描いて上書き保存する。PNG は同じフォルダから選び始める
    const one = await app.pixels();
    await app.stroke(line(400, 1));
    const two = await app.pixels();
    await app.press('Control+s');
    await page.waitForFunction(() => !window.fake.modified);
    assert.equal((await calls('pick_save')).length, 2);
    await fake(() => { window.fake.answers.pick_save = null; });
    await app.press('Control+Shift+e');
    assert.deepEqual((await calls('pick_save')).at(-1), { title: 'PNG 画像', extension: 'png', name: '猫 1.png', folder: path.slice(0, -'猫 1.ora'.length) });

    // ダブルクリックで渡されたファイルを開く。捨てないと答えたら、そのまま
    await app.stroke(line(500, 1));
    const three = await app.pixels();
    const give = async () => {
      await fake((p) => { window.fake.opened = { path: p, name: '猫 1.ora' }; window.fake.emit('opened'); }, path);
      await app.settle();
    };
    await give();
    assert.equal((await calls('ask')).length, 1);
    same(await app.pixels(), three, '捨てない');
    await fake(() => { window.fake.answers.ask = true; });
    await give();
    await page.waitForFunction(() => !window.fake.modified);
    await app.press('1');
    same(await app.pixels(), two, '保存したとおりに開く');
    assert.ok(one.ink < two.ink);

    // 捨てて閉じると、控えも消える
    await app.stroke(line(600, 1));
    await autosaved(app);
    assert.equal(await backups(), 1);
    const closed = (await calls('close_window')).length;
    await fake(() => window.fake.emit('closing'));
    await page.click('#close-dialog button[value=discard]');
    await page.waitForFunction((n) => window.fake.calls.filter(([c]) => c === 'close_window').length > n, closed);
    assert.equal(await backups(), 0);
    await app.done();
  },

  async アプリで拡張のフォルダを読む() {
    const app = await openApp({ ...BLACK });
    const { page } = app;
    const save = (file, code) => page.evaluate(([f, c]) => {
      if (c === null) delete window.fake.extensions[f];
      else window.fake.extensions[f] = c;
    }, [file, code]);
    const named = (id, name) => page.waitForFunction(([i, n]) =>
      (document.querySelector(`[data-brush="${i}"]`)?.textContent.trim() ?? null) === n, [id, name], { timeout: 8000 });
    await app.stroke(line(200, 1));
    const before = await app.pixels();
    await save('brushes/dots.ts', brushFile('点々', 'line(prev ?? point, point, { size: 5 });'));
    await named('dots', '点々');
    await save('brushes/pen.ts', brushFile('私のペン', 'line(prev ?? point, point);'));
    await named('pen', '私のペン');
    await save('brushes/dots.ts', "import { defineBrush } from 'ccpaint';\nexport default defineBrush({ name: });");
    await page.waitForFunction(() => document.getElementById('extension-errors').textContent.includes('brushes/dots.ts'));
    await named('dots', '点々'); // 直すまでは前の版を使う
    await save('brushes/dots.ts', null);
    await named('dots', null);
    await save('brushes/pen.ts', null);
    await named('pen', 'ペン'); // 標準のペンに戻る
    assert.equal(await page.textContent('#extension-errors'), '');
    same(await app.pixels(), before, '絵は残る');
    assert.equal(await page.isHidden('#resetExtensionFolder'), true);

    // 窓ごと全画面にする
    await page.evaluate(() => { window.fake.answers.toggle_fullscreen = true; });
    await app.press('f');
    assert.equal(await page.getAttribute('#fullscreen', 'aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => document.fullscreenElement), null);
    await app.done();
  },

  async 設定を書き出して読み込む() {
    const app = await open({ ...BLACK });
    const { page } = app;
    await fakeDisk(page);
    await app.slide('size', 700);
    await app.settings();
    await page.click('#mirrored');
    await page.click('#exportSettings');
    await page.waitForFunction(() => document.getElementById('notice').textContent.includes('設定を書き出しました'));
    const saved = await page.evaluate(() => localStorage.getItem('ccpaint.settings'));
    assert.deepEqual(JSON.parse(await readFile(page, 'ccpaint設定.json')), JSON.parse(saved));

    await app.settings();
    await page.click('#mirrored');
    await app.slide('size', 200);
    assert.notEqual(await page.evaluate(() => localStorage.getItem('ccpaint.settings')), saved);
    await page.evaluate(() => { window.openName = 'ccpaint設定.json'; });
    if (!await page.isVisible('#settings-menu')) await app.settings();
    await Promise.all([page.waitForEvent('load'), page.click('#importSettings')]);
    await page.waitForFunction(() => !['', 'wait'].includes(document.getElementById('canvas').style.cursor));
    assert.equal((await page.locator('#sidebar').boundingBox()).x, 0, '配置も戻る');
    assert.deepEqual(JSON.parse(await page.evaluate(() => localStorage.getItem('ccpaint.settings'))), JSON.parse(saved));
    await app.done();
  },

  async 全画面にしても描ける() {
    const app = await open(BLACK);
    const full = () => app.page.evaluate(() => document.fullscreenElement === document.documentElement);
    const pressed = () => app.page.getAttribute('#fullscreen', 'aria-pressed');
    const becomes = (state) => app.page.waitForFunction((s) => (document.fullscreenElement !== null) === s
      && document.getElementById('fullscreen').ariaPressed === String(s), state);
    assert.equal(await pressed(), 'false');
    // 線を引いている間は切り替えない
    await app.page.mouse.move(300, 300);
    await app.page.mouse.down();
    await app.page.mouse.move(360, 300, { steps: 4 });
    await app.page.keyboard.press('f');
    await app.page.mouse.up();
    await app.settle();
    assert.equal(await full(), false, '線の途中');
    await app.press('Control+z');

    await app.page.keyboard.press('f');
    await becomes(true);
    await app.settle();
    await app.stroke(line(600, 1, 100, 400));
    assert.ok((await app.pixels()).ink > 100, '全画面で描ける');
    // 小窓も全画面の上に出る
    await app.page.click('[popovertarget=menu]');
    assert.equal(await app.page.isVisible('#menu'), true);
    await app.page.keyboard.press('Escape');
    await app.click('fullscreen');
    await becomes(false);
    await app.page.keyboard.press('F11');
    await becomes(true);
    // ボタンを通らずに抜けても、表示が合う
    await app.page.evaluate(() => document.exitFullscreen());
    await becomes(false);
    await app.done();
  },
  async メニューの外を押しても描かない() {
    const app = await open(BLACK);
    await app.page.click('[popovertarget=menu]');
    if (shots) await app.page.screenshot({ path: `${shots}/menu.png` });
    await app.stroke(line(600, 1, 400, 700));
    assert.equal(await app.page.isVisible('#menu'), false, '閉じる');
    await app.settings();
    assert.equal(await app.page.isVisible('#menu'), false, '設定と入れ替わる');
    if (shots) await app.page.screenshot({ path: `${shots}/settings.png` });
    await app.stroke(line(650, 1, 400, 780));
    assert.equal(await app.page.isVisible('#settings-menu'), false, '設定も閉じる');
    assert.equal((await app.pixels()).ink, 0);
    // 色の小窓は、閉じる操作がそのまま描き始めになる
    await app.click('color-current');
    await app.stroke(line(600, 1, 100, 400));
    assert.equal(await app.page.isVisible('#color-popover'), false);
    assert.ok((await app.pixels()).ink > 100);
    await app.done();
  },

  async 指の入力では描かない() {
    const app = await open(BLACK);
    await app.page.evaluate(() => {
      const canvas = document.getElementById('canvas');
      const fire = (type, x) => canvas.dispatchEvent(new PointerEvent(type, {
        pointerId: 9, pointerType: 'touch', clientX: x, clientY: 300, button: 0, buttons: 1, bubbles: true,
      }));
      fire('pointerdown', 400); fire('pointermove', 600); fire('pointerup', 600);
    });
    await app.settle();
    assert.equal((await app.pixels()).ink, 0);
    await app.done();
  },
};

/** extensions/ にあるファイルごとに 1 つずつ。新しい拡張も自動で対象になる */
const extensionIds = (kind) => readdirSync(new URL(`../extensions/${kind}`, import.meta.url))
  .filter((name) => name.endsWith('.ts')).map((name) => name.slice(0, -3));

for (const id of extensionIds('brushes')) {
  tests[`拡張_ブラシ_${id}`] = async () => {
    const app = await open(BLACK);
    const choose = async (brush) => {
      const errors = await app.page.textContent('#extension-errors');
      assert.equal(errors, '', '拡張の間違い');
      // 描くブラシと消すブラシは、使っているほうだけが並ぶ
      if (await app.page.locator(`#brushes [data-brush="${brush}"]`).count() === 0) {
        await app.click(await app.page.getAttribute('#useInk', 'aria-pressed') === 'true' ? 'useEraser' : 'useInk');
      }
      await app.brush(brush);
    };
    const wave = Array.from({ length: 60 }, (_, i) =>
      [120 + i * 9, 350 + Math.sin(i / 7) * 120, 0.3 + 0.6 * Math.sin((i / 59) * Math.PI), 40]);
    // 白い紙に描いて何も変わらなければ、消すブラシとみなして塗った所で試す
    await choose(id);
    await app.stroke(wave);
    const erase = await app.page.isDisabled('#redraw') || (await app.pixels()).ink === 0;
    if (!(await app.page.isDisabled('#undo'))) await app.press('Control+z');
    if (erase) {
      await choose('pen');
      await app.slide('size', 1000);
      await app.stroke(line(350, 1));
      await choose(id);
    }
    const before = await app.pixels();
    await app.stroke(wave, { release: false });
    const live = await app.pixels();
    await app.release(...wave.at(-1));
    const after = await app.pixels(`brush-${id}`);
    assert.equal(await app.page.textContent('#extension-errors'), '', '拡張の間違い');
    const change = Math.abs(after.ink - before.ink);
    assert.ok(change > 50, `ほとんど何も描かれない(変化 ${change})`);
    same(live, after, '描いている途中と描き終わり', 2);
    await app.press('r');
    same(await app.pixels(), after, '同じ設定で描き直す', 2);
    await app.press('Control+z');
    same(await app.pixels(), before, '元に戻す');
    await app.done();
  };
}

for (const id of extensionIds('filters')) {
  tests[`拡張_フィルタ_${id}`] = async () => {
    const app = await open({ ...BLACK, penSize: 30, minSize: 100, color: '#c86432' });
    assert.equal(await app.page.textContent('#extension-errors'), '', '拡張の間違い');
    await app.stroke(line(300, 1));
    const before = await app.pixels();
    await app.filter(id);
    // スライダーを端まで動かして、効き目を大きくする
    await app.page.locator('#filter-params input[type=range]').evaluateAll((all) => {
      if (all.length === 0) return;
      all[0].value = all[0].max;
      all[0].dispatchEvent(new Event('input', { bubbles: true }));
    });
    await app.settle();
    const preview = await app.pixels(`filter-${id}`);
    assert.ok(preview.gray.some((v, i) => v !== before.gray[i]), '見た目が変わらない');
    await app.stroke(line(500, 1));
    same(await app.pixels(), preview, '調整中に描けてしまう');
    await app.press('Escape');
    same(await app.pixels(), before, 'やめると元に戻る');

    await app.filter(id);
    await app.click('filterApply');
    const applied = await app.pixels();
    await app.press('Control+z');
    same(await app.pixels(), before, '元に戻す');
    await app.press('Control+y');
    same(await app.pixels(), applied, 'やり直す');
    await app.press('Control+z');

    // 調整レイヤーにもなるなら、下に描いて変わった所だけの計算が、全体の計算と一致する
    if (await app.page.locator(`#adjustments [data-adjust=${id}]`).count() > 0) {
      await app.layerMenu(`[data-adjust=${id}]`);
      await app.select('レイヤー 1');
      await app.stroke(line(500, 1));
      const partial = await app.pixels();
      await app.page.click('#layers li:first-child .eye');
      await app.page.click('#layers li:first-child .eye');
      await app.settle();
      same(await app.pixels(), partial, '周りの画素を読んでいる(colorOnly にできない)');
    }
    await app.done();
  };
}

let failed = 0;
try {
  // 互いに独立なので、CPU を使い切らない範囲で並行に流す
  const only = new RegExp(process.argv[2] ?? "");
  const queue = Object.entries(tests).filter(([name]) => only.test(name));
  await Promise.all(Array.from({ length: Math.max(2, Math.floor(availableParallelism() / 2)) }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [name, run] = next;
      const began = performance.now();
      try {
        await run();
        console.log(`✓ ${name} (${Math.round(performance.now() - began)}ms)`);
      } catch (error) {
        failed++;
        console.log(`✗ ${name}\n${error.stack}`);
      }
    }
  }));
} finally {
  await browser.close();
  await server.close();
}
process.exitCode = failed ? 1 : 0;

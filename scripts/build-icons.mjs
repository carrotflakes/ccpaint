// public/icon.svg から、Windows アプリ用の icon.png と icon.ico を作る。
// 使い方: node scripts/build-icons.mjs(アイコンの絵を変えたときだけ)
import { readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const root = new URL('../', import.meta.url);
const svg = await readFile(new URL('public/icon.svg', root), 'utf8');
const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;

const browser = await chromium.launch({ channel: 'chromium' });
const page = await browser.newPage();
const render = async (size) => {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>body{margin:0}img{display:block}</style><img src="${src}" width="${size}" height="${size}">`);
  return page.screenshot({ omitBackground: true });
};

// Tauri は先頭の 1 枚をウィンドウのアイコンに使うので、64 を先に置く
const sizes = [64, 16, 20, 24, 32, 40, 48, 256];
const images = [];
for (const size of sizes) images.push(await render(size));
await writeFile(new URL('src-tauri/icons/icon.png', root), await render(256));
await browser.close();

const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(sizes.length, 4);
let offset = head.length;
sizes.forEach((size, i) => {
  const at = 6 + 16 * i;
  head[at] = head[at + 1] = size % 256; // 256 は 0 と書く決まり
  head.writeUInt16LE(1, at + 4);
  head.writeUInt16LE(32, at + 6);
  head.writeUInt32LE(images[i].length, at + 8);
  head.writeUInt32LE(offset, at + 12);
  offset += images[i].length;
});
await writeFile(new URL('src-tauri/icons/icon.ico', root), Buffer.concat([head, ...images]));

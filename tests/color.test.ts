import { expect, test } from 'vitest';
import { hexToHsv, hsvToHex, normalizeHex } from '../src/color';

test('RGB と HSV を行き来しても色が変わらない', () => {
  for (let r = 0; r < 256; r += 15) {
    for (let g = 0; g < 256; g += 15) {
      for (let b = 0; b < 256; b += 15) {
        const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
        expect(hsvToHex(hexToHsv(hex))).toBe(hex);
      }
    }
  }
});

test('色相の代表値', () => {
  expect(hexToHsv('#ff0000')).toEqual({ h: 0, s: 1, v: 1 });
  expect(hexToHsv('#00ff00')).toEqual({ h: 120, s: 1, v: 1 });
  expect(hexToHsv('#0000ff')).toEqual({ h: 240, s: 1, v: 1 });
  expect(hsvToHex({ h: 360, s: 1, v: 1 })).toBe('#ff0000');
});

test('入力された文字を色に直す', () => {
  expect(normalizeHex(' E8582F ')).toBe('#e8582f');
  expect(normalizeHex('#abc')).toBe('#aabbcc');
  for (const text of ['', '#12', '#12345g', 'red', '#1234567']) expect(normalizeHex(text)).toBeNull();
});

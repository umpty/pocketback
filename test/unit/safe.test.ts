import { expect, test } from 'vitest';
import { archivePath, fileName, printable, readable } from '../../src/safe.ts';
import { blobOnly } from '../../src/trusted.ts';

test('invisible and direction changing characters are written out', () => {
  expect(printable('a\u202eb\u0007c\u200bd')).toBe('a\\u{202e}b\\u{7}c\\u{200b}d');
  expect(printable('plain \u00e9 \u4e2d')).toBe('plain \u00e9 \u4e2d');
});

test('text keeps its line breaks and tabs', () => {
  expect(readable('a\nb\tc\r\nd\u202e')).toBe('a\nb\tc\n\nd\\u{202e}');
});

test('a name never holds a folder, a hidden start or what systems refuse', () => {
  expect(fileName('Documents/../../etc/pass:wd')).toBe('pass_wd');
  expect(fileName('.hidden')).toBe('_hidden');
  expect(fileName('')).toBe('file');
  expect(fileName('a'.repeat(500)).length).toBe(200);
});

test('a path in an archive cannot climb out of it', () => {
  expect(archivePath('Domain', '../../x/./y\\z')).toBe('Domain/x/y_z');
  expect(archivePath('Domain', '/abs/path')).toBe('Domain/abs/path');
});

test('only a blob address may start a script', () => {
  expect(blobOnly('blob:http://localhost/1234')).toBe('blob:http://localhost/1234');
  expect(() => blobOnly('https://example.invalid/x.js')).toThrow(TypeError);
  expect(() => blobOnly('data:text/javascript,1')).toThrow(TypeError);
});

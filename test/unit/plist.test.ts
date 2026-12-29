import { expect, test } from 'vitest';
import { dictionary, parsePlist, Uid, type Value } from '../../src/plist.ts';
import { BackupError } from '../../src/problem.ts';
import { binaryPlist, xmlPlist } from '../support/plist-write.ts';
import { bytesOf } from './support.ts';

const sample = new Map<string, Value>([
  ['text', 'na\u00efve \u4e2d'],
  ['plain', 'abc'],
  ['long', 'x'.repeat(300)],
  ['number', 70000],
  ['big', 2 ** 40],
  ['flag', true],
  ['off', false],
  ['nothing', null],
  ['data', Uint8Array.of(1, 2, 3)],
  ['when', new Date('2026-12-12T10:00:00Z')],
  ['list', [1, 'two', [3]]],
  ['inner', new Map([['uid', new Uid(7)]])],
]);

test('a binary list reads back as it was written', () => {
  const read = dictionary(parsePlist(binaryPlist(sample)));
  expect(read.get('text')).toBe('na\u00efve \u4e2d');
  expect(read.get('long')).toBe('x'.repeat(300));
  expect(read.get('number')).toBe(70000);
  expect(read.get('big')).toBe(2 ** 40);
  expect(read.get('flag')).toBe(true);
  expect(read.get('off')).toBe(false);
  expect(read.get('nothing')).toBeNull();
  expect(read.get('data')).toEqual(Uint8Array.of(1, 2, 3));
  expect(read.get('when')).toEqual(new Date('2026-12-12T10:00:00Z'));
  expect(read.get('list')).toEqual([1, 'two', [3]]);
  expect(dictionary(read.get('inner')).get('uid')).toEqual(new Uid(7));
});

test('an XML list reads back with every kind of value', () => {
  const xml = new Map<string, Value>([
    ['name', 'A & B <c>'],
    ['count', 5],
    ['ratio', 1.5],
    ['yes', true],
    ['no', false],
    ['bytes', Uint8Array.of(9, 8)],
    ['when', new Date('2026-01-02T03:04:05Z')],
    ['empty', []],
    ['list', ['a', 'b']],
    ['sub', new Map([['k', 'v']])],
  ]);
  const read = dictionary(parsePlist(bytesOf(xmlPlist(xml))));
  expect(read.get('name')).toBe('A & B <c>');
  expect(read.get('count')).toBe(5);
  expect(read.get('ratio')).toBe(1.5);
  expect(read.get('yes')).toBe(true);
  expect(read.get('no')).toBe(false);
  expect(read.get('bytes')).toEqual(Uint8Array.of(9, 8));
  expect(read.get('when')).toEqual(new Date('2026-01-02T03:04:05Z'));
  expect(read.get('empty')).toEqual([]);
  expect(read.get('list')).toEqual(['a', 'b']);
  expect(dictionary(read.get('sub')).get('k')).toBe('v');
});

test('XML entities, empty elements and comments are read', () => {
  const text =
    '<?xml version="1.0"?><!-- note --><plist version="1.0"><dict><key>a</key><string>&#65;&#x42;&lt;</string><key>b</key><string/><key>c</key><dict/><key>d</key><array/></dict></plist>';
  const read = dictionary(parsePlist(bytesOf(text)));
  expect(read.get('a')).toBe('AB<');
  expect(read.get('b')).toBe('');
  expect(read.get('c')).toEqual(new Map());
  expect(read.get('d')).toEqual([]);
});

function refuses(bytes: Uint8Array): void {
  expect(() => parsePlist(bytes)).toThrow(BackupError);
}

const damagedLists: readonly [string, () => Uint8Array][] = [
  ['a binary list cut short', () => binaryPlist(sample).slice(0, 20)],
  [
    'a binary list without its end',
    () => binaryPlist(sample).slice(0, binaryPlist(sample).length - 1),
  ],
  ['text that is no list', () => bytesOf('not a list')],
  ['a key without a value', () => bytesOf('<plist><dict><key>a</key></dict></plist>')],
  ['an unknown element', () => bytesOf('<plist><wat/></plist>')],
  ['a number that is no number', () => bytesOf('<plist><integer>x</integer></plist>')],
  ['a date that is no date', () => bytesOf('<plist><date>never</date></plist>')],
  ['data that is no data', () => bytesOf('<plist><data>%%%</data></plist>')],
  ['a string that is not closed', () => bytesOf('<plist><string>open')],
  ['a dictionary without keys', () => bytesOf('<plist><dict><string>x</string></dict></plist>')],
  [
    'elements nested too deep',
    () => bytesOf(`<plist>${'<array>'.repeat(200)}${'</array>'.repeat(200)}</plist>`),
  ],
];

test.each(damagedLists)('%s is refused and not read as empty', (_, make) => {
  expect(() => parsePlist(make())).toThrow(BackupError);
});

test('a list that points outside itself or loops is refused', () => {
  const good = binaryPlist(new Map([['a', 1]]));
  const trailer = good.length - 32;
  const broken = good.slice();
  broken[trailer + 15] = 200;
  refuses(broken);
  const loop = good.slice();
  const table = new DataView(loop.buffer).getUint32(trailer + 28);
  const first = new DataView(loop.buffer).getUint32(table);
  expect(loop[first]).toBe(0xd1);
  loop[first + 1] = 0;
  loop[first + 2] = 0;
  refuses(loop);
});

test('a list that expands by sharing is refused', () => {
  const layers = 30;
  const out = [...bytesOf('bplist00')];
  const offsets: number[] = [];
  for (let index = 0; index < layers; index += 1) {
    offsets.push(out.length);
    out.push(0xa2, index + 1, index + 1);
  }
  offsets.push(out.length);
  out.push(0x09);
  const table = out.length;
  out.push(...offsets);
  const trailer = new Uint8Array(32);
  trailer[6] = 1;
  trailer[7] = 1;
  trailer[15] = layers + 1;
  trailer[31] = table;
  expect(() => parsePlist(Uint8Array.from([...out, ...trailer]))).toThrow(BackupError);
});

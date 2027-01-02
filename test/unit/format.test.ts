import { expect, test } from 'vitest';
import { find, make } from '../../src/dom.ts';
import { bytes, count, day, month, plural, when } from '../../src/format.ts';

test('dates, months, counts and sizes are written for people', () => {
  expect(when(null)).toBe('');
  expect(when(undefined)).toBe('');
  expect(when(Date.UTC(2026, 11, 12, 10))).not.toBe('');
  expect(day(undefined)).toBe('');
  expect(day(new Date('2026-12-12T10:00:00Z'))).toContain('2026');
  expect(day(Date.UTC(2026, 0, 1))).toContain('2026');
  expect(month('2026-03')).toBe('March 2026');
  expect(month('unknown')).toBe('Unknown date');
  expect(count(1234567)).toMatch(/1.234.567/);
  expect(plural(1, 'file', 'files')).toBe('file');
  expect(plural(0, 'file', 'files')).toBe('files');
  expect(plural(2, 'file', 'files')).toBe('files');
  expect(bytes(0)).toBe('0 B');
  expect(bytes(1500)).toMatch(/1.5 KB/);
  expect(bytes(5_000_000_000_000_000)).toMatch(/TB/);
});

test('an element is made from text and attributes only', () => {
  const made = make(
    'p',
    { id: 'x', hidden: true, title: undefined, 'data-a': 'b' },
    'one ',
    make('b', {}, '<script>'),
  );
  expect(made.outerHTML).toBe('<p id="x" hidden="" data-a="b">one <b>&lt;script&gt;</b></p>');
  document.body.replaceChildren(made);
  expect(find('#x', HTMLParagraphElement)).toBe(made);
  expect(() => find('#y', HTMLParagraphElement)).toThrow();
  expect(() => find('b', HTMLParagraphElement)).toThrow();
});

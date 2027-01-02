import { expect, test } from 'vitest';
import { backupsIn, sizeWarning, whereLine } from '../../src/folder.ts';

function file(path: string): File {
  const made = new File(['x'], path.slice(path.lastIndexOf('/') + 1));
  Object.defineProperty(made, 'webkitRelativePath', { value: path });
  return made;
}

const id = 'a'.repeat(40);

test('the backup folder itself is found with its main files and its shards only', () => {
  const found = backupsIn([
    file(`B/Manifest.plist`),
    file('B/Manifest.db'),
    file('B/Info.plist'),
    file('B/Status.plist'),
    file(`B/aa/${id}`),
    file('B/notes.txt'),
    file('B/aa/short'),
    file('B/deep/er/file'),
  ]);
  expect(found).toHaveLength(1);
  expect(found[0]?.name).toBe('B');
  expect(found[0]?.files.map(([path]) => path).sort()).toEqual([
    'Info.plist',
    'Manifest.db',
    'Manifest.plist',
    'Status.plist',
    `aa/${id}`,
  ]);
});

test('a folder that holds several backups lists each of them', () => {
  const found = backupsIn([
    file('All/one/Manifest.plist'),
    file(`All/one/aa/${id}`),
    file('All/two/Manifest.db'),
    file(`All/two/aa/${id}`),
  ]);
  expect(found.map((backup) => backup.name)).toEqual(['one', 'two']);
  expect(found.every((backup) => backup.files.length >= 2)).toBe(true);
});

test('a folder without a backup in it still goes on, so that the page can say what is wrong', () => {
  const found = backupsIn([file('Photos/a.jpg')]);
  expect(found).toHaveLength(1);
  expect(found[0]?.files).toEqual([]);
  const flat = backupsIn([new File(['x'], 'Manifest.plist'), new File(['x'], id)]);
  expect(flat[0]?.name).toBe('Backup');
  expect(flat[0]?.files).toHaveLength(2);
  expect(backupsIn([])).toHaveLength(1);
});

test('a backup of more than 50,000 files is warned about, a smaller one is not', () => {
  expect(sizeWarning(50_000)).toBe('');
  expect(sizeWarning(50_001)).toContain('50,001 files');
  expect(sizeWarning(100_000)).toContain('3 GB');
});

test('the page says where a backup is on the system it runs on, in the words of that system', () => {
  expect(whereLine('MacIntel')).toContain('Shift-Command-G');
  expect(whereLine('MacIntel')).toContain('~/Library/Application Support/MobileSync/Backup');
  expect(whereLine('MacIntel')).not.toContain('APPDATA');
  expect(whereLine('Win32')).toContain('%APPDATA%\\Apple Computer\\MobileSync\\Backup');
  expect(whereLine('Win32')).toContain('%USERPROFILE%\\Apple\\MobileSync\\Backup');
  expect(whereLine('Linux x86_64')).toContain('MobileSync');
});

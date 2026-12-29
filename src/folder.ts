export type Found = { readonly name: string; readonly files: readonly (readonly [string, File])[] };

const top = new Set(['Info.plist', 'Manifest.plist', 'Manifest.db', 'Status.plist']);
const shard = /^[0-9a-f]{2}\/[0-9a-f]{40}$/;
const flat = /^[0-9a-f]{40}$/;

function relative(file: File): string {
  return file.webkitRelativePath === '' ? file.name : file.webkitRelativePath;
}

/** Finds the backups in what the user picked: the backup folder itself, or a folder that holds some. */
export function backupsIn(list: Iterable<File>): Found[] {
  const all = [...list].map((file): [string, File] => [relative(file), file]);
  const roots = new Set<string>();
  for (const [path] of all) {
    const at = path.lastIndexOf('/');
    if (path.slice(at + 1) === 'Manifest.plist' || path.slice(at + 1) === 'Manifest.db') {
      roots.add(at < 0 ? '' : path.slice(0, at));
    }
  }
  if (roots.size === 0) {
    const first = all[0]?.[0] ?? '';
    roots.add(first.includes('/') ? first.slice(0, first.indexOf('/')) : '');
  }
  return [...roots].sort().map((root) => {
    const prefix = root === '' ? '' : `${root}/`;
    const files: [string, File][] = [];
    for (const [path, file] of all) {
      if (path.startsWith(prefix)) {
        const rest = path.slice(prefix.length);
        if (top.has(rest) || shard.test(rest) || flat.test(rest)) {
          files.push([rest, file]);
        }
      }
    }
    return { name: root === '' ? 'Backup' : root.slice(root.lastIndexOf('/') + 1), files };
  });
}

export const manyFiles = 50_000;

/** A warning for a backup of so many files that the browser itself needs a great deal of memory. */
export function sizeWarning(files: number): string {
  return files > manyFiles
    ? `This backup has ${files.toLocaleString('en')} files. The browser needs about 3 GB of memory for 100,000 files, so use a computer with enough free memory.`
    : '';
}

const hidden = /(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;
const keptInText = /(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

function shown(character: string): string {
  return `\\u{${(character.codePointAt(0) ?? 0).toString(16)}}`;
}

/** A name with every control, invisible and direction changing character written out, so it cannot deceive the reader. */
export function printable(value: string): string {
  return value.replace(hidden, shown);
}

/** Text of a message: line breaks and tabs stay, everything else that is invisible is written out. */
export function readable(value: string): string {
  return [...value]
    .map((character) =>
      character === '\n' || character === '\t'
        ? character
        : character === '\r'
          ? '\n'
          : keptInText.test(character)
            ? shown(character)
            : character,
    )
    .join('');
}

/** A name for a file in an archive or on disk. It never holds a folder part, nothing hidden and nothing a system refuses. */
export function fileName(value: string): string {
  const last =
    value
      .split('/')
      .filter((part) => part !== '')
      .pop() ?? '';
  const clean = printable(last)
    .replace(/[\\:*?"<>|]/g, '_')
    .replace(/^\.+/, '_');
  return (clean === '' ? 'file' : clean).slice(0, 200);
}

/** A path inside an archive: each part is cleaned, and none can climb out of the folder. */
export function archivePath(domain: string, path: string): string {
  const parts = [domain, ...path.split('/')].filter(
    (part) => part !== '' && part !== '.' && part !== '..',
  );
  return parts
    .map((part) =>
      printable(part)
        .replace(/[\\:*?"<>|]/g, '_')
        .slice(0, 200),
    )
    .join('/');
}

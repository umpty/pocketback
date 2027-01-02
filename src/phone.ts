/** A phone number dialled from abroad, or the home way of dialling it. `local` has no country code and no leading 0. */
type Phone = { readonly abroad: boolean; readonly digits: string; readonly local: string };

/** The country codes of two digits. 1 and 7 are codes of one digit, every other code has three. */
const twoDigits = new Set(
  '20 27 30 31 32 33 34 36 39 40 41 43 44 45 46 47 48 49 51 52 53 54 55 56 57 58 60 61 62 63 64 65 66 81 82 84 86 90 91 92 93 94 95 98'.split(
    ' ',
  ),
);

function codeLength(digits: string): number {
  return digits.startsWith('1') || digits.startsWith('7')
    ? 1
    : twoDigits.has(digits.slice(0, 2))
      ? 2
      : 3;
}

/** Reads a number. Short codes, numbers without an area code and names that hold digits are none. */
function phone(written: string): Phone | undefined {
  const parts = /^(\+|00)?([\d().-]+)$/.exec(written.replace(/[\s\p{Cf}]/gu, ''));
  if (parts === null) {
    return undefined;
  }
  const abroad = parts[1] !== undefined;
  // In "+44 (0)20" the 0 is only dialled at home.
  const digits = (abroad ? (parts[2] ?? '').replace('(0)', '') : (parts[2] ?? '')).replace(
    /\D/g,
    '',
  );
  const local = abroad ? digits.slice(codeLength(digits)) : digits.replace(/^0/, '');
  return (abroad ? digits.length : local.length) >= 8 ? { abroad, digits, local } : undefined;
}

type Index = Map<string, Set<string>>;

function add(index: Index, key: string, name: string): void {
  const names = index.get(key) ?? new Set<string>();
  names.add(name);
  index.set(key, names);
}

/**
 * Finds the contact of a number. Two numbers are the same when both are written in full and are equal,
 * or when the home way of one is the other without its country code.
 */
export function phoneBook(
  contacts: Iterable<readonly [string, string]>,
): (number: string) => string[] {
  const full: Index = new Map();
  const abroad: Index = new Map();
  const home: Index = new Map();
  for (const [written, name] of contacts) {
    const number = phone(written);
    if (number?.abroad === true) {
      add(full, number.digits, name);
      add(abroad, number.local, name);
    } else if (number !== undefined) {
      add(home, number.local, name);
    }
  }
  return (written) => {
    const number = phone(written);
    if (number === undefined) {
      return [];
    }
    const found = number.abroad
      ? [full.get(number.digits), home.get(number.local)]
      : [home.get(number.local), abroad.get(number.local)];
    return [...new Set(found.flatMap((names) => [...(names ?? [])]))];
  };
}

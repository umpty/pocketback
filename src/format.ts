const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const days = new Intl.DateTimeFormat(undefined, { dateStyle: 'long' });
const months = new Intl.DateTimeFormat(undefined, {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
const numbers = new Intl.NumberFormat();

export function when(milliseconds: number | null | undefined): string {
  return milliseconds === null || milliseconds === undefined ? '' : dates.format(milliseconds);
}

export function day(milliseconds: number | Date | undefined): string {
  return milliseconds === undefined ? '' : days.format(milliseconds);
}

export function month(key: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(key);
  return match === null
    ? 'Unknown date'
    : months.format(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
}

export function count(value: number): string {
  return numbers.format(value);
}

export function plural(value: number, one: string, more: string): string {
  return value === 1 ? one : more;
}

export function bytes(value: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let unit = 0;
  while (size >= 1000 && unit < units.length - 1) {
    size /= 1000;
    unit += 1;
  }
  return `${unit === 0 ? numbers.format(size) : numbers.format(Math.round(size * 10) / 10)} ${units[unit]}`;
}

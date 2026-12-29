/** The only address a script may start from is a blob that this page made for its own worker. */
export function blobOnly(url: string): string {
  if (url.startsWith('blob:')) {
    return url;
  }
  throw new TypeError('Only the worker of this page may start.');
}

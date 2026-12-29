const marker = [0x84, 0x01, 0x2b];
const largestText = 1_000_000;
const searchWindow = 512;
const signature = 'streamtyped';

/**
 * The text of a message that is kept in the newer typed stream form: the first typed string after the header.
 * Everything it does not know gives no text, so the message stays marked as not read.
 */
export function streamText(bytes: Uint8Array): string | undefined {
  if (bytes.length < 16 || bytes[0] !== 4 || bytes[1] !== signature.length) {
    return undefined;
  }
  const head = new TextDecoder().decode(bytes.subarray(2, 2 + signature.length));
  if (head !== signature) {
    return undefined;
  }
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const stop = Math.min(bytes.length - marker.length, 2 + signature.length + searchWindow);
  for (let at = 2 + signature.length; at < stop; at += 1) {
    if (marker.every((byte, step) => bytes[at + step] === byte)) {
      let start = at + marker.length;
      let length = bytes[start] ?? 0x80;
      start += 1;
      if (length === 0x81 && start + 2 <= bytes.length) {
        length = data.getUint16(start, true);
        start += 2;
      } else if (length === 0x82 && start + 4 <= bytes.length) {
        length = data.getUint32(start, true);
        start += 4;
      } else if (length >= 0x80) {
        return undefined;
      }
      if (length > largestText || start + length > bytes.length) {
        return undefined;
      }
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(
          bytes.subarray(start, start + length),
        );
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

const UTF8_ENCODER = new TextEncoder();

/**
 * UTF-8 byte length of `value`. Uses `TextEncoder` (not `Buffer`) so this stays
 * callable from browser-hosted surfaces, not just Node.
 *
 * Use the same UTF-8 byte count for size gates and budget estimates.
 */
export function utf8ByteLength(value: string): number {
  return UTF8_ENCODER.encode(value).length;
}

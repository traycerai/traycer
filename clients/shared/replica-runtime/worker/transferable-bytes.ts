/*
 * Transfer whole ArrayBuffers to avoid copying large payloads. Transferring
 * a partial view's buffer would expose neighbouring bytes and silently leave
 * sibling views on the sender with zero length. Copy that window first.
 * Copy shared memory too. SharedArrayBuffer cannot transfer, and cloning it
 * by reference would allow writes outside the replica's transactions.
 */

/**
 * Post the returned bytes with their transfer list, even on the copy path.
 * Treat the input as consumed either way since transfer can detach it.
 */
export interface TransferableBytes {
  readonly bytes: Uint8Array;
  readonly transfer: readonly ArrayBuffer[];
}

/** The receiver gets exactly [byteOffset, byteOffset + byteLength). */
export function takeBytesForTransfer(bytes: Uint8Array): TransferableBytes {
  const buffer = bytes.buffer;
  if (
    buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === buffer.byteLength
  ) {
    return { bytes, transfer: [buffer] };
  }
  const owned = new ArrayBuffer(bytes.byteLength);
  const copy = new Uint8Array(owned);
  copy.set(bytes);
  return { bytes: copy, transfer: [owned] };
}

/**
 * Two fields may share a buffer. Duplicate transfers make postMessage reject
 * the entire message with DataCloneError.
 */
export function mergeTransferLists(
  parts: readonly TransferableBytes[],
): readonly ArrayBuffer[] {
  const seen = new Set<ArrayBuffer>();
  for (const part of parts) {
    for (const buffer of part.transfer) {
      seen.add(buffer);
    }
  }
  return [...seen];
}

/** Reuse an explicit empty list so each post must account for ownership. */
export const NO_TRANSFER: readonly ArrayBuffer[] = Object.freeze([]);

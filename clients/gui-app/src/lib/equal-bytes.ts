export function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left === right ||
    (left.length === right.length &&
      left.every((byte, index) => byte === right[index]))
  );
}

import { Buffer } from "node:buffer";

// Node's base64 decoder skips characters it does not know; only a value that
// re-encodes to itself is standard base64.
export function decodeCanonicalBase64(value: string): Buffer | null {
  if (value.length === 0) return null;
  const decoded = Buffer.from(value, "base64");
  return decoded.toString("base64") === value ? decoded : null;
}

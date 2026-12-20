export const CONNECTOR_RETURN_SCHEME = "traycer-staging";
export const CONNECTOR_RETURN_CONFIG = {
  environment: "staging",
  returnScheme: CONNECTOR_RETURN_SCHEME,
} as const;
export const CONNECTOR_RETURN_ATTEMPT_ID =
  "1a7f3bc2-5d94-4a6e-8b21-395512345601";

const ATTEMPT_BYTES = Uint8Array.from([
  0x1a, 0x7f, 0x3b, 0xc2, 0x5d, 0x94, 0x4a, 0x6e, 0x8b, 0x21, 0x39, 0x55, 0x12,
  0x34, 0x56, 0x01,
]);

function base64Url(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function connectorReturnUrl(receiptByte: number): string {
  const bytes = new Uint8Array(48);
  bytes.set(ATTEMPT_BYTES);
  bytes.fill(receiptByte, ATTEMPT_BYTES.length);
  return `${CONNECTOR_RETURN_SCHEME}://connector/return#${base64Url(bytes)}`;
}

export function connectorReturnDelivery(receiptByte: number): {
  readonly attemptId: string;
  readonly receipt: string;
} {
  return {
    attemptId: CONNECTOR_RETURN_ATTEMPT_ID,
    receipt: base64Url(new Uint8Array(32).fill(receiptByte)),
  };
}

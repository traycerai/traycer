import { describe, expect, it } from "vitest";
import { parseConnectorReturn } from "../connector-return";

const ATTEMPT_ID = "550e8400-e29b-41d4-a716-446655440000";
const RECEIPT_BYTES = Uint8Array.from({ length: 32 }, (_, index) => index + 1);

function encodedReceiptWithPadding(): string {
  return btoa(String.fromCharCode(...RECEIPT_BYTES))
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function encodedReturn(): string {
  const attempt = ATTEMPT_ID.replace(/-/g, "").match(/../g);
  if (attempt === null) throw new Error("invalid test UUID");
  const bytes = Uint8Array.from([
    ...attempt.map((byte) => Number.parseInt(byte, 16)),
    ...RECEIPT_BYTES,
  ]);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

describe("parseConnectorReturn", () => {
  it("parses the strict transport value into the UUID and opaque receipt", () => {
    const fragment = encodedReturn();
    const paddedReceipt = encodedReceiptWithPadding();
    const delivery = parseConnectorReturn(
      `traycer://connector/return#${fragment}`,
      "traycer",
    );

    expect(paddedReceipt).toMatch(/^[A-Za-z0-9_-]{43}=$/);
    expect(delivery).toEqual({
      attemptId: ATTEMPT_ID,
      receipt: paddedReceipt.slice(0, -1),
    });
  });

  it.each([
    ["wrong version", "550e8400-e29b-11d4-a716-446655440000"],
    ["wrong variant", "550e8400-e29b-41d4-6716-446655440000"],
  ])("rejects a UUID with %s", (_label, uuid) => {
    const attempt = uuid.replace(/-/g, "").match(/../g);
    if (attempt === null) throw new Error("invalid test UUID");
    const bytes = Uint8Array.from([
      ...attempt.map((byte) => Number.parseInt(byte, 16)),
      ...RECEIPT_BYTES,
    ]);
    const fragment = btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(
      parseConnectorReturn(`traycer://connector/return#${fragment}`, "traycer"),
    ).toBeNull();
  });

  it.each([
    ["wrong host", "traycer://other/return"],
    ["wrong path", "traycer://connector/other"],
    ["query", "traycer://connector/return?next=x"],
    ["escaped spelling", "traycer://connector/return%2f"],
    ["extra delimiter", "traycer://connector/return#" + encodedReturn() + "#x"],
    ["padding", "traycer://connector/return#" + encodedReturn() + "="],
    [
      "short fragment",
      "traycer://connector/return#" + encodedReturn().slice(1),
    ],
    [
      "non-ASCII",
      "traycer://connector/return#" + encodedReturn().slice(0, 63) + "é",
    ],
  ])("rejects a %s link", (_label, prefix) => {
    const url = prefix.includes("#") ? prefix : `${prefix}#${encodedReturn()}`;
    expect(parseConnectorReturn(url, "traycer")).toBeNull();
  });

  it.each([null, "", "traycerx"])(
    "rejects unregistered or malformed scheme %s",
    (scheme) => {
      const urlScheme = scheme ?? "traycer";
      expect(
        parseConnectorReturn(
          `${urlScheme}://connector/return#${encodedReturn()}`,
          scheme,
        ),
      ).toBeNull();
    },
  );

  it("accepts the registered deployment schemes", () => {
    for (const scheme of ["traycer", "traycer-staging", "traycer-dev"]) {
      expect(
        parseConnectorReturn(
          `${scheme}://connector/return#${encodedReturn()}`,
          scheme,
        ),
      ).toEqual({
        attemptId: ATTEMPT_ID,
        receipt: encodedReceiptWithPadding().slice(0, -1),
      });
    }
  });
});

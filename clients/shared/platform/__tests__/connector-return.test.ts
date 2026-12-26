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

// Any web page can open this link, so only the exact spelling is taken.
describe("parseConnectorReturn for Try again", () => {
  const retry = "traycer://connector/retry#";

  it.each(["traycer", "traycer-staging", "traycer-dev"])(
    "takes the attempt id alone under %s, with no receipt",
    (scheme) => {
      expect(
        parseConnectorReturn(
          `${scheme}://connector/retry#${ATTEMPT_ID}`,
          scheme,
        ),
      ).toStrictEqual({ attemptId: ATTEMPT_ID, receipt: null });
    },
  );

  it.each([
    ["no id", retry],
    ["not a UUID", `${retry}slack`],
    ["a version 1 UUID", `${retry}550e8400-e29b-11d4-a716-446655440000`],
    ["upper case", `${retry}${ATTEMPT_ID.toUpperCase()}`],
    ["a short id", retry + ATTEMPT_ID.slice(1)],
    ["a trailing slash", `${retry}${ATTEMPT_ID}/`],
    ["a trailing newline", `${retry}${ATTEMPT_ID}\n`],
    ["leading space", ` ${retry}${ATTEMPT_ID}`],
    ["a code after the id", `${retry}${ATTEMPT_ID}&code=ABCD`],
    ["a second fragment", `${retry}${ATTEMPT_ID}#more`],
    ["a receipt after the id", retry + ATTEMPT_ID + encodedReturn()],
    ["a query", `traycer://connector/retry?server=x#${ATTEMPT_ID}`],
    ["the id in a query", `traycer://connector/retry?attempt=${ATTEMPT_ID}`],
    ["a path segment", `traycer://connector/retry/${ATTEMPT_ID}`],
    ["a dot segment", `traycer://connector/./retry#${ATTEMPT_ID}`],
    ["another host", `traycer://other/retry#${ATTEMPT_ID}`],
    ["another scheme", `traycer-dev://connector/retry#${ATTEMPT_ID}`],
    ["a web address", `https://connector/retry#${ATTEMPT_ID}`],
  ])("rejects a retry link with %s", (_label, url) => {
    expect(parseConnectorReturn(url, "traycer")).toBeNull();
  });

  it("rejects a retry link while the app has no scheme of its own", () => {
    expect(parseConnectorReturn(`${retry}${ATTEMPT_ID}`, null)).toBeNull();
  });
});

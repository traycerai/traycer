import { afterEach, describe, expect, it } from "vitest";
import {
  readEncryptedItem,
  removeEncryptedItem,
  writeEncryptedItem,
} from "../secure-local-storage";

/**
 * The round-trip contract, exercised against the REAL `encrypt-storage`.
 *
 * Map-based fakes return strings unchanged and bypass the library's JSON
 * parser. Only the storage backend comes from jsdom.
 */

const KEY = "test.secure-local-storage.round-trip";

afterEach(() => {
  removeEncryptedItem(KEY);
});

describe("secure-local-storage round trip", () => {
  it("returns a JSON object payload as the identical STRING, not as a parsed object", () => {
    // The auth provisional-session snapshot's exact shape: an envelope whose
    // serialization is valid JSON. Under encrypt-storage's default
    // (`doNotParseValues: false`) `getItem` parses this and hands back an
    // object, which `readEncryptedItem` reports as `null` - a stored value
    // reading as absent.
    const payload = JSON.stringify({
      schemaVersion: { major: 1, minor: 0 },
      userId: "user-1",
      user: { user: { id: "user-1" } },
    });

    writeEncryptedItem(KEY, payload);

    const read = readEncryptedItem(KEY);
    expect(typeof read).toBe("string");
    expect(read).toBe(payload);
  });

  it("still round-trips a JWT-shaped string, which is what made the default look correct", () => {
    // A JWT is not valid JSON, so the default's parse throws and
    // encrypt-storage falls back to the raw string.
    const jwt = "eyJhbGciOiJSUzI1NiJ9.eyJleHAiOjQxMDI0NDQ4MDB9.signature";

    writeEncryptedItem(KEY, jwt);

    expect(readEncryptedItem(KEY)).toBe(jwt);
  });

  it("reports an absent key as null", () => {
    // The one place `null` legitimately means "nothing is stored" - which is
    // precisely why a present-but-unreadable value must never reach it.
    expect(readEncryptedItem("test.secure-local-storage.never-written")).toBe(
      null,
    );
  });

  it("round-trips a bare JSON scalar, the same trap in miniature", () => {
    // Even a number written as text can be parsed into a non-string.
    writeEncryptedItem(KEY, "42");

    expect(readEncryptedItem(KEY)).toBe("42");
  });
});

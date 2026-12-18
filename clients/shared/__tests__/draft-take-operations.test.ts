import { describe, expect, it } from "vitest";
import { stampDraftKey } from "../draft-entry-operations";
import { draftTakeAddressSchema } from "../draft-take-operations";

/**
 * A key's own part is bounded at 1,024 characters, whatever stamp an account
 * adds in front of it, so every key a store stamps from an admitted key reads
 * back after a restart.
 */
const OWN_MAX = 1024;
const longKey = "k".repeat(OWN_MAX);

function accepts(key: string): boolean {
  return draftTakeAddressSchema.safeParse({ kind: "chat-composer", key })
    .success;
}

describe("the key of a draft take address", () => {
  it("accepts a 1,024-character unstamped key", () => {
    expect(accepts(longKey)).toBe(true);
  });

  it("accepts the same key stamped for a 36-character and a 256-character account id", () => {
    expect(accepts(stampDraftKey("a".repeat(36), longKey))).toBe(true);
    expect(accepts(stampDraftKey("a".repeat(256), longKey))).toBe(true);
  });

  it("accepts it stamped for an account id whose every character encodes to three", () => {
    expect(accepts(stampDraftKey("/".repeat(256), longKey))).toBe(true);
  });

  it("accepts it stamped for a 256-unit account id of characters that encode to nine", () => {
    const account = "字".repeat(256);
    expect(stampDraftKey(account, "").length).toBe(2_306);
    expect(accepts(stampDraftKey(account, longKey))).toBe(true);
  });

  it("rejects an unstamped key of 1,025 characters", () => {
    expect(accepts("k".repeat(OWN_MAX + 1))).toBe(false);
  });

  it("rejects a stamped key whose own part is 1,025 characters", () => {
    const own = "k".repeat(OWN_MAX + 1);
    expect(accepts(stampDraftKey("a".repeat(36), own))).toBe(false);
    expect(accepts(stampDraftKey("a".repeat(256), own))).toBe(false);
  });

  it("rejects an empty key", () => {
    expect(accepts("")).toBe(false);
  });
});

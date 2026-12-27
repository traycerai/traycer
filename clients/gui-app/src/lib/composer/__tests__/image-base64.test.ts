import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import {
  base64ToBytes,
  bytesToBase64,
  bytesToBase64Async,
} from "@/lib/composer/image-base64";

describe("bytesToBase64", () => {
  it.each([0, 1, 2, 3, 0x7fff, 0x8000, 0x8001])(
    "matches the native and fallback encodings for a %i-byte view",
    (length) => {
      const bytes = Uint8Array.from(
        { length: length + 2 },
        (_, index) => 250 + index,
      ).subarray(1, length + 1);
      const prototype: Uint8Array & {
        toBase64?: (this: Uint8Array) => string;
      } = Uint8Array.prototype;
      const original = Object.getOwnPropertyDescriptor(prototype, "toBase64");
      // Node versions without toBase64 still need to exercise native dispatch.
      const encode = vi.fn(
        prototype.toBase64 ??
          function (this: Uint8Array) {
            return Buffer.from(this).toString("base64");
          },
      );
      try {
        Object.defineProperty(prototype, "toBase64", {
          configurable: true,
          value: encode,
        });
        const native = bytesToBase64(bytes);
        expect(encode).toHaveBeenCalledOnce();

        Reflect.deleteProperty(prototype, "toBase64");
        expect(bytesToBase64(bytes)).toBe(native);
      } finally {
        if (original) Object.defineProperty(prototype, "toBase64", original);
        else Reflect.deleteProperty(prototype, "toBase64");
      }
    },
  );
});

// jsdom provides FileReader and Blob, so these tests exercise asynchronous
// encoding even on Node versions that lack those APIs.
describe("bytesToBase64Async", () => {
  it("matches the sync helper for an empty array", async () => {
    const bytes = new Uint8Array([]);
    expect(await bytesToBase64Async(bytes)).toBe(bytesToBase64(bytes));
  });

  it("matches the sync helper for 1, 2 and 3 byte inputs (every padding case)", async () => {
    const oneByte = new Uint8Array([7]);
    const twoBytes = new Uint8Array([7, 8]);
    const threeBytes = new Uint8Array([7, 8, 9]);

    expect(await bytesToBase64Async(oneByte)).toBe(bytesToBase64(oneByte));
    expect(await bytesToBase64Async(twoBytes)).toBe(bytesToBase64(twoBytes));
    expect(await bytesToBase64Async(threeBytes)).toBe(
      bytesToBase64(threeBytes),
    );
  });

  it("matches the sync helper for a 100 KiB pseudo-random buffer", async () => {
    const size = 100 * 1024;
    const bytes = new Uint8Array(size);
    // A simple deterministic LCG rather than `crypto.getRandomValues` - fast,
    // reproducible, and exercises every byte value across the buffer.
    let seed = 0x2545f491;
    for (let index = 0; index < size; index += 1) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      bytes[index] = seed & 0xff;
    }

    const asyncResult = await bytesToBase64Async(bytes);
    const syncResult = bytesToBase64(bytes);
    expect(asyncResult).toBe(syncResult);
    // And the encoding round-trips to the same bytes, not merely the same
    // string as some other (wrong) encoding of the same length.
    expect(base64ToBytes(asyncResult)).toEqual(bytes);
  });
});

describe("base64ToBytes", () => {
  it("returns fresh bytes or null with and without a native decoder", () => {
    const original = Object.getOwnPropertyDescriptor(Uint8Array, "fromBase64");
    const decode = vi.fn((text: string) =>
      Uint8Array.from(atob(text), (char) => char.charCodeAt(0)),
    );
    try {
      Object.defineProperty(Uint8Array, "fromBase64", {
        configurable: true,
        value: decode,
      });
      for (const native of [true, false]) {
        if (!native) Reflect.deleteProperty(Uint8Array, "fromBase64");
        const bytes = base64ToBytes(" /x\f");
        expect(bytes).toEqual(new Uint8Array([255]));
        expect(bytes?.buffer).toBeInstanceOf(ArrayBuffer);
        const again = base64ToBytes(" /x\f");
        expect(again).toEqual(bytes);
        expect(bytes?.buffer).not.toBe(again?.buffer);
        expect(base64ToBytes("a=b=")).toBeNull();
      }
      expect(decode).toHaveBeenCalledTimes(3);
    } finally {
      if (original) Object.defineProperty(Uint8Array, "fromBase64", original);
      else Reflect.deleteProperty(Uint8Array, "fromBase64");
    }
  });
});

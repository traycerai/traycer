import { afterEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { PREPARED_IMAGE_MAX_BYTES } from "@/lib/composer/composer-image-preparation-session";
import * as base64 from "@/lib/composer/image-base64";
import * as landing from "@/lib/composer/landing-image-store";
import { imageBlobCache } from "../image-blob-cache";
import { clearImagePathForIdentityTeardown } from "../image-path-identity-teardown";
import {
  chatPictureScope,
  clearSentPictures,
  forgetSentPictures,
  rememberSentPictures,
  withSentPictures,
} from "../sent-chat-pictures";

const { bytesToBase64 } = base64;
const chat = { hostId: "host", epicId: "epic", chatId: "chat" };
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 3]);
const host = vi.fn(() => Promise.reject(new Error("host missing")));
function send(clientActionId: string) {
  return { clientActionId, messageId: "message-" + clientActionId };
}
function source(dest: typeof chat) {
  return withSentPictures({ scopeKey: chatPictureScope(dest), fetch: host });
}
function read(hash: string) {
  return source(chat).fetch(hash, new AbortController().signal);
}
function atom(b64content: string | null, hash: string | null): JsonContent {
  return {
    type: "imageAttachment",
    attrs: { id: "1", b64content, hash, mimeType: "image/gif" },
  };
}

afterEach(() => {
  clearSentPictures();
  imageBlobCache.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
  host.mockClear();
});

describe("a picture leaving this window", () => {
  it("borrows the exact hash-only view and checks scope, signature and digest", async () => {
    const hash = await landing.sha256Hex(png);
    vi.spyOn(landing, "sessionImageBytes").mockReturnValue(png);
    rememberSentPictures(chat, send("one"), atom(null, hash), undefined);
    for (const key of ["hostId", "epicId", "chatId"]) {
      await expect(
        source({ ...chat, [key]: "other" }).fetch(
          hash,
          new AbortController().signal,
        ),
      ).rejects.toThrow("host missing");
    }
    const result = await read(hash);
    expect(result.bytes).toBe(png);
    expect(result.mediaType).toBe("image/png");
    rememberSentPictures(chat, send("two"), atom(null, "wrong"), undefined);
    await expect(read("wrong")).rejects.toThrow("host missing");
  });

  it("checks inline bytes even with an old hash or an unsupported payload", async () => {
    const hash = await landing.sha256Hex(png);
    rememberSentPictures(
      chat,
      send("one"),
      atom(bytesToBase64(png), "old"),
      undefined,
    );
    await expect(read("old")).rejects.toThrow("host missing");
    await expect(read(hash)).resolves.toEqual({
      bytes: png,
      mediaType: "image/png",
    });
    const bad = new Uint8Array([0, 1, 2]);
    rememberSentPictures(
      chat,
      send("two"),
      atom(bytesToBase64(bad), null),
      undefined,
    );
    await expect(read(await landing.sha256Hex(bad))).rejects.toThrow(
      "host missing",
    );
  });

  it("lets a mounted viewer take the picture after verification and shares its lease", async () => {
    const hash = await landing.sha256Hex(png);
    const gate = Promise.withResolvers<string>();
    vi.spyOn(landing, "sha256Hex").mockReturnValueOnce(gate.promise);
    rememberSentPictures(
      chat,
      send("send"),
      atom(bytesToBase64(png), null),
      undefined,
    );
    const acquire = () =>
      imageBlobCache.acquire(hash, "image/gif", source(chat), "while-mounted");
    const viewer = acquire();
    gate.resolve(hash);
    const image = await viewer.promise;
    expect(image.mediaType).toBe("image/png");
    const thumb = acquire();
    viewer.release();
    expect(await thumb.promise).toBe(image);
    expect(host).not.toHaveBeenCalled();
    // The mounted blob now owns the image. The temporary source is gone.
    await expect(read(hash)).rejects.toThrow("host missing");
    thumb.release();
  });

  it("releases the copy when an earlier host read succeeds", async () => {
    const hash = await landing.sha256Hex(png);
    const gate = Promise.withResolvers<{
      bytes: typeof png;
      mediaType: string;
    }>();
    const lease = imageBlobCache.acquire(
      hash,
      "image/png",
      { scopeKey: chatPictureScope(chat), fetch: () => gate.promise },
      "grace",
    );
    rememberSentPictures(
      chat,
      send("one"),
      atom(bytesToBase64(png), null),
      undefined,
    );
    await expect(read(hash)).resolves.toMatchObject({ mediaType: "image/png" });
    gate.resolve({ bytes: png, mediaType: "image/png" });
    await lease.promise;
    lease.release();
    await expect(read(hash)).rejects.toThrow("host missing");
  });

  it("drops a handback and skips a picture the computer served before the digest", async () => {
    const hash = await landing.sha256Hex(png);
    const withdrawal = new AbortController();
    rememberSentPictures(
      chat,
      send("one"),
      atom(bytesToBase64(png), null),
      withdrawal.signal,
    );
    await read(hash);
    withdrawal.abort();
    await expect(read(hash)).rejects.toThrow("host missing");
    const lease = imageBlobCache.acquire(
      hash,
      "image/png",
      {
        scopeKey: chatPictureScope(chat),
        fetch: () => Promise.resolve({ bytes: png, mediaType: "image/png" }),
      },
      "grace",
    );
    await lease.promise;
    rememberSentPictures(
      chat,
      send("two"),
      atom(bytesToBase64(png), null),
      undefined,
    );
    await expect(read(hash)).rejects.toThrow("host missing");
    lease.release();
  });

  it("withdraws all attempts for one message without dropping another send of the same picture", async () => {
    const hash = await landing.sha256Hex(png);
    const content = atom(bytesToBase64(png), null);
    const first = send("one");
    rememberSentPictures(chat, first, content, undefined);
    rememberSentPictures(
      chat,
      { ...first, clientActionId: "retry" },
      content,
      undefined,
    );
    rememberSentPictures(chat, send("two"), content, undefined);
    await read(hash);
    forgetSentPictures(chat, { messageId: first.messageId });
    await expect(read(hash)).resolves.toMatchObject({ bytes: png });
    forgetSentPictures(chat, { messageId: send("two").messageId });
    await expect(read(hash)).rejects.toThrow("host missing");
  });

  it("a withdrawal frees room for the next two MiB picture before any blob lease", async () => {
    vi.useFakeTimers();
    const bytes = new Uint8Array(2 * 1024 * 1024);
    bytes.set(png);
    const digest = vi
      .spyOn(landing, "sha256Hex")
      .mockResolvedValueOnce("old")
      .mockResolvedValueOnce("next");
    rememberSentPictures(
      chat,
      send("one"),
      atom(bytesToBase64(bytes), null),
      undefined,
    );
    await vi.advanceTimersByTimeAsync(0);
    forgetSentPictures(chat, { messageId: send("one").messageId });
    bytes[bytes.length - 1] = 1;
    rememberSentPictures(
      chat,
      send("two"),
      atom(bytesToBase64(bytes), null),
      undefined,
    );
    expect(digest).toHaveBeenCalledTimes(2);
    await expect(read("next")).resolves.toMatchObject({
      mediaType: "image/png",
    });
  });

  it("a refusal releases just that send when the same picture went twice", async () => {
    const hash = await landing.sha256Hex(png);
    rememberSentPictures(
      chat,
      send("one"),
      atom(bytesToBase64(png), null),
      undefined,
    );
    rememberSentPictures(
      chat,
      send("two"),
      atom(bytesToBase64(png), null),
      undefined,
    );
    await read(hash);
    forgetSentPictures(chat, { clientActionId: "one" });
    await expect(read(hash)).resolves.toMatchObject({ bytes: png });
    forgetSentPictures(chat, { clientActionId: "two" });
    await expect(read(hash)).rejects.toThrow("host missing");
  });

  it.each(["close", "refusal", "sign-out"])(
    "ignores verification after %s",
    async (reason) => {
      const hash = await landing.sha256Hex(png);
      const gate = Promise.withResolvers<string>();
      vi.spyOn(landing, "sha256Hex").mockReturnValueOnce(gate.promise);
      rememberSentPictures(
        chat,
        send("one"),
        atom(bytesToBase64(png), null),
        undefined,
      );
      if (reason === "sign-out") await clearImagePathForIdentityTeardown(null);
      else
        forgetSentPictures(
          chat,
          reason === "close" ? null : { clientActionId: "one" },
        );
      gate.resolve(hash);
      await gate.promise;
      await expect(read(hash)).rejects.toThrow("host missing");
    },
  );

  it("keeps cancelled digests within the window limit until they finish", async () => {
    vi.useFakeTimers();
    const gate = Promise.withResolvers<string>();
    const digest = vi.spyOn(landing, "sha256Hex").mockReturnValue(gate.promise);
    const content = atom(bytesToBase64(png), null);
    for (let n = 0; n < 10; n += 1) {
      rememberSentPictures(chat, send("one"), content, undefined);
      forgetSentPictures(chat, null);
    }
    expect(digest).toHaveBeenCalledTimes(8);
    gate.resolve("done");
    await vi.advanceTimersByTimeAsync(0);
    rememberSentPictures(chat, send("next"), content, undefined);
    expect(digest).toHaveBeenCalledTimes(9);
    await expect(read("done")).resolves.toEqual({
      bytes: png,
      mediaType: "image/png",
    });
  });

  it("charges parallel work before decoding and expires abandoned pictures", async () => {
    vi.useFakeTimers();
    const gate = Promise.withResolvers<string>();
    const digest = vi.spyOn(landing, "sha256Hex").mockReturnValue(gate.promise);
    const large = new Uint8Array(PREPARED_IMAGE_MAX_BYTES);
    large.set(png);
    // A digest count alone misses decoding an over-budget image and then
    // dropping it. Observe the shared entry point on either decoder.
    const decode = vi.spyOn(base64, "base64ToBytes");
    rememberSentPictures(
      chat,
      send("large"),
      atom(bytesToBase64(large), null),
      undefined,
    );
    rememberSentPictures(
      chat,
      send("over"),
      atom(bytesToBase64(png), null),
      undefined,
    );
    expect(decode).toHaveBeenCalledTimes(1);
    expect(digest).toHaveBeenCalledTimes(1);
    gate.resolve("large");
    await gate.promise;
    const image = await read("large");
    expect(image.mediaType).toBe("image/png");
    expect(image.bytes.byteLength).toBe(large.byteLength);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(read("large")).rejects.toThrow("host missing");
    rememberSentPictures(
      chat,
      send("next"),
      atom(bytesToBase64(png), null),
      undefined,
    );
    expect(digest).toHaveBeenCalledTimes(2);
  });
});

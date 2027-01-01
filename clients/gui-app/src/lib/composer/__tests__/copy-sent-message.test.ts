import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { CHAT_ATTACHMENT_READ_TIMEOUT_MS } from "@/lib/attachments/use-chat-image-fetcher";
import { parseComposerClipboardHtml } from "@/lib/composer/composer-clipboard";
import {
  copySentMessage,
  type SentMessageCopy,
} from "@/lib/composer/copy-sent-message";
import { bytesToBase64 } from "@/lib/composer/image-base64";

const PLAIN_TEXT = "first line\nsecond line";
const BYTES_A = new Uint8Array([10, 20, 30]);
const BYTES_B = new Uint8Array([40, 50, 60]);

function image(name: string, bytes: Uint8Array | null): JsonContent {
  return {
    type: "imageAttachment",
    attrs: {
      id: name,
      fileName: `${name}.png`,
      mimeType: "image/png",
      size: 3,
      ...(bytes === null
        ? { b64content: null, hash: name }
        : { b64content: bytesToBase64(bytes) }),
    },
  };
}

function message(...nodes: JsonContent[]): JsonContent {
  return { type: "doc", content: [{ type: "paragraph", content: nodes }] };
}

const HASH_ONLY = message(image("a", null), image("b", null));
const INLINED = message(image("a", BYTES_A), image("b", BYTES_B));
const WITHOUT_IMAGES = message();

/** A clipboard that holds what was last written to it. */
class FakeClipboard {
  html: Blob | null = null;
  plain = Promise.resolve("");
  writes = 0;
  reads = 0;
  refusesReads = false;
  refusesRichWrites = false;
  /** While set, a look at the clipboard is answered only once it resolves. */
  lookAnswered = Promise.resolve();
  /** While set, a rich write is reported done only once it resolves. */
  writeAnswered = Promise.resolve();

  write(items: ReadonlyArray<FakeClipboardItem>): Promise<void> {
    if (this.refusesRichWrites) {
      return Promise.reject(new Error("not allowed"));
    }
    this.writes += 1;
    this.html = items[0].blobs["text/html"];
    this.plain = items[0].blobs["text/plain"].text();
    return this.writeAnswered;
  }

  writeText(text: string): Promise<void> {
    this.writes += 1;
    this.html = null;
    this.plain = Promise.resolve(text);
    return Promise.resolve();
  }

  readText(): Promise<string> {
    this.reads += 1;
    if (this.refusesReads) return Promise.reject(new Error("not allowed"));
    return this.lookAnswered.then(() => this.plain);
  }

  async content(): Promise<JsonContent | null> {
    return this.html === null
      ? null
      : parseComposerClipboardHtml(await this.html.text());
  }
}

class FakeClipboardItem {
  constructor(readonly blobs: Record<string, Blob>) {}
}

/** Image reads that stay open until the test answers them. */
function heldReads() {
  const a = Promise.withResolvers<Uint8Array | null>();
  const b = Promise.withResolvers<Uint8Array | null>();
  return {
    a,
    b,
    resolveImageBytes: (hash: string) => (hash === "a" ? a.promise : b.promise),
    answerAll: () => {
      a.resolve(BYTES_A);
      b.resolve(BYTES_B);
    },
  };
}

describe("copySentMessage", () => {
  const originalClipboard = Object.getOwnPropertyDescriptor(
    navigator,
    "clipboard",
  );
  let clipboard: FakeClipboard;

  beforeEach(() => {
    vi.useFakeTimers();
    clipboard = new FakeClipboard();
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: clipboard,
    });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });

  afterEach(() => {
    if (originalClipboard === undefined) {
      Reflect.deleteProperty(navigator, "clipboard");
    } else {
      Object.defineProperty(navigator, "clipboard", originalClipboard);
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("writes plain text alone for a message without structured content", async () => {
    const copy = await copySentMessage({
      content: null,
      plainText: PLAIN_TEXT,
      resolveImageBytes: () => Promise.resolve(null),
      textFirst: true,
    });

    expect(copy).toEqual({ kind: "copied", missingImages: 0 });
    expect(await clipboard.plain).toBe(PLAIN_TEXT);
    expect(await clipboard.content()).toBeNull();
  });

  it("writes once when no image has to be fetched", async () => {
    const copy = await copySentMessage({
      content: INLINED,
      plainText: PLAIN_TEXT,
      resolveImageBytes: () => Promise.resolve(null),
      textFirst: true,
    });

    expect(copy).toEqual({ kind: "copied", missingImages: 0 });
    expect(await clipboard.content()).toEqual(INLINED);
    expect(clipboard.writes).toBe(1);
  });

  it("writes nothing until the images are in, and never reads, on a shell that cannot look", async () => {
    const reads = heldReads();
    const copying = copySentMessage({
      content: HASH_ONLY,
      plainText: PLAIN_TEXT,
      resolveImageBytes: reads.resolveImageBytes,
      textFirst: false,
    });
    await vi.advanceTimersByTimeAsync(CHAT_ATTACHMENT_READ_TIMEOUT_MS - 1);
    expect(clipboard.writes).toBe(0);

    reads.answerAll();

    expect(await copying).toEqual({ kind: "copied", missingImages: 0 });
    expect(await clipboard.content()).toEqual(INLINED);
    expect(clipboard.writes).toBe(1);
    expect(clipboard.reads).toBe(0);
  });

  it("holds the message at the press, before any image resolves", async () => {
    const reads = heldReads();
    const copying = copySentMessage({
      content: HASH_ONLY,
      plainText: PLAIN_TEXT,
      resolveImageBytes: reads.resolveImageBytes,
      textFirst: true,
    });

    expect(clipboard.writes).toBe(1);
    expect(await clipboard.content()).toEqual(WITHOUT_IMAGES);
    expect(await clipboard.plain).toBe(PLAIN_TEXT);
    reads.answerAll();
    await copying;
  });

  it.each([
    { lineEnds: "as written", held: PLAIN_TEXT },
    { lineEnds: "CRLF", held: "first line\r\nsecond line" },
  ])(
    "puts the images in while the clipboard still holds the text, $lineEnds",
    async ({ held }) => {
      const reads = heldReads();
      const copying = copySentMessage({
        content: HASH_ONLY,
        plainText: PLAIN_TEXT,
        resolveImageBytes: reads.resolveImageBytes,
        textFirst: true,
      });
      clipboard.plain = Promise.resolve(held);

      reads.answerAll();

      expect(await copying).toEqual({ kind: "copied", missingImages: 0 });
      expect(await clipboard.content()).toEqual(INLINED);
    },
  );

  it("leaves something copied since on the clipboard", async () => {
    const reads = heldReads();
    const copying = copySentMessage({
      content: HASH_ONLY,
      plainText: PLAIN_TEXT,
      resolveImageBytes: reads.resolveImageBytes,
      textFirst: true,
    });
    await clipboard.writeText("something newer");

    reads.answerAll();

    expect(await copying).toEqual({ kind: "replaced" });
    expect(await clipboard.plain).toBe("something newer");
    expect(await clipboard.content()).toBeNull();
  });

  it("counts an image whose bytes do not arrive within the read timeout", async () => {
    const reads = heldReads();
    const copying = copySentMessage({
      content: HASH_ONLY,
      plainText: PLAIN_TEXT,
      resolveImageBytes: reads.resolveImageBytes,
      textFirst: true,
    });
    reads.a.resolve(BYTES_A);
    await vi.advanceTimersByTimeAsync(CHAT_ATTACHMENT_READ_TIMEOUT_MS - 1);
    expect(await clipboard.content()).toEqual(WITHOUT_IMAGES);

    await vi.advanceTimersByTimeAsync(1);

    expect(await copying).toEqual({ kind: "copied", missingImages: 1 });
    expect(await clipboard.content()).toEqual(message(image("a", BYTES_A)));
  });

  it.each([{ textFirst: true }, { textFirst: false }])(
    "leaves out an image the resolver has no bytes for (textFirst: $textFirst)",
    async ({ textFirst }) => {
      const copy = await copySentMessage({
        content: HASH_ONLY,
        plainText: PLAIN_TEXT,
        resolveImageBytes: (hash) =>
          Promise.resolve(hash === "a" ? BYTES_A : null),
        textFirst,
      });

      expect(copy).toEqual({ kind: "copied", missingImages: 1 });
      expect(await clipboard.content()).toEqual(message(image("a", BYTES_A)));
    },
  );

  it.each([
    {
      since: "nothing",
      newer: null,
      result: { kind: "copied", missingImages: 2 },
      held: PLAIN_TEXT,
    },
    {
      since: "something newer",
      newer: "something newer",
      result: { kind: "replaced" },
      held: "something newer",
    },
  ])(
    "looks but writes no more when every image is missing and $since was copied since",
    async ({ newer, result, held }) => {
      const copying = copySentMessage({
        content: HASH_ONLY,
        plainText: PLAIN_TEXT,
        resolveImageBytes: () => Promise.resolve(null),
        textFirst: true,
      });
      if (newer !== null) await clipboard.writeText(newer);
      const writesBeforeImages = clipboard.writes;

      expect(await copying).toEqual(result);
      expect(clipboard.writes).toBe(writesBeforeImages);
      expect(await clipboard.plain).toBe(held);
    },
  );

  it.each([
    { away: "left and came back", blurs: true, frontAtArrival: true },
    { away: "is behind when they arrive", blurs: false, frontAtArrival: false },
  ])(
    "leaves the images out, without a look, when the window $away",
    async ({ blurs, frontAtArrival }) => {
      const hasFocus = vi.spyOn(document, "hasFocus");
      const reads = heldReads();
      const copying = copySentMessage({
        content: HASH_ONLY,
        plainText: PLAIN_TEXT,
        resolveImageBytes: reads.resolveImageBytes,
        textFirst: true,
      });
      if (blurs) {
        hasFocus.mockReturnValue(false);
        window.dispatchEvent(new Event("blur"));
      }
      hasFocus.mockReturnValue(frontAtArrival);

      reads.answerAll();

      expect(await copying).toEqual({ kind: "images-skipped" });
      expect(clipboard.reads).toBe(0);
      expect(await clipboard.content()).toEqual(WITHOUT_IMAGES);
    },
  );

  it("writes no more when a later copy of the same text is pressed during the look", async () => {
    const newerContent = message(image("newer", BYTES_A));
    const look = Promise.withResolvers<void>();
    clipboard.lookAnswered = look.promise;
    const reads = heldReads();
    const older = copySentMessage({
      content: HASH_ONLY,
      plainText: PLAIN_TEXT,
      resolveImageBytes: reads.resolveImageBytes,
      textFirst: true,
    });
    reads.answerAll();
    await vi.advanceTimersByTimeAsync(0);
    expect(clipboard.reads).toBe(1);
    await copySentMessage({
      content: newerContent,
      plainText: PLAIN_TEXT,
      resolveImageBytes: () => Promise.resolve(null),
      textFirst: true,
    });

    look.resolve();

    expect(await older).toEqual({ kind: "replaced" });
    expect(await clipboard.content()).toEqual(newerContent);
  });

  it("counts as replaced when the images arrive and a later copy is pressed during the first write", async () => {
    const newerContent = message(image("newer", BYTES_A));
    const firstWrite = Promise.withResolvers<void>();
    clipboard.writeAnswered = firstWrite.promise;
    const reads = heldReads();
    const older = copySentMessage({
      content: HASH_ONLY,
      plainText: PLAIN_TEXT,
      resolveImageBytes: reads.resolveImageBytes,
      textFirst: true,
    });
    reads.answerAll();
    await vi.advanceTimersByTimeAsync(0);
    clipboard.writeAnswered = Promise.resolve();
    await copySentMessage({
      content: newerContent,
      plainText: PLAIN_TEXT,
      resolveImageBytes: () => Promise.resolve(null),
      textFirst: true,
    });
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    window.dispatchEvent(new Event("blur"));

    firstWrite.resolve();

    expect(await older).toEqual({ kind: "replaced" });
    expect(await clipboard.content()).toEqual(newerContent);
  });

  it("writes no more when the window is left during the look", async () => {
    const look = Promise.withResolvers<void>();
    clipboard.lookAnswered = look.promise;
    const reads = heldReads();
    const copying = copySentMessage({
      content: HASH_ONLY,
      plainText: PLAIN_TEXT,
      resolveImageBytes: reads.resolveImageBytes,
      textFirst: true,
    });
    reads.answerAll();
    await vi.advanceTimersByTimeAsync(0);
    expect(clipboard.reads).toBe(1);
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    window.dispatchEvent(new Event("blur"));

    look.resolve();

    expect(await copying).toEqual({ kind: "images-skipped" });
    expect(await clipboard.content()).toEqual(WITHOUT_IMAGES);
  });

  it("still puts the images in after focus moved into a frame of the window", async () => {
    const reads = heldReads();
    const copying = copySentMessage({
      content: HASH_ONLY,
      plainText: PLAIN_TEXT,
      resolveImageBytes: reads.resolveImageBytes,
      textFirst: true,
    });
    window.dispatchEvent(new Event("blur"));

    reads.answerAll();

    expect(await copying).toEqual({ kind: "copied", missingImages: 0 });
    expect(await clipboard.content()).toEqual(INLINED);
  });

  it.each([{ textFirst: true }, { textFirst: false }])(
    "ends at once, writing no more, when a later copy of the same text is pressed (textFirst: $textFirst)",
    async ({ textFirst }) => {
      const newerContent = message(image("newer", BYTES_A));
      const reads = heldReads();
      const settled: SentMessageCopy[] = [];
      const older = copySentMessage({
        content: HASH_ONLY,
        plainText: PLAIN_TEXT,
        resolveImageBytes: reads.resolveImageBytes,
        textFirst,
      }).then((copy) => settled.push(copy));
      await copySentMessage({
        content: newerContent,
        plainText: PLAIN_TEXT,
        resolveImageBytes: () => Promise.resolve(null),
        textFirst,
      });

      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toEqual([{ kind: "replaced" }]);

      reads.answerAll();
      await older;
      await vi.advanceTimersByTimeAsync(0);
      expect(await clipboard.content()).toEqual(newerContent);
    },
  );

  it.each([
    { refused: "the look at the clipboard", reads: true, richWrites: false },
    // Plain text would still be taken, and must not replace the first write.
    { refused: "the second rich write", reads: false, richWrites: true },
  ])(
    "keeps the first write when $refused is refused",
    async ({ reads: refusesReads, richWrites: refusesRichWrites }) => {
      const images = heldReads();
      const copying = copySentMessage({
        content: HASH_ONLY,
        plainText: PLAIN_TEXT,
        resolveImageBytes: images.resolveImageBytes,
        textFirst: true,
      });
      clipboard.refusesReads = refusesReads;
      clipboard.refusesRichWrites = refusesRichWrites;

      images.answerAll();

      expect(await copying).toEqual({ kind: "images-refused" });
      expect(await clipboard.content()).toEqual(WITHOUT_IMAGES);
      expect(await clipboard.plain).toBe(PLAIN_TEXT);
    },
  );
});

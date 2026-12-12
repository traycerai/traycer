import { describe, expect, it } from "vitest";
import {
  connectorBotPictureResponseReaderSchema,
  connectorBotPictureResponseSchema,
  connectorBotPictureSourceSchema,
  connectorBotPictureUploadSchema,
  connectorBotPictureWriteSchema,
} from "@traycer/protocol/environment/connector-bot-picture";

const query = {
  taskId: "task-1",
  botOwnerKey: "owner-1",
  botChatId: "bot-chat-1",
} as const;
const STAMP = "2026-12-12T08:30:00.000Z";

const upload = {
  ...query,
  pngBase64: "iVBORw0KGgo=",
  expectedUpdatedAt: STAMP,
  source: "E_li3C15vTYrhf02g8a8TKfPxB22teQpK-QYvq8PHLI",
} as const;
const write = {
  ...query,
  pictureId: "picture-1",
  expectedUpdatedAt: STAMP,
} as const;
const response = {
  pictureId: "picture-1",
  pictureUrl: "https://pictures.example.test/picture-1",
  source: upload.source,
  updatedAt: STAMP,
} as const;

/** The canonical base64 of `length` zero bytes. */
function zeroBytesBase64(length: number): string {
  return btoa("\0".repeat(length));
}

function accepts(pngBase64: string): boolean {
  return connectorBotPictureUploadSchema.safeParse({ ...upload, pngBase64 })
    .success;
}

describe("connector bot picture upload size", () => {
  it("takes the largest picture the server holds, and refuses one byte or two more of the same length", () => {
    const largest = zeroBytesBase64(262_144);

    expect(largest).toHaveLength(349_528);
    expect(accepts(largest)).toBe(true);
    for (const bytes of [262_145, 262_146]) {
      const encoded = zeroBytesBase64(bytes);
      expect(encoded).toHaveLength(349_528);
      expect(accepts(encoded)).toBe(false);
    }
  });

  it("refuses an encoding longer than the largest picture's", () => {
    expect(accepts(zeroBytesBase64(262_147))).toBe(false);
  });
});

describe("connector bot picture upload encoding", () => {
  it("takes the canonical encoding of every padding length", () => {
    for (const bytes of [1, 2, 3]) {
      expect(accepts(zeroBytesBase64(bytes))).toBe(true);
    }
    expect(accepts("QQ==")).toBe(true);
    expect(accepts("QUI=")).toBe(true);
  });

  it.each([
    ["unused bits set after two padding characters", "QR=="],
    ["unused bits set after one padding character", "QUJ="],
    ["base64url characters", "ab-_"],
    ["missing padding", "QQ"],
    ["whitespace inside", "QUJD QUJD"],
    ["a trailing newline", "QUJD\n"],
    ["padding before the end", "QQ==QUJD"],
  ])("refuses %s", (_name, pngBase64) => {
    expect(accepts(pngBase64)).toBe(false);
  });
});

describe("connector bot picture source", () => {
  it.each([
    ["1 character", "a"],
    ["128 characters", "a".repeat(128)],
    ["the whole base64url alphabet", "-_Az09"],
  ])("takes %s", (_name, source) => {
    expect(connectorBotPictureSourceSchema.safeParse(source).success).toBe(
      true,
    );
  });

  it.each([
    ["nothing", ""],
    ["129 characters", "a".repeat(129)],
    ["padding", "abc="],
    ["a plus", "a+b"],
    ["a slash", "a/b"],
    ["a space", "a b"],
  ])("refuses %s", (_name, source) => {
    expect(connectorBotPictureSourceSchema.safeParse(source).success).toBe(
      false,
    );
  });

  it("is required on an upload, and null or a source on a response", () => {
    const { source: _source, ...withoutSource } = upload;

    expect(connectorBotPictureUploadSchema.parse(upload)).toEqual(upload);
    expect(
      connectorBotPictureUploadSchema.safeParse(withoutSource).success,
    ).toBe(false);
    expect(
      connectorBotPictureResponseSchema.parse({ ...response, source: null }),
    ).toEqual({ ...response, source: null });
    expect(connectorBotPictureResponseSchema.parse(response)).toEqual(response);
    expect(
      connectorBotPictureResponseSchema.safeParse({
        ...response,
        source: "has space",
      }).success,
    ).toBe(false);
  });

  it("keeps the upload, the write and the response strict, and lets a reader project a newer response", () => {
    expect(
      connectorBotPictureUploadSchema.safeParse({ ...upload, extra: 1 })
        .success,
    ).toBe(false);
    expect(
      connectorBotPictureWriteSchema.safeParse({ ...write, extra: 1 }).success,
    ).toBe(false);
    expect(
      connectorBotPictureResponseSchema.safeParse({ ...response, extra: 1 })
        .success,
    ).toBe(false);
    expect(
      connectorBotPictureResponseReaderSchema.parse({ ...response, extra: 1 }),
    ).toEqual(response);
  });
});

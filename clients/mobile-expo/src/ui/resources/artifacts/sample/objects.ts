import type { Answer, Params } from "../../../../live/directory/rpc";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";

const encoder = new TextEncoder();
const TYPES: Readonly<Record<string, string>> = {
  html: "text/html",
  css: "text/css",
  js: "text/javascript",
  png: "image/png",
};

/** The files the sample's artifacts are made of, by content. */
export interface SampleObjects {
  add(contents: Uint8Array | string, mediaType: string): ArtifactObjectRef;
  folder(
    files: Readonly<Record<string, Uint8Array | string>>,
    capturedAt: number,
  ): {
    files: Record<string, ArtifactObjectRef>;
    capturedAt: number;
  };
  read(sha256: string): Uint8Array | null;
  answer(
    params: Params<"epic.readArtifactObject">,
  ): Answer<"epic.readArtifactObject">;
}

/**
 * Tells the sample's files apart in the shape of a SHA-256, which nothing on
 * the phone checks. It answers at once, so a sample chat can name a file too.
 */
function nameOf(bytes: Uint8Array): string {
  let one = 0x811c9dc5;
  let two = bytes.length;
  for (const byte of bytes) {
    one = Math.imul(one ^ byte, 0x01000193);
    two = Math.imul(two ^ byte, 0x5bd1e995) ^ (two >>> 13);
  }
  return [one, two]
    .map((part) => (part >>> 0).toString(16).padStart(8, "0"))
    .join("")
    .padStart(64, "0");
}

export function createObjects(): SampleObjects {
  const held = new Map<string, { bytes: Uint8Array; mediaType: string }>();

  function add(
    contents: Uint8Array | string,
    mediaType: string,
  ): ArtifactObjectRef {
    const bytes = Uint8Array.from(
      typeof contents === "string" ? encoder.encode(contents) : contents,
    );
    const sha256 = nameOf(bytes);
    held.set(sha256, { bytes, mediaType });
    return {
      sha256,
      byteLength: bytes.length,
      mediaType,
      status: "published",
    };
  }

  return {
    add,
    folder: (files, capturedAt) => ({
      files: Object.fromEntries(
        Object.entries(files).map(([path, contents]) => [
          path,
          add(
            contents,
            TYPES[path.slice(path.lastIndexOf(".") + 1)] ??
              "application/octet-stream",
          ),
        ]),
      ),
      capturedAt,
    }),
    read: (sha256) => held.get(sha256)?.bytes ?? null,
    answer({ sha256, want }) {
      const object = held.get(sha256);
      if (object === undefined || want.kind === "url")
        return { kind: "unavailable", reason: "missing" };
      const { bytes, mediaType } = object;
      if (want.kind === "text")
        return {
          kind: "text",
          text: new TextDecoder().decode(bytes),
          mediaType,
          networkPolicy: "open",
        };
      return {
        kind: "bytes",
        bytesBase64: bytesToBase64(
          bytes.slice(want.offset, want.offset + want.length),
        ),
        offset: want.offset,
        totalBytes: bytes.length,
        mediaType,
      };
    },
  };
}

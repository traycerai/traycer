import { ARTIFACT_OBJECT_SPAN_BYTES } from "@traycer-clients/shared/platform/sandbox-artifacts";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import type { ArtifactReadSpan } from "@/lib/sandbox/artifact-serving/artifact-server";

/** The host answered that it can't hand over the object's bytes. */
export class ArtifactBytesUnavailableError extends Error {
  constructor(
    readonly reason: string,
    readonly final: boolean,
  ) {
    super("This file is unavailable. Try again when its host is connected.");
  }
}

/** Read immutable object bytes through the tab's host, never its working-file path. */
export async function readArtifactBlob(
  object: Pick<ArtifactObjectRef, "sha256" | "byteLength" | "mediaType">,
  readSpan: ArtifactReadSpan,
  signal: AbortSignal,
): Promise<Blob> {
  return readArtifactBlobPrefix(object, readSpan, signal, object.byteLength);
}

/** A bounded preview still validates spans against the complete object's size. */
export async function readArtifactBlobPrefix(
  object: Pick<ArtifactObjectRef, "sha256" | "byteLength" | "mediaType">,
  readSpan: ArtifactReadSpan,
  signal: AbortSignal,
  maxBytes: number,
): Promise<Blob> {
  const end = Math.min(object.byteLength, maxBytes);
  const parts: ArrayBuffer[] = [];
  let offset = 0;
  do {
    signal.throwIfAborted();
    const length = Math.min(
      ARTIFACT_OBJECT_SPAN_BYTES,
      Math.max(1, end - offset),
    );
    const result = await readSpan(object.sha256, offset, length, signal);
    signal.throwIfAborted();
    if ("unavailable" in result)
      throw new ArtifactBytesUnavailableError(
        result.unavailable,
        result.final === true,
      );
    if (
      result.totalBytes !== object.byteLength ||
      result.bytes.length > length ||
      result.bytes.length > object.byteLength - offset ||
      (result.bytes.length === 0 && offset < object.byteLength)
    ) {
      throw new Error("The file download was incomplete. Please retry.");
    }
    parts.push(new Uint8Array(result.bytes).buffer);
    offset += result.bytes.length;
  } while (offset < end);
  return new Blob(parts, { type: object.mediaType });
}

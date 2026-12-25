import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import { EPIC_READ_ARTIFACT_OBJECT_RANGE_MAX_BYTES } from "@traycer/protocol/host/epic/artifact-objects";
import { toByteArray } from "react-native-quick-base64";
import { call, type Remote } from "../../../live/directory/rpc";
import { onAccountLeft } from "../../auth/account-scope";
import type { ReadReply } from "./viewer/protocol";

export type ObjectRef = Pick<
  ArtifactObjectRef,
  "sha256" | "byteLength" | "mediaType"
>;

/** Recent spans, so a page that opens again draws without the network. */
const BUDGET = 24 * 1024 * 1024;
const kept = new Map<string, Extract<ReadReply, { base64: string }>>();
let size = 0;
onAccountLeft(() => {
  kept.clear();
  size = 0;
});

function keep(key: string, reply: Extract<ReadReply, { base64: string }>) {
  if (reply.base64.length > BUDGET / 4) return;
  size += reply.base64.length - (kept.get(key)?.base64.length ?? 0);
  kept.delete(key);
  kept.set(key, reply);
  for (const [oldest, entry] of kept) {
    if (size <= BUDGET) break;
    kept.delete(oldest);
    size -= entry.base64.length;
  }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = (): void => {
      clearTimeout(timer);
      reject(new Error("Cancelled."));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}

/**
 * One span of an artifact's file. The computer may still be fetching the file
 * from another one, so it is asked again until it has it.
 */
export async function readObject(
  remote: Remote,
  epicId: string,
  sha256: string,
  offset: number,
  length: number,
  /** False for bytes on their way to a file, which would push pages out. */
  remember: boolean,
  signal: AbortSignal,
): Promise<ReadReply> {
  const key = `${sha256}:${offset}:${length}`;
  const held = kept.get(key);
  if (held !== undefined) {
    kept.delete(key);
    kept.set(key, held);
    return held;
  }
  let delay = 500;
  for (;;) {
    if (signal.aborted) throw new Error("Cancelled.");
    let answer;
    try {
      answer = await call(
        remote,
        "epic.readArtifactObject",
        { epicId, sha256, want: { kind: "range", offset, length } },
        signal,
      );
    } catch (error) {
      if (error instanceof HostRpcError && error.code === "E_HOST_UNSUPPORTED")
        return { unavailable: "missing" };
      throw error;
    }
    if (answer.kind === "unavailable") return { unavailable: answer.reason };
    if (answer.kind === "bytes") {
      if (answer.offset !== offset)
        throw new Error("Artifact span offset does not match the request");
      const reply = {
        base64: answer.bytesBase64,
        totalBytes: answer.totalBytes,
        mediaType: answer.mediaType,
      };
      if (remember) keep(key, reply);
      return reply;
    }
    if (answer.kind !== "downloading")
      throw new Error("Expected artifact object bytes");
    await wait(delay, signal);
    delay = Math.min(delay * 2, 2000);
  }
}

/** Reads the first `limit` bytes of a file, or all of it when it is `null`. */
export async function readPieces(
  remote: Remote,
  epicId: string,
  object: ObjectRef,
  limit: number | null,
  signal: AbortSignal,
  take: (piece: Uint8Array) => Promise<void> | void,
): Promise<void> {
  const total = Math.min(object.byteLength, limit ?? object.byteLength);
  let offset = 0;
  while (offset < total) {
    const reply = await readObject(
      remote,
      epicId,
      object.sha256,
      offset,
      Math.min(EPIC_READ_ARTIFACT_OBJECT_RANGE_MAX_BYTES, total - offset),
      false,
      signal,
    );
    if ("unavailable" in reply) throw new Error("File unavailable.");
    const piece = toByteArray(reply.base64);
    if (piece.length === 0) throw new Error("File unavailable.");
    await take(piece);
    offset += piece.length;
  }
}

/** As `readPieces`, for a file small enough to hold. */
export async function readBytes(
  remote: Remote,
  epicId: string,
  object: ObjectRef,
  limit: number | null,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const bytes = new Uint8Array(
    Math.min(object.byteLength, limit ?? object.byteLength),
  );
  let offset = 0;
  await readPieces(remote, epicId, object, limit, signal, (piece) => {
    bytes.set(piece, offset);
    offset += piece.length;
  });
  return bytes;
}

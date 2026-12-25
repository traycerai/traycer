import { webCryptoSha256Hex } from "@traycer-clients/shared/cloud-chat/bytes";
import type { CloudChatIdentity } from "@traycer/protocol/host/epic/cloud-chat";
import type { FileEditReason } from "@traycer/protocol/persistence/epic/content-blocks";
import { decodeCloudChatPayload } from "@/lib/chats/cloud-chat-payloads";
import type { ComputerClient } from "../../../../client";
import { accountPeer, call } from "../../../../live/directory/rpc";

interface PublishedText {
  /** `null` when the published copy does not hold it. */
  readonly text: string | null;
  /** What to say when this is only the first part of it. */
  readonly notice: string | null;
}

/**
 * A text a block of a teammate's published chat names by its hash. Their
 * computer holds the original, so it comes from the published copy. A read
 * that fails throws, so that it can be tried again.
 */
export async function publishedText(
  computer: ComputerClient,
  identity: CloudChatIdentity,
  ref: {
    readonly kind: "file-snapshot" | "plan-content";
    readonly sha256: string;
  },
): Promise<PublishedText> {
  const peer = accountPeer(computer, "epic.readCloudChatPayload");
  const answer = await call(
    peer,
    "epic.readCloudChatPayload",
    { ...identity, ref },
    peer.signal,
  );
  const payload = await decodeCloudChatPayload(answer, ref, webCryptoSha256Hex);
  if (payload.kind !== "text") return { text: null, notice: null };
  return {
    text: payload.text,
    notice: payload.isTruncated
      ? `Showing the first part of ${payload.byteLength} bytes.`
      : null,
  };
}

/** Both sides of a file edit, with why there is no diff when one is missing. */
export async function publishedDiff(
  computer: ComputerClient,
  identity: CloudChatIdentity,
  {
    beforeHash,
    afterHash,
  }: { readonly beforeHash: string | null; readonly afterHash: string | null },
): Promise<{
  readonly beforeContent: string | null;
  readonly afterContent: string | null;
  readonly reason: FileEditReason;
  readonly partial: string | null;
}> {
  const side = (sha256: string | null) =>
    sha256 === null
      ? Promise.resolve(null)
      : publishedText(computer, identity, { kind: "file-snapshot", sha256 });
  const [before, after] = await Promise.all([
    side(beforeHash),
    side(afterHash),
  ]);
  return {
    beforeContent: before?.text ?? null,
    afterContent: after?.text ?? null,
    reason:
      before?.text === null || after?.text === null
        ? "blob_missing"
        : "snapshot",
    partial: after?.notice ?? before?.notice ?? null,
  };
}

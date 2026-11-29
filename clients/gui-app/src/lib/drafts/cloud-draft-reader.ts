import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  canonicalJsonStringify,
  isJsonValue,
} from "@traycer/protocol/persistence/chat-sync/json";
import type { CloudChatIdentity } from "@traycer/protocol/host/epic/cloud-chat";
import type { CloudChatReadPort } from "@traycer-clients/shared/cloud-chat/cloud-chat-reader";
import {
  utf8Bytes,
  type Sha256Hex,
} from "@traycer-clients/shared/cloud-chat/bytes";
import {
  decodeDraftHeadDocument,
  decodeDraftHeadDocumentV11,
  DRAFT_HEAD_DOCUMENT_CORRUPTION_MESSAGES,
  type DraftHeadDocumentCorruptionReason,
} from "@traycer/protocol/persistence/draft/document";
import type {
  DraftComposerHeadV11,
  DraftHeadReaderRecord,
} from "@traycer/protocol/persistence/draft/schemas";

/**
 * Byte-pipe read of a published draft head. Same digest-before-parse
 * discipline as `readCloudChat`; draft/v1 names no shards so this spends
 * no part egress.
 */
export interface ReadCloudDraftOptions {
  readonly identity: CloudChatIdentity;
  readonly port: CloudChatReadPort;
  readonly sha256Hex: Sha256Hex;
  readonly expectedHeadSha256?: string;
}

export type CloudDraftReadOutcome =
  | { readonly kind: "ok"; readonly record: DraftHeadReaderRecord }
  | { readonly kind: "unpublished" }
  | { readonly kind: "moved" }
  | {
      readonly kind: "needs-newer-app";
      readonly message: string;
    }
  | {
      readonly kind: "ambiguous-identity";
      readonly resolvedOwnerUserId: string | null;
    }
  | {
      readonly kind: "corrupt";
      readonly reason:
        | DraftHeadDocumentCorruptionReason
        | "head-digest-mismatch";
      readonly message: string;
      readonly diagnostic: string;
    };

type VerifiedCloudDraftHead =
  | { readonly kind: "ok"; readonly head: string }
  | Exclude<CloudDraftReadOutcome, { readonly kind: "ok" }>;

async function readVerifiedCloudDraftHead(
  options: ReadCloudDraftOptions,
): Promise<VerifiedCloudDraftHead> {
  const resolved = await options.port.resolveHead(options.identity);
  const { outcome } = resolved;
  if (outcome.status === "unpublished" || outcome.status === "missing") {
    return { kind: "unpublished" };
  }
  if (outcome.status === "ambiguous-identity") {
    return {
      kind: "ambiguous-identity",
      resolvedOwnerUserId: outcome.resolvedOwnerUserId,
    };
  }
  if (
    options.expectedHeadSha256 !== undefined &&
    outcome.headSha256 !== options.expectedHeadSha256
  )
    return { kind: "moved" };
  const documentDigest = await options.sha256Hex(utf8Bytes(outcome.head));
  if (documentDigest !== outcome.headSha256) {
    return {
      kind: "corrupt",
      reason: "head-digest-mismatch",
      message:
        "This draft's stored record did not match its expected contents and could not be opened.",
      diagnostic: `Head document hashes to ${documentDigest} but the row promises ${outcome.headSha256}`,
    };
  }
  return { kind: "ok", head: outcome.head };
}

export async function readCloudDraft(
  options: ReadCloudDraftOptions,
): Promise<CloudDraftReadOutcome> {
  const verified = await readVerifiedCloudDraftHead(options);
  if (verified.kind !== "ok") return verified;
  const decoded = decodeDraftHeadDocument(verified.head);
  if (decoded.status === "corrupt") {
    if (decoded.reason === "schema-rejected") {
      return {
        kind: "needs-newer-app",
        message: decoded.message,
      };
    }
    return {
      kind: "corrupt",
      reason: decoded.reason,
      message: DRAFT_HEAD_DOCUMENT_CORRUPTION_MESSAGES[decoded.reason],
      diagnostic: decoded.diagnostic,
    };
  }
  return { kind: "ok", record: decoded.record };
}

export interface CloudWholeDraftHead {
  readonly head: DraftComposerHeadV11;
  readonly sha256: string;
}

/** Read the exact portable whole head from the pool and verify its stored bytes. */
export async function readCloudWholeDraft(
  options: ReadCloudDraftOptions,
): Promise<CloudWholeDraftHead | null> {
  const verified = await readVerifiedCloudDraftHead(options);
  if (verified.kind !== "ok") return null;
  const decoded = decodeDraftHeadDocumentV11(verified.head);
  if (
    decoded.status !== "ok" ||
    decoded.record.hostLocal.hostId !== POOL_HOST_ID
  )
    return null;
  const { operationId: _id, requestSha256: _request, ...head } = decoded.record;
  const sha256 = await wholeDraftHeadDigest(head, options.sha256Hex);
  return sha256 === null ? null : { head, sha256 };
}

export function wholeDraftHeadDigest(
  head: DraftComposerHeadV11,
  sha256Hex: Sha256Hex,
): Promise<string | null> {
  return isJsonValue(head)
    ? sha256Hex(utf8Bytes(canonicalJsonStringify(head)))
    : Promise.resolve(null);
}

export async function readCloudWholeDraftDigest(
  options: ReadCloudDraftOptions,
): Promise<string | null> {
  return (await readCloudWholeDraft(options))?.sha256 ?? null;
}

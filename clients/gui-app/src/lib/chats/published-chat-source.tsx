import { createContext, useContext } from "react";
import type { CloudChatIdentity } from "@traycer/protocol/host/epic/cloud-chat";
import type { FileEditReason } from "@traycer/protocol/persistence/epic/content-blocks";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { useCloudChatPayload } from "@/hooks/chats/use-cloud-chat-queries";
import type { CloudChatPayloadBytes } from "@/lib/chats/cloud-chat-payloads";
import { redialHostForRetry } from "@/lib/host/session-connectivity";

/**
 * Where a chat surface's HEAVY content comes from, when it is not this
 * machine's own stores.
 *
 * ## Why a context rather than a prop or a smarter adapter
 *
 * A chat's diffs and full plans are not in the chat document. The blocks carry
 * content-addressed hashes, and the components that expand them
 * (`FileChangeInlineDiff`, the plan modal) fetch by hash from the LOCAL host's
 * snapshot store and the tab host's `agent.gui.getPlan`. That is right for a
 * live chat and wrong for a published copy of someone else's: the reading host
 * does not hold the owner's blobs, so expanding one reported `blob_missing`
 * for content that was sitting in the cloud the whole time.
 *
 * The fetch decision lives INSIDE those segments, several layers below anything
 * the tile hands down, and they are shared with every live chat - so the source
 * cannot be threaded as a prop without touching every intermediate renderer.
 * A context is the seam that reaches them without doing that.
 *
 * ## Null is the live path, and it is byte-identical
 *
 * Only published tiles supply the context. With the default null context,
 * consumers render a separate live component without cloud hooks. Even a
 * disabled cloud query would allocate an observer per block and require a
 * QueryClientProvider.
 */

export interface PublishedChatSource {
  /** The triple every cloud read is addressed by. */
  readonly identity: CloudChatIdentity;
  /** The tab's host client - the one serving this tile's byte pipe. */
  readonly client: HostClient<HostRpcRegistry> | null;
}

/**
 * Exported so {@link PublishedChatSourceProvider} can live in its own module:
 * this file holds hooks and helpers, and a file that exports BOTH components
 * and non-components breaks fast refresh for every consumer of it.
 */
export const PublishedChatSourceContext =
  createContext<PublishedChatSource | null>(null);

/** The published source for this subtree, or `null` on every live surface. */
export function usePublishedChatSource(): PublishedChatSource | null {
  return useContext(PublishedChatSourceContext);
}

/**
 * A published file_change's before/after text, in the shape
 * `useSnapshotDiffQuery` already returns.
 *
 * Matching that shape is deliberate: the segment's rendering, its spinner rule
 * and its reason copy stay untouched, and the only thing that differs between a
 * live chat and a published one is which of two disabled-or-enabled queries
 * answered.
 *
 * `reason` is derived rather than carried. A cloud payload arrives as bytes or
 * as an explicit unavailability, and those map onto the reasons this surface
 * already draws - so a published diff whose blob was never uploaded renders the
 * same banner a local one does, rather than a new vocabulary for the same fact.
 *
 * A transport FAILURE is the one answer that does NOT map onto them, and it
 * travels in `failure` instead - see {@link PayloadReadFailure}.
 */
export interface PublishedSnapshotDiff {
  readonly data:
    | {
        readonly beforeContent: string | null;
        readonly afterContent: string | null;
        readonly reason: FileEditReason;
      }
    | undefined;
  readonly isLoading: boolean;
  /** Set when either side was served as a prefix. See {@link PayloadExtent}. */
  readonly truncation: PayloadExtent | null;
  /**
   * Set when a side's read FAILED rather than answered. Mutually exclusive with
   * `data`: a diff missing one of its halves is not a diff.
   */
  readonly failure: PayloadReadFailure | null;
}

/**
 * A read that failed on the WIRE, carrying the only thing a reader can do about
 * it.
 *
 * Error is not absence, and folding one into the other is a lie the reader
 * cannot detect: `blob_missing` says the owner never uploaded these bytes, so
 * looking again is pointless and the surface correctly offers nothing. An
 * exhausted retry says the request never completed - the bytes may be sitting
 * in the cloud, one reconnect away.
 *
 * `useCloudChatPayload` retries twice on its own, so anything that gets this
 * far has already spent them; `retry` is the reader asking for a fresh set, not
 * a first attempt.
 */
export interface PayloadReadFailure {
  /** Re-issues the reads that failed - and only those. */
  readonly retry: () => void;
}

/** A Retry asks the host the payload reads go through to redial. */
function redialSourceHost(client: PublishedChatSource["client"]): void {
  const hostId = client?.getActiveHostId() ?? null;
  if (hostId !== null) redialHostForRetry(hostId);
}

/** One side's answer, as much of a payload query as the derivation reads. */
interface SnapshotSideAnswer {
  /** The decoder's union, so a contract change reaches this file as an error. */
  readonly data: CloudChatPayloadBytes | undefined;
  readonly isError: boolean;
}

/**
 * Whether a side this block ACTUALLY asked for failed on the wire.
 *
 * The hash gate is not decoration: a side with no hash runs a disabled query,
 * and a disabled query that still holds an old error would otherwise fail a
 * diff that never needed it.
 */
function sideFailed(hash: string | null, side: SnapshotSideAnswer): boolean {
  return hash !== null && side.isError;
}

/**
 * Combine both payload answers in the shape the segment expects. Separate
 * this logic and sideFailed to stay within the complexity limit. Check
 * pending reads before failures, and failures before missing blobs.
 */
function snapshotDiffResult(input: {
  readonly enabled: boolean;
  readonly beforeHash: string | null;
  readonly afterHash: string | null;
  readonly before: SnapshotSideAnswer;
  readonly after: SnapshotSideAnswer;
  /** Handed in rather than derived, so this stays a pure function of answers. */
  readonly retry: () => void;
}): PublishedSnapshotDiff {
  if (!input.enabled) {
    return {
      data: undefined,
      isLoading: false,
      truncation: null,
      failure: null,
    };
  }
  const beforePending =
    input.beforeHash !== null && input.before.data === undefined;
  const afterPending =
    input.afterHash !== null && input.after.data === undefined;
  if (
    (beforePending && !input.before.isError) ||
    (afterPending && !input.after.isError)
  ) {
    return {
      data: undefined,
      isLoading: true,
      truncation: null,
      failure: null,
    };
  }
  // A side that FAILED has produced no evidence about its blob, so neither half
  // of the answer below is available: `payloadText` would read its absent data
  // as `null` and the diff would report `blob_missing` - a permanent verdict
  // for a retryable fault. EITHER side is enough, because a diff needs both.
  if (
    sideFailed(input.beforeHash, input.before) ||
    sideFailed(input.afterHash, input.after)
  ) {
    return {
      data: undefined,
      isLoading: false,
      truncation: null,
      failure: { retry: input.retry },
    };
  }
  const beforeText = payloadText(input.before.data);
  const afterText = payloadText(input.after.data);
  // A hash the block names but the cloud REFUSED to serve is the same fact the
  // local store reports as a missing blob, and the segment already draws it.
  const missing =
    (input.beforeHash !== null && beforeText === null) ||
    (input.afterHash !== null && afterText === null);
  return {
    data: {
      beforeContent: beforeText,
      afterContent: afterText,
      reason: missing ? "blob_missing" : "snapshot",
    },
    isLoading: false,
    // Either side being a prefix makes the DIFF partial - a complete "after"
    // against a truncated "before" invents changes at the cut.
    truncation:
      payloadExtent(input.after.data) ?? payloadExtent(input.before.data),
    failure: null,
  };
}

export function usePublishedSnapshotDiff(args: {
  readonly source: PublishedChatSource | null;
  readonly beforeHash: string | null;
  readonly afterHash: string | null;
  readonly enabled: boolean;
}): PublishedSnapshotDiff {
  const identity = args.source?.identity ?? null;
  const client = args.source?.client ?? null;
  const before = useCloudChatPayload({
    client,
    identity,
    ref:
      args.beforeHash === null
        ? null
        : { kind: "file-snapshot", sha256: args.beforeHash },
    enabled: args.enabled && args.beforeHash !== null,
  });
  const after = useCloudChatPayload({
    client,
    identity,
    ref:
      args.afterHash === null
        ? null
        : { kind: "file-snapshot", sha256: args.afterHash },
    enabled: args.enabled && args.afterHash !== null,
  });
  // Only the sides that FAILED are re-issued. A payload is content-addressed,
  // so a side that answered holds bytes that cannot become different bytes -
  // refetching it would spend a request to receive what it already has.
  const retry = (): void => {
    redialSourceHost(client);
    if (before.isError) void before.refetch();
    if (after.isError) void after.refetch();
  };
  return snapshotDiffResult({
    enabled: args.enabled,
    beforeHash: args.beforeHash,
    afterHash: args.afterHash,
    before,
    after,
    retry,
  });
}

/**
 * A published plan's full markdown, or `null` when the cloud cannot serve it.
 *
 * Missing content falls back to the saved preview. A failed read also returns
 * null markdown but supplies a retry through {@link PayloadReadFailure}.
 */
export function usePublishedPlanContent(args: {
  readonly source: PublishedChatSource | null;
  readonly contentHash: string | null;
  readonly enabled: boolean;
}): {
  readonly markdown: string | null;
  readonly isLoading: boolean;
  readonly truncation: PayloadExtent | null;
  readonly failure: PayloadReadFailure | null;
} {
  const query = useCloudChatPayload({
    client: args.source?.client ?? null,
    identity: args.source?.identity ?? null,
    ref:
      args.contentHash === null
        ? null
        : { kind: "plan-content", sha256: args.contentHash },
    enabled: args.enabled && args.contentHash !== null,
  });
  if (!args.enabled || args.contentHash === null) {
    return {
      markdown: null,
      isLoading: false,
      truncation: null,
      failure: null,
    };
  }
  if (query.data === undefined && !query.isError) {
    return { markdown: null, isLoading: true, truncation: null, failure: null };
  }
  if (query.isError) {
    return {
      markdown: null,
      isLoading: false,
      truncation: null,
      failure: {
        retry: () => {
          redialSourceHost(args.source?.client ?? null);
          void query.refetch();
        },
      },
    };
  }
  return {
    markdown: payloadText(query.data),
    isLoading: false,
    truncation: payloadExtent(query.data),
    failure: null,
  };
}

/**
 * How much of a payload this actually is.
 *
 * The cloud reader deliberately serves a bounded PREFIX of a large payload and
 * says so on the response. Keep the flag beside the text so every consumer can
 * disclose truncation.
 */
export interface PayloadExtent {
  readonly isTruncated: boolean;
  readonly byteLength: number;
}

function payloadExtent(
  // The decoder's own union, not a structural echo of it. Optional fields here
  // would keep compiling if `text` ever stopped carrying `isTruncated` - and
  // the truncation notice would just stop appearing, which is the one failure
  // this whole path exists to prevent.
  payload: CloudChatPayloadBytes | undefined,
): PayloadExtent | null {
  if (payload === undefined) return null;
  if (payload.kind !== "text") return null;
  if (!payload.isTruncated) return null;
  return { isTruncated: true, byteLength: payload.byteLength };
}

/**
 * Kept as one function so the diff and the plan cannot drift into describing
 * the same limit two ways.
 */
export function payloadTruncationNotice(extent: PayloadExtent): string {
  return `Showing the first part of ${extent.byteLength} bytes.`;
}

/**
 * Text out of a payload, or `null` for every answer that is not text.
 *
 * `unavailable`, `digest-mismatch` and `ambiguous-identity` collapse here on
 * purpose: they are different facts, a reader can act on none of them
 * differently, and the surfaces above already have one marker for "this content
 * is not here".
 *
 * A transport failure is NOT one of them and must never be routed through here.
 * It is the one outcome a reader can act on, its `data` is `undefined` for a
 * reason that has nothing to do with the blob, and both callers branch on
 * `isError` before they ever ask this function - see {@link PayloadReadFailure}.
 */
function payloadText(
  payload: CloudChatPayloadBytes | undefined,
): string | null {
  if (payload === undefined) return null;
  if (payload.kind !== "text") return null;
  return payload.text;
}

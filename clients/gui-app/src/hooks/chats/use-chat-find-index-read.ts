import { useEffect, useEffectEvent, useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ChatFindIndexRead } from "@/components/chat/chat-find-index";
import { skeletonOrdinalOf } from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import { TRANSCRIPT_JUMP_TTL_MS } from "@/stores/chats/chat-tab-transcript-jump-store";
import {
  currentChatStream,
  type ChatReadPeer,
  useChatLocateRowAnswer,
  useFocusedLocate,
  type ChatLocateRowAnswer,
} from "@/hooks/chats/use-chat-locate-row";
import type { HostRpcRegistry } from "@/lib/host";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

export interface ChatFindIndexReadArgs extends Pick<
  ChatReadPeer,
  "poolStream"
> {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly chatId: string;
  readonly transcriptWindow: TranscriptWindow | null;
  /** The connection the window was served on (`transcriptBaselineEpoch`). */
  readonly baselineEpoch: number;
  /** The index hit find is confirming, or `null` when no read is outstanding. */
  readonly read: ChatFindIndexRead | null;
  /** `ChatSessionState.requestFindReadOrdinal` of the chat's session store. */
  readonly requestFindReadOrdinal: (ordinal: number | null) => void;
  /** The row cannot be placed, so the hit cannot be confirmed. */
  readonly onReadFailed: (messageId: string) => void;
  /** Focused lists no row of the record, so the match paints nowhere in it. */
  readonly onReadHidden: (messageId: string) => void;
}

function readableOrdinalOf(located: ChatLocateRowAnswer): number | null {
  if (located.status === "found") return located.ordinal;
  return located.status === "hidden" ? located.lastListedOrdinal : null;
}

/**
 * Hydrates the row an index hit names, WITHOUT moving the viewport, so the
 * client scan can confirm or drop the hit.
 *
 * The row is placed the way a cold jump target is: the skeleton first - a user
 * or steer row's id, or a held assistant record's row id - and the host's
 * `chat.locateRow` only when the skeleton cannot say, which is an assistant
 * record whose turn-keyed rows are cold. The ordinal goes to the store as
 * required hydration, which is the only thing that will fetch the row: nothing
 * scrolls to it.
 *
 * A read the host settles without a row, one it rejects, and one still
 * outstanding after the jump TTL - unplaced, or placed but never hydrated - all
 * fail the same way: `onReadFailed`, and the ordinal is released. Find then
 * treats the hit as unconfirmed rather than waiting on it.
 *
 * A record whose last row Focused hides is read through its last listed row.
 * One with no listed row is not read at all: `onReadHidden`.
 */
export function useChatFindIndexRead(args: ChatFindIndexReadArgs): void {
  const {
    baselineEpoch,
    chatId,
    client,
    epicId,
    onReadFailed,
    onReadHidden,
    poolStream,
    read,
    requestFindReadOrdinal,
    transcriptWindow,
  } = args;
  // Keyed on the strings, not the object: a controller that rebuilds an equal
  // read per render must not restart the wait or re-request the row.
  const messageId = currentChatStream(poolStream)
    ? (read?.messageId ?? null)
    : null;
  const target = read?.target ?? null;

  const skeletonOrdinal = useMemo(
    () =>
      transcriptWindow === null || target === null
        ? null
        : skeletonOrdinalOf(transcriptWindow, target),
    [target, transcriptWindow],
  );
  const located = useChatLocateRowAnswer({
    client,
    epicId,
    chatId,
    target:
      messageId === null || skeletonOrdinal !== null
        ? null
        : { kind: "message", messageId },
    epoch: transcriptWindow?.epoch ?? 0,
    ...(poolStream === undefined ? {} : { poolStream }),
    focused: useFocusedLocate(transcriptWindow, baselineEpoch),
  });
  const ordinal = skeletonOrdinal ?? readableOrdinalOf(located);
  const locateMissing =
    skeletonOrdinal === null && located.status === "missing";
  const locateHidden = ordinal === null && located.status === "hidden";

  // The hold follows the ORDINAL, not the target string. Released only when the
  // read ends or moves to another message, and on unmount - a separate effect
  // from the one below, so a new ordinal for the same read replaces the old one
  // without a release in between, and a re-target that lands on the SAME row
  // (a located record whose row id the skeleton now names) keeps it.
  useEffect(() => {
    if (messageId === null) return;
    return () => requestFindReadOrdinal(null);
  }, [messageId, poolStream, requestFindReadOrdinal]);

  useEffect(() => {
    if (
      messageId === null ||
      ordinal === null ||
      !currentChatStream(poolStream)
    )
      return;
    requestFindReadOrdinal(ordinal);
  }, [messageId, ordinal, poolStream, requestFindReadOrdinal]);

  const failRead = useEffectEvent((failedMessageId: string): void => {
    if (!currentChatStream(poolStream)) return;
    onReadFailed(failedMessageId);
    requestFindReadOrdinal(null);
  });

  const hideRead = useEffectEvent((hiddenMessageId: string) => {
    if (currentChatStream(poolStream)) onReadHidden(hiddenMessageId);
  });

  useEffect(() => {
    if (messageId === null || !locateMissing) return;
    failRead(messageId);
  }, [locateMissing, messageId]);

  useEffect(() => {
    if (messageId === null || !locateHidden) return;
    hideRead(messageId);
  }, [locateHidden, messageId]);

  // Bounds the WHOLE read, not just the wait for an ordinal: a placed row whose
  // hydration never lands (a dropped range, an invalidated window) would
  // otherwise hold the read forever. Restarted only by a new read - the find
  // side moves on the moment the row lands - and stood down once the host has
  // already said no, so a read fails once.
  useEffect(() => {
    if (messageId === null || locateMissing || locateHidden) return;
    const timer = window.setTimeout(() => {
      failRead(messageId);
    }, TRANSCRIPT_JUMP_TTL_MS);
    return () => window.clearTimeout(timer);
  }, [locateHidden, locateMissing, messageId, poolStream, target]);
}

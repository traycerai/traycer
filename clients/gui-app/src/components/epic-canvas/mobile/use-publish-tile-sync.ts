import { useCallback } from "react";
import { useChatStreamSyncState } from "@/hooks/chats/use-chat-stream-sync-state";
import { usePublishSurfaceSync } from "@/hooks/sync/use-publish-surface-sync";
import { useStreamSyncingSpell } from "@/hooks/sync/use-stream-syncing-spell";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  CHAT_TITLE_KIND_LABELS,
  type ChatTitleKind,
} from "@/lib/bots-in-tasks/chat-title-kind";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import { useEpicHostTransportStatus, useEpicShown } from "@/lib/epic-selectors";
import { NO_STREAM_SYNCING_SPELL } from "@/lib/sync/stream-syncing-state";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { SURFACE_SYNC_RANK } from "@/stores/sync/surface-sync-store";

/** Reports the task's own stream to the phone shell's one sync indicator. */
export function usePublishTaskSync(epicId: string): void {
  // The Epic's own leg, RAW. `useEpicConnectionStatus` is a lossy blend of this
  // and the host's cloud link (see `epic-sync-pill-state.ts`), and a cloud-only
  // drop is not this strip's subject: the canvas, the tab list and the sidebar
  // panels are all served by the GUI↔host stream, so that is the one whose
  // absence makes what they are showing stale.
  const epicTransportStatus = useEpicHostTransportStatus();
  const epicShown = useEpicShown();
  const epicSpell = useStreamSyncingSpell({
    status: epicTransportStatus,
    hasContent: epicShown,
    identity: epicId,
  });
  // The session's own wake, not the app-wide one - this always runs under a
  // live session, and the handle is what names this Epic's socket.
  const epicHandle = useMaybeOpenEpicHandle();
  const wakeEpicTransport = useCallback(() => {
    epicHandle?.wakeTransport();
  }, [epicHandle]);
  // REPORTED, not rendered. The one indicator lives in the app shell so it
  // neither moves nor restarts its animation when the surface speaking for it
  // changes; ordering against the session and chat legs is the store's rank.
  usePublishSurfaceSync({
    // Host-scoped: an epic id is host-minted, so the bare id names a different
    // Epic on another machine.
    key: `epic:${epicHandle?.hostId ?? "unresolved"}:${epicId}`,
    rank: SURFACE_SYNC_RANK.epic,
    label: "Task",
    spell: epicSpell,
    wake: epicHandle === null ? null : wakeEpicTransport,
  });
}

/** Reports the stream of the chat a phone's tile shows, beside the task's. */
export function usePublishChatSync(
  epicId: string,
  tile: EpicCanvasTileRef,
): void {
  // A chat is the one tile kind whose own stream can be away while its content
  // stays on screen with nothing said about it. Terminals already overlay
  // theirs, a shell window already banners its own, and every artifact kind is
  // served by the Epic stream the outer strip covers. `null` for the rest, so
  // the hook is unconditional and simply resolves no session.
  const isChat = tile.type === "chat";
  // The chat's kind names the sync indicator: Bot, Thread or Agent.
  const chatTitleKind = useMaybeEpicStore<ChatTitleKind>(
    (state) => (isChat ? chatTitleKindIn(state, tile.id) : "chat"),
    "chat",
  );
  const chatSync = useChatStreamSyncState(
    epicId,
    tile.id,
    isChat ? tile.hostId : null,
  );
  // Run the clock on THIS chat's outage whether or not the strip is drawn. The
  // suppression below hides the strip while the Epic's is speaking, and the
  // Epic's stream typically returns first: a clock that lived inside the hidden
  // strip would start over at that hand-off, so one continuous chat outage
  // would read as a fresh "Syncing…" a minute in, and would set its animation
  // running again past the bound the escalation exists to impose. Keyed on the
  // tile's host and id, so swiping to a different chat starts a new spell
  // instead of inheriting this one's verdict.
  const chatSpell = useStreamSyncingSpell({
    status: chatSync.status,
    hasContent: chatSync.hasContent,
    identity: `chat:${tile.hostId}:${tile.id}`,
  });
  // REPORTED, not rendered. The one indicator lives in the app shell, which
  // orders this against the session and Epic legs by rank - so there is no
  // suppression to coordinate here, and a hand-off changes what the indicator
  // says rather than which element says it.
  //
  // A non-chat tile publishes a spell that never runs. Its stream is either
  // covered by the Epic's report (every artifact kind), or already narrated by
  // the tile itself (a terminal's overlay, a shell window's banner).
  usePublishSurfaceSync({
    // Host-scoped: a chat id is host-minted, so the same id names a different
    // conversation on another machine.
    key: `chat:${tile.hostId}:${tile.id}`,
    rank: SURFACE_SYNC_RANK.chat,
    label: CHAT_TITLE_KIND_LABELS[chatTitleKind],
    spell: isChat ? chatSpell : NO_STREAM_SYNCING_SPELL,
    wake: isChat ? chatSync.wake : null,
  });
}

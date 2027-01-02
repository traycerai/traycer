import { useState, useSyncExternalStore } from "react";
import type { TranscriptShownListener } from "@/components/chat/transcript-shown-context";
import type { OpeningChat } from "@/components/epic-canvas/renderers/chat-tile-opening";
import type { TileSurfaceEnvironment } from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { useReturningBox } from "@/components/epic-canvas/hooks/use-returning-box";
import type { StartupChatTile } from "@/lib/composer/startup-keys";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  selectOpeningHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";

/** The chat a hosted record was drawn for before its task opened. */
export interface OpeningRecord {
  readonly chat: OpeningChat;
  readonly tile: StartupChatTile;
  /**
   * What the chat's message box runs on, for a chat the person returns to:
   * its box stands before the chat arrives. `null` for a new task's first
   * chat, whose handoff says it.
   */
  readonly returning: ChatRunSettings | null;
}

/**
 * The opening this record draws, kept for the record's life once seen so the
 * dock it placed stays where the live chat finds it, whether or not the
 * task's session was there when it first drew; `null` for a record drawn with
 * no first message of this window's on its way.
 */
export function useRecordOpening(
  environment: TileSurfaceEnvironment,
): OpeningRecord | null {
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const [latched, setLatched] = useState<OpeningRecord | null>(null);
  const candidate =
    latched === null &&
    userId !== null &&
    environment !== null &&
    environment.identity.tileKind === "chat"
      ? {
          chat: {
            userId,
            hostId: environment.identity.hostId,
            epicId: environment.placement.epicId,
            chatId: environment.identity.contentId,
          },
          tile: {
            epicId: environment.placement.epicId,
            chatId: environment.identity.contentId,
            viewTabId: environment.placement.viewTabId,
            tileInstanceId: environment.identity.instanceId,
          },
          returning: null,
        }
      : null;
  const returning = useReturningBox(
    environment?.placement.epicId ?? null,
    environment === null
      ? null
      : {
          type: environment.identity.tileKind,
          hostId: environment.identity.hostId,
          id: environment.identity.contentId,
        },
  );
  const awaited = useInitialChatHandoffStore(
    (state) =>
      candidate !== null &&
      selectOpeningHandoff(state, candidate.chat) !== null,
  );
  if (candidate !== null && (awaited || returning !== null))
    setLatched(awaited ? candidate : { ...candidate, returning });
  return latched;
}

/** Whether the record still names the chat tile its opening was drawn for. */
export function namesOpeningTile(
  environment: TileSurfaceEnvironment,
  tile: StartupChatTile,
): boolean {
  return (
    environment === null ||
    (environment.identity.contentId === tile.chatId &&
      environment.placement.epicId === tile.epicId &&
      environment.placement.viewTabId === tile.viewTabId)
  );
}

/**
 * How far the live chat has drawn its transcript: not yet (`none`), its list
 * mounted with its rows held unpainted for their first layout (`mounted`),
 * which the opening's own transcript covers, or shown (`shown`). Kept
 * outside React state so the opening's parts leave in the same commit the
 * live ones arrive in: both are external-store updates.
 */
export function useLiveTranscript(): readonly [
  LiveTranscriptProgress,
  TranscriptShownListener,
] {
  const [store] = useState(createLiveTranscriptStore);
  const progress = useSyncExternalStore(store.subscribe, store.get, store.get);
  return [progress, store.listener];
}

type LiveTranscriptProgress = "none" | "mounted" | "shown";

interface LiveTranscriptStore {
  readonly get: () => LiveTranscriptProgress;
  readonly subscribe: (listener: () => void) => () => void;
  readonly listener: TranscriptShownListener;
}

function createLiveTranscriptStore(): LiveTranscriptStore {
  let progress: LiveTranscriptProgress = "none";
  const listeners = new Set<() => void>();
  const move = (next: "mounted" | "shown"): void => {
    progress = next;
    listeners.forEach((listener) => listener());
  };
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  return {
    get: () => progress,
    subscribe,
    listener: {
      mounted: () => {
        if (progress === "none") move("mounted");
      },
      shown: () => {
        if (progress !== "shown") move("shown");
      },
      isShown: () => progress === "shown",
      subscribe,
    },
  };
}

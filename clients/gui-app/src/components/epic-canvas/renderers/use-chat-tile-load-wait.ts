import {
  createContext,
  useCallback,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { useTileBodyVisibleWhile } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { useClockDeadline } from "@/hooks/use-deadline-reached";
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
  PreSnapshotRetryEvidence,
} from "@/stores/chats/chat-session-store";
import {
  readChatTileLoadEpisode,
  recordChatTileLoadEpisode,
  type ChatTileLoadEpisode,
  type ChatTileWaitIdentity,
} from "@/stores/chats/chat-tile-load-waits";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { CopyOwnerRead } from "@/lib/registries/chat-session-registry";
import { useLoadDeadline } from "@/hooks/host/use-load-deadline";
import { CHAT_LOAD_DEADLINE_MS, type ChatLoadWait } from "./chat-pre-content";

// A substituted copy has its own synthetic ref, but the original tab still
// owns the wait across the live → copy → live transition.
export const SubstitutedChatOccurrenceContext = createContext<{
  readonly instanceId: string;
  readonly ownerRead: CopyOwnerRead;
} | null>(null);

/** A silent reader cannot keep Clone hidden past the chat loading deadline. */
export function useBoundedOwnerRead(
  read: CopyOwnerRead,
  key: string,
): CopyOwnerRead {
  const expired = useLoadDeadline(
    read === "pending" ? key : null,
    CHAT_LOAD_DEADLINE_MS,
  );
  return expired ? "unknown" : read;
}

function elapsedNow(): number {
  return performance.now();
}

// A refusal may predate the tab and a wall-clock correction. Keep the
// deadline in the originating clock even when the reader changes.
export function chatLoadElapsedStart(
  wait: ChatLoadWait,
  retries: PreSnapshotRetryEvidence | null,
): number {
  return wait.inheritsStreak && retries !== null
    ? Math.min(wait.elapsedStart, retries.firstElapsedAt)
    : wait.elapsedStart;
}

export function useChatLoadDeadline(
  wait: ChatLoadWait | null,
  retries: PreSnapshotRetryEvidence | null,
  delayMs: number,
): boolean {
  const deadline =
    wait === null ? null : chatLoadElapsedStart(wait, retries) + delayMs;
  return useClockDeadline(deadline, elapsedNow);
}

function beginEpisode(
  start: Pick<ChatLoadWait, "startedAt" | "elapsedStart">,
  inheritsStreak: boolean,
): ChatTileLoadEpisode {
  return {
    wait: {
      ...start,
      attemptsBefore: 0,
      inheritsStreak,
    },
    loadedReader: null,
    awaitingReader: null,
    refusalBaseline: null,
  };
}

interface SessionLoadEvidence {
  readonly visible: boolean;
  readonly snapshotLoaded: boolean;
  readonly sessionGeneration: number | undefined;
  readonly reloadStartedAt: ChatSessionState["preSnapshotReloadStartedAt"];
  readonly retries: PreSnapshotRetryEvidence | null;
  readonly sameStreak: boolean;
}

function continueEpisode(
  episode: ChatTileLoadEpisode,
  evidence: SessionLoadEvidence,
): ChatTileLoadEpisode {
  const { retries, sameStreak, sessionGeneration } = evidence;
  const { awaitingReader } = episode;
  if (awaitingReader !== null && sessionGeneration !== undefined) {
    const reload = evidence.reloadStartedAt;
    if (
      awaitingReader.sessionGeneration === sessionGeneration &&
      reload !== null &&
      reload !== awaitingReader.reloadStartedAt &&
      reload.elapsedStart <= episode.wait.elapsedStart
    ) {
      return beginEpisode(reload, false);
    }
    return { ...episode, awaitingReader: null };
  }
  if (retries === null || retries.firstElapsedAt >= episode.wait.elapsedStart) {
    return episode;
  }
  if (episode.wait.inheritsStreak) {
    // Retain the earliest observed start even if the next reader has no streak.
    return {
      ...episode,
      wait: {
        ...episode.wait,
        startedAt: retries.firstAt,
        elapsedStart: retries.firstElapsedAt,
      },
    };
  }
  if (sameStreak || sessionGeneration === undefined) return episode;
  // This reader had failures before the retry. Count new refusals from the
  // point where the tile began reading it during this attempt.
  return {
    ...episode,
    refusalBaseline: {
      sessionGeneration,
      streakStartedAt: retries.firstElapsedAt,
    },
    wait: { ...episode.wait, attemptsBefore: retries.count },
  };
}

function observeEpisode(
  episode: ChatTileLoadEpisode | null,
  evidence: SessionLoadEvidence,
): ChatTileLoadEpisode | "first-load" | "replacement" | null {
  const { visible, snapshotLoaded, sessionGeneration, reloadStartedAt } =
    evidence;
  if (episode === null) {
    // A prewarmed handle can be reloaded while the pane is hidden. Remember
    // which reader was loaded so that its own reload timestamp wins on return.
    if (snapshotLoaded && sessionGeneration !== undefined) {
      return {
        ...beginEpisode({ startedAt: 0, elapsedStart: 0 }, false),
        loadedReader: { sessionGeneration, reloadStartedAt },
      };
    }
    return visible ? "first-load" : null;
  }
  const { loadedReader } = episode;
  if (snapshotLoaded && sessionGeneration !== undefined) {
    if (
      loadedReader?.sessionGeneration === sessionGeneration &&
      loadedReader.reloadStartedAt === reloadStartedAt
    ) {
      return episode;
    }
    return {
      ...episode,
      awaitingReader: null,
      loadedReader: { sessionGeneration, reloadStartedAt },
    };
  }
  if (loadedReader === null) return continueEpisode(episode, evidence);
  if (!visible) return episode;
  // Only the reader whose transcript was observed can date its replacement.
  const reloadAt =
    sessionGeneration === loadedReader.sessionGeneration &&
    reloadStartedAt !== loadedReader.reloadStartedAt
      ? reloadStartedAt
      : null;
  return reloadAt === null ? "replacement" : beginEpisode(reloadAt, false);
}

/** Both pre-content bodies read the same episode, even when the tile moves. */
export function useChatTileLoadWait(input: {
  readonly identity: ChatTileWaitIdentity;
  readonly viewTabId: string;
  readonly handle: ChatSessionStoreHandle | null;
  readonly snapshotLoaded: boolean;
}): {
  readonly wait: ChatLoadWait | null;
  readonly restartWait: (attemptsNow: number) => void;
} {
  const { viewTabId, handle, snapshotLoaded } = input;
  const { instanceId, epicId, chatId, hostId } = input.identity;
  const [episode, setEpisode] = useState(() =>
    readChatTileLoadEpisode(input.identity),
  );
  const subscribe = useCallback(
    (notify: () => void) =>
      handle?.store.subscribe(notify) ?? (() => undefined),
    [handle],
  );
  const retries = useSyncExternalStore(
    subscribe,
    () => handle?.store.getState().preSnapshotRetries ?? null,
  );
  const reloadStartedAt = useSyncExternalStore(
    subscribe,
    () => handle?.store.getState().preSnapshotReloadStartedAt ?? null,
  );
  const sessionGeneration = handle?.sessionGeneration;
  // `observeEpisode` never looks at it once the reader's transcript is in.
  const visible = useTileBodyVisibleWhile(
    !snapshotLoaded || sessionGeneration === undefined,
  );
  const refusalBaseline = episode?.refusalBaseline ?? null;
  const sameStreak =
    refusalBaseline !== null &&
    sessionGeneration === refusalBaseline.sessionGeneration &&
    retries?.firstElapsedAt === refusalBaseline.streakStartedAt;

  const next = observeEpisode(episode, {
    visible,
    snapshotLoaded,
    sessionGeneration,
    reloadStartedAt,
    retries,
    sameStreak,
  });
  if (next !== episode) {
    setEpisode(() => {
      if (typeof next !== "string") return next;
      const pending = beginEpisode(
        { startedAt: Date.now(), elapsedStart: performance.now() },
        next === "first-load",
      );
      // Reacquisition may briefly expose no handle. Keep only the previous
      // reader's identity until we can tell a hidden reload from a new reader.
      return next === "replacement" && handle === null && episode !== null
        ? { ...pending, awaitingReader: episode.loadedReader }
        : pending;
    });
  }

  useLayoutEffect(() => {
    if (episode === null) return;
    // Standalone renderers have no canvas membership to own a retained wait.
    const canvas = useEpicCanvasStore.getState().canvasByTabId[viewTabId];
    if (canvas?.tilesByInstanceId[instanceId] === undefined) return;
    recordChatTileLoadEpisode({ instanceId, epicId, chatId, hostId }, episode);
  }, [episode, instanceId, epicId, chatId, hostId, viewTabId]);

  const restartWait = useCallback(
    (attemptsNow: number): void => {
      const next = beginEpisode(
        { startedAt: Date.now(), elapsedStart: performance.now() },
        false,
      );
      const streak = handle?.store.getState().preSnapshotRetries ?? null;
      const refusalBaseline =
        handle === null || streak === null
          ? null
          : {
              sessionGeneration: handle.sessionGeneration,
              streakStartedAt: streak.firstElapsedAt,
            };
      setEpisode({
        ...next,
        refusalBaseline,
        wait: { ...next.wait, attemptsBefore: streak?.count ?? attemptsNow },
      });
    },
    [handle],
  );

  if (episode === null || episode.loadedReader !== null) {
    return { wait: null, restartWait };
  }
  const { wait } = episode;
  return {
    wait:
      sameStreak || wait.attemptsBefore === 0
        ? wait
        : { ...wait, attemptsBefore: 0 },
    restartWait,
  };
}

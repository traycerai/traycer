import {
  createContext,
  useCallback,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import type {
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
import { chatLoadWaitBeganAt, type ChatLoadWait } from "./chat-pre-content";

// A substituted copy has its own synthetic ref, but the original tab still
// owns the wait across the live → copy → live transition.
export const SubstitutedChatOccurrenceContext = createContext<string | null>(
  null,
);

// A live reader can hand off without remounting the tile. Sample the two
// clocks where the timers mount, so the replacement inherits time already
// spent waiting even if the wall clock moved back during the first read.
export function useChatLoadDeadlineAnchor(
  wait: ChatLoadWait | null,
  beganAt: number | null,
): number | null {
  const [mounted] = useState(() => ({
    wall: Date.now(),
    elapsed: performance.now(),
  }));
  const start = wait?.elapsedStart;
  if (beganAt === null || start === undefined || start >= mounted.elapsed)
    return beganAt;
  return Math.min(beganAt, mounted.wall - Math.floor(mounted.elapsed - start));
}

function elapsedStartFor(startedAt: number): number {
  return performance.now() - Math.max(0, Date.now() - startedAt);
}

function beginEpisode(
  startedAt: number,
  inheritsStreak: boolean,
): ChatTileLoadEpisode {
  return {
    wait: {
      startedAt,
      elapsedStart: elapsedStartFor(startedAt),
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
  readonly reloadStartedAt: number | null;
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
      reload < episode.wait.startedAt
    ) {
      return beginEpisode(reload, false);
    }
    return { ...episode, awaitingReader: null };
  }
  const startedAt = chatLoadWaitBeganAt(episode.wait, retries, null);
  if (startedAt < episode.wait.startedAt) {
    // Preserve the earlier clock even when the next reader has no streak.
    const elapsedStart = Math.min(
      episode.wait.elapsedStart ?? Infinity,
      elapsedStartFor(startedAt),
    );
    return { ...episode, wait: { ...episode.wait, startedAt, elapsedStart } };
  }
  if (
    episode.wait.inheritsStreak ||
    sameStreak ||
    retries === null ||
    retries.firstAt >= startedAt ||
    sessionGeneration === undefined
  ) {
    return episode;
  }
  // This reader had failures before the retry. Count new refusals from the
  // point where the tile began reading it during this attempt.
  return {
    ...episode,
    refusalBaseline: { sessionGeneration, streakStartedAt: retries.firstAt },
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
        ...beginEpisode(0, false),
        loadedReader: { sessionGeneration, reloadStartedAt },
      };
    }
    return visible ? "first-load" : null;
  }
  const { loadedReader, wait } = episode;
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
  const startedAt = chatLoadWaitBeganAt(wait, null, reloadAt);
  return startedAt === wait.startedAt
    ? "replacement"
    : beginEpisode(startedAt, false);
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
  const visible = useTileBodyVisible();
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
  const refusalBaseline = episode?.refusalBaseline ?? null;
  const sameStreak =
    refusalBaseline !== null &&
    sessionGeneration === refusalBaseline.sessionGeneration &&
    retries?.firstAt === refusalBaseline.streakStartedAt;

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
      const pending = beginEpisode(Date.now(), next === "first-load");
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
      const next = beginEpisode(Date.now(), false);
      const streak = handle?.store.getState().preSnapshotRetries ?? null;
      const refusalBaseline =
        handle === null || streak === null
          ? null
          : {
              sessionGeneration: handle.sessionGeneration,
              streakStartedAt: streak.firstAt,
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

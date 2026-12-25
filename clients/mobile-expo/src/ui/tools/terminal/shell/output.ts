import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AppState } from "react-native";
import { ManagedCommandOutputStreamClient } from "@traycer-clients/shared/host-transport/managed-command-output-stream-client";
import {
  createManagedCommandOutputStore,
  type ManagedCommandOutputStoreHandle,
} from "@/stores/managed-commands/managed-command-output-store";
import type { Remote } from "../authority";

/**
 * One shell's log, live while its screen is in front and the app is in use.
 * After a pause the old lines stay until the new tail arrives. Someone who has
 * scrolled up keeps their place under a sheet: the log adds no lines then.
 */
export function useShellLog({
  remote,
  taskId,
  commandId,
  focused,
}: {
  remote: Remote;
  taskId: string;
  commandId: string;
  /** Nothing covers the screen. */
  focused: boolean;
}) {
  const [handle, show] = useState<ManagedCommandOutputStoreHandle | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [following, setFollowing] = useState(true);
  const wanted = focused || !following;
  useEffect(() => {
    if (!wanted) return undefined;
    let current: ManagedCommandOutputStoreHandle | null = null;
    let stopWaiting = () => {};
    function open() {
      const next = createManagedCommandOutputStore({
        epicId: taskId,
        commandId,
        streamClientFactory: (epicId, id, callbacks) => {
          const stream = new ManagedCommandOutputStreamClient({
            wsStreamClient: remote.streamClient,
            epicId,
            commandId: id,
            callbacks,
          });
          return {
            loadOlder: (frame) => stream.loadOlder(frame),
            resnapshot: () => stream.resnapshot(),
            close: () => stream.close(),
            streamMethodSupport: null,
          };
        },
      });
      current = next;
      stopWaiting = next.store.subscribe((state) => {
        if (state.command === null && state.fatalClose === null) return;
        stopWaiting();
        show(next);
      });
      show((held) => held ?? next);
    }
    function close() {
      stopWaiting();
      current?.dispose();
      current = null;
    }
    open();
    const app = AppState.addEventListener("change", (state) => {
      if (state === "background") close();
      else if (state === "active" && current === null) open();
    });
    return () => {
      app.remove();
      close();
    };
  }, [remote, taskId, commandId, attempt, wanted]);
  return {
    handle,
    /** The newest line stays in view. */
    following,
    setFollowing,
    reopen: () => {
      show(null);
      setAttempt((count) => count + 1);
    },
  };
}

// A loud shell sends far more frames than a list can lay out.
const PAINT_MS = 80;

/** The log's state, read a few times a second however fast it changes. */
export function useLogState({ store }: ManagedCommandOutputStoreHandle) {
  const subscribe = useCallback(
    (notify: () => void) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stop = store.subscribe(() => {
        timer ??= setTimeout(() => {
          timer = undefined;
          notify();
        }, PAINT_MS);
      });
      return () => {
        stop();
        clearTimeout(timer);
      };
    },
    [store],
  );
  return useSyncExternalStore(subscribe, store.getState);
}

/** `value`, changed at most once in `everyMs`. The last change always arrives. */
export function useSlowed<T>(value: T, everyMs: number): T {
  const [held, hold] = useState(value);
  const due = useRef(0);
  useEffect(() => {
    if (Object.is(value, held)) return undefined;
    const timer = setTimeout(
      () => {
        due.current = Date.now() + everyMs;
        hold(() => value);
      },
      Math.max(0, due.current - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [value, held, everyMs]);
  return held;
}

const two = (value: number) => String(value).padStart(2, "0");
/** 24-hour whatever the locale, like the other logs a person compares it to. */
export function lineTime(atMs: number | null) {
  if (atMs === null) return "--:--:--";
  const at = new Date(atMs);
  return `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`;
}

export interface Mark {
  start: number;
  end: number;
  active: boolean;
}
/** A line cut into plain and found pieces, in order. */
export function markedText(text: string, marks: readonly Mark[]) {
  const pieces: { text: string; mark: Mark | null }[] = [];
  let from = 0;
  for (const mark of marks) {
    if (mark.start > from)
      pieces.push({ text: text.slice(from, mark.start), mark: null });
    pieces.push({ text: text.slice(mark.start, mark.end), mark });
    from = mark.end;
  }
  if (from < text.length) pieces.push({ text: text.slice(from), mark: null });
  return pieces;
}

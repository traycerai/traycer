import { useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createAppQueryClient } from "@/lib/query-client";
import type { ReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type {
  ReadThreadStartsResponse,
  ThreadStart,
} from "@traycer/protocol/host/epic/thread-starts";

/** The one thread `answerWith` makes the computer answer for. */
export interface AnsweredThread {
  readonly chatId: string;
  readonly ownerUserId: string;
}

interface HeldRequest {
  release(): void;
}

/** What the computer can answer a thread with besides a start. */
export type ThreadStartRefusal = "refuse" | "FORBIDDEN" | "E_HOST_UNSUPPORTED";

function refusalError(refusal: ThreadStartRefusal): Error {
  if (refusal === "refuse") return new Error("refused");
  return new HostRpcError({
    code: refusal,
    message: refusal,
    requestId: "thread-start-fixture",
    method: "epic.readThreadStarts",
    fatalDetails: null,
  });
}

/**
 * The computer that holds a thread, answering `epic.readThreadStarts`. Suites
 * install `threadStartHostClient` behind `resolveNamedHostClient` and
 * `threadStartReadinessModule` behind `use-reactive-host-readiness`, with
 * `vi.mock`.
 */
export const threadStartHost = {
  reply: { threads: [] } as ReadThreadStartsResponse | ThreadStartRefusal,
  /** While set, a request waits for `releaseHeld` and answers as it stood when sent. */
  holding: false,
  endpoint: true,
  /** Whether the host directory holds the computer's row; without it the requester names no host. */
  row: true,
  /** Who is signed in: the viewer a read is asked for. */
  viewer: "viewer-1",
  requests: [] as Array<{ method: string; params: unknown }>,
  held: [] as HeldRequest[],
  /** Each request's reply, settled or not, for a test to await. */
  replies: [] as Array<Promise<unknown>>,
  listeners: new Set<() => void>(),
  reset(): void {
    this.reply = { threads: [] };
    this.holding = false;
    this.endpoint = true;
    this.row = true;
    this.viewer = "viewer-1";
    this.requests.length = 0;
    this.held.length = 0;
    this.replies.length = 0;
  },
  /** Answers `start` for the one thread from now on. */
  answerWith(
    thread: AnsweredThread,
    start: ThreadStart | ThreadStartRefusal,
  ): void {
    this.reply =
      start === "present" || start === "removed" || start === "unknown"
        ? { threads: [{ ...thread, start }] }
        : start;
  },
  /** Answers the whole of `threads`, as a host with several threads would. */
  answerThreads(threads: ReadThreadStartsResponse["threads"]): void {
    this.reply = { threads };
  },
  /** Sends every request held so far its answer. */
  releaseHeld(): void {
    const held = this.held.splice(0);
    for (const request of held) request.release();
  },
  setEndpoint(endpoint: boolean): void {
    this.endpoint = endpoint;
    this.changed();
  },
  setRow(row: boolean): void {
    this.row = row;
    this.changed();
  },
  setViewer(viewer: string): void {
    this.viewer = viewer;
    this.changed();
  },
  changed(): void {
    for (const listener of [...this.listeners]) listener();
  },
};

function isRefusal(
  reply: ReadThreadStartsResponse | ThreadStartRefusal,
): reply is ThreadStartRefusal {
  return typeof reply === "string";
}

function settledReply(
  reply: ReadThreadStartsResponse | ThreadStartRefusal,
): Promise<ReadThreadStartsResponse> {
  if (isRefusal(reply)) return Promise.reject(refusalError(reply));
  return Promise.resolve(reply);
}

export const threadStartHostClient = {
  getActiveHostId: () => "fixture-host",
  getRequestContextUserId: () => "viewer-1",
  requestWithSignal: (method: string, params: unknown) => {
    threadStartHost.requests.push({ method, params });
    const reply = threadStartHost.reply;
    const answer = threadStartHost.holding
      ? new Promise<ReadThreadStartsResponse>((resolve, reject) => {
          threadStartHost.held.push({
            release: () => {
              if (isRefusal(reply)) reject(refusalError(reply));
              else resolve(reply);
            },
          });
        })
      : settledReply(reply);
    threadStartHost.replies.push(answer.catch(() => null));
    return answer;
  },
};

function useFixtureSnapshot<Value>(read: () => Value): Value {
  return useSyncExternalStore((listener) => {
    threadStartHost.listeners.add(listener);
    return () => {
      threadStartHost.listeners.delete(listener);
    };
  }, read);
}

function useFixtureReadiness(): ReactiveHostReadiness {
  const endpoint = useFixtureSnapshot(() => threadStartHost.endpoint);
  const row = useFixtureSnapshot(() => threadStartHost.row);
  const viewer = useFixtureSnapshot(() => threadStartHost.viewer);
  const canExecute = endpoint && row;
  return {
    hostId: row ? "fixture-host" : null,
    requestContextUserId: viewer,
    isReady: row,
    hasRpcEndpoint: canExecute,
    canExecute,
  };
}

/** What the readiness hook module answers with, its endpoint moved by `setEndpoint`. */
export const threadStartReadinessModule = {
  useReactiveHostReadiness: useFixtureReadiness,
};

/** The app's own query client, with its production defaults: a minute of freshness, a retry, no refetch on focus. */
export function newThreadStartQueryClient(): QueryClient {
  return createAppQueryClient();
}

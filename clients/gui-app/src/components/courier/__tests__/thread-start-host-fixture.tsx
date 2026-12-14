import { useSyncExternalStore, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type {
  ReadThreadStartsResponse,
  ThreadStart,
} from "@traycer/protocol/host/epic/thread-starts";
import {
  ThreadStartTileContext,
  type ThreadStartTile,
} from "@/components/courier/thread-start-tile-context";

/** The one thread `answerWith` makes the computer answer for. */
export interface AnsweredThread {
  readonly chatId: string;
  readonly ownerUserId: string;
}

interface HeldRequest {
  release(): void;
}

/**
 * The computer that holds a thread, answering `epic.readThreadStarts`. Suites
 * install `threadStartHostClient` behind `resolveNamedHostClient` and
 * `threadStartReadinessModule` behind `use-reactive-host-readiness`, with
 * `vi.mock`.
 */
export const threadStartHost = {
  reply: { threads: [] } as ReadThreadStartsResponse | "refuse",
  /** While set, a request waits for `releaseHeld` and answers as it stood when sent. */
  holding: false,
  endpoint: true,
  requests: [] as Array<{ method: string; params: unknown }>,
  held: [] as HeldRequest[],
  /** Each request's reply, settled or not, for a test to await. */
  replies: [] as Array<Promise<unknown>>,
  listeners: new Set<() => void>(),
  reset(): void {
    this.reply = { threads: [] };
    this.holding = false;
    this.endpoint = true;
    this.requests.length = 0;
    this.held.length = 0;
    this.replies.length = 0;
  },
  /** Answers `start` for the one thread from now on. */
  answerWith(thread: AnsweredThread, start: ThreadStart | "refuse"): void {
    this.reply =
      start === "refuse" ? "refuse" : { threads: [{ ...thread, start }] };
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
    for (const listener of [...this.listeners]) listener();
  },
};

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
              if (reply === "refuse") reject(new Error("refused"));
              else resolve(reply);
            },
          });
        })
      : reply === "refuse"
        ? Promise.reject(new Error("refused"))
        : Promise.resolve(reply);
    threadStartHost.replies.push(answer.catch(() => null));
    return answer;
  },
};

function useFixtureReadiness(): ReactiveHostReadiness {
  const endpoint = useSyncExternalStore(
    (listener) => {
      threadStartHost.listeners.add(listener);
      return () => {
        threadStartHost.listeners.delete(listener);
      };
    },
    () => threadStartHost.endpoint,
  );
  return {
    hostId: "fixture-host",
    requestContextUserId: "viewer-1",
    isReady: true,
    hasRpcEndpoint: endpoint,
    canExecute: endpoint,
  };
}

/** What the readiness hook module answers with, its endpoint moved by `setEndpoint`. */
export const threadStartReadinessModule = {
  useReactiveHostReadiness: useFixtureReadiness,
};

/** A query client as the app's reads see it, with no retry and no cache after the last reader. */
export function newThreadStartQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
}

/** A tile's providers: the app's query client and the tile the thread is drawn in. */
export function ThreadStartProviders(props: {
  readonly queryClient: QueryClient;
  readonly tile: ThreadStartTile;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <QueryClientProvider client={props.queryClient}>
      <ThreadStartTileContext value={props.tile}>
        {props.children}
      </ThreadStartTileContext>
    </QueryClientProvider>
  );
}

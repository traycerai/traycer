import type { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type {
  HostNotificationsIndicatorState,
  HostNotificationsIndicatorStateRequest,
  HostNotificationsIndicatorStateResponse,
} from "@traycer/protocol/host/notifications/contracts";
import { indicatorRequests } from "@/hooks/notifications/use-host-notification-indicators-query";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { notificationsQueryKeys, queryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  clientsByHostId,
  entryForHostId,
  heldIndicatorRead,
  HOST_A,
  HOST_B,
  harnessRequestUsers,
  indicatorReadBehavior,
  taskIndicatorChatsHosts,
} from "./chat-indicator-host-scopes-state";

/**
 * The multi-host indicator harness: real `HostClient`s over
 * `MockHostMessenger`, so which host was asked about which chat is observed on
 * the wire. A suite using it mocks the host binding, directory reader and feed
 * mode through `./chat-indicator-host-scopes-state`.
 */

interface HostStub {
  /** Every chat id set this host was actually ASKED about, in order. */
  readonly asked: string[][];
  readonly requestIds: string[];
  readonly abortedRequestIds: string[];
}

export interface Harness {
  readonly queryClient: QueryClient;
  readonly hosts: Map<string, HostStub>;
}

export function lit(
  flags: Partial<HostNotificationsIndicatorState>,
): HostNotificationsIndicatorState {
  return {
    pendingApproval: false,
    pendingInterview: false,
    pendingFork: false,
    unreadFailure: false,
    unreadDone: false,
    unreadCount: 0,
    unreadWorthReading: false,
    ...flags,
  };
}

/**
 * A host that answers ONLY about chats it owns - which is what the real RPC
 * does, since it is computed over that host's own SQLite rows. A host asked
 * about someone else's chat returns nothing for it.
 */
export type OwnedIndicatorRows = ReadonlyArray<
  readonly [string, Record<string, HostNotificationsIndicatorState>]
>;

export function createHarness(ownedEntries: OwnedIndicatorRows): Harness {
  return createHarnessForHosts(ownedEntries, [HOST_A, HOST_B]);
}

export function createHarnessForHosts(
  ownedEntries: OwnedIndicatorRows,
  hostIds: ReadonlyArray<string>,
): Harness {
  const owned = new Map<
    string,
    Record<string, HostNotificationsIndicatorState>
  >(ownedEntries);
  const queryClient = createAppQueryClient();
  queryClient.setDefaultOptions({
    queries: { ...queryClient.getDefaultOptions().queries, retry: false },
    mutations: { retry: false },
  });
  const hosts = new Map<string, HostStub>();
  clientsByHostId.value = new Map();
  let requestId = 0;
  const entries = hostIds.map(entryForHostId);
  for (const entry of entries) {
    const stub: HostStub = { asked: [], requestIds: [], abortedRequestIds: [] };
    const rows = owned.get(entry.hostId) ?? {};
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => {
        requestId += 1;
        return `request-${String(requestId)}`;
      },
      handlers: {
        "host.notifications.indicatorState": (
          params: HostNotificationsIndicatorStateRequest,
        ) => {
          stub.asked.push([...params.chatIds]);
          const held = heldIndicatorRead.answer;
          if (heldIndicatorRead.hostId === entry.hostId && held !== null) {
            heldIndicatorRead.hostId = null;
            heldIndicatorRead.answer = null;
            return held;
          }
          if (
            indicatorReadBehavior.hostId === entry.hostId &&
            indicatorReadBehavior.mode === "pending"
          ) {
            return new Promise<HostNotificationsIndicatorStateResponse>(
              () => undefined,
            );
          }
          if (
            indicatorReadBehavior.hostId === entry.hostId &&
            indicatorReadBehavior.mode === "failed"
          ) {
            throw new Error("indicatorState unavailable");
          }
          const chats: Record<string, HostNotificationsIndicatorState> = {};
          for (const chatId of params.chatIds) {
            if (Object.hasOwn(rows, chatId)) chats[chatId] = rows[chatId];
          }
          return { epics: {}, chats, complete: true };
        },
        "host.notifications.taskIndicatorChats": (params) => {
          taskIndicatorChatsHosts.requests.push({
            hostId: entry.hostId,
            epicId: params.epicId,
          });
          const answer = taskIndicatorChatsHosts.answers.get(entry.hostId);
          return answer === undefined
            ? { kind: "chats", chatIds: [] }
            : answer(params.epicId);
        },
      },
    });
    messenger.subscribe((event) => {
      if (event.kind === "request") stub.requestIds.push(event.requestId);
      if (
        event.kind === "response" &&
        event.error?.name === "HostRequestAbortedError"
      ) {
        stub.abortedRequestIds.push(event.requestId);
      }
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) => (hostId === entry.hostId ? entry : null),
      messenger,
    });
    const requestUserId = harnessRequestUsers.get(entry.hostId);
    const base = createAuthenticatedUserFixture(undefined);
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "token",
        ...(requestUserId === undefined
          ? {}
          : { user: { ...base, user: { ...base.user, id: requestUserId } } }),
      }),
    );
    hosts.set(entry.hostId, stub);
    clientsByHostId.value.set(entry.hostId, spine.createRequester(entry));
  }
  useAuthStore.setState({
    contextMetadata: { userId: "user-a", username: "user-a" },
  });
  return { queryClient, hosts };
}

export function primeChatQueries(
  queryClient: QueryClient,
  hostId: string,
  chatIds: ReadonlyArray<string>,
): void {
  for (const params of indicatorRequests([], chatIds, {}, undefined)) {
    queryClient.setQueryData(
      [
        ...queryKeys.hostMethod(
          hostId,
          "host.notifications.indicatorState",
          params,
        ),
        notificationsQueryKeys.indicatorIdentity("user-a"),
      ],
      {
        epics: {},
        chats: Object.fromEntries(
          params.chatIds.map((chatId) => [chatId, lit({})]),
        ),
        complete: true,
      },
    );
  }
}

/** Resolves on the query cache event after which nothing is fetching. */
export function fetchesSettled(queryClient: QueryClient): Promise<void> {
  return new Promise((resolve) => {
    let unsubscribe: (() => void) | null = null;
    const check = (): void => {
      if (queryClient.isFetching() > 0) return;
      unsubscribe?.();
      resolve();
    };
    unsubscribe = queryClient.getQueryCache().subscribe(check);
    check();
  });
}

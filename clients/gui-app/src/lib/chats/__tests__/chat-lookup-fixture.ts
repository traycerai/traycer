import { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostRpcError,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type {
  ChatRecordSummaryV116,
  ChatRecordWatermark,
} from "@traycer/protocol/host/epic/chat-records";
import type { ListTaskHostsResponse } from "@traycer/protocol/host/task-host-summary";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import type { StoreApi } from "zustand";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { RequestContext } from "@traycer/protocol/auth/request-context";
import type { ChatLookupTransport } from "@/lib/chats/ensure-chats-held";
import { useAuthStore } from "@/stores/auth/auth-store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

export const LOOKUP_VIEWER = "user-a";

export type LookupReply = ResponseOfMethod<
  HostRpcRegistry,
  "epic.listChatRecords"
>;

/** A list row that states its transfer watermark, so the stream can carry it too. */
export type ChatLookupRow = ChatRecordSummaryV116 & {
  readonly ownerEpoch: ChatRecordWatermark;
};

export interface LookupHost {
  readonly hostId: string;
  /** The ids of each read by id the host was sent, in order. */
  readonly requests: string[][];
  readonly queryClient: QueryClient;
  readonly transport: ChatLookupTransport;
  /** How the host answers a read by id. Replaced per case. */
  answer: (ids: readonly string[]) => LookupReply | Promise<LookupReply>;
  /** The task id of each `epic.listTaskHosts` the host was sent, in order. */
  readonly taskHostsRequests: string[];
  /** How the host answers `epic.listTaskHosts`. Replaced per case. */
  taskHostsAnswer: (
    taskId: string,
  ) => ListTaskHostsResponse | Promise<ListTaskHostsResponse>;
}

/**
 * A chat row for the viewer, as a host answers a read by id with it. A parent
 * it names is a chat of the task unless the case says otherwise.
 */
export function lookupRow(
  chatId: string,
  overrides: Partial<ChatLookupRow>,
): ChatLookupRow {
  return {
    chatId,
    publicId: `agt-${chatId}`,
    ownerUserId: LOOKUP_VIEWER,
    originHostId: "host-1",
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 1,
    ownerEpoch: 0,
    parentKind: (overrides.parentChatId ?? null) === null ? "none" : "chat",
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
    ...overrides,
  };
}

export function signInLookupViewer(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

/** A request context for `userId`, as a host client signed in as them sends with. */
export function requestContextFor(userId: string): RequestContext {
  const base = createAuthenticatedUserFixture(undefined);
  return createRequestContextFixture({
    user: { ...base, user: { ...base.user, id: userId } },
  });
}

function lookupClient(
  queryClient: QueryClient,
  requests: string[][],
  hostOf: () => LookupHost,
  viewer: string,
): HostClient<HostRpcRegistry> {
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "request-1",
      handlers: {
        "epic.listChatRecords": (params) => {
          const ids =
            params.select?.kind === "ids" ? [...params.select.ids] : [];
          requests.push(ids);
          return hostOf().answer(ids);
        },
        "epic.listTaskHosts": (params) => {
          hostOf().taskHostsRequests.push(params.taskId);
          return hostOf().taskHostsAnswer(params.taskId);
        },
      },
    }),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
  });
  client.setRequestContext(requestContextFor(viewer));
  return client.createRequesterForHostId(mockLocalHostEntry.hostId);
}

/** A host that serves reads by id from `answer`, at the given negotiated minor. */
export function createLookupHost(minor: number, viewer: string): LookupHost {
  const queryClient = new QueryClient();
  const requests: string[][] = [];
  const host: LookupHost = {
    hostId: mockLocalHostEntry.hostId,
    requests,
    queryClient,
    answer: () => ({ kind: "rows", chats: [], absent: [], notChat: [] }),
    taskHostsRequests: [],
    taskHostsAnswer: () => ({ hosts: [] }),
    transport: {
      client: lookupClient(queryClient, requests, () => host, viewer),
      queryClient,
      servedByCloud: false,
      viewerUserId: viewer,
    },
  };
  recordNegotiatedHostManifest(host.hostId, {
    "epic.listChatRecords": { major: 1, minor },
  });
  return host;
}

/** A host failure a read by id meets, by the code the host answers with. */
export function lookupFailure(code: "RPC_ERROR" | "FORBIDDEN"): HostRpcError {
  return new HostRpcError({
    code,
    message: `the host answered ${code}`,
    requestId: "request-1",
    method: "epic.listChatRecords",
    fatalDetails: null,
  });
}

/** An answer that names every id as having no visible winner. */
export function allAbsent(ids: readonly string[]): LookupReply {
  return { kind: "rows", chats: [], absent: [...ids], notChat: [] };
}

/** A task session under `unarchived` coverage whose list has loaded, for the viewer. */
export function openLookupSession(): OpenedStoreForTest {
  return openLookupSessionFor("epic-lookups");
}

/** {@link openLookupSession} for the task `epicId`. */
export function openLookupSessionFor(epicId: string): OpenedStoreForTest {
  const session = openStoreForTest({
    epicId,
    userId: LOOKUP_VIEWER,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  session.store.setState({
    requestedChatListCoverage: "unarchived",
    chatListCoverage: "unarchived",
    snapshotLoaded: true,
  });
  return session;
}

/** The task's list answers again and states no row, as a poll that found nothing new does. */
export function answerListUnchanged(store: StoreApi<OpenEpicState>): void {
  const {
    chatRecordListAnswerSequence,
    recordChatPublicationRedirectRevision,
  } = store.getState();
  recordChatPublicationRedirectRevision(
    null,
    false,
    chatRecordListAnswerSequence.getState() + 1,
    null,
  );
}

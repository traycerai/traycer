/**
 * A real open-epic session and a computer that answers its reads by id, for
 * the suites over `ensure-chats-held` and the surfaces that wait on it.
 */
import { vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostRpcError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { RequestContext } from "@traycer/protocol/auth/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type {
  ChatRecordRowsAnswer,
  ChatRecordSummaryV116,
} from "@traycer/protocol/host/epic/chat-records";
import { useAuthStore } from "@/stores/auth/auth-store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTestAtHost,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

export const LOOKUP_VIEWER = "user-a";
export const LOOKUP_HOST_ID = mockLocalHostEntry.hostId;
export const LOOKUP_EPIC_ID = "epic-lookups";

export type LookupParams = RequestOfMethod<
  HostRpcRegistry,
  "epic.listChatRecords"
>;
export type LookupReply = ResponseOfMethod<
  HostRpcRegistry,
  "epic.listChatRecords"
>;

export function lookupRow(
  chatId: string,
  overrides: Partial<ChatRecordSummaryV116>,
): ChatRecordSummaryV116 {
  return {
    chatId,
    publicId: `agt-${chatId}`,
    ownerUserId: LOOKUP_VIEWER,
    originHostId: LOOKUP_HOST_ID,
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
    parentKind: "none",
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
    ...overrides,
  };
}

export function rowsAnswer(
  parts: Partial<Omit<ChatRecordRowsAnswer, "kind">>,
): LookupReply {
  return {
    kind: "rows",
    chats: [],
    absent: [],
    notChat: [],
    undecided: [],
    ...parts,
  };
}

/** A whole answer to a read of the list. */
export function listAnswer(chats: ChatRecordSummaryV116[]): LookupReply {
  return {
    kind: "snapshot",
    listStamp: null,
    chats,
    publicationRedirectRevision: null,
  };
}

/** An answer that shows the viewer no chat of any asked id. */
export function allAbsent(ids: readonly string[]): LookupReply {
  return rowsAnswer({ absent: [...ids] });
}

export function lookupFailure(code: "RPC_ERROR" | "FORBIDDEN"): HostRpcError {
  return new HostRpcError({
    code,
    message: `the host answered ${code}`,
    requestId: "request-1",
    method: "epic.listChatRecords",
    fatalDetails: null,
  });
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

export function lookupRequestContext(userId: string): RequestContext {
  const base = createAuthenticatedUserFixture(undefined);
  return createRequestContextFixture({
    user: { ...base, user: { ...base.user, id: userId } },
  });
}

export function negotiateChatList(minor: number): void {
  recordNegotiatedHostManifest(LOOKUP_HOST_ID, {
    "epic.listChatRecords": { major: 1, minor },
  });
}

export interface LookupComputer {
  readonly client: HostClient<HostRpcRegistry>;
  /** The params of each read it was sent, in order. */
  readonly requests: LookupParams[];
  /** The ids of each read by id it was sent, in order. */
  readonly asked: () => string[][];
  /** How it answers a read by id. Replaced per case. */
  answer: (ids: readonly string[]) => LookupReply | Promise<LookupReply>;
  /** How it answers a read of the list. Replaced per case. */
  list: (params: LookupParams) => LookupReply | Promise<LookupReply>;
  /** Whether its directory row has an address to dial. */
  reachable: boolean;
}

/** A computer whose client sends as `viewer`. It answers `absent` by default. */
export function lookupComputer(viewer: string): LookupComputer {
  const requests: LookupParams[] = [];
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: vi.fn() },
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "request-1",
      handlers: {
        "epic.listChatRecords": (params) => {
          requests.push(params);
          return params.select?.kind === "ids"
            ? computer.answer(idsOf(params))
            : computer.list(params);
        },
      },
    }),
    findHostById: (hostId) => {
      if (hostId !== LOOKUP_HOST_ID) return null;
      return computer.reachable
        ? mockLocalHostEntry
        : { ...mockLocalHostEntry, websocketUrl: null };
    },
  });
  client.setRequestContext(lookupRequestContext(viewer));
  const computer: LookupComputer = {
    client: client.createRequesterForHostId(LOOKUP_HOST_ID),
    requests,
    asked: () => requests.map(idsOf),
    answer: allAbsent,
    list: () => listAnswer([]),
    reachable: true,
  };
  return computer;
}

function idsOf(params: LookupParams): string[] {
  return params.select?.kind === "ids" ? [...params.select.ids] : [];
}

/** A task session on the computer, its stream open and its list not answered. */
export function openLookupSession(): OpenedStoreForTest {
  const session = openStoreForTestAtHost(
    {
      epicId: LOOKUP_EPIC_ID,
      userId: LOOKUP_VIEWER,
      factories: silentLaneFactories(),
      writeCommand: null,
    },
    LOOKUP_HOST_ID,
  );
  session.store.setState({ hostTransportStatus: "open" });
  return session;
}

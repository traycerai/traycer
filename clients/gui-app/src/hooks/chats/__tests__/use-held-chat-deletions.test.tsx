import { recordWholeChatListFixture } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
/**
 * A task goes on through another peer while the computer its chats live on is
 * off. That peer's list names live chats only, so a chat deleted meanwhile is
 * held until the cloud names it. The registry, both sessions' stores with their
 * workers, the list poll and the routing are real; the transport records which
 * peer each call reached.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import type { ReadDeletedChatsResponse } from "@traycer/protocol/host/epic/deleted-chats";
import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  localEntry,
  personalRemoteEntry,
  poolEntry,
  remoteEntry,
  teamSandboxEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  readProcessHostRpcTierPlan,
  settleProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  MockHostMessenger,
  type MockMethodHandler,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { useEpicSyncChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { HeldChatDeletions } from "@/hooks/chats/use-held-chat-deletions";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { readHostServingDecision } from "@/lib/host/serving-decision";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { createAppQueryClient } from "@/lib/query-client";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import {
  chatListRow,
  mountEpicSession,
  openLoadedEpicSessionOf,
  replaceMountedEpicSession,
} from "@/lib/registries/test-support/epic-session-swap-test-support";
import { FollowMountedEpicSession } from "@/lib/registries/test-support/follow-mounted-epic-session";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-held-deletions";
const VIEWER = "user-a";
const TEAM_ENVIRONMENT = "env_team";
const LONG_ID = `${"1".repeat(36)}-phase-conversation`;
const METHOD = "epic.readDeletedChats";
const LIST_POLL_MS = 20_000;
const DELETED_POLL_MS = 120_000;

/** The computer the task's chats live on. It is off once the task moves. */
const OWN_COMPUTER = remoteEntry("host-off", null);
const ENTRIES = [
  localEntry,
  OWN_COMPUTER,
  personalRemoteEntry,
  poolEntry,
  teamSandboxEntry,
];

const runtime: { client: HostClient<HostRpcRegistry> | null } = vi.hoisted(
  () => ({ client: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => runtime.client,
  useHostBinding: () =>
    runtime.client === null ? null : { hostClient: runtime.client },
  getHostBindingSnapshot: () =>
    runtime.client === null ? null : { hostClient: runtime.client },
}));

interface TaskChat {
  readonly chatId: string;
  readonly ownerUserId: string;
}

function answeredChat(chatId: string): ChatRecordSummaryV116 {
  return {
    ...chatListRow(chatId, chatId, 1),
    parentKind: "none",
    publicId: null,
    originHostId: OWN_COMPUTER.hostId,
  };
}

interface Moved {
  readonly successor: OpenedStoreForTest;
  readonly chatIds: () => string[];
  /** The peers the deleted chats were asked of, in order. */
  readonly askedPeers: () => string[];
  /** Closes the task's window and opens it again on the same session. */
  readonly reopen: () => void;
}

interface Scene {
  /** The peer the session moves to. It serves the app too, unless a team owns it. */
  readonly peerId: string;
  /** The peers that have the method. */
  readonly servedBy: readonly string[];
  /** The chats each list answer from that peer names, the last one repeating. */
  readonly lists: readonly (readonly string[])[];
  readonly deleted: () => ReadDeletedChatsResponse;
  readonly ownerAnswer?: MockMethodHandler<
    HostRpcRegistry,
    "epic.chatPublicationState"
  >;
}

let queryClient: QueryClient;

/** Shows the chats on their own computer, then moves the task to `peerId`. */
async function moveTask(
  chats: readonly TaskChat[],
  scene: Scene,
): Promise<Moved> {
  let listed = 0;
  let requestId = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `request-${++requestId}`,
    handlers: {
      "epic.listChatRecords": () => {
        const named = scene.lists[Math.min(listed, scene.lists.length - 1)];
        listed += 1;
        return {
          kind: "snapshot",
          publicationRedirectRevision: null,
          listStamp: null,
          chats: named.map(answeredChat),
        };
      },
      [METHOD]: scene.deleted,
      ...(scene.ownerAnswer
        ? { "epic.chatPublicationState": scene.ownerAnswer }
        : {}),
    },
  });
  const findHostById = (hostId: string) =>
    ENTRIES.find((entry) => entry.hostId === hostId) ?? null;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById,
    messenger,
    routing: {
      plan: readProcessHostRpcTierPlan(),
      selectedHostId: () => null,
      serving: () => readHostServingDecision(findHostById),
    },
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok-1",
      identity: { userId: VIEWER, username: VIEWER, providerHandle: null },
    }),
  );
  runtime.client = spine;
  for (const { hostId } of ENTRIES) {
    recordWholeChatListFixture(
      hostId,
      scene.servedBy.includes(hostId)
        ? ["epic.listChatRecords", METHOD, "epic.chatPublicationState"]
        : ["epic.listChatRecords"],
      17,
    );
  }
  const computers = scene.peerId === poolEntry.hostId ? [] : [scene.peerId];
  mountTestSelectionAuthority({
    hosts: computers.map((hostId) => ({
      hostId,
      kind: "remote",
      teamOwned: hostId === teamSandboxEntry.hostId,
      route: "relay",
    })),
    readyComputers: computers,
    pool: readProcessHostRpcTierPlan().pool === null ? "disabled" : "ready",
  });

  const outgoing = openLoadedEpicSessionOf(
    EPIC_ID,
    OWN_COMPUTER.hostId,
    VIEWER,
  );
  outgoing.store.getState().applyChatRecords(
    chats.map(({ chatId, ownerUserId }) => ({
      ...chatListRow(chatId, chatId, 1),
      ownerUserId,
      originHostId: OWN_COMPUTER.hostId,
    })),
    null,
  );
  mountEpicSession(outgoing);
  await waitFor(() =>
    expect(outgoing.store.getState().chats.allIds).toHaveLength(chats.length),
  );
  const successor = openLoadedEpicSessionOf(EPIC_ID, scene.peerId, VIEWER);
  replaceMountedEpicSession(outgoing, successor);
  const sessionClient = spine.createRequesterForHostId(scene.peerId);
  const open = () =>
    renderHook(
      () => {
        useEpicSyncChatRecords(EPIC_ID);
      },
      {
        wrapper: (props: { readonly children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            <EpicSessionHostClientContext.Provider value={sessionClient}>
              <FollowMountedEpicSession epicId={EPIC_ID}>
                <HeldChatDeletions epicId={EPIC_ID} />
                {props.children}
              </FollowMountedEpicSession>
            </EpicSessionHostClientContext.Provider>
          </QueryClientProvider>
        ),
      },
    );
  const mounted = open();
  await waitFor(() =>
    expect(successor.store.getState().chatRecordListAuthoritative).toBe(true),
  );
  return {
    successor,
    chatIds: () => successor.store.getState().chats.allIds.slice().sort(),
    askedPeers: () =>
      messenger.calls
        .filter((call) => call.method === METHOD)
        .map((call) => call.authority.endpoint.hostId),
    reopen: () => {
      mounted.unmount();
      open();
    },
  };
}

/** Lets `ms` pass, polls and the workers' answers included. */
async function pass(ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  __getOpenEpicRegistryForTests().disposeAll();
  queryClient = createAppQueryClient();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: VIEWER, userName: VIEWER, email: `${VIEWER}@example.com` },
      { userId: VIEWER, username: VIEWER },
      [],
    );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  __getOpenEpicRegistryForTests().disposeAll();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
  runtime.client = null;
  vi.useRealTimers();
});

const DELETED: ReadDeletedChatsResponse = {
  deletedChats: [{ chatId: "deleted", ownerUserId: VIEWER }],
};
const TWO_CHATS = [
  { chatId: "deleted", ownerUserId: VIEWER },
  { chatId: "live", ownerUserId: VIEWER },
];

// First in this file: a process settles its plan once, and a build without a
// cloud address never does.
describe("in a build without a cloud address", () => {
  it("asks the computer that serves the task, not the one the chats live on", async () => {
    const task = await moveTask(TWO_CHATS, {
      peerId: personalRemoteEntry.hostId,
      servedBy: ENTRIES.map((entry) => entry.hostId),
      lists: [[]],
      deleted: () => DELETED,
    });
    await pass(LIST_POLL_MS);

    expect(task.askedPeers()).toEqual([personalRemoteEntry.hostId]);
    expect(task.chatIds()).toEqual(["live"]);
  });

  it("asks nobody and keeps the chats when that computer is older", async () => {
    const task = await moveTask(TWO_CHATS, {
      peerId: personalRemoteEntry.hostId,
      servedBy: [OWN_COMPUTER.hostId],
      lists: [[]],
      deleted: () => DELETED,
    });
    await pass(LIST_POLL_MS);

    expect(task.askedPeers()).toEqual([]);
    expect(task.chatIds()).toEqual(["deleted", "live"]);
  });
});

describe("in a build with a cloud address", () => {
  beforeEach(() => {
    settleProcessHostRpcTierPlan(poolEntry);
  });

  it("accepts only chat-deleted from the restored thread’s computer without polling", async () => {
    const prior = useEpicCanvasStore.getState();
    const tabId = prior.openEpicTab(EPIC_ID, "Task");
    const hostId = personalRemoteEntry.hostId;
    const cases = ["deleted", "superseded", "halted", "unpublished", "failed"];
    const calls: string[] = [];
    try {
      await moveTask([], {
        peerId: hostId,
        servedBy: [hostId],
        lists: [[]],
        deleted: () => DELETED,
        ownerAnswer: ({ epicId, chatId }) => {
          calls.push(epicId + "/" + chatId);
          if (chatId === "failed") throw new Error("Unavailable");
          const definitive =
            new Map<
              string,
              "chat-deleted" | "lineage-superseded" | "backup-halted"
            >([
              ["deleted", "chat-deleted"],
              ["superseded", "lineage-superseded"],
              ["halted", "backup-halted"],
            ] as const).get(chatId) ?? null;
          return {
            published: false,
            boundaryCovered: null,
            publishedThroughTs: null,
            definitive,
          };
        },
      });
      act(() => {
        for (const id of cases)
          prior.openTileInTab(tabId, {
            id,
            instanceId: id,
            type: "chat",
            name: id,
            hostId,
            ownerUserId: VIEWER,
          });
      });
      const tiles = () =>
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId;
      await waitFor(() => expect(tiles()?.deleted).toBeUndefined());
      await pass(DELETED_POLL_MS);
      // The shared client retries one transport failure. No periodic reads.
      expect(calls.sort()).toEqual(
        [...cases, "failed"].map((id) => EPIC_ID + "/" + id).sort(),
      );
      for (const id of cases.slice(1)) expect(tiles()?.[id]).toBeDefined();
    } finally {
      cleanup();
      useEpicCanvasStore.setState(prior, true);
    }
  });

  it("checks a restored publication once without a held row or a second list and spares another owner", async () => {
    const prior = useEpicCanvasStore.getState();
    const tabId = prior.openEpicTab(EPIC_ID, "Task");
    const tile = (ownerUserId: string) =>
      makePublishedChatTileRef({
        taskId: EPIC_ID,
        chatId: "deleted",
        ownerUserId,
        ownerHostId: OWN_COMPUTER.hostId,
        hostId: personalRemoteEntry.hostId,
        name: "Restored",
      });
    const gone = tile(VIEWER);
    const peer = tile("other");
    try {
      const task = await moveTask([], {
        peerId: personalRemoteEntry.hostId,
        servedBy: [personalRemoteEntry.hostId, poolEntry.hostId],
        lists: [[]],
        deleted: () => DELETED,
      });
      expect(task.askedPeers()).toEqual([]);
      act(() => {
        prior.openTileInTab(tabId, peer);
        prior.openTileInTab(tabId, gone);
      });
      const tiles = () =>
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId;
      expect(tiles()?.[gone.instanceId]).toBeDefined();
      await waitFor(() => expect(tiles()?.[gone.instanceId]).toBeUndefined());
      expect(tiles()?.[peer.instanceId]).toBeDefined();
      await pass(DELETED_POLL_MS + LIST_POLL_MS);
      expect(task.askedPeers()).toEqual([personalRemoteEntry.hostId]);
    } finally {
      cleanup();
      useEpicCanvasStore.setState(prior, true);
    }
  });

  it("drops the held chats the cloud names deleted, by cloud id and owner, after a second list has left them out", async () => {
    const task = await moveTask(
      [
        { chatId: "deleted", ownerUserId: VIEWER },
        { chatId: "deleted-of-team", ownerUserId: TEAM_ENVIRONMENT },
        { chatId: LONG_ID, ownerUserId: VIEWER },
        { chatId: "live", ownerUserId: VIEWER },
        { chatId: "same-id-as-anothers", ownerUserId: VIEWER },
      ],
      {
        peerId: personalRemoteEntry.hostId,
        servedBy: [personalRemoteEntry.hostId, poolEntry.hostId],
        lists: [[]],
        deleted: () => ({
          deletedChats: [
            { chatId: "deleted", ownerUserId: VIEWER },
            { chatId: "deleted-of-team", ownerUserId: TEAM_ENVIRONMENT },
            { chatId: cloudChatIdOf(LONG_ID), ownerUserId: VIEWER },
            { chatId: "same-id-as-anothers", ownerUserId: "user-b" },
          ],
        }),
      },
    );
    expect(task.askedPeers()).toEqual([]);
    expect(task.chatIds()).toHaveLength(5);

    await pass(LIST_POLL_MS);

    expect(task.askedPeers()).toEqual([personalRemoteEntry.hostId]);
    expect(task.chatIds()).toEqual(["live", "same-id-as-anothers"]);
  });

  it.each([
    ["an older computer", personalRemoteEntry.hostId],
    ["a team's computer", teamSandboxEntry.hostId],
    ["Traycer cloud", poolEntry.hostId],
  ])("asks the cloud when the task is served by %s", async (_peer, peerId) => {
    const task = await moveTask(TWO_CHATS, {
      peerId,
      servedBy: [poolEntry.hostId, teamSandboxEntry.hostId],
      lists: [[]],
      deleted: () => DELETED,
    });
    await pass(LIST_POLL_MS);

    expect(task.askedPeers()).toEqual([poolEntry.hostId]);
    expect(task.chatIds()).toEqual(["live"]);
  });

  it("asks nothing when the second list names every chat", async () => {
    const task = await moveTask(TWO_CHATS, {
      peerId: personalRemoteEntry.hostId,
      servedBy: [personalRemoteEntry.hostId],
      lists: [[], ["deleted", "live"]],
      deleted: () => DELETED,
    });
    await pass(LIST_POLL_MS + DELETED_POLL_MS);

    expect(task.askedPeers()).toEqual([]);
    expect(task.chatIds()).toEqual(["deleted", "live"]);
  });

  it("does not ask again for a task opened again within the two minutes", async () => {
    const task = await moveTask(TWO_CHATS, {
      peerId: personalRemoteEntry.hostId,
      servedBy: [personalRemoteEntry.hostId],
      lists: [[]],
      deleted: () => ({ deletedChats: [] }),
    });
    await pass(LIST_POLL_MS);
    expect(task.askedPeers()).toHaveLength(1);

    await pass(DELETED_POLL_MS / 2);
    task.reopen();
    await pass(2 * LIST_POLL_MS);
    expect(task.askedPeers()).toHaveLength(1);

    await pass(DELETED_POLL_MS);
    expect(task.askedPeers()).toHaveLength(2);
  });

  it("keeps the chats when the question fails, and asks again two minutes later", async () => {
    let failing = true;
    const task = await moveTask(TWO_CHATS, {
      peerId: personalRemoteEntry.hostId,
      servedBy: [personalRemoteEntry.hostId],
      lists: [[]],
      deleted: () => {
        if (failing) throw new Error("cloud refused");
        return DELETED;
      },
    });
    await pass(LIST_POLL_MS);
    expect(task.askedPeers()).toHaveLength(1);
    expect(task.chatIds()).toEqual(["deleted", "live"]);

    failing = false;
    await pass(DELETED_POLL_MS);
    expect(task.askedPeers()).toHaveLength(2);
    expect(task.chatIds()).toEqual(["live"]);
  });
});

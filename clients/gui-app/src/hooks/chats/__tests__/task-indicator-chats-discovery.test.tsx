import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  clientsByHostId,
  HOST_A,
  HOST_B,
  harnessRequestUsers,
  notDialableHosts,
  taskIndicatorChatsHosts,
  type TaskIndicatorChatsReply,
} from "@/components/notifications/__tests__/chat-indicator-host-scopes-state";
import { fetchesSettled } from "@/components/notifications/__tests__/chat-indicator-host-scopes-fixture";
import {
  MobileStripFormContext,
  type MobileStripForm,
} from "@/components/layout/tabs/mobile-strip-form-context";
import { useStripDiscoveryDemand } from "@/components/layout/tabs/side-strip/use-strip-discovery-demand";
import { epicTab } from "@/components/layout/tabs/side-strip/__tests__/strip-sections-fixture";
import {
  subscribeTaskHostAuthorizationReturn,
  useTaskHosts,
} from "@/hooks/epic/use-task-hosts-query";
import { useTaskIndicatorChatsDiscovery } from "@/hooks/chats/use-task-indicator-chats-discovery";
import { useTaskDiscoveryDemand } from "@/lib/chats/activity-discovery-demand";
import { useTaskLookups } from "@/hooks/chats/use-task-chat-lookups";
import { LOOKUP_VIEWER } from "@/lib/chats/__tests__/chat-lookup-fixture";
import {
  clearNotificationIndicatorCaches,
  invalidateCompleteNotificationIndicators,
  invalidateNotificationIndicators,
  invalidateNotificationIndicatorsForEntities,
  type NotificationIndicatorReadCanceller,
} from "@/lib/notifications/notification-indicator-cache";
import { notificationsQueryKeys, queryKeys } from "@/lib/query-keys";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { stepAtCommit } from "@/lib/query/__tests__/step-at-commit";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { HeaderTab } from "@/stores/tabs/types";
import {
  ARCHIVED,
  arrangeDiscovery,
  DISCOVERY_EPIC,
  DISCOVERY_TAB_ID,
  holdChats,
  killLease,
  reviveLease,
  listedChats,
  ownedChat,
  resetDiscoveryState,
  type Arranged,
  type Coverage,
} from "./task-indicator-discovery-fixture";

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  const state =
    await import("@/components/notifications/__tests__/chat-indicator-host-scopes-state");
  return { ...actual, useHostBinding: state.fixtureHostBinding };
});
vi.mock("@/hooks/host/use-host-directory-reading", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-directory-reading")
    >();
  const state =
    await import("@/components/notifications/__tests__/chat-indicator-host-scopes-state");
  return { ...actual, useHostDirectoryReading: state.fixtureDirectoryReading };
});
vi.mock("@/hooks/host/use-host-client-for-host-id", async () => {
  const state =
    await import("@/components/notifications/__tests__/chat-indicator-host-scopes-state");
  return { useHostClientForHostId: state.fixtureClientForHostId };
});
vi.mock("@/hooks/host/use-notifications-serving-host-entry", async () => {
  const state =
    await import("@/components/notifications/__tests__/chat-indicator-host-scopes-state");
  return { useNotificationsServingHostId: () => state.servingHost.value };
});
vi.mock("@/lib/notifications/notification-feed-mode", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/lib/notifications/notification-feed-mode")
    >();
  const state =
    await import("@/components/notifications/__tests__/chat-indicator-host-scopes-state");
  return {
    ...actual,
    useNotificationFeedMode: () => state.feedMode.value,
    useNotificationFeedModeSettling: () => false,
  };
});

const METHOD = "host.notifications.taskIndicatorChats";
const HOST_C = "host-c";
const HOST_D = "host-d";

interface Readers {
  readonly tabs: ReadonlyArray<HeaderTab>;
  readonly ownOrigins: boolean;
}

const strip: { form: MobileStripForm | null } = { form: null };
let arranged: Arranged;

function tabOn(hostId: string): HeaderTab {
  return {
    ...epicTab(DISCOVERY_EPIC),
    id: `${DISCOVERY_TAB_ID}-${hostId}`,
    hostId,
  };
}

function tabsOn(...hostIds: string[]): ReadonlyArray<HeaderTab> {
  return hostIds.map(tabOn);
}

function wrapper({ children }: { readonly children: ReactNode }) {
  return (
    <QueryClientProvider client={arranged.harness.queryClient}>
      <EpicSessionHostClientContext.Provider
        value={arranged.lookup.transport.client}
      >
        <EpicSessionContext.Provider value={arranged.session}>
          <MobileStripFormContext.Provider value={strip.form}>
            {children}
          </MobileStripFormContext.Provider>
        </EpicSessionContext.Provider>
      </EpicSessionHostClientContext.Provider>
    </QueryClientProvider>
  );
}

/** One tab's readers of the task: the strip's registration and the lookups. */
function useReaders(readers: Readers): void {
  useStripDiscoveryDemand(readers.tabs, readers.ownOrigins);
  useTaskLookups(arranged.session.store);
}

function mountReaders(readers: Readers) {
  return renderHook(useReaders, { wrapper, initialProps: readers });
}

function arrange(input: {
  readonly coverage: Coverage;
  readonly hostIds: ReadonlyArray<string>;
}): void {
  arranged = arrangeDiscovery({
    coverage: input.coverage,
    chats: listedChats(input.coverage, HOST_A),
    hostIds: input.hostIds,
    rows: [],
  });
}

function reply(chatIds: string[]): TaskIndicatorChatsReply {
  return { kind: "chats", chatIds };
}

function answerWith(hostId: string, answer: TaskIndicatorChatsReply): void {
  taskIndicatorChatsHosts.answers.set(hostId, () => answer);
}

function asks(hostId: string): number {
  return taskIndicatorChatsHosts.requests.filter(
    (request) => request.hostId === hostId,
  ).length;
}

function allAsks(): string[] {
  return taskIndicatorChatsHosts.requests.map((request) => request.hostId);
}

function settled(): Promise<void> {
  return fetchesSettled(arranged.harness.queryClient);
}

function readByIdIds(): string[] {
  return arranged.lookup.requests.flat();
}

function discoveryQuery(hostId: string, epicId: string) {
  return arranged.harness.queryClient.getQueryCache().find({
    queryKey: [
      ...queryKeys.hostMethod(hostId, METHOD, { epicId }),
      `notifications:indicator-state:${LOOKUP_VIEWER}`,
    ],
  });
}

function recordingCanceller(): {
  readonly canceller: NotificationIndicatorReadCanceller;
  readonly cancelled: Array<{
    readonly method: string;
    readonly params: object;
  }>;
} {
  const cancelled: Array<{ readonly method: string; readonly params: object }> =
    [];
  return {
    cancelled,
    canceller: {
      cancelActiveRead: (method, params) => {
        cancelled.push({ method, params });
      },
    },
  };
}

function deferredReply() {
  let resolve: (value: TaskIndicatorChatsReply) => void = () => undefined;
  const promise = new Promise<TaskIndicatorChatsReply>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function forbidden(): HostRpcError {
  return new HostRpcError({
    code: "FORBIDDEN",
    message: "refused",
    requestId: "request-1",
    method: "epic.listTaskHosts",
    fatalDetails: null,
  });
}

function refusal(): HostRpcError {
  return new HostRpcError({
    code: "E_HOST_UNSUPPORTED",
    message: "this host does not serve the method",
    requestId: "request-1",
    method: METHOD,
    fatalDetails: null,
  });
}

function hostsOf(...hostIds: string[]) {
  return {
    hosts: hostIds.map((hostId) => ({
      hostId,
      label: null,
      principal: { kind: "user" as const, id: LOOKUP_VIEWER },
      reach: "same_principal" as const,
      sandboxEnd: null,
    })),
  };
}

beforeEach(() => {
  strip.form = null;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resetDiscoveryState(arranged);
});

describe("which chats a task's hosts say light an indicator", () => {
  it("reads an answered chat by id", async () => {
    arrange({ coverage: "unarchived", hostIds: [HOST_A] });
    answerWith(HOST_A, reply([ARCHIVED]));
    mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });

    await vi.waitFor(() => {
      expect(arranged.lookup.requests).toEqual([[ARCHIVED]]);
    });
  });

  it("reads nothing by id for an exact empty answer", async () => {
    arrange({ coverage: "unarchived", hostIds: [HOST_A] });
    answerWith(HOST_A, reply([]));
    mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });
    await vi.waitFor(() => {
      expect(asks(HOST_A)).toBe(1);
    });
    await settled();
    expect(arranged.lookup.requests).toEqual([]);
  });

  it("asks nothing while the task lists every chat, even with the strip's demand registered", async () => {
    arrange({ coverage: "whole", hostIds: [HOST_A] });
    answerWith(HOST_A, reply([ARCHIVED]));
    mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: true });
    await settled();

    expect(allAsks()).toEqual([]);
    expect(arranged.lookup.taskHostsRequests).toEqual([]);
    expect(arranged.lookup.requests).toEqual([]);
  });

  it("asks nothing until the task's chat list has answered", async () => {
    arrange({ coverage: "unarchived", hostIds: [HOST_A] });
    arranged.session.store.setState({ chatRecordListAuthoritative: false });
    answerWith(HOST_A, reply([ARCHIVED]));
    mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });
    await settled();

    expect(allAsks()).toEqual([]);
  });

  describe("asks nothing when no strip lists the task's live agents", () => {
    it("with the phone strip drawn as the rail", async () => {
      arrange({ coverage: "unarchived", hostIds: [HOST_A] });
      answerWith(HOST_A, reply([ARCHIVED]));
      strip.form = "rail";
      mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });
      await settled();

      expect(allAsks()).toEqual([]);
      expect(arranged.lookup.requests).toEqual([]);
    });

    it("with the lookups mounted and no strip registered", async () => {
      arrange({ coverage: "unarchived", hostIds: [HOST_A] });
      answerWith(HOST_A, reply([ARCHIVED]));
      renderHook(() => useTaskLookups(arranged.session.store), { wrapper });
      await settled();

      expect(allAsks()).toEqual([]);
    });

    it("with the strip registered and the task's lookups unmounted", async () => {
      arrange({ coverage: "unarchived", hostIds: [HOST_A] });
      answerWith(HOST_A, reply([ARCHIVED]));
      renderHook(() => useStripDiscoveryDemand(tabsOn(HOST_A), true), {
        wrapper,
      });
      await settled();

      expect(allAsks()).toEqual([]);
      expect(arranged.lookup.taskHostsRequests).toEqual([]);
    });
  });

  it("asks again for nothing as time passes, while a mounted useTaskHosts still polls", async () => {
    vi.useFakeTimers();
    arrange({ coverage: "unarchived", hostIds: [HOST_A, HOST_B] });
    answerWith(HOST_A, reply([]));
    answerWith(HOST_B, reply([]));
    arranged.lookup.taskHostsAnswer = () => hostsOf(HOST_B);
    mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: true });
    await vi.waitFor(() => {
      expect(asks(HOST_B)).toBe(1);
    });
    const quietAsks = taskIndicatorChatsHosts.requests.length;
    const quietTaskHosts = arranged.lookup.taskHostsRequests.length;

    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(taskIndicatorChatsHosts.requests).toHaveLength(quietAsks);
    expect(arranged.lookup.taskHostsRequests).toHaveLength(quietTaskHosts);

    renderHook(
      () => useTaskHosts(arranged.lookup.transport.client, DISCOVERY_EPIC),
      { wrapper },
    );
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(arranged.lookup.taskHostsRequests.length).toBeGreaterThan(
      quietTaskHosts,
    );
    expect(taskIndicatorChatsHosts.requests).toHaveLength(quietAsks);
  });

  it("asks nothing more when a chat is held, and nothing for a second tab of the task, mounted together or later", async () => {
    arrange({ coverage: "unarchived", hostIds: [HOST_A] });
    answerWith(HOST_A, reply([ARCHIVED]));
    mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });
    await vi.waitFor(() => {
      expect(arranged.lookup.requests).toEqual([[ARCHIVED]]);
    });

    act(() => {
      holdChats(arranged.session, [ownedChat("newly-held", HOST_A, {})]);
    });
    mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });
    renderHook(() => useTaskLookups(arranged.session.store), { wrapper });
    await settled();

    expect(asks(HOST_A)).toBe(1);
    expect(arranged.lookup.requests).toEqual([[ARCHIVED]]);
  });

  it("asks again after a gap with no reader: the failure the host gained meanwhile is found", async () => {
    arrange({ coverage: "unarchived", hostIds: [HOST_A] });
    answerWith(HOST_A, reply([]));
    const first = mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });
    await vi.waitFor(() => {
      expect(asks(HOST_A)).toBe(1);
    });
    await settled();
    first.unmount();

    answerWith(HOST_A, reply([ARCHIVED]));
    mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });

    await vi.waitFor(() => {
      expect(arranged.lookup.requests).toEqual([[ARCHIVED]]);
    });
    expect(asks(HOST_A)).toBe(2);
  });

  it("asks afresh when the only reader leaves with its read in flight, and the cancelled answer never counts", async () => {
    arrange({ coverage: "unarchived", hostIds: [HOST_A] });
    const late = deferredReply();
    let calls = 0;
    taskIndicatorChatsHosts.answers.set(HOST_A, () => {
      calls += 1;
      return calls === 1 ? late.promise : reply([]);
    });
    const first = mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });
    await vi.waitFor(() => {
      expect(asks(HOST_A)).toBe(1);
    });
    first.unmount();

    mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });
    await vi.waitFor(() => {
      expect(asks(HOST_A)).toBe(2);
    });
    late.resolve(reply([ARCHIVED]));
    await settled();

    expect(arranged.lookup.requests).toEqual([]);
  });

  it("drops an answer still in flight when an invalidation arrives, and uses the re-asked one", async () => {
    arrange({ coverage: "unarchived", hostIds: [HOST_A] });
    const late = deferredReply();
    let calls = 0;
    taskIndicatorChatsHosts.answers.set(HOST_A, () => {
      calls += 1;
      return calls === 1 ? late.promise : reply(["chat-b"]);
    });
    mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });
    await vi.waitFor(() => {
      expect(asks(HOST_A)).toBe(1);
    });
    const { canceller, cancelled } = recordingCanceller();

    invalidateNotificationIndicators(
      arranged.harness.queryClient,
      HOST_A,
      canceller,
    );
    await vi.waitFor(() => {
      expect(asks(HOST_A)).toBe(2);
    });
    late.resolve(reply([ARCHIVED]));
    await settled();

    expect(cancelled).toEqual([
      { method: METHOD, params: { epicId: DISCOVERY_EPIC } },
    ]);
    expect(readByIdIds()).not.toContain(ARCHIVED);
    await vi.waitFor(() => {
      expect(readByIdIds()).toEqual(["chat-b"]);
    });
  });

  describe("whose answers count", () => {
    it("asks a host only as the viewer it is signed in as, and a viewer change reads under a new key", async () => {
      harnessRequestUsers.set(HOST_B, "viewer-b");
      arrange({ coverage: "unarchived", hostIds: [HOST_A, HOST_B] });
      answerWith(HOST_A, reply([]));
      answerWith(HOST_B, reply([ARCHIVED]));
      mountReaders({ tabs: tabsOn(HOST_A, HOST_B), ownOrigins: false });
      await vi.waitFor(() => {
        expect(asks(HOST_A)).toBe(1);
      });
      await settled();
      expect(asks(HOST_B)).toBe(0);
      expect(readByIdIds()).toEqual([]);

      act(() => {
        useAuthStore.setState({
          contextMetadata: { userId: "viewer-b", username: "viewer-b" },
        });
      });

      await vi.waitFor(() => {
        expect(asks(HOST_B)).toBe(1);
      });
      expect(asks(HOST_A)).toBe(1);
    });

    it("counts the other hosts' hints when one host does not serve the method, and does not retry it", async () => {
      arrange({ coverage: "unarchived", hostIds: [HOST_A, HOST_B] });
      taskIndicatorChatsHosts.answers.set(HOST_B, () => {
        throw refusal();
      });
      answerWith(HOST_A, reply([ARCHIVED]));
      mountReaders({ tabs: tabsOn(HOST_A, HOST_B), ownOrigins: false });

      await vi.waitFor(() => {
        expect(arranged.lookup.requests).toEqual([[ARCHIVED]]);
      });
      await settled();
      expect(asks(HOST_B)).toBe(1);
    });

    it("adds nothing from a host that answers overflow, and counts the others", async () => {
      arrange({ coverage: "unarchived", hostIds: [HOST_A, HOST_B] });
      answerWith(HOST_A, { kind: "overflow" });
      answerWith(HOST_B, reply([ARCHIVED]));
      mountReaders({ tabs: tabsOn(HOST_A, HOST_B), ownOrigins: false });

      await vi.waitFor(() => {
        expect(arranged.lookup.requests).toEqual([[ARCHIVED]]);
      });
    });
  });

  describe("hosts that cannot be asked", () => {
    it("reads the union of two hosts' answers once, one batch", async () => {
      arrange({ coverage: "unarchived", hostIds: [HOST_A, HOST_B] });
      answerWith(HOST_A, reply([ARCHIVED, "chat-b"]));
      answerWith(HOST_B, reply([ARCHIVED, "chat-c"]));
      mountReaders({ tabs: tabsOn(HOST_A, HOST_B), ownOrigins: false });

      await vi.waitFor(() => {
        expect(arranged.lookup.requests).toHaveLength(1);
      });
      expect(arranged.lookup.requests.at(0)?.slice().sort()).toEqual([
        "chat-b",
        "chat-c",
        ARCHIVED,
      ]);
    });

    it.each([
      [
        "a host with no requester",
        (hostId: string) => {
          clientsByHostId.value.delete(hostId);
        },
        (hostId: string, requester: unknown) => {
          clientsByHostId.value.set(hostId, requester);
        },
      ],
      [
        "a host the directory lists as not dialable",
        (hostId: string) => {
          notDialableHosts.add(hostId);
        },
        (hostId: string) => {
          notDialableHosts.delete(hostId);
        },
      ],
      [
        "a host whose lease is dead",
        (hostId: string) => {
          killLease(arranged, hostId);
        },
        (hostId: string) => {
          reviveLease(arranged, hostId);
        },
      ],
    ])(
      "does not ask %s, counts the other's hints, and asks it once when it comes back",
      async (_name, takeOffline, bringBack) => {
        arrange({ coverage: "unarchived", hostIds: [HOST_A, HOST_B] });
        const requesterB = clientsByHostId.value.get(HOST_B);
        answerWith(HOST_A, reply([ARCHIVED]));
        answerWith(HOST_B, reply(["chat-b"]));
        takeOffline(HOST_B);
        const view = mountReaders({
          tabs: tabsOn(HOST_A, HOST_B),
          ownOrigins: false,
        });
        await vi.waitFor(() => {
          expect(arranged.lookup.requests).toEqual([[ARCHIVED]]);
        });
        expect(asks(HOST_B)).toBe(0);

        act(() => {
          bringBack(HOST_B, requesterB);
        });
        view.rerender({ tabs: tabsOn(HOST_A, HOST_B), ownOrigins: false });

        await vi.waitFor(() => {
          expect(asks(HOST_B)).toBe(1);
        });
        await vi.waitFor(() => {
          expect(readByIdIds()).toContain("chat-b");
        });
        expect(asks(HOST_A)).toBe(1);
      },
    );
  });

  describe("the limit on hosts asked", () => {
    const origins = Array.from({ length: 17 }, (_, index) => `origin-${index}`);

    it("asks none of 17 askable hosts", async () => {
      arrange({ coverage: "unarchived", hostIds: origins });
      mountReaders({ tabs: tabsOn(...origins), ownOrigins: false });
      await settled();

      expect(allAsks()).toEqual([]);
    });

    it("asks each of 16 askable hosts", async () => {
      const sixteen = origins.slice(0, 16);
      arrange({ coverage: "unarchived", hostIds: sixteen });
      mountReaders({ tabs: tabsOn(...sixteen), ownOrigins: false });

      await vi.waitFor(() => {
        expect(allAsks()).toHaveLength(16);
      });
    });

    it("counts only the askable hosts against the limit: 17 with 2 offline asks 15", async () => {
      arrange({ coverage: "unarchived", hostIds: origins });
      clientsByHostId.value.delete("origin-0");
      clientsByHostId.value.delete("origin-1");
      mountReaders({ tabs: tabsOn(...origins), ownOrigins: false });

      await vi.waitFor(() => {
        expect(allAsks()).toHaveLength(15);
      });
    });
  });

  describe("invalidation", () => {
    async function mountAnswered(): Promise<void> {
      arrange({ coverage: "unarchived", hostIds: [HOST_A] });
      answerWith(HOST_A, reply([]));
      mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });
      await vi.waitFor(() => {
        expect(asks(HOST_A)).toBe(1);
      });
      await settled();
    }

    it("re-asks the task a notification entity names, and not a task it does not", async () => {
      await mountAnswered();

      invalidateNotificationIndicatorsForEntities(
        arranged.harness.queryClient,
        HOST_A,
        [{ epicId: "another-task", chatId: undefined }],
        null,
      );
      await settled();
      expect(asks(HOST_A)).toBe(1);

      invalidateNotificationIndicatorsForEntities(
        arranged.harness.queryClient,
        HOST_A,
        [{ epicId: DISCOVERY_EPIC, chatId: undefined }],
        null,
      );
      await vi.waitFor(() => {
        expect(asks(HOST_A)).toBe(2);
      });
    });

    it("re-asks only the contributing host an invalidation names, and reads the ids its new answer holds", async () => {
      arrange({ coverage: "unarchived", hostIds: [HOST_A, HOST_B] });
      answerWith(HOST_A, reply([]));
      answerWith(HOST_B, reply([]));
      mountReaders({ tabs: tabsOn(HOST_A, HOST_B), ownOrigins: false });
      await vi.waitFor(() => {
        expect(asks(HOST_B)).toBe(1);
      });
      await settled();
      answerWith(HOST_B, reply([ARCHIVED]));

      invalidateNotificationIndicators(
        arranged.harness.queryClient,
        HOST_B,
        null,
      );

      await vi.waitFor(() => {
        expect(arranged.lookup.requests).toEqual([[ARCHIVED]]);
      });
      expect(asks(HOST_B)).toBe(2);
      expect(asks(HOST_A)).toBe(1);
    });

    it("re-asks on a whole-host invalidation, as the fork path does", async () => {
      await mountAnswered();

      invalidateNotificationIndicators(
        arranged.harness.queryClient,
        HOST_A,
        null,
      );

      await vi.waitFor(() => {
        expect(asks(HOST_A)).toBe(2);
      });
    });

    it("leaves it alone when the cloud's snapshot re-asks the complete answers", async () => {
      await mountAnswered();

      invalidateCompleteNotificationIndicators(arranged.harness.queryClient);
      await settled();

      expect(asks(HOST_A)).toBe(1);
    });

    it("re-asks it for the current viewer when the indicator caches are cleared, and a later invalidation still reaches it", async () => {
      await mountAnswered();
      answerWith(HOST_A, reply([ARCHIVED]));

      act(() => {
        clearNotificationIndicatorCaches(arranged.harness.queryClient);
      });
      await vi.waitFor(() => {
        expect(arranged.lookup.requests).toEqual([[ARCHIVED]]);
      });
      expect(asks(HOST_A)).toBe(2);

      invalidateNotificationIndicators(
        arranged.harness.queryClient,
        HOST_A,
        null,
      );
      await vi.waitFor(() => {
        expect(asks(HOST_A)).toBe(3);
      });
    });

    it("removes another viewer's read when the indicator caches are cleared, and only invalidates the current viewer's read nobody holds", async () => {
      await mountAnswered();
      const otherViewersKey = [
        ...queryKeys.hostMethod(HOST_A, METHOD, { epicId: DISCOVERY_EPIC }),
        "notifications:indicator-state:someone-else",
      ];
      arranged.harness.queryClient.setQueryData(otherViewersKey, {
        kind: "chats",
        chatIds: [],
      });
      cleanup();

      act(() => {
        clearNotificationIndicatorCaches(arranged.harness.queryClient);
      });

      expect(
        arranged.harness.queryClient.getQueryCache().find({
          queryKey: otherViewersKey,
        }),
      ).toBeUndefined();
      expect(discoveryQuery(HOST_A, DISCOVERY_EPIC)?.state.isInvalidated).toBe(
        true,
      );
    });
  });

  describe("the ids the hook answers with", () => {
    function mountHook() {
      return renderHook(
        () => {
          useStripDiscoveryDemand(tabsOn(HOST_A), false);
          return useTaskIndicatorChatsDiscovery(arranged.session.store);
        },
        { wrapper },
      );
    }

    async function settleOn(chatIds: string[]) {
      arrange({ coverage: "unarchived", hostIds: [HOST_A] });
      answerWith(HOST_A, reply(chatIds));
      const view = mountHook();
      await vi.waitFor(() => {
        expect(view.result.current).toEqual(chatIds);
      });
      return view;
    }

    it("names no chat while the host is being asked again, whatever the cache still holds", async () => {
      const view = await settleOn([ARCHIVED]);
      const reask = deferredReply();
      taskIndicatorChatsHosts.answers.set(HOST_A, () => reask.promise);

      void arranged.harness.queryClient.refetchQueries({
        queryKey: notificationsQueryKeys.taskIndicatorChatsScope(HOST_A),
      });
      await vi.waitFor(() => {
        expect(asks(HOST_A)).toBe(2);
      });

      await vi.waitFor(() => {
        expect(view.result.current).toEqual([]);
      });
      reask.resolve(reply([ARCHIVED]));
      await vi.waitFor(() => {
        expect(view.result.current).toEqual([ARCHIVED]);
      });
    });

    it("names exactly the ids of the hosts that answered chats when another host answers overflow", async () => {
      arrange({ coverage: "unarchived", hostIds: [HOST_A, HOST_B] });
      answerWith(HOST_A, { kind: "overflow" });
      answerWith(HOST_B, reply([ARCHIVED]));
      const view = renderHook(
        () => {
          useStripDiscoveryDemand(tabsOn(HOST_A, HOST_B), false);
          return useTaskIndicatorChatsDiscovery(arranged.session.store);
        },
        { wrapper },
      );

      await vi.waitFor(() => {
        expect(view.result.current).toEqual([ARCHIVED]);
      });
      expect(asks(HOST_A)).toBe(1);
    });

    it("names no chat once a later ask failed, whatever the cache still holds", async () => {
      const view = await settleOn([ARCHIVED]);
      taskIndicatorChatsHosts.answers.set(HOST_A, () => {
        throw refusal();
      });

      await act(async () => {
        await arranged.harness.queryClient.refetchQueries({
          queryKey: notificationsQueryKeys.taskIndicatorChatsScope(HOST_A),
        });
      });

      await vi.waitFor(() => {
        expect(view.result.current).toEqual([]);
      });
    });
  });

  it("registers a tab host id holding a NUL character as that one id", () => {
    arrange({ coverage: "unarchived", hostIds: [HOST_A] });
    const view = renderHook(
      () => {
        useStripDiscoveryDemand([tabOn("a\u0000b")], false);
        return useTaskDiscoveryDemand(DISCOVERY_EPIC);
      },
      { wrapper },
    );

    expect(view.result.current).toEqual({
      ownOrigins: false,
      tabHostIds: ["a\u0000b"],
    });
  });

  describe("the task's hosts from the cloud", () => {
    function taskHostsQueries() {
      return arranged.harness.queryClient.getQueryCache().findAll({
        predicate: (query) => query.queryKey[2] === "epic.listTaskHosts",
      });
    }

    it("stops asking a host only the task's hosts name once a later read was refused, with the answer still cached", async () => {
      arrange({ coverage: "unarchived", hostIds: [HOST_A, HOST_B, HOST_C] });
      holdChats(arranged.session, [ownedChat("held-on-b", HOST_B, {})]);
      arranged.lookup.taskHostsAnswer = () => hostsOf(HOST_C);
      mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: true });
      await vi.waitFor(() => {
        expect(asks(HOST_C)).toBe(1);
      });
      await settled();

      arranged.lookup.taskHostsAnswer = () => {
        throw forbidden();
      };
      await act(async () => {
        await arranged.harness.queryClient.refetchQueries({
          predicate: (query) => query.queryKey[2] === "epic.listTaskHosts",
        });
      });

      expect(taskHostsQueries().at(0)?.state.data).toBeDefined();
      await vi.waitFor(() => {
        expect(
          discoveryQuery(HOST_C, DISCOVERY_EPIC)?.getObserversCount(),
        ).toBe(0);
      });
      expect(discoveryQuery(HOST_A, DISCOVERY_EPIC)?.getObserversCount()).toBe(
        1,
      );
      expect(discoveryQuery(HOST_B, DISCOVERY_EPIC)?.getObserversCount()).toBe(
        1,
      );
    });

    it.each([
      {
        clock: "moves forward",
        move: () => vi.advanceTimersByTimeAsync(1_000),
      },
      {
        clock: "is set back an hour",
        move: () => {
          vi.setSystemTime(Date.now() - 3_600_000);
          return Promise.resolve();
        },
      },
    ])(
      "re-asks the task's hosts once when authorization returns, and uses neither the answer from before the loss nor a host's read still in flight then, as the clock $clock",
      async ({ move }) => {
        vi.useFakeTimers();
        arrange({
          coverage: "unarchived",
          hostIds: [HOST_A, HOST_B, HOST_C, HOST_D],
        });
        const unsubscribe = subscribeTaskHostAuthorizationReturn({
          queryClient: arranged.harness.queryClient,
        });
        try {
          const lateC = deferredReply();
          taskIndicatorChatsHosts.answers.set(HOST_C, () => lateC.promise);
          answerWith(HOST_D, reply([]));
          answerWith(HOST_A, reply([]));
          arranged.lookup.taskHostsAnswer = () => hostsOf(HOST_C);
          mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: true });
          mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: true });
          await vi.waitFor(() => {
            expect(asks(HOST_C)).toBe(1);
          });

          await vi.advanceTimersByTimeAsync(1_000);
          act(() => {
            useAuthStore.setState({ status: "unverified" });
          });
          await move();
          arranged.lookup.taskHostsAnswer = () => hostsOf(HOST_D);
          act(() => {
            useAuthStore.setState({ status: "signed-in" });
          });

          await vi.waitFor(() => {
            expect(asks(HOST_D)).toBe(1);
          });
          lateC.resolve(reply([ARCHIVED]));
          await settled();
          expect(arranged.lookup.taskHostsRequests).toHaveLength(2);
          expect(asks(HOST_C)).toBe(1);
          expect(readByIdIds()).toEqual([]);
        } finally {
          unsubscribe();
        }
      },
    );
  });

  it("asks again, and reads nothing from the old answer meanwhile, when the last reader left as the answer was on its way in", async () => {
    arrange({ coverage: "unarchived", hostIds: [HOST_A] });
    const first = deferredReply();
    const second = deferredReply();
    let calls = 0;
    taskIndicatorChatsHosts.answers.set(HOST_A, () => {
      calls += 1;
      return calls === 1 ? first.promise : second.promise;
    });
    const view = mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });
    await vi.waitFor(() => {
      expect(asks(HOST_A)).toBe(1);
    });
    const query = discoveryQuery(HOST_A, DISCOVERY_EPIC);

    stepAtCommit(query, () => {
      view.unmount();
    });
    first.resolve(reply([ARCHIVED]));
    await settled();
    expect(query?.state.isInvalidated).toBe(true);
    mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });
    await vi.waitFor(() => {
      expect(asks(HOST_A)).toBe(2);
    });

    expect(readByIdIds()).toEqual([]);
    second.resolve(reply([]));
    await settled();
    expect(asks(HOST_A)).toBe(2);
  });

  it("asks again, and reads nothing from the old answer, when a reader rejoins as the answer was on its way in", async () => {
    arrange({ coverage: "unarchived", hostIds: [HOST_A] });
    const first = deferredReply();
    const second = deferredReply();
    let calls = 0;
    taskIndicatorChatsHosts.answers.set(HOST_A, () => {
      calls += 1;
      return calls === 1 ? first.promise : second.promise;
    });
    const view = mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });
    await vi.waitFor(() => {
      expect(asks(HOST_A)).toBe(1);
    });

    stepAtCommit(discoveryQuery(HOST_A, DISCOVERY_EPIC), () => {
      view.unmount();
      mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });
    });
    first.resolve(reply([ARCHIVED]));
    await vi.waitFor(() => {
      expect(asks(HOST_A)).toBe(2);
    });

    expect(readByIdIds()).toEqual([]);
    second.resolve(reply([]));
    await settled();
    expect(readByIdIds()).toEqual([]);
  });

  describe("an ended session", () => {
    it("sends nothing to a host when a refetch comes after the task's session ended", async () => {
      arrange({ coverage: "unarchived", hostIds: [HOST_A] });
      answerWith(HOST_A, reply([]));
      mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });
      await vi.waitFor(() => {
        expect(asks(HOST_A)).toBe(1);
      });
      await settled();

      arranged.session.store.setState({ writeSessionEnded: true });
      void arranged.harness.queryClient.invalidateQueries({
        queryKey: notificationsQueryKeys.taskIndicatorChatsScope(HOST_A),
      });
      await settled();

      expect(asks(HOST_A)).toBe(1);
    });

    it("drops an answer that lands after the session ended, and reads none of its ids", async () => {
      arrange({ coverage: "unarchived", hostIds: [HOST_A] });
      const late = deferredReply();
      taskIndicatorChatsHosts.answers.set(HOST_A, () => late.promise);
      mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });
      await vi.waitFor(() => {
        expect(asks(HOST_A)).toBe(1);
      });
      const query = discoveryQuery(HOST_A, DISCOVERY_EPIC);

      arranged.session.store.setState({ writeSessionEnded: true });
      late.resolve(reply([ARCHIVED]));
      await query?.promise?.then(
        () => undefined,
        () => undefined,
      );
      await settled();

      expect(readByIdIds()).toEqual([]);
      expect(query?.state.data).toBeUndefined();
    });
  });

  describe("a host that stops being asked while its answer is on the way", () => {
    async function holdHostAnswer(hostId: string) {
      const late = deferredReply();
      taskIndicatorChatsHosts.answers.set(hostId, () => late.promise);
      mountReaders({ tabs: tabsOn(hostId), ownOrigins: false });
      await vi.waitFor(() => {
        expect(asks(hostId)).toBe(1);
      });
      return late;
    }

    it("sends nothing to a host whose lease died before a refetch of its still-held read", async () => {
      arrange({ coverage: "unarchived", hostIds: [HOST_A] });
      answerWith(HOST_A, reply([]));
      mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });
      await vi.waitFor(() => {
        expect(asks(HOST_A)).toBe(1);
      });
      await settled();

      killLease(arranged, HOST_A);
      void arranged.harness.queryClient.invalidateQueries({
        queryKey: notificationsQueryKeys.taskIndicatorChatsScope(HOST_A),
      });
      await settled();

      expect(asks(HOST_A)).toBe(1);
    });

    it("sends nothing to a host the task's hosts no longer name before a refetch of its still-held read", async () => {
      arrange({ coverage: "unarchived", hostIds: [HOST_A, HOST_C] });
      arranged.lookup.taskHostsAnswer = () => hostsOf(HOST_C);
      answerWith(HOST_C, reply([]));
      mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: true });
      await vi.waitFor(() => {
        expect(asks(HOST_C)).toBe(1);
      });
      await settled();

      arranged.harness.queryClient
        .getQueryCache()
        .findAll({
          predicate: (candidate) =>
            candidate.queryKey[2] === "epic.listTaskHosts",
        })
        .at(0)
        ?.setData({ hosts: [] });
      void arranged.harness.queryClient.invalidateQueries({
        queryKey: notificationsQueryKeys.taskIndicatorChatsScope(HOST_C),
      });
      await settled();

      expect(asks(HOST_C)).toBe(1);
    });

    it("drops the answer of a host whose lease died before it arrived, and reads none of its ids", async () => {
      arrange({ coverage: "unarchived", hostIds: [HOST_A] });
      const late = await holdHostAnswer(HOST_A);
      const query = discoveryQuery(HOST_A, DISCOVERY_EPIC);

      killLease(arranged, HOST_A);
      late.resolve(reply([ARCHIVED]));
      await query?.promise?.then(
        () => undefined,
        () => undefined,
      );
      await settled();

      expect(readByIdIds()).toEqual([]);
      expect(query?.state.data).toBeUndefined();
    });

    it("drops the answer of a host the task's hosts no longer name, and reads none of its ids", async () => {
      arrange({ coverage: "unarchived", hostIds: [HOST_A, HOST_C] });
      arranged.lookup.taskHostsAnswer = () => hostsOf(HOST_C);
      const late = deferredReply();
      taskIndicatorChatsHosts.answers.set(HOST_C, () => late.promise);
      mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: true });
      await vi.waitFor(() => {
        expect(asks(HOST_C)).toBe(1);
      });
      const query = discoveryQuery(HOST_C, DISCOVERY_EPIC);
      const inventory = arranged.harness.queryClient
        .getQueryCache()
        .findAll({
          predicate: (candidate) =>
            candidate.queryKey[2] === "epic.listTaskHosts",
        })
        .at(0);

      inventory?.setData({ hosts: [] });
      late.resolve(reply([ARCHIVED]));
      await query?.promise?.then(
        () => undefined,
        () => undefined,
      );
      await settled();

      expect(readByIdIds()).toEqual([]);
      expect(query?.state.data).toBeUndefined();
    });
  });

  describe("a change of account", () => {
    it("sends nothing under the old account's key when an invalidation arrives before the readers have re-rendered", async () => {
      arrange({ coverage: "unarchived", hostIds: [HOST_A] });
      answerWith(HOST_A, reply([]));
      mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });
      await vi.waitFor(() => {
        expect(asks(HOST_A)).toBe(1);
      });
      await settled();
      const answeredAt = discoveryQuery(HOST_A, DISCOVERY_EPIC)?.state
        .dataUpdatedAt;
      answerWith(HOST_A, reply([ARCHIVED]));

      act(() => {
        useAuthStore.setState({
          contextMetadata: { userId: "viewer-b", username: "viewer-b" },
        });
        invalidateNotificationIndicators(
          arranged.harness.queryClient,
          HOST_A,
          null,
        );
      });
      await settled();

      expect(asks(HOST_A)).toBe(1);
      expect(discoveryQuery(HOST_A, DISCOVERY_EPIC)?.state.dataUpdatedAt).toBe(
        answeredAt,
      );
      expect(readByIdIds()).toEqual([]);
    });

    it("drops an answer that arrives after the account changed, and reads none of its ids", async () => {
      arrange({ coverage: "unarchived", hostIds: [HOST_A] });
      const late = deferredReply();
      taskIndicatorChatsHosts.answers.set(HOST_A, () => late.promise);
      mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });
      await vi.waitFor(() => {
        expect(asks(HOST_A)).toBe(1);
      });

      const query = discoveryQuery(HOST_A, DISCOVERY_EPIC);
      // Outside `act`, so the answer is delivered before the readers have
      // re-rendered onto the new account's key.
      useAuthStore.setState({
        contextMetadata: { userId: "viewer-b", username: "viewer-b" },
      });
      late.resolve(reply([ARCHIVED]));
      await query?.promise?.then(
        () => undefined,
        () => undefined,
      );
      await settled();

      expect(readByIdIds()).toEqual([]);
      expect(query?.state.data).toBeUndefined();
      expect(query?.state.dataUpdatedAt).toBe(0);
    });
  });

  describe("which hosts a strip asks", () => {
    function mountDesktopTask(): void {
      arrange({ coverage: "unarchived", hostIds: [HOST_A, HOST_B, HOST_C] });
      holdChats(arranged.session, [ownedChat("held-on-b", HOST_B, {})]);
      arranged.lookup.taskHostsAnswer = () => hostsOf(HOST_C);
    }

    it("asks only the tab hosts for a phone strip, and also the chats' hosts and the task's hosts for the desktop strip", async () => {
      mountDesktopTask();
      strip.form = "expanded";
      const view = mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });
      await vi.waitFor(() => {
        expect(asks(HOST_A)).toBe(1);
      });
      await settled();
      expect(allAsks()).toEqual([HOST_A]);
      expect(arranged.lookup.taskHostsRequests).toEqual([]);

      strip.form = null;
      view.rerender({ tabs: tabsOn(HOST_A), ownOrigins: true });

      await vi.waitFor(() => {
        expect(allAsks().sort()).toEqual([HOST_C, HOST_A, HOST_B]);
      });
      expect(arranged.lookup.taskHostsRequests).toEqual([DISCOVERY_EPIC]);
    });

    it("does not use the task's hosts once the cloud's authorization is gone, and still asks the tab hosts", async () => {
      mountDesktopTask();
      const first = mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: true });
      await vi.waitFor(() => {
        expect(asks(HOST_C)).toBe(1);
      });
      await settled();
      first.unmount();

      act(() => {
        useAuthStore.setState({ status: "unverified" });
      });
      mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: true });
      await vi.waitFor(() => {
        expect(asks(HOST_A)).toBe(2);
      });
      await settled();

      expect(asks(HOST_C)).toBe(1);
      expect(arranged.lookup.taskHostsRequests).toEqual([DISCOVERY_EPIC]);
    });

    it("stops asking once the phone strip draws as the rail", async () => {
      mountDesktopTask();
      strip.form = "expanded";
      const view = mountReaders({ tabs: tabsOn(HOST_A), ownOrigins: false });
      await vi.waitFor(() => {
        expect(asks(HOST_A)).toBe(1);
      });
      await settled();

      strip.form = "rail";
      view.rerender({ tabs: tabsOn(HOST_A), ownOrigins: false });
      invalidateNotificationIndicators(
        arranged.harness.queryClient,
        HOST_A,
        null,
      );
      await settled();

      expect(asks(HOST_A)).toBe(1);
    });
  });
});

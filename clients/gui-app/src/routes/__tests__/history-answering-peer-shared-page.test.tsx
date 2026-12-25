import {
  USER_ID,
  TEAM_HOST_ID,
  directOwnerPermission,
  emptyLocalHistory,
  makeBinding,
  makeWrapper,
  mountServingPeer,
  serverHistoryTaskLight,
  settledPoolHistoryPage,
} from "@/lib/history-composition/test-support/history-answering-peer-integration";
import { completeLocalHistoryRead } from "@/lib/history-composition/test-support/history-wire-fixtures";
import {
  __resetSharedPageReadsForTests,
  SHARED_PAGE_READS_CHANNEL,
} from "@/lib/cloud-epic-tasks-query/activity-page-read";
import { settledHistoryContribution } from "@/lib/history-composition/history-local-contribution";
import { FakeBroadcastChannel } from "@/lib/cloud-epic-tasks-query/test-support/fake-broadcast-channel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostRpcRegistry } from "@traycer/protocol/host";
import type { LocalHistoryReadResponse } from "@traycer/protocol/host/epic/local-history";
import { useCloudEpicTasksQuery } from "@/hooks/epics/use-cloud-epic-tasks-query";
import { useFilterCountsOnScreen } from "@/hooks/epics/use-filter-counts-on-screen";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query";
import {
  showFilterCounts,
  type FilterCountsState,
} from "@/lib/cloud-epic-tasks-query/filter-counts";
import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import { cloudEpicTasksPageIdentity } from "@/stores/epics/cloud-epic-tasks-pages-store";

const DELETED_HERE = completeLocalHistoryRead([], [], ["deleted-task"]);

describe("a pool page taken from another window, with the computer's answer", () => {
  let otherWindow: FakeBroadcastChannel;

  beforeEach(() => {
    __resetSharedPageReadsForTests();
    vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
    otherWindow = new FakeBroadcastChannel(SHARED_PAGE_READS_CHANNEL);
  });

  afterEach(() => {
    vi.useRealTimers();
    setDesktopWindowOnScreen(true);
    __resetSharedPageReadsForTests();
    FakeBroadcastChannel.reset();
    vi.unstubAllGlobals();
  });

  const poolPage = () =>
    settledPoolHistoryPage(
      ["kept-task", "deleted-task"].map((id) =>
        serverHistoryTaskLight(id, null, directOwnerPermission()),
      ),
      false,
      undefined,
    );

  /** A hidden window whose computer has answered `local`, and its list. */
  async function mountHidden(local: LocalHistoryReadResponse) {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const answer = { local };
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "shared-page",
      handlers: {
        "epic.listTasks": poolPage,
        "epic.localHistory.read": () => answer.local,
      },
    });
    const binding = await makeBinding(
      queryClient,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    for (const hostId of [TEAM_HOST_ID, POOL_HOST_ID])
      recordNegotiatedHostManifest(hostId, {
        "epic.listTasks": { major: 1, minor: 12 },
        "epic.localHistory.read": { major: 1, minor: 1 },
      });
    await mountServingPeer(
      { kind: "computer", hostId: TEAM_HOST_ID },
      [],
      TEAM_HOST_ID,
    );
    const { result } = renderHook(
      () => useCloudEpicTasksQuery(undefined, { enabled: true }),
      { wrapper: makeWrapper(queryClient, binding) },
    );
    await waitFor(() => {
      expect(result.current.query.isSuccess).toBe(true);
    });
    act(() => {
      setDesktopWindowOnScreen(false);
    });
    return {
      listed: () => result.current.tasks.map((task) => task.epic?.light?.id),
      refresh: () => result.current.refetchKeepingPages(0),
      openFilterMenu: () => {
        renderHook(
          () =>
            useFilterCountsOnScreen({
              hostId: POOL_HOST_ID,
              userId: USER_ID,
            }),
          { wrapper: makeWrapper(queryClient, binding) },
        );
      },
      answerLocally: (next: LocalHistoryReadResponse) => {
        answer.local = next;
      },
      listReads: () =>
        messenger.calls.filter((call) => call.method === "epic.listTasks")
          .length,
    };
  }

  function otherWindowReads(
    local: LocalHistoryReadResponse,
    readStartedAt: number,
    filterCounts: FilterCountsState,
  ): void {
    otherWindow.postMessage({
      identity: cloudEpicTasksPageIdentity(
        POOL_HOST_ID,
        USER_ID,
        LIST_CLOUD_TASKS_REQUEST,
      ),
      beganAt: Date.now() + 1,
      filterCounts,
      page: poolPage(),
      localContribution: {
        peerId: TEAM_HOST_ID,
        contribution: { kind: "contributed", read: local },
        readStartedAt,
      },
    });
  }

  it("keeps this window's newer answer, so a task deleted since stays gone", async () => {
    const beforeMount = Date.now() - 1;
    const hidden = await mountHidden(DELETED_HERE);
    expect(hidden.listed()).toEqual(["kept-task"]);
    otherWindowReads(emptyLocalHistory, beforeMount, "current");

    await act(async () => {
      await hidden.refresh();
    });

    expect(hidden.listed()).toEqual(["kept-task"]);
    expect(hidden.listReads()).toBe(2);
  });

  it("reads for itself when the other window's answer began in the same millisecond", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const hidden = await mountHidden(DELETED_HERE);
    const own = settledHistoryContribution(USER_ID, TEAM_HOST_ID, null);
    if (own === null) throw new Error("Expected this window's own answer");
    otherWindowReads(emptyLocalHistory, own.readStartedAt, "current");

    await act(async () => {
      await hidden.refresh();
    });

    expect(hidden.listed()).toEqual(["kept-task"]);
    expect(hidden.listReads()).toBe(2);
  });

  it("follows a task deleted after the clock was set back, until the clock catches up", async () => {
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: now + 3_600_000 });
    const hidden = await mountHidden(emptyLocalHistory);
    expect(hidden.listed()).toEqual(["kept-task", "deleted-task"]);

    vi.setSystemTime(now);
    // Its own first read after the change dates the list on the clock again.
    await act(async () => {
      await hidden.refresh();
    });
    hidden.answerLocally(DELETED_HERE);
    vi.setSystemTime(now + 1_000);
    otherWindowReads(DELETED_HERE, Date.now() + 1, "current");
    await act(async () => {
      await hidden.refresh();
    });

    expect(hidden.listed()).toEqual(["kept-task"]);
    expect(hidden.listReads()).toBe(3);
  });

  it("takes the other window's newer answer with the page", async () => {
    const hidden = await mountHidden(emptyLocalHistory);
    expect(hidden.listed()).toEqual(["kept-task", "deleted-task"]);
    otherWindowReads(DELETED_HERE, Date.now() + 1, "current");

    await act(async () => {
      await hidden.refresh();
    });

    expect(hidden.listReads()).toBe(1);
    expect(hidden.listed()).toEqual(["kept-task"]);
  });

  it("takes a page whose counts are current while a filter menu is on screen", async () => {
    const hidden = await mountHidden(emptyLocalHistory);
    const close = showFilterCounts();
    otherWindowReads(DELETED_HERE, Date.now() + 1, "current");

    try {
      await act(async () => {
        await hidden.refresh();
      });

      expect(hidden.listReads()).toBe(1);
      expect(hidden.listed()).toEqual(["kept-task"]);
    } finally {
      close();
    }
  });

  it("reads for itself instead of taking a page whose counts are behind while a filter menu is on screen", async () => {
    const hidden = await mountHidden(emptyLocalHistory);
    const close = showFilterCounts();
    otherWindowReads(DELETED_HERE, Date.now() + 1, "behind");

    try {
      await act(async () => {
        await hidden.refresh();
      });

      expect(hidden.listReads()).toBe(2);
    } finally {
      close();
    }
  });

  // Opened while still hidden: a window that comes back on screen reads a page
  // it took for itself, menu or no menu.
  it("reads the counts for a filter menu that opens on a page taken with them behind", async () => {
    const hidden = await mountHidden(emptyLocalHistory);
    otherWindowReads(DELETED_HERE, Date.now() + 1, "behind");
    await act(async () => {
      await hidden.refresh();
    });
    expect(hidden.listReads()).toBe(1);
    expect(hidden.listed()).toEqual(["kept-task"]);

    hidden.openFilterMenu();

    await waitFor(() => {
      expect(hidden.listReads()).toBe(2);
    });
  });
});

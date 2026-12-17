import { afterEach, describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type {
  ListPinnedTasksResponse,
  ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { hostQueryKeys } from "@/lib/query-keys";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { attachEpicSessionWriteThroughs } from "@/lib/registries/epic-session-write-throughs";
import { LIST_PINNED_TASKS_REQUEST } from "@/lib/view-replica/pinned-replica";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

function pinnedTask(id: string, title: string, ownerId: string): ListTaskLight {
  return {
    epic: {
      light: {
        id,
        title,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "in_progress",
        createdAt: 0,
        updatedAt: 0,
        createdBy: ownerId,
        version: "1.0.0",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    phase: null,
    pinned: true,
    home: "cloud",
  };
}

afterEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("attachEpicSessionWriteThroughs epic.listPinned title sync", () => {
  it("writes a live session's generated title into cached epic.listPinned and re-applies it when a late epic.listPinned result lands", () => {
    const queryClient = new QueryClient();
    const epicId = "epic-pinned-title";
    const userId = "user-1";
    const pinnedKey = [
      ...hostQueryKeys.method(
        POOL_HOST_ID,
        "epic.listPinned",
        LIST_PINNED_TASKS_REQUEST,
      ),
      userId,
    ];
    const otherUserPinnedKey = [
      ...hostQueryKeys.method(
        POOL_HOST_ID,
        "epic.listPinned",
        LIST_PINNED_TASKS_REQUEST,
      ),
      "user-2",
    ];
    queryClient.setQueryData<ListPinnedTasksResponse>(pinnedKey, {
      version: "3",
      tasks: [pinnedTask(epicId, "Untitled", userId)],
    });
    queryClient.setQueryData<ListPinnedTasksResponse>(otherUserPinnedKey, {
      version: "1",
      tasks: [pinnedTask(epicId, "Untitled", "user-2")],
    });

    const { handle } = newEmptyEpicSessionForUser(
      epicId,
      "host-session",
      userId,
    );
    handle.store.setState({
      snapshotLoaded: true,
      hostTransportStatus: "open",
    });

    const attachment = attachEpicSessionWriteThroughs({
      epicId,
      handle,
      readTabIds: () => [],
      queryClient,
      cacheUserId: userId,
      isCurrent: () => true,
    });

    try {
      // 1. Live session receives generated title -> patches cached epic.listPinned.
      handle.store.setState((state) => ({
        epic: { ...state.epic, title: "Generated Title" },
      }));
      expect(
        queryClient.getQueryData<ListPinnedTasksResponse>(pinnedKey)?.tasks[0]
          ?.epic?.light?.title,
      ).toBe("Generated Title");
      expect(
        queryClient.getQueryData<ListPinnedTasksResponse>(otherUserPinnedKey)
          ?.tasks[0]?.epic?.light?.title,
      ).toBe("Untitled");

      // 2. Late epic.listPinned result arrives with stale title -> write-through re-applies.
      queryClient.setQueryData<ListPinnedTasksResponse>(pinnedKey, {
        version: "4",
        tasks: [pinnedTask(epicId, "Pre-generation Title", userId)],
      });
      expect(
        queryClient.getQueryData<ListPinnedTasksResponse>(pinnedKey)?.tasks[0]
          ?.epic?.light?.title,
      ).toBe("Generated Title");
    } finally {
      attachment.detach();
      getOpenEpicRegistry().releaseMounted(epicId);
    }
  });
});

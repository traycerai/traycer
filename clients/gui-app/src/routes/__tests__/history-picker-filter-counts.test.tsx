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
import { describe, expect, it } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostRpcRegistry } from "@traycer/protocol/host";
import { PickerEpicsListPanel } from "@/components/epics/epics-list-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import { refreshCloudEpicTasksOnHistoryInvalidation } from "@/lib/cloud-epic-tasks-query/cache";

interface Drawn {
  readonly rows: number;
  readonly mine: number;
}

/** The rows and the "Mine" count as they stand, once both are drawn. */
function drawn(): Drawn | null {
  const option = screen.queryByRole("checkbox", { name: /^Mine/ });
  if (option === null) return null;
  return {
    rows: screen.queryAllByTestId("epics-list-row").length,
    mine: Number(option.textContent.replace("Mine", "")),
  };
}

describe("the picker's filter menu while its list is refreshed", () => {
  it("never draws rows and a count that disagree as tasks are created and deleted", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    // The server's only list, so its rows and its count belong together.
    let taskIds = ["first-task", "second-task"];
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "picker-filter-counts",
      handlers: {
        "epic.listTasks": (params) => {
          const page = settledPoolHistoryPage(
            taskIds.map((id) =>
              serverHistoryTaskLight(id, null, directOwnerPermission()),
            ),
            false,
            undefined,
          );
          return {
            ...page,
            facets:
              params.omitFacets === "all"
                ? undefined
                : {
                    repos: [],
                    workspaces: [],
                    ownershipScopes: [
                      { value: "mine" as const, count: taskIds.length },
                    ],
                  },
          };
        },
        "epic.localHistory.read": () => emptyLocalHistory,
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
        "epic.listTasks": { major: 1, minor: 13 },
        "epic.localHistory.read": { major: 1, minor: 1 },
      });
    await mountServingPeer(
      { kind: "computer", hostId: TEAM_HOST_ID },
      [],
      TEAM_HOST_ID,
    );
    const Providers = makeWrapper(queryClient, binding);
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => (
          <Providers>
            <TooltipProvider>
              <PickerEpicsListPanel
                className={undefined}
                onSelectEpic={() => undefined}
                onOpenItem={null}
                historyNowMs={null}
                autoFocusSearch={false}
              />
            </TooltipProvider>
          </Providers>
        ),
      }),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(<RouterProvider router={router} />);
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: /^filter/i }));
    await waitFor(() => {
      expect(drawn()).toEqual({ rows: 2, mine: 2 });
    });

    const states: Drawn[] = [];
    const observer = new MutationObserver(() => {
      const state = drawn();
      if (state !== null) states.push(state);
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    const historyMarkerMoves = (): void => {
      act(() => {
        refreshCloudEpicTasksOnHistoryInvalidation(queryClient, {
          hostId: null,
          userId: USER_ID,
        });
      });
    };

    try {
      taskIds = ["created-task", ...taskIds];
      historyMarkerMoves();
      await waitFor(() => {
        expect(drawn()?.rows).toBe(3);
      });

      taskIds = taskIds.filter((id) => id !== "first-task");
      historyMarkerMoves();
      await waitFor(() => {
        expect(drawn()?.rows).toBe(2);
      });
    } finally {
      observer.disconnect();
    }

    expect(states.filter((state) => state.rows !== state.mine)).toEqual([]);
    // The create and the delete were both drawn under the observer.
    expect(states).toContainEqual({ rows: 3, mine: 3 });
    expect(states.at(-1)).toEqual({ rows: 2, mine: 2 });
  });
});

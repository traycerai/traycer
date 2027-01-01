import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  entryOf,
  indexStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { FixtureProviders } from "@/__tests__/browser/chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  createFixtureSessionHostClient,
} from "@/__tests__/browser/chat-tree-fixture-session";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { openSeededArtifactStore } from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import { ArtifactIndexSessionContext } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { createArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-stream-session";
import { EpicSidebarColumn } from "@/components/epic-canvas/sidebar/epic-sidebar-column";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { useTabsStore } from "@/stores/tabs/store";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";

interface Created {
  readonly artifactId: string;
  readonly committedSeq: null;
}

const EPIC = "first-create-epic";
const TAB = "first-create-tab";

beforeEach(() => {
  useEpicCanvasStore.getState().openEpicTabWithId(TAB, EPIC, "Task");
  useTabsStore.getState().ensurePresent({ kind: "epic", id: TAB });
  useLeftPanelStore.getState().setActivePanelId(TAB, "artifacts");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
  useEpicSidebarExpansionStore.setState(
    useEpicSidebarExpansionStore.getInitialState(),
    true,
  );
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
});

function openTileIds(): readonly string[] {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB];
  return Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((tile) =>
    tile === undefined ? [] : [tile.id],
  );
}

describe("a created artifact whose row reaches the list before the create answers", () => {
  it.each([
    { list: "an empty list", existing: [] },
    { list: "a list with an artifact", existing: ["earlier"] },
  ])("opens in a tab from $list", async ({ existing }) => {
    const created = Promise.withResolvers<Created>();
    const creates: string[] = [];
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "queued" });
    lane.upsert(existing.map((id) => entryOf(id, {})));
    const session = createArtifactIndexSession({
      epicId: EPIC,
      streamClientFactory: indexStreamClientFactory(lane),
      schedule: (task) => {
        queueMicrotask(task);
      },
      now: () => 0,
    });
    vi.spyOn(
      getEpicSessionController(),
      "readArtifactIndexSession",
    ).mockReturnValue(session);
    const handle = openSeededArtifactStore(EPIC, [], null);
    const queryClient = new QueryClient();
    const view = render(
      <FixtureProviders
        queryClient={queryClient}
        runnerHost={createFixtureRunnerHost()}
        messengerFactory={createFixtureMessengerFactory({
          requestIdPrefix: "first-create",
          extra: {},
        })}
      >
        <EpicSessionContext value={handle}>
          <EpicSessionHostClientContext
            value={createFixtureSessionHostClient({
              queryClient,
              requestId: () => "first-create",
              bearerToken: "test",
              handlers: {
                "epic.createArtifact": (args) => {
                  creates.push(args.artifactType);
                  return created.promise;
                },
              },
            })}
          >
            <ArtifactIndexSessionContext value={session}>
              <RootDndProvider>
                <EpicViewTabContext value={TAB}>
                  <TabHostContext value="host-test">
                    <EpicSidebarColumn epicId={EPIC} tabId={TAB} side="left" />
                  </TabHostContext>
                </EpicViewTabContext>
              </RootDndProvider>
            </ArtifactIndexSessionContext>
          </EpicSessionHostClientContext>
        </EpicSessionContext>
      </FixtureProviders>,
    );
    try {
      const user = userEvent.setup();
      await waitFor(() => {
        act(() => {
          lane.flush();
        });
        expect(
          screen.getByTestId(
            existing.length === 0
              ? "epic-artifact-sidebar-empty"
              : "epic-sidebar-item-earlier",
          ),
        ).toBeTruthy();
      });
      await user.click(screen.getByTestId("epic-sidebar-add-artifact-root"));
      await user.click(
        await screen.findByTestId("epic-sidebar-add-artifact-root-spec"),
      );
      await waitFor(() => expect(creates).toEqual(["spec"]));
      const settleUntil = async (check: () => void) => {
        await waitFor(() => {
          act(() => {
            lane.flush();
          });
          check();
        });
      };
      act(() => {
        lane.upsert([entryOf("created", { title: "New Spec" })]);
      });
      await settleUntil(() => {
        expect(screen.getByTestId("epic-sidebar-item-created")).toBeTruthy();
      });

      // The create answers after its row: the read that opens the tab starts
      // now, and its own answer is still on the way.
      await act(async () => {
        created.resolve({ artifactId: "created", committedSeq: null });
        await created.promise;
      });
      expect(openTileIds()).toEqual([]);

      await settleUntil(() => {
        expect(openTileIds()).toEqual(["created"]);
      });
    } finally {
      view.unmount();
      session.dispose();
      handle.dispose();
    }
  });
});

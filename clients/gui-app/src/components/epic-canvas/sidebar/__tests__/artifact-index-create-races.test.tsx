import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

interface CreateArgs {
  readonly epicId: string;
  readonly parentId: string | null;
  readonly artifactType: string;
  readonly title: string;
}
interface Created {
  readonly artifactId: string;
  readonly committedSeq: null;
}
const rpc = {
  calls: [] as CreateArgs[],
  response: Promise.withResolvers<Created>(),
};

const EPIC = "create-race-epic";
const TAB = "create-race-tab";

beforeEach(() => {
  rpc.calls = [];
  rpc.response = Promise.withResolvers<Created>();
  useEpicCanvasStore.getState().openEpicTabWithId(TAB, EPIC, "Task");
  useTabsStore.getState().ensurePresent({ kind: "epic", id: TAB });
  useLeftPanelStore.getState().setActivePanelId(TAB, "artifacts");
});
afterEach(() => {
  cleanup();
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
  useEpicSidebarExpansionStore.setState(
    useEpicSidebarExpansionStore.getInitialState(),
    true,
  );
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
});

describe.each(["root", "child"] as const)(
  "%s create on the index lane",
  (where) => {
    async function open() {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      const parent = entryOf("parent", {});
      lane.upsert([
        { ...parent, artifact: { ...parent.artifact, layout: "folder" } },
        entryOf("existing-child", { parentId: "parent" }),
      ]);
      const session = createArtifactIndexSession({
        epicId: EPIC,
        streamClientFactory: indexStreamClientFactory(lane),
        schedule: (task) => {
          queueMicrotask(task);
        },
        now: () => 0,
      });
      const handle = openSeededArtifactStore(EPIC, [], null);
      const queryClient = new QueryClient();
      const hostClient = createFixtureSessionHostClient({
        queryClient,
        requestId: () => "create-race",
        bearerToken: "test",
        handlers: {
          "epic.createArtifact": (args) => {
            rpc.calls.push(args);
            return rpc.response.promise;
          },
        },
      });
      const view = render(
        <FixtureProviders
          queryClient={queryClient}
          runnerHost={createFixtureRunnerHost()}
          messengerFactory={createFixtureMessengerFactory({
            requestIdPrefix: "create-race",
            extra: {},
          })}
        >
          <EpicSessionContext value={handle}>
            <EpicSessionHostClientContext value={hostClient}>
              <ArtifactIndexSessionContext value={session}>
                <RootDndProvider>
                  <EpicViewTabContext value={TAB}>
                    <TabHostContext value="host-test">
                      <EpicSidebarColumn
                        epicId={EPIC}
                        tabId={TAB}
                        side="left"
                      />
                    </TabHostContext>
                  </EpicViewTabContext>
                </RootDndProvider>
              </ArtifactIndexSessionContext>
            </EpicSessionHostClientContext>
          </EpicSessionContext>
        </FixtureProviders>,
      );
      const user = userEvent.setup();
      await screen.findByTestId("epic-sidebar-item-parent");
      if (where === "root") {
        await user.click(screen.getByTestId("epic-sidebar-add-artifact-root"));
        await user.click(
          await screen.findByTestId("epic-sidebar-add-artifact-root-spec"),
        );
      } else {
        await user.click(screen.getByTestId("epic-sidebar-add-parent"));
        await user.click(
          await screen.findByTestId("epic-sidebar-add-spec-parent"),
        );
      }
      await waitFor(() => expect(rpc.calls).toHaveLength(1));
      const args = rpc.calls[0];
      expect(args.parentId).toBe(where === "root" ? null : "parent");
      return { lane, session, handle, view, user, args };
    }
    function progress() {
      const indicator = screen.getByTestId("epic-sidebar-create-progress");
      expect(indicator.getAttribute("role")).toBe("status");
      expect(indicator.closest('[role="tree"]')).toBeNull();
      expect(screen.queryByTestId("epic-sidebar-pending-create")).toBeNull();
    }
    async function selectAll(user: UserEvent, expected: number) {
      await user.click(screen.getByTestId("epic-sidebar-more-artifacts"));
      await user.click(
        screen.getByRole("menuitem", { name: "Select artifacts" }),
      );
      await user.click(screen.getByRole("button", { name: "Select all" }));
      expect(
        screen.getByTestId("epic-sidebar-artifact-selection-count").textContent,
      ).toContain(`${String(expected)} selected`);
    }
    it("keeps the live range and a same-title peer visible before acknowledgement", async () => {
      const r = await open();
      try {
        progress();
        if (where === "child") {
          const existing = await screen.findByTestId(
            "epic-sidebar-item-existing-child",
          );
          expect(
            existing.closest('[role="treeitem"]')?.getAttribute("aria-setsize"),
          ).toBe("1");
        }
        act(() => {
          r.lane.upsert([
            entryOf("peer", { parentId: r.args.parentId, title: r.args.title }),
            entryOf("created", {
              parentId: r.args.parentId,
              title: r.args.title,
            }),
          ]);
        });
        await screen.findByTestId("epic-sidebar-item-peer");
        await screen.findByTestId("epic-sidebar-item-created");
        progress();
        expect(screen.getByTestId("epic-sidebar-item-parent")).toBeTruthy();
        if (where === "child")
          expect(
            screen.getByTestId("epic-sidebar-item-existing-child"),
          ).toBeTruthy();
        await selectAll(r.user, where === "root" ? 3 : 4);
        await r.user.click(
          screen.getByRole("button", { name: "Cancel selection" }),
        );
        await act(async () => {
          rpc.response.resolve({ artifactId: "created", committedSeq: null });
          await rpc.response.promise;
        });
        await waitFor(() =>
          expect(
            screen.queryByTestId("epic-sidebar-create-progress"),
          ).toBeNull(),
        );
        expect(screen.queryByTestId("epic-sidebar-pending-create")).toBeNull();
        expect(screen.getByTestId("epic-sidebar-item-created")).toBeTruthy();
        expect(screen.getByTestId("epic-sidebar-item-peer")).toBeTruthy();
        await selectAll(r.user, where === "root" ? 3 : 4);
      } finally {
        r.view.unmount();
        r.session.dispose();
        r.handle.dispose();
      }
    });
    it("keeps an acknowledged pending row until its ID arrives in a current range", async () => {
      const r = await open();
      try {
        progress();
        act(() => {
          r.lane.upsert([
            entryOf("peer", { parentId: r.args.parentId, title: r.args.title }),
          ]);
        });
        await screen.findByTestId("epic-sidebar-item-peer");
        progress();
        await act(async () => {
          rpc.response.resolve({ artifactId: "created", committedSeq: null });
          await rpc.response.promise;
        });
        await screen.findByTestId("epic-sidebar-pending-create");
        expect(screen.queryByTestId("epic-sidebar-create-progress")).toBeNull();
        expect(screen.getByTestId("epic-sidebar-item-peer")).toBeTruthy();
        expect(screen.queryByTestId("epic-sidebar-item-created")).toBeNull();
        await selectAll(r.user, where === "root" ? 2 : 3);
        await r.user.click(
          screen.getByRole("button", { name: "Cancel selection" }),
        );
        act(() => {
          r.lane.upsert([
            entryOf("created", {
              parentId: r.args.parentId,
              title: r.args.title,
            }),
          ]);
        });
        await screen.findByTestId("epic-sidebar-item-created");
        await waitFor(() =>
          expect(
            screen.queryByTestId("epic-sidebar-pending-create"),
          ).toBeNull(),
        );
        expect(screen.getByTestId("epic-sidebar-item-peer")).toBeTruthy();
        await selectAll(r.user, where === "root" ? 3 : 4);
      } finally {
        r.view.unmount();
        r.session.dispose();
        r.handle.dispose();
      }
    });
    it("clears progress on rejection without removing a same-title peer", async () => {
      const r = await open();
      try {
        progress();
        act(() => {
          r.lane.upsert([
            entryOf("peer", { parentId: r.args.parentId, title: r.args.title }),
          ]);
        });
        await screen.findByTestId("epic-sidebar-item-peer");
        progress();
        await act(async () => {
          rpc.response.reject(new Error("rejected"));
          await rpc.response.promise.catch(() => undefined);
        });
        await waitFor(() =>
          expect(
            screen.queryByTestId("epic-sidebar-create-progress"),
          ).toBeNull(),
        );
        expect(screen.queryByTestId("epic-sidebar-pending-create")).toBeNull();
        expect(screen.getByTestId("epic-sidebar-item-peer")).toBeTruthy();
        expect(screen.getByTestId("epic-sidebar-item-parent")).toBeTruthy();
      } finally {
        r.view.unmount();
        r.session.dispose();
        r.handle.dispose();
      }
    });
  },
);

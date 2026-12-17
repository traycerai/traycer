import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  entryOf,
  indexStreamClientFactory,
  markerOf,
  rootEntries,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { readSidebarIndexDrop } from "@/components/epic-canvas/dnd/sidebar-index-reparent";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { openSeededArtifactStore } from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import { ArtifactIndexSelectionProvider } from "@/components/epic-canvas/sidebar/artifact-index-selection-provider";
import { ArtifactIndexTreePanelBody } from "@/components/epic-canvas/sidebar/artifact-index-tree-panel";
import {
  requestSidebarNodeReveal,
  useSidebarNodeRevealStore,
} from "@/stores/epics/sidebar-node-reveal-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { createArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";

const EPIC = "index-panel-test";
const TAB = "index-panel-tab";

beforeEach(() => {
  useLeftPanelStore.getState().setActivePanelId(TAB, "artifacts");
});

afterEach(() => {
  cleanup();
  useLeftPanelStore.getState().setActivePanelId(TAB, "bots");
  useSidebarNodeRevealStore.setState({
    requestsByViewTabId: {},
    visibleByViewTabId: {},
  });
});

describe("the lane-backed artifact panel", () => {
  it("draws and expands lane rows without projection records and updates on a changed level", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.upsert([
      entryOf("parent", {}),
      entryOf("child", { parentId: "parent" }),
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
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={handle}>
          <ArtifactIndexSelectionProvider session={session} tabId={TAB}>
            <ArtifactIndexTreePanelBody epicId={EPIC} tabId={TAB} />
          </ArtifactIndexSelectionProvider>
        </EpicSessionContext>
      </QueryClientProvider>,
    );
    try {
      const parent = await screen.findByTestId("epic-sidebar-item-parent");
      expect(screen.queryByTestId("epic-sidebar-item-child")).toBeNull();
      const chevron = parent.querySelector<HTMLElement>("span.cursor-pointer");
      if (chevron === null) throw new Error("parent has no expansion control");
      fireEvent.click(chevron);
      expect(await screen.findByTestId("epic-sidebar-item-child")).toBeTruthy();
      fireEvent.click(chevron);
      expect(screen.queryByTestId("epic-sidebar-item-child")).toBeNull();
      act(() => {
        lane.upsert([entryOf("new", {})]);
      });
      expect(await screen.findByTestId("epic-sidebar-item-new")).toBeTruthy();
      expect(handle.store.getState().tree.rootIds).toEqual([]);
    } finally {
      view.unmount();
      session.dispose();
      handle.dispose();
    }
  });

  it.each([
    [
      "offers rename on a state@2 session with no projection row",
      "state2Index1",
      "false",
    ],
    [
      "withholds rename on a session whose projection holds no row",
      "state1",
      "true",
    ],
  ])("%s", async (_label, pair, disabled) => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.upsert([entryOf("parent", {})]);
    const session = createArtifactIndexSession({
      epicId: EPIC,
      streamClientFactory: indexStreamClientFactory(lane),
      schedule: (task) => {
        queueMicrotask(task);
      },
      now: () => 0,
    });
    const handle = openSeededArtifactStore(EPIC, [], null);
    handle.projection.apply(
      {
        artifactRecordMode: {
          pair: pair === "state1" ? "state1" : "state2Index1",
          authorityEpoch: "epoch",
          replicaGeneration: 0,
          cycle: 1,
        },
      },
      1,
    );
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={handle}>
          <ArtifactIndexSelectionProvider session={session} tabId={TAB}>
            <ArtifactIndexTreePanelBody epicId={EPIC} tabId={TAB} />
          </ArtifactIndexSelectionProvider>
        </EpicSessionContext>
      </QueryClientProvider>,
    );
    try {
      fireEvent.contextMenu(
        await screen.findByTestId("epic-sidebar-item-parent"),
      );

      const rename = await screen.findByTestId(
        "epic-sidebar-context-rename-parent",
      );
      expect(rename.getAttribute("aria-disabled") ?? "false").toBe(disabled);
    } finally {
      view.unmount();
      session.dispose();
      handle.dispose();
    }
  });

  it("accepts a current folder-layout parent and rejects moving it under its descendant", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    const parent = entryOf("parent", {});
    const child = entryOf("child", { parentId: "parent" });
    lane.upsert([
      entryOf("source", {}),
      { ...parent, artifact: { ...parent.artifact, layout: "folder" } },
      { ...child, artifact: { ...child.artifact, layout: "folder" } },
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
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={handle}>
          <ArtifactIndexSelectionProvider session={session} tabId={TAB}>
            <ArtifactIndexTreePanelBody epicId={EPIC} tabId={TAB} />
          </ArtifactIndexSelectionProvider>
        </EpicSessionContext>
      </QueryClientProvider>,
    );
    try {
      const parentRow = await screen.findByTestId("epic-sidebar-item-parent");
      await screen.findByTestId("epic-sidebar-item-source");
      const chevron = parentRow.querySelector<HTMLElement>(
        "span.cursor-pointer",
      );
      if (chevron === null) throw new Error("parent has no expansion control");
      fireEvent.click(chevron);
      await screen.findByTestId("epic-sidebar-item-child");
      expect(
        readSidebarIndexDrop({
          epicId: EPIC,
          tabId: TAB,
          panelId: "artifacts",
          sourceId: "source",
          nextParent: "parent",
        }),
      ).toEqual({ valid: true, targetHasChildren: true });
      expect(
        readSidebarIndexDrop({
          epicId: EPIC,
          tabId: TAB,
          panelId: "artifacts",
          sourceId: "parent",
          nextParent: "child",
        }),
      ).toEqual({ valid: false, targetHasChildren: false });
    } finally {
      view.unmount();
      session.dispose();
      handle.dispose();
    }
  });

  it("shows a pending root create until it settles", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.upsert([entryOf("existing", {})]);
    const session = createArtifactIndexSession({
      epicId: EPIC,
      streamClientFactory: indexStreamClientFactory(lane),
      schedule: (task) => {
        queueMicrotask(task);
      },
      now: () => 0,
    });
    const handle = openSeededArtifactStore(EPIC, [], null);
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={handle}>
          <ArtifactIndexSelectionProvider session={session} tabId={TAB}>
            <ArtifactIndexTreePanelBody epicId={EPIC} tabId={TAB} />
          </ArtifactIndexSelectionProvider>
        </EpicSessionContext>
      </QueryClientProvider>,
    );
    try {
      await screen.findByTestId("epic-sidebar-item-existing");
      act(() => {
        useLeftPanelStore
          .getState()
          .setLocalRootCreatePending(EPIC, "artifacts", "Draft");
      });
      const progress = screen.getByTestId("epic-sidebar-create-progress");
      expect(progress.getAttribute("role")).toBe("status");
      expect(progress.closest('[role="tree"]')).toBeNull();
      expect(screen.queryByTestId("epic-sidebar-pending-create")).toBeNull();
      expect(screen.getByTestId("epic-sidebar-item-existing")).toBeTruthy();
      act(() => {
        useLeftPanelStore
          .getState()
          .clearLocalRootCreatePending(EPIC, "artifacts");
      });
      expect(screen.queryByTestId("epic-sidebar-create-progress")).toBeNull();
    } finally {
      useLeftPanelStore
        .getState()
        .clearLocalRootCreatePending(EPIC, "artifacts");
      view.unmount();
      session.dispose();
      handle.dispose();
    }
  });

  it("locates again if an ancestor moves while its revealed child is still offscreen", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.upsert([
      ...Array.from({ length: 20 }, (_, index) =>
        entryOf(`before-${String(index)}`, { updatedAt: 100 + index }),
      ),
      entryOf("parent", { updatedAt: 1 }),
      entryOf("child", { parentId: "parent" }),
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
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={handle}>
          <ArtifactIndexSelectionProvider session={session} tabId={TAB}>
            <ArtifactIndexTreePanelBody epicId={EPIC} tabId={TAB} />
          </ArtifactIndexSelectionProvider>
        </EpicSessionContext>
      </QueryClientProvider>,
    );
    try {
      await screen.findByRole("tree", { name: "Task artifacts tree" });
      act(() => {
        requestSidebarNodeReveal(TAB, "child");
      });
      await waitFor(() => {
        const answers = lane.session.deliveredOfKind("located");
        expect(answers.at(-1)?.answer).toMatchObject({
          result: "found",
          steps: [{ offset: 20 }, { offset: 0 }],
        });
        expect(
          lane.session
            .sentOfKind("watch")
            .some((frame) =>
              frame.levels.some(
                (level) =>
                  level.key.position.kind === "artifact" &&
                  level.key.position.artifactId === "parent",
              ),
            ),
        ).toBe(true);
      });
      expect(
        useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB]?.nodeId,
      ).toBe("child");
      const before = lane.session.sentOfKind("locate").length;
      act(() => {
        lane.upsert([entryOf("new-first", { updatedAt: 1000 })]);
      });
      await waitFor(() => {
        expect(lane.session.sentOfKind("locate").length).toBeGreaterThan(
          before,
        );
        expect(
          lane.session.deliveredOfKind("located").at(-1)?.answer,
        ).toMatchObject({
          result: "found",
          steps: [{ offset: 21 }, { offset: 0 }],
        });
      });
    } finally {
      view.unmount();
      session.dispose();
      handle.dispose();
    }
  });

  it.each(["deleted", "unknownId"] as const)(
    "consumes a %s reveal so the same target can be requested later",
    async (answer) => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      lane.upsert([entryOf("existing", {})]);
      if (answer === "deleted") lane.remove([markerOf("missing")]);
      const session = createArtifactIndexSession({
        epicId: EPIC,
        streamClientFactory: indexStreamClientFactory(lane),
        schedule: (task) => {
          queueMicrotask(task);
        },
        now: () => 0,
      });
      const handle = openSeededArtifactStore(EPIC, [], null);
      const view = render(
        <QueryClientProvider client={new QueryClient()}>
          <EpicSessionContext value={handle}>
            <ArtifactIndexSelectionProvider session={session} tabId={TAB}>
              <ArtifactIndexTreePanelBody epicId={EPIC} tabId={TAB} />
            </ArtifactIndexSelectionProvider>
          </EpicSessionContext>
        </QueryClientProvider>,
      );
      try {
        await screen.findByTestId("epic-sidebar-item-existing");
        act(() => {
          requestSidebarNodeReveal(TAB, "missing");
        });
        await waitFor(() => {
          expect(
            lane.session.deliveredOfKind("located").at(-1)?.answer.result,
          ).toBe(answer);
          expect(
            useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
          ).toBeUndefined();
        });
        const before = lane.session.sentOfKind("locate").length;
        act(() => {
          lane.upsert([entryOf("missing", {})]);
          requestSidebarNodeReveal(TAB, "missing");
        });
        await waitFor(() => {
          expect(lane.session.sentOfKind("locate").length).toBeGreaterThan(
            before,
          );
          expect(
            lane.session.deliveredOfKind("located").at(-1)?.answer.result,
          ).toBe("found");
        });
      } finally {
        view.unmount();
        session.dispose();
        handle.dispose();
      }
    },
  );

  it("holds a bounded initial range for 24,000 artifacts", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.upsert(rootEntries(24_000));
    const session = createArtifactIndexSession({
      epicId: EPIC,
      streamClientFactory: indexStreamClientFactory(lane),
      schedule: (task) => {
        queueMicrotask(task);
      },
      now: () => 0,
    });
    const handle = openSeededArtifactStore(EPIC, [], null);
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={handle}>
          <ArtifactIndexSelectionProvider session={session} tabId={TAB}>
            <ArtifactIndexTreePanelBody epicId={EPIC} tabId={TAB} />
          </ArtifactIndexSelectionProvider>
        </EpicSessionContext>
      </QueryClientProvider>,
    );
    try {
      await screen.findByTestId("epic-sidebar-item-a00000");
      expect(
        screen.queryAllByTestId(/^epic-sidebar-item-/).length,
      ).toBeLessThan(40);
      const watches = lane.session.sentOfKind("watch");
      const ranges = watches.at(-1)?.levels.flatMap((level) => level.ranges);
      if (ranges === undefined) throw new Error("no range watch");
      expect(ranges.length).toBeGreaterThan(0);
      expect(ranges.reduce((sum, range) => sum + range.count, 0)).toBeLessThan(
        1000,
      );
    } finally {
      view.unmount();
      session.dispose();
      handle.dispose();
    }
  });
});

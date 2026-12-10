import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import * as Y from "yjs";
import { SwitcherArtifactsList } from "@/components/epic-canvas/mobile/switcher-artifacts-list";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-switcher-cancelled";

it("shows a cancelled ticket with a muted status dot under Done and hides it under In Progress", () => {
  // jsdom cannot measure the scroll viewport used by the virtualized list.
  const width = vi
    .spyOn(HTMLElement.prototype, "offsetWidth", "get")
    .mockReturnValue(400);
  const height = vi
    .spyOn(HTMLElement.prototype, "offsetHeight", "get")
    .mockReturnValue(400);
  const queryClient = new QueryClient();
  const opened = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: {
      streamClientFactory: () => ({
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => undefined,
      }),
      laneSelection: null,
    },
    writeCommand: null,
  });
  const filters = useLeftPanelStore.getState();
  const savedFilters = filters.artifactFilterByEpicId;
  const artifacts = new Y.Map<unknown>();
  opened.doc.transact(() => {
    opened.doc.getMap("epic").set("artifacts", artifacts);
    for (const [id, title, status] of [
      ["started", "Started ticket", 1],
      ["done", "Done ticket", 2],
      ["cancelled", "Cancelled ticket", 3],
    ] as const) {
      artifacts.set(
        id,
        new Y.Map<unknown>([
          ["id", id],
          ["kind", "ticket"],
          ["title", title],
          ["parentId", null],
          ["createdAt", 0],
          ["updatedAt", 0],
          ["assignee", ""],
          ["status", status],
        ]),
      );
    }
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={opened}>
        <SwitcherArtifactsList
          epicId={EPIC_ID}
          tabId="tab-1"
          onClose={() => undefined}
        />
      </EpicSessionContext.Provider>
    </QueryClientProvider>,
  );
  try {
    act(() => filters.toggleArtifactStatus(EPIC_ID, 2));
    const tree = within(
      screen.getByRole("tree", { name: "Task artifacts tree" }),
    );
    const cancelled = tree.getByRole("button", { name: "Cancelled ticket" });
    const statusDot = cancelled.querySelector("span[aria-hidden].rounded-full");
    expect(statusDot?.className).toContain("bg-muted-foreground/40");
    expect(tree.getByRole("button", { name: "Done ticket" })).toBeDefined();
    expect(tree.queryByRole("button", { name: "Started ticket" })).toBeNull();

    act(() => {
      filters.toggleArtifactStatus(EPIC_ID, 2);
      filters.toggleArtifactStatus(EPIC_ID, 1);
    });
    expect(tree.getByRole("button", { name: "Started ticket" })).toBeDefined();
    expect(tree.queryByRole("button", { name: "Cancelled ticket" })).toBeNull();
    expect(tree.queryByRole("button", { name: "Done ticket" })).toBeNull();
  } finally {
    view.unmount();
    opened.dispose();
    queryClient.clear();
    useLeftPanelStore.setState({ artifactFilterByEpicId: savedFilters });
    width.mockRestore();
    height.mockRestore();
  }
});

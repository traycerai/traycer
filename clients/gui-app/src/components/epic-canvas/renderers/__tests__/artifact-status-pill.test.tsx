import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StoryTile } from "@/components/epic-canvas/renderers/story-tile";
import { TicketTile } from "@/components/epic-canvas/renderers/ticket-tile";

// The tiles' body and version history need a live Epic session and a host;
// the subject here is the status pill above them.
vi.mock("@/components/epic-canvas/renderers/collab-tile-body", () => ({
  CollabTileBody: () => null,
}));
vi.mock("@/components/epic-canvas/renderers/artifact-version-history", () => ({
  ArtifactVersionHistoryEntryPoint: () => null,
}));
vi.mock("@/lib/epic-selectors", () => ({
  useEpicArtifact: () => ({ kind: "ticket", status: 3 }),
  useEpicConnectionStatus: () => "open",
  useEpicPermissionRole: () => "editor",
  useEpicSnapshotMeta: () => ({ epicLight: { id: "epic-1" } }),
}));
vi.mock("@/hooks/epic/use-epic-node-mutations", () => ({
  useEpicUpdateArtifactStatus: () => ({ mutate: vi.fn(), isPending: false }),
}));

afterEach(cleanup);

describe("the status pill of a cancelled artifact", () => {
  it.each([
    { Tile: TicketTile, type: "ticket" as const },
    { Tile: StoryTile, type: "story" as const },
  ])(
    "says Cancelled on a $type tile, whose menu offers exactly Todo, In Progress and Done",
    async ({ Tile, type }) => {
      const user = userEvent.setup();
      render(
        <Tile
          node={{
            id: "artifact-1",
            instanceId: "instance-1",
            name: "Artifact",
            hostId: "host-1",
            type,
          }}
          viewTabId="view-1"
          tileId="pane-1"
          isActive
        />,
      );

      const pill = screen.getByTestId("status-pill");
      expect(pill.textContent).toBe("Cancelled");

      await user.click(pill);

      const menu = await screen.findByTestId("status-pill-menu");
      expect(
        within(menu)
          .getAllByRole("menuitem")
          .map((item) => item.textContent),
      ).toEqual(["Todo", "In Progress", "Done"]);
    },
  );
});

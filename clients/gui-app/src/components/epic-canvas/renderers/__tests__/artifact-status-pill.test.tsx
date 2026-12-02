import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { StoryTile } from "@/components/epic-canvas/renderers/story-tile";
import { TicketTile } from "@/components/epic-canvas/renderers/ticket-tile";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { createArtifactInDocForTests } from "@/stores/epics/open-epic/__tests__/projection-helpers-test-shims";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

// The tiles' body and version history need a live room and a host; the subject
// here is the status pill above them, which reads the Epic's own records.
vi.mock("@/components/epic-canvas/renderers/collab-tile-body", () => ({
  CollabTileBody: () => null,
}));
vi.mock("@/components/epic-canvas/renderers/artifact-version-history", () => ({
  ArtifactVersionHistoryEntryPoint: () => null,
}));

const EPIC_ID = "epic-status-pill";
const HOST_ID = "host-1";

let session: OpenedStoreForTest | null = null;

afterEach(() => {
  cleanup();
  session?.store.getState().dispose();
  session = null;
  __getOpenEpicRegistryForTests().disposeAll();
});

/** A live session holding one cancelled artifact of `type`, and its id. */
async function sessionWithCancelled(
  type: "ticket" | "story",
): Promise<{ handle: OpenedStoreForTest; artifactId: string }> {
  const handle = newEmptyEpicSession(EPIC_ID, HOST_ID);
  session = handle;
  const artifactId = createArtifactInDocForTests(handle.doc, type, null);
  const artifacts = handle.doc.getMap("epic").get("artifacts");
  if (!(artifacts instanceof Y.Map)) throw new Error("artifact map missing");
  const entry: unknown = artifacts.get(artifactId);
  if (!(entry instanceof Y.Map)) throw new Error("artifact missing");
  entry.set("status", 3);
  await handle.flush();
  return { handle, artifactId };
}

describe("the status pill of a cancelled artifact", () => {
  it.each([
    { Tile: TicketTile, type: "ticket" as const },
    { Tile: StoryTile, type: "story" as const },
  ])(
    "says Cancelled on a $type tile, whose menu offers exactly Todo, In Progress and Done",
    async ({ Tile, type }) => {
      const user = userEvent.setup();
      const { handle, artifactId } = await sessionWithCancelled(type);
      render(
        <EpicSessionContext.Provider value={handle}>
          <Tile
            node={{
              id: artifactId,
              instanceId: "instance-1",
              name: "Artifact",
              hostId: HOST_ID,
              type,
            }}
            viewTabId="view-1"
            tileId="pane-1"
            isActive
          />
        </EpicSessionContext.Provider>,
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

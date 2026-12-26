import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CanvasArtifactEditor } from "../canvas-artifact-editor";
import type { CanvasRemoteCursor } from "../canvas-layout-store";
import {
  ARTIFACT_ID,
  storeFromFixture,
  type FixtureCanvasStore,
} from "./canvas-fixtures";

const READER = { name: "Ada", color: "#112233" };
const SOMEBODY = { name: "Grace", color: "#aabbcc" };

function mountEditor(): FixtureCanvasStore {
  const store = storeFromFixture({
    pages: [{ id: "page-1", name: "Flow" }],
    boards: {},
    notes: {},
    order: [],
  });
  render(
    <TooltipProvider>
      <CanvasArtifactEditor
        artifactId={ARTIFACT_ID}
        store={store}
        user={READER}
        sourceForBoard={() => null}
        boardFiles={null}
        frameEvents={null}
        liveSlotBudget={0}
        boardByteLengths={null}
      />
    </TooltipProvider>,
  );
  return store;
}

/** A pointer on the shown page for each of `users`, from a view of its own. */
function point(
  store: FixtureCanvasStore,
  x: number,
  users: readonly CanvasRemoteCursor["user"][],
): void {
  act(() =>
    store.peer.last.cursors(
      users.map((user) => ({ page: "page-1", x, y: 20, user })),
    ),
  );
}

afterEach(cleanup);

describe("<CanvasArtifactEditor /> other pointers", () => {
  it("draws somebody else's, and not the reader's own from another window, also as it moves", () => {
    const store = mountEditor();

    point(store, 10, [READER, SOMEBODY]);
    expect(screen.getByText(SOMEBODY.name)).toBeTruthy();
    expect(screen.queryByText(READER.name)).toBeNull();

    point(store, 200, [READER, SOMEBODY]);
    expect(screen.queryByText(READER.name)).toBeNull();
  });

  // A pointer says whose it is by name and colour alone, so it takes both.
  it.each([
    { shares: "name", user: { name: READER.name, color: SOMEBODY.color } },
    { shares: "colour", user: { name: SOMEBODY.name, color: READER.color } },
  ])("draws that of somebody with only the reader's $shares", ({ user }) => {
    const store = mountEditor();

    point(store, 10, [user]);

    expect(screen.getByText(user.name)).toBeTruthy();
  });
});

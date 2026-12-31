import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CanvasRemoteCursor } from "../canvas-layout-store";
import { editor, emptyCanvas, READER } from "./canvas-editor-test-support";
import type { FixtureCanvasStore } from "./canvas-fixtures";

const SOMEBODY = { name: "Grace", color: "#aabbcc" };

function mountEditor(): FixtureCanvasStore {
  const store = emptyCanvas();
  render(editor(store));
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
    // Somebody's is where x 200 lands on a canvas as it opens: the frame was
    // taken, so the reader's own is not absent for want of a new drawing.
    expect(
      screen.getByText(SOMEBODY.name).parentElement?.style.transform,
    ).toContain("translate(180px, 162px)");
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

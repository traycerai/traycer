import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useSilenceTileFind } from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { openActiveTileFind } from "@/lib/commands/tile-find";
import { TILE_KIND_BLANK } from "@/stores/epics/canvas/tile-kinds";
import type { BlankTileRef } from "@/stores/epics/canvas/types";
import { useTileFindStore } from "@/stores/tile-find";

function makeBlankNode(instanceId: string): BlankTileRef {
  return {
    id: `${instanceId}-content`,
    instanceId,
    type: TILE_KIND_BLANK,
    name: "New tab",
    hostId: "host-1",
  };
}

/** Tile content with nothing to search while `silent`, as a canvas overview has. */
function SilencingContent(props: { readonly silent: boolean }): ReactNode {
  useSilenceTileFind(props.silent);
  return null;
}

function silencingTile(silent: boolean): ReactNode {
  return (
    <TileFindScope
      node={makeBlankNode("silencing-tile")}
      viewTabId="view-1"
      tileId="pane-1"
      epicId="epic-1"
      isActive
    >
      <SilencingContent silent={silent} />
    </TileFindScope>
  );
}

function pressFind(): void {
  act(() => {
    openActiveTileFind();
  });
}

function appBar(): HTMLInputElement | null {
  return screen.queryByRole<HTMLInputElement>("textbox", {
    name: "Find in tile",
  });
}

function typeInBar(words: string): void {
  fireEvent.change(screen.getByRole("textbox", { name: "Find in tile" }), {
    target: { value: words },
  });
}

describe("<TileFindScope />", () => {
  afterEach(() => {
    cleanup();
    useTileFindStore.getState().resetForTests();
  });

  it("excludes a hidden pane's active tile from find ownership, and transfers ownership when its pane becomes visible", () => {
    // The visible epic tab's active tile registers first.
    render(
      <PaneVisibilityContext.Provider value>
        <TileFindScope
          node={makeBlankNode("visible-tile")}
          viewTabId="view-visible"
          tileId="pane-visible"
          epicId="epic-1"
          isActive
        >
          <div />
        </TileFindScope>
      </PaneVisibilityContext.Provider>,
    );

    // A previously selected epic tab stays mounted (keep-alive) with its pane
    // hidden. It re-registers its active tile after the visible tab, so its
    // `registeredAt` outranks the visible tile's - the bug's exact trigger.
    const hidden = render(
      <PaneVisibilityContext.Provider value={false}>
        <TileFindScope
          node={makeBlankNode("hidden-tile")}
          viewTabId="view-hidden"
          tileId="pane-hidden"
          epicId="epic-1"
          isActive
        >
          <div />
        </TileFindScope>
      </PaneVisibilityContext.Provider>,
    );

    expect(useTileFindStore.getState().activeOwner?.tileInstanceId).toBe(
      "visible-tile",
    );

    // Switching tabs flips the hidden pane's visibility to true.
    act(() => {
      hidden.rerender(
        <PaneVisibilityContext.Provider value>
          <TileFindScope
            node={makeBlankNode("hidden-tile")}
            viewTabId="view-hidden"
            tileId="pane-hidden"
            epicId="epic-1"
            isActive
          >
            <div />
          </TileFindScope>
        </PaneVisibilityContext.Provider>,
      );
    });

    expect(useTileFindStore.getState().activeOwner?.tileInstanceId).toBe(
      "hidden-tile",
    );
  });

  it("does nothing at Find while the tile's content is silent", () => {
    const view = render(silencingTile(true));
    pressFind();
    expect(appBar()).toBeNull();

    view.rerender(silencingTile(false));
    expect(appBar()).toBeNull();
    pressFind();
    expect(appBar()).not.toBeNull();
  });

  it("closes a bar that is up when the content goes silent, and keeps its words", () => {
    const view = render(silencingTile(false));
    pressFind();
    typeInBar("kept");

    view.rerender(silencingTile(true));
    expect(appBar()).toBeNull();

    view.rerender(silencingTile(false));
    pressFind();
    expect(appBar()?.value).toBe("kept");
  });
});

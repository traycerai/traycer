import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useCallback, useState, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useRegisterTileFindOpener } from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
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

/** Tile content that can answer Find itself, showing what each ask handed it. */
function AnsweringContent(props: { readonly answers: boolean }): ReactNode {
  const [asks, setAsks] = useState<ReadonlyArray<string>>([]);
  const open = useCallback(
    (typedWords: string) => setAsks((before) => [...before, typedWords]),
    [],
  );
  useRegisterTileFindOpener(props.answers ? open : null);
  return <output aria-label="Asked to find">{JSON.stringify(asks)}</output>;
}

function answeringTile(answers: boolean): ReactNode {
  return (
    <TileFindScope
      node={makeBlankNode("answering-tile")}
      viewTabId="view-1"
      tileId="pane-1"
      epicId="epic-1"
      isActive
    >
      <AnsweringContent answers={answers} />
    </TileFindScope>
  );
}

function pressFind(): void {
  act(() => {
    openActiveTileFind();
  });
}

/** The words handed over at each ask so far, as JSON. */
function asks(): string | null {
  return screen.getByRole("status", { name: "Asked to find" }).textContent;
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

  it("lets the tile's content answer Find in place of the bar, until it stops answering", () => {
    const view = render(answeringTile(true));
    expect(asks()).toBe("[]");

    pressFind();
    expect(asks()).toBe('[""]');
    expect(appBar()).toBeNull();

    view.rerender(answeringTile(false));
    pressFind();
    expect(appBar()).not.toBeNull();
    expect(asks()).toBe('[""]');
  });

  it("hands a bar that is already up, with its words, to content that starts answering Find, only once", () => {
    const view = render(answeringTile(false));
    pressFind();
    typeInBar("typed early");

    view.rerender(answeringTile(true));
    expect(appBar()).toBeNull();
    expect(asks()).toBe('["typed early"]');

    // The words are the content's now, so the bar comes back without them.
    view.rerender(answeringTile(false));
    pressFind();
    expect(appBar()?.value).toBe("");

    // Closed by the reader, it still remembers what was typed.
    typeInBar("kept");
    fireEvent.click(screen.getByRole("button", { name: "Close find" }));
    pressFind();
    expect(appBar()?.value).toBe("kept");
  });
});

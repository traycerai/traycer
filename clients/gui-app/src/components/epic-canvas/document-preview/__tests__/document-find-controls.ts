import { act, fireEvent, screen } from "@testing-library/react";
import { expect, vi } from "vitest";
import { openActiveTileFind } from "@/lib/commands/tile-find";

function findBox(): HTMLInputElement | null {
  return screen.queryByRole<HTMLInputElement>("textbox", {
    name: "Find in tile",
  });
}

/**
 * Watches from now on for the bar saying that the tile cannot be searched,
 * however briefly. The returned function ends the watch and tells.
 */
export function watchForNotAvailable(): () => boolean {
  let shown = false;
  const look = (): void => {
    shown ||= screen.queryByText(/not available/) !== null;
  };
  const observer = new MutationObserver(look);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
  });
  return () => {
    look();
    observer.disconnect();
    return shown;
  };
}

/** Picks `name` in "More actions", where a narrow toolbar keeps its search. */
function chooseFromMoreActions(name: string): void {
  fireEvent.pointerDown(screen.getByRole("button", { name: "More actions" }), {
    button: 0,
  });
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name }));
  expect(screen.queryByRole("menu")).toBeNull();
  // A closing menu takes focus back on a timer of its own.
  act(() => {
    vi.advanceTimersByTime(0);
  });
}

/**
 * Every way a reader asks a document viewer to search opens and closes the
 * app's bar, and the viewer brings no box of its own. The viewer is in a tile,
 * with its document up, and the caller has faked the clock since then.
 */
export function expectSearchControlsToWorkTheAppBar(searchName: string): void {
  const button = screen.getByRole("button", { name: searchName });
  const boxesBefore = screen.getAllByRole("textbox");
  expect(findBox()).toBeNull();

  act(() => {
    openActiveTileFind();
  });
  expect(screen.getAllByRole("textbox")).toEqual([...boxesBefore, findBox()]);
  expect(document.activeElement).toBe(findBox());
  expect(button.getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(button);
  expect(findBox()).toBeNull();
  expect(button.getAttribute("aria-pressed")).toBe("false");

  fireEvent.click(button);
  expect(findBox()).not.toBeNull();
  expect(button.getAttribute("aria-pressed")).toBe("true");

  chooseFromMoreActions(searchName);
  expect(findBox()).toBeNull();

  chooseFromMoreActions(searchName);
  expect(document.activeElement).toBe(findBox());
}

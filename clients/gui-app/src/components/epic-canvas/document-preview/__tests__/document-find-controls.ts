import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect } from "vitest";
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
async function chooseFromMoreActions(name: string): Promise<void> {
  fireEvent.pointerDown(screen.getByRole("button", { name: "More actions" }), {
    button: 0,
  });
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name }));
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  // A closing menu takes focus back on a timer of its own, set before this one.
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
}

/**
 * Every way a reader asks a document viewer to search opens and closes the
 * app's bar, and the viewer brings no box of its own. The viewer is in a tile,
 * with its document up.
 */
export async function expectSearchControlsToWorkTheAppBar(
  searchName: string,
): Promise<void> {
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

  await chooseFromMoreActions(searchName);
  expect(findBox()).toBeNull();

  await chooseFromMoreActions(searchName);
  expect(document.activeElement).toBe(findBox());
}

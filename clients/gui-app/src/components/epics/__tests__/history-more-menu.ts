/** History's "More" menu on a wide window, as a test drives it. */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect } from "vitest";

/** Opens the menu and returns its "Select tasks" item. */
export async function openSelectTasksItem(): Promise<HTMLElement> {
  fireEvent.keyDown(await screen.findByRole("button", { name: "More" }), {
    key: "Enter",
  });
  return screen.findByRole("menuitem", { name: "Select tasks" });
}

/** Enters selection mode, once a listed task can be selected. */
export async function startSelectingTasks(): Promise<void> {
  const item = await openSelectTasksItem();
  await waitFor(() => expect(item.getAttribute("aria-disabled")).toBeNull());
  fireEvent.click(item);
}

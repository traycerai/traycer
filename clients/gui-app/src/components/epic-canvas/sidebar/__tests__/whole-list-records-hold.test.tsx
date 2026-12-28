import {
  holdRecords,
  holdStatus,
  serveWholeListTask,
  openRowMenu,
  ARTIFACT_ID,
  queuedWrites,
  expectQueued,
  expectOneQueuedDelete,
} from "./whole-list-records-hold-test-support";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

function menuEntry(action: "rename" | "delete"): HTMLElement {
  return screen.getByTestId(`epic-sidebar-${action}-${ARTIFACT_ID}`);
}

function isDisabled(element: HTMLElement): boolean {
  return (
    element.hasAttribute("disabled") ||
    element.hasAttribute("data-disabled") ||
    element.getAttribute("aria-disabled") === "true"
  );
}

describe.each([
  { stream: "records", hold: holdRecords },
  { stream: "status", hold: holdStatus },
])(
  "a whole-list task's sidebar while its $stream stream reopens",
  ({ hold }) => {
    it("keeps an open row menu with Rename and Delete offered", async () => {
      const task = await serveWholeListTask();
      openRowMenu();
      await screen.findByTestId(`epic-sidebar-rename-${ARTIFACT_ID}`);
      const rename = menuEntry("rename");
      const remove = menuEntry("delete");

      await hold(task);

      expect(menuEntry("rename")).toBe(rename);
      expect(menuEntry("delete")).toBe(remove);
      expect(isDisabled(rename)).toBe(false);
      expect(isDisabled(remove)).toBe(false);
    });

    it("keeps an open Delete dialog and confirms after membership recovers", async () => {
      const task = await serveWholeListTask();
      openRowMenu();
      fireEvent.click(
        await screen.findByTestId(`epic-sidebar-delete-${ARTIFACT_ID}`),
      );
      const dialog = await screen.findByRole("dialog");

      const recover = await hold(task);

      expect(screen.getByRole("dialog")).toBe(dialog);
      const confirm = within(dialog).getByRole<HTMLButtonElement>("button", {
        name: "Delete",
      });
      expect(confirm.disabled).toBe(true);
      fireEvent.click(confirm);
      expect(queuedWrites()).toBe("[]");

      await recover();
      await waitFor(() => expect(confirm.disabled).toBe(false));
      fireEvent.click(confirm);

      await expectOneQueuedDelete();
    });

    it("keeps a Rename draft editable and queues it when committed", async () => {
      const task = await serveWholeListTask();
      openRowMenu();
      fireEvent.click(
        await screen.findByTestId(`epic-sidebar-rename-${ARTIFACT_ID}`),
      );
      const draft = await screen.findByTestId<HTMLInputElement>(
        `epic-sidebar-rename-input-${ARTIFACT_ID}`,
      );
      fireEvent.change(draft, { target: { value: "Draft before the hold" } });

      await hold(task);

      expect(
        screen.getByTestId(`epic-sidebar-rename-input-${ARTIFACT_ID}`),
      ).toBe(draft);
      expect(draft.value).toBe("Draft before the hold");
      expect(draft.readOnly).toBe(false);
      fireEvent.change(draft, { target: { value: "Renamed while held" } });
      expect(draft.value).toBe("Renamed while held");
      expect(queuedWrites()).toBe("[]");

      fireEvent.keyDown(draft, { key: "Enter" });

      await expectQueued("Renamed while held");
    });
  },
);

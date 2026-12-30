import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  putChange,
  roleChangeKey,
} from "@/lib/chat-role-change/role-change-store";
import {
  FIRST_MIGRATED_AT,
  HOST_ID,
  bot,
  openTask,
  showLesson,
  taskWithChats,
} from "./migration-large-task-rig";

describe("large migration task search", () => {
  it("shows 50 matches, then 50, then the last 20 in a 120 chat search", async () => {
    const chats = Array.from({ length: 120 }, (_, index) => ({
      ...bot(index),
      createdAt: 1,
    }));
    const task = await openTask(taskWithChats(chats));
    await showLesson(task, FIRST_MIGRATED_AT + 64);
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a chat" }), {
      target: { value: "search bot" },
    });

    expect(
      screen.getAllByRole("button", { name: "Show 50 more" }),
    ).toHaveLength(1);
    expect(
      screen.getAllByRole("button", { name: /^search bot / }),
    ).toHaveLength(100);
    fireEvent.click(screen.getAllByRole("button", { name: "Show 50 more" })[0]);
    expect(
      screen.getAllByRole("button", { name: "Show 20 more" }),
    ).toHaveLength(1);
    fireEvent.click(screen.getAllByRole("button", { name: "Show 20 more" })[0]);
    expect(screen.queryByRole("button", { name: /^Show .* more$/ })).toBeNull();
    expect(
      ["Before", "Now"].map((side) =>
        screen.getAllByRole("group", { name: side }).reduce(
          (count, group) =>
            count +
            within(group).queryAllByRole("button", {
              name: /^search bot /,
            }).length,
          0,
        ),
      ),
    ).toEqual([120, 120]);
  });

  it("keeps the hundredth refused match and counts the last 19 after one more press", async () => {
    const chats = Array.from({ length: 120 }, (_, index) => ({
      ...bot(index),
      createdAt: 1,
    }));
    const task = await openTask(taskWithChats(chats));
    await showLesson(task, FIRST_MIGRATED_AT + 64);
    const search = screen.getByRole("searchbox", { name: "Find a chat" });
    fireEvent.change(search, { target: { value: "search bot" } });
    putChange(roleChangeKey("lesson-viewer", task.epicId, "search bot 99"), {
      kind: "refused",
      refusal: { hostId: HOST_ID, reason: "busy", connections: [] },
      place: null,
      stoodAtPress: null,
      stood: null,
      isListLate: false,
    });
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: /^search bot / }),
      ).toHaveLength(102),
    );
    expect(
      screen.getAllByRole("button", { name: "Show 50 more" }),
    ).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Show 50 more" }));
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: /^search bot / }),
      ).toHaveLength(202),
    );
    expect(screen.getByRole("button", { name: "Show 19 more" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show 19 more" }));
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: /^search bot / }),
      ).toHaveLength(240),
    );
    expect(screen.queryByRole("button", { name: /^Show .* more$/ })).toBeNull();
  });
});

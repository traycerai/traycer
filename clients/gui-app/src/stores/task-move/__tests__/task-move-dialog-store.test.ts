import { afterEach, expect, it } from "vitest";
import { INITIAL_MOVE_CHOICES } from "@/lib/task-move/task-move-facts";
import {
  acceptDraftKey,
  useTaskMoveDialogStore,
} from "../task-move-dialog-store";

afterEach(() => useTaskMoveDialogStore.getState().reset());

it.each(["decline", "start"])(
  "protects a newer request for the same task from a late %s",
  (action) => {
    const old = { taskId: "example", taskTitle: "Task", moveId: "first" };
    const next = { ...old, moveId: "next" };
    const store = useTaskMoveDialogStore.getState();
    store.openAccept(old);
    store.setDraftChoices(acceptDraftKey(old), {
      ...INITIAL_MOVE_CHOICES,
      targetHostId: "old",
    });
    store.openAccept(next);
    expect(
      useTaskMoveDialogStore.getState().draftsByKey.has(acceptDraftKey(next)),
    ).toBe(false);
    const draftKey = acceptDraftKey(next);
    store.setDraftChoices(draftKey, {
      ...INITIAL_MOVE_CHOICES,
      targetHostId: "new",
    });
    if (action === "start") {
      store.suspendForConnectors({
        kind: "accept",
        target: next,
        draftKey,
        returnPathname: "/",
      });
      store.showStarted({ ...old, teamName: "Personal", viewerId: "user-me" });
      store.resumeFromConnectors();
    } else store.closeAccept(old);
    const state = useTaskMoveDialogStore.getState();
    expect(state.acceptTarget).toBe(next);
    expect(state.draftsByKey.get(draftKey)?.targetHostId).toBe("new");
    expect(state.draftsByKey.has(acceptDraftKey(old))).toBe(false);
    store.closeAccept(next);
    expect(useTaskMoveDialogStore.getState().draftsByKey.size).toBe(0);
  },
);

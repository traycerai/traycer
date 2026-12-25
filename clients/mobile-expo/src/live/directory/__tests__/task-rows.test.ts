import { describe, expect, it } from "vitest";
import { editedRow, taskRowOf, type TaskRow } from "../task-rows";
import { listTask } from "./support";

function row(over: Parameters<typeof listTask>[2]): TaskRow {
  const made = taskRowOf(listTask("a", 5, over), "host");
  if (made === null) throw new Error("The task has a row.");
  return made;
}

describe("taskRowOf", () => {
  it("names the computer only for a task that one keeps", () => {
    expect(row({ home: "local" }).row.localHostId).toBe("host");
    expect(row({}).row.localHostId ?? null).toBeNull();
  });

  it("tells an answer that did not say from an empty one", () => {
    const silent = row({ pinned: undefined, chatHostIds: undefined });
    expect(silent).toMatchObject({ pinned: null, chatHostIds: null });
    expect(row({ chatHostIds: [] }).chatHostIds).toEqual([]);
  });
});

describe("editedRow", () => {
  it("is the same row without an edit", () => {
    const held = row({});
    expect(editedRow(held, undefined)).toBe(held);
  });

  it("changes what the edit names and leaves the rest", () => {
    const held = row({ pinned: true });
    const edited = editedRow(held, { title: "New" });
    expect(edited.row.title).toBe("New");
    expect(edited.row.kind).toBe(held.row.kind);
    expect(edited.pinned).toBe(true);
    expect(editedRow(held, { pinned: false }).pinned).toBe(false);
  });
});

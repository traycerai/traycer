import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { beginTaskEdit, taskEditsSince, watchTaskEdits } from "../task-edits";
import { fakeComputer } from "./support";

beforeEach(() => vi.useFakeTimers({ now: 1_000 }));
afterEach(() => vi.useRealTimers());

function edits() {
  const { remote } = fakeComputer();
  const shown = vi.fn();
  const accepted = vi.fn();
  const stop = watchTaskEdits(remote, shown, accepted);
  const since = (at: number) => Object.fromEntries(taskEditsSince(remote, at));
  return { remote, shown, accepted, stop, since };
}

describe("task edits", () => {
  it("shows a write at once and takes it back when refused", () => {
    const { remote, shown, accepted, since } = edits();
    const edit = beginTaskEdit(remote, "a", { title: "New" });
    expect(since(Date.now())).toEqual({ a: { title: "New" } });
    expect(shown).toHaveBeenCalledTimes(1);

    edit.refuse();
    expect(since(Date.now())).toEqual({});
    expect(shown).toHaveBeenCalledTimes(2);
    expect(accepted).not.toHaveBeenCalled();
  });

  it("holds an accepted write until a newer read", () => {
    const { remote, accepted, since } = edits();
    beginTaskEdit(remote, "a", { title: "New" }).accept();
    expect(accepted).toHaveBeenCalledTimes(1);
    expect(since(999)).toEqual({ a: { title: "New" } });
    expect(since(1_001)).toEqual({});
  });

  it("keeps a delete whatever is read later", () => {
    const { remote, since } = edits();
    beginTaskEdit(remote, "a", { deleted: true }).accept();
    expect(since(9_000)).toEqual({ a: { deleted: true } });
  });

  it("joins the writes of one task", () => {
    const { remote, since } = edits();
    beginTaskEdit(remote, "a", { title: "First", pinned: true });
    beginTaskEdit(remote, "a", { title: "Second" });
    expect(since(0)).toEqual({ a: { title: "Second", pinned: true } });
  });

  it("does not refuse a write already accepted", () => {
    const { remote, since } = edits();
    const edit = beginTaskEdit(remote, "a", { pinned: true });
    edit.accept();
    edit.refuse();
    expect(since(0)).toEqual({ a: { pinned: true } });
  });

  it("stops telling a watcher that left", () => {
    const { remote, shown, stop } = edits();
    stop();
    beginTaskEdit(remote, "a", { pinned: true });
    expect(shown).not.toHaveBeenCalled();
  });
});

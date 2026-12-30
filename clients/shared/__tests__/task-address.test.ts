import { describe, expect, it } from "vitest";
import {
  readTaskAddress,
  taskAddressPath,
  updateTaskAddress,
} from "../task-address";

describe("task address", () => {
  it("reads back the ids it wrote, including ones that need encoding", () => {
    expect(readTaskAddress(taskAddressPath("epic-1", "tab-1"))).toEqual({
      epicId: "epic-1",
      tabId: "tab-1",
    });
    const path = taskAddressPath("a/b c", "d?e#f%");
    expect(path).toBe("/task/a%2Fb%20c/d%3Fe%23f%25");
    expect(readTaskAddress(path)).toEqual({
      epicId: "a/b c",
      tabId: "d?e#f%",
    });
  });

  it("answers no tab id for the bare form", () => {
    expect(taskAddressPath("epic-1", null)).toBe("/task/epic-1");
    expect(readTaskAddress("/task/epic-1")).toEqual({
      epicId: "epic-1",
      tabId: null,
    });
  });

  it("reads the old form and allows a trailing slash", () => {
    const address = { epicId: "epic-1", tabId: "tab-1" };
    expect(readTaskAddress("/epics/epic-1/tab-1")).toEqual(address);
    expect(readTaskAddress("/epics/epic-1/tab-1/")).toEqual(address);
    expect(readTaskAddress("/task/epic-1/tab-1/")).toEqual(address);
  });

  it.each(["/epics", "/epics/", "/epics/epic-1", "/task", "/task/%E0%A4%A"])(
    "does not read %s as a task",
    (pathname) => {
      expect(readTaskAddress(pathname)).toBeNull();
    },
  );

  it.each([
    ["/epics/e%201/t%2F1", "/task/e%201/t%2F1"],
    ["/epics/e1/t1/?focusArtifactId=a#h", "/task/e1/t1?focusArtifactId=a#h"],
    ["/epics/e1/t1#h", "/task/e1/t1#h"],
    ["/epics", "/epics"],
    ["/epics?campaign=keep", "/epics?campaign=keep"],
    ["/task/e1/t1?x=1", "/task/e1/t1?x=1"],
    ["/draft/d1", "/draft/d1"],
  ])("updates the saved address %s to %s", (saved, updated) => {
    expect(updateTaskAddress(saved)).toBe(updated);
  });
});

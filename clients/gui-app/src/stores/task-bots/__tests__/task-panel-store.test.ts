/**
 * The task panel store's views.
 */
import { describe, expect, it } from "vitest";
import { drawerPanelForTaskPanelView } from "../task-panel-store";

describe("the panel the phone's drawer shows for a requested view", () => {
  it.each([
    ["bots", "bots"],
    ["agents", "chats"],
    ["threads", "threads"],
    ["skills", "skills"],
    ["artifacts", "artifacts"],
    ["changes", "git-diff"],
    ["open", "terminals"],
    ["files", "file-tree"],
    ["comments", "comments"],
    ["sharing", "sharing"],
  ] as const)("takes %s to the %s panel", (view, panelId) => {
    expect(drawerPanelForTaskPanelView(view)).toBe(panelId);
  });
});

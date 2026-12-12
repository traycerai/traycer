import { beforeEach, describe, expect, it } from "vitest";
import { useChatTreeViewStore } from "@/stores/epics/chat-tree-view-store";

const TAB = "tab-1";
const store = () => useChatTreeViewStore.getState();
function chatTreeViewOf(tabId: string) {
  return store().viewByTabId[tabId] ?? { pick: null, working: false };
}

beforeEach(() => {
  useChatTreeViewStore.setState({ viewByTabId: {} });
});

describe("the Workers tree's view", () => {
  it("starts with no pick and Working off", () => {
    expect(chatTreeViewOf(TAB)).toEqual({ pick: null, working: false });
  });

  it("keeps a pick with the bot that was in front when it was made", () => {
    store().pickBot(TAB, { bot: "bot-b", anchor: "bot-a" });
    expect(chatTreeViewOf(TAB).pick).toEqual({ bot: "bot-b", anchor: "bot-a" });
  });

  it("keeps All bots as a pick, with its anchor", () => {
    store().pickBot(TAB, { bot: null, anchor: null });
    expect(chatTreeViewOf(TAB).pick).toEqual({ bot: null, anchor: null });
  });

  it("replaces the pick as a whole", () => {
    store().pickBot(TAB, { bot: "bot-a", anchor: null });
    store().pickBot(TAB, { bot: "bot-b", anchor: "bot-b" });
    expect(chatTreeViewOf(TAB).pick).toEqual({ bot: "bot-b", anchor: "bot-b" });
  });

  it("switches Working, and a pick leaves it as it was", () => {
    store().setWorking(TAB, true);
    store().pickBot(TAB, { bot: "bot-a", anchor: null });
    expect(chatTreeViewOf(TAB).working).toBe(true);
    store().setWorking(TAB, false);
    expect(chatTreeViewOf(TAB).working).toBe(false);
    expect(chatTreeViewOf(TAB).pick?.bot).toBe("bot-a");
  });

  it("keeps each tab's view apart", () => {
    store().pickBot(TAB, { bot: "bot-a", anchor: null });
    store().setWorking("tab-2", true);
    expect(chatTreeViewOf(TAB)).toEqual({
      pick: { bot: "bot-a", anchor: null },
      working: false,
    });
    expect(chatTreeViewOf("tab-2")).toEqual({ pick: null, working: true });
  });

  it("keeps the same state object when Working does not change", () => {
    store().setWorking(TAB, true);
    const before = useChatTreeViewStore.getState();
    store().setWorking(TAB, true);
    expect(useChatTreeViewStore.getState()).toBe(before);
  });
});

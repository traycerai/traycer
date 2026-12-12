import { beforeEach, describe, expect, it } from "vitest";
import { useChatTreeViewStore } from "@/stores/epics/chat-tree-view-store";

const TAB = "tab-1";
const store = () => useChatTreeViewStore.getState();
function view(tabId: string) {
  return store().viewByTabId[tabId] ?? { pick: null, working: false };
}

beforeEach(() => {
  useChatTreeViewStore.setState({ viewByTabId: {} });
});

describe("the Workers tree's view", () => {
  it("starts following: no pick, Working off", () => {
    expect(view(TAB)).toEqual({ pick: null, working: false });
  });

  it("keeps the bot the person picked", () => {
    store().pickBot(TAB, "bot-b");
    expect(view(TAB).pick).toEqual({ bot: "bot-b" });
  });

  it("keeps All bots as a pick, which is not following", () => {
    store().pickBot(TAB, null);
    expect(view(TAB).pick).toEqual({ bot: null });
  });

  it("replaces the pick as a whole", () => {
    store().pickBot(TAB, "bot-a");
    store().pickBot(TAB, "bot-b");
    expect(view(TAB).pick).toEqual({ bot: "bot-b" });
  });

  it("switches Working, and a pick leaves it as it was", () => {
    store().setWorking(TAB, true);
    store().pickBot(TAB, "bot-a");
    expect(view(TAB).working).toBe(true);
    store().setWorking(TAB, false);
    expect(view(TAB).working).toBe(false);
    expect(view(TAB).pick).toEqual({ bot: "bot-a" });
  });

  it("keeps each tab's view apart", () => {
    store().pickBot(TAB, "bot-a");
    store().setWorking("tab-2", true);
    expect(view(TAB)).toEqual({ pick: { bot: "bot-a" }, working: false });
    expect(view("tab-2")).toEqual({ pick: null, working: true });
  });

  it("keeps the same state object when Working does not change", () => {
    store().setWorking(TAB, true);
    const before = useChatTreeViewStore.getState();
    store().setWorking(TAB, true);
    expect(useChatTreeViewStore.getState()).toBe(before);
  });
});

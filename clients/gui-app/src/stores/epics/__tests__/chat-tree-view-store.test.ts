import { beforeEach, describe, expect, it } from "vitest";
import {
  chatTreeViewBot,
  useChatTreeViewStore,
} from "@/stores/epics/chat-tree-view-store";

const TAB = "tab-1";

function view() {
  return useChatTreeViewStore.getState().viewByTabId[TAB];
}
function shown(): string | null {
  return chatTreeViewBot(view());
}
const store = () => useChatTreeViewStore.getState();

beforeEach(() => {
  useChatTreeViewStore.setState({ viewByTabId: {} });
});

describe("the Workers tree's view", () => {
  it("follows the bot whose chat comes to the front", () => {
    store().noteFrontBot(TAB, "bot-a");
    expect(shown()).toBe("bot-a");
    store().noteFrontBot(TAB, "bot-b");
    expect(shown()).toBe("bot-b");
  });

  it("keeps each tab's view apart", () => {
    store().noteFrontBot(TAB, "bot-a");
    store().noteFrontBot("tab-2", "bot-b");
    expect(shown()).toBe("bot-a");
    expect(
      chatTreeViewBot(useChatTreeViewStore.getState().viewByTabId["tab-2"]),
    ).toBe("bot-b");
  });

  it("holds a picked bot while the bot it was picked from stays in front", () => {
    store().noteFrontBot(TAB, "bot-a");
    store().pickBot(TAB, "bot-b");
    expect(shown()).toBe("bot-b");
    store().noteFrontBot(TAB, "bot-a");
    expect(shown()).toBe("bot-b");
  });

  it("holds a pick when no chat of any bot comes to the front", () => {
    store().pickBot(TAB, "bot-b");
    expect(shown()).toBe("bot-b");
    expect(view().followed).toBeNull();
  });

  it("gives way when a chat of a different bot comes to the front", () => {
    store().noteFrontBot(TAB, "bot-a");
    store().pickBot(TAB, "bot-b");
    store().noteFrontBot(TAB, "bot-c");
    expect(view().pick).toBeNull();
    expect(shown()).toBe("bot-c");
  });

  it("holds All bots the same way", () => {
    store().noteFrontBot(TAB, "bot-a");
    store().pickBot(TAB, null);
    expect(shown()).toBeNull();
    store().noteFrontBot(TAB, "bot-a");
    expect(shown()).toBeNull();
    store().noteFrontBot(TAB, "bot-b");
    expect(shown()).toBe("bot-b");
  });

  it("switches Working per tab", () => {
    store().setWorking(TAB, true);
    expect(view().working).toBe(true);
    store().setWorking(TAB, false);
    expect(view().working).toBe(false);
  });

  it("starts from the bot in front on mount, and drops a pick made while the panel was closed", () => {
    store().noteFrontBot(TAB, "bot-a");
    store().pickBot(TAB, null);
    store().followFront(TAB, "bot-b");
    expect(view().pick).toBeNull();
    expect(shown()).toBe("bot-b");
  });

  it("keeps the followed bot, and drops the pick, when nothing is in front on mount", () => {
    store().noteFrontBot(TAB, "bot-a");
    store().pickBot(TAB, "bot-b");
    store().followFront(TAB, null);
    expect(view().followed).toBe("bot-a");
    expect(view().pick).toBeNull();
    expect(shown()).toBe("bot-a");
  });

  it("keeps Working through a mount", () => {
    store().setWorking(TAB, true);
    store().followFront(TAB, "bot-a");
    expect(view().working).toBe(true);
  });

  it("keeps the same state object when nothing changes", () => {
    store().noteFrontBot(TAB, "bot-a");
    store().setWorking(TAB, true);
    const before = useChatTreeViewStore.getState();
    store().noteFrontBot(TAB, "bot-a");
    store().setWorking(TAB, true);
    expect(useChatTreeViewStore.getState()).toBe(before);
  });
});

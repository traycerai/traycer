import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closeTabUnpinningLast,
  isPinnedTab,
  registerPinnedTabCloser,
} from "@/components/layout/dialogs/pinned-tab-close";
import { requestTabClose } from "@/components/layout/tabs/use-tab-close-command";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  registerTabCloseLockPredicate,
  resetTabStructuralLockForTesting,
} from "@/stores/tabs/tab-structural-lock";
import type { HeaderTab } from "@/stores/tabs/types";

function epicTab(epicId: string, id: string, name: string): HeaderTab {
  return {
    kind: "epic",
    id,
    epicId,
    hostId: null,
    name,
    route: `/epics/${epicId}/${id}`,
    icon: null,
    canClose: true,
    canDuplicate: true,
    canOpenInNewWindow: true,
    appearance: null,
  };
}

function open(epicId: string, name: string): HeaderTab {
  const id = useEpicCanvasStore.getState().openEpicTab(epicId, name);
  useTabsStore.getState().ensurePresent({ kind: "epic", id });
  return epicTab(epicId, id, name);
}

describe("pinned tab close registry", () => {
  beforeEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
  });

  afterEach(() => {
    resetTabStructuralLockForTesting();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
  });

  it("reports no pin without a closer and ignores non-epic tabs", () => {
    const task = open("task", "Task");
    expect(isPinnedTab(task)).toBe(false);
    const draft: HeaderTab = {
      kind: "draft",
      id: "draft-1",
      route: "/draft/draft-1",
      name: "Start Page",
      icon: null,
      canDuplicate: false,
      canOpenInNewWindow: false,
      appearance: null,
    };
    const uninstall = registerPinnedTabCloser({
      isPinned: () => true,
      unpin: vi.fn(),
    });
    expect(isPinnedTab(draft)).toBe(false);
    uninstall();
  });

  it("reads the registered pin and uninstall only removes its own closer", () => {
    const task = open("task", "Task");
    const first = registerPinnedTabCloser({
      isPinned: () => true,
      unpin: vi.fn(),
    });
    const second = registerPinnedTabCloser({
      isPinned: () => true,
      unpin: vi.fn(),
    });
    first();
    expect(isPinnedTab(task)).toBe(true);
    second();
    expect(isPinnedTab(task)).toBe(false);
  });

  it("unpins after the real close of the last tab, with its name", () => {
    const tab = open("task", "Named task");
    const unpin = vi.fn();
    const uninstall = registerPinnedTabCloser({ isPinned: () => true, unpin });

    closeTabUnpinningLast(tab, requestTabClose);

    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(tab.id);
    expect(unpin).toHaveBeenCalledExactlyOnceWith("task", "Named task");
    uninstall();
  });

  it("keeps the pin when another tab of the task remains open", () => {
    const first = open("task", "Task");
    open("task", "Task duplicate");
    const unpin = vi.fn();
    const uninstall = registerPinnedTabCloser({ isPinned: () => true, unpin });

    closeTabUnpinningLast(first, requestTabClose);

    expect(unpin).not.toHaveBeenCalled();
    uninstall();
  });

  it("does not unpin an unpinned task", () => {
    const tab = open("task", "Task");
    const unpin = vi.fn();
    const uninstall = registerPinnedTabCloser({ isPinned: () => false, unpin });

    closeTabUnpinningLast(tab, requestTabClose);

    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(tab.id);
    expect(unpin).not.toHaveBeenCalled();
    uninstall();
  });

  it("does not unpin when a close lock refuses to remove the tab", () => {
    const tab = open("task", "Task");
    const unpin = vi.fn();
    const uninstall = registerPinnedTabCloser({ isPinned: () => true, unpin });
    registerTabCloseLockPredicate((ref) => ref.id === tab.id);

    closeTabUnpinningLast(tab, requestTabClose);

    expect(useEpicCanvasStore.getState().openTabOrder).toContain(tab.id);
    expect(unpin).not.toHaveBeenCalled();
    uninstall();
  });
});

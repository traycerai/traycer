import {
  pendingTask,
  returningChat,
  establishingSlot,
  showTask,
} from "./opening-chat-record-box-support";
import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { answers } from "@/components/chat/composer/__tests__/chat-tile-startup-handoff-test-support";

describe("a new task's opening box", () => {
  async function sentDraft() {
    const { showSentDraft, markSentDraftDelivered } =
      await import("@/stores/epics/initial-chat-handoff-store");
    const fixture =
      await import("@/stores/home/__tests__/sending-draft-fixture");
    const { useEpicCanvasStore } = await import("@/stores/epics/canvas/store");
    const { useTabsStore } = await import("@/stores/tabs/store");
    const previous = useEpicCanvasStore.getState();
    const tabs = useTabsStore.getState();
    onTestFinished(() => {
      useEpicCanvasStore.setState(previous, true);
      useTabsStore.setState(tabs, true);
    });
    const epicId = crypto.randomUUID();
    const ids = {
      epicId,
      tabId: previous.openEpicTab(epicId, "Task"),
      chatId: crypto.randomUUID(),
      messageId: crypto.randomUUID(),
      clientActionId: crypto.randomUUID(),
    };
    const content = fixture.textDocument("new bot");
    const hostId = fixture.SENDING_HOST_ID;
    const userId = fixture.SENDING_USER_ID;
    const draftId = crypto.randomUUID();
    showSentDraft({
      ...ids,
      hostId,
      userId,
      draftId,
      content,
      settings: fixture.sendingBeginInput(content).launch.settings,
      worktreeIntent: null,
    });
    markSentDraftDelivered(draftId);
    return { ids, hostId, userId, returning: null };
  }

  it.each([
    "pointer",
    "space",
    "preparing",
    "draft pointer",
    "draft space",
  ] as const)(
    "keeps a %s press on the opening message across a live box takeover",
    async (mode) => {
      answers.showToolbar = true;
      const task = mode.startsWith("draft")
        ? await sentDraft()
        : await pendingTask("", 1, null);
      const environment = await establishingSlot(task.ids, task.hostId);
      const dock = await showTask({ ...task, environment });
      const button = screen.getByRole("button", { name: "Stop" });
      if (mode === "preparing")
        dock.takeover(
          vi.fn(() => null),
          "preparing",
        );
      if (mode.endsWith("space")) fireEvent.keyDown(button, { key: " " });
      else fireEvent.pointerDown(button);
      const other = vi.fn(() => null);
      dock.takeover(other, "ready");
      expect(screen.getByRole("button", { name: "Stop" })).toBe(button);
      expect(button.closest("[inert]")).toBeNull();

      if (mode.endsWith("space")) {
        fireEvent.keyUp(button, { key: " " });
        fireEvent.click(button, { detail: 0 });
      } else {
        fireEvent.pointerUp(button);
        fireEvent.click(button, { detail: 1 });
      }
      const { useInitialChatHandoffStore } =
        await import("@/stores/epics/initial-chat-handoff-store");
      expect(
        useInitialChatHandoffStore
          .getState()
          .openingStops.map(({ stop }) => stop.target.messageId),
      ).toEqual([task.ids.messageId]);
      expect(other).not.toHaveBeenCalled();
    },
  );

  it("allows only Stop when the live box takes over before the role, and nothing after refusal", async () => {
    answers.showToolbar = true;
    const task = await pendingTask("", 1, null);
    const environment = await establishingSlot(task.ids, task.hostId);
    const view = await showTask({ ...task, environment });
    const other = vi.fn(() => null);
    view.takeover(other, "establishing");
    const stop = screen.getByRole("button", { name: "Stop" });
    expect(stop.closest("[inert]")).toBeNull();
    expect(screen.getByRole("textbox").closest("[inert]")).not.toBeNull();
    const dropped = vi.fn();
    stop.addEventListener("drop", dropped);
    fireEvent.drop(stop);
    expect(dropped).not.toHaveBeenCalled();
    fireEvent.click(stop);
    expect(screen.getByRole("button", { name: "Stopping" })).toBe(stop);
    expect(other).not.toHaveBeenCalled();
    view.takeover(other, "failed");
    expect(
      stop.closest("[data-opening-chat-composer]")?.hasAttribute("inert"),
    ).toBe(true);
  });
});

describe("the message box of a chat the person returns to", () => {
  it("takes text before the chat arrives, and keeps it and the caret when it does", async () => {
    answers.showToolbar = true;
    const chat = await returningChat();
    const environment = await establishingSlot(chat.ids, chat.hostId);
    const view = await showTask({ ...chat, environment });
    const editor = await screen.findByRole("textbox");
    expect(answers.submit?.sendDisabled).toBe(true);
    act(() => {
      editor.focus();
    });
    await userEvent.keyboard("half a thought");
    expect(editor.textContent).toBe("half a thought");
    const text = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    act(() => {
      document.getSelection()?.collapse(text.nextNode(), "half".length);
      document.dispatchEvent(new Event("selectionchange"));
    });

    view.takeover(
      vi.fn(() => null),
      "ready",
    );

    expect(screen.getByRole("textbox")).toBe(editor);
    expect(document.activeElement).toBe(editor);
    await userEvent.keyboard("X");
    expect(editor.textContent).toBe("halfX a thought");
  });

  it("joins what it took with text from another browser that came meanwhile", async () => {
    const chat = await returningChat();
    const environment = await establishingSlot(chat.ids, chat.hostId);
    const view = await showTask({ ...chat, environment });
    const editor = await screen.findByRole("textbox");
    act(() => {
      editor.focus();
    });
    await userEvent.keyboard("from here");

    const { useComposerDraftStore } =
      await import("@/stores/composer/composer-draft-store");
    const { textDocument } =
      await import("@/stores/home/__tests__/sending-draft-fixture");
    const drafts = useComposerDraftStore.getState();
    act(() => {
      drafts.replaceDraft(chat.ids, textDocument("from elsewhere"), null);
    });
    expect(editor.textContent).toBe("from here");

    view.takeover(
      vi.fn(() => null),
      "ready",
    );
    await vi.waitFor(() =>
      expect(screen.getByRole("textbox").textContent).toBe(
        "from elsewherefrom here",
      ),
    );
  });
});

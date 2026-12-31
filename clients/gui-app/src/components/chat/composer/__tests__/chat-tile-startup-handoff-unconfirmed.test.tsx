/**
 * Text typed before the chat's host answers, when no answer lets it be sent:
 * stored as the chat's draft when access is refused, the chat moves to a new
 * window, its message box closes or the window goes, and dropped when the
 * account changed. What is typed after the box went is kept for the chat's own
 * box. A confirmed editor stays mounted while its pane is hidden.
 * Setup: `chat-tile-startup-handoff-test-support.tsx`.
 */
import {
  address,
  answers,
  chatDraftKey,
  draftStore,
  keys,
  maySave,
  installChatTileStartupHandoffHooks,
  savedDraft,
  savedText,
  TILE,
  tileUi,
  USER,
} from "./chat-tile-startup-handoff-test-support";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { assert, describe, expect, it, onTestFinished, vi } from "vitest";

installChatTileStartupHandoffHooks();

describe("text typed before the chat's host answers", () => {
  it.each(["pagehide", "close", "agent chat"] as const)(
    "saves once without an editor on %s",
    async (reason) => {
      const user = userEvent.setup({ delay: null });
      const view = render(tileUi(TILE, false, undefined));
      expect(screen.queryByRole("textbox")).toBeNull();
      await user.keyboard("pending words");
      if (reason === "pagehide") window.dispatchEvent(new Event("pagehide"));
      if (reason === "close") keys.dropStartupKeysUnless(null);
      if (reason === "agent chat")
        view.rerender(tileUi(TILE, true, { messageInput: false }));
      expect(savedText()).toContain("pending words");
      expect(savedDraft()?.revision).toBe(1);
      expect(savedDraft()?.resetEpoch).toBe(1);
      window.dispatchEvent(new Event("pagehide"));
      expect(keys.takeStartupKeys(TILE, USER, undefined)).toBeNull();
      expect(savedDraft()?.revision).toBe(1);
      expect(answers.submitDraft).not.toHaveBeenCalled();
    },
  );

  it("becomes the chat's draft before the app is told it may quit", async () => {
    const asks: Array<(request: { requestId: string }) => void> = [];
    const answered = Promise.withResolvers<string>();
    Reflect.set(window, "runnerHost", {
      appLifecycle: {
        setUnsyncedEditsSnapshot: () => Promise.resolve(),
        onQuitRequested: () => ({ dispose: () => undefined }),
        respondToQuitRequest: () => Promise.resolve(),
        onGetFreshUnsyncedSnapshot: (ask: (typeof asks)[number]) => {
          asks.push(ask);
          return { dispose: () => undefined };
        },
        respondFreshUnsyncedSnapshot: () => {
          answered.resolve(savedText());
          return Promise.resolve();
        },
      },
    });
    onTestFinished(() => {
      Reflect.deleteProperty(window, "runnerHost");
    });
    const { QuitInterceptBridge } =
      await import("@/components/layout/bridges/quit-intercept-bridge");
    const user = userEvent.setup({ delay: null });
    render(
      <>
        {tileUi(TILE, false, undefined)}
        <QuitInterceptBridge />
      </>,
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    await user.keyboard("typed before quitting");
    expect(savedDraft()).toBeUndefined();

    act(() => {
      for (const ask of asks) ask({ requestId: "quit-1" });
    });

    expect(await answered.promise).toContain("typed before quitting");
    expect(savedDraft()?.revision).toBe(1);
  });

  it("retries an already mounted editor only after access and the original claim", async () => {
    const { protectOwnedStartupText } =
      await import("@/lib/composer/protect-owned-startup-text");
    maySave.allowed = false;
    const user = userEvent.setup({ delay: null });
    await user.keyboard("abc");
    const view = render(
      tileUi(TILE, true, { accessPending: true, canAct: false }),
    );
    const editor = await screen.findByRole("textbox");
    expect(editor.textContent).toBe("");
    view.rerender(tileUi(TILE, true, undefined));
    expect(editor.textContent).toBe("");
    expect(keys.takeStartupKeys(TILE, USER, "other-host")).toBeNull();
    const install = () =>
      protectOwnedStartupText(
        { tile: TILE, userId: USER, hostId: answers.tabHostId },
        () => maySave.allowed,
      );
    act(() => {
      const remove = install();
      remove();
    });
    maySave.allowed = true;
    expect(keys.takeStartupKeys(TILE, USER, answers.tabHostId)).toBeNull();
    act(() => {
      onTestFinished(install());
    });
    await waitFor(() => expect(editor.textContent).toBe("abc"));
    expect(keys.takeStartupKeys(TILE, USER, answers.tabHostId)).toBeNull();
  });

  it("retains the original draft until a refused navigation save is accepted exactly once", async () => {
    let claimed = false;
    const retry = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    const save = vi.fn(() => retry);
    onTestFinished(
      keys.protectStartupKeys(TILE, {
        hostId: answers.tabHostId,
        userId: USER,
        canSave: () => claimed,
        save,
      }),
    );
    await userEvent.setup({ delay: null }).keyboard("abc");
    const leave = () =>
      keys.mayLeaveStartupTile(
        TILE.viewTabId,
        (id) => id === TILE.tileInstanceId,
      );
    expect(leave()).toBe(false);
    expect(save).not.toHaveBeenCalled();
    expect(keys.hasStartupText(TILE)).toBe(true);
    claimed = true;
    expect(leave()).toBe(false);
    expect(keys.hasStartupText(TILE)).toBe(false);
    expect(leave()).toBe(false);
    expect(leave()).toBe(true);
    expect(save.mock.calls).toEqual([["abc"]]);
    expect(retry).toHaveBeenCalledTimes(2);
  });

  it("requires the interrupted edit to be acknowledged before a later move", async () => {
    const retry = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    const save = vi.fn(() => retry);
    onTestFinished(
      keys.protectStartupKeys(TILE, {
        hostId: answers.tabHostId,
        userId: USER,
        canSave: () => true,
        save,
      }),
    );
    await userEvent.setup({ delay: null }).keyboard("abc");
    keys.dropStartupKeysUnless(null);
    expect(save.mock.calls).toEqual([["abc"]]);
    expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(false);
    expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(true);
    expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(true);
    expect(retry).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("keeps a refused editor delivery pending until main accepts the exact edit", async () => {
    const port = await import("@/lib/persist/landing-sends-port");
    const desktop = vi.spyOn(port, "desktopLandingSends").mockReturnValue(true);
    onTestFinished(() => {
      desktop.mockRestore();
    });
    await userEvent.setup({ delay: null }).keyboard("abc");
    render(tileUi(TILE, true, undefined));
    await waitFor(() => expect(savedText()).toContain("abc"));
    expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(false);
    const current = savedDraft();
    assert(current);
    await act(() =>
      draftStore.useComposerDraftStore.setState({
        drafts: {
          [chatDraftKey(address)]: { ...current, draftEditId: "accepted-edit" },
        },
      }),
    );
    expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(true);
    expect(savedDraft()?.revision).toBe(current.revision);
  });

  it.each(["first and second", "corrected"])(
    "allows a move once main accepts %s in the same interrupted draft",
    async (words) => {
      const port = await import("@/lib/persist/landing-sends-port");
      const desktop = vi
        .spyOn(port, "desktopLandingSends")
        .mockReturnValue(true);
      onTestFinished(() => {
        desktop.mockRestore();
      });
      await userEvent.setup({ delay: null }).keyboard("first");
      keys.dropStartupKeysUnless(null);
      expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(false);
      const store = draftStore.useComposerDraftStore;
      store.getState().setSnapshot(
        address,
        {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: words }],
            },
          ],
        },
        null,
      );
      expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(false);
      const current = savedDraft();
      assert(current);
      store.setState({
        drafts: {
          [chatDraftKey(address)]: { ...current, draftEditId: "accepted-edit" },
        },
      });
      expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(true);
      expect(savedText()).toContain(words);
    },
  );

  it("cannot acknowledge a rejected interruption with a newer draft", async () => {
    const port = await import("@/lib/persist/landing-sends-port");
    const desktop = vi.spyOn(port, "desktopLandingSends").mockReturnValue(true);
    onTestFinished(() => {
      desktop.mockRestore();
    });
    await userEvent.setup({ delay: null }).keyboard("first");
    keys.dropStartupKeysUnless(null);
    expect(savedText()).toContain("first");
    expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(false);
    draftStore.useComposerDraftStore.getState().replaceDraft(
      address,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "another edit" }],
          },
        ],
      },
      null,
    );
    answers.authoredEdits = [];
    expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(false);
    expect(answers.authoredEdits).toEqual([]);
    expect(savedText()).toContain("another edit");
  });

  it("keeps the prefix when a move precedes the desktop claim and saves it only once on retry", async () => {
    maySave.allowed = false;
    const user = userEvent.setup({ delay: null });
    await user.keyboard("first");
    expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(false);
    expect(savedDraft()).toBeUndefined();
    await user.keyboard(" second");
    maySave.allowed = true;
    expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(true);
    expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(true);
    expect(savedText()).toContain("first second");
    expect(savedDraft()?.revision).toBe(1);
  });

  it("does not save an unclaimed draft or pass words to a same-id reopen", async () => {
    maySave.allowed = false;
    await userEvent.setup({ delay: null }).keyboard("private");
    keys.dropStartupKeysUnless(null);
    maySave.allowed = true;
    keys.bindStartupKeysToChat(TILE);
    expect(keys.takeStartupKeys(TILE, USER, undefined)).toBeNull();
    expect(savedDraft()).toBeUndefined();
  });

  it("drops the prefix on account change", async () => {
    await userEvent.setup({ delay: null }).keyboard("private");
    keys.bindStartupKeysToAccount("other");
    window.dispatchEvent(new Event("pagehide"));
    expect(savedDraft()).toBeUndefined();
  });

  it("keeps typing through a read-only copy until the editor arrives", async () => {
    const user = userEvent.setup({ delay: null });
    const view = render(tileUi(TILE, false, undefined));
    await user.keyboard("abc");
    view.rerender(tileUi(TILE, true, { isCopy: true, messageInput: false }));
    expect(screen.queryByRole("textbox")).toBeNull();
    await user.keyboard("def");
    view.rerender(tileUi(TILE, true, undefined));
    expect((await screen.findByRole("textbox")).textContent).toBe("abcdef");
    window.dispatchEvent(new Event("pagehide"));
    expect(savedText()).toContain("abcdef");
    expect(answers.authoredEdits).toEqual([address]);
  });
});

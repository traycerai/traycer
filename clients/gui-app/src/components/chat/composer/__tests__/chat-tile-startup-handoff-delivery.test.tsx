/**
 * Text typed while the window starts, delivered once the chat is writable:
 * admission against other windows' edits, Enter and Command+Enter held
 * through delivery, and drafts present or arriving as the editor is built.
 * Setup: `chat-tile-startup-handoff-test-support.tsx`.
 */
import {
  type PendingInterviewView,
  TILE,
  address,
  answers,
  bindComposerDraftHost,
  chatDraftKey,
  clearSeenKeys,
  composerText,
  draftStore,
  keyEvent,
  restoredPlacementUi,
  savedDraft,
  savedText,
  seen,
  tileUi,
  installChatTileStartupHandoffHooks,
} from "./chat-tile-startup-handoff-test-support";
import { editorOf } from "./composer-editor-dom-support";
import { useLayoutEffect } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  choiceField,
  inputRequest,
  permissionRequest,
  questionInput,
} from "@/stores/chats/__tests__/request-test-support";

installChatTileStartupHandoffHooks();

describe("text typed before the chat's host answers", () => {
  it("admits the pending document as the later ordinary edit after another window edits the same chat", async () => {
    const user = userEvent.setup();
    const view = render(restoredPlacementUi("pending", false, null));
    const editor = await screen.findByRole("textbox");

    await user.click(editor);
    await user.keyboard("local until confirmed");
    expect(editor.textContent).toContain("local until confirmed");
    expect(savedDraft()).toBeUndefined();

    bindComposerDraftHost(address, answers.tabHostId);
    expect(draftStore.collectComposerDirtyWrites()).toEqual([]);
    expect(answers.authoredEdits).toEqual([]);
    act(() => {
      draftStore.useComposerDraftStore.getState().replaceDraft(
        address,
        {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "other window" }],
            },
          ],
        },
        null,
      );
    });
    expect(savedText()).toContain("other window");
    expect(editor.textContent).toContain("local until confirmed");

    view.rerender(restoredPlacementUi("writable", true, null));
    expect(await screen.findByRole("textbox")).toBe(editor);
    expect(savedText()).toContain("local until confirmed");
    expect(editor.textContent).toContain("local until confirmed");
    expect(answers.authoredEdits).toEqual([address]);
  });

  it("admits the draft when the writable chat temporarily replaces its editor", async () => {
    const user = userEvent.setup();
    const view = render(restoredPlacementUi("pending", false, null));
    const editor = await screen.findByRole("textbox");
    await user.click(editor);
    await user.keyboard("draft before interview");
    expect(savedDraft()).toBeUndefined();

    view.rerender(restoredPlacementUi("writable", false, null));

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(savedText()).toContain("draft before interview");
    expect(answers.authoredEdits).toEqual([address]);
    expect(answers.submitDraft).not.toHaveBeenCalled();
  });

  it("keeps the restored editor beside async requests and yields to a legacy interview", async () => {
    const user = userEvent.setup();
    draftStore.useComposerDraftStore.getState().setSnapshot(
      address,
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "saved" }] },
        ],
      },
      null,
    );
    const view = render(restoredPlacementUi("pending", true, null));

    const editor = await screen.findByRole("textbox");
    expect(editor.textContent).toContain("saved");
    expect(answers.submit?.sendDisabled).toBe(true);
    await user.click(editor);
    // A jsdom click has no layout coordinates. Place the caret at the
    // intended append position before typing through the real editor.
    act(() => {
      const tiptap = editorOf(editor);
      tiptap.commands.setTextSelection(tiptap.state.doc.content.size - 1);
    });
    await user.keyboard(" + unsent");
    expect(editor.textContent).toContain("saved + unsent");
    expect(savedText()).not.toContain("unsent");
    expect(answers.submit?.sendDisabled).toBe(true);

    answers.openRequests = [
      inputRequest(
        "question",
        questionInput("Region", [choiceField("region", {})]),
        {},
      ),
      permissionRequest("permission", {}),
      {
        id: "secret",
        blockId: "block-secret",
        kind: "secret",
        responders: "owner",
        settlement: null,
        payload: { name: "API_TOKEN" },
      },
    ];
    view.rerender(restoredPlacementUi("writable", true, null));
    expect(await screen.findByRole("textbox")).toBe(editor);
    // The requests are read where they are answered: their count is told to
    // a screen reader, and the dock's line shows their chip.
    expect(
      screen.getAllByRole("status").map((node) => node.textContent),
    ).toContain("3 need you");
    expect(editor.textContent).toContain("saved + unsent");
    expect(answers.submit?.sendDisabled).toBe(false);

    const pendingInterview: PendingInterviewView = {
      blockId: "pending-block",
      questions: [
        {
          questionId: "question-1",
          question: "Which option?",
          header: null,
          options: [{ label: "A", description: null, preview: null }],
          multiSelect: false,
          allowsCustomAnswer: null,
        },
      ],
      assistantMessageId: null,
    };
    view.rerender(restoredPlacementUi("writable", true, pendingInterview));

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByTestId("interview-card")).toBeTruthy();
    expect(savedText()).toContain("saved + unsent");
    expect(answers.submitDraft).not.toHaveBeenCalled();
  });

  it("lets a clear from another window replace the pending text before live admission", async () => {
    const { DesktopStateTestMain } =
      await import("@/lib/persist/__tests__/desktop-state-test-bridge");
    const { openDesktopPreferences } =
      await import("@/lib/persist/preference-storage");
    const main = await DesktopStateTestMain.create();
    try {
      await openDesktopPreferences(main.bridge);
      const user = userEvent.setup();
      const view = render(restoredPlacementUi("pending", false, null));
      const editor = await screen.findByRole("textbox");

      await user.click(editor);
      await user.keyboard("unsent text");
      expect(editor.textContent).toContain("unsent text");

      await act(async () => {
        await main.openWindow("window-2").clear({ requestId: "clear" });
      });
      await waitFor(() => expect(editor.textContent).toBe(""));

      view.rerender(restoredPlacementUi("writable", true, null));
      expect(await screen.findByRole("textbox")).toBe(editor);
      expect(composerText()).toBe("");
      expect(draftStore.collectComposerDirtyWrites()).toEqual([]);
      expect(answers.authoredEdits).toEqual([]);
    } finally {
      await main.close();
    }
  });

  it("lands in the composer when the chat loads, and typing goes on after it", async () => {
    const user = userEvent.setup();
    const view = render(tileUi(TILE, false, undefined));
    expect(document.activeElement).toBe(document.body);

    await user.keyboard("abc");
    expect(seen).toEqual([]);
    view.rerender(tileUi(TILE, true, undefined));
    const editor = await screen.findByRole("textbox");
    await waitFor(() => {
      expect(editor.textContent).toBe("abc");
    });
    expect(editor.contains(document.activeElement)).toBe(true);
    await user.keyboard("def");

    expect(composerText()).toBe("abcdef");
    await waitFor(() => {
      expect(savedText()).toContain("abcdef");
    });
  });

  it("is delivered as the person's own edit", async () => {
    const user = userEvent.setup();
    const view = render(tileUi(TILE, false, undefined));
    await user.keyboard("abc");

    view.rerender(tileUi(TILE, true, undefined));
    await waitFor(() => {
      expect(composerText()).toBe("abc");
    });

    expect(answers.authoredEdits).toContainEqual(address);
  });

  it("does not send what was typed when Enter is still held after delivery", async () => {
    const user = userEvent.setup();
    const view = render(tileUi(TILE, false, undefined));
    await user.keyboard("abc");
    document.body.dispatchEvent(keyEvent("keydown", "Enter", {}));
    // Enter ends keeping: it reaches the page and is a key held from before.
    clearSeenKeys();

    view.rerender(tileUi(TILE, true, undefined));
    const editor = await screen.findByRole("textbox");
    await waitFor(() => {
      expect(editor.textContent).toBe("abc");
    });
    const repeat = keyEvent("keydown", "Enter", { repeat: true });
    editor.dispatchEvent(repeat);

    expect(repeat.defaultPrevented).toBe(true);
    expect(seen).toEqual([]);
    expect(answers.submitDraft).not.toHaveBeenCalled();
    expect(composerText()).toBe("abc");

    window.dispatchEvent(keyEvent("keyup", "Enter", {}));
    editor.dispatchEvent(keyEvent("keydown", "Enter", {}));
    expect(answers.submitDraft).toHaveBeenCalledTimes(1);
  });
});

describe("Command+Enter pressed before the chat's host answers", () => {
  it("does not send what was typed when Command is released while Enter is still held", async () => {
    const user = userEvent.setup();
    const view = render(tileUi(TILE, false, undefined));
    await user.keyboard("abc");
    document.body.dispatchEvent(keyEvent("keydown", "Meta", { metaKey: true }));
    document.body.dispatchEvent(
      keyEvent("keydown", "Enter", { metaKey: true }),
    );
    window.dispatchEvent(keyEvent("keyup", "Meta", {}));
    clearSeenKeys();

    view.rerender(tileUi(TILE, true, undefined));
    const editor = await screen.findByRole("textbox");
    await waitFor(() => {
      expect(editor.textContent).toBe("abc");
    });
    const repeat = keyEvent("keydown", "Enter", { repeat: true });
    editor.dispatchEvent(repeat);

    expect(repeat.defaultPrevented).toBe(true);
    expect(seen).toEqual([]);
    expect(answers.submitDraft).not.toHaveBeenCalled();
    expect(composerText()).toBe("abc");

    window.dispatchEvent(keyEvent("keyup", "Enter", {}));
    editor.dispatchEvent(keyEvent("keydown", "Enter", {}));
    expect(answers.submitDraft).toHaveBeenCalledTimes(1);
  });
});

describe("a draft that arrives while the editor is being built", () => {
  function docWith(text: string) {
    return {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    };
  }

  function draftOf(text: string, resetEpoch: number) {
    return {
      ...draftStore.EMPTY_COMPOSER_DRAFT,
      content: docWith(text),
      selection: { from: text.length + 1, to: text.length + 1 },
      resetEpoch,
      revision: resetEpoch,
    };
  }

  /** Replaces the saved draft in the commit that mounts the composer. */
  function ReplaceDraftOnMount(props: { readonly text: string }): null {
    useLayoutEffect(() => {
      draftStore.useComposerDraftStore.setState((state) => ({
        drafts: {
          ...state.drafts,
          [chatDraftKey(address)]: draftOf(props.text, 1),
        },
      }));
    }, [props.text]);
    return null;
  }

  // The newer draft is longer, so the older caret would land inside it.
  it("takes the typed text at the newer draft's caret", async () => {
    const user = userEvent.setup();
    draftStore.useComposerDraftStore.setState((state) => ({
      drafts: { ...state.drafts, [chatDraftKey(address)]: draftOf("older", 0) },
    }));
    const view = render(tileUi(TILE, false, undefined));
    await user.keyboard("abc");

    view.rerender(
      <>
        {tileUi(TILE, true, undefined)}
        <ReplaceDraftOnMount text="much newer" />
      </>,
    );
    const editor = await screen.findByRole("textbox");

    await waitFor(() => {
      expect(editor.textContent).toBe("much newerabc");
    });
    await waitFor(() => {
      expect(savedText()).toContain("much newerabc");
    });
    expect(savedText()).not.toContain("older");
  });
});

describe("a saved draft present when the text is delivered", () => {
  function savedDraft(
    text: string,
    selection: { readonly from: number; readonly to: number } | null,
  ): void {
    draftStore.useComposerDraftStore.setState((state) => ({
      drafts: {
        ...state.drafts,
        [chatDraftKey(address)]: {
          ...draftStore.EMPTY_COMPOSER_DRAFT,
          content: {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text }] }],
          },
          selection,
          resetEpoch: 1,
          revision: 1,
        },
      },
    }));
  }

  it("takes the text at its end when the draft stored no caret", async () => {
    const user = userEvent.setup();
    savedDraft("hello", null);
    const view = render(tileUi(TILE, false, undefined));
    await user.keyboard("abc");

    view.rerender(tileUi(TILE, true, undefined));
    const editor = await screen.findByRole("textbox");

    await waitFor(() => {
      expect(editor.textContent).toBe("helloabc");
    });
    await waitFor(() => {
      expect(savedText()).toContain("helloabc");
    });
  });

  it("keeps a restored selected range: the text follows it, and one undo leaves the draft", async () => {
    const user = userEvent.setup();
    savedDraft("hello", { from: 1, to: 6 });
    const view = render(tileUi(TILE, false, undefined));
    await user.keyboard("abc");

    view.rerender(tileUi(TILE, true, undefined));
    const editor = await screen.findByRole("textbox");

    await waitFor(() => {
      expect(editor.textContent).toBe("helloabc");
    });
    editor.dispatchEvent(keyEvent("keydown", "z", { ctrlKey: true }));

    expect(composerText()).toBe("hello");
  });
});

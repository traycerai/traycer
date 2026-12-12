import { act, cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  COMPOSER_MENTION_LIFETIME_MS,
  requestComposerMention,
  takeComposerMention,
} from "@/lib/composer/composer-mention-request";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { chatMention } from "./chat-mention-fixture";
import { ComposerDraftEditorHarness } from "./composer-draft-test-support";
import { editorOf, typeInto } from "./composer-editor-dom-support";

const EPIC_ID = "epic-1";
const BOT = { epicId: EPIC_ID, chatId: "bot-1" };
const OTHER_BOT = { epicId: EPIC_ID, chatId: "bot-2" };
const CHIP = chatMention("worker-1");

/** A box's own edit that is not stored yet. */
const EDIT_NOT_STORED = (): boolean => true;

function paragraph(...inline: JsonContent[]): JsonContent {
  return { type: "doc", content: [{ type: "paragraph", content: inline }] };
}

function box(chatId: string, takesMention: boolean): ReactNode {
  return copyBox(chatId, takesMention, chatId, undefined);
}

/** A box of the chat `chatId`; two with different keys are copies of one tab. */
function copyBox(
  chatId: string,
  takesMention: boolean,
  key: string,
  hasPendingEdit: (() => boolean) | undefined,
): ReactNode {
  return (
    <ComposerDraftEditorHarness
      key={key}
      hasPendingEdit={hasPendingEdit}
      chatId={chatId}
      epicId={EPIC_ID}
      hostId="host-1"
      editorRef={{ current: null }}
      selectionRef={{ current: null }}
      isActive={false}
      onReady={null}
      takesMention={takesMention}
    />
  );
}

function draftOf(address: { epicId: string; chatId: string }): JsonContent {
  return readComposerDraftSnapshot(address).content;
}

function chipsIn(content: JsonContent): number {
  const own = content.type === "mention" ? 1 : 0;
  return (
    own +
    (content.content ?? []).reduce((sum, child) => sum + chipsIn(child), 0)
  );
}

/** The editor the harness drew, as the person sees it. */
function editor() {
  const input = document.querySelector<HTMLElement>("[data-composer-editor]");
  if (input === null) throw new Error("no message box is drawn");
  return { input, tiptap: editorOf(input) };
}

async function editorShown(): Promise<void> {
  await vi.waitFor(() => {
    expect(document.querySelector("[data-composer-editor]")).not.toBeNull();
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  useComposerDraftStore.setState({ drafts: {} });
});

afterEach(() => {
  cleanup();
  takeComposerMention(BOT);
  takeComposerMention(OTHER_BOT);
  useComposerDraftStore.setState({ drafts: {} });
  vi.useRealTimers();
});

describe("a message box takes the chip another chat left for it", () => {
  it("at once when it shows and can be written in: after what was typed, the caret after it, the box focused", async () => {
    useComposerDraftStore
      .getState()
      .replaceDraft(
        BOT,
        paragraph({ type: "text", text: "Please look at" }),
        null,
      );
    requestComposerMention(BOT, CHIP);

    render(box(BOT.chatId, true));

    await vi.waitFor(() => {
      expect(chipsIn(draftOf(BOT))).toBe(1);
    });
    const { input, tiptap } = editor();
    const line = tiptap.state.doc.child(0);
    expect(line.childCount).toBe(3);
    expect(line.child(0).text).toBe("Please look at ");
    expect(line.child(1).type.name).toBe("mention");
    expect(line.child(2).text).toBe(" ");
    expect(tiptap.state.selection.from).toBe(tiptap.state.doc.content.size - 1);
    expect(document.activeElement).toBe(input);
  });

  it("when it is left while the box is already showing", async () => {
    render(box(BOT.chatId, true));
    await editorShown();

    act(() => {
      requestComposerMention(BOT, CHIP);
    });

    await vi.waitFor(() => {
      expect(chipsIn(draftOf(BOT))).toBe(1);
    });
  });

  it("once, so a second identical chip is not added", async () => {
    render(box(BOT.chatId, true));
    await editorShown();

    act(() => {
      requestComposerMention(BOT, CHIP);
    });
    await vi.waitFor(() => {
      expect(chipsIn(draftOf(BOT))).toBe(1);
    });
    act(() => {
      requestComposerMention(BOT, CHIP);
    });

    expect(chipsIn(draftOf(BOT))).toBe(1);
    expect(takeComposerMention(BOT)).toBeNull();
  });

  it("when it mounts late, within the lifetime", async () => {
    requestComposerMention(BOT, CHIP);
    vi.setSystemTime(Date.now() + COMPOSER_MENTION_LIFETIME_MS - 1000);

    render(box(BOT.chatId, true));

    await vi.waitFor(() => {
      expect(chipsIn(draftOf(BOT))).toBe(1);
    });
  });

  it("but not when it mounts after the chip lapsed", async () => {
    requestComposerMention(BOT, CHIP);
    vi.setSystemTime(Date.now() + COMPOSER_MENTION_LIFETIME_MS + 1);

    render(box(BOT.chatId, true));
    await editorShown();

    expect(chipsIn(editor().tiptap.getJSON())).toBe(0);
  });

  it("not while it is not one the person can write in, and then once it is, within the lifetime", async () => {
    useComposerDraftStore
      .getState()
      .replaceDraft(BOT, paragraph({ type: "text", text: "kept" }), null);
    const before = draftOf(BOT);
    requestComposerMention(BOT, CHIP);

    const view = render(box(BOT.chatId, false));
    await editorShown();
    expect(draftOf(BOT)).toEqual(before);

    view.rerender(box(BOT.chatId, true));

    await vi.waitFor(() => {
      expect(chipsIn(draftOf(BOT))).toBe(1);
    });
  });

  it("never, for a box that cannot be written in, which leaves the chip to lapse", async () => {
    requestComposerMention(BOT, CHIP);

    const view = render(box(BOT.chatId, false));
    await editorShown();
    vi.setSystemTime(Date.now() + COMPOSER_MENTION_LIFETIME_MS + 1);
    view.rerender(box(BOT.chatId, true));
    await editorShown();

    expect(chipsIn(editor().tiptap.getJSON())).toBe(0);
    expect(takeComposerMention(BOT)).toBeNull();
  });

  it("not for the chip of another chat, which stays waiting", async () => {
    requestComposerMention(BOT, CHIP);

    render(box(OTHER_BOT.chatId, true));
    await editorShown();

    expect(chipsIn(editor().tiptap.getJSON())).toBe(0);
    expect(takeComposerMention(BOT)).toEqual(CHIP);
  });

  it("without taking focus from another field the person is typing in, the chip still added", async () => {
    const other = document.createElement("input");
    document.body.append(other);
    other.focus();
    requestComposerMention(BOT, CHIP);

    render(box(BOT.chatId, true));

    await vi.waitFor(() => {
      expect(chipsIn(draftOf(BOT))).toBe(1);
    });
    expect(document.activeElement).toBe(other);
    other.remove();
  });

  it("and leaves a caret the person placed alone when the box is built again within the lifetime", async () => {
    requestComposerMention(BOT, CHIP);
    const view = render(box(BOT.chatId, true));
    await vi.waitFor(() => {
      expect(chipsIn(draftOf(BOT))).toBe(1);
    });
    act(() => {
      editor().tiptap.commands.setTextSelection(1);
    });
    expect(editor().tiptap.state.selection.from).toBe(1);
    (document.activeElement as HTMLElement | null)?.blur();

    view.rerender(<div />);
    view.rerender(box(BOT.chatId, true));
    await editorShown();

    expect(editor().tiptap.state.selection.from).toBe(1);
    expect(document.activeElement).not.toBe(editor().input);
  });

  describe("a box whose editor is behind the stored draft, as a copy of its tab leaves it", () => {
    const COPY = { epicId: EPIC_ID, chatId: "bot-copied" };

    /** Two boxes of one chat: text typed in the first, then more in the second. */
    async function copiedBoxes(firstTakes: boolean, firstPending: boolean) {
      const pair = (first: boolean) => (
        <>
          {copyBox(
            COPY.chatId,
            first,
            "first",
            firstPending ? EDIT_NOT_STORED : undefined,
          )}
          {copyBox(COPY.chatId, false, "second", undefined)}
        </>
      );
      const view = render(pair(firstTakes));
      await vi.waitFor(() => {
        expect(
          document.querySelectorAll("[data-composer-editor]"),
        ).toHaveLength(2);
      });
      const inputs = () =>
        Array.from(
          document.querySelectorAll<HTMLElement>("[data-composer-editor]"),
        );
      typeInto(inputs()[0], "Please keep");
      typeInto(inputs()[1], " more");
      return { view, pair, inputs };
    }

    it("is brought up to the stored draft first, so the chip keeps what was typed in the copy", async () => {
      const { inputs } = await copiedBoxes(true, false);
      const stored = editorOf(inputs()[0]).getText();
      const storedText = JSON.stringify(draftOf(COPY));
      expect(storedText).toContain("more");
      expect(stored).not.toContain("more");

      act(() => {
        requestComposerMention(COPY, CHIP);
      });

      await vi.waitFor(() => {
        expect(chipsIn(draftOf(COPY))).toBe(1);
      });
      expect(JSON.stringify(draftOf(COPY))).toContain("more");
      expect(editorOf(inputs()[0]).getText()).toContain("more");
    });

    it("does the same when the box was hidden and takes the chip as it comes back", async () => {
      const { view, pair, inputs } = await copiedBoxes(false, false);
      act(() => {
        requestComposerMention(COPY, CHIP);
      });
      expect(chipsIn(draftOf(COPY))).toBe(0);

      view.rerender(pair(true));

      await vi.waitFor(() => {
        expect(chipsIn(draftOf(COPY))).toBe(1);
      });
      expect(JSON.stringify(draftOf(COPY))).toContain("more");
      expect(editorOf(inputs()[0]).getText()).toContain("more");
    });

    it("leaves the chip waiting, and the text alone, while the person is in that stale box", async () => {
      const { inputs } = await copiedBoxes(true, false);
      act(() => {
        inputs()[0].focus();
      });
      const before = JSON.stringify(draftOf(COPY));

      act(() => {
        requestComposerMention(COPY, CHIP);
      });

      expect(JSON.stringify(draftOf(COPY))).toBe(before);
      expect(editorOf(inputs()[0]).getText()).not.toContain("more");
      expect(takeComposerMention(COPY)).toEqual(CHIP);
    });

    it("leaves the chip waiting while that stale box has an edit not yet stored", async () => {
      const { view, pair, inputs } = await copiedBoxes(false, true);
      act(() => {
        requestComposerMention(COPY, CHIP);
      });

      view.rerender(pair(true));
      await vi.waitFor(() => {
        expect(inputs()).toHaveLength(2);
      });

      expect(chipsIn(draftOf(COPY))).toBe(0);
      expect(takeComposerMention(COPY)).toEqual(CHIP);
    });
  });
});

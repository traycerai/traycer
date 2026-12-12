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
import type { ComposerPromptEditorHandle } from "../composer-prompt-editor";
import { ComposerDraftEditorHarness } from "./composer-draft-test-support";
import { editorOf } from "./composer-editor-dom-support";

const EPIC_ID = "epic-1";
const BOT = { epicId: EPIC_ID, chatId: "bot-1" };
const OTHER_BOT = { epicId: EPIC_ID, chatId: "bot-2" };
const CHIP: JsonContent = {
  type: "mention",
  attrs: { contextType: "chat", epicId: EPIC_ID, chatId: "worker-1" },
};

function paragraph(...inline: JsonContent[]): JsonContent {
  return { type: "doc", content: [{ type: "paragraph", content: inline }] };
}

function box(
  chatId: string,
  takesMention: boolean,
  editorRef: { current: ComposerPromptEditorHandle | null },
): ReactNode {
  return (
    <ComposerDraftEditorHarness
      key={chatId}
      chatId={chatId}
      epicId={EPIC_ID}
      hostId="host-1"
      editorRef={editorRef}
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
  it("at once when it shows and can be written in: the chip goes after what was typed, with the caret after it and the box focused", async () => {
    useComposerDraftStore
      .getState()
      .replaceDraft(
        BOT,
        paragraph({ type: "text", text: "Please look at" }),
        null,
      );
    requestComposerMention(BOT, CHIP);

    render(box(BOT.chatId, true, { current: null }));

    await vi.waitFor(() => {
      expect(chipsIn(draftOf(BOT))).toBe(1);
    });
    const { input, tiptap } = editor();
    expect(tiptap.getText()).toContain("Please look at");
    expect(
      draftOf(BOT).content?.[0]?.content?.map((node) => node.type),
    ).toEqual(["text", "text", "mention", "text"]);
    expect(tiptap.state.selection.from).toBe(tiptap.state.doc.content.size - 1);
    expect(document.activeElement).toBe(input);
  });

  it("when it is left while the box is already showing", async () => {
    render(box(BOT.chatId, true, { current: null }));
    await vi.waitFor(() => {
      expect(document.querySelector("[data-composer-editor]")).not.toBeNull();
    });

    act(() => {
      requestComposerMention(BOT, CHIP);
    });

    await vi.waitFor(() => {
      expect(chipsIn(draftOf(BOT))).toBe(1);
    });
  });

  it("once, so a second identical chip is not added", async () => {
    render(box(BOT.chatId, true, { current: null }));
    await vi.waitFor(() => {
      expect(document.querySelector("[data-composer-editor]")).not.toBeNull();
    });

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

    render(box(BOT.chatId, true, { current: null }));

    await vi.waitFor(() => {
      expect(chipsIn(draftOf(BOT))).toBe(1);
    });
  });

  it("but not when it mounts after the chip lapsed", async () => {
    requestComposerMention(BOT, CHIP);
    vi.setSystemTime(Date.now() + COMPOSER_MENTION_LIFETIME_MS + 1);

    render(box(BOT.chatId, true, { current: null }));
    await vi.waitFor(() => {
      expect(document.querySelector("[data-composer-editor]")).not.toBeNull();
    });

    expect(chipsIn(draftOf(BOT))).toBe(0);
  });

  it("not while it is not one the person can write in, and then once it is, within the lifetime", async () => {
    useComposerDraftStore
      .getState()
      .replaceDraft(BOT, paragraph({ type: "text", text: "kept" }), null);
    const before = draftOf(BOT);
    requestComposerMention(BOT, CHIP);

    const view = render(box(BOT.chatId, false, { current: null }));
    await vi.waitFor(() => {
      expect(document.querySelector("[data-composer-editor]")).not.toBeNull();
    });
    expect(draftOf(BOT)).toEqual(before);

    view.rerender(box(BOT.chatId, true, { current: null }));

    await vi.waitFor(() => {
      expect(chipsIn(draftOf(BOT))).toBe(1);
    });
  });

  it("never, for a box that cannot be written in, which leaves the chip to lapse", async () => {
    requestComposerMention(BOT, CHIP);

    const view = render(box(BOT.chatId, false, { current: null }));
    await vi.waitFor(() => {
      expect(document.querySelector("[data-composer-editor]")).not.toBeNull();
    });
    vi.setSystemTime(Date.now() + COMPOSER_MENTION_LIFETIME_MS + 1);
    view.rerender(box(BOT.chatId, true, { current: null }));
    await vi.waitFor(() => {
      expect(document.querySelector("[data-composer-editor]")).not.toBeNull();
    });

    expect(chipsIn(draftOf(BOT))).toBe(0);
    expect(takeComposerMention(BOT)).toBeNull();
  });

  it("not for the chip of another chat, which stays waiting", async () => {
    requestComposerMention(BOT, CHIP);

    render(box(OTHER_BOT.chatId, true, { current: null }));
    await vi.waitFor(() => {
      expect(document.querySelector("[data-composer-editor]")).not.toBeNull();
    });

    expect(chipsIn(draftOf(OTHER_BOT))).toBe(0);
    expect(takeComposerMention(BOT)).toEqual(CHIP);
  });

  it("without taking focus from another field the person is typing in, the chip still added", async () => {
    const other = document.createElement("input");
    document.body.append(other);
    other.focus();
    requestComposerMention(BOT, CHIP);

    render(box(BOT.chatId, true, { current: null }));

    await vi.waitFor(() => {
      expect(chipsIn(draftOf(BOT))).toBe(1);
    });
    expect(document.activeElement).toBe(other);
    // Not focused, the chip is in the box as it shows, the caret after it.
    const { tiptap } = editor();
    expect(chipsIn(tiptap.getJSON())).toBe(1);
    expect(tiptap.state.selection.from).toBe(tiptap.state.doc.content.size - 1);
    other.remove();
  });

  describe("a box that did not hold the focus at once", () => {
    /** The frames the box asks for, run by the test and not by the clock. */
    function holdFrames(): { readonly run: () => void } {
      const waiting: Array<FrameRequestCallback> = [];
      vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) =>
        waiting.push(callback),
      );
      vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {
        waiting.length = 0;
      });
      return {
        run: () => {
          for (const callback of waiting.splice(0)) callback(0);
        },
      };
    }

    async function mountThatDoesNotHoldFocus() {
      const editorRef: { current: ComposerPromptEditorHandle | null } = {
        current: null,
      };
      render(box(BOT.chatId, true, editorRef));
      await vi.waitFor(() => {
        expect(editorRef.current?.isReady()).toBe(true);
      });
      const handle = editorRef.current;
      if (handle === null) throw new Error("the box has no editor");
      // The first attempt does not take hold, as on a phone's one-tile screen.
      vi.spyOn(handle, "hasFocus").mockReturnValue(false);
      return { focusAtEnd: vi.spyOn(handle, "focusAtEnd") };
    }

    it("tries again on a later frame while nothing holds the focus", async () => {
      const frames = holdFrames();
      const { focusAtEnd } = await mountThatDoesNotHoldFocus();

      act(() => {
        requestComposerMention(BOT, CHIP);
      });
      expect(focusAtEnd).toHaveBeenCalledTimes(1);
      (document.activeElement as HTMLElement | null)?.blur();
      act(() => {
        frames.run();
      });

      expect(focusAtEnd).toHaveBeenCalledTimes(2);
    });

    it("does not take the focus from where the person has gone since", async () => {
      const frames = holdFrames();
      const { focusAtEnd } = await mountThatDoesNotHoldFocus();
      const other = document.createElement("input");
      document.body.append(other);

      act(() => {
        requestComposerMention(BOT, CHIP);
      });
      other.focus();
      act(() => {
        frames.run();
      });

      expect(focusAtEnd).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(other);
      other.remove();
    });
  });
});

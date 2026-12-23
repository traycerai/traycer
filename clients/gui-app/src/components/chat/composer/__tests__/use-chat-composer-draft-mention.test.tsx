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
import { useAuthStore } from "@/stores/auth/auth-store";
import { chatMention } from "./chat-mention-fixture";
import { ComposerDraftEditorHarness } from "./composer-draft-test-support";
import { editorOf } from "./composer-editor-dom-support";

const EPIC_ID = "epic-1";
const BOT = { epicId: EPIC_ID, chatId: "bot-1" };
const OTHER_BOT = { epicId: EPIC_ID, chatId: "bot-2" };
const CHIP = chatMention("worker-1");

function paragraph(...inline: JsonContent[]): JsonContent {
  return { type: "doc", content: [{ type: "paragraph", content: inline }] };
}

function box(chatId: string, takesMention: boolean): ReactNode {
  return (
    <ComposerDraftEditorHarness
      key={chatId}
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
  // Task drafts are kept per account: the person typing is signed in.
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
  });
  useComposerDraftStore.setState({ drafts: {} });
});

afterEach(() => {
  cleanup();
  takeComposerMention(BOT);
  takeComposerMention(OTHER_BOT);
  useComposerDraftStore.setState({ drafts: {} });
  useAuthStore.getState().setSignedOut();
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
});

import { createElement } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { editorOf } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { EMPTY_DOCUMENT } from "@/lib/drafts/__tests__/listing-draft-host";
import { sendFromWindow } from "./chat-draft-send-recovery.fixture";
import {
  address,
  holdComposerProjections,
  target,
} from "./mirrored-draft-delivery-test-support";
import {
  lines,
  openTwoWindows,
  shownIn,
  typeInWindow,
} from "./mirrored-draft-typing.fixture";

it.each(["before draw", "before delivery", "composition"])(
  "applies both transactions on the visible text %s",
  async (mode) => {
    const { main, one, openThird, connect, saved, saveTwo } =
      await openTwoWindows(lines("base"));
    const notices = holdComposerProjections(main, "w3");
    const three = await openThird();
    const third = await connect(three);
    const { ComposerDraftEditorHarness } =
      await import("@/components/chat/composer/__tests__/composer-draft-test-support");
    const { Selection } = await import("@tiptap/pm/state");
    const { beginComposerInput } =
      await import("@/lib/composer/composer-authored-edit");
    const ready = Promise.withResolvers<void>();
    render(
      createElement(ComposerDraftEditorHarness, {
        ...address,
        hostId: target.hostId,
        editorRef: { current: null },
        selectionRef: { current: null },
        isActive: false,
        onReady: ready.resolve,
      }),
    );
    await ready.promise;
    const box = screen.getByRole("textbox", { name: "test" });
    const editor = editorOf(box);
    const type = (text: string) => {
      const { view, state } = editor;
      beginComposerInput(view);
      const tr = state.tr
        .setSelection(Selection.atEnd(state.doc))
        .insertText(text);
      if (mode === "composition") tr.setMeta("composition", 17);
      view.dispatch(tr);
    };
    notices.hold();
    try {
      typeInWindow(one, lines("new base"));
      await main.flush();
      act(() => {
        if (mode === "before draw") notices.release();
        expect(shownIn(three)).toEqual(
          lines(mode === "before draw" ? "new base" : "base"),
        );
        expect(box.textContent).toBe("base");
        type(" x");
        type("y");
      });
      act(() => notices.release());
      await act(async () => {
        await main.flush();
        await saveTwo();
        await third.session.flush(null);
        await main.flush();
      });
      expect(saved()).toEqual([lines("new base xy")]);
      expect(box.textContent).toBe("new base xy");
      expect(editor.state.selection.from).toBe(12);
    } finally {
      notices.release();
      cleanup();
    }
  },
);

it.each([
  ["new base", "new base extra"],
  ["other words", "other words extra"],
  ["empty", " extra"],
  ["remote send", " extra"],
  ["local send", " extra"],
])(
  "keeps only the new typing over a stale view after %s",
  async (action, result) => {
    const { main, one, computer, first, openThird, connect, saved, saveTwo } =
      await openTwoWindows(lines("base"));
    const notices = holdComposerProjections(main, "w3");
    const three = await openThird();
    const third = await connect(three);
    const [draft] = computer.rows.values();
    if (draft.kind !== "chat-composer") throw new Error("missing base");
    const { draftId } = draft;
    notices.hold();
    try {
      if (action === "local send") {
        sendFromWindow(one);
        await one.mirror.deleteDeliveredLandingDraft(target, draftId, null);
      } else if (action === "remote send") {
        computer.rows.delete(draftId);
        first.emitFrame({
          kind: "delete",
          draftId,
          hasBinaryPayload: false,
          revision: 2,
          storeSeq: 3,
        });
      } else {
        const content = action === "empty" ? EMPTY_DOCUMENT : lines(action);
        computer.rows.set(draftId, {
          ...draft,
          revision: 2,
          portable: { ...draft.portable, content },
        });
        await first.session.refresh();
        expect(shownIn(one)).toEqual(content);
      }
      await main.flush();
      expect(shownIn(three)).toEqual(lines("base"));
      typeInWindow(three, lines("base extra"));
      await main.flush();
    } finally {
      notices.release();
    }
    await saveTwo();
    await third.session.flush(null);
    await main.flush();
    expect(shownIn(one)).toEqual(lines(result));
    expect(saved()).toEqual([lines(result)]);
  },
);

import {
  doc,
  openingBox,
  mountConfirmable,
  keepTypedAtAdoption,
  storedRow,
} from "./chat-composer-unsent-draft-support";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { address, draftStore } from "./chat-tile-startup-handoff-test-support";

describe("an unsent chat's box at the create's answer", () => {
  it("has the adoption leave a row that holds text from elsewhere above the person's own, with the caret in the person's text, and the confirm write nothing more", async () => {
    draftStore.useComposerDraftStore
      .getState()
      .replaceDraft(address, doc("earlier"), null);
    const { view, typed, confirm } = await mountConfirmable(null, null);
    await userEvent.type(await screen.findByRole("textbox"), "mine");
    await waitFor(() => expect(typed().selection).toEqual({ from: 5, to: 5 }));
    const both: JsonContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "earlier" }] },
        { type: "paragraph", content: [{ type: "text", text: "mine" }] },
      ],
    };

    await act(async () => {
      await keepTypedAtAdoption(typed());
    });
    const kept = storedRow();
    expect(kept?.content).toEqual(both);
    // The caret is after "mine" (position 5 in the box's own document), below
    // the row's paragraph of "earlier" (7 characters and two boundaries).
    expect(kept?.selection).toEqual({ from: 5 + 9, to: 5 + 9 });

    act(() => {
      confirm();
    });
    expect(storedRow()).toBe(kept);

    view.rerender(await openingBox(undefined));
    await waitFor(() => {
      const shown = screen.getByRole("textbox").textContent;
      expect(shown).toContain("earlier");
      expect(shown).toContain("mine");
    });
    expect(storedRow()).toBe(kept);
  });

  it("keeps a row that already holds all of the box's text as it is, with the caret in that text", async () => {
    draftStore.useComposerDraftStore
      .getState()
      .replaceDraft(address, doc("mine"), null);
    const { view, typed, confirm } = await mountConfirmable(null, null);
    await userEvent.type(await screen.findByRole("textbox"), "mine");
    await waitFor(() => expect(typed().selection).toEqual({ from: 5, to: 5 }));

    await act(async () => {
      await keepTypedAtAdoption(typed());
    });
    const kept = storedRow();
    expect(kept?.content).toEqual(doc("mine"));
    expect(kept?.selection).toEqual({ from: 5, to: 5 });

    act(() => {
      confirm();
    });
    expect(storedRow()).toBe(kept);

    view.rerender(await openingBox(undefined));
    await waitFor(() =>
      expect(screen.getByRole("textbox").textContent).toContain("mine"),
    );
    expect(storedRow()).toBe(kept);
  });

  it("writes nothing for a box with nothing typed, and shows the row once the box follows it", async () => {
    draftStore.useComposerDraftStore
      .getState()
      .replaceDraft(address, doc("earlier"), null);
    const before = storedRow();
    const { view, confirm } = await mountConfirmable(null, null);
    const editor = await screen.findByRole("textbox");
    expect(editor.textContent).not.toContain("earlier");

    act(() => {
      confirm();
    });
    expect(storedRow()).toBe(before);
    view.rerender(await openingBox(undefined));

    await waitFor(() =>
      expect(screen.getByRole("textbox").textContent).toContain("earlier"),
    );
    expect(storedRow()).toBe(before);
  });

  it("stores the caret the person moved with no edit, below the row, for a box that started from a held caret", async () => {
    draftStore.useComposerDraftStore
      .getState()
      .replaceDraft(address, doc("earlier"), null);
    const { view, typed, confirm } = await mountConfirmable(doc("mine"), {
      from: 5,
      to: 5,
    });
    const editor = await screen.findByRole("textbox");
    const text = editor.querySelector("p")?.firstChild;
    if (text === null || text === undefined) throw new Error("no text node");
    act(() => {
      editor.focus();
      // The caret moves after "m", with no key typed.
      window.getSelection()?.setBaseAndExtent(text, 1, text, 1);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await waitFor(() => expect(typed().selection).toEqual({ from: 2, to: 2 }));

    await act(async () => {
      await keepTypedAtAdoption(typed());
    });
    const kept = storedRow();
    expect(JSON.stringify(kept?.content)).toContain("mine");
    expect(kept?.selection).toEqual({ from: 2 + 9, to: 2 + 9 });

    act(() => {
      confirm();
    });
    expect(storedRow()).toBe(kept);

    view.rerender(await openingBox(undefined));
    await waitFor(() => {
      const shown = screen.getByRole("textbox").textContent;
      expect(shown).toContain("earlier");
      expect(shown).toContain("mine");
    });
  });
});

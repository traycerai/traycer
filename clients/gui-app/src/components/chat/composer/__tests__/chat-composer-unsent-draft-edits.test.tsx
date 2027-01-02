import {
  doc,
  unsentDraft,
  openingBox,
  mountUnsent,
} from "./chat-composer-unsent-draft-support";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { address, draftStore } from "./chat-tile-startup-handoff-test-support";

describe("an unsent chat's message box", () => {
  it("starts from the text it was given", async () => {
    await mountUnsent(doc("Fix the build"), vi.fn());

    expect((await screen.findByRole("textbox")).textContent).toContain(
      "Fix the build",
    );
  });

  it("starts with the caret where the held text left it", async () => {
    const hold = vi.fn<(content: JsonContent) => void>();
    const draft = unsentDraft(doc("Fix the build"), hold, undefined);
    // After "Fix": position 1 opens the paragraph, then three characters.
    render(
      await openingBox({
        ...draft,
        unsent: { ...draft.unsent, startSelection: { from: 4, to: 4 } },
      }),
    );
    const editor = await screen.findByRole("textbox");

    act(() => {
      editor.focus();
    });
    await userEvent.keyboard("X");

    await waitFor(() => expect(hold).toHaveBeenCalled());
    expect(JSON.stringify(hold.mock.lastCall?.[0])).toContain("FixX the build");
  });

  it("hands the caret to its owner with each edit", async () => {
    const hold = vi.fn<(content: JsonContent) => void>();
    const holdSelection =
      vi.fn<
        (selection: { readonly from: number; readonly to: number }) => void
      >();
    const draft = unsentDraft(null, hold, undefined);
    render(
      await openingBox({
        ...draft,
        unsent: { ...draft.unsent, holdSelection },
      }),
    );

    await userEvent.type(await screen.findByRole("textbox"), "abc");
    await waitFor(() =>
      expect(holdSelection.mock.lastCall?.[0]).toEqual({ from: 4, to: 4 }),
    );
  });

  it("starts empty and holds only its own text when a row holds text from elsewhere", async () => {
    draftStore.useComposerDraftStore
      .getState()
      .replaceDraft(address, doc("earlier"), null);
    const hold = vi.fn<(content: JsonContent) => void>();
    await mountUnsent(null, hold);
    const editor = await screen.findByRole("textbox");
    expect(editor.textContent).not.toContain("earlier");

    await userEvent.type(editor, "mine");

    await waitFor(() => expect(hold).toHaveBeenCalled());
    const held = JSON.stringify(hold.mock.lastCall?.[0]);
    expect(held).toContain("mine");
    expect(held).not.toContain("earlier");
  });

  it("hands each edit to its owner and saves no draft row", async () => {
    const hold = vi.fn<(content: JsonContent) => void>();
    await mountUnsent(null, hold);
    const editor = await screen.findByRole("textbox");

    await userEvent.type(editor, "abc");

    await waitFor(() => expect(hold).toHaveBeenCalled());
    expect(JSON.stringify(hold.mock.lastCall?.[0])).toContain("abc");
    expect(
      draftStore.selectComposerDraft(
        draftStore.useComposerDraftStore.getState().drafts,
        address,
      ),
    ).toBeUndefined();
  });
});

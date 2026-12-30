/**
 * The message box of a chat that shows its text while its computer asks for
 * access. What is written in the box is held for the chat then, and is no draft
 * before the yes.
 * Setup: `chat-tile-startup-handoff-test-support.tsx`.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { storageKeys } from "@/lib/drafts/interview-draft-legacy";
import { heldComposerDraftKeyPrefix } from "@/lib/persist/keys";
import { typeInto } from "./composer-editor-dom-support";
import {
  address,
  answers,
  composerText,
  installChatTileStartupHandoffHooks,
  savedDraft,
  TILE,
  USER,
  tileUi,
} from "./chat-tile-startup-handoff-test-support";

installChatTileStartupHandoffHooks();

function paragraph(text: string): JsonContent {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

const documentOf = (content: JsonContent[]): JsonContent => ({
  type: "doc",
  content,
});

/** The box, with the answer it waits for in the test's hands. */
function boxOfWaitingChat() {
  const confirms = new Set<() => void>();
  const onConfirmation = (confirm: () => void) => {
    confirms.add(confirm);
    return () => {
      confirms.delete(confirm);
    };
  };
  return {
    waiting: tileUi(TILE, true, { awaitsAccess: { onConfirmation } }),
    open: tileUi(TILE, true, undefined),
    sayYes: () => act(() => confirms.forEach((confirm) => confirm())),
  };
}

/** The draft that a send from the box names. */
async function shownDraftId() {
  const { readDisplayedComposerDraftId } =
    await import("../composer-displayed-draft");
  const editor = answers.submit?.editorRef.current;
  return readDisplayedComposerDraftId(editor?.getEditorIncarnation() ?? null);
}

const savedParagraphs = () =>
  savedDraft()?.content.content?.map(
    (block) => block.content?.map((node) => node.text).join("") ?? "",
  );

it("holds what is typed and quoted, also through a close before the answer", async () => {
  const { appendBlocksToChatDraft } =
    await import("@/components/chat/quote/append-quote-to-draft");
  const box = boxOfWaitingChat();
  const view = render(box.waiting);
  typeInto(await screen.findByRole("textbox"), "typed first");
  act(() => appendBlocksToChatDraft(address, [paragraph("a quote")]));
  expect(composerText()).toBe("typed firsta quote");
  typeInto(screen.getByRole("textbox"), ", and more");
  window.dispatchEvent(new Event("pagehide"));
  expect(savedDraft()).toBeUndefined();
  expect(answers.authoredEdits).toEqual([]);

  // The window closes before the answer, and the chat is opened again.
  view.unmount();
  expect(savedDraft()).toBeUndefined();
  render(box.open);
  await screen.findByRole("textbox");
  expect(composerText()).toBe("typed firsta quote, and more");
  expect(savedParagraphs()).toEqual(["typed first", "a quote, and more"]);
  expect(answers.authoredEdits).toEqual([address]);
});

it("starts from what an earlier run held, and stores it once with what is added", async () => {
  const { holdComposerDraft } =
    await import("@/stores/composer/held-composer-draft");
  holdComposerDraft(
    address,
    { content: documentOf([paragraph("held before")]), selection: null },
    documentOf([{ type: "paragraph" }]),
  );
  const box = boxOfWaitingChat();
  const view = render(box.waiting);
  typeInto(await screen.findByRole("textbox"), ", and more");
  expect(composerText()).toBe("held before, and more");
  expect(savedDraft()).toBeUndefined();

  box.sayYes();
  view.rerender(box.open);
  expect(composerText()).toBe("held before, and more");
  expect(savedParagraphs()).toEqual(["held before, and more"]);
});

it.each([
  { action: "sends", latest: null },
  { action: "continues writing", latest: "only once, and more" },
])(
  "refreshes a failed takeover when the writer $action before access",
  async ({ latest }) => {
    const prefix = heldComposerDraftKeyPrefix(USER, address);
    const key = `${prefix}writer`;
    const write = (text: string) =>
      localStorage.setItem(
        key,
        JSON.stringify({
          content: documentOf([paragraph(text)]),
          from: documentOf([{ type: "paragraph" }]),
          heldAt: 1,
        }),
      );
    write("only once");
    const writeLocal = localStorage.setItem.bind(localStorage);
    const writeSession = sessionStorage.setItem.bind(sessionStorage);
    using quota = vi.spyOn(Storage.prototype, "setItem");
    quota.mockImplementation(function (this: Storage, name, value) {
      if (name.startsWith(prefix)) {
        quota.mockRestore();
        throw new DOMException("quota", "QuotaExceededError");
      }
      (this === sessionStorage ? writeSession : writeLocal)(name, value);
    });
    const box = boxOfWaitingChat();
    const view = render(box.waiting);
    await screen.findByRole("textbox");
    expect(composerText()).toBe("only once");
    expect.soft(localStorage.getItem(key)).not.toBeNull();
    if (latest === null) localStorage.removeItem(key);
    else write(latest);

    box.sayYes();
    view.rerender(box.open);
    expect(composerText()).toBe(latest ?? "");
    expect(savedParagraphs()).toEqual(latest === null ? undefined : [latest]);
  },
);

it("clears the waiting editor when another window took and sent its text", async () => {
  const box = boxOfWaitingChat();
  const view = render(box.waiting);
  typeInto(await screen.findByRole("textbox"), "already sent");
  expect(composerText()).toBe("already sent");
  const prefix = heldComposerDraftKeyPrefix(USER, address);
  const key = storageKeys(localStorage).find((name) => name.startsWith(prefix));
  if (!key) throw new Error("expected a held draft");
  act(() => {
    localStorage.removeItem(key);
    window.dispatchEvent(new StorageEvent("storage", { key }));
  });

  box.sayYes();
  view.rerender(box.open);
  expect(composerText()).toBe("");
  expect(savedDraft()).toBeUndefined();
});

it("takes what is typed before the yes for no edit of the chat's draft until then", async () => {
  const box = boxOfWaitingChat();
  const view = render(box.waiting);
  const editor = await screen.findByRole("textbox");
  fireEvent.input(editor);
  typeInto(editor, "typed first");
  expect(answers.authoredEdits).toEqual([]);

  box.sayYes();
  view.rerender(box.open);
  expect(savedParagraphs()).toEqual(["typed first"]);
  expect(answers.authoredEdits).toEqual([address]);
});

it("shows the chat's draft at the yes, where the box had been emptied and the draft has changed since", async () => {
  const { holdComposerDraft } =
    await import("@/stores/composer/held-composer-draft");
  const { useComposerDraftStore } =
    await import("@/stores/composer/composer-draft-store");
  holdComposerDraft(
    address,
    { content: documentOf([{ type: "paragraph" }]), selection: null },
    documentOf([paragraph("as it was")]),
  );
  const changed = documentOf([paragraph("changed since")]);
  useComposerDraftStore.getState().setSnapshot(address, changed, null);
  const box = boxOfWaitingChat();
  const view = render(box.waiting);
  await screen.findByRole("textbox");
  expect(composerText()).toBe("");

  box.sayYes();
  view.rerender(box.open);
  expect(composerText()).toBe("changed since");
  expect(savedParagraphs()).toEqual(["changed since"]);
});

it.each(["typed in a box", "stored before a box is drawn"])(
  "is sent as the draft it becomes, which another computer had until then: %s",
  async (order) => {
    const { useComposerDraftStore } =
      await import("@/stores/composer/composer-draft-store");
    const { holdComposerDraft } =
      await import("@/stores/composer/held-composer-draft");
    const before = documentOf([paragraph("as it was")]);
    useComposerDraftStore.getState().setSnapshot(address, before, null);
    useComposerDraftStore.setState(({ drafts }) => ({
      drafts: Object.fromEntries(
        Object.entries(drafts).map(([key, row]) => [
          key,
          row && { ...row, ownerHostId: "host-2" },
        ]),
      ),
    }));
    const theirs = savedDraft()?.draftId;
    const box = boxOfWaitingChat();
    if (order === "typed in a box") {
      const view = render(box.waiting);
      typeInto(await screen.findByRole("textbox"), ", and more");
      expect(savedDraft()?.draftId).toBe(theirs);
      box.sayYes();
      view.rerender(box.open);
    } else {
      const content = documentOf([paragraph("as it was, and more")]);
      holdComposerDraft(address, { content, selection: null }, before);
      render(box.open);
      await screen.findByRole("textbox");
    }

    expect(savedParagraphs()).toEqual(["as it was, and more"]);
    expect(savedDraft()?.supersedes).toBe(theirs);
    expect(await shownDraftId()).toBe(savedDraft()?.draftId);
  },
);

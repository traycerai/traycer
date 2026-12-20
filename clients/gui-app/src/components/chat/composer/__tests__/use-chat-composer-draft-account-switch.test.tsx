import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requireAccountStorageLock } from "@/lib/persist/account-storage-lock";
import { installDraftStorageLock } from "@/lib/persist/test-support/draft-storage-lock";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { ComposerDraftEditorHarness } from "./composer-draft-test-support";

const EPIC_ID = "epic-switch";
const CHAT_ID = "chat-switch";
const ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ID };

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function signIn(userId: string): void {
  act(() => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId, username: userId },
    });
  });
}

/**
 * Both accounts' rows for the chat end at the same reset epoch: each was
 * replaced once, so the box cannot tell the rows apart by epoch.
 */
async function seedRows(bText: string | null, aText: string): Promise<void> {
  // A row is saved before the next sign-in: the journal drops a queued save
  // when the account changes under it.
  if (bText !== null) {
    signIn("user-b");
    useComposerDraftStore.getState().replaceDraft(ADDRESS, doc(bText), null);
    await requireAccountStorageLock(() => undefined);
  }
  signIn("user-a");
  useComposerDraftStore.getState().replaceDraft(ADDRESS, doc(aText), null);
  await requireAccountStorageLock(() => undefined);
  signIn("user-b");
  signIn("user-a");
}

async function mountBox(): Promise<HTMLElement> {
  render(
    <ComposerDraftEditorHarness
      chatId={CHAT_ID}
      epicId={EPIC_ID}
      hostId="host-1"
      editorRef={{ current: null }}
      selectionRef={{ current: null }}
      isActive={false}
      onReady={null}
    />,
  );
  return screen.findByRole("textbox", { name: "test" });
}

async function boxShowing(text: string): Promise<HTMLElement> {
  const box = await screen.findByRole("textbox", { name: "test" });
  await vi.waitFor(() => {
    expect(box.textContent).toBe(text);
  });
  return box;
}

/** The signed-in account's row for the chat. */
function rowText(): string {
  return JSON.stringify(readComposerDraftSnapshot(ADDRESS).content);
}

let restoreLocks: () => void = () => undefined;

beforeEach(() => {
  restoreLocks = installDraftStorageLock();
  window.localStorage.clear();
  useComposerDraftStore.setState({ drafts: {} });
});

afterEach(() => {
  cleanup();
  useAuthStore.getState().setSignedOut();
  window.localStorage.clear();
  useComposerDraftStore.setState({ drafts: {} });
  restoreLocks();
});

describe("a mounted chat composer across an account change", () => {
  it("shows B's own text after A types and the account changes to B", async () => {
    await seedRows("B own text", "A secret");
    const box = await mountBox();
    await boxShowing("A secret");
    await userEvent.type(box, "!");
    await boxShowing("!A secret");

    signIn("user-b");

    await boxShowing("B own text");
  });

  it("shows an empty box when B has no row for the chat", async () => {
    await seedRows(null, "A secret");
    const box = await mountBox();
    await boxShowing("A secret");
    await userEvent.type(box, "!");

    signIn("user-b");

    await boxShowing("");
  });

  it("saves none of A's text into B's row on B's first keystroke", async () => {
    await seedRows("B own text", "A secret");
    const box = await mountBox();
    await boxShowing("A secret");

    signIn("user-b");
    const shown = await boxShowing("B own text");
    await userEvent.type(shown, "!");

    await vi.waitFor(() => {
      expect(rowText()).toContain("!B own text");
    });
    expect(rowText()).not.toContain("A secret");
    expect(box.isConnected).toBe(true);
  });

  it("gives A back its latest text when A returns", async () => {
    await seedRows("B own text", "A secret");
    const box = await mountBox();
    await boxShowing("A secret");
    await userEvent.type(box, "!");
    await boxShowing("!A secret");

    signIn("user-b");
    await boxShowing("B own text");
    signIn("user-a");

    await boxShowing("!A secret");
    expect(rowText()).toContain("!A secret");
  });
});

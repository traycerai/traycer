import { act, cleanup, render, screen } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { editorOf } from "./composer-editor-dom-support";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import type { DraftDocument } from "@traycer/protocol/host";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { phoneDraftRowKey } from "@/lib/persist/phone-draft-journal";
import {
  installPhoneDraftFixture,
  ACCT_A,
  ADDRESS,
  CHAT_KEY,
  COMPOSER_KEY,
  EMAIL_A,
  loadPhoneModules,
  rawComposerRow,
  saved,
  signInVerified,
  stampedKey,
  typed,
} from "@/lib/persist/__tests__/per-account-task-drafts-phone.fixture";

const DRAFT_ID = "draft-d";

function hostDocument(text: string): DraftDocument {
  return {
    draftId: DRAFT_ID,
    kind: "chat-composer",
    target: { epicId: ADDRESS.epicId, chatId: ADDRESS.chatId, blockId: null },
    revision: 5,
    lastTouchedAt: 1_700_000_000_001,
    workspace: null,
    supersedes: null,
    ownerHostId: "host-1",
    origin: "own",
    adoption: { state: "adopted", hostId: "host-1" },
    publication: {
      status: "current",
      lastPublishedAt: 1,
      publishedRevision: 5,
      halted: null,
    },
    portable: {
      content: typed(text),
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

// Projecting a stored draft dispatches a transaction with update events disabled.
function shows(editor: Editor, text: string): Promise<void> {
  if (editor.state.doc.textContent === text) return Promise.resolve();
  const { promise, resolve } = Promise.withResolvers<void>();
  const onTransaction = () => {
    if (editor.state.doc.textContent !== text) return;
    editor.off("transaction", onTransaction);
    resolve();
  };
  editor.on("transaction", onTransaction);
  onTestFinished(() => {
    editor.off("transaction", onTransaction);
  });
  return promise;
}

/** One tab: its own module graph over the shared storage, signed in as A. */
async function openTab() {
  const tab = await loadPhoneModules();
  signInVerified(tab.useAuthStore, ACCT_A, EMAIL_A);
  await tab.composerMod.useComposerDraftStore.persist.rehydrate();
  return tab;
}

describe("a mounted chat composer whose draft another tab replaced while a host projection was applied", () => {
  installPhoneDraftFixture();
  afterEach(cleanup);

  it("shows the other tab's newer text once both writes are granted, and saves it with the next keystroke, never the host projection", async () => {
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    // A clean draft D, as a raw row at reset epoch 0.
    localStorage.setItem(
      phoneDraftRowKey(
        COMPOSER_KEY,
        ACCT_A,
        "drafts",
        stampedKey(ACCT_A, CHAT_KEY),
      ),
      JSON.stringify({
        state: {
          drafts: {
            [stampedKey(ACCT_A, CHAT_KEY)]: {
              ...rawComposerRow(DRAFT_ID, "clean text"),
              hostRevision: 1,
              generation: 1,
              syncedGeneration: 1,
            },
          },
        },
      }),
    );
    const stale = await openTab();
    const { ComposerDraftEditorHarness } =
      await import("./composer-draft-test-support");
    const ready = Promise.withResolvers<void>();
    render(
      <ComposerDraftEditorHarness
        chatId={ADDRESS.chatId}
        epicId={ADDRESS.epicId}
        hostId="host-1"
        editorRef={{ current: null }}
        selectionRef={{ current: null }}
        isActive={false}
        onReady={ready.resolve}
      />,
    );
    await ready.promise;
    const box = screen.getByRole("textbox", { name: "test" });
    const editor = editorOf(box);
    await shows(editor, "clean text");
    expect(box.textContent).toBe("clean text");
    const other = await openTab();

    const release = locks.holdGrants();
    other.composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("B newer"), null);
    stale.composerMod.applyComposerHostDocument(hostDocument("H host text"));
    await shows(editor, "H host text");
    expect(box.textContent).toBe("H host text");
    release();
    await saved();

    await shows(editor, "B newer");
    expect(box.textContent).toBe("B newer");
    act(() => {
      const end = editor.state.doc.content.size - 1;
      editor.view.dispatch(editor.state.tr.insertText("!", end));
    });
    await saved();
    const stored = localStorage.getItem(
      phoneDraftRowKey(
        COMPOSER_KEY,
        ACCT_A,
        "drafts",
        stampedKey(ACCT_A, CHAT_KEY),
      ),
    );
    expect(stored).toContain("B newer!");
    expect(stored).not.toContain("H host text");
  });
});

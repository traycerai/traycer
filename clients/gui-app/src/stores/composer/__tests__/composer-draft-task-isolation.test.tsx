import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { ComposerDraftEditorHarness } from "@/components/chat/composer/__tests__/composer-draft-test-support";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import {
  collectDraftMirrorDirtyWrites,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  installComposerWebLocks,
  removeComposerWebLocks,
  type ComposerWebLocks,
} from "./composer-web-locks-fixture";

const HOST_ID = "host-1";
const CHAT_X = "chat-x";
const TASK_A = "task-a";
const TASK_B = "task-b";
const TEXT_IN_A = "text typed in task A";
const TEXT_IN_B = "text typed in task B";

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

/** The real composer editor, hydrated by the real draft hook, for one task's chat. */
async function mountComposer(
  taskId: string,
  chatId: string,
): Promise<ComposerPromptEditorHandle> {
  const editorRef: { current: ComposerPromptEditorHandle | null } = {
    current: null,
  };
  const ready = Promise.withResolvers<void>();
  render(
    <ComposerDraftEditorHarness
      chatId={chatId}
      epicId={taskId}
      hostId={HOST_ID}
      editorRef={editorRef}
      selectionRef={{ current: null }}
      isActive={false}
      onReady={() => ready.resolve()}
    />,
  );
  await ready.promise;
  const editor = editorRef.current;
  if (editor === null) throw new Error("expected the composer editor");
  return editor;
}

interface MirroredDraft {
  readonly draftId: string;
  readonly epicId: string | null;
  readonly chatId: string | null;
  readonly text: string;
}

/** What the mirror would send the host now, ordered by task. */
async function mirroredDrafts(): Promise<ReadonlyArray<MirroredDraft>> {
  await locks.idle();
  return collectDraftMirrorDirtyWrites(HOST_ID)
    .flatMap(({ write }) =>
      write.kind === "chat-composer"
        ? [
            {
              draftId: write.draftId,
              epicId: write.target.epicId,
              chatId: write.target.chatId,
              text: (write.portable.content.content ?? [])
                .flatMap((paragraph) => paragraph.content ?? [])
                .map((node) => node.text ?? "")
                .join(""),
            },
          ]
        : [],
    )
    .sort((left, right) =>
      (left.epicId ?? "").localeCompare(right.epicId ?? ""),
    );
}

/** Puts `text` into a composer through the editor's own document-change path. */
function type(editor: ComposerPromptEditorHandle, text: string): void {
  act(() => {
    editor.setContent(doc(text), null);
  });
}

let locks: ComposerWebLocks;

beforeEach(async () => {
  locks = installComposerWebLocks();
  window.localStorage.clear();
  // Task drafts are kept per account: the person typing is signed in.
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
  });
  await useComposerDraftStore.persist.rehydrate();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  resetDraftMirrorCoordinatorForTests();
});

afterEach(() => {
  cleanup();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  resetDraftMirrorCoordinatorForTests();
  useAuthStore.getState().setSignedOut();
  removeComposerWebLocks();
  window.localStorage.clear();
});

describe("a draft saved for chat X in task A, and the composer of chat X in task B", () => {
  it("does not show task A's text in task B's composer", async () => {
    type(await mountComposer(TASK_A, CHAT_X), TEXT_IN_A);
    cleanup();

    const b = await mountComposer(TASK_B, CHAT_X);

    expect(b.getJSON()).not.toEqual(doc(TEXT_IN_A));
    expect(screen.getByRole("textbox", { name: "test" }).textContent).toBe("");
  });

  it("mirrors task B's edit under task B only, and leaves task A's draft under task A with its own draft id", async () => {
    type(await mountComposer(TASK_A, CHAT_X), TEXT_IN_A);
    const [inA] = await mirroredDrafts();
    cleanup();
    const b = await mountComposer(TASK_B, CHAT_X);

    type(b, TEXT_IN_B);

    const [inB, ...rest] = await mirroredDrafts();
    expect(rest).toEqual([]);
    expect(inA).toMatchObject({
      epicId: TASK_A,
      chatId: CHAT_X,
      text: TEXT_IN_A,
    });
    expect(inB).toMatchObject({
      epicId: TASK_B,
      chatId: CHAT_X,
      text: TEXT_IN_B,
    });
    expect(inB.draftId).not.toBe(inA.draftId);
    expect(
      readComposerDraftSnapshot({ epicId: TASK_A, chatId: CHAT_X }).draftId,
    ).toBe(inA.draftId);
  });

  it("shows each task its own text when each is opened again", async () => {
    type(await mountComposer(TASK_A, CHAT_X), TEXT_IN_A);
    cleanup();
    type(await mountComposer(TASK_B, CHAT_X), TEXT_IN_B);
    cleanup();

    const a = await mountComposer(TASK_A, CHAT_X);

    expect(a.getJSON()).toEqual(doc(TEXT_IN_A));
  });
});

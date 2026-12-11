import { testState } from "./new-conversation-modal-test-mocks";
import { useRef, useState } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";

import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { editorOf } from "@/components/bots/__tests__/bot-box-test-support";
import { putOnlyRequester } from "@/lib/composer/__tests__/file-attachment-fixtures";
import {
  attachedFileNames,
  fileTransfer,
  pdfFile,
  typedPathSpans,
} from "@/lib/composer/__tests__/file-drop-fixtures";
import { createAppQueryClient } from "@/lib/query-client";
import {
  applyNewChatHostDelete,
  newChatDraftRememberSynced,
  setNewConversationAnnotations,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { createStubBrowserAnnotationPayloadFor } from "@/lib/browser-view/annotation/__tests__/browser-annotation-fixtures";
import { emptyLandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
import {
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  STAGED_NEW_TARGET,
  stagedExistingTarget,
} from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { newConversationSurfaceKey } from "@/stores/host/surface-host-selection-store";
import {
  applyIncomingDraftDocument,
  bindNewChatDraftHost,
  collectDraftMirrorDirtyWrites,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { NewConversationModalBody } from "../new-conversation-modal";
import { NewConversationTransientContext } from "../new-conversation-transient-context";

/**
 * What a file dropped into the in-Epic new-conversation modal becomes while a
 * sandbox is staged on it.
 *
 * A staged sandbox is where the staged send runs the draft, though the
 * modal's placement has not moved. The placement host is this machine here, so
 * a path typed into the draft would be one the placement can read and the
 * sandbox cannot: the dropped file travels as an attachment instead.
 *
 * Nothing between the drop and the document is stubbed: the modal's own
 * `useComposerHashPaste` drives the real `ComposerPromptEditor` (through the
 * real `ComposerBody`, minus its shell and toolbar), whose document is read
 * back off the editor. What is answered is the modal's placement, this
 * renderer's own host id, the file-drop host and the placement client, whose
 * `drafts.putBlob` is the put this file observes.
 */

function Harness() {
  const [transient] = useState(() => ({
    pickerStore: createComposerPickerStore(),
  }));
  const dismissPickerRef = useRef<(() => boolean) | null>(null);
  const [queryClient] = useState(() => createAppQueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <SurfacePresentationBoundary visible focused>
        <Dialog open>
          <DialogContent>
            <NewConversationTransientContext.Provider value={transient}>
              <NewConversationModalBody
                epicId="epic-1"
                tabId="tab-1"
                placement={null}
                parentId={null}
                hostId={null}
                dismissPickerRef={dismissPickerRef}
                onSubmitted={() => undefined}
              />
            </NewConversationTransientContext.Provider>
          </DialogContent>
        </Dialog>
      </SurfacePresentationBoundary>
    </QueryClientProvider>
  );
}

const REPORT_PATH = "/Users/me/report.pdf";
const SESSION_HOST_ID = "host-session";
const DEFAULT_NEW_CHAT_DRAFT_ID = "mounted-new-chat-draft";

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function newChatDocument(
  revision: number,
  content: JsonContent,
  draftId: string,
): Extract<DraftDocument, { readonly kind: "new-chat" }> {
  return {
    kind: "new-chat",
    draftId,
    revision,
    lastTouchedAt: revision,
    ownerHostId: SESSION_HOST_ID,
    origin: "own",
    adoption: { state: "adopted", hostId: SESSION_HOST_ID },
    target: { epicId: "epic-1", chatId: null, blockId: null },
    workspace: null,
    supersedes: null,
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
    portable: {
      content,
      selection: { from: 1, to: 1 },
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

function editorDocument(): JsonContent {
  const handle = testState.editorRef?.current ?? null;
  if (handle === null) throw new Error("the modal's editor is not mounted");
  return handle.getJSON();
}

async function mountModal(): Promise<void> {
  render(<Harness />);
  await waitFor(() => {
    expect(screen.getByTestId("composer-editor")).toBeTruthy();
    expect(testState.editorRef?.current?.isReady()).toBe(true);
  });
}

/** Stages `target` on the modal's own surface, as its host picker does. */
function stageOnModalSurface(target: StagedSandboxTarget): void {
  act(() => {
    useStagedSandboxStore
      .getState()
      .stage(newConversationSurfaceKey("epic-1"), target);
  });
}

function dropReport(): void {
  fireEvent.drop(screen.getByTestId("composer-editor"), {
    dataTransfer: fileTransfer([pdfFile("report.pdf")]),
  });
}

/** Resolves once the dropped file is in the draft, as a typed path or as an attachment. */
async function waitForDropToLand(): Promise<void> {
  await waitFor(() => {
    const draft = editorDocument();
    expect(
      typedPathSpans(draft).length + attachedFileNames(draft).length,
    ).toBeGreaterThan(0);
  });
}

beforeEach(() => {
  resetDraftMirrorCoordinatorForTests();
  useNewConversationModalStore.getState().resetForTests();
  testState.placementHostId = "host-a";
  testState.localHostId = "host-a";
  testState.client = putOnlyRequester(testState.putBlob);
  testState.putBlob.mockReset();
  testState.putBlob.mockResolvedValue({ ok: true });
  testState.resolveDroppedFilePaths.mockReset();
  testState.resolveDroppedFilePaths.mockResolvedValue([REPORT_PATH]);
  testState.editorRef = null;
  testState.handleEditorReady = null;
});

afterEach(() => {
  cleanup();
  resetDraftMirrorCoordinatorForTests();
  useStagedSandboxStore.setState({ bySurface: {} });
  useNewConversationModalStore.getState().resetForTests();
});

describe("new-conversation modal: a file dropped while a sandbox is staged", () => {
  it("is typed as a path, and not uploaded, when nothing is staged", async () => {
    await mountModal();

    dropReport();
    await waitForDropToLand();

    expect(typedPathSpans(editorDocument())).toEqual([REPORT_PATH]);
    expect(attachedFileNames(editorDocument())).toEqual([]);
    expect(testState.putBlob).not.toHaveBeenCalled();
  });

  it.each([
    { staged: "a new sandbox", target: STAGED_NEW_TARGET },
    {
      staged: "a resting sandbox on another computer",
      target: stagedExistingTarget("sandbox-host"),
    },
  ])(
    "is uploaded as an attachment, with no path typed, when $staged is staged",
    async ({ target }) => {
      await mountModal();
      stageOnModalSurface(target);

      dropReport();
      await waitForDropToLand();

      expect(typedPathSpans(editorDocument())).toEqual([]);
      expect(attachedFileNames(editorDocument())).toEqual(["report.pdf"]);
      await waitFor(() => expect(testState.putBlob).toHaveBeenCalledTimes(1));
      expect(testState.putBlob.mock.calls[0][1]).toMatchObject({
        kind: "file",
        fileName: "report.pdf",
        mediaType: "application/pdf",
      });
    },
  );
});

describe("new-conversation modal mounted editor host updates", () => {
  it("replaces a deleted draft's editor body when the next host draft is empty", async () => {
    bindNewChatDraftHost("epic-1", SESSION_HOST_ID);
    await mountModal();
    const editor = screen.getByTestId("composer-editor");
    const emptyBody = editorDocument();
    await applyIncomingDraftDocument(
      newChatDocument(1, typed("deleted body"), DEFAULT_NEW_CHAT_DRAFT_ID),
    );
    expect(editorDocument()).toEqual(typed("deleted body"));

    act(() => applyNewChatHostDelete(DEFAULT_NEW_CHAT_DRAFT_ID));
    const nextId = "next-mounted-new-chat-draft";
    await applyIncomingDraftDocument(newChatDocument(1, emptyBody, nextId));
    expect(editorDocument()).toEqual(emptyBody);
    expect(collectDraftMirrorDirtyWrites(SESSION_HOST_ID)).toEqual([]);

    await userEvent.type(editor, "new text");
    const write = collectDraftMirrorDirtyWrites(SESSION_HOST_ID).find(
      (item) => item.write.draftId === nextId,
    )?.write;
    if (write?.kind !== "new-chat") throw new Error("expected new-chat write");
    expect(write.portable.content).toEqual(editorDocument());
    expect(JSON.stringify(write.portable.content)).toContain("new text");
    expect(JSON.stringify(write.portable.content)).not.toContain(
      "deleted body",
    );
  });

  it("projects a first host draft after a selection-only action", async () => {
    bindNewChatDraftHost("epic-1", SESSION_HOST_ID);
    await mountModal();
    const editor = screen.getByTestId("composer-editor");
    act(() => {
      editorOf(editor).commands.selectAll();
    });
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({ draftId: null, generation: 0 });

    const hostContent = typed("first host body");
    await applyIncomingDraftDocument(
      newChatDocument(1, hostContent, DEFAULT_NEW_CHAT_DRAFT_ID),
    );
    expect(editorDocument()).toEqual(hostContent);
    expect(collectDraftMirrorDirtyWrites(SESSION_HOST_ID)).toEqual([]);

    await userEvent.type(editor, " typed");
    const write = collectDraftMirrorDirtyWrites(SESSION_HOST_ID).find(
      (item) => item.write.draftId === DEFAULT_NEW_CHAT_DRAFT_ID,
    )?.write;
    if (write?.kind !== "new-chat") throw new Error("expected new-chat write");
    expect(write.portable.content).toEqual(editorDocument());
    expect(JSON.stringify(write.portable.content)).toContain(
      "first host body typed",
    );
  });

  it("applies the host caret when only its workspace changes", async () => {
    const body = typed("same body");
    bindNewChatDraftHost("epic-1", SESSION_HOST_ID);
    await applyIncomingDraftDocument(
      newChatDocument(1, body, DEFAULT_NEW_CHAT_DRAFT_ID),
    );
    await mountModal();
    const handle = testState.editorRef?.current;
    if (handle === null || handle === undefined)
      throw new Error("the modal's editor is not mounted");
    const editor = screen.getByTestId("composer-editor");
    act(() => handle.focusAtEnd("hold-view"));
    expect(editorOf(editor).state.selection.from).not.toBe(1);

    await applyIncomingDraftDocument({
      ...newChatDocument(2, body, DEFAULT_NEW_CHAT_DRAFT_ID),
      workspace: { folders: [], folderInfoByPath: {}, primaryPath: null },
    });

    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.selection,
    ).toEqual({ from: 1, to: 1 });
    expect(editorOf(editor).state.selection.from).toBe(1);
    expect(collectDraftMirrorDirtyWrites(SESSION_HOST_ID)).toEqual([]);
    await userEvent.keyboard("!");
    expect(JSON.stringify(editorDocument())).toContain("!same body");
  });

  it.each(["workspace", "annotation", "document", "document-ack"] as const)(
    "keeps the right body when a local %s edit follows a pending host body",
    async (edit) => {
      const initial = typed("original body");
      const hostBody = typed("accepted body");
      bindNewChatDraftHost("epic-1", SESSION_HOST_ID);
      await applyIncomingDraftDocument(
        newChatDocument(1, initial, DEFAULT_NEW_CHAT_DRAFT_ID),
      );
      await mountModal();
      const editor = testState.editorRef?.current;
      const ready = testState.handleEditorReady;
      if (editor === null || editor === undefined || ready === null)
        throw new Error("expected the modal editor and ready callback");
      const isReady = vi.spyOn(editor, "isReady").mockReturnValue(false);
      await applyIncomingDraftDocument(
        newChatDocument(2, hostBody, DEFAULT_NEW_CHAT_DRAFT_ID),
      );
      expect(editorDocument()).toEqual(initial);
      let expected = hostBody;
      if (edit === "workspace") {
        act(() => {
          useNewConversationModalStore
            .getState()
            .addResolvedFolders(
              "epic-1",
              emptyLandingDraftWorkspaceSnapshot(),
              [
                {
                  path: "/project",
                  name: "project",
                  repoIdentifier: null,
                  hostId: SESSION_HOST_ID,
                },
              ],
            );
        });
      } else if (edit === "annotation") {
        const { payload } = createStubBrowserAnnotationPayloadFor({
          annotationId: "annotation-1",
          tabId: "tab-1",
          sessionId: "session-1",
          comment: "",
        });
        const prior = useAuthStore.getState().contextMetadata;
        try {
          act(() => {
            useAuthStore.setState({
              contextMetadata: { userId: "account-a", username: "account-a" },
            });
            setNewConversationAnnotations("epic-1", "account-a", [
              {
                kind: "browser-annotation",
                ...payload,
                source: {
                  kind: "browser",
                  tabId: payload.tabId,
                  sessionId: payload.sessionId,
                  origin: payload.origin,
                  pageUrl: payload.pageUrl,
                  pageTitle: payload.pageTitle,
                },
                imageFileName: "crop.png",
                imageHash: "a".repeat(64),
              },
            ]);
          });
        } finally {
          act(() => useAuthStore.setState({ contextMetadata: prior }));
        }
      } else {
        act(() => editor.focusAtEnd("hold-view"));
        await userEvent.keyboard("!");
        expected = editorDocument();
        expect(JSON.stringify(expected)).toContain("original body!");
      }
      const generationBeforeReady = editor.draftGeneration();
      if (edit === "document-ack") {
        const patch =
          useNewConversationModalStore.getState().draftPatchesByEpicId[
            "epic-1"
          ];
        if (patch === undefined) throw new Error("expected the local draft");
        act(() =>
          newChatDraftRememberSynced(
            DEFAULT_NEW_CHAT_DRAFT_ID,
            3,
            patch.generation,
          ),
        );
        await applyIncomingDraftDocument({
          ...newChatDocument(4, expected, DEFAULT_NEW_CHAT_DRAFT_ID),
          workspace: { folders: [], folderInfoByPath: {}, primaryPath: null },
        });
      }
      isReady.mockReturnValue(true);
      act(() => ready());
      expect(editorDocument()).toEqual(expected);
      if (edit === "document-ack")
        expect(editor.draftGeneration()).toBe(generationBeforeReady);
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
          ?.content,
      ).toEqual(expected);
      const write = collectDraftMirrorDirtyWrites(SESSION_HOST_ID).find(
        ({ write }) => write.draftId === DEFAULT_NEW_CHAT_DRAFT_ID,
      );
      if (edit === "document-ack") {
        expect(write).toBeUndefined();
      } else {
        if (write === undefined || write.write.kind !== "new-chat")
          throw new Error("expected the new-chat mirror write");
        expect(write.write.portable.content).toEqual(expected);
      }
      isReady.mockRestore();
    },
  );

  it("shows a changed host body after moving the caret, and types into that body", async () => {
    const localContent = typed("local body");
    const hostContent = typed("host body");
    bindNewChatDraftHost("epic-1", SESSION_HOST_ID);
    await applyIncomingDraftDocument(
      newChatDocument(1, localContent, DEFAULT_NEW_CHAT_DRAFT_ID),
    );

    await mountModal();
    const editor = screen.getByTestId("composer-editor");
    const handle = testState.editorRef?.current;
    if (handle === null || handle === undefined)
      throw new Error("the modal's editor is not mounted");
    act(() => handle.focusAtEnd("hold-view"));
    await waitFor(() => {
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
          ?.selection,
      ).not.toEqual({ from: 1, to: 1 });
    });
    await applyIncomingDraftDocument(
      newChatDocument(2, hostContent, DEFAULT_NEW_CHAT_DRAFT_ID),
    );

    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.content,
    ).toEqual(hostContent);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.selection,
    ).toEqual({ from: 1, to: 1 });
    expect(editorDocument()).toEqual(hostContent);
    await userEvent.type(editor, " typed");
    await waitFor(() => {
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
          ?.content,
      ).toEqual(editorDocument());
    });
    expect(JSON.stringify(editorDocument())).toContain("host body typed");
    const nextMirrorWrite = collectDraftMirrorDirtyWrites(SESSION_HOST_ID).find(
      ({ write }) => write.draftId === "mounted-new-chat-draft",
    );
    if (
      nextMirrorWrite === undefined ||
      nextMirrorWrite.write.kind !== "new-chat"
    )
      throw new Error("expected the new-chat mirror write");
    expect(nextMirrorWrite.write).toMatchObject({
      draftId: "mounted-new-chat-draft",
      kind: "new-chat",
      revision: 2,
    });
    expect(nextMirrorWrite.write.portable.content).toEqual(editorDocument());
  });

  it("drops a pending host update when the modal draft id changes before readiness", async () => {
    const originalDraftId = "modal-readiness-original";
    const nextDraftId = "modal-readiness-next";
    const originalBody = typed("original body");
    bindNewChatDraftHost("epic-1", SESSION_HOST_ID);
    await applyIncomingDraftDocument(
      newChatDocument(1, originalBody, originalDraftId),
    );
    await mountModal();
    const editor = testState.editorRef?.current;
    if (editor === null || editor === undefined)
      throw new Error("the modal's editor is not mounted");
    const ready = testState.handleEditorReady;
    if (ready === null)
      throw new Error("expected the modal editor ready callback");
    const isReady = vi.spyOn(editor, "isReady").mockReturnValue(false);

    await applyIncomingDraftDocument(
      newChatDocument(2, typed("pending host body"), originalDraftId),
    );
    expect(editorDocument()).toEqual(originalBody);
    await applyIncomingDraftDocument(
      newChatDocument(1, typed("next draft body"), nextDraftId),
    );
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.draftId,
    ).toBe(nextDraftId);

    isReady.mockReturnValue(true);
    act(() => ready());

    expect(JSON.stringify(editorDocument())).not.toContain("pending host body");
    isReady.mockRestore();
  });
});

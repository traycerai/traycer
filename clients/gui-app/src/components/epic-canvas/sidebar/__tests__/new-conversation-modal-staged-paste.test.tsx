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
import { editorOf } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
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
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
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
import { listDraftsOnHost } from "@/lib/drafts/__tests__/draft-listing-test-support";
import { setMobileApp } from "@/lib/mobile-app";
import { legacyAttachmentGroupContent } from "@/lib/composer/__tests__/legacy-attachment-group-fixtures";
import {
  applyIncomingDraftDocument,
  bindNewChatDraftHost,
  collectDraftMirrorDirtyWrites,
  releaseDraftMirrorSession,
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

function Harness(props: { readonly onSubmitted: () => void }) {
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
                onSubmitted={props.onSubmitted}
              />
            </NewConversationTransientContext.Provider>
          </DialogContent>
        </Dialog>
      </SurfacePresentationBoundary>
    </QueryClientProvider>
  );
}

const TEXT_AND_IMAGE: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        {
          type: "imageAttachment",
          attrs: {
            id: "shot",
            fileName: "shot.png",
            hash: "a".repeat(64),
            b64content: null,
            mimeType: "image/png",
            size: 5,
            byHashEligible: true,
          },
        },
        { type: "text", text: "look at this" },
      ],
    },
  ],
};
const REPORT_PATH = "/Users/me/report.pdf";
const SESSION_HOST_ID = "host-session";
const DEFAULT_NEW_CHAT_DRAFT_ID = "mounted-new-chat-draft";

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function inlineHashImageContent(
  textBefore: string,
  textAfter: string,
  hash: string,
): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: textBefore },
          { type: "imageAttachment", attrs: { hash } },
          { type: "text", text: textAfter },
        ],
      },
    ],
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

async function mountModal(onSubmitted: () => void): Promise<void> {
  render(<Harness onSubmitted={onSubmitted} />);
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
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "account-a", username: "account-a" },
    profile: {
      userId: "account-a",
      userName: "account-a",
      email: "account-a@example.com",
    },
  });
  useNewConversationModalStore.getState().resetForTests();
  setMobileApp(false);
  testState.placementHostId = "host-a";
  testState.localHostId = "host-a";
  testState.client = putOnlyRequester(testState.putBlob);
  testState.putBlob.mockReset();
  testState.putBlob.mockResolvedValue({ ok: true });
  testState.resolveDroppedFilePaths.mockReset();
  testState.resolveDroppedFilePaths.mockResolvedValue([REPORT_PATH]);
  testState.editorRef = null;
  testState.handleEditorReady = null;
  testState.admitsStart.mockReset();
  testState.admitsStart.mockReturnValue(true);
  usePendingSandboxSendStore.setState({ sends: {} });
});

afterEach(() => {
  cleanup();
  resetDraftMirrorCoordinatorForTests();
  useStagedSandboxStore.setState({ bySurface: {} });
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    profile: null,
  });
  useNewConversationModalStore.getState().resetForTests();
  setMobileApp(false);
});

describe("new-conversation modal: a file dropped while a sandbox is staged", () => {
  it("is typed as a path, and not uploaded, when nothing is staged", async () => {
    await mountModal(() => undefined);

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
      await mountModal(() => undefined);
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

describe("new-conversation modal: a Send that asks first", () => {
  it("keeps the text, the image and the modal on the first Send, and sends them once on the second", async () => {
    testState.admitsStart.mockReturnValueOnce(false);
    const onSubmitted = vi.fn();
    await mountModal(onSubmitted);
    stageOnModalSurface(STAGED_NEW_TARGET);
    const input = screen.getByTestId("composer-editor");
    act(() => {
      editorOf(input).commands.setContent(TEXT_AND_IMAGE);
    });
    const written = editorDocument();

    act(() => testState.bodySubmit?.());

    await waitFor(() => expect(testState.admitsStart).toHaveBeenCalledTimes(1));
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(editorDocument()).toEqual(written);
    expect(input.textContent).toContain("look at this");
    expect(onSubmitted).not.toHaveBeenCalled();

    act(() => testState.bodySubmit?.());

    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));
    const sends = Object.values(usePendingSandboxSendStore.getState().sends);
    expect(sends).toHaveLength(1);
    expect(JSON.stringify(sends[0].content)).toContain("look at this");
    expect(JSON.stringify(sends[0].content)).toContain('"fileName":"shot.png"');
    expect(JSON.stringify(sends[0].content)).toContain("a".repeat(64));
  });
});

describe("new-conversation modal mounted editor host updates", () => {
  it("writes the listed replacement from its accepted editor body", async () => {
    const staleDraftId = "mounted-new-chat-stale-a";
    const replacementDraftId = "mounted-new-chat-live-b";
    const staleBody = typed("stale A body");
    const replacementBody = typed("live B body");
    bindNewChatDraftHost("epic-1", SESSION_HOST_ID);
    await listDraftsOnHost(
      [newChatDocument(1, staleBody, staleDraftId)],
      [],
      SESSION_HOST_ID,
    );
    await mountModal(() => undefined);

    const editor = screen.getByTestId("composer-editor");
    expect(editorDocument()).toEqual(staleBody);
    act(() => {
      editorOf(editor).commands.selectAll();
    });
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({
      draftId: staleDraftId,
      content: staleBody,
      generation: 0,
      syncedGeneration: 0,
    });
    expect(collectDraftMirrorDirtyWrites(SESSION_HOST_ID)).toEqual([]);

    releaseDraftMirrorSession(SESSION_HOST_ID);
    await listDraftsOnHost(
      [newChatDocument(2, replacementBody, replacementDraftId)],
      [staleDraftId],
      SESSION_HOST_ID,
    );
    expect(editorDocument()).toEqual(replacementBody);
    expect({
      from: editorOf(editor).state.selection.from,
      to: editorOf(editor).state.selection.to,
    }).toEqual({ from: 1, to: 1 });
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({
      draftId: replacementDraftId,
      content: replacementBody,
      generation: 0,
      syncedGeneration: 0,
    });
    expect(collectDraftMirrorDirtyWrites(SESSION_HOST_ID)).toEqual([]);

    await userEvent.type(editor, " typed");
    const nextWrite = collectDraftMirrorDirtyWrites(SESSION_HOST_ID).find(
      ({ write }) => write.draftId === replacementDraftId,
    );
    if (nextWrite === undefined || nextWrite.write.kind !== "new-chat")
      throw new Error("expected the replacement new-chat mirror write");
    expect(nextWrite.write.portable.content).toEqual(editorDocument());
    expect(JSON.stringify(nextWrite.write.portable.content)).toContain(
      "live B body",
    );
    expect(JSON.stringify(nextWrite.write.portable.content)).toContain("typed");
    expect(JSON.stringify(nextWrite.write.portable.content)).not.toContain(
      "stale A body",
    );
  });

  it("replaces a deleted draft's editor body when the next host draft is empty", async () => {
    bindNewChatDraftHost("epic-1", SESSION_HOST_ID);
    await mountModal(() => undefined);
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
    await mountModal(() => undefined);
    const editor = screen.getByTestId("composer-editor");
    const mountedEditor = editorOf(editor);
    act(() => {
      mountedEditor.commands.selectAll();
    });
    const actualSelection = {
      from: mountedEditor.state.selection.from,
      to: mountedEditor.state.selection.to,
    };
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({
      draftId: null,
      selection: actualSelection,
      generation: 0,
    });

    const hostContent = typed("first host body");
    await applyIncomingDraftDocument(
      newChatDocument(1, hostContent, DEFAULT_NEW_CHAT_DRAFT_ID),
    );
    expect(editorDocument()).toEqual(hostContent);
    expect(collectDraftMirrorDirtyWrites(SESSION_HOST_ID)).toEqual([]);

    const editorHandle = testState.editorRef?.current;
    if (editorHandle === null || editorHandle === undefined)
      throw new Error("the modal's editor is not mounted");
    act(() => editorHandle.focusAtEnd("hold-view"));
    await userEvent.type(editor, " typed", { skipClick: true });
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
    await mountModal(() => undefined);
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
      await mountModal(() => undefined);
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

    await mountModal(() => undefined);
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
    act(() => handle.focusAtEnd("hold-view"));
    await userEvent.type(editor, " typed", { skipClick: true });
    await waitFor(() => {
      const typedHostContent = typed("host body typed");
      expect(editorDocument()).toEqual(typedHostContent);
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
          ?.content,
      ).toEqual(typedHostContent);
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
    const nextBody = typed("next draft body");
    bindNewChatDraftHost("epic-1", SESSION_HOST_ID);
    await applyIncomingDraftDocument(
      newChatDocument(1, originalBody, originalDraftId),
    );
    await mountModal(() => undefined);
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
    await applyIncomingDraftDocument(newChatDocument(1, nextBody, nextDraftId));
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.draftId,
    ).toBe(nextDraftId);

    isReady.mockReturnValue(true);
    act(() => ready());

    expect(editorDocument()).toEqual(nextBody);
    const mountedEditor = screen.getByTestId("composer-editor");
    expect({
      from: editorOf(mountedEditor).state.selection.from,
      to: editorOf(mountedEditor).state.selection.to,
    }).toEqual({ from: 1, to: 1 });
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.selection,
    ).toEqual({ from: 1, to: 1 });
    const editorGenerationAfterReplacement = editor.draftGeneration();
    act(() => ready());
    expect(editorDocument()).toEqual(nextBody);
    expect(editor.draftGeneration()).toBe(editorGenerationAfterReplacement);

    act(() => editor.focusAtEnd("hold-view"));
    await userEvent.type(mountedEditor, " typed", { skipClick: true });
    const nextWrite = collectDraftMirrorDirtyWrites(SESSION_HOST_ID).find(
      ({ write }) => write.draftId === nextDraftId,
    );
    if (nextWrite === undefined || nextWrite.write.kind !== "new-chat")
      throw new Error("expected the replacement new-chat mirror write");
    expect(nextWrite.write.portable.content).toEqual(editorDocument());
    expect(JSON.stringify(nextWrite.write.portable.content)).toContain(
      "next draft body typed",
    );
    expect(JSON.stringify(nextWrite.write.portable.content)).not.toContain(
      "pending host body",
    );
    expect(JSON.stringify(nextWrite.write.portable.content)).not.toContain(
      "original body",
    );
    isReady.mockRestore();
  });

  it("does not restore a previous draft through Undo after a cross-id host replacement", async () => {
    const originalDraftId = "undo-cross-id-original";
    const replacementDraftId = "undo-cross-id-replacement";
    const originalBody = typed("original draft body");
    const editedOriginalBody = typed("original draft body edited");
    const replacementBody = editedOriginalBody;
    bindNewChatDraftHost("epic-1", SESSION_HOST_ID);
    await applyIncomingDraftDocument(
      newChatDocument(1, originalBody, originalDraftId),
    );
    await mountModal(() => undefined);

    const mountedEditor = screen.getByTestId("composer-editor");
    const editorHandle = testState.editorRef?.current;
    if (editorHandle === null || editorHandle === undefined)
      throw new Error("the modal's editor is not mounted");
    act(() => editorHandle.focusAtEnd("hold-view"));
    await userEvent.type(mountedEditor, " edited");
    await waitFor(() => {
      expect(editorDocument()).toEqual(editedOriginalBody);
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
          ?.content,
      ).toEqual(editedOriginalBody);
    });
    expect(editorDocument()).toEqual(editedOriginalBody);
    act(() => {
      expect(editorOf(mountedEditor).commands.undo()).toBe(true);
    });
    expect(editorDocument()).toEqual(originalBody);
    act(() => {
      expect(editorOf(mountedEditor).commands.redo()).toBe(true);
    });
    expect(editorDocument()).toEqual(editedOriginalBody);
    const replacementSelection = {
      from: editorOf(mountedEditor).state.selection.from,
      to: editorOf(mountedEditor).state.selection.to,
    };
    const originalPatch =
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"];
    if (originalPatch === undefined)
      throw new Error("expected the locally edited draft");
    const originalWrite = collectDraftMirrorDirtyWrites(SESSION_HOST_ID).find(
      ({ write }) => write.draftId === originalDraftId,
    );
    if (originalWrite === undefined || originalWrite.write.kind !== "new-chat")
      throw new Error("expected the edited original mirror write");
    expect(originalWrite.write.portable.content).toEqual(editedOriginalBody);
    act(() =>
      newChatDraftRememberSynced(
        originalDraftId,
        originalWrite.write.revision + 1,
        originalPatch.generation,
      ),
    );
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.syncedGeneration,
    ).toBe(originalPatch.generation);
    expect(collectDraftMirrorDirtyWrites(SESSION_HOST_ID)).toEqual([]);

    const replacementDocument = newChatDocument(
      1,
      replacementBody,
      replacementDraftId,
    );
    await applyIncomingDraftDocument({
      ...replacementDocument,
      portable: {
        ...replacementDocument.portable,
        selection: replacementSelection,
      },
    });
    expect(editorDocument()).toEqual(replacementBody);
    expect({
      from: editorOf(mountedEditor).state.selection.from,
      to: editorOf(mountedEditor).state.selection.to,
    }).toEqual(replacementSelection);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({
      draftId: replacementDraftId,
      content: replacementBody,
      selection: replacementSelection,
      generation: originalPatch.generation,
      syncedGeneration: originalPatch.generation,
    });
    expect(collectDraftMirrorDirtyWrites(SESSION_HOST_ID)).toEqual([]);

    act(() => {
      editorOf(mountedEditor).commands.undo();
    });
    expect(editorDocument()).toEqual(replacementBody);
    expect({
      from: editorOf(mountedEditor).state.selection.from,
      to: editorOf(mountedEditor).state.selection.to,
    }).toEqual(replacementSelection);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({
      draftId: replacementDraftId,
      content: replacementBody,
      selection: replacementSelection,
      generation: originalPatch.generation,
      syncedGeneration: originalPatch.generation,
    });
    expect(collectDraftMirrorDirtyWrites(SESSION_HOST_ID)).toEqual([]);
  });

  it("preserves a collapsed Mod+I mark through an equal-body, equal-caret host re-key", async () => {
    const originalDraftId = "italic-cross-id-original";
    const replacementDraftId = "italic-cross-id-replacement";
    const body = typed("body");
    const caret = { from: 3, to: 3 };
    const original = newChatDocument(1, body, originalDraftId);
    bindNewChatDraftHost("epic-1", SESSION_HOST_ID);
    await applyIncomingDraftDocument({
      ...original,
      portable: { ...original.portable, selection: caret },
    });
    await mountModal(() => undefined);

    const mountedEditor = screen.getByTestId("composer-editor");
    const editor = editorOf(mountedEditor);
    act(() => {
      editor.view.focus();
      editor.commands.setTextSelection(caret.from);
    });
    await userEvent.keyboard("{Control>}i{/Control}");
    expect(editor.state.selection.empty).toBe(true);
    expect(
      editor.state.storedMarks?.some((mark) => mark.type.name === "italic"),
    ).toBe(true);

    const replacement = newChatDocument(1, body, replacementDraftId);
    await applyIncomingDraftDocument({
      ...replacement,
      portable: { ...replacement.portable, selection: caret },
    });
    expect(editorDocument()).toEqual(body);
    expect(editor.state.selection).toMatchObject(caret);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({ draftId: replacementDraftId, content: body });

    await userEvent.keyboard("X");
    const inserted = editorDocument();
    const italicCharacter = inserted.content?.[0]?.content?.find(
      (node) => node.type === "text" && node.text === "X",
    );
    expect(italicCharacter?.marks?.map((mark) => mark.type)).toContain(
      "italic",
    );
    const nextWrite = collectDraftMirrorDirtyWrites(SESSION_HOST_ID).find(
      ({ write }) => write.draftId === replacementDraftId,
    );
    if (nextWrite === undefined || nextWrite.write.kind !== "new-chat")
      throw new Error("expected the italic replacement mirror write");
    expect(nextWrite.write.portable.content).toEqual(inserted);
  });

  it("keeps the mounted mobile caret across a hash-only legacy re-key with null selection and persists the next edit", async () => {
    const originalDraftId = "legacy-mobile-cross-id-original";
    const replacementDraftId = "legacy-mobile-cross-id-replacement";
    const body = legacyAttachmentGroupContent("abcdef");
    const original = newChatDocument(1, body, originalDraftId);
    bindNewChatDraftHost("epic-1", SESSION_HOST_ID);
    await applyIncomingDraftDocument({
      ...original,
      portable: { ...original.portable, selection: null },
    });
    setMobileApp(true);
    await mountModal(() => undefined);

    const mountedEditor = screen.getByTestId("composer-editor");
    const editor = editorOf(mountedEditor);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.selection,
    ).toBeNull();
    expect(editor.state.selection.empty).toBe(true);
    const initialLiveCaret = {
      from: editor.state.selection.from,
      to: editor.state.selection.to,
    };
    const parent = editor.state.selection.$from.parent;
    const parentOffset = editor.state.selection.$from.parentOffset;
    const textBeforeCaret = parent.textBetween(0, parentOffset, "", "");
    const textAfterCaret = parent.textBetween(
      parentOffset,
      parent.content.size,
      "",
      "",
    );
    const editorHadFocusBeforeReplacement = editor.view.hasFocus();
    const replacement = newChatDocument(1, body, replacementDraftId);
    await applyIncomingDraftDocument({
      ...replacement,
      portable: { ...replacement.portable, selection: null },
    });
    expect(editor.state.selection).toMatchObject(initialLiveCaret);
    expect(editor.view.hasFocus()).toBe(editorHadFocusBeforeReplacement);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({
      draftId: replacementDraftId,
      selection: null,
    });

    mountedEditor.focus();
    await userEvent.keyboard("X");
    const nextWrite = collectDraftMirrorDirtyWrites(SESSION_HOST_ID).find(
      ({ write }) => write.draftId === replacementDraftId,
    );
    if (nextWrite === undefined || nextWrite.write.kind !== "new-chat")
      throw new Error("expected the legacy replacement mirror write");
    expect(nextWrite.write.portable.content).toEqual(editorDocument());
    const paragraph = nextWrite.write.portable.content.content?.find(
      (node) => node.type === "paragraph",
    );
    expect(
      paragraph?.content
        ?.filter((node) => node.type === "text")
        .map((node) => node.text)
        .join(""),
    ).toBe(`${textBeforeCaret}X${textAfterCaret}`);
    expect(nextWrite.write.portable.selection).toEqual({
      from: editor.state.selection.from,
      to: editor.state.selection.to,
    });
  });

  it("projects only the newest equivalent hash-only legacy re-key when the mounted editor becomes ready", async () => {
    const originalDraftId = "legacy-mobile-ready-a";
    const middleDraftId = "legacy-mobile-ready-b";
    const newestDraftId = "legacy-mobile-ready-c";
    const body = legacyAttachmentGroupContent("abcdef");
    const original = newChatDocument(1, body, originalDraftId);
    bindNewChatDraftHost("epic-1", SESSION_HOST_ID);
    await applyIncomingDraftDocument({
      ...original,
      portable: { ...original.portable, selection: null },
    });
    setMobileApp(true);
    await mountModal(() => undefined);

    const mountedEditor = screen.getByTestId("composer-editor");
    const editor = editorOf(mountedEditor);
    const editorHandle = testState.editorRef?.current;
    const ready = testState.handleEditorReady;
    if (editorHandle === null || editorHandle === undefined || ready === null)
      throw new Error("expected the mounted editor and ready callback");
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.selection,
    ).toBeNull();
    expect(editor.state.selection.empty).toBe(true);
    const initialLiveCaret = {
      from: editor.state.selection.from,
      to: editor.state.selection.to,
    };
    const parent = editor.state.selection.$from.parent;
    const parentOffset = editor.state.selection.$from.parentOffset;
    const textBeforeCaret = parent.textBetween(0, parentOffset, "", "");
    const textAfterCaret = parent.textBetween(
      parentOffset,
      parent.content.size,
      "",
      "",
    );
    const editorHadFocusBeforeReplacement = editor.view.hasFocus();
    const originalEditorBody = editorDocument();
    const editorGenerationBeforeProjection = editorHandle.draftGeneration();
    const isReady = vi.spyOn(editorHandle, "isReady").mockReturnValue(false);
    try {
      for (const draftId of [middleDraftId, newestDraftId]) {
        const incoming = newChatDocument(1, body, draftId);
        await applyIncomingDraftDocument({
          ...incoming,
          portable: { ...incoming.portable, selection: null },
        });
      }
      expect(editorDocument()).toEqual(originalEditorBody);
      expect(editor.state.selection).toMatchObject(initialLiveCaret);
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toMatchObject({
        draftId: newestDraftId,
        selection: null,
      });

      isReady.mockReturnValue(true);
      act(() => ready());
      expect(editorDocument()).toEqual(originalEditorBody);
      expect(editorHandle.draftGeneration()).toBe(
        editorGenerationBeforeProjection + 1,
      );
      expect(editor.state.selection).toMatchObject(initialLiveCaret);
      expect(editor.view.hasFocus()).toBe(editorHadFocusBeforeReplacement);
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toMatchObject({
        draftId: newestDraftId,
        selection: null,
      });
    } finally {
      isReady.mockRestore();
    }

    mountedEditor.focus();
    await userEvent.keyboard("X");
    const nextWrite = collectDraftMirrorDirtyWrites(SESSION_HOST_ID).find(
      ({ write }) => write.draftId === newestDraftId,
    );
    if (nextWrite === undefined || nextWrite.write.kind !== "new-chat")
      throw new Error("expected the newest legacy mirror write");
    expect(nextWrite.write.portable.content).toEqual(editorDocument());
    const paragraph = nextWrite.write.portable.content.content?.find(
      (node) => node.type === "paragraph",
    );
    expect(
      paragraph?.content
        ?.filter((node) => node.type === "text")
        .map((node) => node.text)
        .join(""),
    ).toBe(`${textBeforeCaret}X${textAfterCaret}`);
    expect(nextWrite.write.portable.selection).toEqual({
      from: editor.state.selection.from,
      to: editor.state.selection.to,
    });
  });

  it("preserves a collapsed italic mark when the newest host body returns to the mounted body before readiness", async () => {
    const originalDraftId = "italic-ready-a";
    const middleDraftId = "italic-ready-b";
    const newestDraftId = "italic-ready-c";
    const body = typed("original body");
    const changedBody = typed("changed host body");
    const caret = { from: 4, to: 4 };
    const original = newChatDocument(1, body, originalDraftId);
    bindNewChatDraftHost("epic-1", SESSION_HOST_ID);
    await applyIncomingDraftDocument({
      ...original,
      portable: { ...original.portable, selection: caret },
    });
    await mountModal(() => undefined);

    const mountedEditor = screen.getByTestId("composer-editor");
    const editor = editorOf(mountedEditor);
    const editorHandle = testState.editorRef?.current;
    const ready = testState.handleEditorReady;
    if (editorHandle === null || editorHandle === undefined || ready === null)
      throw new Error("expected the mounted editor and ready callback");
    const mountedA = editorDocument();
    act(() => {
      editor.view.focus();
      editor.commands.setTextSelection(caret.from);
    });
    await userEvent.keyboard("{Control>}i{/Control}");
    expect(editor.state.selection.empty).toBe(true);
    expect(
      editor.state.storedMarks?.some((mark) => mark.type.name === "italic"),
    ).toBe(true);
    const editorGeneration = editorHandle.draftGeneration();
    const isReady = vi.spyOn(editorHandle, "isReady").mockReturnValue(false);
    try {
      const middle = newChatDocument(1, changedBody, middleDraftId);
      await applyIncomingDraftDocument({
        ...middle,
        portable: { ...middle.portable, selection: caret },
      });
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toMatchObject({
        draftId: middleDraftId,
        content: changedBody,
        selection: caret,
      });
      expect(editorDocument()).toEqual(mountedA);
      expect(
        editor.state.storedMarks?.some((mark) => mark.type.name === "italic"),
      ).toBe(true);
      const newest = newChatDocument(1, mountedA, newestDraftId);
      await applyIncomingDraftDocument({
        ...newest,
        portable: { ...newest.portable, selection: caret },
      });
      expect(editorDocument()).toEqual(mountedA);
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toMatchObject({
        draftId: newestDraftId,
        content: mountedA,
        selection: caret,
        generation: 0,
        syncedGeneration: 0,
      });

      isReady.mockReturnValue(true);
      act(() => ready());
      expect(editorDocument()).toEqual(mountedA);
      expect(editor.state.selection).toMatchObject(caret);
      expect(editorHandle.draftGeneration()).toBe(editorGeneration + 1);
      expect(
        editor.state.storedMarks?.some((mark) => mark.type.name === "italic"),
      ).toBe(true);
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toMatchObject({
        draftId: newestDraftId,
        content: mountedA,
        selection: caret,
        generation: 0,
        syncedGeneration: 0,
      });
    } finally {
      isReady.mockRestore();
    }

    await userEvent.keyboard("X");
    const inserted = editorDocument();
    const italicCharacter = inserted.content?.[0]?.content?.find(
      (node) => node.type === "text" && node.text === "X",
    );
    expect(italicCharacter?.marks?.map((mark) => mark.type)).toContain(
      "italic",
    );
    const nextWrite = collectDraftMirrorDirtyWrites(SESSION_HOST_ID).find(
      ({ write }) => write.draftId === newestDraftId,
    );
    if (nextWrite === undefined || nextWrite.write.kind !== "new-chat")
      throw new Error("expected the newest coalesced mirror write");
    expect(nextWrite.write.portable.content).toEqual(inserted);
  });

  it("retains the live caret when a null-selection host body returns to A before readiness", async () => {
    const originalDraftId = "null-selection-ready-a";
    const middleDraftId = "null-selection-ready-b";
    const newestDraftId = "null-selection-ready-c";
    const body = typed("stable host body");
    const changedBody = typed("changed host body");
    const original = newChatDocument(1, body, originalDraftId);
    bindNewChatDraftHost("epic-1", SESSION_HOST_ID);
    await applyIncomingDraftDocument({
      ...original,
      portable: { ...original.portable, selection: null },
    });
    setMobileApp(true);
    await mountModal(() => undefined);

    const mountedEditor = screen.getByTestId("composer-editor");
    const editor = editorOf(mountedEditor);
    const editorHandle = testState.editorRef?.current;
    const ready = testState.handleEditorReady;
    if (editorHandle === null || editorHandle === undefined || ready === null)
      throw new Error("expected the mounted editor and ready callback");
    const liveCaret = {
      from: editor.state.selection.from,
      to: editor.state.selection.to,
    };
    expect(liveCaret).toEqual({ from: 1, to: 1 });
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({
      draftId: originalDraftId,
      selection: null,
      generation: 0,
      syncedGeneration: 0,
    });
    const mountedA = editorDocument();
    const editorGeneration = editorHandle.draftGeneration();
    const isReady = vi.spyOn(editorHandle, "isReady").mockReturnValue(false);
    try {
      const middle = newChatDocument(1, changedBody, middleDraftId);
      await applyIncomingDraftDocument({
        ...middle,
        portable: { ...middle.portable, selection: null },
      });
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toMatchObject({
        draftId: middleDraftId,
        content: changedBody,
        selection: null,
      });
      expect(editorDocument()).toEqual(mountedA);
      expect(editor.state.selection).toMatchObject(liveCaret);

      const newest = newChatDocument(1, mountedA, newestDraftId);
      await applyIncomingDraftDocument({
        ...newest,
        portable: { ...newest.portable, selection: null },
      });
      expect(editorDocument()).toEqual(mountedA);
      expect(editor.state.selection).toMatchObject(liveCaret);
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toMatchObject({
        draftId: newestDraftId,
        content: mountedA,
        selection: null,
        generation: 0,
        syncedGeneration: 0,
      });

      isReady.mockReturnValue(true);
      act(() => ready());
      expect(editorHandle.draftGeneration()).toBe(editorGeneration + 1);
      expect(editorDocument()).toEqual(mountedA);
      expect(editor.state.selection).toMatchObject(liveCaret);
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toMatchObject({
        draftId: newestDraftId,
        content: mountedA,
        selection: null,
        generation: 0,
        syncedGeneration: 0,
      });
      expect(collectDraftMirrorDirtyWrites(SESSION_HOST_ID)).toEqual([]);
    } finally {
      isReady.mockRestore();
    }

    mountedEditor.focus();
    await userEvent.keyboard("X");
    const inserted = editorDocument();
    const nextWrite = collectDraftMirrorDirtyWrites(SESSION_HOST_ID).find(
      ({ write }) => write.draftId === newestDraftId,
    );
    if (nextWrite === undefined || nextWrite.write.kind !== "new-chat")
      throw new Error("expected the newest null-selection mirror write");
    expect(nextWrite.write.portable.content).toEqual(inserted);
    expect(
      inserted.content?.[0]?.content?.find(
        (node) => node.type === "text" && node.text?.includes("X"),
      )?.text,
    ).toBe("Xstable host body");
  });

  it("retains the live caret across an equivalent inline hash-image re-key with omitted defaults", async () => {
    const originalDraftId = "inline-hash-image-a";
    const replacementDraftId = "inline-hash-image-b";
    const hash = "a".repeat(64);
    const body = inlineHashImageContent("left", "right", hash);
    const original = newChatDocument(1, body, originalDraftId);
    bindNewChatDraftHost("epic-1", SESSION_HOST_ID);
    await applyIncomingDraftDocument({
      ...original,
      portable: { ...original.portable, selection: null },
    });
    setMobileApp(true);
    await mountModal(() => undefined);

    const mountedEditor = screen.getByTestId("composer-editor");
    const editor = editorOf(mountedEditor);
    const liveCaret = {
      from: editor.state.selection.from,
      to: editor.state.selection.to,
    };
    expect(liveCaret).toEqual({ from: 1, to: 1 });
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({
      draftId: originalDraftId,
      selection: null,
      generation: 0,
      syncedGeneration: 0,
    });
    const mountedA = editorDocument();
    expect(mountedA).toMatchObject({
      content: [
        {
          content: [
            { type: "text" },
            { type: "imageAttachment", attrs: { hash, b64content: null } },
            { type: "text" },
          ],
        },
      ],
    });
    const replacement = newChatDocument(1, body, replacementDraftId);
    await applyIncomingDraftDocument({
      ...replacement,
      portable: { ...replacement.portable, selection: null },
    });

    expect(editorDocument()).toEqual(mountedA);
    expect(editor.state.selection).toMatchObject(liveCaret);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({
      draftId: replacementDraftId,
      content: body,
      selection: null,
    });

    mountedEditor.focus();
    await userEvent.keyboard("X");
    const inserted = editorDocument();
    expect(inserted).toMatchObject({
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Xleft" },
            { type: "imageAttachment", attrs: { hash } },
            { type: "text", text: "right" },
          ],
        },
      ],
    });
    const nextWrite = collectDraftMirrorDirtyWrites(SESSION_HOST_ID).find(
      ({ write }) => write.draftId === replacementDraftId,
    );
    if (nextWrite === undefined || nextWrite.write.kind !== "new-chat")
      throw new Error("expected the inline-image mirror write");
    expect(nextWrite.write.portable.content).toEqual(inserted);
  });

  it("keeps a live mobile caret through equal-body null-selection replacement", async () => {
    const body = typed("mobile draft body");
    const firstId = "mobile-null-selection-a";
    const nextId = "mobile-null-selection-b";
    const firstDocument = newChatDocument(1, body, firstId);
    bindNewChatDraftHost("epic-1", SESSION_HOST_ID);
    await applyIncomingDraftDocument({
      ...firstDocument,
      portable: { ...firstDocument.portable, selection: null },
    });
    setMobileApp(true);
    await mountModal(() => undefined);

    const mountedEditor = screen.getByTestId("composer-editor");
    const editor = editorOf(mountedEditor);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.selection,
    ).toBeNull();
    expect({
      from: editor.state.selection.from,
      to: editor.state.selection.to,
    }).toEqual({ from: 1, to: 1 });
    const editorHadFocusBeforeReplacement = editor.view.hasFocus();
    const liveCaret = {
      from: editor.state.selection.from,
      to: editor.state.selection.to,
    };

    const nextDocument = newChatDocument(1, body, nextId);
    await applyIncomingDraftDocument({
      ...nextDocument,
      portable: { ...nextDocument.portable, selection: null },
    });
    expect(editorDocument()).toEqual(body);
    expect({
      from: editor.state.selection.from,
      to: editor.state.selection.to,
    }).toEqual(liveCaret);
    expect(editor.view.hasFocus()).toBe(editorHadFocusBeforeReplacement);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({
      draftId: nextId,
      content: body,
      selection: null,
      generation: 0,
      syncedGeneration: 0,
    });

    mountedEditor.focus();
    await userEvent.keyboard("X");
    const expectedBody = typed("Xmobile draft body");
    expect(editorDocument()).toEqual(expectedBody);
    const nextWrite = collectDraftMirrorDirtyWrites(SESSION_HOST_ID).find(
      ({ write }) => write.draftId === nextId,
    );
    if (nextWrite === undefined || nextWrite.write.kind !== "new-chat")
      throw new Error("expected the mobile replacement mirror write");
    expect(nextWrite.write.portable.content).toEqual(editorDocument());
    expect(nextWrite.write.portable.content).toEqual(expectedBody);
    expect(collectDraftMirrorDirtyWrites(SESSION_HOST_ID)).toHaveLength(1);
  });

  it("keeps the live beginning caret when readiness resumes on the newest equal-body null-selection draft", async () => {
    const body = typed("coalesced mobile body");
    const draftA = "mobile-ready-a";
    const draftB = "mobile-ready-b";
    const draftC = "mobile-ready-c";
    const documentA = newChatDocument(1, body, draftA);
    const documentB = newChatDocument(1, body, draftB);
    const documentC = newChatDocument(1, body, draftC);
    bindNewChatDraftHost("epic-1", SESSION_HOST_ID);
    await applyIncomingDraftDocument({
      ...documentA,
      portable: { ...documentA.portable, selection: null },
    });
    setMobileApp(true);
    await mountModal(() => undefined);

    const mountedEditor = screen.getByTestId("composer-editor");
    const editor = editorOf(mountedEditor);
    const editorHandle = testState.editorRef?.current;
    const ready = testState.handleEditorReady;
    if (editorHandle === null || editorHandle === undefined || ready === null)
      throw new Error("expected the mounted editor and ready callback");
    expect(editorDocument()).toEqual(body);
    expect(editor.state.selection.from).toBe(1);
    const editorHadFocusBeforeReplacement = editor.view.hasFocus();
    const liveCaret = {
      from: editor.state.selection.from,
      to: editor.state.selection.to,
    };
    const generationBeforeReplacement = editorHandle.draftGeneration();
    const isReady = vi.spyOn(editorHandle, "isReady").mockReturnValue(false);

    await applyIncomingDraftDocument({
      ...documentB,
      portable: { ...documentB.portable, selection: null },
    });
    await applyIncomingDraftDocument({
      ...documentC,
      portable: { ...documentC.portable, selection: null },
    });
    expect(editorDocument()).toEqual(body);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({
      draftId: draftC,
      content: body,
      selection: null,
      generation: 0,
      syncedGeneration: 0,
    });

    isReady.mockReturnValue(true);
    act(() => ready());
    expect(editorDocument()).toEqual(body);
    expect(editorHandle.draftGeneration()).toBe(
      generationBeforeReplacement + 1,
    );
    expect({
      from: editor.state.selection.from,
      to: editor.state.selection.to,
    }).toEqual(liveCaret);
    expect(editor.view.hasFocus()).toBe(editorHadFocusBeforeReplacement);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.draftId,
    ).toBe(draftC);

    mountedEditor.focus();
    await userEvent.keyboard("X");
    const expectedBody = typed("Xcoalesced mobile body");
    expect(editorDocument()).toEqual(expectedBody);
    const nextWrite = collectDraftMirrorDirtyWrites(SESSION_HOST_ID).find(
      ({ write }) => write.draftId === draftC,
    );
    if (nextWrite === undefined || nextWrite.write.kind !== "new-chat")
      throw new Error("expected the newest new-chat mirror write");
    expect(nextWrite.write.portable.content).toEqual(editorDocument());
    expect(nextWrite.write.portable.content).toEqual(expectedBody);
    expect(collectDraftMirrorDirtyWrites(SESSION_HOST_ID)).toHaveLength(1);
    isReady.mockRestore();
  });

  it("applies a deleted draft's first equal-body host selection when it has no saved caret", async () => {
    const body = typed("deleted draft body");
    const deletedId = "deleted-selection-a";
    const replacementId = "deleted-selection-b";
    const deletedDocument = newChatDocument(1, body, deletedId);
    bindNewChatDraftHost("epic-1", SESSION_HOST_ID);
    setMobileApp(true);
    await applyIncomingDraftDocument(deletedDocument);
    await mountModal(() => undefined);

    const mountedEditor = screen.getByTestId("composer-editor");
    const editor = editorOf(mountedEditor);
    expect(editorDocument()).toEqual(body);
    expect(editor.state.selection.from).toBe(1);
    const editorHadFocusBeforeDelete = editor.view.hasFocus();
    const oldCaret = editor.state.selection.from;
    act(() => applyNewChatHostDelete(deletedId));
    expect(editorDocument()).toEqual(body);
    expect(editor.view.hasFocus()).toBe(editorHadFocusBeforeDelete);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toBeUndefined();

    const replacementDocument = newChatDocument(1, body, replacementId);
    await applyIncomingDraftDocument({
      ...replacementDocument,
      portable: { ...replacementDocument.portable, selection: null },
    });
    expect(editorDocument()).toEqual(body);
    expect(editor.state.selection.from).toBe(editor.state.doc.content.size - 1);
    expect(editor.state.selection.to).toBe(editor.state.doc.content.size - 1);
    expect(editor.state.selection.from).not.toBe(oldCaret);
    expect(editor.view.hasFocus()).toBe(editorHadFocusBeforeDelete);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({
      draftId: replacementId,
      content: body,
      selection: null,
      generation: 0,
      syncedGeneration: 0,
    });
  });
});

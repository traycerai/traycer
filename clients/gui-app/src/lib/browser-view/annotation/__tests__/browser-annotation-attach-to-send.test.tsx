import "../../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { del as idbDel, get as idbGet, set as idbSet } from "idb-keyval";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { BrowserAnnotationCard } from "@/components/chat/composer/browser-annotation-card";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { useChatComposerSubmit } from "@/components/chat/composer/use-chat-composer-submit";
import { attachBrowserAnnotation } from "@/lib/browser-view/annotation/browser-annotation-attach";

import { collectImageAtoms } from "@/lib/composer/image-atoms";
import { createComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";

import { createStubBrowserAnnotationPayloadFor } from "./browser-annotation-fixtures";
import {
  drainImages,
  installIdbWorking,
} from "./browser-annotation-idb-fixtures";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";

const imageStoreMocks = vi.hoisted(() => ({
  sessionImageBytes: vi.fn<(hash: string) => Uint8Array | null>(() => null),
}));

vi.mock("@/lib/composer/landing-image-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/composer/landing-image-store")>();
  return {
    ...actual,
    sessionImageBytes: imageStoreMocks.sessionImageBytes,
  };
});

const idbData = vi.hoisted(() => new Map<string, unknown>());

vi.mock("idb-keyval", async () => {
  // Dynamic import: the factory is hoisted above the static imports, so the
  // fixture binding is not initialized yet when this runs.
  const { createIdbKeyvalMock } =
    await import("@/lib/browser-view/annotation/__tests__/browser-annotation-idb-mock");
  return createIdbKeyvalMock(idbData);
});

const EMPTY_DOC: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

const CHAT_ID = "chat-attach-to-send";
const ANNOTATION_ID = "ann-attach-to-send";
const COMMENT = "Make this hero section pop more, bigger heading";
const IMAGE_FILE_NAME = `browser-annotation-${ANNOTATION_ID}.png`;

let urlCounter = 0;
const createObjectURL = vi.fn(
  (_obj: Blob | MediaSource) => `blob:mock/${++urlCounter}`,
);
const revokeObjectURL = vi.fn((_url: string) => undefined);

function fakeEditor(content: JsonContent): ComposerPromptEditorHandle {
  return {
    isReady: () => true,
    getEditorIncarnation: () => null,
    hasFocus: () => false,
    focus: () => undefined,
    focusAtEnd: () => undefined,
    getJSON: () => content,
    isEmpty: () => false,
    clear: () => undefined,
    setContent: () => undefined,
    syncContent: () => undefined,
    projectHostDraft: () => true,
    resetContent: () => undefined,
    insertFileAttachment: () => false,
    settleFileAttachment: () => false,
    insertImageAttachments: () => undefined,
    insertMentionAttachment: () => false,
    beginPathInsertion: () => null,
    removeImageAttachmentById: () => undefined,
    changeAttachments: () => undefined,
    rewriteImageAttachmentHashById: () => false,
    insertDictatedText: () => undefined,
    insertPlainText: () => undefined,
    draftGeneration: () => 0,
    dismissActiveSuggestion: () => false,
  };
}

function mountSubmit(args: {
  readonly taskId: string;
  readonly editor: ComposerPromptEditorHandle;
  readonly onSubmitMessage: (input: ChatComposerSubmitInput) => boolean;
}) {
  const toolbarStore = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "browser-annotation-attach-to-send",
    values: {
      ultracode: false,
      permission: "supervised",
      selection: {
        harnessId: "codex",
        modelSlug: "gpt-5",
        profileId: null,
      },
      reasoning: "medium",
      serviceTier: "auto",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: null,
  });
  return renderHook(() =>
    useChatComposerSubmit({
      taskId: args.taskId,
      draftAddress: epic1Chat(args.taskId),
      draftStored: true,
      textOnly: false,
      editorRef: { current: args.editor },
      pickerStore: createComposerPickerStore(),
      toolbarStore,
      activeTurnStatus: null,
      steerCapable: false,
      steerEnabled: true,
      steerProtocolSupported: true,
      getActiveTurnForSteer: () => null,
      hasPendingApprovals: false,
      sendDisabled: false,
      sendDisabledHint: null,
      sendNoticeRef: null,
      workspaceBlocked: false,
      imagesUnsupported: false,
      attachmentPreparationPending: false,
      onSubmitMessage: args.onSubmitMessage,
      onSideChat: null,
      targetHostId: null,
      queueEditTargetId: null,
      // The gate is off in these fixtures: they predate it and assert the
      // inline behaviour, which is what `false` preserves exactly.
      supplyFiles: () => null,
      getDraftBlobBridgeSupported: () => false,
    }),
  );
}

beforeEach(async () => {
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
  installIdbWorking(idbData, idbGet, idbSet, idbDel);
  await drainImages();
  vi.clearAllMocks();
  installIdbWorking(idbData, idbGet, idbSet, idbDel);
  imageStoreMocks.sessionImageBytes.mockReset();
  imageStoreMocks.sessionImageBytes.mockReturnValue(null);
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "acct-test", userName: "Test", email: "test@example.test" },
      { userId: "acct-test", username: "test" },
      [],
    );
  useComposerDraftStore.setState({ drafts: {} });
});

afterEach(async () => {
  cleanup();
  await drainImages();
  useComposerDraftStore.setState({ drafts: {} });
  useAuthStore.getState().setSignedOut();
});

describe("browser annotation attach to send", () => {
  it("routes a scripted attach into the chat card and send frame", async () => {
    const stub = createStubBrowserAnnotationPayloadFor({
      annotationId: ANNOTATION_ID,
      tabId: "tab-attach-to-send",
      sessionId: "session-attach-to-send",
      comment: COMMENT,
    });

    const attached = await attachBrowserAnnotation({
      address: epic1Chat(CHAT_ID),
      payload: stub.payload,
      png: stub.png,
    });
    expect(attached.status).toBe("attached");

    const draft =
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(CHAT_ID))];
    expect(draft).toBeDefined();
    if (draft === undefined) {
      throw new Error(`missing draft ${CHAT_ID}`);
    }
    expect(draft.browserAnnotations).toHaveLength(1);
    const record = draft.browserAnnotations[0];
    expect(record.annotationId).toBe(ANNOTATION_ID);
    // A browser attach always stores a crop; only canvas records may omit one.
    const imageHash = record.imageHash;
    if (imageHash === null) {
      throw new Error("browser annotation record has no crop");
    }
    expect(imageHash.length).toBeGreaterThan(0);
    expect(record.imageFileName).toBe(IMAGE_FILE_NAME);

    imageStoreMocks.sessionImageBytes.mockImplementation((hash) => {
      if (hash === imageHash) {
        return stub.png;
      }
      return null;
    });

    render(
      <BrowserAnnotationCard
        locked={false}
        layout="card"
        onOpenPicture={() => undefined}
        record={record}
        onRemove={null}
        imageFetcher={{
          scopeKey: "test-scope",
          fetch: () =>
            Promise.resolve({ bytes: stub.png, mediaType: "image/png" }),
        }}
        sessionObjectUrl={() => null}
        opensIn={null}
        pictureApart={false}
      />,
    );
    expect(screen.getByTestId("browser-annotation-card")).toBeTruthy();
    expect(screen.getByText(COMMENT)).toBeTruthy();

    const submit = vi.fn((_input: ChatComposerSubmitInput) => true);
    const { result } = mountSubmit({
      taskId: CHAT_ID,
      editor: fakeEditor(EMPTY_DOC),
      onSubmitMessage: submit,
    });

    act(() => {
      result.current.submitDraft("enter");
    });

    await waitFor(() => {
      expect(submit).toHaveBeenCalledTimes(1);
    });

    const input = submit.mock.calls[0][0];
    expect(input.attachments).toContainEqual(record);
    const atoms = collectImageAtoms(input.content);
    expect(atoms).toHaveLength(1);
    expect(atoms[0]?.fileName).toBe(IMAGE_FILE_NAME);
    expect(record.imageFileName).toBe(atoms[0]?.fileName);
    expect(imageStoreMocks.sessionImageBytes).toHaveBeenCalledWith(imageHash);
  });
});

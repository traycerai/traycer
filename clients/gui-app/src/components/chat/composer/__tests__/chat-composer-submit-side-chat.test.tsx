import * as landingImages from "@/lib/composer/landing-image-store";
import { createRef, type RefObject } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ChatQueueDeliveryPolicy,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { createComposerPickerStore } from "../picker/composer-picker-store";
import type { ComposerPromptEditorHandle } from "../composer-prompt-editor";
import {
  useChatComposerSubmit,
  type ChatComposerSideChatInput,
  type ComposerFilesSupply,
} from "../use-chat-composer-submit";
import {
  createFakeComposerPromptEditorHandle,
  createPromptTextEditorHandle,
} from "./composer-prompt-editor-handle-fixtures";
import {
  deviceFile,
  docOfDeviceFiles,
  fileComputer,
  type DeviceFile,
} from "@/lib/composer/__tests__/file-computer-fixtures";
import {
  NO_FILES,
  sendableContent,
  type MessageFilesOutcome,
} from "@/lib/composer/message-files";
import { HOST_OWNER_CHANGED_MESSAGE } from "@/lib/host/host-owner";
import {
  installHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import { createComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import type { Attachment } from "@/lib/composer/types";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import {
  answerQueueMove,
  holdQueueMove,
} from "@/stores/chats/pending-queue-moves";
import { moveToComposer } from "@/components/epic-canvas/renderers/queue-move-to-composer";

const toasts = vi.hoisted(() => ({
  error: vi.fn(),
  warning: vi.fn<(line: string) => void>(),
}));

vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: toasts.error,
  reportableWarningToast: toasts.warning,
}));

interface ChatComposerSubmitInput {
  readonly content: JsonContent;
  readonly contentText: string;
  readonly attachments: ReadonlyArray<Attachment>;
  readonly settings: ChatRunSettings;
  readonly deliveryPolicy: ChatQueueDeliveryPolicy;
}

afterEach(() => {
  cleanup();
  useComposerDraftStore.setState({ drafts: {} });
});

function mountSubmit(args: {
  readonly sidePrompt?: boolean;
  readonly taskId: string;
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly onSubmitMessage:
    | ((input: ChatComposerSubmitInput) => boolean)
    | null;
  readonly onSideChat:
    | ((input: ChatComposerSideChatInput) => boolean | Promise<boolean>)
    | null;
  readonly supplyFiles: ComposerFilesSupply;
  readonly targetHostId?: string;
}) {
  const pickerStore = createComposerPickerStore();
  const toolbarStore = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: `side-chat-submit-test-${args.taskId}`,
    values: {
      ultracode: false,
      permission: "supervised",
      selection: {
        harnessId: "claude",
        modelSlug: "claude-sonnet",
        profileId: null,
      },
      reasoning: "medium",
      serviceTier: "",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: null,
  });

  return {
    toolbarStore,
    ...renderHook(() =>
      useChatComposerSubmit({
        taskId: args.taskId,
        sidePrompt: args.sidePrompt,
        draftAddress: epic1Chat(args.taskId),
        draftStored: true,
        textOnly: false,
        editorRef: args.editorRef,
        pickerStore,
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
        onSideChat: args.onSideChat,
        targetHostId: args.targetHostId ?? null,
        queueEditTargetId: null,
        // Disable the blob bridge to exercise inline delivery.
        supplyFiles: args.supplyFiles,
        getDraftBlobBridgeSupported: () => false,
      }),
    ),
  };
}

describe("useChatComposerSubmit: /btw side-chat interception", () => {
  it("routes a leading /btw to onSideChat, clears the draft, and never calls onSubmitMessage", () => {
    const taskId = "task-btw-1";
    const editor = createPromptTextEditorHandle("/btw why is it slow?");
    const clear = vi.fn(editor.clear);
    const handle: ComposerPromptEditorHandle = { ...editor, clear };
    const editorRef = createRef<ComposerPromptEditorHandle | null>();
    editorRef.current = handle;

    const onSubmitMessage = vi.fn((_input: ChatComposerSubmitInput) => true);
    const onSideChat = vi.fn((input: ChatComposerSideChatInput) => {
      expect(input.command).toBe("btw");
      expect(extractPlainTextFromComposerJSONContent(input.content)).toBe(
        "why is it slow?",
      );
      return true;
    });

    const { result } = mountSubmit({
      taskId,
      editorRef,
      onSubmitMessage,
      onSideChat,
      supplyFiles: () => null,
    });

    act(() => {
      result.current.submitDraft("enter");
    });

    expect(onSideChat).toHaveBeenCalledTimes(1);
    expect(onSubmitMessage).not.toHaveBeenCalled();
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it("keeps the draft when onSideChat refuses (returns false)", () => {
    const taskId = "task-btw-2";
    const editor = createPromptTextEditorHandle("/btw why is it slow?");
    const clear = vi.fn(editor.clear);
    const handle: ComposerPromptEditorHandle = { ...editor, clear };
    const editorRef = createRef<ComposerPromptEditorHandle | null>();
    editorRef.current = handle;

    const onSubmitMessage = vi.fn((_input: ChatComposerSubmitInput) => true);
    const onSideChat = vi.fn((_input: ChatComposerSideChatInput) => false);

    const { result } = mountSubmit({
      taskId,
      editorRef,
      onSubmitMessage,
      onSideChat,
      supplyFiles: () => null,
    });

    act(() => {
      result.current.submitDraft("enter");
    });

    expect(onSideChat).toHaveBeenCalledTimes(1);
    expect(onSubmitMessage).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });

  it("falls through to onSubmitMessage untouched when onSideChat is null", () => {
    const taskId = "task-btw-3";
    const editor = createPromptTextEditorHandle("/btw why is it slow?");
    const editorRef = createRef<ComposerPromptEditorHandle | null>();
    editorRef.current = editor;

    const onSubmitMessage = vi.fn((_input: ChatComposerSubmitInput) => true);

    const { result } = mountSubmit({
      taskId,
      editorRef,
      onSubmitMessage,
      onSideChat: null,
      supplyFiles: () => null,
    });

    act(() => {
      result.current.submitDraft("enter");
    });

    expect(onSubmitMessage).toHaveBeenCalledTimes(1);
    expect(onSubmitMessage.mock.calls[0][0].contentText).toBe(
      "/btw why is it slow?",
    );
  });

  it("recognizes the /side alias", () => {
    const taskId = "task-side-1";
    const editor = createPromptTextEditorHandle("/side what about this?");
    const editorRef = createRef<ComposerPromptEditorHandle | null>();
    editorRef.current = editor;

    const onSubmitMessage = vi.fn((_input: ChatComposerSubmitInput) => true);
    const onSideChat = vi.fn((_input: ChatComposerSideChatInput) => true);

    const { result } = mountSubmit({
      taskId,
      editorRef,
      onSubmitMessage,
      onSideChat,
      supplyFiles: () => null,
    });

    act(() => {
      result.current.submitDraft("enter");
    });

    expect(onSideChat).toHaveBeenCalledTimes(1);
    expect(onSubmitMessage).not.toHaveBeenCalled();
  });

  it("does not intercept a near-miss command like /btwx", () => {
    const taskId = "task-btwx-1";
    const editor = createPromptTextEditorHandle("/btwx hello there");
    const editorRef = createRef<ComposerPromptEditorHandle | null>();
    editorRef.current = editor;

    const onSubmitMessage = vi.fn((_input: ChatComposerSubmitInput) => true);
    const onSideChat = vi.fn((_input: ChatComposerSideChatInput) => true);

    const { result } = mountSubmit({
      taskId,
      editorRef,
      onSubmitMessage,
      onSideChat,
      supplyFiles: () => null,
    });

    act(() => {
      result.current.submitDraft("enter");
    });

    expect(onSideChat).not.toHaveBeenCalled();
    expect(onSubmitMessage).toHaveBeenCalledTimes(1);
  });
});

describe("useChatComposerSubmit: an async side chat answering after the draft moved", () => {
  const TASK = "task-btw-late";
  const address = epic1Chat(TASK);
  const doc = (text: string): JsonContent => ({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  });
  const annotation: BrowserAnnotationRecord = {
    kind: "browser-annotation",
    annotationId: "annotation-late",
    source: {
      kind: "canvas",
      artifactId: "canvas-1",
      artifactTitle: "Wiring",
      boardPath: "boards/home.html",
      canvasPage: null,
    },
    capturedAt: 1,
    comment: "",
    counts: { elements: 1, regions: 0, strokes: 0 },
    elements: [],
    imageFileName: "crop.png",
    imageHash: null,
    droppedElementCount: 0,
  };

  it.each([true, false])(
    "a crop makes bare /btw a prompt, destination checked = %s",
    async (sidePrompt) => {
      const editor = createPromptTextEditorHandle("/btw");
      const clear = vi.fn(editor.clear);
      const editorRef = createRef<ComposerPromptEditorHandle | null>();
      editorRef.current = { ...editor, clear };
      const onSideChat = vi.fn(() => true);
      const bytes = vi
        .spyOn(landingImages, "sessionImageBytes")
        .mockReturnValue(new Uint8Array([1, 2, 3]));
      try {
        useComposerDraftStore
          .getState()
          .setSnapshot(address, doc("/btw"), null);
        useComposerDraftStore
          .getState()
          .restoreBrowserAnnotations(address, [
            { ...annotation, imageHash: "crop" },
          ]);
        const { result } = mountSubmit({
          taskId: TASK,
          editorRef,
          sidePrompt,
          onSubmitMessage: null,
          onSideChat,
          supplyFiles: () => null,
        });
        await act(async () => {
          result.current.submitDraft("enter");
          await Promise.resolve();
        });
        expect(bytes).toHaveBeenCalledWith("crop");
        expect(onSideChat).toHaveBeenCalledTimes(sidePrompt ? 1 : 0);
        expect(clear).toHaveBeenCalledTimes(sidePrompt ? 1 : 0);
      } finally {
        bytes.mockRestore();
      }
    },
  );

  /** Presses Send on `/btw ...` with the create still out, then returns the open answer. */
  function pressWithAnswerOut() {
    const answer = Promise.withResolvers<boolean>();
    const editor = createPromptTextEditorHandle("/btw why is it slow?");
    const clear = vi.fn(editor.clear);
    const editorRef = createRef<ComposerPromptEditorHandle | null>();
    editorRef.current = { ...editor, clear };
    useComposerDraftStore
      .getState()
      .setSnapshot(address, doc("/btw why is it slow?"), null);
    const { result, toolbarStore, unmount } = mountSubmit({
      taskId: TASK,
      editorRef,
      onSubmitMessage: null,
      onSideChat: () => answer.promise,
      supplyFiles: () => null,
    });
    act(() => {
      result.current.submitDraft("enter");
    });
    return { answer, clear, editorRef, toolbarStore, unmount };
  }

  it("clears the submitted draft when nothing moved", async () => {
    const { answer, clear } = pressWithAnswerOut();

    await act(async () => {
      answer.resolve(true);
      await answer.promise;
    });

    expect(clear).toHaveBeenCalledTimes(1);
  });

  it("keeps /btw pending while a confirmed Move is added, then preserves A after the delayed clear settles", async () => {
    const { answer, clear } = pressWithAnswerOut();
    const moveContent = doc("A");
    const moveId = "move-during-btw";
    const held = holdQueueMove(
      {
        epicId: address.epicId,
        chatId: address.chatId,
        hostId: "host-a",
        userId: "user-1",
      },
      "queue-A",
      moveId,
      moveToComposer(address, moveContent),
    );
    expect(held).toBe(true);
    expect(clear).not.toHaveBeenCalled();
    answerQueueMove(moveId, true);
    expect(readComposerDraftSnapshot(address).content).toEqual(
      doc("/btw why is it slow?"),
    );

    await act(async () => {
      answer.resolve(true);
      await answer.promise;
    });

    expect(clear).toHaveBeenCalledTimes(1);
    expect(readComposerDraftSnapshot(address).content).toEqual(moveContent);
  });

  it("keeps a confirmed Move and the side question when the editor is replaced before /btw resolves", async () => {
    const { answer, clear, editorRef, unmount } = pressWithAnswerOut();
    const question = doc("/btw why is it slow?");
    const moveContent = doc("A");
    const moveId = "move-during-btw-editor-replacement";
    expect(
      holdQueueMove(
        {
          epicId: address.epicId,
          chatId: address.chatId,
          hostId: "host-a",
          userId: "user-1",
        },
        "queue-A",
        moveId,
        moveToComposer(address, moveContent),
      ),
    ).toBe(true);
    expect(readComposerDraftSnapshot(address).content).toEqual(question);

    answerQueueMove(moveId, true);
    expect(readComposerDraftSnapshot(address).content).toEqual(question);
    unmount();
    const replacementEditor = createPromptTextEditorHandle(
      "/btw why is it slow?",
    );
    const replacementClear = vi.fn(replacementEditor.clear);
    editorRef.current = { ...replacementEditor, clear: replacementClear };
    mountSubmit({
      taskId: TASK,
      editorRef,
      onSubmitMessage: null,
      onSideChat: () => answer.promise,
      supplyFiles: () => null,
    });

    await act(async () => {
      answer.resolve(true);
      await answer.promise;
    });

    expect(clear).not.toHaveBeenCalled();
    expect(replacementClear).not.toHaveBeenCalled();
    expect(readComposerDraftSnapshot(address).content).toEqual({
      type: "doc",
      content: [
        ...(moveContent.content ?? []),
        { type: "paragraph" },
        ...(question.content ?? []),
      ],
    });
  });

  it("clears the submitted draft when a toolbar setting changed after Send", async () => {
    const { answer, clear, toolbarStore } = pressWithAnswerOut();
    act(() => {
      toolbarStore.getState().setReasoning("high");
    });

    await act(async () => {
      answer.resolve(true);
      await answer.promise;
    });

    expect(clear).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "a text edit",
      () =>
        useComposerDraftStore
          .getState()
          .setSnapshot(address, doc("/btw edited"), null),
    ],
    [
      "a new annotation",
      () =>
        useComposerDraftStore
          .getState()
          .restoreBrowserAnnotations(address, [annotation]),
    ],
    [
      "another editor taking over",
      (ref: RefObject<ComposerPromptEditorHandle | null>) => {
        ref.current = createPromptTextEditorHandle("/btw another chat");
      },
    ],
  ])(
    "keeps the draft when the answer arrives after %s",
    async (_label, change) => {
      const { answer, clear, editorRef } = pressWithAnswerOut();
      act(() => {
        change(editorRef);
      });
      const edited = readComposerDraftSnapshot(address);

      await act(async () => {
        answer.resolve(true);
        await answer.promise;
      });

      expect(clear).not.toHaveBeenCalled();
      expect(readComposerDraftSnapshot(address)).toEqual(edited);
    },
  );
});

describe("useChatComposerSubmit: a side chat's files", () => {
  const HOST = "files-host";

  /** `/btw why` with `file` attached, as the editor holds it. */
  function sideQuestion(file: DeviceFile): JsonContent {
    return {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "/btw why is it slow?" }],
        },
        ...(docOfDeviceFiles([file]).content ?? []),
      ],
    };
  }

  function mountSideQuestion(file: DeviceFile, supply: ComposerFilesSupply) {
    const clear = vi.fn();
    const { handle } = createFakeComposerPromptEditorHandle({
      content: sideQuestion(file),
      ready: true,
      selection: null,
      isEmpty: false,
      onFocus: null,
      onClear: clear,
    });
    const editorRef = createRef<ComposerPromptEditorHandle | null>();
    editorRef.current = handle;
    const onSideChat = vi.fn((_input: ChatComposerSideChatInput) => true);
    const { result } = mountSubmit({
      taskId: "task-btw-files",
      editorRef,
      onSubmitMessage: null,
      onSideChat,
      supplyFiles: supply,
    });
    return { result, onSideChat, clear };
  }

  beforeEach(() => {
    toasts.error.mockClear();
  });

  afterEach(() => {
    resetHostConnectionRegistryForTest();
  });

  it("uploads what the computer lacks before the question is asked aside", async () => {
    installHostDirectoryRows([sandboxHostEntry(HOST, null)]);
    const file = await deviceFile("a.csv");
    const computer = fileComputer({
      hostId: HOST,
      files: [file],
      held: [file],
    });
    const { result, onSideChat } = mountSideQuestion(file, computer.supply);

    act(() => {
      result.current.submitDraft("enter");
    });
    await waitFor(() => expect(onSideChat).toHaveBeenCalledTimes(1));

    expect(computer.put).toHaveBeenCalledTimes(1);
    expect(computer.put.mock.invocationCallOrder[0]).toBeLessThan(
      onSideChat.mock.invocationCallOrder[0],
    );
    const asked = onSideChat.mock.calls[0][0];
    expect(sendableContent(asked.content, asked.files)).not.toBeNull();
  });

  it("asks nothing and keeps the draft when a team's computer cannot be given the file", async () => {
    installHostDirectoryRows([
      sandboxHostEntry(HOST, { id: "team-1", name: "Team" }),
    ]);
    const file = await deviceFile("a.csv");
    const computer = fileComputer({ hostId: HOST, files: [file], held: [] });
    const { result, onSideChat, clear } = mountSideQuestion(
      file,
      computer.supply,
    );

    act(() => {
      result.current.submitDraft("enter");
    });
    await waitFor(() => expect(toasts.error).toHaveBeenCalledTimes(1));

    expect(toasts.error.mock.calls[0][0]).toBe("a.csv isn't available.");
    expect(onSideChat).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });
});

describe("useChatComposerSubmit: the computer changes owner while the files go up", () => {
  const HOST = "host-owner-change";
  const PERSONAL = sandboxHostEntry(HOST, null);
  const TEAM = sandboxHostEntry(HOST, { id: "team-1", name: "Team" });
  beforeEach(() => {
    installHostDirectoryRows([PERSONAL]);
    toasts.warning.mockClear();
  });
  afterEach(() => resetHostConnectionRegistryForTest());

  async function submitAcross(text: string, row: typeof PERSONAL) {
    const file = await deviceFile("a.csv");
    const clear = vi.fn();
    const { handle } = createFakeComposerPromptEditorHandle({
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text }] },
          ...(docOfDeviceFiles([file]).content ?? []),
        ],
      },
      ready: true,
      selection: null,
      isEmpty: false,
      onFocus: null,
      onClear: clear,
    });
    const editorRef = createRef<ComposerPromptEditorHandle | null>();
    editorRef.current = handle;
    const files = Promise.withResolvers<MessageFilesOutcome>();
    const sent = vi.fn((_input: ChatComposerSubmitInput) => true);
    const asked = vi.fn((_input: ChatComposerSideChatInput) => true);
    const { result } = mountSubmit({
      taskId: "task-owner-change",
      editorRef,
      onSubmitMessage: sent,
      onSideChat: asked,
      supplyFiles: () => files.promise,
      targetHostId: HOST,
    });
    act(() => result.current.submitDraft("enter"));
    expect(sent.mock.calls.length + asked.mock.calls.length).toBe(0);
    installHostDirectoryRows([row]);
    await act(async () => {
      files.resolve({ kind: "supplied", files: NO_FILES });
      await files.promise;
    });
    return { sent, asked, clear };
  }

  it.each(["hello", "/btw why is it slow?"])(
    "keeps %j in the box, and says why once",
    async (text) => {
      const { sent, asked, clear } = await submitAcross(text, TEAM);
      await waitFor(() => expect(toasts.warning).toHaveBeenCalledTimes(1));
      expect(toasts.warning.mock.calls[0][0]).toBe(HOST_OWNER_CHANGED_MESSAGE);
      expect(sent).not.toHaveBeenCalled();
      expect(asked).not.toHaveBeenCalled();
      expect(clear).not.toHaveBeenCalled();
    },
  );

  it.each(["hello", "/btw why is it slow?"])(
    "sends %j, with the owner of its press, when the owner is the same",
    async (text) => {
      const { sent, asked } = await submitAcross(text, PERSONAL);
      const calls = text.startsWith("/") ? asked : sent;
      await waitFor(() => expect(calls).toHaveBeenCalledTimes(1));
      expect(calls.mock.calls[0][0]).toMatchObject({
        hostOwner: { kind: "user" },
      });
      expect(toasts.warning).not.toHaveBeenCalled();
    },
  );
});

import { createRef, type RefObject } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
} from "../use-chat-composer-submit";
import { createPromptTextEditorHandle } from "./composer-prompt-editor-handle-fixtures";
import { createComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import type { Attachment } from "@/lib/composer/types";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";

/**
 * `/btw` interception inside `useChatComposerSubmit`, modeled on
 * `chat-composer-submit-gate.test.tsx`'s `mountSubmitHook` helper.
 */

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
  readonly taskId: string;
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly onSubmitMessage:
    | ((input: ChatComposerSubmitInput) => boolean)
    | null;
  readonly onSideChat:
    | ((input: ChatComposerSideChatInput) => boolean | Promise<boolean>)
    | null;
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
        openSendTooltip: () => false,
        workspaceBlocked: false,
        imagesUnsupported: false,
        attachmentPreparationPending: false,
        onSubmitMessage: args.onSubmitMessage,
        onSideChat: args.onSideChat,
        targetHostId: null,
        queueEditTargetId: null,
        // The gate is off in these fixtures: they predate it and assert the
        // inline behaviour, which is what `false` preserves exactly.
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
    const { result, toolbarStore } = mountSubmit({
      taskId: TASK,
      editorRef,
      onSubmitMessage: null,
      onSideChat: () => answer.promise,
    });
    act(() => {
      result.current.submitDraft("enter");
    });
    return { answer, clear, editorRef, toolbarStore };
  }

  it("clears the submitted draft when nothing moved", async () => {
    const { answer, clear } = pressWithAnswerOut();

    await act(async () => {
      answer.resolve(true);
      await answer.promise;
    });

    expect(clear).toHaveBeenCalledTimes(1);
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

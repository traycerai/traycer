import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { withAccountStorageLock } from "@/lib/persist/account-storage-lock";
import { phoneDraftRowKey } from "@/lib/persist/phone-draft-journal";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import { Profiler, useMemo, useRef, useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { Editor } from "@tiptap/core";
import { readDisplayedComposerDraftId } from "../composer-displayed-draft";

import {
  composerDraftRememberSynced,
  recordComposerAuthoredEdit,
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { applyIncomingDraftDocument } from "@/lib/drafts/draft-mirror-coordinator";
import {
  docOfFileNodes,
  fileNodeAttrs,
} from "@/lib/composer/__tests__/file-attachment-fixtures";
import { appendImageAttachmentAtoms } from "@/lib/composer/image-atoms";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import { STUB_ANNOTATION_ELEMENT } from "@/lib/browser-view/annotation/__tests__/browser-annotation-fixtures";
import { PaneFocusProbeContext } from "@/components/epic-tabs/pane-visibility-context";
import { resetPrimaryFocusCoordinatorForTests } from "@/lib/focus/primary-focus-coordinator";
import {
  buildQuoteBlockquote,
  appendQuoteToDraft,
} from "../../quote/append-quote-to-draft";

import { requestComposerMention } from "@/lib/composer/composer-mention-request";
import { setDraftLocalEditListener } from "@/lib/drafts/draft-local-edits";
import { chatMention } from "./chat-mention-fixture";
import { useChatComposerDraft } from "../use-chat-composer-draft";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "../composer-prompt-editor";
import { createFakeComposerPromptEditorHandle } from "./composer-prompt-editor-handle-fixtures";
import { ComposerDraftEditorHarness } from "./composer-draft-test-support";
import { composerHostDocument } from "./composer-host-document-fixture";
import { editorOf } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { createComposerPickerStore } from "../picker/composer-picker-store";
import {
  useComposerHashPaste,
  type ComposerFileRoute,
} from "@/hooks/composer/use-composer-paste";
import { ComposerAttachImageButton } from "@/components/home/toolbar/composer-attach-image-button";
import type { IFileDropHost } from "@traycer-clients/shared/platform/runner-host";
import {
  okPut,
  targetFor,
} from "@/lib/composer/__tests__/file-attachment-fixtures";

const NO_FILE_DROPS: IFileDropHost = {
  resolveDroppedFilePaths: () => Promise.resolve([]),
  copyDroppedFilePaths: (paths) => Promise.resolve([...paths]),
  readNativeClipboardFilePaths: () => Promise.resolve([]),
};

function ChatDraftWithAttachHarness(props: {
  readonly chatId: string;
  readonly put: ComposerFileRoute["put"];
  /** Whether the box takes a chip another chat left for it; absent: none. */
  readonly takesMention?: boolean;
  /** The host of the tab: a draft another host owns forks at its first edit. */
  readonly tabHostId?: string;
  readonly onEditorHandle?: (handle: ComposerPromptEditorHandle | null) => void;
}) {
  const { chatId, put, takesMention, tabHostId } = props;
  const [editorReadyTick, setEditorReadyTick] = useState(0);
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  const draft = useChatComposerDraft({
    address: epic1Chat(chatId),
    followsStoredDraft: true,
    hostId: tabHostId ?? "host-1",
    editorRef,
    editorReadyTick,
    takesMention,
    chatTitle: null,
    epicTitle: null,
  });
  const [pickerStore] = useState(() => createComposerPickerStore());
  const route = useMemo<ComposerFileRoute>(
    () => ({
      target: targetFor("host-1"),
      awaitsUpload: true,
      put,
      settleDraft: () => undefined,
    }),
    [put],
  );
  const paste = useComposerHashPaste(editorRef, {
    fileDrops: NO_FILE_DROPS,
    mentionRoots: [],
    fileRoute: route,
    pathsReachTarget: false,
  });

  return (
    <>
      <ComposerPromptEditor
        ref={(instance) => {
          editorRef.current = instance;
          props.onEditorHandle?.(instance);
        }}
        initialContent={draft.initialContent}
        initialSelection={draft.initialSelection}
        pickerStore={pickerStore}
        placeholder="test"
        editorClassName={undefined}
        isActive={false}
        disabled={false}
        slashProviderId="claude"
        hasPastedImageBytes={null}
        ingestPastedComposerImages={null}
        stabilizeImageAttachmentCaret={false}
        onDocumentChange={draft.handleDocumentChange}
        onAuthoredDocumentChange={() => {
          recordComposerAuthoredEdit(epic1Chat(chatId));
        }}
        onSelectionChange={(selection, documentChanged) => {
          draft.handleSelectionChange(selection, documentChanged);
        }}
        onSubmit={() => undefined}
        onPaste={paste.onPaste}
        onDragOver={paste.onDragOver}
        onDrop={paste.onDrop}
        onKeyDown={undefined}
        onFocus={() => undefined}
        onBlur={() => undefined}
        onEditorReady={() => {
          setEditorReadyTick((tick) => tick + 1);
        }}
      />
      <ComposerAttachImageButton
        onAttachImages={paste.attachImageFiles}
        onAttachFiles={paste.attachFiles}
      />
      <span data-testid="attaching-file">{String(paste.isAttachingFiles)}</span>
    </>
  );
}

vi.mock("@/lib/composer/tiptap-json-content", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/composer/tiptap-json-content")>();
  return {
    ...actual,
    extractPlainTextFromComposerJSONContent: vi.fn(
      actual.extractPlainTextFromComposerJSONContent,
    ),
  };
});

beforeEach(() => {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
    profile: {
      userId: "user-1",
      userName: "user-1",
      email: "user-1@example.test",
    },
  });
});

afterEach(() => {
  cleanup();
  useComposerDraftStore.setState({ drafts: {} });
  window.localStorage.clear();
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    profile: null,
  });
  resetPrimaryFocusCoordinatorForTests();
});

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

const EMPTY_DOC: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

const EMPTY_SELECTION = { from: 1, to: 1 } as const;

function fakeHandle(ready: boolean) {
  const { handle, setContent, syncContent, resetContent, markReady } =
    createFakeComposerPromptEditorHandle({
      ready,
      content: doc(""),
      selection: null,
      isEmpty: true,
      onFocus: null,
      onClear: null,
    });
  return {
    handle,
    setContent,
    syncContent,
    resetContent,
    markReady: () => {
      markReady(true);
    },
  };
}

interface BridgeHookProps {
  readonly chatId: string;
  readonly editorRef: { current: ComposerPromptEditorHandle | null };
  readonly editorReadyTick: number;
  readonly awaitingRestoredChat?: boolean;
}

function renderBridgeHook(initial: BridgeHookProps) {
  return renderHook(
    (props: BridgeHookProps) =>
      useChatComposerDraft({
        address: epic1Chat(props.chatId),
        followsStoredDraft: true,
        hostId: "host-1",
        awaitingRestoredChat: props.awaitingRestoredChat,
        editorRef: props.editorRef,
        editorReadyTick: props.editorReadyTick,
        chatTitle: null,
        epicTitle: null,
      }),
    { initialProps: initial },
  );
}

describe("useChatComposerDraft bridge", () => {
  it("opens a migrated phase empty and saves and clears a new draft without touching the old row", async () => {
    const locks = installFakeWebLocks();
    const old = epic1Chat(
      "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation",
    );
    const current = epic1Chat(cloudChatIdOf(old.chatId));
    const stored = (address: typeof old) =>
      window.localStorage.getItem(
        phoneDraftRowKey(
          "traycer-gui-app:composer-drafts-by-task",
          "user-1",
          "drafts",
          stampDraftKey("user-1", chatDraftKey(address)),
        ),
      );
    const reopen = async () => {
      await useComposerDraftStore.persist.rehydrate();
      await withAccountStorageLock(() => undefined);
      return renderBridgeHook({
        chatId: current.chatId,
        editorRef: { current: null },
        editorReadyTick: 0,
      });
    };

    try {
      useComposerDraftStore
        .getState()
        .setSnapshot(old, doc("before migration"), null);
      await withAccountStorageLock(() => undefined);
      const original = stored(old);
      expect(original).toContain("before migration");

      const opened = await reopen();
      expect(opened.result.current.initialContent).toEqual(EMPTY_DOC);
      act(() => {
        opened.result.current.handleDocumentChange(
          doc("new text"),
          EMPTY_SELECTION,
        );
      });
      opened.unmount();
      await withAccountStorageLock(() => undefined);
      expect(stored(current)).toContain("new text");
      expect(stored(old)).toBe(original);

      const edited = await reopen();
      expect(edited.result.current.initialContent).toEqual(doc("new text"));
      act(() => {
        useComposerDraftStore.getState().clearDraft(current);
      });
      edited.unmount();
      await withAccountStorageLock(() => undefined);
      const cleared = await reopen();
      expect(cleared.result.current.initialContent).toEqual(EMPTY_DOC);
      expect(stored(current) ?? "").not.toContain("new text");
      expect(stored(old)).toBe(original);
    } finally {
      locks.restore();
    }
  });

  it("applies a resetEpoch bump immediately when the handle is already ready (normal epoch-change path)", () => {
    const taskId = "task-1";
    const { handle, syncContent } = fakeHandle(true);
    const editorRef = { current: handle as ComposerPromptEditorHandle | null };

    renderBridgeHook({ chatId: taskId, editorRef, editorReadyTick: 1 });

    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(epic1Chat(taskId), doc("quoted"), null);
    });

    expect(syncContent).toHaveBeenCalledTimes(1);
    expect(syncContent).toHaveBeenCalledWith(doc("quoted"), null);
  });

  it("defers an external replaceDraft while the handle is null and applies it exactly once on the editor-ready tick", () => {
    const taskId = "task-2";
    const editorRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };

    const { rerender } = renderBridgeHook({
      chatId: taskId,
      editorRef,
      editorReadyTick: 0,
    });

    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(epic1Chat(taskId), doc("quoted"), null);
    });

    const { handle, syncContent } = fakeHandle(true);
    expect(syncContent).not.toHaveBeenCalled();

    // The editor finishes construction: ComposerPromptEditor fires
    // onEditorReady, which the owner turns into an editorReadyTick bump.
    editorRef.current = handle;
    rerender({ chatId: taskId, editorRef, editorReadyTick: 1 });

    expect(syncContent).toHaveBeenCalledTimes(1);
    expect(syncContent).toHaveBeenCalledWith(doc("quoted"), null);

    // A further rerender with nothing new must not replay the same epoch.
    rerender({ chatId: taskId, editorRef, editorReadyTick: 1 });
    expect(syncContent).toHaveBeenCalledTimes(1);
  });

  it("does not stamp a pending epoch into a not-yet-ready handle (whose methods silently no-op)", () => {
    const taskId = "task-not-ready";
    const { handle, syncContent, markReady } = fakeHandle(false);
    // The handle EXISTS from the owner's first commit - only the editor
    // behind it is still constructing. Applying now would no-op inside the
    // handle and permanently swallow the reset.
    const editorRef = { current: handle as ComposerPromptEditorHandle | null };

    const { rerender } = renderBridgeHook({
      chatId: taskId,
      editorRef,
      editorReadyTick: 0,
    });

    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(epic1Chat(taskId), doc("quoted"), null);
    });
    expect(syncContent).not.toHaveBeenCalled();

    markReady();
    rerender({ chatId: taskId, editorRef, editorReadyTick: 1 });

    expect(syncContent).toHaveBeenCalledTimes(1);
    expect(syncContent).toHaveBeenCalledWith(doc("quoted"), null);
  });

  it("applies exactly once per epoch across repeated external replaceDraft calls (queue-edit / failed-send restore path)", () => {
    const taskId = "task-3";
    const { handle, syncContent } = fakeHandle(true);
    const editorRef = { current: handle as ComposerPromptEditorHandle | null };

    renderBridgeHook({ chatId: taskId, editorRef, editorReadyTick: 1 });

    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(epic1Chat(taskId), doc("first restore"), null);
    });
    expect(syncContent).toHaveBeenCalledTimes(1);
    expect(syncContent).toHaveBeenLastCalledWith(doc("first restore"), null);

    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(epic1Chat(taskId), doc("second restore"), null);
    });
    expect(syncContent).toHaveBeenCalledTimes(2);
    expect(syncContent).toHaveBeenLastCalledWith(doc("second restore"), null);
  });

  /**
   * clearDraft reuses the resetEpoch broadcast. Old clearDraft deleted the
   * map entry, so a sibling composer's Tiptap document kept the just-
   * submitted text (split panes / keep-alive tabs sharing one taskId).
   */
  it("broadcasts clearDraft empty content into every ready sibling composer for the same taskId", () => {
    const taskId = "task-multi-surface";
    const a = fakeHandle(true);
    const b = fakeHandle(true);
    const editorRefA = {
      current: a.handle as ComposerPromptEditorHandle | null,
    };
    const editorRefB = {
      current: b.handle as ComposerPromptEditorHandle | null,
    };

    act(() => {
      useComposerDraftStore
        .getState()
        .setSnapshot(epic1Chat(taskId), doc("queued steer text"), null);
    });

    renderBridgeHook({
      chatId: taskId,
      editorRef: editorRefA,
      editorReadyTick: 1,
    });
    renderBridgeHook({
      chatId: taskId,
      editorRef: editorRefB,
      editorReadyTick: 1,
    });

    act(() => {
      useComposerDraftStore.getState().clearDraft(epic1Chat(taskId));
    });

    // Both surfaces must push empty content into their local Tiptap docs.
    // Old clearDraft deleted the map entry and never called syncContent on B.
    expect(a.syncContent).toHaveBeenCalledWith(EMPTY_DOC, EMPTY_SELECTION);
    expect(b.syncContent).toHaveBeenCalledWith(EMPTY_DOC, EMPTY_SELECTION);
  });

  it("defers clearDraft apply until the handle becomes ready (readiness-deferred empty push)", () => {
    const taskId = "task-clear-deferred";
    const { handle, syncContent, markReady } = fakeHandle(false);
    const editorRef = { current: handle as ComposerPromptEditorHandle | null };

    act(() => {
      useComposerDraftStore
        .getState()
        .setSnapshot(epic1Chat(taskId), doc("stale text"), null);
    });

    const { rerender } = renderBridgeHook({
      chatId: taskId,
      editorRef,
      editorReadyTick: 0,
    });

    act(() => {
      useComposerDraftStore.getState().clearDraft(epic1Chat(taskId));
    });
    // Handle exists but methods no-op until useEditor resolves - must not
    // stamp the epoch yet or the empty content would be swallowed forever.
    expect(syncContent).not.toHaveBeenCalled();

    markReady();
    rerender({ chatId: taskId, editorRef, editorReadyTick: 1 });

    expect(syncContent).toHaveBeenCalledTimes(1);
    expect(syncContent).toHaveBeenCalledWith(EMPTY_DOC, EMPTY_SELECTION);
  });
});

interface QuoteFocusHarnessProps {
  readonly taskId: string;
  readonly isActive: boolean;
  readonly editorRef: { current: ComposerPromptEditorHandle | null };
  readonly selectionRef: {
    current: { readonly from: number; readonly to: number } | null;
  };
}

function QuoteFocusHarness(props: QuoteFocusHarnessProps) {
  return (
    <ComposerDraftEditorHarness
      chatId={props.taskId}
      epicId="epic-1"
      hostId="host-1"
      editorRef={props.editorRef}
      selectionRef={props.selectionRef}
      isActive={props.isActive}
      onReady={null}
    />
  );
}

function nodeSize(node: JsonContent): number {
  if (node.type === "text") return (node.text ?? "").length;
  const children = node.content;
  if (children === undefined) return 1;
  return 2 + children.reduce((sum, child) => sum + nodeSize(child), 0);
}

function docEndPosition(content: JsonContent): number {
  return (content.content ?? []).reduce(
    (sum, child) => sum + nodeSize(child),
    0,
  );
}

describe("appendQuoteToDraft + useChatComposerDraft integration", () => {
  it("preserves focus in the submitting composer when clearDraft broadcasts to a sibling", async () => {
    const taskId = "task-clear-focus";
    const editorRefA: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const editorRefB: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const selectionRefA: {
      current: { readonly from: number; readonly to: number } | null;
    } = { current: null };
    const selectionRefB: {
      current: { readonly from: number; readonly to: number } | null;
    } = { current: null };

    act(() => {
      useComposerDraftStore
        .getState()
        .setSnapshot(epic1Chat(taskId), doc("queued steer text"), null);
    });

    render(
      <>
        <QuoteFocusHarness
          taskId={taskId}
          isActive={false}
          editorRef={editorRefA}
          selectionRef={selectionRefA}
        />
        <QuoteFocusHarness
          taskId={taskId}
          isActive={false}
          editorRef={editorRefB}
          selectionRef={selectionRefB}
        />
      </>,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const handleA = editorRefA.current;
    const handleB = editorRefB.current;
    expect(handleA).not.toBeNull();
    expect(handleB).not.toBeNull();
    if (handleA === null || handleB === null) {
      throw new Error("editor handle missing");
    }

    act(() => {
      handleA.focus();
    });
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });

    const editorDoms = screen.getAllByRole("textbox", { name: "test" });
    expect(editorDoms).toHaveLength(2);
    expect(document.activeElement).toBe(editorDoms[0]);

    act(() => {
      useComposerDraftStore.getState().clearDraft(epic1Chat(taskId));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });

    expect(handleA.getJSON()).toEqual(EMPTY_DOC);
    expect(handleB.getJSON()).toEqual(EMPTY_DOC);
    expect(document.activeElement).toBe(editorDoms[0]);
  });

  it("focuses the mounted editor with the caret at doc end after appending a quote", () => {
    vi.useFakeTimers();
    const taskId = "task-focus";
    const editorRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const selectionRef: {
      current: { readonly from: number; readonly to: number } | null;
    } = { current: null };

    try {
      render(
        <QuoteFocusHarness
          taskId={taskId}
          isActive
          editorRef={editorRef}
          selectionRef={selectionRef}
        />,
      );
      act(() => {
        vi.advanceTimersByTime(100);
      });

      const editorDom = document.querySelector<HTMLElement>(
        "[data-composer-editor]",
      );
      expect(editorDom).not.toBeNull();
      if (editorDom === null) throw new Error("editor element missing");
      editorDom.blur();
      expect(document.activeElement).not.toBe(editorDom);

      const quote = buildQuoteBlockquote({
        text: "quoted",
        fenceLanguage: null,
      });
      act(() => {
        appendQuoteToDraft(epic1Chat(taskId), quote);
      });
      // Advance past the deferred `requestAnimationFrame` focus callback
      // before asserting `document.activeElement`.
      act(() => {
        vi.advanceTimersByTime(100);
      });

      const handle = editorRef.current;
      expect(handle).not.toBeNull();
      if (handle === null) throw new Error("editor handle missing");

      const finalContent = handle.getJSON();
      expect(finalContent).toEqual({
        type: "doc",
        content: [quote, { type: "paragraph" }],
      });

      expect(document.activeElement).toBe(editorDom);

      const expectedEnd = docEndPosition(finalContent);
      expect(selectionRef.current).toEqual({
        from: expectedEnd,
        to: expectedEnd,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    {
      label: "an inactive split partner in the same focused surface",
      partnerIsActive: false,
      partnerPaneFocused: true,
    },
    {
      label: "a stale-active composer in an unfocused pane",
      partnerIsActive: true,
      partnerPaneFocused: false,
    },
  ])(
    "does not steal focus from the active split composer when $label syncs, clears, or resets its draft",
    ({ partnerIsActive, partnerPaneFocused }) => {
      vi.useFakeTimers();
      const chatA = "split-chat-a";
      const chatB = "split-chat-b";
      const editorRefA: { current: ComposerPromptEditorHandle | null } = {
        current: null,
      };
      const editorRefB: { current: ComposerPromptEditorHandle | null } = {
        current: null,
      };
      const selectionRefA: {
        current: { readonly from: number; readonly to: number } | null;
      } = { current: null };
      const selectionRefB: {
        current: { readonly from: number; readonly to: number } | null;
      } = { current: null };
      const flushTimers = (): void => {
        act(() => {
          vi.advanceTimersByTime(100);
        });
      };

      try {
        render(
          <>
            <PaneFocusProbeContext.Provider value={() => true}>
              <QuoteFocusHarness
                taskId={chatA}
                isActive
                editorRef={editorRefA}
                selectionRef={selectionRefA}
              />
            </PaneFocusProbeContext.Provider>
            <PaneFocusProbeContext.Provider value={() => partnerPaneFocused}>
              <QuoteFocusHarness
                taskId={chatB}
                isActive={partnerIsActive}
                editorRef={editorRefB}
                selectionRef={selectionRefB}
              />
            </PaneFocusProbeContext.Provider>
          </>,
        );
        flushTimers();

        const handleA = editorRefA.current;
        const handleB = editorRefB.current;
        expect(handleA).not.toBeNull();
        expect(handleB).not.toBeNull();
        if (handleA === null || handleB === null) {
          throw new Error("editor handle missing");
        }

        act(() => {
          handleA.focus();
        });
        flushTimers();

        const editorDoms = screen.getAllByRole("textbox", { name: "test" });
        expect(editorDoms).toHaveLength(2);
        expect(document.activeElement).toBe(editorDoms[0]);

        act(() => {
          useComposerDraftStore
            .getState()
            .replaceDraft(epic1Chat(chatB), doc("background restore"), null);
        });
        flushTimers();

        expect(handleB.getJSON()).toEqual(doc("background restore"));
        expect(selectionRefB.current).toEqual({ from: 19, to: 19 });
        expect(document.activeElement).toBe(editorDoms[0]);

        act(() => {
          handleB.clear();
        });
        flushTimers();

        expect(handleB.getJSON()).toEqual(EMPTY_DOC);
        expect(document.activeElement).toBe(editorDoms[0]);

        act(() => {
          handleB.resetContent(doc("rehydrated"), null);
        });
        flushTimers();

        expect(handleB.getJSON()).toEqual(doc("rehydrated"));
        expect(document.activeElement).toBe(editorDoms[0]);
      } finally {
        vi.useRealTimers();
      }
    },
  );
});

function typeAtCaret(editor: Editor, text: string): void {
  act(() => {
    editor.view.dispatch(editor.state.tr.insertText(text));
  });
}

/** A focused editor holding "left right", with the caret before "right". */
function mountCaretMidDraft(chatId: string): Editor {
  render(
    <QuoteFocusHarness
      taskId={chatId}
      isActive
      editorRef={{ current: null }}
      selectionRef={{ current: null }}
    />,
  );
  const editor = editorOf(screen.getByRole("textbox", { name: "test" }));
  act(() => {
    editor.view.focus();
  });
  typeAtCaret(editor, "left right");
  act(() => {
    editor.commands.setTextSelection(6);
  });
  expect(document.activeElement).toBe(editor.view.dom);
  return editor;
}

describe("useChatComposerDraft same-draft refresh and replacement", () => {
  it.each([
    {
      label: "the same text with no saved caret",
      hostText: "left right",
      hostSelection: null,
      expected: "left Xright",
    },
    {
      label: "the same text with a stale end caret",
      hostText: "left right",
      hostSelection: { from: 11, to: 11 },
      expected: "left Xright",
    },
    {
      label: "changed text from another writer",
      hostText: "remote text",
      hostSelection: null,
      expected: "remote textX",
    },
  ])(
    "types in the right place after the host sends $label",
    async ({ hostText, hostSelection, expected }) => {
      const address = epic1Chat("task-host-upsert");
      const editor = mountCaretMidDraft(address.chatId);
      const draft = readComposerDraftSnapshot(address);
      const draftId = draft.draftId;
      if (draftId === null) throw new Error("draft id missing");

      await act(async () => {
        composerDraftRememberSynced(draftId, 1, draft.generation, {
          ownerHostId: "host-1",
        });
        await applyIncomingDraftDocument(
          composerHostDocument({
            draftId,
            chatId: address.chatId,
            revision: 2,
            content: doc(hostText),
            selection: hostSelection,
          }),
        );
      });
      expect(readComposerDraftSnapshot(address).hostRevision).toBe(2);
      typeAtCaret(editor, "X");

      expect(editor.getText()).toBe(expected);
    },
  );

  it.each([
    { label: "no caret", selection: null, expected: "left rightX" },
    {
      label: "a requested caret",
      selection: { from: 3, to: 3 },
      expected: "leXft right",
    },
  ])(
    "moves the caret when replaceDraft restores identical text with $label",
    ({ selection, expected }) => {
      const address = epic1Chat("task-same-text-replace");
      const editor = mountCaretMidDraft(address.chatId);

      act(() => {
        useComposerDraftStore
          .getState()
          .replaceDraft(address, doc("left right"), selection);
      });
      typeAtCaret(editor, "X");

      expect(editor.getText()).toBe(expected);
    },
  );
});

describe("same-owner host refresh while the restored edit is provisional", () => {
  async function installHead(chatId: string) {
    const initial = composerHostDocument({
      draftId: `draft-${chatId}`,
      chatId,
      revision: 1,
      content: doc("first synced head"),
      selection: null,
    });
    if (initial.kind !== "chat-composer") {
      throw new Error("expected a chat-composer draft fixture");
    }
    await act(async () => {
      await applyIncomingDraftDocument(initial);
    });
    return {
      initial,
      newer: {
        ...initial,
        revision: 2,
        lastTouchedAt: initial.lastTouchedAt + 1,
        portable: { ...initial.portable, content: doc("newer host head") },
      },
    };
  }

  it("ordinary live typing keeps its dirty content when a newer same-owner revision arrives", async () => {
    const chatId = "same-owner-refresh-live-control";
    const address = epic1Chat(chatId);
    const { initial, newer } = await installHead(chatId);
    const fixture = createFakeComposerPromptEditorHandle({
      ready: true,
      content: initial.portable.content,
      selection: null,
      isEmpty: false,
      onFocus: null,
      onClear: null,
    });
    const { result } = renderBridgeHook({
      chatId,
      editorRef: fixture.editorRef,
      editorReadyTick: 1,
    });

    act(() => {
      fixture.setContent(doc("local words"), { from: 12, to: 12 });
      result.current.handleDocumentChange(doc("local words"), {
        from: 12,
        to: 12,
      });
      recordComposerAuthoredEdit(address);
    });
    await act(async () => {
      await applyIncomingDraftDocument(newer);
    });

    const row = readComposerDraftSnapshot(address);
    expect(row.draftId).toBe(initial.draftId);
    // The editor has not taken the second revision. Its next save must
    // still compare against the first one.
    expect(row.hostRevision).toBe(initial.revision);
    expect(row.content).toEqual(doc("local words"));
    expect(fixture.handle.getJSON()).toEqual(doc("local words"));
  });
});

describe("the displayed id of a foreign composer draft", () => {
  it.each(["current", "superseded"])(
    "follows a fork synchronously only in the editor that changed its %s draft",
    async (version) => {
      const chatId = "foreign-draft-first-edit-display";
      const address = epic1Chat(chatId);
      const content = doc("same text");
      const original = {
        ...composerHostDocument({
          draftId: "foreign-draft-original",
          chatId,
          revision: 1,
          content,
          selection: null,
        }),
        ownerHostId: "host-2",
        adoption: { state: "adopted", hostId: "host-2" } as const,
      };
      await act(async () => {
        await applyIncomingDraftDocument(original);
      });
      function mountEditor() {
        const fixture = createFakeComposerPromptEditorHandle({
          ready: true,
          content,
          selection: null,
          isEmpty: false,
          onFocus: null,
          onClear: null,
        });
        const { result } = renderBridgeHook({
          chatId,
          editorRef: fixture.editorRef,
          editorReadyTick: 1,
        });
        const displayed = () =>
          readDisplayedComposerDraftId(fixture.handle.getEditorIncarnation());
        expect(displayed()).toBe(original.draftId);
        return { result, displayed };
      }
      const edited = mountEditor();
      const sibling = mountEditor();
      act(() => {
        // A sibling can replace the stored id before this editor has applied it.
        const parentId =
          version === "current" ? original.draftId : "newer-foreign-draft";
        if (version === "superseded") {
          useComposerDraftStore.setState((state) => ({
            drafts: {
              ...state.drafts,
              [chatDraftKey(address)]: {
                ...readComposerDraftSnapshot(address),
                draftId: parentId,
                supersedes: original.draftId,
              },
            },
          }));
        }
        edited.result.current.handleDocumentChange(doc("same text!"), {
          from: 11,
          to: 11,
        });
        const fork = readComposerDraftSnapshot(address);
        expect(fork.supersedes).toBe(parentId);
        expect(fork.draftId).not.toBeNull();
        expect(edited.displayed()).toBe(
          version === "current" ? fork.draftId : original.draftId,
        );
        expect(sibling.displayed()).toBe(original.draftId);
      });
    },
  );
});

function draftAnnotation(annotationId: string): BrowserAnnotationRecord {
  return {
    kind: "browser-annotation",
    annotationId,
    tabId: "t-1",
    sessionId: "s-1",
    origin: "https://example.com",
    pageUrl: "https://example.com/",
    pageTitle: "Example Domain",
    source: {
      kind: "browser",
      tabId: "t-1",
      sessionId: "s-1",
      origin: "https://example.com",
      pageUrl: "https://example.com/",
      pageTitle: "Example Domain",
    },
    capturedAt: 1_700_000_000_000,
    comment: "annotate",
    counts: { elements: 1, regions: 0, strokes: 0 },
    elements: [STUB_ANNOTATION_ELEMENT],
    imageFileName: `browser-annotation-${annotationId}.png`,
    imageHash: `hash-${annotationId}`,
    droppedElementCount: 0,
  };
}

describe("useChatComposerDraft browser annotation image gating", () => {
  it("sets draftHasImages when the draft has a browser annotation and no editor images", () => {
    const taskId = "task-ann-images";
    const { handle } = fakeHandle(true);
    const editorRef = { current: handle as ComposerPromptEditorHandle | null };

    act(() => {
      useComposerDraftStore
        .getState()
        .addBrowserAnnotation(epic1Chat(taskId), draftAnnotation("ann-gate"));
    });

    const { result } = renderBridgeHook({
      chatId: taskId,
      editorRef,
      editorReadyTick: 1,
    });

    expect(result.current.draftHasText).toBe(false);
    expect(result.current.draftHasImages).toBe(true);
  });

  it("clears draftHasImages when the last browser annotation is removed", () => {
    const taskId = "task-ann-remove";
    const { handle } = fakeHandle(true);
    const editorRef = { current: handle as ComposerPromptEditorHandle | null };

    act(() => {
      useComposerDraftStore
        .getState()
        .addBrowserAnnotation(epic1Chat(taskId), draftAnnotation("ann-remove"));
    });

    const { result } = renderBridgeHook({
      chatId: taskId,
      editorRef,
      editorReadyTick: 1,
    });
    expect(result.current.draftHasImages).toBe(true);

    act(() => {
      useComposerDraftStore
        .getState()
        .removeBrowserAnnotation(epic1Chat(taskId), "ann-remove");
    });
    expect(result.current.draftHasImages).toBe(false);
  });
});

describe("useChatComposerDraft while the box does not follow the stored draft", () => {
  interface FollowProps {
    readonly follows: boolean;
  }

  function renderFollowing(
    taskId: string,
    editorRef: { current: ComposerPromptEditorHandle | null },
    initial: FollowProps,
  ) {
    return renderHook(
      (props: FollowProps) =>
        useChatComposerDraft({
          address: epic1Chat(taskId),
          followsStoredDraft: props.follows,
          hostId: "host-1",
          editorRef,
          editorReadyTick: 1,
          chatTitle: null,
          epicTitle: null,
        }),
      { initialProps: initial },
    );
  }

  it("starts empty, applies nothing and reads nothing of a row that is there or arrives meanwhile", () => {
    const taskId = "task-not-following";
    const { handle, syncContent } = fakeHandle(true);
    const editorRef = { current: handle as ComposerPromptEditorHandle | null };
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(epic1Chat(taskId), doc("earlier"), null);
      useComposerDraftStore
        .getState()
        .addBrowserAnnotation(epic1Chat(taskId), draftAnnotation("ann-held"));
    });

    const { result } = renderFollowing(taskId, editorRef, { follows: false });

    expect(result.current.initialContent).toEqual(EMPTY_DOC);
    expect(result.current.draftHasText).toBe(false);
    expect(result.current.draftHasImages).toBe(false);
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(epic1Chat(taskId), doc("from another window"), null);
    });
    expect(syncContent).not.toHaveBeenCalled();
    expect(result.current.draftHasText).toBe(false);
  });

  it("shows the row once it starts to follow, though it was there before and never changed, as the box's start so undo stays within it", () => {
    const taskId = "task-starts-following";
    const { handle, syncContent, resetContent } = fakeHandle(true);
    const editorRef = { current: handle as ComposerPromptEditorHandle | null };
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(epic1Chat(taskId), doc("earlier"), null);
    });
    const { result, rerender } = renderFollowing(taskId, editorRef, {
      follows: false,
    });
    expect(resetContent).not.toHaveBeenCalled();

    rerender({ follows: true });

    expect(resetContent).toHaveBeenCalledTimes(1);
    expect(resetContent).toHaveBeenCalledWith(doc("earlier"), null);
    expect(syncContent).not.toHaveBeenCalled();
    expect(result.current.draftHasText).toBe(true);
    rerender({ follows: true });
    expect(resetContent).toHaveBeenCalledTimes(1);
  });

  it("resets nothing for the row an edit makes after the box started to follow with no row, so what was typed stays undoable", () => {
    const taskId = "task-no-row-at-follow";
    const { handle, resetContent } = fakeHandle(true);
    const editorRef = { current: handle as ComposerPromptEditorHandle | null };
    const { rerender } = renderFollowing(taskId, editorRef, {
      follows: false,
    });
    rerender({ follows: true });
    expect(resetContent).not.toHaveBeenCalled();

    act(() => {
      useComposerDraftStore
        .getState()
        .setSnapshot(epic1Chat(taskId), doc("T"), { from: 2, to: 2 });
    });

    expect(resetContent).not.toHaveBeenCalled();
  });

  it("syncs a row stored after it started to follow, and resets nothing, for a box that followed from mount", () => {
    const taskId = "task-follows-from-mount";
    const { handle, syncContent, resetContent } = fakeHandle(true);
    const editorRef = { current: handle as ComposerPromptEditorHandle | null };
    renderFollowing(taskId, editorRef, { follows: true });

    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(epic1Chat(taskId), doc("stored later"), null);
    });

    expect(syncContent).toHaveBeenCalledTimes(1);
    expect(syncContent).toHaveBeenCalledWith(doc("stored later"), null);
    expect(resetContent).not.toHaveBeenCalled();
  });
});

function editableOf(container: HTMLElement): HTMLElement {
  const input = container.querySelector<HTMLElement>("[contenteditable]");
  if (input === null) throw new Error("editor view missing");
  return input;
}

describe("useChatComposerDraft typing", () => {
  it("saves a typed change's content with the caret after it, and a later caret-only move saves the caret", async () => {
    const taskId = "task-typing";
    const editorRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const selectionRef: {
      current: { readonly from: number; readonly to: number } | null;
    } = { current: null };
    const ready = Promise.withResolvers<void>();
    const { container } = render(
      <ComposerDraftEditorHarness
        chatId={taskId}
        epicId="epic-1"
        hostId="host-1"
        editorRef={editorRef}
        selectionRef={selectionRef}
        isActive={false}
        onReady={ready.resolve}
      />,
    );
    await ready.promise;
    const handle = editorRef.current;
    if (handle === null) throw new Error("editor handle missing");

    act(() => {
      handle.insertDictatedText("typed");
    });

    const typedRow = readComposerDraftSnapshot(epic1Chat(taskId));
    expect(typedRow.content).toEqual(handle.getJSON());
    expect(JSON.stringify(typedRow.content)).toContain("typed");
    const editor = editorOf(editableOf(container));
    const { from, to } = editor.state.selection;
    expect(typedRow.selection).toEqual({ from, to });
    expect(from).toBeGreaterThan(1);

    act(() => {
      editor.commands.setTextSelection(2);
    });

    const movedRow = readComposerDraftSnapshot(epic1Chat(taskId));
    expect(movedRow.selection).toEqual({ from: 2, to: 2 });
    expect(movedRow.content).toEqual(typedRow.content);
  });
});

describe("useChatComposerDraft accepted host re-key", () => {
  it("drops a pending file read after an equal-body host re-key while preserving same-id caret echoes", async () => {
    const chatId = "task-toolbar-host-rekey";
    const address = epic1Chat(chatId);
    const content = doc("body");
    const initialSelection = { from: 2, to: 2 };
    const put = okPut();
    const original = composerHostDocument({
      draftId: "chat-draft-toolbar-a",
      chatId,
      revision: 1,
      content,
      selection: initialSelection,
    });
    await act(async () => {
      await applyIncomingDraftDocument(original);
    });

    const { container } = render(
      <ChatDraftWithAttachHarness chatId={chatId} put={put} />,
    );
    const editable = await screen.findByRole("textbox", { name: "test" });
    await waitFor(() => {
      expect(readComposerDraftSnapshot(address).draftId).toBe(original.draftId);
    });
    const editor = editorOf(editable);
    const fileInput =
      container.querySelector<HTMLInputElement>('input[type="file"]');
    if (fileInput === null) throw new Error("toolbar file picker missing");

    const staleRead = Promise.withResolvers<void>();
    const releaseStaleRead = Promise.withResolvers<void>();
    const staleFile = new File(["old draft attachment"], "stale.pdf", {
      type: "application/pdf",
    });
    const readStaleFile = staleFile.arrayBuffer.bind(staleFile);
    Object.defineProperty(staleFile, "arrayBuffer", {
      value: async () => {
        staleRead.resolve();
        await releaseStaleRead.promise;
        return readStaleFile();
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Attach" }));
    fireEvent.change(fileInput, { target: { files: [staleFile] } });
    expect(screen.getByTestId("attaching-file").textContent).toBe("true");
    const replacement = {
      ...composerHostDocument({
        draftId: "chat-draft-toolbar-b",
        chatId,
        revision: 1,
        content,
        selection: initialSelection,
      }),
      supersedes: original.draftId,
    };
    try {
      await staleRead.promise;
      await act(async () => {
        await applyIncomingDraftDocument(replacement);
      });
      await waitFor(() => {
        expect(readComposerDraftSnapshot(address).draftId).toBe(
          replacement.draftId,
        );
        expect(editor.getJSON()).toEqual(content);
      });
    } finally {
      releaseStaleRead.resolve();
    }
    await waitFor(() => {
      expect(screen.getByTestId("attaching-file").textContent).toBe("false");
    });
    expect(JSON.stringify(editor.getJSON())).not.toContain("stale.pdf");
    expect(editor.getJSON()).toEqual(content);
    expect(put).not.toHaveBeenCalled();

    const liveSelection = { from: 4, to: 4 };
    act(() => {
      editor.commands.setTextSelection(liveSelection.from);
    });
    const sameIdRead = Promise.withResolvers<void>();
    const releaseSameIdRead = Promise.withResolvers<void>();
    const sameIdFile = new File(["current draft attachment"], "current.pdf", {
      type: "application/pdf",
    });
    const readSameIdFile = sameIdFile.arrayBuffer.bind(sameIdFile);
    Object.defineProperty(sameIdFile, "arrayBuffer", {
      value: async () => {
        sameIdRead.resolve();
        await releaseSameIdRead.promise;
        return readSameIdFile();
      },
    });
    fireEvent.change(fileInput, { target: { files: [sameIdFile] } });
    expect(screen.getByTestId("attaching-file").textContent).toBe("true");
    try {
      await sameIdRead.promise;
      await act(async () => {
        await applyIncomingDraftDocument(
          composerHostDocument({
            draftId: replacement.draftId,
            chatId,
            revision: 2,
            content,
            selection: initialSelection,
          }),
        );
      });
      expect(readComposerDraftSnapshot(address).hostRevision).toBe(2);
      expect(editor.state.selection.from).toBe(liveSelection.from);
      expect(editor.state.selection.to).toBe(liveSelection.to);
    } finally {
      releaseSameIdRead.resolve();
    }
    await waitFor(() => {
      expect(JSON.stringify(editor.getJSON())).toContain("current.pdf");
    });
    await waitFor(() => expect(put).toHaveBeenCalledOnce());
  });
});

describe("useChatComposerDraft render count", () => {
  function renderCounted() {
    const taskId = "task-render-count";
    const { handle } = fakeHandle(true);
    const editorRef = { current: handle as ComposerPromptEditorHandle | null };
    let commits = 0;
    const view = renderHook(
      () =>
        useChatComposerDraft({
          address: epic1Chat(taskId),
          followsStoredDraft: true,
          hostId: "host-1",
          editorRef,
          editorReadyTick: 1,
          chatTitle: null,
          epicTitle: null,
        }),
      {
        wrapper: ({ children }) => (
          <Profiler
            id="host"
            onRender={() => {
              commits += 1;
            }}
          >
            {children}
          </Profiler>
        ),
      },
    );
    const type = (content: JsonContent, caret: number) => {
      act(() => {
        view.result.current.handleDocumentChange(content, {
          from: caret,
          to: caret,
        });
      });
    };
    return { view, type, commits: () => commits };
  }

  it("re-renders the host only when the draft gains its first text or loses its last, not on later keystrokes", () => {
    const { view, type, commits } = renderCounted();
    expect(view.result.current.draftHasText).toBe(false);

    const first = commits();
    type(doc("a"), 2);
    expect(commits()).toBe(first + 1);
    expect(view.result.current.draftHasText).toBe(true);

    const afterFirst = commits();
    type(doc("ab"), 3);
    type(doc("abc"), 4);
    expect(commits()).toBe(afterFirst);
    expect(view.result.current.draftHasText).toBe(true);

    type(EMPTY_DOC, 1);
    expect(commits()).toBe(afterFirst + 1);
    expect(view.result.current.draftHasText).toBe(false);
  });

  it("reads each fact from the document: text, an image atom, a file attachment, a pending file, the empty paragraph", () => {
    const { view, type } = renderCounted();
    const facts = () => {
      const {
        draftHasText,
        draftHasImages,
        draftHasFiles,
        draftHasPendingFile,
      } = view.result.current;
      return {
        draftHasText,
        draftHasImages,
        draftHasFiles,
        draftHasPendingFile,
      };
    };
    const none = {
      draftHasText: false,
      draftHasImages: false,
      draftHasFiles: false,
      draftHasPendingFile: false,
    };
    expect(facts()).toEqual(none);

    type(doc("text"), 5);
    expect(facts()).toEqual({ ...none, draftHasText: true });

    type(
      appendImageAttachmentAtoms(EMPTY_DOC, [
        {
          id: "img-1",
          fileName: "a.png",
          mimeType: "image/png",
          size: 1,
          b64content: "AA==",
          hash: "h",
        },
      ]),
      2,
    );
    expect(facts()).toEqual({ ...none, draftHasImages: true });

    type(docOfFileNodes([fileNodeAttrs({})]), 2);
    expect(facts()).toEqual({ ...none, draftHasFiles: true });

    type(docOfFileNodes([fileNodeAttrs({ uploadState: "pending" })]), 2);
    expect(facts()).toEqual({
      ...none,
      draftHasFiles: true,
      draftHasPendingFile: true,
    });

    type(EMPTY_DOC, 1);
    expect(facts()).toEqual(none);
  });
});

describe("useChatComposerDraft facts across chats", () => {
  it("reads another chat's document once, however often a different chat's draft changes", async () => {
    const { extractPlainTextFromComposerJSONContent } =
      await import("@/lib/composer/tiptap-json-content");
    const walked = vi.mocked(extractPlainTextFromComposerJSONContent);
    const chatA = epic1Chat("facts-chat-a");
    const chatB = epic1Chat("facts-chat-b");
    const { handle } = fakeHandle(true);
    const editorRef = { current: handle as ComposerPromptEditorHandle | null };
    act(() => {
      useComposerDraftStore
        .getState()
        .setSnapshot(chatB, doc("b has text"), EMPTY_SELECTION);
    });
    const mountFor = (address: typeof chatA) =>
      renderHook(() =>
        useChatComposerDraft({
          address,
          followsStoredDraft: true,
          hostId: "host-1",
          editorRef,
          editorReadyTick: 1,
          chatTitle: null,
          epicTitle: null,
        }),
      );
    const a = mountFor(chatA);
    const b = mountFor(chatB);
    const documentOfB = readComposerDraftSnapshot(chatB).content;
    expect(b.result.current.draftHasText).toBe(true);
    walked.mockClear();

    for (const text of ["a", "ab", "abc"]) {
      act(() => {
        a.result.current.handleDocumentChange(doc(text), { from: 1, to: 1 });
      });
    }

    expect(a.result.current.draftHasText).toBe(true);
    expect(walked.mock.calls.length).toBeGreaterThan(0);
    expect(walked.mock.calls.map(([content]) => content)).not.toContain(
      documentOfB,
    );
    expect(b.result.current.draftHasText).toBe(true);
    expect(b.result.current.draftHasImages).toBe(false);
  });
});

describe("several files picked at once into a box with no draft yet", () => {
  it("attaches every one of them", async () => {
    const put = okPut();
    const { container } = render(
      <ChatDraftWithAttachHarness chatId="task-first-pick" put={put} />,
    );
    const editor = editorOf(
      await screen.findByRole("textbox", { name: "test" }),
    );
    const fileInput =
      container.querySelector<HTMLInputElement>('input[type="file"]');
    if (fileInput === null) throw new Error("toolbar file picker missing");
    const names = ["a.mp3", "b.m4a", "c.mov", "d.pdf"];

    fireEvent.click(screen.getByRole("button", { name: "Attach" }));
    fireEvent.change(fileInput, {
      target: { files: names.map((name) => new File([name], name)) },
    });

    await waitFor(() => {
      expect(screen.getByTestId("attaching-file").textContent).toBe("false");
    });
    const content = JSON.stringify(editor.getJSON());
    expect(names.filter((name) => content.includes(name))).toEqual(names);
    await waitFor(() => expect(put).toHaveBeenCalledTimes(names.length));
  });
});

describe("a chip another chat left, taken while the box is busy or synced", () => {
  it("keeps a file still being read, which uploads once", async () => {
    const chatId = "task-mention-held-file";
    const address = epic1Chat(chatId);
    const put = okPut();
    await act(async () => {
      await applyIncomingDraftDocument(
        composerHostDocument({
          draftId: "chat-draft-held-file",
          chatId,
          revision: 1,
          content: doc("body"),
          selection: { from: 2, to: 2 },
        }),
      );
    });
    const { container } = render(
      <ChatDraftWithAttachHarness chatId={chatId} put={put} takesMention />,
    );
    const editable = await screen.findByRole("textbox", { name: "test" });
    const editor = editorOf(editable);
    const fileInput =
      container.querySelector<HTMLInputElement>('input[type="file"]');
    if (fileInput === null) throw new Error("toolbar file picker missing");
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const held = new File(["held attachment"], "held.pdf", {
      type: "application/pdf",
    });
    const readHeld = held.arrayBuffer.bind(held);
    Object.defineProperty(held, "arrayBuffer", {
      value: async () => {
        reading.resolve();
        await release.promise;
        return readHeld();
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Attach" }));
    fireEvent.change(fileInput, { target: { files: [held] } });
    await reading.promise;

    try {
      act(() => {
        requestComposerMention(address, chatMention("worker-1"));
      });
      await waitFor(() => {
        expect(JSON.stringify(editor.getJSON())).toContain("worker-1");
      });
    } finally {
      release.resolve();
    }

    await waitFor(() => {
      expect(JSON.stringify(editor.getJSON())).toContain("held.pdf");
    });
    expect(JSON.stringify(editor.getJSON())).toContain("worker-1");
    await waitFor(() => expect(put).toHaveBeenCalledOnce());
  });

  it("keeps a file still being read and uploads it once when the draft also holds a browser annotation crop", async () => {
    const chatId = "task-mention-annotation-crop";
    const address = epic1Chat(chatId);
    const put = okPut();
    act(() => {
      useComposerDraftStore
        .getState()
        .addBrowserAnnotation(address, draftAnnotation("ann-crop"));
    });
    const { container } = render(
      <ChatDraftWithAttachHarness chatId={chatId} put={put} takesMention />,
    );
    const editor = editorOf(
      await screen.findByRole("textbox", { name: "test" }),
    );
    const fileInput =
      container.querySelector<HTMLInputElement>('input[type="file"]');
    if (fileInput === null) throw new Error("toolbar file picker missing");
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const held = new File(["held attachment"], "held.pdf", {
      type: "application/pdf",
    });
    const readHeld = held.arrayBuffer.bind(held);
    Object.defineProperty(held, "arrayBuffer", {
      value: async () => {
        reading.resolve();
        await release.promise;
        return readHeld();
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Attach" }));
    fireEvent.change(fileInput, { target: { files: [held] } });
    await reading.promise;

    try {
      act(() => {
        requestComposerMention(address, chatMention("worker-1"));
      });
      await waitFor(() => {
        expect(JSON.stringify(editor.getJSON())).toContain("worker-1");
      });
    } finally {
      release.resolve();
    }

    await waitFor(() => {
      expect(JSON.stringify(editor.getJSON())).toContain("held.pdf");
    });
    expect(JSON.stringify(editor.getJSON())).toContain("worker-1");
    await waitFor(() => expect(put).toHaveBeenCalledOnce());
  });

  it("forks a draft another host owns as the person's own edit and saves it under the fresh id, with no typing", async () => {
    const chatId = "task-mention-synced-fork";
    const address = epic1Chat(chatId);
    const original = composerHostDocument({
      draftId: "chat-draft-synced-a",
      chatId,
      revision: 1,
      content: doc("body"),
      selection: { from: 2, to: 2 },
    });
    await act(async () => {
      await applyIncomingDraftDocument(original);
    });
    const edits: string[] = [];
    setDraftLocalEditListener((draftId) => {
      edits.push(draftId);
    });
    requestComposerMention(address, chatMention("worker-1"));
    let editorHandle: ComposerPromptEditorHandle | null = null;
    try {
      render(
        <ChatDraftWithAttachHarness
          chatId={chatId}
          put={okPut()}
          takesMention
          tabHostId="host-2"
          onEditorHandle={(handle) => {
            editorHandle = handle;
          }}
        />,
      );
      await screen.findByRole("textbox", { name: "test" });
      await waitFor(() => {
        expect(readComposerDraftSnapshot(address).draftId).not.toBe(
          original.draftId,
        );
      });
      const forked = readComposerDraftSnapshot(address);
      expect(forked.supersedes).toBe(original.draftId);
      await waitFor(() => {
        expect(editorHandle).not.toBeNull();
        expect(
          readDisplayedComposerDraftId(
            editorHandle?.getEditorIncarnation() ?? null,
          ),
        ).toBe(forked.draftId);
      });
      // Saved under the fresh id only: the fork and the chip's content each say so.
      expect(edits.length).toBeGreaterThan(0);
      expect(new Set(edits)).toEqual(new Set([forked.draftId]));
    } finally {
      setDraftLocalEditListener(null);
    }
  });
});

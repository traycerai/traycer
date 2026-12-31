/**
 * What a box that takes text only (`textOnly`) sends. A leading `/review this`
 * goes as the text it is, even when "review" is a command the harness lists,
 * and the chat's stored draft is no part of it: a browser annotation its row
 * holds is neither sent nor in the way, and no delivery of it is consulted.
 */
import "../../../../../__tests__/test-browser-apis";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { useChatComposerSubmit } from "@/components/chat/composer/use-chat-composer-submit";
import type { SlashCommand } from "@/lib/composer/types";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import { STUB_ANNOTATION_ELEMENT } from "@/lib/browser-view/annotation/__tests__/browser-annotation-fixtures";
import { createComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";

const deliveries = vi.hoisted(() => ({ consulted: 0 }));
vi.mock("@/lib/drafts/draft-mirror-coordinator", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/drafts/draft-mirror-coordinator")
    >();
  return {
    ...actual,
    captureComposerDraftDeliveries: (
      ...args: Parameters<typeof actual.captureComposerDraftDeliveries>
    ) => {
      deliveries.consulted += 1;
      return actual.captureComposerDraftDeliveries(...args);
    },
  };
});

const ADDRESS = epic1Chat("chat-commands-read");

const ANNOTATION: BrowserAnnotationRecord = {
  kind: "browser-annotation",
  annotationId: "ann-held",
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
  imageFileName: "browser-annotation-ann-held.png",
  imageHash: "hash-ann-held",
  droppedElementCount: 0,
};

const REVIEW: SlashCommand = {
  harnessId: "claude",
  name: "review",
  description: "Review the change",
  argumentHint: null,
  kind: "slash-command",
  metadata: {},
  source: "provider",
  preview: {
    kind: "text",
    primary: "Review the change",
    secondary: null,
    mono: false,
  },
};

const TYPED: JsonContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "/review this" }] },
  ],
};

function fakeEditor(): ComposerPromptEditorHandle {
  return {
    isReady: () => true,
    getEditorIncarnation: () => null,
    hasFocus: () => false,
    focus: () => undefined,
    focusAtEnd: () => undefined,
    getJSON: () => TYPED,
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

const TEXT_ONLY = true;
const READS_COMMANDS = false;

/** Submits "/review this" with "review" a known command; the input sent, or null for none. */
async function submitted(
  textOnly: boolean,
): Promise<ChatComposerSubmitInput | null> {
  const pickerStore = createComposerPickerStore();
  pickerStore.getState().setKnownSlashCommands(new Map([["review", REVIEW]]));
  const toolbarStore = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "commands-read-submit",
    values: {
      ultracode: false,
      permission: "supervised",
      selection: { harnessId: "claude", modelSlug: "sonnet", profileId: null },
      reasoning: "medium",
      serviceTier: "auto",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: null,
  });
  const submit = vi.fn((_input: ChatComposerSubmitInput) => true);
  const { result } = renderHook(() =>
    useChatComposerSubmit({
      taskId: "chat-commands-read",
      draftAddress: ADDRESS,
      draftStored: !textOnly,
      textOnly,
      editorRef: { current: fakeEditor() },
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
      onSubmitMessage: submit,
      onSideChat: null,
      targetHostId: null,
      queueEditTargetId: null,
      supplyFiles: () => null,
      getDraftBlobBridgeSupported: () => false,
    }),
  );
  await act(async () => {
    result.current.submitDraft("enter");
    await Promise.resolve();
  });
  return submit.mock.lastCall?.[0] ?? null;
}

async function sentContent(textOnly: boolean): Promise<JsonContent> {
  const sent = await submitted(textOnly);
  if (sent === null) throw new Error("nothing was sent");
  return sent.content;
}

function leadingNodeTypes(content: JsonContent): string[] {
  return (content.content?.[0]?.content ?? []).map((node) => node.type ?? "");
}

afterEach(() => {
  useComposerDraftStore.setState({ drafts: {} });
  deliveries.consulted = 0;
});

describe("a submitted leading /command", () => {
  it("is sent as text when the box does not read commands, even for a known command", async () => {
    const content = await sentContent(TEXT_ONLY);

    expect(content.content?.[0]?.type).toBe("paragraph");
    expect(leadingNodeTypes(content)).toEqual(["text"]);
    expect(content.content?.[0]?.content?.[0]?.text).toBe("/review this");
  });

  it("becomes the command atom when the box reads commands", async () => {
    const content = await sentContent(READS_COMMANDS);

    expect(leadingNodeTypes(content)[0]).toBe("slashCommand");
    expect(deliveries.consulted).toBeGreaterThan(0);
  });
});

describe("a text-only box's send, with a browser annotation in the chat's stored draft", () => {
  function storeAnnotation(): void {
    useComposerDraftStore.getState().addBrowserAnnotation(ADDRESS, ANNOTATION);
  }

  it("sends the typed text alone: the annotation is not sent, and does not hold the send back", async () => {
    storeAnnotation();

    const sent = await submitted(TEXT_ONLY);

    if (sent === null) throw new Error("nothing was sent");
    expect(sent.contentText).toBe("/review this");
    expect(
      sent.attachments.filter(
        (attachment) => attachment.kind === "browser-annotation",
      ),
    ).toEqual([]);
    expect(sent.restore.browserAnnotations).toEqual([]);
    expect(deliveries.consulted).toBe(0);
    expect(
      readComposerDraftSnapshot(ADDRESS).browserAnnotations.map(
        (record) => record.annotationId,
      ),
    ).toEqual([ANNOTATION.annotationId]);
  });
});

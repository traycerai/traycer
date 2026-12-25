/**
 * What the `/btw` suites that mount the real chat tile share: the task's rows
 * as a bot's or a thread's tile reads them, a computer that makes threads, and
 * the real composer submit hook wired to the tile's own `onSideChat`.
 */
import { expect } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createRef } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRecordSummaryV113 } from "@traycer/protocol/host/epic/chat-records";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  useChatComposerSubmit,
  type ChatComposerSideChatInput,
} from "@/components/chat/composer/use-chat-composer-submit";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { createComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  BRANCH_COMPUTER_METHODS,
  manifestOf,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { createFakeComposerPromptEditorHandle } from "@/components/chat/composer/__tests__/composer-prompt-editor-handle-fixtures";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { submitCapture } from "./chat-tile-queue-edit-captures";
import {
  CHAT_ARTIFACT,
  EPIC_ID,
  QUEUED_CONTENT,
  chatHarness,
  chatIsClassic,
  queuedPromptItem,
  renderChatTile,
  waitForChatTileLoaded,
} from "./chat-tile-queue-edit-harness";

/** The bot a thread's tile belongs to; the tile itself is `CHAT_ARTIFACT`. */
export const BOT_ID = "bot-of-the-thread";
const OWNER_ID = "owner-1";

function chatRow(
  chatId: string,
  overrides: Partial<ChatRecordSummaryV113>,
): ChatRecordSummaryV113 {
  return {
    chatId,
    ownerUserId: OWNER_ID,
    originHostId: CHAT_ARTIFACT.hostId,
    title: "",
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 2,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
    publicId: null,
    ownerEpoch: 0,
    chatKind: "bot",
    ...overrides,
  };
}

/** The tile's computer shakes hands with `epic.createChat` at `1.minor`. */
export function negotiateCreateChat(minor: number): void {
  recordNegotiatedHostManifest(
    CHAT_ARTIFACT.hostId,
    manifestOf(BRANCH_COMPUTER_METHODS, {
      "epic.createChat": { major: 1, minor },
    }),
  );
}

/** What the tile's chat is, to the task's rows: a bot of the viewer's, or a thread of `BOT_ID`. */
export type TileChatKind = "bot" | "thread" | "agent" | "unlabelled";

export function projectTileChatAs(kind: TileChatKind): void {
  const handle = getOpenEpicRegistry().peek(EPIC_ID);
  if (handle === null) throw new Error("the task is not open");
  const state = handle.store.getState();
  const rows: ChatRecordSummaryV113[] =
    kind === "thread"
      ? [
          chatRow(BOT_ID, {}),
          chatRow(CHAT_ARTIFACT.id, {
            chatKind: "thread",
            threadOf: BOT_ID,
            parentChatId: BOT_ID,
          }),
        ]
      : [
          chatRow(CHAT_ARTIFACT.id, {
            chatKind: kind === "unlabelled" ? undefined : kind,
          }),
        ];
  act(() => {
    state.applyChatRecords(rows, state.peekChatIngestSeq());
  });
}

/** Mount the tile as `kind` on a computer at `epic.createChat@1.minor`, and wait for its composer. */
export async function mountSideChatTile(
  kind: TileChatKind,
  createChatMinor: number,
  classicSkin: boolean,
): Promise<() => void> {
  chatHarness.teardown();
  // The queue panel the load waits for is the classic skin's; a bot's own
  // skin draws a waiting message in its transcript. The skin the case asks
  // for is in force once the rows say what the chat is.
  chatIsClassic(true);
  chatHarness.install("owner", [
    queuedPromptItem("queue-untouched", QUEUED_CONTENT),
  ]);
  const { rerender } = renderChatTile();
  await waitForChatTileLoaded();
  negotiateCreateChat(createChatMinor);
  chatIsClassic(classicSkin);
  projectTileChatAs(kind);
  await waitFor(() => {
    expect(submitCapture.onSideChat).not.toBeNull();
  });
  return rerender;
}

/** A paragraph document. */
export function doc(...inline: JsonContent[]): JsonContent {
  return { type: "doc", content: [{ type: "paragraph", content: inline }] };
}

/**
 * The real composer submit hook over `content`, wired to the tile's own
 * `onSideChat`, as the composer wires it. The draft is the document too, so a
 * test reads what the composer still holds.
 */
export function mountComposer(content: JsonContent) {
  /** What the tile answered each submit, a promise while its create is out. */
  const answers: Array<boolean | Promise<boolean>> = [];
  const address = epic1Chat(CHAT_ARTIFACT.id);
  useComposerDraftStore.getState().setSnapshot(address, content, null);
  const editor = createFakeComposerPromptEditorHandle({
    ready: true,
    content,
    selection: null,
    isEmpty: false,
    onFocus: null,
    onClear: null,
  });
  const editorRef = createRef<typeof editor.handle | null>() as {
    current: typeof editor.handle | null;
  };
  editorRef.current = editor.handle;
  const hook = renderHook(() =>
    useChatComposerSubmit({
      taskId: EPIC_ID,
      draftAddress: address,
      draftStored: true,
      textOnly: false,
      editorRef,
      pickerStore: createComposerPickerStore(),
      toolbarStore: createComposerToolbarStore({
        purpose: "run",
        reasoningFallback: "model-default",
        seedKey: "tile-side-chat",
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
      }),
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
      onSubmitMessage: () => true,
      // Read at the call, as the composer's prop is the tile's latest callback.
      onSideChat: (input: ChatComposerSideChatInput) => {
        const onSideChat = submitCapture.onSideChat;
        if (onSideChat === null) throw new Error("tile wired no onSideChat");
        const answer = onSideChat(input);
        answers.push(answer);
        return answer;
      },
      targetHostId: null,
      queueEditTargetId: null,
      supplyFiles: () => null,
      getDraftBlobBridgeSupported: () => false,
    }),
  );
  return {
    address,
    editor,
    submit: () => {
      act(() => {
        hook.result.current.submitDraft("enter");
      });
    },
    /** The composer is taken down, as ending a queue edit replaces it. */
    unmount: () => {
      hook.unmount();
    },
    /** Every answer the tile gave has settled, and the composer has acted on it. */
    settled: async () => {
      await act(async () => {
        await Promise.all(answers.map((answer) => Promise.resolve(answer)));
      });
    },
    /** What the composer still holds: its draft and its editor's document. */
    heldDraft: () => readComposerDraftSnapshot(address).content,
  };
}

/** The task's status lane names the tile's bot as one that could not be checked. */
export function nameBotUnchecked(): void {
  // A chat this window made is the person's whatever its kind; this one was not.
  forgetChatCreatedHere(CHAT_ARTIFACT.id);
  const handle = getOpenEpicRegistry().peek(EPIC_ID);
  if (handle === null) throw new Error("the task is not open");
  act(() => {
    handle.store.setState({
      chatMigration: {
        generation: "generation-1",
        seq: 1,
        result: {
          runId: 1,
          quiet: false,
          outcome: "done",
          reason: null,
          kindlessAreUpdating: false,
          chatCreateReadiness: "ready",
          uncheckedChatIds: [
            {
              ownerUserId: OWNER_ID,
              chatId: CHAT_ARTIFACT.id,
              reason: "no-evidence",
            },
          ],
          setAsideChatIds: [],
          counts: { labelled: 0, unchecked: 1, setAside: 0, waiting: 0 },
        },
        lastFinished: null,
      },
    });
  });
}

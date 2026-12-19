import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useStore } from "zustand";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { CHAT_SETTINGS_OVERRIDE_MASK_KEYS } from "@traycer/protocol/host/epic/unary-schemas";
import { AttachmentStrip } from "@/components/chat/composer/attachments/attachment-strip";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { useComposerPickerItems } from "@/components/chat/composer/picker/use-composer-picker-items";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { ComposerBody } from "@/components/home/composer/composer-body";
import { ActiveHostWorkspaceControls } from "@/components/home/host-workspace-selector/host-workspace-selector";
import { useComposerDictation } from "@/hooks/composer/use-composer-dictation";
import { useTypedPathsReach } from "@/hooks/composer/use-typed-paths-reach";
import {
  mentionRootsFromWorktreeIntent,
  useWorkspaceMentionRoots,
} from "@/hooks/composer/use-workspace-mention-roots";
import { useUltracodeCarrierSupported } from "@/components/home/data/model-ultracode";
import { useComposerToolbarStore } from "@/components/home/hooks/use-composer-toolbar-store";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useChatRunSettings } from "@/hooks/chats/use-chat-run-settings-query";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import {
  useComposerFileRoute,
  useComposerHashPaste,
  composerAttachmentsHoldSend,
} from "@/hooks/composer/use-composer-paste";
import { useComposerPendingImageIngest } from "@/hooks/composer/use-composer-pending-image-ingest";
import { BrowserAnnotationCard } from "@/components/chat/composer/browser-annotation-card";
import { base64ToBytes } from "@/lib/composer/image-base64";
import type { ScopedImageBytesFetcher } from "@/lib/attachments/image-blob-cache";
import { sendsAsQueueOwner } from "@/lib/auth/queued-write-owner";
import { mapWithConcurrency } from "@/lib/map-with-concurrency";
import {
  uploadDraftFile,
  type FileNodeSettle,
} from "@/lib/composer/file-attachment-upload";
import { reinlineRefusedSendContent } from "@/lib/drafts/draft-image-retry-content";
import { openLocalStoreRepair } from "@/stores/local-store/local-store-repair-store";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { NO_LOCAL_SLASH_COMMANDS } from "@/hooks/composer/use-slash-commands";
import {
  useDraftsPutFileBlob,
  usePutFileBlob,
} from "@/hooks/drafts/use-drafts-put-file-blob-mutation";
import { useEpicSendChatDraft } from "@/hooks/epic/use-epic-chat-mutations";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useWritePress, writePressEnded } from "@/hooks/use-write-press";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useWorktreeListBindingsForEpicForClient } from "@/hooks/worktree/use-worktree-list-bindings-for-epic-query";
import {
  canRecoverChatDraft,
  confirmedLaterEditWasRemoved,
  FirstSendValidationError,
  recoverChatDraft,
  finishRecordedReceipt,
  sendChatDraft,
} from "@/lib/bots-in-tasks/first-send";
import { makeChatOpenTileRef } from "@/lib/chats/chat-open-tile-ref";
import {
  buildChatRunSettings,
  chatRunSettingsSeedKey,
} from "@/lib/composer/chat-run-settings";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import {
  containsPendingFileAttachment,
  settleFileNodeInContent,
} from "@/lib/composer/file-attachments";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { buildSubmittedChatJSONContent } from "@/lib/composer/tiptap-json-content";
import { displayTitle } from "@/lib/display-title";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { invalidateBindingListingsExceptHeld } from "@/lib/worktree/pending-epic-create-seeds";
import { deriveWorkspaceMode } from "@/lib/worktree/workspace-mode";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  composerAccountIdOf,
  currentComposerAccountId,
  dropEmptyOpeningSeed,
  EMPTY_COMPOSER_DRAFT,
  readComposerDraftSnapshot,
  retireOpeningComposerDraft,
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useChatComposerDraft } from "@/components/chat/composer/use-chat-composer-draft";
import { useDraftFirstImageFetcher } from "@/lib/attachments/use-draft-image-fetcher";
import { useRegisteredEpicTitle } from "@/lib/epic-selectors";
import { appLogger } from "@/lib/logger";
import {
  readNewBotsDetailedView,
  startNewBotInView,
} from "@/stores/courier/courier-detailed-view-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { ChatDraftTileRef } from "@/stores/epics/canvas/types";
import {
  changeChatDraft,
  handOverChatDraftBody,
  readChatDraft,
  recordDraftPick,
  useChatDrafts,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";

interface TileProps {
  node: ChatDraftTileRef;
  epicId: string;
  isActive: boolean;
}

export function ChatDraftTile(props: TileProps) {
  const userId = useAuthStore(composerAccountIdOf);
  const hostId = useTabHostId();
  const { id } = props.node;
  const draft = useChatDrafts((s) => s.get(id));
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    if (!userId) return;
    void readChatDraft(userId, id)
      .then((value) => setFailed(!value))
      .catch(() => setFailed(true));
  }, [id, userId]);
  useEffect(load, [load]);
  const usable =
    draft !== undefined &&
    draft.userId === userId &&
    draft.hostId === hostId &&
    draft.epicId === props.epicId;
  const receiptToken =
    usable && draft.pendingBodySettlement !== undefined
      ? draft.token
      : undefined;
  const settleReceipt = useCallback(() => {
    if (receiptToken === undefined) return;
    const current = useChatDrafts.getState().get(id);
    if (
      current === undefined ||
      current.userId !== userId ||
      current.token !== receiptToken ||
      current.pendingBodySettlement === undefined
    )
      return;
    void finishRecordedReceipt(current).then(
      () => setFailed(false),
      () => setFailed(true),
    );
  }, [id, receiptToken, userId]);
  useEffect(settleReceipt, [settleReceipt]);
  // Another device sent it: the chat exists, so this tab becomes the chat.
  const chatExists = useEpicStore(
    (s) => draft !== undefined && Object.hasOwn(s.chats.byId, draft.chatId),
  );
  if (!usable) {
    return (
      <div className="p-4">
        {failed || !userId ? (
          <>
            This local draft isn't available for this account.{" "}
            <Button onClick={load}>Retry</Button>
          </>
        ) : (
          "Opening draft…"
        )}
      </div>
    );
  }
  if (draft.pendingBodySettlement !== undefined) {
    return (
      <div className="p-4">
        {failed ? (
          <>
            Couldn’t finish opening this draft.{" "}
            <Button
              onClick={() => {
                setFailed(false);
                settleReceipt();
              }}
            >
              Retry
            </Button>
          </>
        ) : (
          "Opening draft…"
        )}
      </div>
    );
  }
  const confirmedChatId =
    draft.destination ??
    (chatExists && draft.submission === null ? draft.chatId : null);
  return confirmedChatId === null ? (
    <OpeningDraftBody
      key={`${draft.userId}:${draft.id}`}
      draft={draft}
      active={props.isActive}
    />
  ) : (
    <ConfirmedDraft draft={draft} chatId={confirmedChatId} />
  );
}

function OpeningDraftBody({
  draft,
  active,
}: {
  draft: ChatDraft;
  active: boolean;
}) {
  const [handedOver, setHandedOver] = useState(false);
  useEffect(() => {
    let live = true;
    void handOverChatDraftBody(draft)
      .catch(() =>
        appLogger.warn("[chat-draft] hand-over to the synced draft failed", {
          operation: "hand-over",
        }),
      )
      .finally(() => {
        if (live && currentComposerAccountId() === draft.userId) {
          setHandedOver(true);
        }
      });
    return () => {
      live = false;
    };
  }, [draft]);
  return handedOver ? (
    <DraftEditor draft={draft} active={active} />
  ) : (
    <div className="p-4">Opening draft…</div>
  );
}

function ConfirmedDraft({
  draft,
  chatId,
}: {
  draft: ChatDraft;
  chatId: string;
}) {
  const queryClient = useQueryClient();
  const row = useEpicStore((s) =>
    Object.hasOwn(s.chats.byId, chatId) ? s.chats.byId[chatId] : null,
  );
  const refresh = useCallback(() => {
    invalidateEpicChatRecords(queryClient, draft.hostId);
    invalidateBindingListingsExceptHeld(queryClient, draft.hostId);
  }, [draft.hostId, queryClient]);
  useEffect(refresh, [refresh]);
  useEffect(() => {
    if (
      draft.issue !== null ||
      !row?.ownedByViewer ||
      row.hostId !== draft.hostId ||
      row.archivedAt !== null ||
      row.pendingMove ||
      currentComposerAccountId() !== draft.userId
    )
      return;
    if (!draft.thread) startNewBotInView(chatId, readNewBotsDetailedView());
    void adoptChat(draft, chatId, row.title, row.userId);
  }, [row, chatId, draft]);
  if (
    draft.issue?.code === "unsent" &&
    row?.ownedByViewer &&
    row.hostId === draft.hostId &&
    row.archivedAt === null &&
    !row.pendingMove
  ) {
    return <UnsentEdit draft={draft} />;
  }
  return (
    <div className="p-4">
      {draft.issue?.message ?? "Opening conversation…"}{" "}
      <Button onClick={refresh}>Refresh</Button>
    </div>
  );
}

function hasPendingRecovery(draft: ChatDraft): boolean {
  return (
    draft.transfer !== null ||
    (draft.destination !== null && draft.issue?.code === "unsent")
  );
}

function useDestinationComposerEmpty(
  address: ChatDraftAddress | null,
): boolean {
  return useComposerDraftStore((s) => {
    if (!address) return false;
    const prior = selectComposerDraft(s.drafts, address);
    return (
      prior === undefined ||
      (prior.draftId === null &&
        prior.browserAnnotations.length === 0 &&
        isEmptyLandingDraftContent(prior.content))
    );
  });
}

function useTransferTargetReady(draft: ChatDraft): boolean {
  const transferEpicId = draft.transfer?.epicId ?? null;
  const transferChatId = draft.transfer?.chatId ?? null;
  const { userId, hostId } = draft;
  const subscribe = useCallback(
    (listener: () => void): (() => void) => {
      if (transferEpicId === null) return () => undefined;
      const registry = getOpenEpicRegistry();
      let unsubscribeStore: (() => void) | null = null;
      const bindStore = () => {
        unsubscribeStore?.();
        const handle = registry.peek(transferEpicId);
        unsubscribeStore = handle ? handle.store.subscribe(listener) : null;
      };
      bindStore();
      const unsubscribeRegistry = registry.subscribe(() => {
        bindStore();
        listener();
      });
      const unsubscribeAuth = useAuthStore.subscribe(listener);
      return () => {
        unsubscribeAuth();
        unsubscribeRegistry();
        unsubscribeStore?.();
      };
    },
    [transferEpicId],
  );
  const getSnapshot = useCallback((): boolean => {
    if (transferEpicId === null || transferChatId === null) return false;
    return canRecoverChatDraft(
      { userId, hostId },
      { epicId: transferEpicId, chatId: transferChatId },
    );
  }, [hostId, transferChatId, transferEpicId, userId]);
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

function useRecoverDraft(draft: ChatDraft) {
  const client = useTabHostClient();
  const put = usePutFileBlob(useDraftsPutFileBlob());
  const takePress = useWritePress();
  const { take, holder } = useWriteSlot<"move">();
  const draftRef = useRef(draft);
  const activeRevisionRef = useRef<number | null>(null);
  const queuedRetryRef = useRef(false);
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    draftRef.current = draft;
  });
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const run = useCallback(
    function runMove(wake: boolean) {
      const targetDraft =
        useChatDrafts.getState().get(draftRef.current.id) ?? draftRef.current;
      const release = take("move");
      if (!release) {
        if (
          wake ||
          (activeRevisionRef.current !== null &&
            targetDraft.revision !== activeRevisionRef.current)
        ) {
          queuedRetryRef.current = true;
        }
        return;
      }
      const movedRevision = targetDraft.revision;
      activeRevisionRef.current = movedRevision;
      queuedRetryRef.current = false;
      const press = takePress();
      const current = () =>
        !writePressEnded(press) &&
        client?.getActiveHostId() === targetDraft.hostId &&
        sendsAsQueueOwner(client, targetDraft.userId);
      void recoverChatDraft(targetDraft, {
        uploadFiles: async (files) => {
          if (!client || !current())
            throw new Error("Reconnect to transfer attachments.");
          await mapWithConcurrency(files, 1, (file) =>
            uploadDraftFile({
              file,
              target: { hostId: targetDraft.hostId, client },
              put,
              press,
              current,
            }),
          );
        },
      }).finally(() => {
        activeRevisionRef.current = null;
        release();
        if (!mountedRef.current) return;
        const latest =
          useChatDrafts.getState().get(draftRef.current.id) ?? draftRef.current;
        const shouldRetry =
          (queuedRetryRef.current || latest.revision !== movedRevision) &&
          hasPendingRecovery(latest);
        queuedRetryRef.current = false;
        if (shouldRetry) runMove(false);
      });
    },
    [client, put, takePress, take],
  );
  const move = useCallback(() => run(false), [run]);
  const wake = useCallback(() => run(true), [run]);
  return { move, wake, holder };
}

function usePendingTransfer(draft: ChatDraft) {
  const queryClient = useQueryClient();
  const transfer = draft.transfer;
  const transferEpicId = transfer?.epicId ?? null;
  const transferChatId = transfer?.chatId ?? null;
  const { move, wake, holder } = useRecoverDraft(draft);
  const targetReady = useTransferTargetReady(draft);
  const destinationEmpty = useDestinationComposerEmpty(transfer);
  const resume = draft.recovery !== undefined;
  const ready = targetReady && destinationEmpty;
  useEffect(() => {
    if (transferEpicId === null || transferChatId === null) return;
    invalidateEpicChatRecords(queryClient, draft.hostId);
  }, [draft.hostId, queryClient, transferChatId, transferEpicId]);
  useEffect(() => {
    if (transferEpicId === null || transferChatId === null) return;
    if (ready || resume) wake();
  }, [ready, resume, draft.revision, wake, transferChatId, transferEpicId]);
  return { move, holder };
}

function UnsentEdit({ draft }: { draft: ChatDraft }) {
  const { move, wake, holder } = useRecoverDraft(draft);
  const destinationEmpty = useDestinationComposerEmpty(
    draft.destination
      ? { epicId: draft.epicId, chatId: draft.destination }
      : null,
  );
  const sourceRemoved = useComposerDraftStore((s) =>
    confirmedLaterEditWasRemoved(
      draft,
      selectComposerDraft(s.drafts, {
        epicId: draft.epicId,
        chatId: draft.chatId,
      }),
    ),
  );
  const resume = draft.recovery !== undefined;
  useEffect(() => {
    if (destinationEmpty || sourceRemoved || resume) wake();
  }, [destinationEmpty, sourceRemoved, resume, draft.revision, wake]);
  return (
    <div className="p-4">
      {draft.issue?.message}{" "}
      <Button disabled={holder !== null} onClick={move}>
        {holder !== null ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
        Retry moving edit
      </Button>
    </div>
  );
}

function hasDraftTile(draft: ChatDraft): boolean {
  const canvasStore = useEpicCanvasStore.getState();
  for (const [tabId, canvas] of Object.entries(canvasStore.canvasByTabId)) {
    if (!canvas || canvasStore.tabsById[tabId]?.epicId !== draft.epicId)
      continue;
    for (const pane of collectPanes(canvas.root)) {
      for (const instanceId of pane.tabInstanceIds) {
        if (canvas.tilesByInstanceId[instanceId]?.id === draft.id) return true;
      }
    }
  }
  return false;
}

async function adoptChat(
  draft: ChatDraft,
  chatId: string,
  title: string,
  ownerUserId: string | null,
): Promise<void> {
  if (!hasDraftTile(draft)) return;
  const remaining = await changeChatDraft(draft, (current) =>
    (current.destination ??
      (current.submission === null ? current.chatId : null)) === chatId &&
    current.issue === null &&
    current.pendingBodySettlement === undefined &&
    current.revision === draft.revision
      ? null
      : current,
  );
  if (remaining !== undefined || currentComposerAccountId() !== draft.userId)
    return;
  const openingAddress = { epicId: draft.epicId, chatId: draft.chatId };
  dropEmptyOpeningSeed(openingAddress);
  retireOpeningComposerDraft(openingAddress);
  const canvasStore = useEpicCanvasStore.getState();
  for (const [tabId, canvas] of Object.entries(canvasStore.canvasByTabId)) {
    if (!canvas || canvasStore.tabsById[tabId]?.epicId !== draft.epicId)
      continue;
    for (const pane of collectPanes(canvas.root)) {
      for (const instanceId of pane.tabInstanceIds) {
        if (canvas.tilesByInstanceId[instanceId]?.id !== draft.id) continue;
        const live = makeChatOpenTileRef({
          taskId: draft.epicId,
          chatId,
          name: displayTitle(title, draft.thread ? "thread" : "bot"),
          ownerUserId,
          ownerHostId: draft.hostId,
          sessionHostId: draft.hostId,
          ownerIsUnreachable: false,
          ownerRefusesStore: false,
        });
        canvasStore.replacePublishedChatTileInTab(
          tabId,
          pane.id,
          instanceId,
          live,
        );
      }
    }
  }
}

function useDraftWorkspace(draft: ChatDraft) {
  const { epicId, hostId, thread, fork } = draft;
  const client = useTabHostClient();
  const bindings = useWorktreeListBindingsForEpicForClient({
    client,
    epicId,
    enabled: draft.submission === null,
  });
  const sourceId = fork?.forkSource.sourceChatId ?? thread?.botChatId;
  const workspace = useMemo(() => {
    const rows = bindings.data?.rows.filter(
      (row) =>
        row.hostId === hostId &&
        (sourceId === undefined ||
          row.sources.some(
            (source) =>
              source.ownerKind === "chat" && source.ownerId === sourceId,
          )),
    );
    if (!rows) return null;
    const folders = Array.from(new Set(rows.map((row) => row.workspacePath)));
    const roots = fork?.worktreeIntent
      ? mentionRootsFromWorktreeIntent(folders, fork.worktreeIntent)
      : rows.map((row) => row.runningDir);
    return {
      roots,
      seed: {
        folders,
        primaryPath: rows.find((row) => row.isPrimary)?.workspacePath ?? null,
        folderInfoByPath: {},
      },
    };
  }, [bindings.data, sourceId, hostId, fork]);
  const mentionRoots = useWorkspaceMentionRoots(
    workspace?.roots ?? [],
    false,
    hostId,
  );
  // A new bot runs in the task's folders. As on the former empty bot, they
  // are visible but locked until there is a chat whose binding can be edited.
  const controls =
    !thread && workspace ? (
      <ActiveHostWorkspaceControls
        disabled
        layout="inline"
        sandboxStaging={null}
        hostScope={{ kind: "fixed", hostId, hostClient: client }}
        stagingKey={{
          surface: "owner",
          ownerKind: "chat",
          ownerId: draft.id,
          epicId,
          hostId,
        }}
        workspaceSeed={workspace.seed}
        seedIntent={null}
        seedIntentOverride={null}
      />
    ) : null;
  return {
    bindings,
    mentionRoots,
    controls,
    workspaceMode: workspace
      ? deriveWorkspaceMode(workspace.seed.folders.length, null)
      : null,
  };
}

function explicitOverrides(
  draft: ChatDraft,
  picked: Partial<ChatRunSettings>,
): Partial<ChatRunSettings> {
  const overrides: Partial<ChatRunSettings> = {};
  for (const key of CHAT_SETTINGS_OVERRIDE_MASK_KEYS) {
    if (draft.overrideMask[key] && draft.overrides[key] !== undefined) {
      Object.assign(overrides, { [key]: draft.overrides[key] });
    }
  }
  return { ...overrides, ...picked };
}

function useDraftToolbar(
  initial: ChatDraft,
  draft: ChatDraft,
  saveFailed: () => void,
) {
  const { epicId, hostId, thread, fork } = initial;
  const hostClient = useTabHostClient();
  const bot = useChatRunSettings({
    client: hostClient,
    epicId,
    chatId: fork?.forkSource.sourceChatId ?? thread?.botChatId ?? "",
    enabled: thread !== null && draft.submission === null,
  });
  const preview = bot.data?.settings;
  const settingsPending = thread !== null && !preview;
  const [picked, setPicked] = useState<Partial<ChatRunSettings>>({});
  const previewKey = chatRunSettingsSeedKey(preview ?? null);
  const [seeded, setSeeded] = useState(() => ({
    key: previewKey,
    settings:
      thread && preview
        ? { ...preview, ...explicitOverrides(draft, {}) }
        : initial.settings,
  }));
  if (thread && seeded.key !== previewKey) {
    setSeeded({
      key: previewKey,
      settings: preview
        ? { ...preview, ...explicitOverrides(draft, picked) }
        : initial.settings,
    });
  }
  const seed = thread ? seeded.settings : initial.settings;
  const toolbarStore = useComposerToolbarStore(
    null,
    seed ? { kind: "authoritative", settings: seed } : { kind: "none" },
    null,
    {
      hostId,
      hostClient,
      chatLineCarriesAutoMode: null,
      ultracodeCarried: useUltracodeCarrierSupported(hostId, "epic.createChat"),
      stagedSurfaceKey: null,
      sendsToRestingSandbox: false,
      defaultsSignedOutAccount: thread === null,
    },
  );
  useLayoutEffect(() => {
    toolbarStore.setState({
      onExplicitPick: (pick: Partial<ChatRunSettings>) => {
        setPicked((prev) => ({ ...prev, ...pick }));
        void recordDraftPick(
          initial,
          pick,
          buildChatRunSettings(toolbarStore.getState()),
        ).catch(saveFailed);
      },
    });
    return () => toolbarStore.setState({ onExplicitPick: undefined });
  }, [initial, toolbarStore, saveFailed]);
  return { toolbarStore, bot, settingsPending };
}

function DraftEditor({ draft, active }: { draft: ChatDraft; active: boolean }) {
  const { epicId, hostId, userId, thread } = draft;
  const hostClient = useTabHostClient();
  const [pickerStore] = useState(createComposerPickerStore);
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  const [initial] = useState(draft);
  const [problem, setProblem] = useState<string | null>(null);
  const saveFailed = useCallback(
    () => setProblem("Couldn't save this draft on this device."),
    [],
  );
  const address = useMemo(
    () => ({ epicId, chatId: draft.chatId }),
    [epicId, draft.chatId],
  );
  const [editorReadyTick, setEditorReadyTick] = useState(0);
  const epicTitle = useRegisteredEpicTitle(epicId);
  const body = useChatComposerDraft({
    address,
    hostId,
    followsStoredDraft: true,
    editorRef,
    editorReadyTick,
    chatTitle: displayTitle("", thread ? "thread" : "bot"),
    epicTitle,
  });
  const content = useComposerDraftStore(
    (s) =>
      selectComposerDraft(s.drafts, address)?.content ??
      EMPTY_COMPOSER_DRAFT.content,
  );
  const { bindings, mentionRoots, controls, workspaceMode } =
    useDraftWorkspace(draft);
  const { dictationControl, dictationPreparing } = useComposerDictation({
    editorRef,
    isActive: active,
  });
  const { toolbarStore, bot, settingsPending } = useDraftToolbar(
    initial,
    draft,
    saveFailed,
  );
  const transferRecovery = usePendingTransfer(draft);
  const selection = useStore(toolbarStore, (s) => s.selection);
  const picking = useStore(toolbarStore, (s) => s.pendingSettingsEmit);
  useComposerPickerItems({
    pickerStore,
    hostClient,
    settingsPending,
    harnessId: selection.harnessId,
    profileId: selection.profileId,
    mentionRoots,
    currentEpicId: epicId,
    currentChatId: null,
    isActive: active,
    localSlashCommands: NO_LOCAL_SLASH_COMMANDS,
  });
  const putFileBlob = useDraftsPutFileBlob();
  const put = usePutFileBlob(putFileBlob);
  // Files and images go to this draft's computer as an ordinary chat draft's
  // do, so another device can show and send them.
  const settleDraftFile = useCallback<FileNodeSettle>(
    (fileId, settlement) => {
      const row = readComposerDraftSnapshot(address);
      const next = settleFileNodeInContent(row.content, fileId, settlement);
      if (next === null) return;
      useComposerDraftStore
        .getState()
        .setSnapshot(address, next, row.selection);
    },
    [address],
  );
  const fileRoute = useComposerFileRoute({
    hostId,
    client: hostClient,
    putFileBlob,
    settleDraft: settleDraftFile,
  });
  const paste = useComposerHashPaste(editorRef, {
    fileDrops: useRunnerHost().fileDrops,
    mentionRoots,
    pathsReachTarget: useTypedPathsReach(hostId),
    fileRoute,
  });
  const images = useComposerPendingImageIngest({
    editorRef,
    runPendingImageJob: paste.runPendingImageJob,
    draftId: null,
  });
  const create = useEpicSendChatDraft(userId);
  const slot = useWriteSlot<"send">();
  const takePress = useWritePress();
  const pending = slot.holder !== null;
  const held = composerAttachmentsHoldSend(
    paste,
    containsPendingFileAttachment(content),
  );
  const canSubmit = readyToSend(draft, content, held || pending, problem);
  const canSendOpening = canSubmit && draft.submission === null && !picking;
  const submit = () => {
    if (!canSubmit || currentComposerAccountId() !== userId) return;
    const release = slot.take("send");
    if (!release) return;
    const press = takePress();
    const pressedRow = readComposerDraftSnapshot(address);
    const pressedBody = {
      draftId: pressedRow.draftId,
      content: buildSubmittedChatJSONContent(
        pressedRow.content,
        pickerStore.getState().knownSlashCommands,
      ),
      rawContent: pressedRow.content,
      revision: pressedRow.revision,
      annotations: pressedRow.browserAnnotations,
    };
    const submitDraft = async () => {
      const current = await readChatDraft(userId, draft.id);
      if (
        !current ||
        writePressEnded(press) ||
        current.attempt !== draft.attempt
      )
        return;
      const settings = buildChatRunSettings(toolbarStore.getState());
      if (
        !current.submission &&
        !thread &&
        (!settings.model || !bindings.data)
      ) {
        setProblem("Check the model and task folders before sending.");
        return;
      }
      await sendChatDraft(current, {
        body: pressedBody,
        settings,
        workspaceMode,
        dispatch: async (request, files) => {
          const current = () =>
            !writePressEnded(press) &&
            hostClient?.getActiveHostId() === hostId &&
            sendsAsQueueOwner(hostClient, userId);
          if (!hostClient || !current())
            throw new Error("Reconnect to this computer and retry.");
          await mapWithConcurrency(files, 1, (file) =>
            uploadDraftFile({
              file,
              target: { hostId, client: hostClient },
              put,
              press,
              current,
            }),
          );
          if (!request.initialMessage)
            throw new Error("The draft has no opening message.");
          const { content, unresolved } = await reinlineRefusedSendContent({
            content: request.initialMessage.content,
            hostId,
          });
          if (unresolved.length > 0)
            throw new Error("An attachment isn't available. Try again.");
          if (!current())
            throw new Error(
              "Reconnect to the computer and account that started this draft.",
            );
          return create.mutateAsync({
            ...request,
            initialMessage: { ...request.initialMessage, content },
          });
        },
      });
    };
    void navigator.locks
      .request(draft.id, { ifAvailable: true }, async (lock) => {
        if (lock) await submitDraft();
        else setProblem("This draft is already being sent.");
      })
      .catch((error: unknown) =>
        setProblem(
          error instanceof FirstSendValidationError
            ? error.message
            : "Couldn't confirm the send. Try again.",
        ),
      )
      .finally(release);
  };
  const banner = (
    <DraftNotice
      draft={draft}
      problem={problem}
      retry={submit}
      pending={pending}
      retryMove={draft.transfer !== null ? transferRecovery.move : null}
      moving={transferRecovery.holder !== null}
      retrySave={() => {
        setProblem(null);
        if (bindings.isError) void bindings.refetch();
      }}
    />
  );
  return (
    <div className="mx-auto flex h-full w-full max-w-3xl flex-col justify-end gap-3 p-4">
      <ComposerBody
        pickerStore={pickerStore}
        editorRef={editorRef}
        toolbarStore={toolbarStore}
        chatEditorIsActive={active}
        editorClassName="min-h-20"
        initialContent={body.initialContent}
        initialSelection={body.initialSelection}
        canSubmit={canSendOpening}
        isSubmitting={pending}
        settingsPending={settingsPending}
        editorReadOnly={false}
        attachmentPending={held}
        workspaceDisabledHint={null}
        placeholder={null}
        header={
          <h2 className="font-semibold">
            {displayTitle("", thread ? "thread" : "bot")}
          </h2>
        }
        topBanner={
          <>
            {settingsPending && bot.isError && !draft.submission ? (
              <div>
                Bot settings are unavailable.{" "}
                <Button onClick={() => void bot.refetch()}>Retry</Button>
              </div>
            ) : null}
            {banner}
          </>
        }
        toolbarLayout="full"
        expansion={null}
        draftsControl={null}
        attachmentsStrip={
          <DraftAttachments
            draft={draft}
            content={content}
            remove={(id) => editorRef.current?.removeImageAttachmentById(id)}
            saveFailed={saveFailed}
          />
        }
        workspaceControls={controls}
        dictationControl={dictationControl}
        dictationPreparing={dictationPreparing}
        paste={paste}
        hasPastedImageBytes={null}
        ingestPastedComposerImages={images.ingestPastedComposerImages}
        onEditorReady={() => setEditorReadyTick((tick) => tick + 1)}
        hostId={hostId}
        terminalLoginSurface={null}
        onSubmit={() => {
          if (canSendOpening) submit();
        }}
        onDocumentChange={body.handleDocumentChange}
        onSelectionChange={(selection) =>
          body.handleSelectionChange(selection, false)
        }
      />
    </div>
  );
}

function readyToSend(
  draft: ChatDraft,
  content: JsonContent,
  held: boolean,
  problem: string | null,
): boolean {
  if (held || problem) return false;
  if (draft.issue) return draft.issue.retryable;
  return contentIsSubmittable(content) || draft.browserAnnotations.length > 0;
}

function DraftAttachments({
  draft,
  content,
  remove,
  saveFailed,
}: {
  draft: ChatDraft;
  content: JsonContent;
  remove: (id: string) => void;
  saveFailed: () => void;
}) {
  const crops = useMemo<ScopedImageBytesFetcher>(
    () => ({
      scopeKey: JSON.stringify([draft.userId, draft.id]),
      fetch: (hash) => {
        const crop = draft.crops.find((item) => item.hash === hash);
        const bytes = crop && base64ToBytes(crop.b64content);
        if (!bytes)
          return Promise.reject(
            new Error("The attachment isn't available on this device."),
          );
        return Promise.resolve({ bytes, mediaType: crop.mimeType });
      },
    }),
    [draft.userId, draft.id, draft.crops],
  );
  const fetcher = useDraftFirstImageFetcher(crops, draft.hostId);
  const removeCapture = (id: string) => {
    void changeChatDraft(draft, (current) => ({
      ...current,
      revision: current.revision + 1,
      browserAnnotations: current.browserAnnotations.filter(
        (item) => item.annotationId !== id,
      ),
      crops: current.crops.filter((item) => item.id !== id),
    })).catch(saveFailed);
  };
  const cards = draft.browserAnnotations.map((record) => (
    <BrowserAnnotationCard
      key={record.annotationId}
      record={record}
      onRemove={removeCapture}
      imageFetcher={fetcher}
      sessionObjectUrl={() => null}
    />
  ));
  return (
    <AttachmentStrip
      content={content}
      fetcher={fetcher}
      sessionObjectUrl={() => null}
      onRemoveImage={remove}
      leadingAttachments={cards.length ? cards : undefined}
    />
  );
}

function DraftNotice({
  draft,
  problem,
  retry,
  pending,
  retrySave,
  retryMove,
  moving,
}: {
  draft: ChatDraft;
  problem: string | null;
  retry: () => void;
  pending: boolean;
  retrySave: () => void;
  retryMove: (() => void) | null;
  moving: boolean;
}) {
  if (problem)
    return (
      <div role="alert">
        {problem} <Button onClick={retrySave}>Try again</Button>
      </div>
    );
  if ((!draft.issue && retryMove === null) || pending) return null;
  const issue = draft.issue;
  let issueAction = null;
  if (issue) {
    issueAction = issue.retryable ? (
      <Button onClick={retry}>Retry</Button>
    ) : (
      <Button
        onClick={() =>
          reportableErrorToast(issue.message, undefined, {
            title: "Couldn't send the opening message",
            message: null,
            code: issue.code ?? null,
            source: "Composer",
          })
        }
      >
        Report
      </Button>
    );
  }
  return (
    <div role="alert">
      {issue ? <>{issue.message} </> : null}
      {issue?.code === "local-store-unavailable" ? (
        <Button
          onClick={() =>
            openLocalStoreRepair({
              hostId: draft.hostId,
              refusal: {
                kind: "local-store-unavailable",
                message: "Chat storage is unavailable.",
                remedy: "Repair it on the selected computer, then retry.",
              },
            })
          }
        >
          Repair
        </Button>
      ) : null}
      {retryMove !== null ? (
        <Button disabled={moving} onClick={retryMove}>
          {moving ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          Retry moving edit
        </Button>
      ) : null}
      {issueAction}
    </div>
  );
}

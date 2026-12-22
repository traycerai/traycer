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
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { ComposerBody } from "@/components/home/composer/composer-body";
import { useDraftBotWorkspace } from "./use-draft-bot-workspace";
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
  useComposerHashPaste,
  composerAttachmentsHoldSend,
} from "@/hooks/composer/use-composer-paste";
import { useComposerPendingImageIngest } from "@/hooks/composer/use-composer-pending-image-ingest";
import { BrowserAnnotationCard } from "@/components/chat/composer/browser-annotation-card";
import { base64ToBytes } from "@/lib/composer/image-base64";
import type { ScopedImageBytesFetcher } from "@/lib/attachments/image-blob-cache";
import { sendsAsQueueOwner } from "@/lib/auth/queued-write-owner";
import { mapWithConcurrency } from "@/lib/map-with-concurrency";
import { uploadDraftFile } from "@/lib/composer/file-attachment-upload";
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
  FirstSendValidationError,
  recoverChatDraft,
  sendChatDraft,
  type PendingLocalDraftEdit,
} from "@/lib/bots-in-tasks/first-send";
import { makeChatOpenTileRef } from "@/lib/chats/chat-open-tile-ref";
import {
  buildChatRunSettings,
  chatRunSettingsSeedKey,
} from "@/lib/composer/chat-run-settings";
import {
  fallbackSeedSource,
  type ComposerSeedSource,
} from "@/lib/composer/composer-seed-source";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import { containsPendingFileAttachment } from "@/lib/composer/file-attachments";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { buildSubmittedChatJSONContent } from "@/lib/composer/tiptap-json-content";
import { displayTitle } from "@/lib/display-title";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { invalidateBindingListingsExceptHeld } from "@/lib/worktree/pending-epic-create-seeds";
import { registerDeferredChatWorkspace } from "@/lib/worktree/register-deferred-chat-workspace";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  readNewBotsDetailedView,
  startNewBotInView,
} from "@/stores/courier/courier-detailed-view-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { ChatDraftTileRef } from "@/stores/epics/canvas/types";
import {
  changeChatDraft,
  editChatDraft,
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
  const userId = useAuthStore((s) => s.profile?.userId);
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
  if (!draft || draft.userId !== userId || draft.epicId !== props.epicId) {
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
  // The tile keeps the computer it was opened on; everything the draft reads or
  // sends goes to the one chosen for it.
  return (
    <TabHostContext value={draft.hostId}>
      {draft.destination === null ? (
        <DraftEditor key={draft.id} draft={draft} active={props.isActive} />
      ) : (
        <ConfirmedDraft draft={draft} chatId={draft.destination} />
      )}
    </TabHostContext>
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
      useAuthStore.getState().profile?.userId !== draft.userId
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

interface LocalDraftSync {
  readonly flush: () => Promise<void>;
  readonly readPendingEdit: () => PendingLocalDraftEdit | null;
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

function useRecoverDraft(draft: ChatDraft, localSync: LocalDraftSync | null) {
  const client = useTabHostClient();
  const put = usePutFileBlob(useDraftsPutFileBlob());
  const takePress = useWritePress();
  const { take, holder } = useWriteSlot<"move">();
  const draftRef = useRef(draft);
  const localSyncRef = useRef(localSync);
  const activeRevisionRef = useRef<number | null>(null);
  const queuedRetryRef = useRef(false);
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    draftRef.current = draft;
    localSyncRef.current = localSync;
  });
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const move = useCallback(
    function runMove() {
      const targetDraft =
        useChatDrafts.getState().get(draftRef.current.id) ?? draftRef.current;
      const release = take("move");
      if (!release) {
        if (
          activeRevisionRef.current !== null &&
          targetDraft.revision !== activeRevisionRef.current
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
      const sync = localSyncRef.current;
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
        flushLocalDraft: sync ? sync.flush : null,
        readPendingEdit: sync ? sync.readPendingEdit : null,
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
        if (shouldRetry) runMove();
      });
    },
    [client, put, takePress, take],
  );
  return { move, holder };
}

function usePendingTransfer(draft: ChatDraft, localSync: LocalDraftSync) {
  const queryClient = useQueryClient();
  const transfer = draft.transfer;
  const transferEpicId = transfer?.epicId ?? null;
  const transferChatId = transfer?.chatId ?? null;
  const { move, holder } = useRecoverDraft(draft, localSync);
  const targetReady = useTransferTargetReady(draft);
  const destinationEmpty = useDestinationComposerEmpty(transfer);
  const eligible = targetReady && destinationEmpty;
  const eligibleRevision = eligible ? draft.revision : -1;
  useEffect(() => {
    if (transferEpicId === null || transferChatId === null) return;
    invalidateEpicChatRecords(queryClient, draft.hostId);
  }, [draft.hostId, queryClient, transferChatId, transferEpicId]);
  useEffect(() => {
    if (!eligible || transferEpicId === null || transferChatId === null) return;
    move();
  }, [eligible, eligibleRevision, move, transferChatId, transferEpicId]);
  return { move, holder };
}

function UnsentEdit({ draft }: { draft: ChatDraft }) {
  const { move, holder } = useRecoverDraft(draft, null);
  const destinationEmpty = useDestinationComposerEmpty(
    draft.destination
      ? { epicId: draft.epicId, chatId: draft.destination }
      : null,
  );
  const eligibleRevision = destinationEmpty ? draft.revision : -1;
  useEffect(() => {
    if (!destinationEmpty) return;
    move();
  }, [destinationEmpty, eligibleRevision, move]);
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
    current.destination === chatId &&
    current.issue === null &&
    current.revision === draft.revision
      ? null
      : current,
  );
  if (remaining !== undefined) return;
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

function useDraftWorkspace(
  draft: ChatDraft,
  sending: boolean,
  setProblem: (problem: null) => void,
  saveFailed: () => void,
) {
  const { epicId, hostId, thread, fork } = draft;
  const client = useTabHostClient();
  const bindings = useWorktreeListBindingsForEpicForClient({
    client,
    epicId,
    enabled: draft.submission === null,
  });
  const sourceId = fork?.forkSource.sourceChatId ?? thread?.botChatId;
  const task = useMemo(() => {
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
    const primary = rows.find((row) => row.isPrimary)?.workspacePath;
    return {
      folders: {
        entries: folders.map((workspacePath) => ({
          kind: "local" as const,
          workspacePath,
          repoIdentifier:
            rows.find((row) => row.workspacePath === workspacePath)
              ?.repoIdentifier ?? null,
          isPrimary: workspacePath === primary,
        })),
      },
      roots: fork?.worktreeIntent
        ? mentionRootsFromWorktreeIntent(folders, fork.worktreeIntent)
        : rows.map((row) => row.runningDir),
    };
  }, [bindings.data, sourceId, hostId, fork]);
  const bot = useDraftBotWorkspace({
    draft,
    client,
    taskFolders: task?.folders ?? null,
    sending,
    onHostChosen: () => setProblem(null),
    saveFailed,
  });
  const mentionRoots = useWorkspaceMentionRoots(
    thread ? (task?.roots ?? []) : bot.roots,
    false,
    hostId,
  );
  return { bindings, mentionRoots, bot: thread ? null : bot };
}

/** Cursor movement alone never rewrites a document and its attachments. The
 * editor stays live while persistence coalesces a burst of keystrokes. */
function useLocalDocument(initial: ChatDraft, saveFailed: () => void) {
  const [content, setContent] = useState(initial.content);
  const dirty = useRef<JsonContent | null>(null);
  const saving = useRef<Promise<void> | null>(null);
  const caret = useRef(initial.selection);
  const timer = useRef<number | null>(null);
  const flush = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    if (!dirty.current) return saving.current ?? Promise.resolve();
    const restoreUnsaved = (document: JsonContent) => {
      if (dirty.current === null) dirty.current = document;
    };
    const drain = async (): Promise<void> => {
      if (saving.current !== null) {
        await saving.current.catch(() => undefined);
      }
      while (dirty.current !== null) {
        if (timer.current !== null) window.clearTimeout(timer.current);
        timer.current = null;
        const document = dirty.current;
        const selection = caret.current;
        dirty.current = null;
        try {
          await editChatDraft(initial, { content: document, selection });
        } catch (error) {
          restoreUnsaved(document);
          throw error;
        }
      }
    };
    let write: Promise<void> | null = null;
    const tracked = drain().finally(() => {
      if (saving.current === write) saving.current = null;
    });
    write = tracked;
    saving.current = tracked;
    return tracked;
  }, [initial]);
  const readPendingEdit = useCallback((): PendingLocalDraftEdit | null => {
    const document = dirty.current;
    if (document === null) return null;
    const selection = caret.current;
    return {
      content: document,
      selection,
      markSaved: () => {
        if (dirty.current !== document) return;
        dirty.current = null;
        if (timer.current !== null) window.clearTimeout(timer.current);
        timer.current = null;
      },
    };
  }, []);
  const save = useCallback(() => {
    void flush().catch(saveFailed);
  }, [flush, saveFailed]);
  useEffect(() => {
    window.addEventListener("pagehide", save);
    return () => {
      window.removeEventListener("pagehide", save);
      save();
    };
  }, [save]);
  return {
    content,
    flush,
    readPendingEdit,
    onDocumentChange: (
      next: JsonContent,
      selection: ChatDraft["selection"],
    ) => {
      dirty.current = next;
      caret.current = selection;
      setContent(next);
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(save, 150);
    },
    onSelectionChange: (selection: ChatDraft["selection"]) => {
      caret.current = selection;
    },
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
  const { epicId, thread, fork } = initial;
  const { hostId } = draft;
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
  // The seed is the draft as it was opened, so a later pick never reseeds the
  // toolbar. Another computer starts from the pick as it stands.
  const [botSeed, setBotSeed] = useState({
    hostId,
    settings: initial.settings,
  });
  if (botSeed.hostId !== hostId)
    setBotSeed({ hostId, settings: draft.settings });
  let seed: ComposerSeedSource;
  if (thread === null) {
    // An account belongs to one computer, so it is checked against this one.
    seed = fallbackSeedSource(botSeed.settings, hostClient);
  } else {
    seed = seeded.settings
      ? { kind: "authoritative", settings: seeded.settings }
      : { kind: "none" };
  }
  const toolbarStore = useComposerToolbarStore(null, seed, null, {
    hostId,
    hostClient,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: useUltracodeCarrierSupported(hostId, "epic.createChat"),
    stagedSurfaceKey: null,
    sendsToRestingSandbox: false,
    defaultsSignedOutAccount: thread === null,
  });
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
  const readingWidth = useReadingWidthStyle();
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
  const local = useLocalDocument(initial, saveFailed);
  const slot = useWriteSlot<"send">();
  const pending = slot.holder !== null;
  const {
    bindings,
    mentionRoots,
    bot: botWorkspace,
  } = useDraftWorkspace(draft, pending, setProblem, saveFailed);
  const { dictationControl, dictationPreparing } = useComposerDictation({
    editorRef,
    isActive: active,
  });
  const { toolbarStore, bot, settingsPending } = useDraftToolbar(
    initial,
    draft,
    saveFailed,
  );
  const transferRecovery = usePendingTransfer(draft, {
    flush: local.flush,
    readPendingEdit: local.readPendingEdit,
  });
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
  const put = usePutFileBlob(useDraftsPutFileBlob());
  const paste = useComposerHashPaste(editorRef, {
    fileDrops: useRunnerHost().fileDrops,
    mentionRoots,
    pathsReachTarget: useTypedPathsReach(hostId),
    memoryOnlyImages: true,
    fileRoute: {
      target: hostClient ? { client: hostClient, hostId } : null,
      put,
      settleDraft: () => undefined,
      saveLocal: async (file) => {
        await changeChatDraft(initial, (current) => ({
          ...current,
          files: [
            ...current.files.filter(
              (f) => f.hash !== file.hash || f.fileName !== file.fileName,
            ),
            file,
          ],
        }));
      },
    },
  });
  const images = useComposerPendingImageIngest({
    editorRef,
    runPendingImageJob: paste.runPendingImageJob,
    draftId: null,
    memoryOnly: true,
  });
  const create = useEpicSendChatDraft(userId);
  const queryClient = useQueryClient();
  const takePress = useWritePress();
  const held = composerAttachmentsHoldSend(
    paste,
    containsPendingFileAttachment(local.content),
  );
  const canSubmit = readyToSend(draft, local.content, held || pending, problem);
  const canSendOpening = canSubmit && draft.submission === null && !picking;
  const submit = () => {
    if (!canSubmit) return;
    const release = slot.take("send");
    if (!release) return;
    const press = takePress();
    const submitDraft = async () => {
      await local.flush();
      const current = await readChatDraft(userId, draft.id);
      if (
        !current ||
        writePressEnded(press) ||
        current.attempt !== draft.attempt ||
        // The folders below were read for the computer this press was made on.
        current.hostId !== hostId
      )
        return;
      const settings = buildChatRunSettings(toolbarStore.getState());
      if (
        !current.submission &&
        botWorkspace !== null &&
        (!settings.model || !botWorkspace.ready)
      ) {
        setProblem("Check the model and task folders before sending.");
        return;
      }
      await sendChatDraft(current, {
        content: buildSubmittedChatJSONContent(
          current.content,
          pickerStore.getState().knownSlashCommands,
        ),
        settings,
        workspaceMode: botWorkspace?.workspaceMode ?? null,
        worktreeIntent: botWorkspace?.intent ?? null,
        flushLocalDraft: local.flush,
        readPendingEdit: local.readPendingEdit,
        onFlushError: saveFailed,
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
          registerDeferredChatWorkspace({
            deferred: request.deferWorktreeProvisioning === true,
            epicId,
            chatId: draft.chatId,
            hostId,
            messageId: draft.messageId,
            queryClient,
          });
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
        void Promise.all([local.flush(), botWorkspace?.saveFolders()]).then(
          () => setProblem(null),
          saveFailed,
        );
        if (bindings.isError) void bindings.refetch();
      }}
    />
  );
  return (
    <div
      className={cn(
        "mx-auto flex h-full w-full flex-col justify-end gap-3 p-4",
        readingWidth.className,
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
    >
      <ComposerBody
        pickerStore={pickerStore}
        editorRef={editorRef}
        toolbarStore={toolbarStore}
        chatEditorIsActive={active}
        editorClassName="min-h-20"
        initialContent={initial.content}
        initialSelection={initial.selection}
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
            content={local.content}
            remove={(id) => editorRef.current?.removeImageAttachmentById(id)}
            saveFailed={saveFailed}
          />
        }
        workspaceControls={botWorkspace?.controls ?? null}
        dictationControl={dictationControl}
        dictationPreparing={dictationPreparing}
        paste={paste}
        hasPastedImageBytes={null}
        ingestPastedComposerImages={images.ingestPastedComposerImages}
        onEditorReady={null}
        hostId={hostId}
        terminalLoginSurface={null}
        onSubmit={() => {
          if (canSendOpening) submit();
        }}
        onDocumentChange={local.onDocumentChange}
        onSelectionChange={local.onSelectionChange}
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
  const fetcher = useMemo<ScopedImageBytesFetcher>(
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

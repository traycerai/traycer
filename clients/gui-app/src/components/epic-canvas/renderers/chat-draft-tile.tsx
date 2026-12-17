import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useStore } from "zustand";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { CHAT_SETTINGS_OVERRIDE_MASK_KEYS } from "@traycer/protocol/host/epic/unary-schemas";
import { AttachmentStrip } from "@/components/chat/composer/attachments/attachment-strip";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { useComposerPickerItems } from "@/components/chat/composer/picker/use-composer-picker-items";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { ComposerBody } from "@/components/home/composer/composer-body";
import { useUltracodeCarrierSupported } from "@/components/home/data/model-ultracode";
import { useComposerToolbarStore } from "@/components/home/hooks/use-composer-toolbar-store";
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
import { reportEpicCreateRefusal } from "@/lib/epics/report-epic-create-refusal";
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
import { sendChatDraft } from "@/lib/bots-in-tasks/first-send";
import { makeChatOpenTileRef } from "@/lib/chats/chat-open-tile-ref";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import { containsPendingFileAttachment } from "@/lib/composer/file-attachments";
import { buildSubmittedChatJSONContent } from "@/lib/composer/tiptap-json-content";
import { displayTitle } from "@/lib/display-title";
import { invalidateBindingListingsExceptHeld } from "@/lib/worktree/pending-epic-create-seeds";
import { deriveWorkspaceMode } from "@/lib/worktree/workspace-mode";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useAuthStore } from "@/stores/auth/auth-store";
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
  if (
    !draft ||
    draft.userId !== userId ||
    draft.hostId !== hostId ||
    draft.epicId !== props.epicId
  ) {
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
  return draft.destination === null ? (
    <DraftEditor key={draft.id} draft={draft} active={props.isActive} />
  ) : (
    <ConfirmedDraft draft={draft} chatId={draft.destination} />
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
      !row?.ownedByViewer ||
      row.hostId !== draft.hostId ||
      row.archivedAt !== null ||
      row.pendingMove ||
      useAuthStore.getState().profile?.userId !== draft.userId
    )
      return;
    if (!draft.thread && draft.issue === null)
      startNewBotInView(chatId, readNewBotsDetailedView());
    adoptChat(draft, chatId, row.title, row.userId);
  }, [row, chatId, draft]);
  return (
    <div className="p-4">
      {draft.issue?.message ?? "Message sent. Waiting for the conversation."}{" "}
      <Button onClick={refresh}>Refresh</Button>
    </div>
  );
}

function adoptChat(
  draft: ChatDraft,
  chatId: string,
  title: string,
  ownerUserId: string | null,
) {
  const canvasStore = useEpicCanvasStore.getState();
  let adopted = false;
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
        adopted = true;
      }
    }
  }
  if (adopted)
    void changeChatDraft(draft, (current) =>
      current.destination === chatId && current.revision === draft.revision
        ? null
        : current,
    );
}

const NO_ROOTS: readonly string[] = [];

function DraftEditor({ draft, active }: { draft: ChatDraft; active: boolean }) {
  const { epicId, hostId, userId, thread } = draft;
  const hostClient = useTabHostClient();
  const [pickerStore] = useState(createComposerPickerStore);
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  const [initial] = useState(draft);
  const [problem, setProblem] = useState<string | null>(null);
  const bot = useChatRunSettings({
    client: hostClient,
    epicId,
    chatId: thread?.botChatId ?? "",
    enabled: thread !== null && draft.submission === null,
  });
  const bindings = useWorktreeListBindingsForEpicForClient({
    client: hostClient,
    epicId,
    enabled: thread === null && draft.submission === null,
  });
  const preview = bot.data?.settings;
  const settingsPending = thread !== null && !preview;
  let seed = initial.settings;
  if (thread && preview) seed = { ...preview, ...initial.overrides };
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
  const selection = useStore(toolbarStore, (s) => s.selection);
  const saveFailed = useCallback(
    () =>
      setProblem(
        "Couldn't save this draft. Check device storage and try again.",
      ),
    [],
  );
  useLayoutEffect(() => {
    toolbarStore.setState({
      onExplicitPick: (pick: Partial<ChatRunSettings>) => {
        void changeChatDraft(initial, (current) => {
          const overrideMask = { ...current.overrideMask };
          for (const key of CHAT_SETTINGS_OVERRIDE_MASK_KEYS)
            if (pick[key] !== undefined) overrideMask[key] = true;
          return {
            ...current,
            revision: current.revision + 1,
            overrideMask,
            overrides: { ...current.overrides, ...pick },
            settings: thread
              ? null
              : buildChatRunSettings(toolbarStore.getState()),
          };
        }).catch(saveFailed);
      },
    });
    return () => toolbarStore.setState({ onExplicitPick: undefined });
  }, [initial, toolbarStore, saveFailed, thread]);
  useComposerPickerItems({
    pickerStore,
    hostClient,
    settingsPending,
    harnessId: selection.harnessId,
    profileId: selection.profileId,
    mentionRoots: NO_ROOTS,
    currentEpicId: epicId,
    currentChatId: null,
    isActive: active,
    localSlashCommands: NO_LOCAL_SLASH_COMMANDS,
  });
  const put = usePutFileBlob(useDraftsPutFileBlob());
  const paste = useComposerHashPaste(editorRef, {
    fileDrops: useRunnerHost().fileDrops,
    mentionRoots: NO_ROOTS,
    pathsReachTarget: false,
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
  const slot = useWriteSlot<"send">();
  const takePress = useWritePress();
  const pending = slot.holder !== null;
  const held = composerAttachmentsHoldSend(
    paste,
    containsPendingFileAttachment(draft.content),
  );
  const canSubmit = readyToSend(draft, held, pending, problem);
  const canSendOpening = canSubmit && draft.submission === null;
  const submit = () => {
    if (!canSubmit) return;
    const release = slot.take("send");
    if (!release) return;
    const press = takePress();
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
        content: buildSubmittedChatJSONContent(
          current.content,
          pickerStore.getState().knownSlashCommands,
        ),
        settings,
        workspaceMode: bindings.data
          ? deriveWorkspaceMode(bindings.data.rows.length, null)
          : null,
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
          const result = await create.mutateAsync({
            ...request,
            initialMessage: { ...request.initialMessage, content },
          });
          if (
            result.refusal?.kind === "local-store-unavailable" &&
            !writePressEnded(press)
          )
            reportEpicCreateRefusal(result.refusal, hostId);
          return result;
        },
      });
    };
    void navigator.locks
      .request(draft.id, { ifAvailable: true }, async (lock) => {
        if (lock) await submitDraft();
        else setProblem("This draft is being sent in another window.");
      })
      .catch(saveFailed)
      .finally(release);
  };
  const banner = (
    <DraftNotice
      draft={draft}
      problem={problem}
      retry={submit}
      pending={pending}
      retrySave={() => {
        setProblem(null);
        void bindings.refetch();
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
            {settingsPending && !draft.submission ? (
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
            remove={(id) => editorRef.current?.removeImageAttachmentById(id)}
            saveFailed={saveFailed}
          />
        }
        workspaceControls={null}
        dictationControl={null}
        dictationPreparing={null}
        paste={paste}
        hasPastedImageBytes={null}
        ingestPastedComposerImages={images.ingestPastedComposerImages}
        onEditorReady={null}
        hostId={hostId}
        terminalLoginSurface={null}
        onSubmit={() => {
          if (!draft.submission) submit();
        }}
        onDocumentChange={(content, selection) => {
          void editChatDraft(draft, { content, selection }).catch(saveFailed);
        }}
        onSelectionChange={(selection) => {
          void changeChatDraft(draft, (current) => ({
            ...current,
            selection,
          })).catch(saveFailed);
        }}
      />
    </div>
  );
}

function readyToSend(
  draft: ChatDraft,
  held: boolean,
  pending: boolean,
  problem: string | null,
): boolean {
  if (held || pending || problem) return false;
  if (draft.issue) return draft.issue.retryable;
  return (
    contentIsSubmittable(draft.content) || draft.browserAnnotations.length > 0
  );
}

function DraftAttachments({
  draft,
  remove,
  saveFailed,
}: {
  draft: ChatDraft;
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
      content={draft.content}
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
}: {
  draft: ChatDraft;
  problem: string | null;
  retry: () => void;
  pending: boolean;
  retrySave: () => void;
}) {
  if (problem)
    return (
      <div role="alert">
        {problem} <Button onClick={retrySave}>Try again</Button>
      </div>
    );
  if (!draft.issue || pending) return null;
  const issue = draft.issue;
  return (
    <div role="alert">
      {issue.message}{" "}
      {issue.retryable ? (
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
      )}
    </div>
  );
}

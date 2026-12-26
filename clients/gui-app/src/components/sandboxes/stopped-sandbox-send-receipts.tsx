import { newChatDraftSlotId } from "@/lib/persist/draft-take-source";
import { HostRuntimeContext, useHostBinding } from "@/lib/host";
import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import { SandboxCapacityWait } from "@/components/hosts/sandbox-capacity-wait";
import {
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { useShallow } from "zustand/react/shallow";
import { toast } from "sonner";
import { CommandPaletteRouterContext } from "@/components/command-palette/command-palette-context";
import { CHAT_TRANSCRIPT_COLUMN_CLASS } from "@/components/chat/chat-transcript-column";
import { ChatSandboxFooter } from "@/components/chat/chat-sandbox-footer";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { ownValue } from "@/lib/own-value";
import { cn } from "@/lib/utils";
import { chatSandboxStateLine } from "@/components/epic-canvas/renderers/chat-sandbox-state-line";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { Button } from "@/components/ui/button";
import { useChatSandboxState } from "@/hooks/sandboxes/use-chat-sandbox-state";
import {
  useRestedTaskMessageLine,
  useTaskHasNoChats,
} from "@/hooks/sandboxes/use-rested-task-message-line";
import { resolveChatSandbox } from "@/lib/sandboxes/chat-sandbox-state";
import type { StoredReturnedSandbox } from "@/lib/sandboxes/returned-sandbox";
import {
  useSandboxList,
  sandboxListReadSentAt,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { useSandboxOperationFailure } from "@/hooks/sandboxes/use-sandbox-operation-failure";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { useSandboxOperation } from "@/hooks/sandboxes/use-sandbox-operation";
import { useSandboxVerb } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import {
  CHOOSE_ANOTHER_HOST,
  restedMessageLine,
  returnedSandboxMessageLine,
  stoppedAddBotLine,
  stoppedSandboxLine,
} from "@/lib/sandboxes/sandbox-strings";
import { draftTabIntent } from "@/lib/tab-navigation";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  type StagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  newConversationSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { requestSandboxPage } from "@/stores/sandboxes/sandbox-page-request-store";

import {
  stoppedReceiptPicks,
  stoppedReceiptStripKey,
  useStoppedSandboxSendReceiptStore,
  type StoppedSandboxSendReceipt,
} from "@/stores/sandboxes/stopped-sandbox-send-receipt-store";

const FINISHED_RECEIPT_STATES: ReadonlySet<HostSandboxState> = new Set([
  "awake",
  "destroyed",
  "released",
]);
/** A rested receipt says the rest, so it lasts only as long as the rest. */
const RESTED_RECEIPT_STATES: ReadonlySet<HostSandboxState> = new Set([
  "suspended",
  "stopped",
]);

function receiptScopeKey(
  userId: string | null,
  epicId: string,
  chatId: string | undefined,
): string {
  return chatId === undefined
    ? stoppedReceiptStripKey(userId, epicId)
    : JSON.stringify([userId, epicId, chatId]);
}

function dismissReceipt(id: string): void {
  useStoppedSandboxSendReceiptStore.setState((state) => ({
    receipts: Object.fromEntries(
      Object.entries(state.receipts).filter(([key]) => key !== id),
    ),
  }));
  toast.dismiss(`sandbox-stopped:${id}`);
}

/** The app owns background receipts so closing a task cannot hide its returned draft. */
export function StoppedSandboxSendReceipts(): ReactNode {
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const receipts = useStoppedSandboxSendReceiptStore(
    useShallow((state) =>
      Object.values(state.receipts).filter(
        (receipt) =>
          receipt.userId === userId &&
          !state.strips[
            receiptScopeKey(userId, receipt.epicId, receipt.chatId)
          ],
      ),
    ),
  );
  useEffect(
    () => () => {
      for (const receipt of Object.values(
        useStoppedSandboxSendReceiptStore.getState().receipts,
      )) {
        if (receipt.userId === userId) dismissReceipt(receipt.id);
      }
    },
    [userId],
  );
  return (
    <>
      {receipts.map((receipt) => (
        <StoppedReceipt
          key={receipt.id}
          receipt={receipt}
          tabId={null}
          onBox={false}
        />
      ))}
    </>
  );
}

/** A mounted task keeps its confirmation beside the setup line it replaced. */
export function StoppedSandboxSendReceiptStrip(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly chatId?: string;
  /** The sends whose own tile in this tab says what became of them. */
  readonly saidInTiles: readonly string[];
}): ReactNode {
  const readingWidth = useReadingWidthStyle();
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const key = receiptScopeKey(userId, props.epicId, props.chatId);
  const receipts = useStoppedSandboxSendReceiptStore(
    useShallow((state) =>
      Object.values(state.receipts).filter(
        (receipt) =>
          receipt.userId === userId &&
          receipt.epicId === props.epicId &&
          receipt.chatId === props.chatId,
      ),
    ),
  );
  useEffect(() => {
    useStoppedSandboxSendReceiptStore.setState((state) => ({
      strips: { ...state.strips, [key]: (state.strips[key] ?? 0) + 1 },
    }));
    return () => {
      const remaining =
        (useStoppedSandboxSendReceiptStore.getState().strips[key] ?? 1) - 1;
      if (remaining === 0) {
        for (const receipt of Object.values(
          useStoppedSandboxSendReceiptStore.getState().receipts,
        )) {
          if (
            receiptScopeKey(receipt.userId, receipt.epicId, receipt.chatId) ===
              key &&
            (receipt.returned.kind === "task" ||
              receipt.returned.kind === "chat")
          )
            dismissReceipt(receipt.id);
        }
      }
      useStoppedSandboxSendReceiptStore.setState((state) => ({
        strips: { ...state.strips, [key]: remaining },
      }));
    };
  }, [key]);
  const said = receipts.filter(({ id }) => !props.saidInTiles.includes(id));
  if (said.length === 0) return null;
  return (
    <div
      className={cn(
        CHAT_TRANSCRIPT_COLUMN_CLASS,
        "flex flex-col gap-2 py-2",
        readingWidth.className,
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
    >
      {said.map((receipt) => (
        <StoppedReceipt
          key={receipt.id}
          receipt={receipt}
          tabId={props.tabId}
          onBox={false}
        />
      ))}
    </div>
  );
}

/**
 * The receipt of one send, on the task's New bot box. With the message in that
 * box there is no way back to it to offer. The box picks its host by itself as
 * it opens, so a pick does not answer this line as it does the strip's.
 */
export function OpeningSendReceipt(props: {
  readonly sendId: string;
  readonly tabId: string;
}): ReactNode {
  const { sendId, tabId } = props;
  const receipt = useStoppedSandboxSendReceiptStore(
    (state) => ownValue(state.receipts, sendId) ?? null,
  );
  if (receipt === null) return null;
  const offersStart =
    receipt.kind === "stopped" && receipt.returned.kind === "task";
  return (
    <div role="status">
      {offersStart ? (
        <ReturnedSendReceipt
          receipt={receipt}
          tabId={tabId}
          onBox
          startSandbox={null}
          sandboxLine={null}
        />
      ) : (
        <StoppedReceipt receipt={receipt} tabId={tabId} onBox />
      )}
    </div>
  );
}

function StoppedReceipt(props: {
  readonly receipt: StoppedSandboxSendReceipt;
  readonly tabId: string | null;
  readonly onBox: boolean;
}): ReactNode {
  const { receipt, tabId, onBox } = props;
  if (receipt.kind === "stopped")
    return (
      <StoppedReceiptOwner receipt={receipt} tabId={tabId} onBox={onBox} />
    );
  // A sandbox's own state is nobody's gesture: it is said in its task, never
  // in a toast.
  if (receipt.kind === "rested" || receipt.kind === "ended")
    return tabId === null ? null : (
      <SandboxStateReceipt receipt={receipt} tabId={tabId} onBox={onBox} />
    );
  return (
    <ReturnedSendReceipt
      receipt={receipt}
      tabId={tabId}
      onBox={onBox}
      startSandbox={null}
      sandboxLine={null}
    />
  );
}

/** The sandbox's own line, by the resolver its chat would consult. */
function SandboxStateReceipt(props: {
  readonly receipt: Extract<
    StoppedSandboxSendReceipt,
    { readonly kind: "rested" | "ended" }
  >;
  readonly tabId: string;
  readonly onBox: boolean;
}): ReactNode {
  const { receipt, onBox } = props;
  const state = useChatSandboxState(receipt.epicId, receipt.hostId, false);
  const { line } = resolveChatSandbox(state, RECEIPT_VIEWER);
  const taskMessageLine = useRestedTaskMessageLine(receipt.epicId);
  const inTask = receipt.returned.kind === "task";
  // That line says this and where the message is: the task strip shows it.
  if (inTask && taskMessageLine !== null && !onBox) return null;
  let sandboxLine: ReactNode = null;
  if (line !== null && state.kind === "resting" && inTask && onBox)
    sandboxLine = <span>{restedMessageLine(line.text, false)}</span>;
  // A state not known here says nothing of this task: the receipt's sentence does.
  else if (line !== null && state.kind !== "pending") {
    // Only a message put away in Drafts needs saying: one back in the
    // composer is in plain sight.
    const inDrafts =
      receipt.kind === "rested" && receipt.returned.kind === "landing-draft";
    const slot = chatSandboxStateLine(line, null);
    sandboxLine = (
      <>
        {line.place === "footer" ? (
          <ChatSandboxFooter
            line={line}
            typingStarts={false}
            changeHost={null}
          />
        ) : null}
        {slot === null || inDrafts ? null : (
          <>
            <span>{slot.line}</span>
            {/* The strip sits above the tiles, or in a tile bound elsewhere:
                its actions bind the host a chat of this sandbox would. Only
                the binding, since this is no tab to mirror drafts for. */}
            <TabHostContext.Provider value={receipt.hostId}>
              {slot.actions}
            </TabHostContext.Provider>
          </>
        )}
        {inDrafts ? <span>{restedMessageLine(line.text, true)}</span> : null}
      </>
    );
  }
  return (
    <ReturnedSendReceipt
      receipt={receipt}
      tabId={props.tabId}
      onBox={onBox}
      startSandbox={null}
      sandboxLine={sandboxLine}
    />
  );
}

/** Only the line is read; the task's composer decides what its send may do. */
const RECEIPT_VIEWER = {
  reachable: false,
  canEdit: false,
  ownedByViewer: false,
  environmentOwned: false,
  startAsked: false,
} as const;

/** Capture the host-bound mutation here; a background toast renders outside that provider. */
function StoppedReceiptOwner(props: {
  readonly receipt: Extract<
    StoppedSandboxSendReceipt,
    { readonly kind: "stopped" }
  >;
  readonly tabId: string | null;
  readonly onBox: boolean;
}): ReactNode {
  const { receipt } = props;
  const row = useSandboxList().data?.sandboxes.find(
    (sandbox) => sandbox.id === receipt.sandboxId,
  );
  const verb = useSandboxVerb(row ?? receipt.sandboxId);
  const binding = useHostBinding();
  const mutate = verb.mutate;
  const start = useCallback((): void => {
    if ((useAuthStore.getState().profile?.userId ?? null) !== receipt.userId)
      return;
    mutate("start", {
      onSuccess: (outcome) => {
        if (
          outcome.kind === "gone" ||
          (outcome.kind === "settled" && outcome.state === "awake")
        )
          dismissReceipt(receipt.id);
      },
    });
  }, [mutate, receipt.id, receipt.userId]);
  const operation = useSandboxOperation(receipt.sandboxId);
  const pending =
    verb.isPending || row?.state === "starting" || row?.state === "resuming";
  const failure = useSandboxOperationFailure({
    sandboxId: receipt.sandboxId,
    name: receipt.name,
    hostId: row?.hostId,
    operation:
      operation?.kind === "failed" && operation.verb === "start"
        ? operation
        : null,
    busy: pending,
    onRetry: start,
    onDetails: () => requestSandboxPage(receipt.sandboxId, null),
  });
  const startSandbox = useMemo(
    () =>
      row !== undefined && sandboxCapacityWait(row) !== null
        ? null
        : { start, pending, failure },
    [start, pending, failure, row],
  );
  return (
    <ReturnedSendReceipt
      {...props}
      startSandbox={startSandbox}
      sandboxLine={
        startSandbox === null && row !== undefined ? (
          <HostRuntimeContext.Provider value={binding}>
            <SandboxCapacityWait summary={row} />
          </HostRuntimeContext.Provider>
        ) : null
      }
    />
  );
}

function canOpenReturnedTask(receipt: StoppedSandboxSendReceipt): boolean {
  if (receipt.returned.kind !== "task") return false;
  if ((useAuthStore.getState().profile?.userId ?? null) !== receipt.userId)
    return false;
  const current =
    useNewConversationModalStore.getState().draftPatchesByEpicId[
      receipt.epicId
    ];
  return (
    current !== undefined &&
    newChatDraftSlotId(receipt.userId, receipt.epicId, current) ===
      receipt.returned.draftId
  );
}

function ReturnedSendReceipt(props: {
  readonly receipt: StoppedSandboxSendReceipt;
  readonly tabId: string | null;
  /** Drawn on the task's New bot box: see `OpeningSendReceipt`. */
  readonly onBox: boolean;
  readonly startSandbox: {
    readonly start: () => void;
    readonly pending: boolean;
    readonly failure: ReactNode;
  } | null;
  /** Said in place of the receipt's sentence: the sandbox's own line. */
  readonly sandboxLine: ReactNode;
}): ReactNode {
  const { receipt, sandboxLine } = props;
  const startSandbox = props.startSandbox;
  const router = use(CommandPaletteRouterContext);
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const sends = usePendingSandboxSendStore((state) => state.sends);
  const pins = useSurfaceHostSelectionStore((state) => state.selections);
  const stages = useStagedSandboxStore((state) => state.bySurface);
  const taskDraftId = useNewConversationModalStore((state) =>
    receipt.returned.kind === "task"
      ? newChatDraftSlotId(
          receipt.userId,
          receipt.epicId,
          state.draftPatchesByEpicId[receipt.epicId],
        )
      : null,
  );
  const chatDraftRevision = useComposerDraftStore((state) =>
    receipt.returned.kind === "chat"
      ? (selectComposerDraft(state.drafts, {
          epicId: receipt.epicId,
          chatId: receipt.returned.chatId,
        })?.revision ?? null)
      : null,
  );
  const returnedDraftId = receipt.returned.draftId;
  const savedDraftPresent = useLandingDraftStore((state) =>
    state.drafts.some((draft) => draft.id === returnedDraftId),
  );
  const sandboxList = useSandboxList();
  const taskReturned = useNewConversationModalStore(
    (state) =>
      state.draftPatchesByEpicId[receipt.epicId]?.returnedSandbox ?? null,
  );
  const inUnseenBox =
    receipt.returned.kind === "task" && props.tabId !== null && !props.onBox;
  const inAddBot = useTaskHasNoChats(receipt.epicId) && inUnseenBox;
  const placedHost = useNewConversationModalStore(
    (state) => state.draftPatchesByEpicId[receipt.epicId]?.placedHost,
  );
  const currentPicks = stoppedReceiptPicks(
    receipt.epicId,
    pins,
    stages,
    placedHost,
  );
  const readAt = sandboxListReadSentAt(sandboxList.data);
  const sandboxId =
    receipt.kind === "cancelled" || receipt.kind === "recovered"
      ? null
      : receipt.sandboxId;
  const picksChanged =
    receipt.kind !== "recovered" &&
    !props.onBox &&
    receiptPicksMoved(receipt, currentPicks, taskReturned);
  const row = sandboxList.data?.sandboxes.find(
    (sandbox) => sandbox.id === sandboxId,
  );
  const obsolete = isReceiptObsolete({
    receipt,
    userId,
    taskDraftId,
    savedDraftPresent,
    chatDraftRevision,
    sends,
    picksChanged,
    sandboxListIsError: sandboxList.isError,
    row,
    readAt,
  });
  useEffect(() => {
    if (obsolete) dismissReceipt(receipt.id);
  }, [obsolete, receipt.id]);
  // Reopens the composer and keeps this line, unlike `openDraft`: the Stop's
  // actions are still the person's.
  const openAddBot = useCallback((): void => {
    if (
      receipt.returned.kind !== "task" ||
      props.tabId === null ||
      !canOpenReturnedTask(receipt)
    )
      return;
    useNewConversationModalOpenStore.getState().open({
      epicId: receipt.epicId,
      tabId: props.tabId,
      placement: receipt.returned.placement,
      parentId: receipt.returned.parentId,
      hostId: null,
    });
  }, [receipt, props.tabId]);
  const openDraft = useCallback((): void => {
    if ((useAuthStore.getState().profile?.userId ?? null) !== receipt.userId)
      return;
    dismissReceipt(receipt.id);
    if (receipt.returned.kind === "landing-draft") {
      useLandingDraftStore.getState().openDraft(receipt.returned.draftId);
      router?.navigateToTabIntent(draftTabIntent(receipt.returned.draftId));
    } else if (
      receipt.returned.kind === "task" &&
      props.tabId !== null &&
      canOpenReturnedTask(receipt)
    ) {
      useNewConversationModalOpenStore.getState().open({
        epicId: receipt.epicId,
        tabId: props.tabId,
        placement: receipt.returned.placement,
        parentId: receipt.returned.parentId,
        hostId: null,
      });
    }
  }, [receipt, router, props.tabId]);
  const showOpenDraft =
    receipt.returned.kind === "landing-draft" ||
    // Back in this task's composer: the way back to it, where Stop's
    // Choose another host is not offered.
    (inUnseenBox && startSandbox === null);
  const hasActions = showOpenDraft || startSandbox !== null;
  const receiptSentence =
    receipt.kind === "stopped"
      ? stoppedReceiptLine(receipt, inAddBot)
      : returnedSandboxMessageLine(receipt.returned.kind === "landing-draft");
  const actionButtons = useMemo(
    () =>
      hasActions ? (
        <ReturnedSendReceiptActions
          showOpenDraft={showOpenDraft}
          openDraft={openDraft}
          startSandbox={startSandbox}
          inAddBot={inAddBot}
          openAddBot={openAddBot}
          returnedKind={receipt.returned.kind}
        />
      ) : null,
    [
      hasActions,
      showOpenDraft,
      openDraft,
      startSandbox,
      inAddBot,
      openAddBot,
      receipt.returned.kind,
    ],
  );
  const content = useMemo(
    () => (
      <div
        data-testid="sandbox-stopped-line"
        className="flex flex-col gap-2 text-ui-xs"
      >
        {sandboxLine ?? <span>{receiptSentence}</span>}
        {actionButtons}
        {startSandbox?.failure}
      </div>
    ),
    [sandboxLine, receiptSentence, actionButtons, startSandbox],
  );
  const inlineContent = useMemo(
    () => (
      <ReturnedSendReceiptInline
        sandboxLine={sandboxLine}
        receiptSentence={receiptSentence}
        hasActions={hasActions}
        actionButtons={actionButtons}
        failure={startSandbox?.failure ?? null}
      />
    ),
    [sandboxLine, receiptSentence, hasActions, actionButtons, startSandbox],
  );
  const onToastDismissRef = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    if (props.tabId !== null || obsolete) return;
    const id = `sandbox-stopped:${receipt.id}`;
    let active = true;
    onToastDismissRef.current = () => {
      if (active) dismissReceipt(receipt.id);
    };
    return () => {
      // Sonner can deliver this lifetime's dismissal after a new toast opens.
      active = false;
      onToastDismissRef.current = undefined;
      toast.dismiss(id);
    };
  }, [props.tabId, obsolete, receipt.id]);
  useEffect(() => {
    if (props.tabId !== null || obsolete) return;
    toast(content, {
      id: `sandbox-stopped:${receipt.id}`,
      duration: Infinity,
      onDismiss: onToastDismissRef.current,
    });
  }, [content, props.tabId, obsolete, receipt.id]);
  return obsolete || props.tabId === null ? null : inlineContent;
}

function isReceiptObsolete(input: {
  readonly receipt: StoppedSandboxSendReceipt;
  readonly userId: string | null;
  readonly taskDraftId: string | null;
  readonly savedDraftPresent: boolean;
  readonly chatDraftRevision: number | null;
  readonly sends: Record<
    string,
    {
      readonly id: string;
      readonly userId: string | null;
      readonly epicId: string;
    }
  >;
  readonly picksChanged: boolean;
  readonly sandboxListIsError: boolean;
  readonly row: SandboxSummary | undefined;
  readonly readAt: number | null;
}): boolean {
  const { receipt, userId } = input;
  if (userId !== receipt.userId) return true;
  if (
    !returnedMessagePresent(
      receipt.returned,
      input.taskDraftId,
      input.savedDraftPresent,
      input.chatDraftRevision,
    )
  )
    return true;
  const newerSend = Object.values(input.sends).some(
    (send) =>
      send.userId === userId &&
      !receipt.existingSendIds.has(send.id) &&
      (receipt.returned.kind === "landing-draft" ||
        send.epicId === receipt.epicId),
  );
  if (newerSend || input.picksChanged) return true;
  return (
    !input.sandboxListIsError &&
    rowOutlivedReceipt(receipt, input.row, input.readAt)
  );
}

function ReturnedSendReceiptActions(props: {
  readonly showOpenDraft: boolean;
  readonly openDraft: () => void;
  readonly startSandbox: {
    readonly start: () => void;
    readonly pending: boolean;
    readonly failure: ReactNode;
  } | null;
  readonly inAddBot: boolean;
  readonly openAddBot: () => void;
  readonly returnedKind: StoppedSandboxSendReceipt["returned"]["kind"];
}): ReactNode {
  return (
    <div className="flex flex-wrap gap-2">
      {props.showOpenDraft ? (
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          onClick={props.openDraft}
        >
          Open draft
        </Button>
      ) : null}
      {props.startSandbox === null ? null : (
        <>
          {props.inAddBot ? (
            <Button
              type="button"
              variant="link"
              size="inline-xs"
              onClick={props.openAddBot}
            >
              Add bot
            </Button>
          ) : null}
          <Button
            type="button"
            variant="link"
            size="inline-xs"
            disabled={props.startSandbox.pending}
            onClick={props.startSandbox.start}
          >
            Start
          </Button>
          {props.returnedKind === "task" && !props.inAddBot ? (
            <Button
              type="button"
              variant="link"
              size="inline-xs"
              onClick={props.openDraft}
            >
              {CHOOSE_ANOTHER_HOST}
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}

function ReturnedSendReceiptInline(props: {
  readonly sandboxLine: ReactNode;
  readonly receiptSentence: string;
  readonly hasActions: boolean;
  readonly actionButtons: ReactNode;
  readonly failure: ReactNode;
}): ReactNode {
  const hasFailure = props.failure !== null && props.failure !== undefined;
  if (props.sandboxLine === null) {
    return (
      <div
        data-testid="sandbox-stopped-line"
        className="flex w-full min-w-0 flex-col gap-1 text-ui-xs"
      >
        <div className="flex min-w-0 items-center gap-3">
          <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
          <span className="min-w-0 text-center text-foreground/85 wrap-anywhere">
            {props.receiptSentence}
          </span>
          <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
        </div>
        {props.hasActions || hasFailure ? (
          // muted-fill-ok: the receipt renders on the chat canvas, not a raised surface
          <div className="mx-auto flex w-full min-w-0 flex-col gap-2 rounded-md border border-border/60 bg-muted/30 p-3 text-ui-xs text-muted-foreground wrap-anywhere">
            {props.actionButtons}
            {props.failure}
          </div>
        ) : null}
      </div>
    );
  }
  return (
    // muted-fill-ok: the receipt renders on the chat canvas, not a raised surface
    <div
      data-testid="sandbox-stopped-line"
      className="mx-auto flex w-full min-w-0 flex-col gap-2 rounded-md border border-border/60 bg-muted/30 p-3 text-ui-xs text-muted-foreground wrap-anywhere"
    >
      <div className="flex flex-wrap items-center gap-2 text-foreground/85">
        {props.sandboxLine}
      </div>
      {props.actionButtons}
      {props.failure}
    </div>
  );
}

function stoppedReceiptLine(
  receipt: Extract<StoppedSandboxSendReceipt, { readonly kind: "stopped" }>,
  inAddBot: boolean,
): string {
  if (inAddBot) return stoppedAddBotLine(receipt.name);
  return stoppedSandboxLine(
    receipt.name,
    receipt.returned.kind === "landing-draft",
  );
}

/**
 * The composer stages a message's own sandbox as it shows the draft: that is
 * no pick of the person's, so a Stop's line stays up. The same on both sides:
 * the sandbox may already have been staged there when the Stop landed. A Stop
 * only returns a created sandbox, so the sandbox's id names it.
 */
function receiptPicksMoved(
  receipt: StoppedSandboxSendReceipt,
  current: StoppedSandboxSendReceipt["picks"],
  returned: StoredReturnedSandbox | null,
): boolean {
  const taskKey = newConversationSurfaceKey(receipt.epicId);
  function pickedTarget(
    key: string,
    target: StagedSandbox["target"] | undefined,
  ): StagedSandbox["target"] | undefined {
    const isOwnSandbox =
      target?.kind === "existing" &&
      returned?.target.kind === "existing" &&
      target.sandboxId === returned.target.sandboxId;
    return receipt.kind === "stopped" && key === taskKey && isOwnSandbox
      ? undefined
      : target;
  }
  return (
    Object.keys(current).length !== Object.keys(receipt.picks).length ||
    Object.entries(current).some(
      ([key, pick]) =>
        pick.pin !== receipt.picks[key]?.pin ||
        pickedTarget(key, pick.target) !==
          pickedTarget(key, receipt.picks[key]?.target),
    )
  );
}

/** A list read after the receipt shows its sandbox has moved on. */
function rowOutlivedReceipt(
  receipt: StoppedSandboxSendReceipt,
  row: SandboxSummary | undefined,
  readAt: number | null,
): boolean {
  if (receipt.kind !== "stopped" && receipt.kind !== "rested") return false;
  if (readAt === null || readAt <= receipt.confirmedAt) return false;
  if (row === undefined) return true;
  return receipt.kind === "stopped"
    ? FINISHED_RECEIPT_STATES.has(row.state)
    : !RESTED_RECEIPT_STATES.has(row.state);
}

function returnedMessagePresent(
  returned: StoppedSandboxSendReceipt["returned"],
  taskDraftId: string | null,
  savedDraftPresent: boolean,
  chatRevision: number | null,
): boolean {
  if (returned.kind === "task") return taskDraftId === returned.draftId;
  if (returned.kind === "chat") return chatRevision === returned.revision;
  return savedDraftPresent;
}

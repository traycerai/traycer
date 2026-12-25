import { newChatDraftSlotId } from "@/lib/persist/draft-take-source";
import { create } from "zustand";
import type { NewBotDraftHost } from "@/lib/composer/new-bot-draft-host";
import type { ReturnedPendingSandboxSend } from "@/lib/sandboxes/pending-sandbox-send";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  type StagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import {
  newBotSurfaceKey,
  newConversationSurfaceKey,
  surfaceHostKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  usePendingSandboxSendStore,
  type PendingSandboxSend,
} from "@/stores/sandboxes/pending-sandbox-send-store";

type ReturnedToTask = Extract<
  ReturnedPendingSandboxSend,
  { readonly kind: "task" }
>;

type RestoredMessage =
  | (Extract<ReturnedPendingSandboxSend, { readonly kind: "chat" }> & {
      readonly draftId: null;
    })
  | Extract<ReturnedPendingSandboxSend, { readonly kind: "landing-draft" }>
  | (ReturnedToTask & { readonly draftId: string | null });

type ReceiptOutcome =
  | { readonly kind: "cancelled" }
  | { readonly kind: "recovered" }
  | {
      readonly kind: "stopped";
      readonly sandboxId: string;
      readonly name: string;
      readonly confirmedAt: number;
    }
  | {
      readonly kind: "rested" | "ended";
      readonly sandboxId: string;
      readonly hostId: string;
      readonly confirmedAt: number;
    };

export type StoppedSandboxSendReceipt = ReceiptOutcome & {
  readonly id: string;
  readonly userId: string | null;
  readonly epicId: string;
  readonly chatId?: string;
  readonly returned: RestoredMessage;
  readonly existingSendIds: ReadonlySet<string>;
  readonly picks: Readonly<Record<string, ReceiptPick>>;
};

interface ReceiptPick {
  readonly pin: string | undefined;
  readonly target: StagedSandbox["target"] | undefined;
}

interface ReceiptState {
  readonly receipts: Readonly<Record<string, StoppedSandboxSendReceipt>>;
  readonly strips: Readonly<Record<string, number>>;
  /**
   * The task each message went on to after its Start-page draft, by send: a
   * return can write its receipt after the message has moved.
   */
  readonly movedToTask: Readonly<Record<string, ReturnedToTask>>;
}

// Receipts are window-local attention, never a second persisted pending send.
export const useStoppedSandboxSendReceiptStore = create<ReceiptState>(() => ({
  receipts: {},
  strips: {},
  movedToTask: {},
}));

export function stoppedReceiptStripKey(
  userId: string | null,
  epicId: string,
): string {
  return JSON.stringify([userId, epicId]);
}

/**
 * What the person has picked for the task's next bot and on the Start pages.
 * `placedHost` is the New bot draft's own host: a held one is no pick.
 */
export function stoppedReceiptPicks(
  epicId: string,
  pins: Readonly<Partial<Record<string, string>>>,
  stages: Readonly<Partial<Record<string, StagedSandbox>>>,
  placedHost: NewBotDraftHost | undefined,
): Readonly<Record<string, ReceiptPick>> {
  const taskKey = newConversationSurfaceKey(epicId);
  const keys = new Set([taskKey, ...Object.keys(pins), ...Object.keys(stages)]);
  return Object.fromEntries(
    [...keys]
      .filter(
        (key) =>
          key === taskKey || key.startsWith(surfaceHostKey("composer", "")),
      )
      .map((key) => [
        key,
        {
          pin:
            key === taskKey
              ? taskPick(pins[newBotSurfaceKey(epicId)], placedHost)
              : pins[key],
          target: stages[key]?.target,
        },
      ]),
  );
}

function taskPick(
  pin: string | undefined,
  placedHost: NewBotDraftHost | undefined,
): string | undefined {
  return placedHost?.chosenBy === "person" ? placedHost.hostId : pin;
}

/** Called only after the existing give-back has replaced the pending copy. */
export function recordStoppedSandboxSend(
  send: PendingSandboxSend,
  stage: StagedSandbox,
  name: string,
  returned: ReturnedPendingSandboxSend,
): void {
  if (stage.createdSandboxId === null) return;
  recordReturnedSandboxSend(send, returned, {
    kind: "stopped",
    sandboxId: stage.createdSandboxId,
    name,
    confirmedAt: Date.now(),
  });
}

/**
 * A send its sandbox's own state ended went back: the task says that state
 * where the setup line was, as its chat would. `rested` lasts as long as the
 * rest; `ended` is final.
 */
export function recordSandboxStateSend(
  send: PendingSandboxSend,
  stage: StagedSandbox,
  returned: ReturnedPendingSandboxSend,
  kind: "rested" | "ended",
): void {
  if (stage.createdSandboxId === null || stage.createdHostId === null) return;
  recordReturnedSandboxSend(send, returned, {
    kind,
    sandboxId: stage.createdSandboxId,
    hostId: stage.createdHostId,
    confirmedAt: Date.now(),
  });
}

/** Cancelling returns only the message; it makes no claim about the sandbox. */
export function recordCancelledSandboxSend(
  send: PendingSandboxSend,
  returned: ReturnedPendingSandboxSend,
): void {
  recordReturnedSandboxSend(send, returned, { kind: "cancelled" });
}

/**
 * Recovery returns a message with nobody at the keyboard, so unlike a Cancel
 * no pick that arrives later answers it: a boot restores a draft's stage on
 * its own.
 */
export function recordRecoveredSandboxSend(
  send: PendingSandboxSend,
  returned: ReturnedPendingSandboxSend,
): void {
  recordReturnedSandboxSend(send, returned, { kind: "recovered" });
}

/**
 * A returned message left its Start-page draft for its task's New bot draft:
 * its receipt, written already or not, follows it.
 */
export function moveReturnedSendToTask(
  sendId: string,
  returned: ReturnedToTask,
): void {
  useStoppedSandboxSendReceiptStore.setState((state) => {
    const movedToTask = { ...state.movedToTask, [sendId]: returned };
    if (!Object.hasOwn(state.receipts, sendId)) return { movedToTask };
    const receipt = state.receipts[sendId];
    const restored = restoredMessage(receipt, returned);
    if (restored === null) return { movedToTask };
    return {
      movedToTask,
      receipts: {
        ...state.receipts,
        [sendId]: {
          ...receipt,
          returned: restored,
          ...receiptSurroundings(receipt.epicId),
        },
      },
    };
  });
}

/** Where the message is, for its receipt; `null` when no draft holds it. */
function restoredMessage(
  send: { readonly userId: string | null; readonly epicId: string },
  returned: ReturnedPendingSandboxSend,
): RestoredMessage | null {
  switch (returned.kind) {
    case "task": {
      const visibleId = newChatDraftSlotId(
        send.userId,
        send.epicId,
        useNewConversationModalStore.getState().draftPatchesByEpicId[
          send.epicId
        ],
      );
      if (
        typeof returned.draftId === "string" &&
        returned.draftId !== visibleId
      )
        return null;
      return { ...returned, draftId: returned.draftId ?? visibleId };
    }
    case "chat":
      return { ...returned, draftId: null };
    case "landing-draft":
      return returned;
    case "dispatching":
    case "none":
      return null;
  }
}

/** What a later send or pick is told from, as it stands now. */
function receiptSurroundings(
  epicId: string,
): Pick<StoppedSandboxSendReceipt, "existingSendIds" | "picks"> {
  return {
    existingSendIds: new Set(
      Object.keys(usePendingSandboxSendStore.getState().sends),
    ),
    picks: stoppedReceiptPicks(
      epicId,
      useSurfaceHostSelectionStore.getState().selections,
      useStagedSandboxStore.getState().bySurface,
      useNewConversationModalStore.getState().draftPatchesByEpicId[epicId]
        ?.placedHost,
    ),
  };
}

function recordReturnedSandboxSend(
  send: PendingSandboxSend,
  returned: ReturnedPendingSandboxSend,
  outcome: ReceiptOutcome,
): void {
  const { movedToTask } = useStoppedSandboxSendReceiptStore.getState();
  const restored = restoredMessage(
    send,
    returned.kind === "landing-draft" && Object.hasOwn(movedToTask, send.id)
      ? movedToTask[send.id]
      : returned,
  );
  if (restored === null) return;
  const receipt: StoppedSandboxSendReceipt = {
    ...outcome,
    id: send.id,
    userId: send.userId,
    epicId: send.epicId,
    ...(send.request.kind === "message" ? { chatId: send.request.chatId } : {}),
    returned: restored,
    ...receiptSurroundings(send.epicId),
  };
  useStoppedSandboxSendReceiptStore.setState((state) => ({
    receipts: { ...state.receipts, [send.id]: receipt },
  }));
}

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

type RestoredMessage =
  | (Extract<ReturnedPendingSandboxSend, { readonly kind: "chat" }> & {
      readonly draftId: null;
    })
  | Extract<ReturnedPendingSandboxSend, { readonly kind: "landing-draft" }>
  | (Extract<ReturnedPendingSandboxSend, { readonly kind: "task" }> & {
      readonly draftId: string | null;
    });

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
}

// Receipts are window-local attention, never a second persisted pending send.
export const useStoppedSandboxSendReceiptStore = create<ReceiptState>(() => ({
  receipts: {},
  strips: {},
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

function recordReturnedSandboxSend(
  send: PendingSandboxSend,
  returned: ReturnedPendingSandboxSend,
  outcome: ReceiptOutcome,
): void {
  if (
    returned.kind !== "task" &&
    returned.kind !== "landing-draft" &&
    returned.kind !== "chat"
  )
    return;
  let restored: RestoredMessage;
  if (returned.kind === "task") {
    const visibleId = newChatDraftSlotId(
      send.userId,
      send.epicId,
      useNewConversationModalStore.getState().draftPatchesByEpicId[send.epicId],
    );
    if (typeof returned.draftId === "string" && returned.draftId !== visibleId)
      return;
    restored = { ...returned, draftId: returned.draftId ?? visibleId };
  } else if (returned.kind === "chat") {
    restored = { ...returned, draftId: null };
  } else {
    restored = returned;
  }
  const receipt: StoppedSandboxSendReceipt = {
    ...outcome,
    id: send.id,
    userId: send.userId,
    epicId: send.epicId,
    ...(send.request.kind === "message" ? { chatId: send.request.chatId } : {}),
    returned: restored,
    existingSendIds: new Set(
      Object.keys(usePendingSandboxSendStore.getState().sends),
    ),
    picks: stoppedReceiptPicks(
      send.epicId,
      useSurfaceHostSelectionStore.getState().selections,
      useStagedSandboxStore.getState().bySurface,
      useNewConversationModalStore.getState().draftPatchesByEpicId[send.epicId]
        ?.placedHost,
    ),
  };
  useStoppedSandboxSendReceiptStore.setState((state) => ({
    receipts: { ...state.receipts, [send.id]: receipt },
  }));
}

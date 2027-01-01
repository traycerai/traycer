import { create } from "zustand";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { cappedByUpdatedAt } from "@/lib/bounded-record";
import type { RunHistoryOverride } from "@/stores/composer/composer-toolbar-store";

const MODEL_STAND_IN_CAP = 200;

/** What a send ran on, and the person's own pick where that stood in for it. */
export interface SentRun {
  readonly sent: ChatRunSettings;
  readonly picked: RunHistoryOverride | undefined;
}

/** The model a chat was sent on because its account lacks the chosen one. */
export interface ModelStandIn {
  readonly harnessId: ChatRunSettings["harnessId"];
  readonly profileId: string | null;
  readonly chosenModel: string;
  readonly usedModel: string;
}

interface ModelStandInEntry extends ModelStandIn {
  /** Kept, so another send on the same replacement does not bring it back. */
  readonly dismissed: boolean;
  readonly updatedAt: number;
}

interface ModelStandInStore {
  readonly byChatId: Readonly<Record<string, ModelStandInEntry>>;
  readonly dismiss: (chatId: string) => void;
}

/**
 * Kept apart from the chat's settings: after a send those hold only the model
 * used, so the chosen one is known nowhere else.
 */
export const useModelStandInStore = create<ModelStandInStore>()((set) => ({
  byChatId: {},
  dismiss: (chatId) =>
    set((state) =>
      Object.hasOwn(state.byChatId, chatId)
        ? {
            byChatId: {
              ...state.byChatId,
              [chatId]: { ...state.byChatId[chatId], dismissed: true },
            },
          }
        : state,
    ),
}));

/**
 * Call at every Send. `picked` is `runHistoryOverride` of the moment `sent` was
 * read: the person's own pick wherever the send ran on another. A later send on
 * the same model and account keeps the entry, and one on any other ends it.
 */
export function recordModelStandIn(
  chatId: string,
  sent: ChatRunSettings,
  picked: RunHistoryOverride | undefined,
): void {
  const standIn = modelStandInOf(sent, picked);
  if (standIn !== null) {
    keepModelStandIn(chatId, standIn);
    return;
  }
  const { byChatId } = useModelStandInStore.getState();
  if (
    Object.hasOwn(byChatId, chatId) &&
    !standInCovers(byChatId[chatId], {
      harnessId: sent.harnessId,
      profileId: sent.profileId,
      modelSlug: sent.model,
    })
  )
    dropModelStandIn(chatId);
}

function keepModelStandIn(chatId: string, standIn: ModelStandIn): void {
  useModelStandInStore.setState(({ byChatId }) => {
    const held = Object.hasOwn(byChatId, chatId) ? byChatId[chatId] : null;
    const dismissed =
      held !== null &&
      held.dismissed &&
      held.chosenModel === standIn.chosenModel &&
      standInCovers(held, { ...standIn, modelSlug: standIn.usedModel });
    return {
      byChatId: cappedByUpdatedAt(
        {
          ...byChatId,
          [chatId]: { ...standIn, dismissed, updatedAt: Date.now() },
        },
        MODEL_STAND_IN_CAP,
      ),
    };
  });
}

/** For a chat that was never made, too. */
export function dropModelStandIn(chatId: string): void {
  useModelStandInStore.setState((state) =>
    Object.hasOwn(state.byChatId, chatId)
      ? {
          byChatId: Object.fromEntries(
            Object.entries(state.byChatId).filter(([id]) => id !== chatId),
          ),
        }
      : state,
  );
}

/** Whether `selection` is still the account and model the stand-in names. */
export function standInCovers(
  standIn: ModelStandIn,
  selection: {
    readonly harnessId: string;
    readonly profileId: string | null;
    readonly modelSlug: string;
  },
): boolean {
  return (
    standIn.harnessId === selection.harnessId &&
    standIn.profileId === selection.profileId &&
    standIn.usedModel === selection.modelSlug
  );
}

function modelStandInOf(
  sent: ChatRunSettings,
  picked: RunHistoryOverride | undefined,
): ModelStandIn | null {
  // Another agent shown in place of the person's own replaces more than a model.
  if (
    picked?.model === undefined ||
    picked.model.length === 0 ||
    picked.model === sent.model ||
    picked.harnessId !== sent.harnessId
  )
    return null;
  return {
    harnessId: sent.harnessId,
    profileId: sent.profileId,
    chosenModel: picked.model,
    usedModel: sent.model,
  };
}

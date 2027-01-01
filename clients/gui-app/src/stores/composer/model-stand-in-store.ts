import { create } from "zustand";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { cappedByUpdatedAt } from "@/lib/bounded-record";
import type { RunHistoryOverride } from "@/stores/composer/composer-toolbar-store";

const MODEL_STAND_IN_CAP = 200;

/** The model a chat was sent on because its account lacks the chosen one. */
export interface ModelStandIn {
  readonly harnessId: ChatRunSettings["harnessId"];
  readonly profileId: string | null;
  readonly chosenModel: string;
  readonly usedModel: string;
  readonly updatedAt: number;
}

interface ModelStandInStore {
  readonly byChatId: Readonly<Record<string, ModelStandIn>>;
  readonly dismiss: (chatId: string) => void;
}

/**
 * Kept apart from the chat's settings: after a send those hold only the model
 * used, so the chosen one is known nowhere else.
 */
export const useModelStandInStore = create<ModelStandInStore>()((set) => ({
  byChatId: {},
  dismiss: (chatId) =>
    set((state) => ({ byChatId: withoutChat(state.byChatId, chatId) })),
}));

/**
 * Call at every Send. `picked` is `runHistoryOverride` of the same moment: the
 * person's own pick wherever the send ran on another. A later send on the same
 * model and account keeps the entry, and one on any other ends it.
 */
export function recordModelStandIn(
  chatId: string,
  sent: ChatRunSettings,
  picked: RunHistoryOverride | undefined,
): void {
  const standIn = modelStandInOf(sent, picked);
  useModelStandInStore.setState((state) => {
    if (standIn !== null) {
      return {
        byChatId: cappedByUpdatedAt(
          { ...state.byChatId, [chatId]: standIn },
          MODEL_STAND_IN_CAP,
        ),
      };
    }
    if (
      !Object.hasOwn(state.byChatId, chatId) ||
      standInCovers(state.byChatId[chatId], {
        harnessId: sent.harnessId,
        profileId: sent.profileId,
        modelSlug: sent.model,
      })
    )
      return state;
    return { byChatId: withoutChat(state.byChatId, chatId) };
  });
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
    updatedAt: Date.now(),
  };
}

function withoutChat(
  byChatId: Readonly<Record<string, ModelStandIn>>,
  chatId: string,
): Readonly<Record<string, ModelStandIn>> {
  return Object.fromEntries(
    Object.entries(byChatId).filter(([id]) => id !== chatId),
  );
}

import { create } from "zustand";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";

/**
 * A new task's first message while it waits for its computer, and what the
 * person writes meanwhile for the next one. It belongs to the held send, not
 * to the tile that draws it: closing the tile, moving it or hiding its tab
 * keeps it, and the end of the send ends it.
 *
 * Only in this window's memory. A reload or another window has none, and
 * shows the held send in the strip above the task's canvas.
 */
export interface OpeningSend {
  readonly sendId: string;
  readonly epicId: string;
  /** The one tile that draws it. A copy of its tab has a tile of another id. */
  readonly instanceId: string;
  /** The first message, as it was sent. */
  readonly content: JsonContent;
  readonly settings: ChatRunSettings;
  readonly createdAt: number;
  /** What the box holds for the next message, and its caret. */
  readonly typed: JsonContent | null;
  readonly selection: DraftSelection | null;
}

interface OpeningSendStore {
  readonly byChatId: Readonly<Record<string, OpeningSend>>;
}

export const useOpeningSendStore = create<OpeningSendStore>(() => ({
  byChatId: {},
}));

export function readOpeningSend(chatId: string): OpeningSend | null {
  const { byChatId } = useOpeningSendStore.getState();
  return Object.hasOwn(byChatId, chatId) ? byChatId[chatId] : null;
}

/** Records a held send under the chat it will start. */
export function recordOpeningSend(opening: OpeningSend): void {
  const chatId = pendingSandboxSendChatId(opening.sendId);
  useOpeningSendStore.setState((state) => ({
    byChatId: { ...state.byChatId, [chatId]: opening },
  }));
}

export function dropOpeningSend(chatId: string): void {
  useOpeningSendStore.setState((state) => {
    if (!Object.hasOwn(state.byChatId, chatId)) return state;
    const { [chatId]: _dropped, ...byChatId } = state.byChatId;
    return { byChatId };
  });
}

/** Keeps each edit of the box, its only copy outside the editor. */
export function holdOpeningText(chatId: string, typed: JsonContent): void {
  changeOpening(chatId, { typed });
}

export function holdOpeningSelection(
  chatId: string,
  selection: DraftSelection,
): void {
  changeOpening(chatId, { selection });
}

function changeOpening(
  chatId: string,
  change: Partial<Pick<OpeningSend, "typed" | "selection">>,
): void {
  useOpeningSendStore.setState((state) =>
    Object.hasOwn(state.byChatId, chatId)
      ? {
          byChatId: {
            ...state.byChatId,
            [chatId]: { ...state.byChatId[chatId], ...change },
          },
        }
      : state,
  );
}

/** Forgets the outgoing account's openings. */
export function clearOpeningSends(): void {
  useOpeningSendStore.setState({ byChatId: {} });
}

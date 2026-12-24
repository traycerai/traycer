import { create } from "zustand";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import {
  captureDraftOwnerLifetime,
  type DraftOwnerLifetime,
} from "@/lib/persist/draft-owner";
import { contentHasInput } from "@/lib/composer/composer-content";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";
import type { StagedSandboxTarget } from "@/stores/composer/staged-sandbox-store";
import type { NewConversationModalOpenRequest } from "@/stores/epics/new-conversation-modal-open-store";
import type { PendingSandboxSend } from "@/stores/sandboxes/pending-sandbox-send-store";

/** The control a button that ended the start asked for, in the box its message comes back to. */
export type OpeningChoice =
  /** The computer the button named, or `null` for "another host". */
  | { readonly kind: "host"; readonly hostId: string | null }
  | { readonly kind: "shape"; readonly target: StagedSandboxTarget }
  | { readonly kind: "model"; readonly harnessId: GuiHarnessId };

/** The task's New bot box, which the tile draws once the start ended with no chat. */
export interface EndedOpening {
  /** What the New bot dialog would be opened with. */
  readonly request: NewConversationModalOpenRequest;
  /** The box reads its draft once, as it mounts: another number mounts it again. */
  readonly mount: number;
}

/**
 * A new task's first message while it waits for its computer, and what the
 * person writes meanwhile for the next one. It belongs to the held send, not
 * to the tile that draws it: closing the tile, moving it or hiding its tab
 * keeps it. The end of the send ends it, or leaves it to the tile that draws
 * the message back in the task's New bot box, until that tile goes.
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
  /** The person ended the start in this window, from the strip or the tile of this tab. */
  readonly pressed: {
    readonly tabId: string;
    readonly choice: OpeningChoice | null;
  } | null;
  /**
   * The message does not go back to the task: another draft or send has its
   * text already, or the task was deleted.
   */
  readonly leavesTask: "text-elsewhere" | "task-deleted" | null;
  /** The drafts its texts go to: an account change or a clear ends them, and the opening. */
  readonly drafts: DraftOwnerLifetime | null;
  /** The Start-page draft its message comes back in was in this window. */
  readonly returnedDraftSeen: boolean;
  /** "returning": no chat came of it, and its message is on its way to a draft. */
  readonly ended: "returning" | EndedOpening | null;
}

type ReturnableSend = Pick<
  PendingSandboxSend,
  "id" | "epicConfirmed" | "sandboxSetupFixFile"
>;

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

/**
 * What holds text typed for a next message: a reload of this window, its close
 * or a quit loses that text. `id` is the task's, `content` its first message.
 */
export function openingsWithTypedText(): ReadonlyArray<{
  readonly id: string;
  readonly content: JsonContent;
}> {
  return Object.values(useOpeningSendStore.getState().byChatId).flatMap(
    ({ epicId, content, typed }) =>
      typed !== null && contentHasInput(typed) ? [{ id: epicId, content }] : [],
  );
}

/** Records a held send under the chat it will start. */
export function recordOpeningSend(
  opening: Omit<
    OpeningSend,
    "pressed" | "leavesTask" | "drafts" | "returnedDraftSeen" | "ended"
  >,
): void {
  const chatId = pendingSandboxSendChatId(opening.sendId);
  useOpeningSendStore.setState((state) => ({
    byChatId: {
      ...state.byChatId,
      [chatId]: {
        ...opening,
        pressed: null,
        leavesTask: null,
        drafts: captureDraftOwnerLifetime(),
        returnedDraftSeen: false,
        ended: null,
      },
    },
  }));
}

/**
 * Whether the held send's message goes back to its task when it ends with no
 * chat: to the New bot box its opening's tile then draws.
 */
export function returnsToOpeningTask(send: ReturnableSend): boolean {
  const opening = readOpeningSend(pendingSandboxSendChatId(send.id));
  return (
    opening !== null &&
    opening.leavesTask === null &&
    send.epicConfirmed &&
    // The New bot draft has no place for a setup log.
    send.sandboxSetupFixFile === undefined
  );
}

/**
 * Notes a button that ends the start, before the start ends: the message can
 * be back in the same call. Whether the message comes back to an opening of
 * this window; the button then opens nothing else.
 */
export function noteOpeningPressed(
  send: ReturnableSend,
  tabId: string,
  choice: OpeningChoice | null,
): boolean {
  if (!returnsToOpeningTask(send)) return false;
  changeOpening(pendingSandboxSendChatId(send.id), {
    pressed: { tabId, choice },
  });
  return true;
}

/** Forgets a press that ended nothing: a later ending is not the person's. */
export function forgetOpeningPress(sendId: string): void {
  changeOpening(pendingSandboxSendChatId(sendId), { pressed: null });
}

/** Notes why the message will not come back to its task, before its send goes. */
export function noteOpeningLeavesTask(
  sendId: string,
  leavesTask: NonNullable<OpeningSend["leavesTask"]>,
): void {
  changeOpening(pendingSandboxSendChatId(sendId), { leavesTask });
}

export function markReturnedDraftSeen(chatId: string): void {
  changeOpening(chatId, { returnedDraftSeen: true });
}

export function markOpeningReturning(chatId: string): void {
  changeOpening(chatId, { ended: "returning" });
}

/**
 * The New bot draft is ready to be shown: the tile draws the task's New bot
 * box from here on, or draws it anew for another request.
 */
export function showOpeningNewBot(
  chatId: string,
  request: NewConversationModalOpenRequest,
): void {
  const opening = readOpeningSend(chatId);
  if (opening === null) return;
  changeOpening(chatId, {
    typed: null,
    selection: null,
    ended: { request, mount: mountsOf(opening) + 1 },
  });
}

/** Its models are open: the box drawn again, after another tab, opens without them. */
export function forgetOpeningModels(chatId: string): void {
  const ended = readOpeningSend(chatId)?.ended ?? null;
  if (ended === null || ended === "returning") return;
  const { modelPickerHarnessId: _opened, ...request } = ended.request;
  changeOpening(chatId, { ended: { ...ended, request } });
}

function mountsOf({ ended }: OpeningSend): number {
  return ended === null || ended === "returning" ? 0 : ended.mount;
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
  change: Partial<
    Pick<
      OpeningSend,
      | "typed"
      | "selection"
      | "pressed"
      | "leavesTask"
      | "returnedDraftSeen"
      | "ended"
    >
  >,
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

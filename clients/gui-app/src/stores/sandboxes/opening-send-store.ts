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
import {
  type NewConversationModalOpenRequest,
  useNewConversationModalOpenStore,
} from "@/stores/epics/new-conversation-modal-open-store";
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

/** The closed draft that holds what is typed for the next message. */
export interface TypedCopy {
  readonly draftId: string;
  /** The text as it was last written there. */
  readonly typed: JsonContent;
  /** It would outlive this window. */
  readonly saved: boolean;
  /** The person opened, edited or deleted it, so it is theirs from then on. */
  readonly userOwned?: true;
}

/** What either kind of opening has typed in it, and its copy. */
export interface TypedOpening {
  /** Names the opening for good: the send's id, or the draft's with its time. */
  readonly copyKey: string;
  readonly settings: ChatRunSettings;
  /** As `PendingSandboxSend.accountFollowsDefault`. */
  readonly accountFollowsDefault?: true;
  readonly typed: JsonContent | null;
  readonly copy: TypedCopy | null;
  readonly drafts: DraftOwnerLifetime | null;
}

/**
 * A new task's first message while it waits for its computer, and what the
 * person writes meanwhile for the next one. It belongs to the held send, not
 * to the tile that draws it: closing the tile, moving it or hiding its tab
 * keeps it. The end of the send ends it, or leaves it to the tile that draws
 * the message back in the task's New bot box, until that tile goes.
 *
 * Only in this window's memory, but for the `copy` of what was typed. A
 * reload or another window has none, and shows the held send in the strip
 * above the task's canvas.
 */
export interface OpeningSend {
  readonly sendId: string;
  readonly epicId: string;
  /** The one tile that draws it. A copy of its tab has a tile of another id. */
  readonly instanceId: string;
  /** The first message, as it was sent. */
  readonly content: JsonContent;
  readonly settings: ChatRunSettings;
  /** As `PendingSandboxSend.accountFollowsDefault`. */
  readonly accountFollowsDefault?: true;
  readonly createdAt: number;
  /** What the box holds for the next message, and its caret. */
  readonly typed: JsonContent | null;
  readonly selection: DraftSelection | null;
  readonly copy: TypedCopy | null;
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

/** The task a Start page's create was sent for. The ids are fixed before the task exists. */
export interface StartPageTask {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly userId: string | null;
}

/**
 * Where a Start page's first message stands. The stage alone cannot say: its
 * `sendTaken` stays after a Cancel, and it is cleared once the create goes
 * out, not when it is answered.
 */
export type StartPagePhase =
  /** Its sandbox is starting, and no create went out. */
  | { readonly kind: "starting" }
  | { readonly kind: "sending"; readonly task: StartPageTask }
  /** The create's answer was lost: the task may exist. */
  | { readonly kind: "unanswered"; readonly task: StartPageTask }
  /** No task came of it, and the message is back in the composer. */
  | { readonly kind: "ended"; readonly line: string | null };

/**
 * A first message sent from the Start page with no computer on, and what the
 * person writes meanwhile for the next one. No task exists to draw it, so its
 * draft's Start page does. In this window's memory, as {@link OpeningSend}.
 */
export interface StartPageOpening {
  readonly draftId: string;
  /** The first message, as it was sent. */
  readonly content: JsonContent;
  readonly settings: ChatRunSettings;
  /** As `PendingSandboxSend.accountFollowsDefault`. */
  readonly accountFollowsDefault?: true;
  readonly createdAt: number;
  /** What the box holds for the next message, and its caret. */
  readonly typed: JsonContent | null;
  readonly selection: DraftSelection | null;
  readonly copy: TypedCopy | null;
  readonly phase: StartPagePhase;
  /** The draft it goes on in, once an edit forked this one with its create out. */
  readonly forkedTo: string | null;
  /** The sandbox the person's Stop put out, for the line above the composer. */
  readonly stopped: string | null;
  /** The drafts its texts go to: an account change or a clear ends them, and the opening. */
  readonly drafts: DraftOwnerLifetime | null;
}

type ReturnableSend = Pick<
  PendingSandboxSend,
  "id" | "epicConfirmed" | "sandboxSetupFixFile"
>;

interface OpeningSendStore {
  readonly byChatId: Readonly<Record<string, OpeningSend>>;
  readonly byDraftId: Readonly<Record<string, StartPageOpening>>;
}

export const useOpeningSendStore = create<OpeningSendStore>(() => ({
  byChatId: {},
  byDraftId: {},
}));

export function readOpeningSend(chatId: string): OpeningSend | null {
  const { byChatId } = useOpeningSendStore.getState();
  return Object.hasOwn(byChatId, chatId) ? byChatId[chatId] : null;
}

/**
 * What holds text typed for a next message that no draft has yet: a reload of
 * this window, its close or a quit loses that text. `id` is the task's, or the Start page draft's
 * while there is no task; `content` is the first message.
 */
export function openingsWithTypedText(): ReadonlyArray<{
  readonly id: string;
  readonly content: JsonContent;
}> {
  const { byChatId, byDraftId } = useOpeningSendStore.getState();
  return [
    ...Object.values(byChatId).map((opening) => ({
      id: opening.epicId,
      opening,
    })),
    ...Object.values(byDraftId).map((opening) => ({
      id: opening.draftId,
      opening,
    })),
  ].flatMap(({ id, opening: { content, typed, copy } }) =>
    typed !== null &&
    contentHasInput(typed) &&
    !(copy?.saved === true && copy.userOwned !== true && copy.typed === typed)
      ? [{ id, content }]
      : [],
  );
}

export function typedInSend(opening: OpeningSend): TypedOpening {
  return { ...opening, copyKey: opening.sendId };
}

export function typedInStartPage(opening: StartPageOpening): TypedOpening {
  return {
    ...opening,
    copyKey: `${opening.draftId}:${String(opening.createdAt)}`,
  };
}

/** Those still on their way: one that ended has its text in a draft. */
export function readTypedOpenings(): ReadonlyArray<TypedOpening> {
  const { byChatId, byDraftId } = useOpeningSendStore.getState();
  return [
    ...Object.values(byChatId).map(typedInSend),
    ...Object.values(byDraftId).map(typedInStartPage),
  ];
}

/**
 * Nothing for an opening that has gone, or whose text is in a draft since. One
 * whose message is still on its way back takes its copy along with that.
 */
export function noteTypedCopy(
  { copyKey }: Pick<TypedOpening, "copyKey">,
  copy: TypedCopy | null,
): void {
  const { byChatId, byDraftId } = useOpeningSendStore.getState();
  for (const [chatId, opening] of Object.entries(byChatId))
    if (
      (opening.ended === null || opening.ended === "returning") &&
      typedInSend(opening).copyKey === copyKey
    )
      changeOpening(chatId, { copy });
  for (const opening of Object.values(byDraftId))
    if (
      opening.phase.kind !== "ended" &&
      typedInStartPage(opening).copyKey === copyKey
    )
      changeStartPageOpening(opening.draftId, { copy });
}

/** Records a held send under the chat it will start. */
export function recordOpeningSend(
  opening: Omit<
    OpeningSend,
    "copy" | "pressed" | "leavesTask" | "drafts" | "returnedDraftSeen" | "ended"
  >,
): void {
  const chatId = pendingSandboxSendChatId(opening.sendId);
  useOpeningSendStore.setState((state) => ({
    byChatId: {
      ...state.byChatId,
      [chatId]: {
        ...opening,
        copy: null,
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
    copy: null,
    ended: { request, mount: mountsOf(opening) + 1 },
  });
}

/**
 * Another send's message was put in the task's empty New bot draft. An open box
 * read that draft as it mounted, and its first key would replace the message.
 */
export function redrawNewBotBoxes(epicId: string): void {
  const { byChatId } = useOpeningSendStore.getState();
  for (const [chatId, { epicId: task, ended }] of Object.entries(byChatId))
    if (task === epicId && ended !== null && ended !== "returning")
      showOpeningNewBot(chatId, ended.request);
  const { request, open } = useNewConversationModalOpenStore.getState();
  if (request?.epicId === epicId)
    open({ ...request, box: crypto.randomUUID() });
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

/** Keeps each edit of the box. */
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
      | "copy"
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

export function readStartPageOpening(draftId: string): StartPageOpening | null {
  const { byDraftId } = useOpeningSendStore.getState();
  return Object.hasOwn(byDraftId, draftId) ? byDraftId[draftId] : null;
}

/** Whether the box holds text that is not in its draft yet, which its draft must outlive. */
export function startPageTextWaits(draftId: string): boolean {
  const typed = readStartPageOpening(draftId)?.typed ?? null;
  return typed !== null && contentHasInput(typed);
}

/** Records a message its Start page's stage has taken. */
export function recordStartPageOpening(
  opening: Pick<
    StartPageOpening,
    "draftId" | "content" | "settings" | "accountFollowsDefault" | "createdAt"
  >,
): void {
  keepStartPageOpening({
    ...opening,
    typed: null,
    selection: null,
    copy: null,
    phase: { kind: "starting" },
    forkedTo: null,
    stopped: null,
    drafts: captureDraftOwnerLifetime(),
  });
}

/** Holds the record as it is, under its own draft. */
export function keepStartPageOpening(opening: StartPageOpening): void {
  useOpeningSendStore.setState((state) => ({
    byDraftId: { ...state.byDraftId, [opening.draftId]: opening },
  }));
}

/** Keeps each edit of the box and its caret, until its text is the draft's. */
export function holdStartPageText(
  draftId: string,
  change: Partial<Pick<StartPageOpening, "typed" | "selection">>,
): void {
  if (readStartPageOpening(draftId)?.phase.kind !== "ended")
    changeStartPageOpening(draftId, change);
}

export function changeStartPageOpening(
  draftId: string,
  change: Partial<
    Pick<
      StartPageOpening,
      "typed" | "selection" | "copy" | "phase" | "forkedTo" | "stopped"
    >
  >,
): void {
  useOpeningSendStore.setState((state) =>
    Object.hasOwn(state.byDraftId, draftId)
      ? {
          byDraftId: {
            ...state.byDraftId,
            [draftId]: { ...state.byDraftId[draftId], ...change },
          },
        }
      : state,
  );
}

/** The person's Stop put the sandbox out, noted before its stage goes. */
export function noteStartPageStopped(
  draftId: string | null,
  name: string,
): void {
  if (draftId !== null) changeStartPageOpening(draftId, { stopped: name });
}

export function dropStartPageOpening(draftId: string): void {
  useOpeningSendStore.setState((state) => {
    if (!Object.hasOwn(state.byDraftId, draftId)) return state;
    const { [draftId]: _dropped, ...byDraftId } = state.byDraftId;
    return { byDraftId };
  });
}

/** Forgets the outgoing account's openings. */
export function clearOpeningSends(): void {
  useOpeningSendStore.setState({ byChatId: {}, byDraftId: {} });
}

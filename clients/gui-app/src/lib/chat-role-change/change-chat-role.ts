import type { QueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  roleChangePreviewFor,
  roleChangeResultsFor,
  type ChangeChatRoleRequest,
  type ChangeChatRoleResponse,
  type ChatRoleChangeResult,
  type PreviewChatRoleChangeRequest,
} from "@traycer/protocol/host/epic/chat-role-change";
import {
  CHAT_RECORD_SELECT_LIST_MINOR,
  rowsAnswerForIds,
  type ChatKind,
} from "@traycer/protocol/host/epic/chat-records";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { chatRow } from "@/components/task-bots/chat-rows";
import { readCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import {
  COMPUTER_IS_OFF,
  isAtPlace,
  ONE_AT_A_TIME,
  putChange,
  roleChangeKey,
  standingOf,
  useRoleChangeStore,
  type DoneChange,
  type ForeseenChange,
  type RefusalCause,
  type RoleChange,
} from "@/lib/chat-role-change/role-change-store";
import {
  ASK_METHOD,
  CHANGE_METHOD,
  computerIsOff,
  connectionTo,
  holdConnection,
  readSupportedChanges,
  requiresAlso,
} from "@/lib/chat-role-change/supported-changes";
import { invalidateCloudChatList } from "@/lib/chats/cloud-chat-list-cache";
import { ensureChatsHeld } from "@/lib/chats/ensure-chats-held";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { waitUnlessAborted } from "@/lib/wait-unless-aborted";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** Between two tries of one request, and the longest wait for the lists. */
const AGAIN_AFTER_MS = 5_000;
/**
 * A row waits no longer for the list to show what was done: the computer can be
 * off by then.
 */
const SHOWN_WITHIN_MS = 60_000;

/** The chat is not where the task's list has it, so the list is behind. */
const LIST_IS_BEHIND: readonly string[] = [
  "on-another-computer",
  "changed-since-asked",
];

const LIST_METHOD = "epic.listChatRecords";

/** What a press takes with it from where it is made. */
export interface RoleChangeWay {
  /** Reaches the computer of the chat, `null` when nothing does. */
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly queryClient: QueryClient;
  /** The computer whose lists the task shows. */
  readonly viewerHostId: string | null;
}

type ChangeAsked = Extract<
  PreviewChatRoleChangeRequest,
  { readonly kind: "change" }
>;

/** Whose row a word is for, and where the chat was to go. */
type RowOfChange = Pick<RoleChange, "epicId" | "hostId" | "place"> & {
  readonly personId: string;
  readonly chatId: string;
  readonly stoodAtPress: string | null;
};

type ChatInTask = Pick<RowOfChange, "epicId" | "chatId">;

/** It outlives the window and the task, and ends with the person's session. */
interface Press extends RoleChangeWay, RowOfChange {
  readonly order: number;
  /** What the person saw the chat to be. */
  readonly chatKind: ChatKind;
  /** Where the chat stood when the last request went out, or at the press. */
  stood: string | null;
  /** Aborted at its end, or when the person signs out: nothing follows. */
  readonly over: AbortSignal;
}

/** Why nothing was done, `null` when the chat is where it was to go. */
interface End {
  readonly cause: RefusalCause | null;
  /** The computer said it, not the app. */
  readonly wasHeard: boolean;
}

let presses = 0;

/** Empties the heading of the task, also for the presses still on their way. */
export function forgetDoneChange(epicId: string): void {
  presses += 1;
  putHeading(roleChangeKey(readCloudChatViewerId(), epicId), presses, null);
}

/** Says in the row that its computer is off, before a place is chosen. */
export function refuseWhileOff(
  epicId: string,
  hostId: string,
  chat: ChatProjection,
): void {
  putChange(roleChangeKey(readCloudChatViewerId(), epicId, chat.id), {
    kind: "refused",
    refusal: { hostId, ...causeOf(COMPUTER_IS_OFF) },
    place: null,
    stoodAtPress: null,
    stood: standingOf(chat),
    isListLate: false,
  });
}

/**
 * Asks what would happen and changes the chat. Does nothing while another press
 * has the chat.
 */
export async function changeChatRole(
  change: RoleChange,
  way: RoleChangeWay,
): Promise<void> {
  const { epicId, hostId, chats, place } = change;
  const personId = readCloudChatViewerId();
  const rows = chats
    .map(({ id }) => {
      const stoodAtPress = standingNow({ epicId, chatId: id });
      return { epicId, hostId, place, personId, chatId: id, stoodAtPress };
    })
    .filter((row) => !isOnItsWay(row));
  if (chats.length > 1)
    for (const row of rows) refuse(row, causeOf(ONE_AT_A_TIME), false);
  if (chats.length !== 1 || rows.length === 0) return;
  const over = new AbortController();
  const stopListening = useAuthStore.subscribe(() => {
    if (readCloudChatViewerId() !== personId) over.abort();
  });
  const letConnectionGo = holdConnection(hostId);
  const handle = getOpenEpicRegistry().peek(epicId);
  const releaseChat =
    handle === null ? null : ensureChatsHeld(handle, [rows[0].chatId], hostId);
  presses += 1;
  const press: Press = {
    ...way,
    ...rows[0],
    order: presses,
    chatKind: chats[0].kind,
    stood: rows[0].stoodAtPress,
    over: over.signal,
  };
  try {
    const end = await follow(press);
    if (end !== null) await showEnd(press, end);
  } finally {
    stopListening();
    letConnectionGo();
    releaseChat?.();
    over.abort();
    if (isOnItsWay(press)) putChange(rowKey(press), null);
  }
}

/** Resolves with the end, `null` when the person signed out before it. */
async function follow(press: Press): Promise<End | null> {
  const connection = askingOn(press);
  for (let mayAskAnew = true; ; mayAskAnew = false) {
    putOnItsWay(press, null);
    const request = await foresee(press, connection);
    if ("cause" in request) return request;
    const unlike = whyUnlike(press, chatNow(press));
    if (unlike !== null) return ownEnd(unlike);
    const { end, wasResent } = await settle(press, request, connection);
    // A repeat can come after a later choice, which has to stand.
    const isOutdated = end?.cause?.reason === "changed-since-asked";
    if (!mayAskAnew || wasResent || !isOutdated) return end;
    const unlikeThere = await whyUnlikeThere(press);
    if (unlikeThere !== null) return heardEnd(causeOf(unlikeThere));
  }
}

/** What can be sent for the press on `connection`, or why nothing can. */
async function foresee(
  press: Press,
  connection: AbortSignal,
): Promise<ChangeChatRoleRequest | End> {
  const { chatId, epicId, place } = press;
  const unlike = whyUnlike(press, chatNow(press));
  if (unlike !== null) return ownEnd(unlike);
  const asked: ChangeAsked = {
    kind: "change",
    epicId,
    chatIds: [chatId],
    place,
  };
  const answer = await ask(press, asked, connection);
  if (answer === null) return unsent(press);
  const { mark, stopped } = answer;
  const [chat] = answer.chats;
  if (chat.status !== "can-change")
    return heardEnd(chat.status === "refused" ? chat : null);
  if (mark === null) return heardEnd(stopped ?? causeOf("changed-since-asked"));
  return { ...asked, requestId: crypto.randomUUID(), mark };
}

/** Why `chat` is not as the person pressed it, `null` while it is. */
function whyUnlike(
  press: Press,
  chat: Pick<ChatProjection, "chatKind" | "hostId"> | null,
): string | null {
  if (chat === null) return "not-sent";
  if (chat.hostId !== press.hostId) return "on-another-computer";
  return chat.chatKind === press.chatKind ? null : "changed-since-asked";
}

/** The same by the word of its computer: the task's list can be behind. */
async function whyUnlikeThere(press: Press): Promise<string | null> {
  const { chatId, client, epicId, over } = press;
  try {
    const answer = await client?.requestWithSignalRequiringHostMethodVersion(
      LIST_METHOD,
      {
        epicId,
        hasDocReplica: false,
        knownRevision: null,
        select: { kind: "ids", ids: [chatId] },
      },
      over,
      {
        method: LIST_METHOD,
        version: { major: 1, minor: CHAT_RECORD_SELECT_LIST_MINOR },
      },
    );
    const row = rowsAnswerForIds([chatId], answer)?.chats.at(0);
    if (row !== undefined)
      return whyUnlike(press, {
        chatKind: row.chatKind,
        hostId: row.originHostId,
      });
  } catch {
    // Then nothing says that it is as it was.
  }
  return "changed-since-asked";
}

/**
 * The connection on which the computer said that it can do it, for the whole
 * press: the answer goes with the window. Aborted when there is none.
 */
function askingOn(press: Press): AbortSignal {
  const { chatKind, epicId, hostId, over, personId, place, queryClient } =
    press;
  const supported = readSupportedChanges(queryClient, personId, epicId, hostId);
  const connection = connectionTo(hostId);
  return connection !== null &&
    supported?.changes.some(
      ({ from, to }) => from === chatKind && to === place.kind,
    ) === true
    ? AbortSignal.any([over, connection])
    : AbortSignal.abort();
}

/** The answer to "What would happen?", `null` for none that can be used. */
async function ask(
  { client, hostId }: Press,
  asked: ChangeAsked,
  connection: AbortSignal,
): Promise<ForeseenChange | null> {
  if (client === null || computerIsOff(hostId)) return null;
  try {
    const answer = await client.requestWithSignalRequiringHostMethodVersion(
      ASK_METHOD,
      asked,
      connection,
      requiresAlso(CHANGE_METHOD),
    );
    return connection.aborted ? null : roleChangePreviewFor(asked, answer);
  } catch {
    return null;
  }
}

/**
 * Sends the request, unchanged again and again while its end is not known. It
 * goes out first on `connection` or not at all.
 */
async function settle(
  press: Press,
  request: ChangeChatRoleRequest,
  connection: AbortSignal,
): Promise<{ readonly end: End | null; readonly wasResent: boolean }> {
  const { chatId, over } = press;
  press.stood = standingNow(press);
  putOnItsWay(press, Date.now());
  for (let wasResent = false; ; wasResent = true) {
    const answer = await send(press, request, wasResent ? over : connection);
    if (over.aborted) return { end: null, wasResent };
    // Nothing is known of an earlier try, whatever became of this one.
    if (answer === "not-done" && !wasResent)
      return { end: unsent(press), wasResent };
    if (typeof answer !== "string") {
      const [result] = roleChangeResultsFor([chatId], answer, "change");
      const end = endOf(result, answer.stopped);
      if (end !== null) return { end, wasResent };
      void readListsAgain(press, over);
    }
    await pause(over);
  }
}

/** One try. No answer is no refusal: the computer can have the request. */
async function send(
  { client, hostId }: Press,
  request: ChangeChatRoleRequest,
  signal: AbortSignal,
): Promise<ChangeChatRoleResponse | "no-answer" | "not-done"> {
  if (client === null || signal.aborted || computerIsOff(hostId))
    return "not-done";
  try {
    return await client.requestWithOptions(CHANGE_METHOD, request, {
      idempotencyKey: null,
      responseTimeoutMs: null,
      requiredHostMethodVersion: requiresAlso(ASK_METHOD),
      signal,
    });
  } catch (error) {
    const failure = toHostRpcError(error, CHANGE_METHOD);
    return hostWriteFailureOutcome(failure, hostId) === "unknown"
      ? "no-answer"
      : "not-done";
  }
}

function causeOf(reason: string): RefusalCause {
  return { reason, connections: [] };
}

function ownEnd(reason: string): End {
  return { cause: causeOf(reason), wasHeard: false };
}

function unsent({ hostId }: Press): End {
  return ownEnd(computerIsOff(hostId) ? COMPUTER_IS_OFF : "not-sent");
}

function heardEnd(cause: RefusalCause | null): End {
  return { cause, wasHeard: true };
}

function endOf(
  result: ChatRoleChangeResult,
  stopped: RefusalCause | null,
): End | null {
  switch (result.status) {
    case "not-known":
      return null;
    case "refused":
      return heardEnd(result);
    case "not-tried":
      return heardEnd(stopped ?? causeOf(result.status));
    default:
      return heardEnd(null);
  }
}

/** Lets the row go once the list shows the end, or says why there is none. */
async function showEnd(press: Press, { cause, wasHeard }: End): Promise<void> {
  const { over, stood } = press;
  if (cause === null) {
    await waitForList(press);
    if (!over.aborted) sayDone(press);
    return;
  }
  if (wasHeard) await readListsAgain(press, over);
  if (over.aborted) return;
  const isListLate =
    wasHeard &&
    LIST_IS_BEHIND.includes(cause.reason) &&
    standingNow(press) === stood;
  refuse(press, cause, isListLate);
}

/**
 * Resolves when the list shows the chat elsewhere than before the change, or
 * takes too long.
 */
async function waitForList(press: Press): Promise<void> {
  const { epicId, over, stood } = press;
  const enough = new AbortController();
  const waiting = AbortSignal.any([over, enough.signal]);
  const look = (): void => {
    const chat = chatNow(press);
    if (chat === null || standingOf(chat) !== stood || isAtPlace(chat, press))
      enough.abort();
  };
  const stopLooking = getOpenEpicRegistry().peek(epicId)?.store.subscribe(look);
  const tooLate = setTimeout(() => {
    enough.abort();
  }, SHOWN_WITHIN_MS);
  try {
    while (!waiting.aborted) {
      const reading = readListsAgain(press, waiting);
      // The list can show it already, and a read can hang.
      look();
      await reading;
      await pause(waiting);
    }
  } finally {
    clearTimeout(tooLate);
    stopLooking?.();
  }
}

function sayDone(press: Press): void {
  const { chatId, epicId, hostId, order, personId, place } = press;
  const chat = chatNow(press);
  if (chat === null || !isAtPlace(chat, press)) return;
  const done = { order, hostId, chatId, place };
  putHeading(roleChangeKey(personId, epicId), order, done);
}

function rowKey({ personId, epicId, chatId }: RowOfChange): string {
  return roleChangeKey(personId, epicId, chatId);
}

function isOnItsWay(row: RowOfChange): boolean {
  const change = useRoleChangeStore.getState().changes.get(rowKey(row));
  return change?.kind === "on-its-way";
}

function putOnItsWay(press: Press, sentAt: number | null): void {
  putChange(rowKey(press), { kind: "on-its-way", order: press.order, sentAt });
}

function refuse(
  row: RowOfChange,
  { reason, connections }: RefusalCause,
  isListLate: boolean,
): void {
  const { hostId, place, stoodAtPress } = row;
  putChange(rowKey(row), {
    kind: "refused",
    refusal: { hostId, reason, connections },
    place,
    stoodAtPress,
    stood: standingNow(row),
    isListLate,
  });
}

/** Leaves the word of a press that came after the one counted `order`. */
function putHeading(key: string, order: number, done: DoneChange | null): void {
  useRoleChangeStore.setState((state) =>
    (state.headings.get(key)?.order ?? order) > order
      ? state
      : { headings: new Map(state.headings).set(key, { order, done }) },
  );
}

/** The chat in the task's list, `null` when it is in none. */
function chatNow({ epicId, chatId }: ChatInTask): ChatProjection | null {
  const task = getOpenEpicRegistry().peek(epicId);
  return chatRow(task?.store.getState().chats.byId ?? {}, chatId);
}

function standingNow(where: ChatInTask): string | null {
  const chat = chatNow(where);
  return chat === null ? null : standingOf(chat);
}

/** Resolves when the lists that show the chat were read, or take too long. */
async function readListsAgain(
  press: Press,
  signal: AbortSignal,
): Promise<void> {
  const { epicId, hostId, personId, queryClient, viewerHostId } = press;
  const listHostId = getOpenEpicRegistry().peek(epicId)?.hostId ?? null;
  const hostIds = [...new Set([hostId, viewerHostId, listHostId])];
  for (const each of hostIds) invalidateEpicChatRecords(queryClient, each);
  invalidateCloudChatList(queryClient, {
    hostId: viewerHostId,
    viewerUserId: personId,
    taskId: epicId,
  });
  // Joins the reads that have just begun.
  const reads = hostIds.map((each) =>
    queryClient.refetchQueries(
      {
        queryKey: hostQueryKeys.methodScope(each, LIST_METHOD),
        type: "active",
      },
      { cancelRefetch: false },
    ),
  );
  const wereRead = new AbortController();
  void Promise.all(reads).finally(() => {
    wereRead.abort();
  });
  await pause(AbortSignal.any([signal, wereRead.signal]));
}

/** Resolves after a pause, or at once when `signal` is aborted. */
async function pause(signal: AbortSignal): Promise<void> {
  try {
    await waitUnlessAborted(AGAIN_AFTER_MS, signal, "Nothing to wait for");
  } catch {
    // Who waits looks at the signal itself.
  }
}

import type { QueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  CHAT_ROLE_CHANGE_MAX_CHATS,
  roleChangePreviewFor,
  roleChangeResultsFor,
  type ChangeChatRoleRequest,
  type ChangeChatRoleResponse,
  type ChatRolePlace,
  type PreviewChatRoleChangeRequest,
} from "@traycer/protocol/host/epic/chat-role-change";
import {
  CHAT_RECORD_SELECT_LIST_MINOR,
  LIST_CHAT_RECORDS_MAX_IDS,
  rowsAnswerForIds,
  type ChatKind,
  type ChatRecordRowsAnswer,
} from "@traycer/protocol/host/epic/chat-records";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { chatRow } from "@/components/task-bots/chat-rows";
import { readCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import {
  isThere,
  planRoleChanges,
  type ChatToSend,
} from "@/lib/chat-role-change/plan-role-changes";
import {
  COMPUTER_IS_OFF,
  isAtPlace,
  putChange,
  roleChangeKey,
  standingOf,
  useRoleChangeStore,
  type ForeseenChange,
  type GoingAlong,
  type HeadingWord,
  type RefusalCause,
  type RoleChange,
  type RoleChangeQuestion,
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
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { waitUnlessAborted } from "@/lib/wait-unless-aborted";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** Between two tries of one request, and the longest wait for the lists. */
const AGAIN_AFTER_MS = 5_000;
/**
 * A row waits no longer for the list to show what was done: another device can
 * have put the chat back before any list had it.
 */
const SHOWN_WITHIN_MS = 60_000;

/** The chat is not where the task's list has it, so the list is behind. */
const LIST_IS_BEHIND: readonly string[] = [
  "on-another-computer",
  "changed-since-asked",
];

/** Nothing is sent to any computer when one of them says this at first. */
const STOPS_THE_PRESS: readonly string[] = [
  "connected",
  "too-many",
  "picked-together",
];

const LIST_METHOD = "epic.listChatRecords";

const NOTHING_ALONG: GoingAlong = {
  workers: 0,
  threadsToBots: 0,
  archivedThreadsToBots: 0,
};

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

/** It outlives the window and the task, and ends with the person's session. */
interface Press {
  readonly order: number;
  readonly personId: string;
  readonly epicId: string;
  readonly place: ChatRolePlace;
  /** Whether more than one chat was picked for it. */
  readonly isForSeveral: boolean;
  /** Aborted at its end, or when the person signs out: nothing follows. */
  readonly over: AbortSignal;
  /** Its rows on their way to their ends. It lasts until all are there. */
  readonly showing: Promise<void>[];
}

interface PressedChat extends ChatToSend {
  /** Where the chat stood when the last request went out, or at the press. */
  stood: string | null;
}

/** What one computer has to do for a press, in one request at a time. */
interface Part extends Press, RoleChangeWay {
  readonly hostId: string;
  readonly chats: readonly PressedChat[];
}

/** Why nothing was done, `null` when the chat is where it was to go. */
interface End {
  readonly cause: RefusalCause | null;
  /** The connection that said it, `null` for the app's own word. */
  readonly heardOn: AbortSignal | null;
}

interface Ended {
  readonly part: Part;
  readonly ends: ReadonlyMap<PressedChat, End>;
  /** Why the computer did, or would do, nothing of the whole request. */
  readonly stopped: RefusalCause | null;
}

/** What can be sent for a part. */
interface Ready {
  readonly part: Part;
  readonly request: ChangeChatRoleRequest;
  /** By bot, what the person has to know of before it is sent. */
  readonly along: ReadonlyMap<string, GoingAlong>;
  /** What the computer said is good on this connection alone. */
  readonly connection: AbortSignal;
}

/** By task, how many can put a question to the person. */
const askingIn = new Map<string, number>();
let presses = 0;

/**
 * Lets presses in the task ask the person, until the result is called. The last
 * one to go answers the open questions with no.
 */
export function takeRoleChangeQuestions(epicId: string): () => void {
  askingIn.set(epicId, (askingIn.get(epicId) ?? 0) + 1);
  return () => {
    const left = (askingIn.get(epicId) ?? 0) - 1;
    if (left > 0) {
      askingIn.set(epicId, left);
      return;
    }
    askingIn.delete(epicId);
    for (const question of useRoleChangeStore.getState().questions)
      if (question.epicId === epicId) question.answer(false);
  };
}

/** Empties the heading of the task, also for the presses still on their way. */
export function forgetDoneChange(epicId: string): void {
  presses += 1;
  const personId = readCloudChatViewerId();
  putHeading(personId, epicId, { order: presses, done: null, stopped: null });
}

/** The `order` of the last press. */
export function lastPress(): number {
  return presses;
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
    stood: standingOf(chat),
    isListLate: false,
  });
}

/**
 * Asks what would happen, asks the person if need be, and changes the chats.
 * Does nothing while another press has one of them.
 */
export function changeChatRole(
  { epicId, hostId, chats, place }: RoleChange,
  way: RoleChangeWay,
): Promise<void> {
  const toSend = chats.map((chat) => ({ ...chat, along: [] }));
  return makePress(epicId, place, [{ ...way, hostId, chats: toSend }]);
}

/**
 * {@link changeChatRole} for all that were picked together. No computer is sent
 * a change before every one of them has said what would happen.
 */
export async function changeChatRoles(
  epicId: string,
  picked: readonly ChatProjection[],
  place: ChatRolePlace,
  wayTo: (hostId: string) => RoleChangeWay,
): Promise<void> {
  const task = getOpenEpicRegistry().peek(epicId);
  if (task === null) return;
  if (picked.length > CHAT_ROLE_CHANGE_MAX_CHATS) {
    presses += 1;
    const personId = readCloudChatViewerId();
    const word = { order: presses, done: null, stopped: "too-many" } as const;
    putHeading(personId, epicId, word);
    return;
  }
  const plan = planRoleChanges(task.store.getState(), picked, place);
  await makePress(
    epicId,
    place,
    [...plan].map(([hostId, chats]) => ({ ...wayTo(hostId), hostId, chats })),
  );
}

async function makePress(
  epicId: string,
  place: ChatRolePlace,
  requests: readonly (RoleChangeWay & {
    readonly hostId: string;
    readonly chats: readonly ChatToSend[];
  })[],
): Promise<void> {
  const personId = readCloudChatViewerId();
  const task = { personId, epicId };
  const ids = requests.flatMap(({ chats }) => idsOf(chats));
  if (ids.length === 0 || ids.some((id) => pressOn(task, id) !== null)) return;
  const over = new AbortController();
  const stopListening = useAuthStore.subscribe(() => {
    if (readCloudChatViewerId() !== personId) over.abort();
  });
  const letGo = requests.map(({ hostId }) => holdConnection(hostId));
  presses += 1;
  const press: Press = {
    ...task,
    order: presses,
    place,
    isForSeveral: ids.length > 1,
    over: over.signal,
    showing: [],
  };
  const parts = requests.map((request): Part => ({
    ...press,
    ...request,
    chats: request.chats.map((chat) => ({
      ...chat,
      stood: standingNow(task, chat.id),
    })),
  }));
  if (press.isForSeveral) say(press, { done: null, stopped: null });
  try {
    await follow(parts);
    await Promise.all(press.showing);
  } finally {
    stopListening();
    for (const letConnectionGo of letGo) letConnectionGo();
    over.abort();
    for (const part of parts) letRowsGo(part, part.chats);
  }
}

async function follow(parts: readonly Part[]): Promise<void> {
  for (const part of parts) putOnItsWay(part, null);
  const all = await Promise.all(parts.map(foresee));
  const stopping = all.find(
    ({ stopped }) =>
      stopped !== null && STOPS_THE_PRESS.includes(stopped.reason),
  );
  if (stopping !== undefined) {
    showEnds(stopping, true);
    for (const part of parts)
      if (part !== stopping.part) letRowsGo(part, part.chats);
    return;
  }
  for (const each of all) showEnds(each, true);
  const ready = all.flatMap((each) => each.ready ?? []);
  const accepted = new Map<string, GoingAlong>();
  if (!(await isAccepted(ready, accepted))) return;
  const isAlone = ready.length === 1;
  await Promise.all(ready.map((each) => change(each, accepted, isAlone)));
}

/** `isAlone` says that no other computer changes chats for the press. */
async function change(
  first: Ready,
  accepted: Map<string, GoingAlong>,
  isAlone: boolean,
): Promise<void> {
  let ready: Ready | null = first;
  for (let mayAskAnew = true; ready !== null;) {
    let { part } = ready;
    if (part.chats.every((chat) => whyUnlike(part, chat) === null)) {
      const isOutdated = await settle(ready, mayAskAnew, isAlone);
      if (!isOutdated) return;
      mayAskAnew = false;
      const ends = await endsThere(part);
      showEnds({ part, ends, stopped: null }, isAlone);
      part = { ...part, chats: part.chats.filter((chat) => !ends.has(chat)) };
    }
    putOnItsWay(part, null);
    const foreseen = await foresee(part);
    showEnds(foreseen, isAlone);
    ready = foreseen.ready;
    if (ready !== null && !(await isAccepted([ready], accepted))) return;
  }
}

/**
 * What can be sent for the part, and why the rest cannot. Only chats that can
 * change are sent: for any other the person was not told what goes along.
 */
async function foresee(
  part: Part,
): Promise<Ended & { readonly ready: Ready | null }> {
  const { epicId, place } = part;
  const ends = new Map<PressedChat, End>();
  let { chats } = part;
  const leaveOut = (why: (chat: PressedChat) => End | null): void => {
    for (const chat of chats) {
      const end = why(chat);
      if (end !== null) ends.set(chat, end);
    }
    chats = chats.filter((chat) => !ends.has(chat));
  };
  for (;;) {
    leaveOut((chat) => {
      const unlike = whyUnlike(part, chat);
      return unlike === null ? null : ownEnd(unlike);
    });
    if (chats.length === 0) return { part, ends, stopped: null, ready: null };
    const chatIds = chats.map(({ id }) => id);
    const asked: ChangeAsked = { kind: "change", epicId, chatIds, place };
    const connection = askingOn(part, chats);
    const answer =
      connection === null ? null : await ask(part, asked, connection);
    if (connection === null || answer === null) {
      leaveOut(() => unsent(part));
      return { part, ends, stopped: null, ready: null };
    }
    const { mark, maxChats } = answer;
    const stopped =
      answer.stopped ?? (chats.length > maxChats ? causeOf("too-many") : null);
    const untried = whyUntried(answer.chats, stopped);
    const along = new Map<string, GoingAlong>();
    const said = new Map(answer.chats.map((chat) => [chat.chatId, chat]));
    leaveOut((chat) => {
      const row = said.get(chat.id);
      if (row?.status === "refused") return heardEnd(part, row);
      if (row?.status === "already-there") return heardEnd(part, null);
      if (row === undefined || stopped !== null) return heardEnd(part, untried);
      if (chat.kind === "bot") along.set(chat.id, row);
      // Only a bot has threads that become bots.
      return chat.kind !== "bot" &&
        row.threadsToBots + row.archivedThreadsToBots > 0
        ? heardEnd(part, causeOf("changed-since-asked"))
        : null;
    });
    if (stopped !== null || mark === null)
      return { part, ends, stopped, ready: null };
    if (chats.length < chatIds.length) continue;
    const request = { ...asked, requestId: crypto.randomUUID(), mark };
    const sent = { ...part, chats };
    const ready = { part: sent, request, along, connection };
    return { part, ends, stopped, ready };
  }
}

/** Why the chat is not the one the person pressed, `null` while it is. */
function whyUnlike(part: Part, pressed: PressedChat): string | null {
  const chat = chatNow(part, pressed.id);
  return chat === null
    ? "not-sent"
    : whyUnlikeRow(part, pressed, chat.hostId, chat.chatKind);
}

function whyUnlikeRow(
  part: Part,
  pressed: PressedChat,
  hostId: string | null,
  kind: ChatKind | undefined,
): string | null {
  if (hostId !== part.hostId) return "on-another-computer";
  return kind === pressed.kind ? null : "changed-since-asked";
}

/**
 * The chats that are not the ones the person pressed by the word of their
 * computer: the task's list can be behind.
 */
async function endsThere(part: Part): Promise<ReadonlyMap<PressedChat, End>> {
  const { chats, client, epicId, over } = part;
  const ends = new Map<PressedChat, End>();
  for (let from = 0; from < chats.length; from += LIST_CHAT_RECORDS_MAX_IDS) {
    const asked = chats.slice(from, from + LIST_CHAT_RECORDS_MAX_IDS);
    const ids = asked.map(({ id }) => id);
    let rows: ChatRecordRowsAnswer["chats"] = [];
    try {
      const answer = await client?.requestWithSignalRequiringHostMethodVersion(
        LIST_METHOD,
        {
          epicId,
          hasDocReplica: false,
          knownRevision: null,
          select: { kind: "ids", ids },
        },
        over,
        {
          method: LIST_METHOD,
          version: { major: 1, minor: CHAT_RECORD_SELECT_LIST_MINOR },
        },
      );
      rows = rowsAnswerForIds(ids, answer)?.chats ?? [];
    } catch {
      // Then nothing says that they are as they were.
    }
    for (const chat of asked) {
      const row = rows.find(({ chatId }) => chatId === chat.id);
      const unlike =
        row === undefined
          ? "changed-since-asked"
          : whyUnlikeRow(part, chat, row.originHostId, row.chatKind);
      if (unlike !== null) ends.set(chat, heardEnd(part, causeOf(unlike)));
    }
  }
  return ends;
}

/** The connection on which the computer said that it can do it, if any. */
function askingOn(
  { epicId, hostId, over, personId, place, queryClient }: Part,
  chats: readonly PressedChat[],
): AbortSignal | null {
  const supported = readSupportedChanges(queryClient, personId, epicId, hostId);
  const connection = connectionTo(hostId);
  return connection !== null &&
    supported !== null &&
    chats.every(({ kind }) =>
      supported.changes.some(
        ({ from, to }) => from === kind && to === place.kind,
      ),
    )
    ? AbortSignal.any([over, connection])
    : null;
}

/** The answer to "What would happen?", `null` for none that can be used. */
async function ask(
  { client, hostId }: Part,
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
 * Whether the person agrees to what goes along with the bots. Asks once for all
 * of them, and not for what was accepted for the same bot before.
 */
async function isAccepted(
  all: readonly Ready[],
  accepted: Map<string, GoingAlong>,
): Promise<boolean> {
  const bots = all.flatMap(({ along }) => [...along]);
  const isNew = bots.some(([id, along]) =>
    bringsMore(along, accepted.get(id) ?? NOTHING_ALONG),
  );
  if (!isNew) return true;
  const [{ part }] = all;
  const about = {
    kind: "goes-along",
    bots: bots.length,
    along: totalOf(bots.map(([, along]) => along)),
  } as const;
  const connection = AbortSignal.any(all.map((each) => each.connection));
  if (!(await askPerson(part, bots[0][0], about, connection))) {
    for (const each of all) letRowsGo(each.part, each.part.chats);
    return false;
  }
  for (const [id, along] of bots) accepted.set(id, along);
  return true;
}

function totalOf(all: readonly GoingAlong[]): GoingAlong {
  const total = (count: keyof GoingAlong): number =>
    all.reduce((sum, along) => sum + along[count], 0);
  return {
    workers: total("workers"),
    threadsToBots: total("threadsToBots"),
    archivedThreadsToBots: total("archivedThreadsToBots"),
  };
}

function bringsMore(along: GoingAlong, accepted: GoingAlong): boolean {
  return (
    along.workers > accepted.workers ||
    along.threadsToBots > accepted.threadsToBots ||
    along.archivedThreadsToBots > accepted.archivedThreadsToBots
  );
}

/**
 * Sends the request, unchanged again and again while an end is not known. It
 * goes out first on `connection` or not at all. Resolves with whether all of it
 * is to be asked anew.
 */
async function settle(
  { part, request, connection }: Ready,
  mayAskAnew: boolean,
  isAlone: boolean,
): Promise<boolean> {
  const { chats, over } = part;
  for (const chat of chats) chat.stood = standingNow(part, chat.id);
  putOnItsWay(part, Date.now());
  const shown = new Set<PressedChat>();
  for (let wasResent = false; ; wasResent = true) {
    const answer = await send(part, request, wasResent ? over : connection);
    if (over.aborted) return false;
    // Nothing is known of an earlier try, whatever became of this one.
    if (answer === "not-done" && !wasResent) {
      const ends = new Map(chats.map((chat) => [chat, unsent(part)]));
      showEnds({ part, ends, stopped: null }, isAlone);
      return false;
    }
    if (typeof answer !== "string") {
      const ends = endsOf(part, answer);
      const isLast = ends.size === chats.length;
      // A repeat can come after a later choice, which has to stand.
      if (
        mayAskAnew &&
        !wasResent &&
        isLast &&
        [...ends.values()].every(
          ({ cause }) => cause?.reason === "changed-since-asked",
        )
      )
        return true;
      // The computer judges a refused chat anew while another is not known.
      const last = new Map(
        [...ends].filter(
          ([chat, { cause }]) => !shown.has(chat) && (isLast || cause === null),
        ),
      );
      const stopped = isLast ? answer.stopped : null;
      showEnds({ part, ends: last, stopped }, isAlone);
      for (const chat of last.keys()) shown.add(chat);
      if (shown.size === chats.length) return false;
      await readListsAgain(part, over);
    }
    await pause(over);
  }
}

/** One try. No answer is no refusal: the computer can have the request. */
async function send(
  { client, hostId }: Part,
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
  return { cause: causeOf(reason), heardOn: null };
}

function unsent({ hostId }: Part): End {
  return ownEnd(computerIsOff(hostId) ? COMPUTER_IS_OFF : "not-sent");
}

/** To be called as soon as the computer has said it. */
function heardEnd({ hostId }: Part, cause: RefusalCause | null): End {
  return { cause, heardOn: connectionTo(hostId) };
}

/** Without the chats whose end the computer does not know. */
function endsOf(
  part: Part,
  answer: ChangeChatRoleResponse,
): ReadonlyMap<PressedChat, End> {
  const { chats } = part;
  const chatIds = chats.map(({ id }) => id);
  const results = roleChangeResultsFor(chatIds, answer, "change");
  const untried = whyUntried(results, answer.stopped);
  const ends = new Map<PressedChat, End>();
  results.forEach((result, index) => {
    const { status } = result;
    if (status === "not-known") return;
    let cause: RefusalCause | null = null;
    if (status === "refused") cause = result;
    else if (status === "not-tried") cause = untried;
    ends.set(chats[index], heardEnd(part, cause));
  });
  return ends;
}

/** The cause stands with the chats that are refused, if there are any. */
function whyUntried(
  chats: readonly { readonly status: string }[],
  stopped: RefusalCause | null,
): RefusalCause {
  return stopped === null || chats.some(({ status }) => status === "refused")
    ? causeOf("not-tried")
    : stopped;
}

/** `isAlone` says that `ended.stopped` left the whole press undone. */
function showEnds(ended: Ended, isAlone: boolean): void {
  ended.part.showing.push(show(ended, isAlone));
}

/** Lets each row go once the list shows its end, or says why there is none. */
async function show(
  { part, ends, stopped }: Ended,
  isAlone: boolean,
): Promise<void> {
  // What is said of an only chat is said of the whole press.
  const only = part.isForSeveral ? undefined : [...ends.values()].at(0);
  const whole = only === undefined ? stopped : only.cause;
  if (isAlone && whole !== null && (await isSaidOnce(part, ends, whole))) {
    letRowsGo(part, [...ends.keys()]);
    return;
  }
  const done = [...ends].flatMap(([chat, { cause }]) =>
    cause === null ? [chat] : [],
  );
  await Promise.all([showDone(part, done), showRefused(part, ends)]);
}

/** Says what is about all the picked chats, where it is not for their rows. */
async function isSaidOnce(
  part: Part,
  ends: ReadonlyMap<PressedChat, End>,
  { reason }: RefusalCause,
): Promise<boolean> {
  const { epicId, isForSeveral, over } = part;
  if (reason === "too-many" || reason === "picked-together") {
    if (isForSeveral) say(part, { done: null, stopped: reason });
    return isForSeveral;
  }
  if (reason !== "connected") return false;
  for (const [{ id }, { cause, heardOn }] of ends) {
    if (cause?.reason !== reason || heardOn === null) continue;
    await readListsAgain(part, over);
    if (heardOn.aborted || !askingIn.has(epicId)) return false;
    const { connections } = cause;
    const about = { kind: "connected", connections, isForSeveral } as const;
    await askPerson(part, id, about, heardOn);
    return true;
  }
  return false;
}

async function showRefused(
  part: Part,
  ends: ReadonlyMap<PressedChat, End>,
): Promise<void> {
  const refused = [...ends].flatMap(([chat, { cause, heardOn }]) =>
    cause === null ? [] : [{ chat, cause, isHeard: heardOn !== null }],
  );
  if (refused.some(({ isHeard }) => isHeard))
    await readListsAgain(part, part.over);
  if (part.over.aborted) return;
  for (const { chat, cause, isHeard } of refused) {
    const stood = standingNow(part, chat.id);
    const { hostId, place } = part;
    putChange(rowKey(part, chat.id), {
      kind: "refused",
      refusal: { hostId, reason: cause.reason, connections: cause.connections },
      place,
      stood,
      isListLate:
        isHeard &&
        LIST_IS_BEHIND.includes(cause.reason) &&
        stood === chat.stood,
    });
  }
  letRowsGo(
    part,
    refused.map(({ chat }) => chat),
  );
}

/** Waits until the list shows the chats elsewhere than before the change. */
async function showDone(
  part: Part,
  chats: readonly PressedChat[],
): Promise<void> {
  if (chats.length === 0) return;
  const { epicId, over } = part;
  const shown = new AbortController();
  const waiting = AbortSignal.any([over, shown.signal]);
  const look = (): void => {
    const areShown = chats.every(({ id, stood }) => {
      const chat = chatNow(part, id);
      return (
        chat === null || standingOf(chat) !== stood || isAtPlace(chat, part)
      );
    });
    if (areShown) shown.abort();
  };
  const stopLooking = getOpenEpicRegistry().peek(epicId)?.store.subscribe(look);
  const until = Date.now() + SHOWN_WITHIN_MS;
  try {
    while (!waiting.aborted && Date.now() < until) {
      await readListsAgain(part, waiting);
      look();
      await pause(waiting);
    }
  } finally {
    stopLooking?.();
  }
  if (!over.aborted) sayDone(part, chats);
  letRowsGo(part, chats);
}

function sayDone(part: Part, chats: readonly PressedChat[]): void {
  const { epicId, hostId, order, personId, place } = part;
  const state = getOpenEpicRegistry().peek(epicId)?.store.getState();
  if (state === undefined) return;
  const isNowThere = (id: string): boolean => {
    const chat = chatRow(state.chats.byId, id);
    return chat !== null && isThere(state, chat, place);
  };
  const there = chats.flatMap(({ id, along }) => {
    const chat = chatNow(part, id);
    return chat !== null && isAtPlace(chat, part)
      ? [id, ...along.filter(isNowThere)]
      : [];
  });
  if (there.length === 0) return;
  const key = roleChangeKey(personId, epicId);
  const word = useRoleChangeStore.getState().headings.get(key);
  // Another part of the press can have said something.
  const said = word?.order === order ? word.done : null;
  const [chatId, ...others] =
    said === null ? there : [said.chatId, ...said.others, ...there];
  say(part, { done: { order, hostId, chatId, others, place }, stopped: null });
}

/**
 * Resolves with the answer: a no when nobody is there to give one, and when
 * `connection` ends, for what is asked was said on it.
 */
function askPerson(
  { epicId, order, over, place }: Part,
  chatId: string,
  about: RoleChangeQuestion["about"],
  connection: AbortSignal,
): Promise<boolean> {
  const stands = AbortSignal.any([over, connection]);
  if (!askingIn.has(epicId) || stands.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const answer = (goOn: boolean): void => {
      useRoleChangeStore.setState(({ questions }) => ({
        questions: questions.filter((each) => each.answer !== answer),
      }));
      resolve(goOn);
    };
    const question = { press: order, epicId, chatId, place, about, answer };
    useRoleChangeStore.setState(({ questions }) => ({
      questions: [...questions, question],
    }));
    stands.addEventListener("abort", () => answer(false), { once: true });
  });
}

type OwnTask = Pick<Press, "personId" | "epicId">;

function rowKey({ personId, epicId }: OwnTask, chatId: string): string {
  return roleChangeKey(personId, epicId, chatId);
}

/** The `order` of the press that has the chat, `null` when none has. */
function pressOn(task: OwnTask, chatId: string): number | null {
  const change = useRoleChangeStore
    .getState()
    .changes.get(rowKey(task, chatId));
  return change?.kind === "on-its-way" ? change.order : null;
}

function idsOf(chats: readonly ChatToSend[]): readonly string[] {
  return chats.flatMap(({ id, along }) => [id, ...along]);
}

function putOnItsWay(part: Part, sentAt: number | null): void {
  const { order } = part;
  for (const id of idsOf(part.chats))
    putChange(rowKey(part, id), { kind: "on-its-way", order, sentAt });
}

/** Leaves the rows that say something else by now. */
function letRowsGo(part: Part, chats: readonly ChatToSend[]): void {
  for (const id of idsOf(chats))
    if (pressOn(part, id) === part.order) putChange(rowKey(part, id), null);
}

function say(
  { epicId, order, personId }: Press,
  word: Omit<HeadingWord, "order">,
): void {
  putHeading(personId, epicId, { order, ...word });
}

/** Leaves the word of a press that came later. */
function putHeading(personId: string, epicId: string, word: HeadingWord): void {
  const key = roleChangeKey(personId, epicId);
  useRoleChangeStore.setState((state) =>
    (state.headings.get(key)?.order ?? 0) > word.order
      ? state
      : { headings: new Map(state.headings).set(key, word) },
  );
}

/** The chat in the task's list, `null` when it is in none. */
function chatNow(
  { epicId }: Pick<Press, "epicId">,
  chatId: string,
): ChatProjection | null {
  const task = getOpenEpicRegistry().peek(epicId);
  return chatRow(task?.store.getState().chats.byId ?? {}, chatId);
}

function standingNow(task: OwnTask, chatId: string): string | null {
  const chat = chatNow(task, chatId);
  return chat === null ? null : standingOf(chat);
}

/** Resolves when the lists that show the chats were read, or take too long. */
async function readListsAgain(part: Part, signal: AbortSignal): Promise<void> {
  const { epicId, hostId, personId, queryClient, viewerHostId } = part;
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

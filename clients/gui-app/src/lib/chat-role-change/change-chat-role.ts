import type { QueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  CHAT_ROLE_CHANGE_MAX_CHATS,
  roleChangePreviewFor,
  roleChangeResultsFor,
  type ChangeChatRoleRequest,
  type ChangeChatRoleResponse,
  type ChatRoleChangeResult,
  type ChatRolePlace,
  type PreviewChatRoleChangeRequest,
} from "@traycer/protocol/host/epic/chat-role-change";
import type { ChatKind } from "@traycer/protocol/host/epic/chat-records";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { chatRow } from "@/components/task-bots/chat-rows";
import { readCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import {
  COMPUTER_IS_OFF,
  isAtPlace,
  pressHolding,
  roleChangeKey,
  standingOf,
  useRoleChangeStore,
  type ChangeOnItsWay,
  type DoneChange,
  type ForeseenChange,
  type GoingAlong,
  type Refusal,
  type RefusalCause,
  type RefusedChange,
  type RoleChange,
  type RoleChangeQuestion,
} from "@/lib/chat-role-change/role-change-store";
import {
  ASK_METHOD,
  CHANGE_METHOD,
  computerIsOff,
  holdConnection,
  readSupportedChanges,
  requiresAlso,
  type SupportedChanges,
} from "@/lib/chat-role-change/supported-changes";
import { invalidateCloudChatList } from "@/lib/chats/cloud-chat-list-cache";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** Between two tries of one request, and the longest wait for the lists. */
const AGAIN_AFTER_MS = 5_000;
/**
 * A row waits no longer for a list to show what was done: another device can
 * have put the chat back before any list had it.
 */
const SHOWN_WITHIN_MS = 60_000;

/** The chat is not where the task's list has it, so the list is behind. */
const LIST_IS_BEHIND: readonly string[] = [
  "on-another-computer",
  "changed-since-asked",
];

const NOTHING_ALONG: GoingAlong = {
  workers: 0,
  threadsToBots: 0,
  archivedThreadsToBots: 0,
};

/** What a press takes with it from where it is made. */
export interface RoleChangeWay {
  /** Reaches the computer of the chats, `null` when nothing does. */
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly queryClient: QueryClient;
  /** The computer whose lists the task shows. */
  readonly viewerHostId: string | null;
}

type ChangeAsked = Extract<
  PreviewChatRoleChangeRequest,
  { readonly kind: "change" }
>;

/** How it ended for one chat. */
interface End {
  readonly status: Exclude<ChatRoleChangeResult["status"], "not-known">;
  /** Why nothing was done, `null` when it is where it was to go. */
  readonly cause: RefusalCause | null;
  readonly knownAt: number;
}

/** It outlives the window and the task, and ends with the person's session. */
interface Press extends RoleChangeWay {
  readonly order: number;
  readonly personId: string;
  readonly epicId: string;
  readonly hostId: string;
  /** The chats it was made for. An Undo can end for more. */
  readonly chatIds: readonly string[];
  /** `null` for an Undo. */
  readonly place: ChatRolePlace | null;
  /** Where the chats of the task stood when its last request went out. */
  stood: ReadonlyMap<string, string>;
  /** By chat, `null` while the end is not known. A known one never changes. */
  readonly ends: Map<string, End | null>;
  /** What takes back all that it changed, once every end is known. */
  undo: ChangeChatRoleResponse["undo"];
  /** Aborted at its end, or when the person signs out: nothing follows. */
  readonly over: AbortSignal;
}

/** The tasks where somebody is there to answer. */
const askingIn = new Set<string>();
let presses = 0;

/** Lets presses in the task ask the person, until the result is called. */
export function takeRoleChangeQuestions(epicId: string): () => void {
  askingIn.add(epicId);
  return () => {
    askingIn.delete(epicId);
    for (const { change, answer } of useRoleChangeStore.getState().questions)
      if (change.epicId === epicId) answer(false);
  };
}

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
  putRefused(roleChangeKey(readCloudChatViewerId(), epicId, chat.id), {
    kind: "refused",
    refusal: { of: "change", hostId, reason: COMPUTER_IS_OFF, connections: [] },
    place: null,
    stood: standingOf(chat),
  });
}

/** Asks what would happen, asks the person if need be, and changes the chats. */
export async function changeChatRole(
  change: RoleChange,
  way: RoleChangeWay,
): Promise<void> {
  const { epicId, hostId, place } = change;
  const kinds = new Map(change.chats.map(({ id, kind }) => [id, kind]));
  const chatIds = [...kinds.keys()];
  const made = { ...way, epicId, hostId, chatIds, place };
  await withPress(made, null, async (press) => {
    if (refusesSelection(press)) return;
    let connection: AbortSignal | null = null;
    let accepted = NOTHING_ALONG;
    for (const mayAskAgain of [true, false]) {
      if (connection === null || connection.aborted)
        connection = askingOn(press, (can) => canMakeChange(can, change));
      const asked: ChangeAsked = { kind: "change", epicId, chatIds, place };
      const foreseen =
        connection === null ? null : await foresee(press, asked, connection);
      if (connection === null || foreseen === null) {
        refuseUnsent(press);
        return;
      }
      const { mark } = foreseen;
      if ((await endsUnsent(press, kinds, foreseen)) || mark === null) {
        await sayConnected(press, change, connection);
        return;
      }
      const bots = foreseen.chats.flatMap((chat) =>
        chat.status === "can-change" && kinds.get(chat.chatId) === "bot"
          ? [chat]
          : [],
      );
      const along = goingAlong(bots);
      if (bringsMore(along, accepted)) {
        const botIds = bots.map(({ chatId }) => chatId);
        const about = { kind: "goes-along", botIds, along } as const;
        if (!(await askPerson(press, change, about, connection))) return;
        accepted = along;
      }
      const requestId = crypto.randomUUID();
      const how = await settle(press, {
        request: { ...asked, requestId, mark },
        connection,
        mayAskAgain,
      });
      if (how === "not-sent") refuseUnsent(press);
      if (how === "shown") await sayConnected(press, change, connection);
      if (how !== "outdated") return;
      for (const id of chatIds) press.ends.set(id, null);
      changePress(press, { sentAt: null });
    }
  });
}

/** Takes back a change that is done. */
export async function undoRoleChange(
  epicId: string,
  done: DoneChange,
  way: RoleChangeWay,
): Promise<void> {
  const { hostId, undo } = done;
  if (undo === null) return;
  const { chatIds, undoId } = undo;
  const made = { ...way, epicId, hostId, chatIds, place: null };
  await withPress(made, undoId, async (press) => {
    const say = (change: DoneChange | null): void => {
      if (press.over.aborted) return;
      putHeading(roleChangeKey(press.personId, epicId), press.order, change);
    };
    say({ ...done, undoRefused: null });
    const connection = askingOn(press, (can) => can.undo);
    const requestId = crypto.randomUUID();
    const how =
      connection === null
        ? "not-sent"
        : await settle(press, {
            request: { kind: "undo", epicId, requestId, undoId },
            connection,
            mayAskAgain: false,
          });
    if (how === "not-sent") refuseUnsent(press);
    const cause = [...press.ends.values()].find((end) => end?.cause)?.cause;
    say(cause ? { ...done, undoRefused: refusalOf(press, cause) } : null);
  });
}

export function canMakeChange(
  supported: SupportedChanges,
  change: RoleChange,
): boolean {
  return change.chats.every(({ kind }) =>
    supported.changes.some(
      ({ from, to }) => from === kind && to === change.place.kind,
    ),
  );
}

/**
 * The connection on which the computer said that it can do it. What it answers
 * there is good for that connection alone. `null` when there is none.
 */
function askingOn(
  press: Press,
  canDoIt: (supported: SupportedChanges) => boolean,
): AbortSignal | null {
  const { epicId, hostId, over, personId, queryClient } = press;
  const supported = readSupportedChanges(queryClient, personId, epicId, hostId);
  if (supported === null || !canDoIt(supported)) return null;
  const connection = holdConnection(hostId, over);
  return connection === null ? null : AbortSignal.any([over, connection]);
}

/** The answer to "What would happen?", `null` for none that can be used. */
async function foresee(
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

/** Refuses all of a selection that no one computer takes in one request. */
function refusesSelection(press: Press): boolean {
  const { chatIds, epicId, hostId } = press;
  const elsewhere = chatIds.filter(
    (id) => (chatNow(epicId, id)?.hostId ?? hostId) !== hostId,
  );
  if (elsewhere.length > 0)
    refuse(press, (id) =>
      elsewhere.includes(id) ? "on-another-computer" : "not-sent",
    );
  else if (chatIds.length > CHAT_ROLE_CHANGE_MAX_CHATS)
    refuse(press, () => "too-many");
  else return false;
  return true;
}

/** Ends the press where the answer to "What would happen?" sends nothing. */
async function endsUnsent(
  press: Press,
  kinds: ReadonlyMap<string, ChatKind>,
  foreseen: ForeseenChange,
): Promise<boolean> {
  const { chats, mark, maxChats, stopped } = foreseen;
  if (hasOtherRoles(press, kinds, foreseen)) {
    await readListsAgain(press);
    refuse(press, () => "changed-since-asked");
    return true;
  }
  if (mark === null || chats.every(({ status }) => status !== "can-change")) {
    for (const chat of chats) {
      const { chatId, status } = chat;
      const result =
        status === "can-change"
          ? ({ chatId, status: "not-tried" } as const)
          : chat;
      press.ends.set(chatId, endOf(result, stopped));
    }
    await settle(press, null);
    return true;
  }
  if (chats.length <= maxChats) return false;
  refuse(press, () => "too-many");
  return true;
}

/**
 * Whether a chat is something else by now than the person saw. Only a bot has
 * threads that become bots.
 */
function hasOtherRoles(
  { epicId }: Press,
  kinds: ReadonlyMap<string, ChatKind>,
  { chats }: ForeseenChange,
): boolean {
  return chats.some((chat) => {
    const kind = kinds.get(chat.chatId);
    return (
      (chatNow(epicId, chat.chatId)?.chatKind ?? kind) !== kind ||
      (kind !== "bot" &&
        chat.status === "can-change" &&
        chat.threadsToBots + chat.archivedThreadsToBots > 0)
    );
  });
}

interface Sending {
  readonly request: ChangeChatRoleRequest;
  /** It goes out first on this connection or not at all. */
  readonly connection: AbortSignal;
  /** Whether something changed since the asking is no end yet. */
  readonly mayAskAgain: boolean;
}

/**
 * Follows a press until each of its chats has an end that the list shows. The
 * same request goes again, unchanged, while the end of one is not known.
 * Without `sending` all ends are known.
 */
async function settle(
  press: Press,
  sending: Sending | null,
): Promise<"shown" | "outdated" | "not-sent"> {
  const { ends, epicId, over } = press;
  const allShown = new AbortController();
  const show = (wereRead: boolean): void => {
    showEnds(press, wereRead, sending?.mayAskAgain === true);
    if (waitingOf(press).length === 0) allShown.abort();
  };
  const stopFollowing = getOpenEpicRegistry()
    .peek(epicId)
    ?.store.subscribe(() => show(false));
  let wasSent = false;
  try {
    while (!over.aborted && !allShown.signal.aborted) {
      let isNews = [...ends.values()].some((end) => end !== null);
      if (sending !== null && !isSettled(press)) {
        const { request, connection, mayAskAgain } = sending;
        if (!wasSent) {
          press.stood = standingsNow(epicId);
          changePress(press, { sentAt: Date.now() });
        }
        const answer = await send(press, request, wasSent ? over : connection);
        if (answer === "not-sent" && !wasSent) return "not-sent";
        wasSent = true;
        if (typeof answer !== "string") {
          take(press, request.kind, answer);
          isNews = true;
        }
        if (mayAskAgain && [...ends.values()].every(isOutdated)) {
          await readListsAgain(press);
          return "outdated";
        }
      }
      if (isNews) await readListsAgain(press);
      show(true);
      await sleep(AGAIN_AFTER_MS, AbortSignal.any([over, allShown.signal]));
    }
  } finally {
    stopFollowing?.();
  }
  return "shown";
}

/** One try. No answer is no refusal: the computer can have the request. */
async function send(
  { client, hostId }: Press,
  request: ChangeChatRoleRequest,
  signal: AbortSignal,
): Promise<ChangeChatRoleResponse | "no-answer" | "not-sent"> {
  if (client === null || signal.aborted || computerIsOff(hostId))
    return "not-sent";
  try {
    return await client.requestWithOptions(CHANGE_METHOD, request, {
      idempotencyKey: null,
      responseTimeoutMs: null,
      requiredHostMethodVersion: requiresAlso(ASK_METHOD),
      signal,
    });
  } catch (error) {
    const failure = toHostRpcError(error, CHANGE_METHOD);
    return hostWriteFailureOutcome(failure, hostId) === "not-sent"
      ? "not-sent"
      : "no-answer";
  }
}

/** Reads an answer. The chats of an earlier one are in it, named or not. */
function take(
  press: Press,
  kind: ChangeChatRoleRequest["kind"],
  answer: ChangeChatRoleResponse,
): void {
  const { ends } = press;
  const named = [...ends.keys()];
  for (const result of roleChangeResultsFor(named, answer, kind)) {
    if (!ends.has(result.chatId))
      changePress(press, { chatIds: [...waitingOf(press), result.chatId] });
    ends.set(
      result.chatId,
      ends.get(result.chatId) ?? endOf(result, answer.stopped),
    );
  }
  if (isSettled(press)) press.undo = answer.undo;
}

function endOf(
  result: ChatRoleChangeResult,
  stopped: RefusalCause | null,
): End | null {
  const { status } = result;
  const knownAt = Date.now();
  switch (status) {
    case "not-known":
      return null;
    case "refused":
      return { status, cause: result, knownAt };
    case "not-tried":
      return { status, cause: stopped ?? causeOf(status), knownAt };
    default:
      return { status, cause: null, knownAt };
  }
}

function causeOf(reason: string): RefusalCause {
  return { reason, connections: [] };
}

function isSettled({ ends }: Press): boolean {
  return ![...ends.values()].includes(null);
}

function isOutdated(end: End | null): boolean {
  return end?.cause?.reason === "changed-since-asked";
}

/** Lets go each row whose end the list shows, or that says why it has none. */
function showEnds(press: Press, wereRead: boolean, mayAskAgain: boolean): void {
  const { ends, epicId, over, personId } = press;
  if (over.aborted) return;
  const waiting = waitingOf(press);
  const left = waiting.filter((id) => {
    const end = ends.get(id) ?? null;
    if (end === null) return true;
    if (end.cause === null) return !isShown(press, id, end, wereRead);
    return !wereRead || (mayAskAgain && isOutdated(end) && !isSettled(press));
  });
  if (left.length === waiting.length) return;
  const askedAbout = connectedChat(press);
  for (const id of waiting) {
    const cause = ends.get(id)?.cause ?? null;
    if (left.includes(id) || cause === null || id === askedAbout) continue;
    const stood = standingNow(epicId, id);
    const refusal = refusalOf(press, cause);
    const change = { kind: "refused", refusal, place: press.place } as const;
    const key = roleChangeKey(personId, epicId, id);
    if (LIST_IS_BEHIND.includes(cause.reason) && stood === press.stood.get(id))
      refuseWhileListIsLate(key, epicId, id, { ...change, stood: null });
    else putRefused(key, { ...change, stood });
  }
  changePress(press, { chatIds: left });
  sayDone(press);
}

function isShown(
  press: Press,
  id: string,
  end: End,
  wereRead: boolean,
): boolean {
  const { chatIds, epicId, place, stood } = press;
  const chat = chatNow(epicId, id);
  return (
    chat === null ||
    standingOf(chat) !== stood.get(id) ||
    (place === null
      ? // Those that came along do not all look different in the list.
        wereRead && !(end.status === "changed" && chatIds.includes(id))
      : isAtPlace(chat, place)) ||
    Date.now() - end.knownAt > SHOWN_WITHIN_MS
  );
}

/** Says which chats are where they were to go. An Undo has nothing to say. */
function sayDone(press: Press): void {
  const { ends, epicId, hostId, order, personId, place } = press;
  if (place === null) return;
  const waiting = waitingOf(press);
  const shownAs = (status: End["status"]) =>
    [...ends].flatMap(([id, end]) =>
      end?.status === status && !waiting.includes(id) ? [id] : [],
    );
  const changed = shownAs("changed");
  const chatIds = [...changed, ...shownAs("already-there")];
  const isThere = (id: string): boolean => {
    const chat = chatNow(epicId, id);
    return chat !== null && isAtPlace(chat, place);
  };
  if (chatIds.length === 0 || !chatIds.every(isThere)) return;
  const undo =
    waiting.length > 0 || press.undo === null
      ? null
      : { ...press.undo, chatIds: changed };
  putHeading(roleChangeKey(personId, epicId), order, {
    order,
    hostId,
    chatIds,
    place,
    undo,
    undoRefused: null,
  });
}

function goingAlong(bots: readonly GoingAlong[]): GoingAlong {
  const total = (count: keyof GoingAlong) =>
    bots.reduce((sum, bot) => sum + bot[count], 0);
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

/** The chat that is itself connected, if somebody is there to hear of it. */
function connectedChat({ ends, epicId, place }: Press): string | null {
  if (place === null || !askingIn.has(epicId)) return null;
  const connected = [...ends].find(
    ([, end]) => end?.status === "refused" && end.cause?.reason === "connected",
  );
  return connected?.[0] ?? null;
}

async function sayConnected(
  press: Press,
  change: RoleChange,
  connection: AbortSignal,
): Promise<void> {
  const chatId = connectedChat(press);
  if (chatId === null) return;
  const connections = press.ends.get(chatId)?.cause?.connections ?? [];
  const about = { kind: "connected", chatId, connections } as const;
  await askPerson(press, change, about, connection);
}

/** Resolves with the answer, a no when nobody is there to give one. */
function askPerson(
  { epicId, order }: Press,
  change: RoleChange,
  about: RoleChangeQuestion["about"],
  connection: AbortSignal,
): Promise<boolean> {
  if (!askingIn.has(epicId) || connection.aborted)
    return Promise.resolve(false);
  return new Promise((resolve) => {
    const answer = (goOn: boolean): void => {
      useRoleChangeStore.setState(({ questions }) => ({
        questions: questions.filter(({ press }) => press !== order),
      }));
      resolve(goOn);
    };
    useRoleChangeStore.setState(({ questions }) => ({
      questions: [...questions, { press: order, change, about, answer }],
    }));
    connection.addEventListener("abort", () => answer(false), { once: true });
  });
}

/** Does nothing while another press has one of the chats, or the same Undo. */
async function withPress(
  made: Pick<
    Press,
    keyof RoleChangeWay | "epicId" | "hostId" | "chatIds" | "place"
  >,
  undoId: string | null,
  work: (press: Press) => Promise<void>,
): Promise<void> {
  const personId = readCloudChatViewerId();
  const { epicId, chatIds } = made;
  const mine = { personId, epicId, chatIds, undoId };
  if (pressHolding(useRoleChangeStore.getState(), mine) !== null) return;
  const over = new AbortController();
  const stopListening = useAuthStore.subscribe(() => {
    if (readCloudChatViewerId() !== personId) over.abort();
  });
  presses += 1;
  const press: Press = {
    ...made,
    order: presses,
    personId,
    stood: standingsNow(epicId),
    ends: new Map(chatIds.map((id) => [id, null])),
    undo: null,
    over: over.signal,
  };
  for (const id of chatIds)
    putRefused(roleChangeKey(personId, epicId, id), null);
  useRoleChangeStore.setState(({ onTheirWay }) => ({
    onTheirWay: [
      ...onTheirWay,
      { ...mine, kind: "on-its-way", order: press.order, sentAt: null },
    ],
  }));
  try {
    await work(press);
  } finally {
    stopListening();
    over.abort();
    useRoleChangeStore.setState(({ onTheirWay }) => ({
      onTheirWay: onTheirWay.filter(({ order }) => order !== press.order),
    }));
  }
}

function changePress(
  { order }: Press,
  change: Partial<Pick<ChangeOnItsWay, "chatIds" | "sentAt">>,
): void {
  useRoleChangeStore.setState(({ onTheirWay }) => ({
    onTheirWay: onTheirWay.map((each) =>
      each.order === order ? { ...each, ...change } : each,
    ),
  }));
}

/** The chats whose rows are not let go yet. */
function waitingOf({ order }: Press): readonly string[] {
  const { onTheirWay } = useRoleChangeStore.getState();
  return onTheirWay.find((each) => each.order === order)?.chatIds ?? [];
}

/** Ends the press for all its chats with nothing done. */
function refuse(press: Press, reasonFor: (chatId: string) => string): void {
  for (const id of press.chatIds)
    press.ends.set(id, {
      status: "not-tried",
      cause: causeOf(reasonFor(id)),
      knownAt: Date.now(),
    });
  showEnds(press, true, false);
}

/** The computer is off, or could not be asked. */
function refuseUnsent(press: Press): void {
  refuse(press, () =>
    computerIsOff(press.hostId) ? COMPUTER_IS_OFF : "not-sent",
  );
}

function refusalOf(
  { hostId, place }: Press,
  { reason, connections }: RefusalCause,
): Refusal {
  const of = place === null ? "undo" : "change";
  return { of, hostId, reason, connections };
}

function putRefused(key: string, change: RefusedChange | null): void {
  useRoleChangeStore.setState((state) => {
    const refused = new Map(state.refused);
    if (change === null) refused.delete(key);
    else refused.set(key, change);
    return { refused };
  });
}

/** The list showing the chat's new place at last does not end the refusal. */
function refuseWhileListIsLate(
  key: string,
  epicId: string,
  chatId: string,
  change: RefusedChange,
): void {
  const before = standingNow(epicId, chatId);
  putRefused(key, change);
  const stopFollowing = getOpenEpicRegistry()
    .peek(epicId)
    ?.store.subscribe(() => {
      const stood = standingNow(epicId, chatId);
      if (stood === before) return;
      stopFollowing?.();
      if (useRoleChangeStore.getState().refused.get(key) === change)
        putRefused(key, { ...change, stood });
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

/** A chat in the task's list, `null` when it is in none. */
function chatNow(epicId: string, chatId: string): ChatProjection | null {
  const task = getOpenEpicRegistry().peek(epicId);
  return chatRow(task?.store.getState().chats.byId ?? {}, chatId);
}

function standingNow(epicId: string, chatId: string): string | null {
  const chat = chatNow(epicId, chatId);
  return chat === null ? null : standingOf(chat);
}

function standingsNow(epicId: string): ReadonlyMap<string, string> {
  const task = getOpenEpicRegistry().peek(epicId);
  const chats = Object.values(task?.store.getState().chats.byId ?? {});
  return new Map(chats.map((chat) => [chat.id, standingOf(chat)]));
}

/** Resolves when the lists that show the chats were read, or take too long. */
async function readListsAgain(press: Press): Promise<void> {
  const { epicId, hostId, over, personId, queryClient, viewerHostId } = press;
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
        queryKey: hostQueryKeys.methodScope(each, "epic.listChatRecords"),
        type: "active",
      },
      { cancelRefetch: false },
    ),
  );
  const wereRead = new AbortController();
  await Promise.race([
    Promise.all(reads),
    sleep(AGAIN_AFTER_MS, AbortSignal.any([over, wereRead.signal])),
  ]);
  wereRead.abort();
}

/** Resolves after the time, or at once when `signal` is aborted. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const wake = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", wake);
      resolve();
    };
    const timer = setTimeout(wake, ms);
    signal.addEventListener("abort", wake);
  });
}

import type { QueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  roleChangePreviewFor,
  roleChangeResultsFor,
  type ChangeChatRoleRequest,
  type ChangeChatRoleResponse,
  type ChatRoleChangeResult,
  type ChatRolePlace,
  type PreviewChatRoleChangeRequest,
} from "@traycer/protocol/host/epic/chat-role-change";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { readCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import {
  COMPUTER_IS_OFF,
  roleChangeKey,
  standingOf,
  useRoleChangeStore,
  type ChatChange,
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

/** Between two sends of a request that has no end yet. */
const SEND_AGAIN_AFTER_MS = 5_000;
/** A change that was sent takes long after this. */
const LONG_AFTER_MS = 10_000;
/** The lists show an answer by then, or its rows wait for them no longer. */
const LISTS_WITHIN_MS = 10_000;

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

/** It outlives the window and the task, and ends with the person's session. */
interface Press extends RoleChangeWay {
  readonly id: symbol;
  readonly order: number;
  readonly personId: string;
  readonly epicId: string;
  readonly hostId: string;
  readonly chatIds: readonly string[];
  /** `null` for an Undo. */
  readonly place: ChatRolePlace | null;
  /** Where the chats of the task stood when it was made. */
  readonly stood: ReadonlyMap<string, string | null>;
  /** Aborted when the person signs out: nothing is sent or said after that. */
  readonly session: AbortSignal;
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

/** Says in the row that its computer is off, before a place is chosen. */
export function refuseWhileOff(
  epicId: string,
  hostId: string,
  chat: ChatProjection,
): void {
  putChat(roleChangeKey(readCloudChatViewerId(), epicId, chat.id), {
    kind: "refused",
    refusal: {
      of: "change",
      hostId,
      reason: COMPUTER_IS_OFF,
      connections: [],
    },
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
  const chatIds = change.chats.map(({ id }) => id);
  await withPress({ ...way, epicId, hostId, chatIds, place }, async (press) => {
    let accepted = NOTHING_ALONG;
    for (const isLastTry of [false, true]) {
      const asked: ChangeAsked = {
        kind: "change",
        epicId,
        chatIds: [...chatIds],
        place,
      };
      const foreseen = await foresee(press, asked);
      if (foreseen === null) {
        refuseUnsent(press);
        return;
      }
      const { mark, stopped, chats } = foreseen;
      if (stopped?.reason === "connected") {
        await sayConnected(press, change, chats, stopped);
        return;
      }
      if (
        mark === null ||
        !chats.some(({ status }) => status === "can-change")
      ) {
        const ends = chats.map(asNotTried);
        await conclude(press, ends, stopped);
        sayDone(press, ends, null);
        return;
      }
      const along = goingAlong(change, foreseen);
      if (bringsMore(along, accepted)) {
        const about = { kind: "goes-along", along } as const;
        if (!(await askPerson(press, change, about))) return;
        accepted = along;
      }
      const request: ChangeChatRoleRequest = {
        ...asked,
        requestId: crypto.randomUUID(),
        mark,
      };
      const undone = await whileSending(press, async () => {
        const answer = await sendIf(press, request, (supported) =>
          canMakeChange(supported, change),
        );
        if (
          answer?.stopped?.reason === "connected" ||
          (!isLastTry && answer !== null && isOutdated(chatIds, answer))
        )
          return answer;
        await settle(press, request, answer);
        return null;
      });
      if (undone === null) return;
      void readListsAgain(press);
      if (undone.stopped?.reason === "connected") {
        await sayConnected(press, change, undone.results, undone.stopped);
        return;
      }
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
  const { chatIds } = undo;
  await withPress(
    { ...way, epicId, hostId, chatIds, place: null },
    async (press) => {
      putDone(press, done.order, { ...done, undoRefused: null });
      const request: ChangeChatRoleRequest = {
        kind: "undo",
        epicId,
        requestId: crypto.randomUUID(),
        undoId: undo.undoId,
      };
      await whileSending(press, async () => {
        const answer = await sendIf(press, request, (can) => can.undo);
        const undoRefused = await settle(press, request, answer);
        putDone(
          press,
          done.order,
          undoRefused === null ? null : { ...done, undoRefused },
        );
      });
    },
  );
}

/** The answer to "What would happen?", `null` for none that can be used. */
async function foresee(
  press: Press,
  asked: ChangeAsked,
): Promise<ForeseenChange | null> {
  const { client, hostId, session } = press;
  if (client === null || computerIsOff(hostId)) return null;
  try {
    const answer = await client.requestWithSignalRequiringHostMethodVersion(
      ASK_METHOD,
      asked,
      session,
      requiresAlso(CHANGE_METHOD),
    );
    return roleChangePreviewFor(asked, answer);
  } catch {
    return null;
  }
}

/**
 * Sends a new request, but only if the computer still says it can do it.
 * `null` when nothing went out.
 */
async function sendIf(
  press: Press,
  request: ChangeChatRoleRequest,
  canDoIt: (supported: SupportedChanges) => boolean,
): Promise<ChangeChatRoleResponse | null> {
  if (computerIsOff(press.hostId)) return null;
  const supported = await readOrAskSupported(press);
  return supported !== null && canDoIt(supported)
    ? send(press, request, false)
    : null;
}

/** With the window closed nothing is held, and it is asked for this press. */
async function readOrAskSupported(
  press: Press,
): Promise<SupportedChanges | null> {
  const { client, epicId, hostId, personId, queryClient, session } = press;
  const held = readSupportedChanges(queryClient, personId, epicId, hostId);
  if (held !== null || client === null) return held;
  try {
    const answer = await client.requestWithSignalRequiringHostMethodVersion(
      ASK_METHOD,
      { kind: "supported", epicId },
      session,
      requiresAlso(CHANGE_METHOD),
    );
    return answer.kind === "supported" ? answer : null;
  } catch {
    return null;
  }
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
 * Sends the request, unchanged and again, until there is an answer: one that
 * failed can have reached the computer. `null` when it never went out.
 */
async function send(
  press: Press,
  request: ChangeChatRoleRequest,
  wasSent: boolean,
): Promise<ChangeChatRoleResponse | null> {
  const { client, hostId, session } = press;
  let mayHaveArrived = wasSent;
  while (!session.aborted) {
    if (client !== null && !computerIsOff(hostId)) {
      try {
        return await client.requestWithOptions(CHANGE_METHOD, request, {
          idempotencyKey: null,
          responseTimeoutMs: null,
          requiredHostMethodVersion: requiresAlso(ASK_METHOD),
          signal: session,
        });
      } catch (error) {
        const failure = toHostRpcError(error, CHANGE_METHOD);
        mayHaveArrived ||=
          hostWriteFailureOutcome(failure, hostId) !== "not-sent";
      }
    }
    if (!mayHaveArrived) return null;
    await pause(SEND_AGAIN_AFTER_MS);
  }
  return null;
}

/**
 * Gives each chat its end, and sends the same request again while one has
 * none. Returns the first refusal.
 */
async function settle(
  press: Press,
  request: ChangeChatRoleRequest,
  first: ChangeChatRoleResponse | null,
): Promise<Refusal | null> {
  if (first === null) return refuseUnsent(press);
  const ended: ChatRoleChangeResult[] = [];
  let refusal: Refusal | null = null;
  let answer: ChangeChatRoleResponse | null = first;
  while (answer !== null) {
    const open = roleChangeResultsFor(
      press.chatIds,
      answer,
      request.kind,
    ).filter(({ chatId }) => !ended.some((end) => end.chatId === chatId));
    const waiting = open.filter(({ status }) => status === "not-known");
    const ends = open.filter(({ status }) => status !== "not-known");
    hold(press, waiting.map(idOf));
    const refused = await conclude(press, ends, answer.stopped);
    refusal ??= refused;
    ended.push(...ends);
    sayDone(press, ended, waiting.length === 0 ? answer.undo : null);
    if (waiting.length === 0) break;
    await pause(SEND_AGAIN_AFTER_MS);
    answer = await send(press, request, true);
  }
  return refusal;
}

/**
 * Reads the lists again. Then each row is let go, or says why nothing was done
 * for it. Returns the first refusal.
 */
async function conclude(
  press: Press,
  ends: readonly ChatRoleChangeResult[],
  stopped: RefusalCause | null,
): Promise<Refusal | null> {
  const moved = ends.filter(({ status }) => status === "changed");
  await Promise.race([
    Promise.all([
      readListsAgain(press),
      listShowsMoved(press, moved.map(idOf)),
    ]),
    pause(LISTS_WITHIN_MS),
  ]);
  const refusals = ends.flatMap((end) => {
    const cause = end.status === "not-tried" ? stopped : end;
    if (cause === null || !("reason" in cause)) {
      putOwnChat(press, end.chatId, null);
      return [];
    }
    return [refuse(press, [end.chatId], cause)];
  });
  return refusals.at(0) ?? null;
}

/** Says which chats are where they were to go. An Undo has nothing to say. */
function sayDone(
  press: Press,
  ends: readonly ChatRoleChangeResult[],
  undo: ChangeChatRoleResponse["undo"],
): void {
  const { hostId, order, place } = press;
  const changed = ends.filter(({ status }) => status === "changed").map(idOf);
  const there = ends.filter(({ status }) => status === "already-there");
  const chatIds = [...changed, ...there.map(idOf)];
  if (place === null || chatIds.length === 0) return;
  putDone(press, order, {
    order,
    hostId,
    chatIds,
    place,
    undo: undo === null ? null : { ...undo, chatIds: changed },
    undoRefused: null,
  });
}

function asNotTried(
  chat: ForeseenChange["chats"][number],
): ChatRoleChangeResult {
  return chat.status === "can-change"
    ? { chatId: chat.chatId, status: "not-tried" }
    : chat;
}

function idOf(row: { readonly chatId: string }): string {
  return row.chatId;
}

/** Whether nothing was done, only because something changed since the asking. */
function isOutdated(
  chatIds: readonly string[],
  { results, stopped }: ChangeChatRoleResponse,
): boolean {
  const own = new Map(results.map((result) => [result.chatId, result]));
  return chatIds.every((id) => {
    const result = own.get(id);
    const cause = result?.status === "refused" ? result : stopped;
    return cause?.reason === "changed-since-asked";
  });
}

function goingAlong(change: RoleChange, foreseen: ForeseenChange): GoingAlong {
  const bots = change.chats.flatMap(({ id, kind }) =>
    kind === "bot" ? [id] : [],
  );
  const along = foreseen.chats.flatMap((chat) =>
    chat.status === "can-change" && bots.includes(chat.chatId) ? [chat] : [],
  );
  const total = (count: keyof GoingAlong) =>
    along.reduce((sum, chat) => sum + chat[count], 0);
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

async function sayConnected(
  press: Press,
  change: RoleChange,
  chats: readonly { readonly chatId: string; readonly status: string }[],
  { connections }: RefusalCause,
): Promise<void> {
  const connected = chats.find(({ status }) => status === "refused");
  const chatId = connected?.chatId ?? press.chatIds[0];
  await askPerson(press, change, { kind: "connected", chatId, connections });
}

/** Resolves with the answer, a no when nobody is there to give one. */
function askPerson(
  press: Press,
  change: RoleChange,
  about: RoleChangeQuestion["about"],
): Promise<boolean> {
  if (!askingIn.has(press.epicId)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const answer = (goOn: boolean): void => {
      useRoleChangeStore.setState(({ questions }) => ({
        questions: questions.filter((each) => each.press !== press.id),
      }));
      resolve(goOn);
    };
    useRoleChangeStore.setState(({ questions }) => ({
      questions: [...questions, { press: press.id, change, about, answer }],
    }));
    press.session.addEventListener("abort", () => answer(false));
  });
}

/** Does nothing while one of the chats has another press on its way. */
async function withPress(
  made: Omit<Press, "id" | "order" | "personId" | "stood" | "session">,
  work: (press: Press) => Promise<void>,
): Promise<void> {
  const personId = readCloudChatViewerId();
  const { chats } = useRoleChangeStore.getState();
  const isHeld = (chatId: string): boolean =>
    chats.get(roleChangeKey(personId, made.epicId, chatId))?.kind ===
    "on-its-way";
  if (made.chatIds.some(isHeld)) return;
  const session = new AbortController();
  const stopListening = useAuthStore.subscribe(() => {
    if (readCloudChatViewerId() !== personId) session.abort();
  });
  presses += 1;
  const press: Press = {
    ...made,
    id: Symbol("role change"),
    order: presses,
    personId,
    stood: standingsNow(made.epicId),
    session: session.signal,
  };
  hold(press, press.chatIds);
  try {
    await work(press);
  } finally {
    stopListening();
    useRoleChangeStore.setState((state) => ({
      chats: new Map(
        [...state.chats].filter(
          ([, chat]) => chat.kind !== "on-its-way" || chat.press !== press.id,
        ),
      ),
    }));
  }
}

/** Marks the press as a long one while `work` goes on past the fixed time. */
async function whileSending<T>(
  press: Press,
  work: () => Promise<T>,
): Promise<T> {
  const setLong = (isLong: boolean): void => {
    useRoleChangeStore.setState(({ long }) => ({
      long: [
        ...long.filter((id) => id !== press.id),
        ...(isLong ? [press.id] : []),
      ],
    }));
  };
  const timer = setTimeout(() => setLong(true), LONG_AFTER_MS);
  try {
    return await work();
  } finally {
    clearTimeout(timer);
    setLong(false);
  }
}

function hold(press: Press, chatIds: readonly string[]): void {
  for (const chatId of chatIds)
    putOwnChat(press, chatId, { kind: "on-its-way", press: press.id });
}

/** Nothing went out: the computer is off, or could not be asked. */
function refuseUnsent(press: Press): Refusal {
  const reason = computerIsOff(press.hostId) ? COMPUTER_IS_OFF : "not-sent";
  return refuse(press, press.chatIds, { reason, connections: [] });
}

function refuse(
  press: Press,
  chatIds: readonly string[],
  { reason, connections }: RefusalCause,
): Refusal {
  const { hostId, place } = press;
  const of = place === null ? "undo" : "change";
  const refusal: Refusal = { of, hostId, reason, connections };
  for (const chatId of chatIds) {
    const stood = standingNow(press.epicId, chatId);
    const refused = { kind: "refused", refusal, place, stood } as const;
    if (LIST_IS_BEHIND.includes(reason))
      void keepUntilListShows(press, chatId, { ...refused, stood: null });
    else putOwnChat(press, chatId, refused);
  }
  return refusal;
}

/** The list showing the chat's new place does not take the refusal away. */
async function keepUntilListShows(
  press: Press,
  chatId: string,
  refused: RefusedChange,
): Promise<void> {
  putOwnChat(press, chatId, refused);
  await listShowsMoved(press, [chatId]);
  const key = roleChangeKey(press.personId, press.epicId, chatId);
  if (useRoleChangeStore.getState().chats.get(key) === refused)
    putChat(key, { ...refused, stood: standingNow(press.epicId, chatId) });
}

/** Leaves a chat alone that another press holds. */
function putOwnChat(
  press: Press,
  chatId: string,
  chat: ChatChange | null,
): void {
  if (press.session.aborted) return;
  const key = roleChangeKey(press.personId, press.epicId, chatId);
  const held = useRoleChangeStore.getState().chats.get(key);
  if (held?.kind === "on-its-way" && held.press !== press.id) return;
  putChat(key, chat);
}

function putChat(key: string, chat: ChatChange | null): void {
  useRoleChangeStore.setState((state) => {
    const chats = new Map(state.chats);
    if (chat === null) chats.delete(key);
    else chats.set(key, chat);
    return { chats };
  });
}

/** Leaves the word of a press that came after the one counted `order`. */
function putDone(press: Press, order: number, change: DoneChange | null): void {
  if (press.session.aborted) return;
  const key = roleChangeKey(press.personId, press.epicId);
  useRoleChangeStore.setState((state) => {
    if ((state.done.get(key)?.order ?? order) > order) return state;
    const done = new Map(state.done);
    if (change === null) done.delete(key);
    else done.set(key, change);
    return { done };
  });
}

/** Where a chat stands in the task's list, `null` when it is in none. */
function standingNow(epicId: string, chatId: string): string | null {
  const task = getOpenEpicRegistry().peek(epicId);
  const chats = task?.store.getState().chats.byId ?? {};
  return Object.hasOwn(chats, chatId) ? standingOf(chats[chatId]) : null;
}

function standingsNow(epicId: string): ReadonlyMap<string, string | null> {
  const task = getOpenEpicRegistry().peek(epicId);
  const chatIds = task?.store.getState().chats.allIds ?? [];
  return new Map(chatIds.map((id) => [id, standingNow(epicId, id)]));
}

/** Resolves when the lists that show the chats have been read again. */
async function readListsAgain(press: Press): Promise<void> {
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
  await Promise.all(
    hostIds.map((each) =>
      queryClient.refetchQueries(
        {
          queryKey: hostQueryKeys.methodScope(each, "epic.listChatRecords"),
          type: "active",
        },
        { cancelRefetch: false },
      ),
    ),
  );
}

/** Resolves when the task's list shows each of the chats in another place. */
function listShowsMoved(
  press: Press,
  chatIds: readonly string[],
): Promise<void> {
  const task = getOpenEpicRegistry().peek(press.epicId);
  const haveMoved = (): boolean =>
    chatIds.every(
      (id) => standingNow(press.epicId, id) !== press.stood.get(id),
    );
  if (task === null || haveMoved()) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = task.store.subscribe(() => {
      if (haveMoved()) done();
    });
    const timer = setTimeout(() => done(), LISTS_WITHIN_MS);
    const done = (): void => {
      stop();
      clearTimeout(timer);
      resolve();
    };
  });
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

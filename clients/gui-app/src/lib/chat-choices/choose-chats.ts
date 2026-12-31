import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  CHAT_CHOICES_MAX,
  chatChoicesResponseSchema,
  type ChatChoicePlace,
  type ChatChoicesRequest,
  type ChatChoicesResponse,
} from "@traycer/protocol/host/epic/chat-choices";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { readCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  CAME_LATE,
  changeTaskChoices,
  forgetTaskChoices,
  NO_ANSWER,
  OTHER_REFUSED,
  pressToUndo,
  readTaskChoices,
  taskChoicesKey,
  type ChoicesList,
  type NotChosen,
  type TaskChoices,
} from "@/lib/chat-choices/chat-choices-store";
import {
  choicesOf,
  choicesWith,
  hasCircle,
  placeOf,
  sameChoices,
  samePlace,
  type Choices,
  type WaitingChats,
  type WantedPlaces,
} from "@/lib/chat-choices/chat-places";
import type { RefusalCause } from "@/lib/chat-role-change/role-change-store";
import {
  connectionTo,
  holdConnection,
} from "@/lib/chat-role-change/supported-changes";
import { waitUnlessAborted } from "@/lib/wait-unless-aborted";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  deletedCloudEpicTasksPageEpicIdsForScope,
  useCloudEpicTasksPagesStore,
} from "@/stores/epics/cloud-epic-tasks-pages-store";

export const CHOICES_METHOD = "epic.chatChoices";

/** Between two tries of one request, and two reads while a window shows them. */
const AGAIN_AFTER_MS = 5_000;
/** How long a press waits for the answer that ends it. */
const ENDS_WITHIN_MS = 30_000;

/** Reaches the computer that keeps the choices of a task. */
export interface ChoicesWay {
  readonly epicId: string;
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry>;
}

/** It outlives the window, and ends with the person's session or the task. */
interface Press extends ChoicesWay {
  /** Of the person who pressed, for this task and computer. */
  readonly key: string;
  readonly chats: WaitingChats;
  /** Where the chats go whose rows tell of it. */
  readonly wanted: WantedPlaces;
  /** The list the person pressed on. It counts for no other. */
  readonly start: ChoicesList;
  /** What an Undo of it puts back, `null` for an Undo itself. */
  readonly before: Choices | null;
  /** The whole list as it shall be. */
  readonly after: Choices;
}

function keyOf({ epicId, hostId }: ChoicesWay): string {
  return taskChoicesKey(readCloudChatViewerId(), epicId, hostId);
}

/**
 * Chooses `place` as the first role of the chats, `null` to take their choice
 * back. Does nothing for a chat that will be that already, or while another
 * press has no end yet.
 */
export async function chooseChats(
  way: ChoicesWay,
  chats: WaitingChats,
  chatIds: readonly string[],
  place: ChatChoicePlace | null,
): Promise<void> {
  const key = keyOf(way);
  const task = readTaskChoices(key);
  const start = task.newest;
  if (start?.kind !== "choices" || task.onTheWay.size > 0) return;
  const choices = choicesOf(start);
  const before = withoutRefused(choices, task);
  const pressed = chatIds.filter(
    (id) =>
      before.has(id) !== choices.has(id) ||
      !samePlace(placeOf(id, chats, choices), place),
  );
  if (pressed.length === 0) return;
  const wanted = new Map(pressed.map((id) => [id, place]));
  const after = choicesWith(before, wanted, chats);
  await press({ ...way, key, chats, wanted, start, before, after });
}

/**
 * The list without what the computer refused where it stands, such as a worker
 * of a bot that was archived since. With it every press would be refused.
 */
function withoutRefused(choices: Choices, { notChosen }: TaskChoices): Choices {
  return new Map(
    [...choices].filter(([chatId, place]) => {
      const word = notChosen.get(chatId);
      const isRefused = samePlace(word?.wanted ?? null, place);
      return !isRefused || !samePlace(word?.stood ?? null, place);
    }),
  );
}

/** Puts back the list as it was before the last press, while that can be. */
export async function undoLastPress(
  way: ChoicesWay,
  chats: WaitingChats,
): Promise<void> {
  const key = keyOf(way);
  const task = readTaskChoices(key);
  const last = pressToUndo(task);
  if (last === null) return;
  const { chatIds, made: start } = last;
  const after = withoutRefused(last.before, task);
  const wanted = new Map(chatIds.map((id) => [id, after.get(id) ?? null]));
  await press({ ...way, key, chats, wanted, start, before: null, after });
}

async function press(made: Press): Promise<void> {
  const { after, chats, key, start, wanted } = made;
  const chatIds = [...wanted.keys()];
  const against = reasonAgainst(after, chats);
  if (against !== null) {
    const refused = chatIds.map((id) => ({ chatId: id, ...causeOf(against) }));
    sayEnd(made, { ...start, refused }, false);
    return;
  }
  const over = new AbortController();
  const tooLong = new AbortController();
  const timer = setTimeout(() => {
    tooLong.abort();
  }, ENDS_WITHIN_MS);
  const letGo = holdUntilGone(made, over);
  const inTime = AbortSignal.any([over.signal, tooLong.signal]);
  // The dots of its chats, in place of what was said of them before.
  changeTaskChoices(key, ({ notChosen }) => ({
    onTheWay: new Set(chatIds),
    notChosen: new Map([...notChosen].filter(([id]) => !wanted.has(id))),
  }));
  try {
    await inTurn(key, inTime, async () => {
      // A read that was under way can have brought another list.
      const { newest } = readTaskChoices(key);
      const isOver =
        newest?.kind === "choices" &&
        !(newest.open && newest.mark === start.mark);
      const answer = isOver ? newest : await saved(made, inTime);
      if (!over.signal.aborted) sayEnd(made, answer, !isOver);
    });
  } finally {
    clearTimeout(timer);
    letGo();
    if (!over.signal.aborted)
      changeTaskChoices(key, () => ({ onTheWay: new Set() }));
  }
}

/** Why the list is not even sent: its computer would keep nothing of it. */
function reasonAgainst(after: Choices, chats: WaitingChats): string | null {
  if (after.size > CHAT_CHOICES_MAX) return "too-many";
  return hasCircle(after, chats) ? "not-allowed" : null;
}

/**
 * Holds the connection until the result is called. Aborts `over` when the
 * person signs out or the task is deleted, and keeps nothing of it then.
 */
function holdUntilGone(way: ChoicesWay, over: AbortController): () => void {
  const { epicId, hostId } = way;
  const key = keyOf(way);
  const look = (): void => {
    const deleted = deletedCloudEpicTasksPageEpicIdsForScope(
      hostId,
      readCloudChatViewerId(),
    );
    if (keyOf(way) === key && !deleted.has(epicId)) return;
    over.abort();
    forgetTaskChoices(key);
  };
  const stopListening = useAuthStore.subscribe(look);
  const stopLooking = useCloudEpicTasksPagesStore.subscribe(look);
  const letConnectionGo = holdConnection(hostId);
  return () => {
    stopListening();
    stopLooking();
    letConnectionGo();
  };
}

/**
 * Sends the very same save until an answer has the list. An answer that was
 * lost can have kept it: its mark fits no more then, and the list has it.
 */
async function saved(
  made: Press,
  inTime: AbortSignal,
): Promise<ChoicesList | null> {
  const { after, epicId, hostId, key, start } = made;
  const request: ChatChoicesRequest = {
    kind: "save",
    epicId,
    mark: start.mark,
    choices: [...after].map(([chatId, place]) => ({ chatId, place })),
  };
  while (!inTime.aborted) {
    const connection = connectionTo(hostId);
    const answer = await ask(made, key, request, inTime);
    if (answer?.kind === "choices") return answer;
    await pause(AGAIN_AFTER_MS, inTime, connection);
  }
  return null;
}

/**
 * One request. Its answer is the newest list from then on, `null` for none that
 * can be used: it came too late, or the connection it was asked on is gone. Not
 * even what waits to be sent goes out after that.
 */
async function ask(
  { client, hostId }: ChoicesWay,
  key: string,
  request: ChatChoicesRequest,
  over: AbortSignal,
): Promise<ChatChoicesResponse | null> {
  const connection = connectionTo(hostId);
  const signal =
    connection === null ? over : AbortSignal.any([over, connection]);
  try {
    const answer = chatChoicesResponseSchema.parse(
      await client.requestWithOptions(CHOICES_METHOD, request, {
        idempotencyKey: null,
        responseTimeoutMs: null,
        requiredHostMethodVersion: null,
        signal,
        dispatchSignal: signal,
      }),
    );
    if (signal.aborted) return null;
    putNewest(key, answer);
    return answer;
  } catch {
    return null;
  }
}

/**
 * Says what became of a press. It is kept when the answer to its save has the
 * list as it was sent, all of it. Else nothing of it is, and its chats say why.
 */
function sayEnd(
  made: Press,
  answer: ChoicesList | null,
  wasSent: boolean,
): void {
  const { after, before, key, start, wanted } = made;
  const refused = answer?.refused ?? [];
  const choices = choicesOf(answer ?? start);
  if (
    wasSent &&
    answer !== null &&
    refused.length === 0 &&
    sameChoices(after, choices)
  ) {
    const cannotBeUndone =
      before === null ||
      after.size === 0 ||
      [...wanted.values()].includes(null);
    const chatIds = [...wanted.keys()];
    changeTaskChoices(key, () => ({
      last: cannotBeUndone ? null : { chatIds, before, made: answer },
    }));
    return;
  }
  const causes = new Map<string, RefusalCause>();
  // An Undo that was not kept is there again or has ended: no word of it.
  for (const chatId of before === null ? [] : wanted.keys()) {
    const reason = whyNot(made, answer, chatId);
    if (reason !== null) causes.set(chatId, causeOf(reason));
  }
  for (const { chatId, ...cause } of refused) causes.set(chatId, cause);
  changeTaskChoices(key, ({ notChosen }) => ({
    notChosen: new Map([
      ...notChosen,
      ...[...causes].map(([chatId, cause]): [string, NotChosen] => [
        chatId,
        {
          cause,
          wanted: wanted.get(chatId) ?? after.get(chatId) ?? null,
          stood: choices.get(chatId) ?? null,
        },
      ]),
    ]),
  }));
}

/** Why a chat is not as the press wanted it, `null` when nothing is said. */
function whyNot(
  { after, chats, wanted }: Press,
  answer: ChoicesList | null,
  chatId: string,
): string | null {
  if (answer === null) return NO_ANSWER;
  if (answer.refused.length > 0) return OTHER_REFUSED;
  const stands = placeOf(chatId, chats, choicesOf(answer));
  if (samePlace(stands, wanted.get(chatId) ?? null)) return null;
  if (answer.open) return "changed-since-asked";
  // Nothing is said of the way back once the choice is made.
  return after.has(chatId) ? CAME_LATE : null;
}

function causeOf(reason: string): RefusalCause {
  return { reason, connections: [] };
}

/**
 * What was said of a chat ends when its choice is another one, and the last
 * press when the list is another one than it made.
 */
function putNewest(key: string, newest: ChatChoicesResponse): void {
  const choices = choicesOf(newest);
  changeTaskChoices(key, ({ notChosen, last }) =>
    newest.kind === "none"
      ? { newest }
      : {
          newest,
          notChosen: new Map(
            [...notChosen].filter(([chatId, { stood }]) =>
              samePlace(choices.get(chatId) ?? null, stood),
            ),
          ),
          last: last !== null && isStill(last.made, newest) ? last : null,
        },
  );
}

/** A list that closes gets another mark, and has the same choices. */
function isStill(made: ChoicesList, newest: ChoicesList): boolean {
  return newest.open
    ? newest.mark === made.mark
    : sameChoices(choicesOf(made), choicesOf(newest));
}

/**
 * Keeps the choices of a task as its computer has them, until the result is
 * called: reads them now, on each new connection, and every few seconds when
 * it is asked to do so `often`.
 */
export function followChatChoices(way: ChoicesWay, often: boolean): () => void {
  const over = new AbortController();
  const letGo = holdUntilGone(way, over);
  void keepReading(way, often, over.signal);
  return () => {
    over.abort();
    letGo();
  };
}

async function keepReading(
  way: ChoicesWay,
  often: boolean,
  over: AbortSignal,
): Promise<void> {
  const key = keyOf(way);
  while (!over.aborted) {
    const connection = connectionTo(way.hostId);
    await inTurn(key, over, async () => {
      await ask(way, key, { kind: "read", epicId: way.epicId }, over);
    });
    await pause(often ? AGAIN_AFTER_MS : null, over, connection);
  }
}

/** When all that was begun for a task before is done. */
const turns = new Map<string, Promise<void>>();

/**
 * Does `work` once all before it is done, or as soon as `over` is aborted: it
 * asks nothing any more then. So one request for a task is on its way at a
 * time, and the last answer is the newest.
 */
async function inTurn(
  key: string,
  over: AbortSignal,
  work: () => Promise<void>,
): Promise<void> {
  const before = turns.get(key) ?? Promise.resolve();
  const turn = Promise.withResolvers<void>();
  const end = before.then(() => turn.promise);
  turns.set(key, end);
  void end.then(() => {
    if (turns.get(key) === end) turns.delete(key);
  });
  try {
    await orAborted(before, over);
    await work();
  } finally {
    turn.resolve();
  }
}

/** Resolves after `ms`, or as soon as there is a new connection. */
async function pause(
  ms: number | null,
  over: AbortSignal,
  connection: AbortSignal | null,
): Promise<void> {
  const signal =
    connection === null ? over : AbortSignal.any([over, connection]);
  if (ms === null) {
    await orAborted(new Promise<void>(() => undefined), signal);
    return;
  }
  try {
    await waitUnlessAborted(ms, signal, "Nothing to wait for");
  } catch {
    // Who waits looks at the signal itself.
  }
}

/** Resolves with `done`, or as soon as `signal` is aborted. */
async function orAborted(
  done: Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return;
  const { promise, resolve } = Promise.withResolvers<void>();
  const stop = (): void => {
    resolve();
  };
  signal.addEventListener("abort", stop, { once: true });
  await Promise.race([done, promise]);
  signal.removeEventListener("abort", stop);
}

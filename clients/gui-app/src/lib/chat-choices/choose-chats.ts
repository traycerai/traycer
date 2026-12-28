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
  pressToUndo,
  readTaskChoices,
  taskChoicesKey,
  type ChoicesList,
  type NotChosen,
} from "@/lib/chat-choices/chat-choices-store";
import {
  changesBetween,
  choicesOf,
  choicesWith,
  placeOf,
  putPlaces,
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
  /** `null` for an Undo, which puts back the very list that was there. */
  readonly chats: WaitingChats | null;
  /** The chats whose rows tell of it. */
  readonly chatIds: readonly string[];
  readonly wanted: WantedPlaces;
  /**
   * The list the person pressed on, or the one their own presses before this
   * one have made of it. Once somebody else has changed that list, its mark
   * fits no more, and the computer keeps nothing of the press.
   */
  start: ChoicesList;
  /** Aborted when it is over, or has taken too long. */
  readonly inTime: AbortSignal;
}

/** The presses that have no end yet. */
const presses = new Set<Press>();

/** How far a press came. */
interface End {
  /** The answer that says what became of it, `null` for none in time. */
  readonly answer: ChoicesList | null;
  /** The list it started from, without what the computer refused of it. */
  readonly before: Choices;
  /** The last list it sent, or would have sent. */
  readonly after: Choices;
  /** Every chat that was refused. */
  readonly refused: ReadonlyMap<string, Pick<NotChosen, "cause" | "wanted">>;
}

function keyOf({ epicId, hostId }: ChoicesWay): string {
  return taskChoicesKey(readCloudChatViewerId(), epicId, hostId);
}

/**
 * Chooses `place` as the first role of the chats, `null` to take their choice
 * back. Does nothing for a chat that will be that already, or that another
 * press has.
 */
export async function chooseChats(
  way: ChoicesWay,
  chats: WaitingChats,
  chatIds: readonly string[],
  place: ChatChoicePlace | null,
): Promise<void> {
  const key = keyOf(way);
  const { newest, onTheWay } = readTaskChoices(key);
  const choices = choicesOf(newest);
  const pressed = chatIds.filter(
    (id) => !onTheWay.has(id) && !samePlace(placeOf(id, chats, choices), place),
  );
  const wanted = new Map(pressed.map((id) => [id, place]));
  await press(way, { key, chats, chatIds: pressed, wanted });
}

/** Puts back the list as it was before the last press, while that can be. */
export async function undoLastPress(way: ChoicesWay): Promise<void> {
  const key = keyOf(way);
  const last = pressToUndo(readTaskChoices(key));
  if (last === null) return;
  const { before, chatIds, made } = last;
  const wanted = changesBetween(choicesOf(made), before);
  await press(way, { key, chats: null, chatIds, wanted });
}

async function press(
  way: ChoicesWay,
  what: Pick<Press, "key" | "chats" | "chatIds" | "wanted">,
): Promise<void> {
  const { newest } = readTaskChoices(what.key);
  if (what.chatIds.length === 0 || newest?.kind !== "choices") return;
  const over = new AbortController();
  const tooLong = new AbortController();
  const timer = setTimeout(() => {
    tooLong.abort();
  }, ENDS_WITHIN_MS);
  const letGo = holdUntilGone(way, over);
  const inTime = AbortSignal.any([over.signal, tooLong.signal]);
  const made: Press = { ...way, ...what, start: newest, inTime };
  presses.add(made);
  putOnTheWay(made);
  try {
    await inTurn(made.key, inTime, async () => {
      const end = await follow(made);
      // Before the next one starts, which can go on with what this one made.
      if (!over.signal.aborted) sayEnd(made, end);
    });
  } finally {
    clearTimeout(timer);
    letGo();
    presses.delete(made);
    if (!over.signal.aborted) takeOffTheWay(made);
  }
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
 * Sends the list with what the press wants. What the computer refuses is put
 * back as it was, or left out where it stood in the list already, and the rest
 * goes out again: a refusal has changed nothing, so the mark still fits.
 */
async function follow(made: Press): Promise<End> {
  const { chats, start } = made;
  const wanted = new Map(made.wanted);
  const refused = new Map<string, Pick<NotChosen, "cause" | "wanted">>();
  const before = new Map(choicesOf(start));
  while (wanted.size > 0) {
    const after =
      chats === null
        ? putPlaces(before, wanted)
        : choicesWith(before, wanted, chats);
    if (after.size > CHAT_CHOICES_MAX) {
      for (const [chatId, place] of wanted)
        refused.set(chatId, { cause: causeOf("too-many"), wanted: place });
      break;
    }
    const answer = await saved(made, after);
    if (answer === null || answer.refused.length === 0)
      return { answer, before, after, refused };
    const left = wanted.size + before.size;
    for (const { chatId, ...cause } of answer.refused) {
      refused.set(chatId, { cause, wanted: after.get(chatId) ?? null });
      if (!wanted.delete(chatId)) before.delete(chatId);
    }
    // It names none that was sent: the same list would go out for ever.
    if (wanted.size + before.size === left)
      return { answer: null, before, after, refused };
  }
  return { answer: start, before, after: before, refused };
}

/**
 * Sends the very same save until an answer has the list. An answer that was
 * lost can have kept it: its mark fits no more then, and the list has it.
 */
async function saved(
  made: Press,
  choices: Choices,
): Promise<ChoicesList | null> {
  const { epicId, hostId, inTime, key, start } = made;
  const request: ChatChoicesRequest = {
    kind: "save",
    epicId,
    mark: start.mark,
    choices: [...choices].map(([chatId, place]) => ({ chatId, place })),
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

/** Says what became of each chat, and what the press has changed. */
function sayEnd(made: Press, end: End): void {
  const { chatIds, chats, key, start, wanted } = made;
  const { answer, before, after } = end;
  const { newest } = readTaskChoices(key);
  const words = wordsOf(made, end, newest?.kind === "choices" ? newest : start);
  changeTaskChoices(key, ({ notChosen }) => ({
    notChosen: new Map([...notChosen, ...words]),
  }));
  // Only a list that is all as it was sent is one that this press has made.
  if (answer === null || changesBetween(after, choicesOf(answer)).size > 0)
    return;
  for (const next of presses)
    if (next.key === key && next.start.mark === start.mark) next.start = answer;
  const changes = changesBetween(before, after);
  const done = chatIds.filter((chatId) => changes.has(chatId));
  if (done.length === 0) return;
  const takesBack = chats === null || [...wanted.values()].includes(null);
  changeTaskChoices(key, () => ({
    last:
      takesBack || after.size === 0
        ? null
        : { chatIds: done, before, made: answer },
  }));
}

/**
 * Why chats are not as the press wanted them. An Undo that was not kept is
 * there again or has ended, so only a refusal of the computer is said of it.
 */
function wordsOf(
  { chatIds, chats, wanted }: Press,
  end: End,
  newest: ChoicesList,
): ReadonlyMap<string, NotChosen> {
  const { answer, refused } = end;
  const choices = choicesOf(newest);
  const words = new Map<string, NotChosen>();
  for (const [chatId, why] of refused) {
    const wasLeftOut = answer !== null && !choices.has(chatId);
    if (chatIds.includes(chatId) || wasLeftOut)
      words.set(chatId, { ...why, stood: choices.get(chatId) ?? null });
  }
  for (const [chatId, place] of chats === null ? [] : wanted) {
    const stood = choices.get(chatId) ?? null;
    const reason = refused.has(chatId) ? null : whyNot(end, chatId, stood);
    if (reason !== null)
      words.set(chatId, { cause: causeOf(reason), wanted: place, stood });
  }
  return words;
}

/** Why a chat stands where it does, `null` when nothing is said of it. */
function whyNot(
  { answer, after }: End,
  chatId: string,
  stood: ChatChoicePlace | null,
): string | null {
  if (answer === null) return NO_ANSWER;
  const place = after.get(chatId) ?? null;
  if (samePlace(stood, place)) return null;
  if (answer.open) return "changed-since-asked";
  // Nothing is said of the way back once the choice is made.
  return place === null ? null : CAME_LATE;
}

function causeOf(reason: string): RefusalCause {
  return { reason, connections: [] };
}

/** The dots of its chats, in place of what was said of them before. */
function putOnTheWay({ chatIds, key }: Press): void {
  changeTaskChoices(key, ({ onTheWay, notChosen }) => ({
    onTheWay: new Set([...onTheWay, ...chatIds]),
    notChosen: new Map(
      [...notChosen].filter(([chatId]) => !chatIds.includes(chatId)),
    ),
  }));
}

function takeOffTheWay({ chatIds, key }: Press): void {
  changeTaskChoices(key, ({ onTheWay }) => ({
    onTheWay: new Set([...onTheWay].filter((id) => !chatIds.includes(id))),
  }));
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
    : changesBetween(choicesOf(made), choicesOf(newest)).size === 0;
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

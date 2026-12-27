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
  NO_ANSWER,
  pressToUndo,
  readTaskChoices,
  taskChoicesKey,
  type ChoiceChange,
  type NotChosen,
} from "@/lib/chat-choices/chat-choices-store";
import {
  choicesOf,
  choicesWith,
  placeOf,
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

type ChoicesList = Extract<ChatChoicesResponse, { readonly kind: "choices" }>;

/**
 * All that goes out for one person and one task to one computer, wherever it
 * is asked for: one request at a time, so that the last answer is the newest.
 */
interface Line {
  readonly key: string;
  readonly personId: string;
  /** Settles when nothing is on its way and nobody waits. */
  end: Promise<void>;
  /** A save went out that no answer has followed: the list can be a newer one. */
  isBehind: boolean;
  /** The presses that have no end yet. */
  readonly presses: Set<Press>;
}

const lines = new Map<string, Line>();

function lineOf({ epicId, hostId }: ChoicesWay): Line {
  const personId = readCloudChatViewerId();
  const key = taskChoicesKey(personId, epicId, hostId);
  const line = lines.get(key) ?? {
    key,
    personId,
    end: Promise.resolve(),
    isBehind: false,
    presses: new Set(),
  };
  lines.set(key, line);
  return line;
}

/** It outlives the window, and ends with the person's session or the task. */
interface Press extends ChoicesWay {
  readonly line: Line;
  readonly chats: WaitingChats;
  /** The chats whose rows tell of it. */
  readonly chatIds: readonly string[];
  readonly wanted: WantedPlaces;
  readonly isUndo: boolean;
  /**
   * The list as the person saw it, with what their own presses before this one
   * have made of it since.
   */
  readonly seen: Map<string, ChatChoicePlace>;
  /** Aborted when it is over, or has taken too long. */
  readonly inTime: AbortSignal;
}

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

const NOTHING_CAME: End = {
  answer: null,
  before: new Map(),
  after: new Map(),
  refused: new Map(),
};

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
  const { newest, onTheWay } = readTaskChoices(lineOf(way).key);
  const choices = choicesOf(newest);
  const pressed = chatIds.filter(
    (id) => !onTheWay.has(id) && !samePlace(placeOf(id, chats, choices), place),
  );
  await press(way, {
    chats,
    chatIds: pressed,
    wanted: new Map(pressed.map((id) => [id, place])),
    isUndo: false,
  });
}

/** Puts back what the last press has changed, while it can be undone. */
export async function undoLastPress(
  way: ChoicesWay,
  chats: WaitingChats,
): Promise<void> {
  const last = pressToUndo(readTaskChoices(lineOf(way).key));
  if (last === null) return;
  await press(way, {
    chats,
    chatIds: last.chatIds,
    wanted: new Map([...last.changes].map(([id, { before }]) => [id, before])),
    isUndo: true,
  });
}

async function press(
  way: ChoicesWay,
  what: Pick<Press, "chats" | "chatIds" | "wanted" | "isUndo">,
): Promise<void> {
  const line = lineOf(way);
  const { newest } = readTaskChoices(line.key);
  if (what.chatIds.length === 0 || newest?.kind !== "choices") return;
  const over = new AbortController();
  const tooLong = new AbortController();
  const timer = setTimeout(() => {
    tooLong.abort();
  }, ENDS_WITHIN_MS);
  const stopWatching = abortWhenGone(line, way, over);
  const letConnectionGo = holdConnection(way.hostId);
  const made: Press = {
    ...way,
    ...what,
    line,
    seen: new Map(choicesOf(newest)),
    inTime: AbortSignal.any([over.signal, tooLong.signal]),
  };
  line.presses.add(made);
  putOnTheWay(made);
  const say = (end: End): void => {
    if (!over.signal.aborted) sayEnd(made, end);
  };
  try {
    const hadItsTurn = await inTurn(line, made.inTime, async () => {
      // Before the next one starts, which looks at what this one has changed.
      say(await follow(made));
    });
    if (!hadItsTurn) say(NOTHING_CAME);
  } finally {
    clearTimeout(timer);
    stopWatching();
    letConnectionGo();
    line.presses.delete(made);
    takeOffTheWay(made);
  }
}

/** Aborts `over` when the person signs out, or the task leaves their list. */
function abortWhenGone(
  { personId }: Line,
  { epicId, hostId }: ChoicesWay,
  over: AbortController,
): () => void {
  const stopListening = useAuthStore.subscribe(() => {
    if (readCloudChatViewerId() !== personId) over.abort();
  });
  const stopLooking = useCloudEpicTasksPagesStore.subscribe(() => {
    if (deletedCloudEpicTasksPageEpicIdsForScope(hostId, personId).has(epicId))
      over.abort();
  });
  return () => {
    stopListening();
    stopLooking();
  };
}

/**
 * Sends the list with what the press wants. What the computer refuses is put
 * back as it was, or left out where it stood in the list already, and the rest
 * goes out again: a refusal has changed nothing, so the mark still fits.
 */
async function follow(made: Press): Promise<End> {
  const { chats, epicId } = made;
  const start = await newestList(made);
  if (start === null) return NOTHING_CAME;
  const wanted = new Map(made.wanted);
  const refused = new Map<string, Pick<NotChosen, "cause" | "wanted">>();
  const before = new Map(choicesOf(start));
  let after = choicesWith(before, wanted, chats);
  if (!start.open || !isAsSeen(made, before, after))
    return { answer: start, before, after, refused };
  if (after.size > CHAT_CHOICES_MAX) {
    for (const [chatId, place] of wanted)
      refused.set(chatId, { cause: causeOf("too-many"), wanted: place });
    return { answer: start, before, after: before, refused };
  }
  while (wanted.size > 0) {
    const answer = await listFrom(made, {
      kind: "save",
      epicId,
      mark: start.mark,
      choices: [...after].map(([chatId, place]) => ({ chatId, place })),
    });
    if (answer === null || answer.refused.length === 0)
      return { answer, before, after, refused };
    for (const { chatId, ...cause } of answer.refused) {
      refused.set(chatId, { cause, wanted: after.get(chatId) ?? null });
      if (!wanted.delete(chatId)) before.delete(chatId);
    }
    after = choicesWith(before, wanted, chats);
  }
  return { answer: start, before, after, refused };
}

function changesBetween(
  before: Choices,
  after: Choices,
): ReadonlyMap<string, ChoiceChange> {
  const changes = new Map<string, ChoiceChange>();
  for (const chatId of new Set([...before.keys(), ...after.keys()])) {
    const change = {
      before: before.get(chatId) ?? null,
      after: after.get(chatId) ?? null,
    };
    if (!samePlace(change.before, change.after)) changes.set(chatId, change);
  }
  return changes;
}

/** Whether nobody else has chosen anew for a chat that the press changes. */
function isAsSeen({ seen }: Press, before: Choices, after: Choices): boolean {
  return [...changesBetween(before, after).keys()].every((chatId) =>
    samePlace(seen.get(chatId) ?? null, before.get(chatId) ?? null),
  );
}

/** The list a press starts from, `null` when none came in time. */
async function newestList(made: Press): Promise<ChoicesList | null> {
  const { newest } = readTaskChoices(made.line.key);
  if (newest?.kind === "choices" && !made.line.isBehind) return newest;
  return listFrom(made, { kind: "read", epicId: made.epicId });
}

/**
 * Sends the very same request until its answer has the list. An answer that
 * was lost can have kept a save: its mark fits no more then, and the list has
 * it.
 */
async function listFrom(
  made: Press,
  request: ChatChoicesRequest,
): Promise<ChoicesList | null> {
  const { hostId, inTime, line } = made;
  while (!inTime.aborted) {
    const connection = connectionTo(hostId);
    const answer = await ask(made, line, request, inTime);
    if (answer?.kind === "choices" && namesOnlyItsChats(request, answer))
      return answer;
    await pause(AGAIN_AFTER_MS, inTime, connection);
  }
  return null;
}

/** Else leaving out the refused ones would leave the same list. */
function namesOnlyItsChats(
  request: ChatChoicesRequest,
  { refused }: ChoicesList,
): boolean {
  const sent = request.kind === "save" ? request.choices : [];
  return refused.every((row) =>
    sent.some(({ chatId }) => chatId === row.chatId),
  );
}

/**
 * One request. Its answer is the newest list from then on, `null` for none that
 * can be used: it is of another person, or the connection it was asked on is
 * gone.
 */
async function ask(
  { client, hostId }: ChoicesWay,
  line: Line,
  request: ChatChoicesRequest,
  over: AbortSignal,
): Promise<ChatChoicesResponse | null> {
  const connection = connectionTo(hostId);
  const signal =
    connection === null ? over : AbortSignal.any([over, connection]);
  const counts = (): boolean =>
    !signal.aborted && readCloudChatViewerId() === line.personId;
  if (!counts()) return null;
  if (request.kind === "save") line.isBehind = true;
  try {
    const answer = chatChoicesResponseSchema.parse(
      await client.requestWithSignal(CHOICES_METHOD, request, signal),
    );
    if (!counts()) return null;
    line.isBehind = false;
    putNewest(line.key, answer);
    return answer;
  } catch {
    return null;
  }
}

/** Says what became of each chat, and what the press has changed. */
function sayEnd(made: Press, end: End): void {
  const { chatIds, isUndo, line, seen, wanted } = made;
  const { newest } = readTaskChoices(line.key);
  const choices = newest?.kind === "choices" ? choicesOf(newest) : seen;
  const words = wordsOf(made, end, choices);
  const changes = new Map(
    [...changesBetween(end.before, end.after)].filter(([chatId]) =>
      isKept(end, choices, chatId),
    ),
  );
  for (const next of line.presses)
    for (const chatId of [...changes.keys(), ...end.refused.keys()]) {
      const place = choices.get(chatId);
      if (place === undefined) next.seen.delete(chatId);
      else next.seen.set(chatId, place);
    }
  const done = chatIds.filter((chatId) => changes.has(chatId));
  const takesBack = isUndo || [...wanted.values()].includes(null);
  const last =
    takesBack || choices.size === 0 ? null : { chatIds: done, changes };
  changeTaskChoices(line.key, (task) => ({
    notChosen: new Map([...task.notChosen, ...words]),
    last: done.length === 0 ? task.last : last,
  }));
}

/** Whether the list has the chat as the press wanted it. */
function isKept(
  { answer, after }: End,
  choices: Choices,
  chatId: string,
): boolean {
  return (
    answer !== null &&
    samePlace(choices.get(chatId) ?? null, after.get(chatId) ?? null)
  );
}

/**
 * Why chats are not as the press wanted them. An Undo that was not kept is
 * there again, so only a refusal of the computer is said of it.
 */
function wordsOf(
  { chatIds, isUndo, wanted }: Press,
  end: End,
  choices: Choices,
): ReadonlyMap<string, NotChosen> {
  const { answer, after, refused } = end;
  const words = new Map<string, NotChosen>();
  for (const [chatId, why] of refused) {
    const wasLeftOut = answer !== null && !choices.has(chatId);
    if (chatIds.includes(chatId) || wasLeftOut)
      words.set(chatId, { ...why, stood: choices.get(chatId) ?? null });
  }
  for (const chatId of isUndo ? [] : chatIds) {
    if (refused.has(chatId) || isKept(end, choices, chatId)) continue;
    // Nothing is said of the way back once the choice is made.
    if (answer?.open === false && !after.has(chatId)) continue;
    words.set(chatId, {
      cause: causeOf(whyNot(answer)),
      wanted: wanted.get(chatId) ?? null,
      stood: choices.get(chatId) ?? null,
    });
  }
  return words;
}

function whyNot(answer: ChoicesList | null): string {
  if (answer === null) return NO_ANSWER;
  return answer.open ? "changed-since-asked" : CAME_LATE;
}

function causeOf(reason: string): RefusalCause {
  return { reason, connections: [] };
}

/** The dots of its chats, in place of what was said of them before. */
function putOnTheWay({ chatIds, line }: Press): void {
  changeTaskChoices(line.key, ({ onTheWay, notChosen }) => ({
    onTheWay: new Set([...onTheWay, ...chatIds]),
    notChosen: new Map(
      [...notChosen].filter(([chatId]) => !chatIds.includes(chatId)),
    ),
  }));
}

function takeOffTheWay({ chatIds, line }: Press): void {
  changeTaskChoices(line.key, ({ onTheWay }) => ({
    onTheWay: new Set([...onTheWay].filter((id) => !chatIds.includes(id))),
  }));
}

/** What was said of a chat ends when its choice is another one. */
function putNewest(key: string, newest: ChatChoicesResponse): void {
  const choices = choicesOf(newest);
  changeTaskChoices(key, ({ notChosen }) => ({
    newest,
    notChosen:
      newest.kind === "none"
        ? notChosen
        : new Map(
            [...notChosen].filter(([chatId, { stood }]) =>
              samePlace(choices.get(chatId) ?? null, stood),
            ),
          ),
  }));
}

/**
 * Keeps the choices of a task as its computer has them, until the result is
 * called: reads them now, on each new connection, and every few seconds when
 * it is asked to do so `often`.
 */
export function followChatChoices(way: ChoicesWay, often: boolean): () => void {
  const over = new AbortController();
  const letConnectionGo = holdConnection(way.hostId);
  void keepReading(way, often, over.signal);
  return () => {
    over.abort();
    letConnectionGo();
  };
}

async function keepReading(
  way: ChoicesWay,
  often: boolean,
  over: AbortSignal,
): Promise<void> {
  const line = lineOf(way);
  while (!over.aborted) {
    const connection = connectionTo(way.hostId);
    await inTurn(line, over, async () => {
      await ask(way, line, { kind: "read", epicId: way.epicId }, over);
    });
    await pause(often ? AGAIN_AFTER_MS : null, over, connection);
  }
}

/** Does `work` once all before it is done. `false` if `over` comes first. */
async function inTurn(
  line: Line,
  over: AbortSignal,
  work: () => Promise<void>,
): Promise<boolean> {
  const before = line.end;
  const turn = Promise.withResolvers<void>();
  line.end = before.then(() => turn.promise);
  try {
    await orAborted(before, over);
    if (over.aborted) return false;
    await work();
    return true;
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

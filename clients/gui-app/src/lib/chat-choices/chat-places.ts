import type {
  ChatChoicePlace,
  ChatChoicesResponse,
} from "@traycer/protocol/host/epic/chat-choices";
import type { ChatDuringMigration } from "@traycer/protocol/host/epic/chats-during-migration";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import { inBotOrder, ownBotRankKey } from "@/lib/bots-in-tasks/bot-order";
import { isEditableRole } from "@/lib/epic-permissions";

/** One answer of `epic.listChatsDuringMigration`, by chat. */
export type WaitingChats = ReadonlyMap<string, ChatDuringMigration>;

/** Where chats were chosen to go, by chat. */
export type Choices = ReadonlyMap<string, ChatChoicePlace>;

/** Where chats are to go. `null` takes the choice of a chat back. */
export type WantedPlaces = ReadonlyMap<string, ChatChoicePlace | null>;

export function choicesOf(answer: ChatChoicesResponse | null): Choices {
  return new Map(
    answer?.kind === "choices"
      ? answer.choices.map(({ chatId, place }) => [chatId, place])
      : [],
  );
}

export function samePlace(
  one: ChatChoicePlace | null,
  other: ChatChoicePlace | null,
): boolean {
  return one?.kind === other?.kind && botIn(one) === botIn(other);
}

function botIn(place: ChatChoicePlace | null): string | null {
  return place === null || place.kind === "bot" ? null : place.botChatId;
}

/** Where each chat goes that has another place in `after`. */
export function changesBetween(before: Choices, after: Choices): WantedPlaces {
  const changes = new Map<string, ChatChoicePlace | null>();
  for (const chatId of [...before.keys(), ...after.keys()]) {
    const place = after.get(chatId) ?? null;
    if (!samePlace(before.get(chatId) ?? null, place))
      changes.set(chatId, place);
  }
  return changes;
}

/**
 * What a chat will be: as it was chosen, else as the migration certainly makes
 * it. `null` while neither is known. A worker without a choice stays under its
 * chat, and goes along when that one is chosen to go elsewhere.
 */
export function placeOf(
  chatId: string,
  chats: WaitingChats,
  choices: Choices,
): ChatChoicePlace | null {
  let at: string | null = chatId;
  while (at !== null) {
    const chat = chats.get(at);
    const role = chat?.role ?? null;
    // `undefined`: the chat above it says it.
    const place =
      choices.get(at) ?? (role?.kind === "agent" ? undefined : role);
    if (place === null || (at === chatId && place !== undefined)) return place;
    if (place !== undefined)
      return { kind: "agent", botChatId: botIn(place) ?? at };
    at = chat?.parentChatId ?? null;
  }
  return null;
}

/** Where a chat will stand. */
export interface StandingChat {
  /** `null` while it is not known. */
  readonly place: ChatChoicePlace | null;
  /**
   * The chat right above it, `null` for none. For a chosen chat its computer
   * says it: a worker can keep its place under another worker of the bot.
   */
  readonly parentChatId: string | null;
}

export function standingChats(
  chats: WaitingChats,
  answer: ChatChoicesResponse | null,
): ReadonlyMap<string, StandingChat> {
  const choices = choicesOf(answer);
  const standing = new Map<string, StandingChat>();
  for (const [chatId, { parentChatId }] of chats) {
    const place = placeOf(chatId, chats, choices);
    standing.set(chatId, {
      place,
      // A thread stands under its bot, also when it was started in another one.
      parentChatId: place?.kind === "agent" ? parentChatId : botIn(place),
    });
  }
  if (answer?.kind === "choices")
    for (const { chatId, place, parentChatId } of answer.choices)
      standing.set(chatId, { place, parentChatId });
  return standing;
}

/** The chats the person can choose for now. Each can be chosen as anything. */
export function chatsToChoose(
  chats: WaitingChats,
  answer: ChatChoicesResponse | null,
  personRole: PermissionRole | null,
): readonly ChatDuringMigration[] {
  return answer?.kind === "choices" && answer.open && isEditableRole(personRole)
    ? [...chats.values()].filter((chat) => chat.canChoose)
    : [];
}

/**
 * The bots the chats `chatIds` can go to, in the order of the sidebar, where
 * `order` is the person's own. Whatever offers a bot during the wait asks here.
 */
export function botsToChoose(
  chatIds: readonly string[],
  chats: WaitingChats,
  choices: Choices,
  order: readonly string[] | null,
): readonly ChatDuringMigration[] {
  const bots = [...chats.values()].filter(({ archived, chatId }) => {
    if (archived || chatIds.includes(chatId)) return false;
    if (placeOf(chatId, chats, choices)?.kind !== "bot") return false;
    const place: ChatChoicePlace = { kind: "agent", botChatId: chatId };
    const wanted = new Map(chatIds.map((id) => [id, place]));
    return !hasCircle(choicesWith(choices, wanted, chats), chats);
  });
  return inBotOrder(
    bots,
    ({ chatId, createdAt }) => ({ rankKey: ownBotRankKey(chatId), createdAt }),
    order ?? [],
  );
}

/**
 * Whether a bot of the list would stand under a chat that goes to it, today or
 * in the end: its computer refuses both. A bot can still stand where it was
 * started. Chosen as one, it does not.
 */
function hasCircle(choices: Choices, chats: WaitingChats): boolean {
  const today = (chatId: string): string | null =>
    chats.get(chatId)?.parentChatId ?? null;
  const inTheEnd = (chatId: string): string | null => {
    const place = choices.get(chatId);
    return place === undefined ? today(chatId) : botIn(place);
  };
  return [...choices].some(([chatId, place]) => {
    const bot = botIn(place);
    return (
      bot !== null &&
      !choices.has(bot) &&
      (standsUnder(bot, chatId, today) || standsUnder(bot, chatId, inTheEnd))
    );
  });
}

function standsUnder(
  chatId: string,
  above: string,
  parentOf: (chatId: string) => string | null,
): boolean {
  const passed = new Set<string>();
  let at = parentOf(chatId);
  while (at !== null && at !== above && !passed.has(at)) {
    passed.add(at);
    at = parentOf(at);
  }
  return at === above;
}

/** The list `choices` with each chat of `wanted` where that has it. */
export function putPlaces(
  choices: Choices,
  wanted: WantedPlaces,
): Map<string, ChatChoicePlace> {
  const next = new Map(choices);
  for (const [chatId, place] of wanted) put(next, chatId, place);
  return next;
}

/**
 * The list `choices` once the chats of `wanted` went where they are to go.
 *
 * - A chat that is a bot no more gives what was chosen to go to it a new choice
 *   too: a thread becomes a bot, a worker goes along. Where that chat is not
 *   known again, they lose their choice as well.
 * - A chat whose place the migration gives it anyway has no choice.
 */
export function choicesWith(
  choices: Choices,
  wanted: WantedPlaces,
  chats: WaitingChats,
): Choices {
  const next = putPlaces(choices, wanted);
  const moved = [...wanted.keys()];
  for (const [chatId, place] of choices) {
    if (place.kind === "bot" || wanted.has(chatId)) continue;
    if (!wanted.has(place.botChatId)) continue;
    const goesTo = placeOf(place.botChatId, chats, next);
    if (goesTo?.kind === "bot") continue;
    put(next, chatId, goesTo === null ? null : placeAlong(place, goesTo));
    moved.push(chatId);
  }
  for (const chatId of moved) {
    const place = next.get(chatId) ?? null;
    if (place === null) continue;
    const others = new Map(next);
    others.delete(chatId);
    if (samePlace(placeOf(chatId, chats, others), place)) next.delete(chatId);
  }
  return next;
}

type PlaceUnderBot = Exclude<ChatChoicePlace, { readonly kind: "bot" }>;

function placeAlong(
  place: PlaceUnderBot,
  { botChatId }: PlaceUnderBot,
): ChatChoicePlace {
  return place.kind === "thread"
    ? { kind: "bot" }
    : { kind: "agent", botChatId };
}

function put(
  choices: Map<string, ChatChoicePlace>,
  chatId: string,
  place: ChatChoicePlace | null,
): void {
  if (place === null) choices.delete(chatId);
  else choices.set(chatId, place);
}

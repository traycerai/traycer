import {
  externalSenderOwnName,
  isExternalNoteLine,
} from "@/components/chat/external-sender-label";
import { recordedStarter } from "@/components/task-bots/task-panel/task-bots-model";
import { useEpicStore } from "@/hooks/use-epic-store";
import { usePersonIdentityResolver } from "@/hooks/identity/use-person-identity";
import { useChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/** Who a line says started a thread; `null` where nothing names them. */
export type ThreadStarter =
  | { readonly kind: "you" }
  | { readonly kind: "named"; readonly name: string };

/**
 * Who wrote a thread's first message: someone outside, by the name their
 * service gives (`null` for none), the same from the linked account of the
 * person the thread's record names (`creator`), or a member, by id (`null`
 * for the reader).
 */
export interface ThreadOpener {
  readonly kind: "outside" | "creator" | "member";
  readonly value: string | null;
}

const YOU: ThreadStarter = { kind: "you" };

/**
 * Who wrote the thread's first message, as far as it is loaded here; `null`
 * while it is not. A windowed transcript is read from its first ordinal, so a
 * slice that starts later never stands for the opening.
 */
export function threadOpenerOf(
  messages: ReadonlyArray<ChatMessage>,
  transcriptWindow: Pick<
    TranscriptWindow,
    "rowCount" | "skeleton" | "carriedSkeleton"
  > | null,
): ThreadOpener | null {
  if (transcriptWindow === null || transcriptWindow.rowCount === 0) {
    const first = messages.find(isPersonMessage);
    return first === undefined ? null : openerOfMessage(first);
  }
  const byId = new Map(messages.map((row) => [row.id, row]));
  const { rowCount, skeleton, carriedSkeleton } = transcriptWindow;
  for (let ordinal = 0; ordinal < rowCount; ordinal += 1) {
    const entry = skeleton[ordinal] ?? carriedSkeleton[ordinal];
    if (entry === undefined) return null;
    if (entry.role !== "user" || entry.sentByAgent === true) continue;
    const message = byId.get(entry.rowId);
    if (message === undefined) return null;
    if (isPersonMessage(message)) return openerOfMessage(message);
  }
  return null;
}

/** A person's own words, not another agent's message or a note of what someone did. */
function isPersonMessage(message: ChatMessage): boolean {
  return (
    message.role === "user" &&
    message.agentSenderInfo === null &&
    !isExternalNoteLine(message)
  );
}

function openerOfMessage(message: ChatMessage): ThreadOpener | null {
  if (message.externalMessage !== undefined) {
    return {
      kind: message.externalMessage.fromCreator ? "creator" : "outside",
      value: externalSenderOwnName(message.externalMessage.sender),
    };
  }
  if (message.slackMessage !== undefined) {
    const name = message.slackMessage.author.displayName?.trim() ?? "";
    return { kind: "outside", value: name.length === 0 ? null : name };
  }
  if (message.senderUserId !== undefined) {
    return { kind: "member", value: message.senderUserId };
  }
  // A row nobody signed ("system") has an empty label.
  return message.senderLabel === null || message.senderLabel.length === 0
    ? null
    : { kind: "member", value: null };
}

/**
 * Who started a thread: for one with a conversation outside Traycer, the
 * writer of its first message, since its record names the account it runs
 * under; for any other, the starter its record names. `null` where that is
 * not known, or is a person nothing here can name.
 */
export function useThreadStarter(
  chatId: string,
  opener: ThreadOpener | null,
): ThreadStarter | null {
  const outsideRecord = useEpicStore(
    (s) =>
      Object.hasOwn(s.chats.byId, chatId) &&
      Boolean(s.chats.byId[chatId].external),
  );
  // Its record may not be back yet, but this window's person made it.
  const createdHere = useChatCreatedHere(chatId);
  const viewerId = useAuthStore((state) => state.profile?.userId ?? null);
  const recorded = useEpicStore((s) => recordedStarterOf(s, chatId, viewerId));
  const identify = usePersonIdentityResolver();
  return decideThreadStarter({
    outsideRecord,
    opener,
    recorded,
    createdHere,
    viewerId,
    nameOf: (userId) => identify(userId)?.displayName ?? null,
  });
}

function decideThreadStarter(input: {
  readonly outsideRecord: boolean;
  readonly opener: ThreadOpener | null;
  readonly recorded: string | null;
  readonly createdHere: boolean;
  readonly viewerId: string | null;
  readonly nameOf: (userId: string) => string | null;
}): ThreadStarter | null {
  const { outsideRecord, opener, recorded, createdHere, viewerId, nameOf } =
    input;
  const person = (userId: string): ThreadStarter | null => {
    if (userId === viewerId) return YOU;
    const name = nameOf(userId);
    return name === null ? null : { kind: "named", name };
  };
  if (outsideRecord || (opener !== null && opener.kind !== "member")) {
    return outsideThreadStarter(opener, recorded, viewerId, person);
  }
  if (recorded !== null) return person(recorded);
  return createdHere ? YOU : null;
}

function outsideThreadStarter(
  opener: ThreadOpener | null,
  recorded: string | null,
  viewerId: string | null,
  person: (userId: string) => ThreadStarter | null,
): ThreadStarter | null {
  if (opener === null) return null;
  if (opener.kind === "creator" && recorded === viewerId) {
    return viewerId === null ? null : YOU;
  }
  if (opener.kind === "member") {
    return opener.value === null ? YOU : person(opener.value);
  }
  return opener.value === null ? null : { kind: "named", name: opener.value };
}

/**
 * The starter a thread's record names. One that names none (a copy from
 * another computer, a record made before the field) counts as the reader's
 * where they own the thread, as in the Bots list (`startedByViewer`).
 */
function recordedStarterOf(
  s: OpenEpicState,
  chatId: string,
  viewerId: string | null,
): string | null {
  if (!Object.hasOwn(s.chats.byId, chatId)) return null;
  const chat = s.chats.byId[chatId];
  const starter = recordedStarter(
    s.chatRecordStarters,
    chat.userId,
    chat.hostId,
    chatId,
  );
  if (starter !== null) return starter;
  return chat.userId === viewerId ? viewerId : null;
}

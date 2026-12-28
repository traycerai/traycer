import type {
  ChatSearchMessageHit,
  ChatSearchMessageMatch,
  ChatSearchWriter,
} from "@traycer/protocol/host/chat-search/schemas";
import { outsideSearchWriter } from "@traycer/protocol/host/chat-search/writer";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";

function knownWriter(
  row: OpenMessage,
  viewer: string | null,
): ChatSearchWriter | undefined {
  if (row.role !== "user") return undefined;
  const { message, sender } = row;
  switch (message.kind) {
    case "agent":
      return {
        kind: "agent",
        title:
          sender.type === "agent"
            ? (sender.displayName ?? message.senderTitle)
            : message.senderTitle,
      };
    case "slack":
    case "external":
      return outsideSearchWriter(message);
    case "user":
      return sender.type === "user" && sender.userId === viewer
        ? { kind: "self" }
        : undefined;
  }
}

function loadedChat(match: ChatSearchMessageMatch, hostId: string) {
  const { epicId, chatId, ownerUserId } = match;
  const state = getChatSessionRegistry()
    .peek(epicId, chatId, hostId)
    ?.store.getState();
  const messages =
    state?.chat?.userId === ownerUserId && state.fatalClose === null
      ? state.messages
      : [];
  const task = getOpenEpicRegistry().peek(epicId)?.store.getState();
  const chat =
    task && Object.hasOwn(task.chats.byId, chatId)
      ? task.chats.byId[chatId]
      : null;
  const provider =
    chat?.userId === ownerUserId && chat.hostId === hostId
      ? chat.external?.provider
      : undefined;
  return { messages, provider };
}

/** Old indexes did not distinguish a delivery from a prompt. Never open a chat
 * for search or borrow a transcript from a different host or owner. */
export function withKnownWriters(
  match: ChatSearchMessageMatch,
  hostId: string | null,
): ChatSearchMessageMatch {
  const missing = (hit: ChatSearchMessageHit) =>
    hit.tier === "user" && hit.writer === undefined;
  if (
    hostId === null ||
    (!missing(match.best) && !match.messages.some(missing))
  )
    return match;
  const { messages, provider } = loadedChat(match, hostId);
  const viewer = signedInUserId(useAuthStore.getState());
  const version = readNegotiatedMethodVersion(hostId, "chat.search");
  // 1.3 identifies ordinary chats, but predates per-message writers.
  const personal =
    match.mark?.chatKind === "agent" &&
    match.ownerUserId === viewer &&
    version &&
    version.major === 1 &&
    version.minor === 3;
  if (messages.length === 0 && !provider && !personal) return match;
  const unresolved = new Set(
    [match.best, ...match.messages].filter(missing).map((hit) => hit.messageId),
  );
  const known = new Map<string, ChatSearchWriter | undefined>();
  for (const message of messages) {
    if (!unresolved.delete(message.messageId)) continue;
    known.set(message.messageId, knownWriter(message, viewer));
    if (unresolved.size === 0) break;
  }
  function attribute(hit: ChatSearchMessageHit): ChatSearchMessageHit {
    if (!missing(hit)) return hit;
    const writer = known.get(hit.messageId);
    if (writer) return { ...hit, writer };
    if (hit.interAgent || known.has(hit.messageId)) return hit;
    if (!provider) return personal ? { ...hit, writer: { kind: "self" } } : hit;
    return {
      ...hit,
      writer: { kind: "external", provider, displayName: null },
    };
  }
  return {
    ...match,
    best: attribute(match.best),
    messages: match.messages.map(attribute),
  };
}

import type {
  ChatRequestInput,
  ChatRequestSettlement,
} from "@traycer/protocol/persistence/epic/content-blocks";
import { answeredCallSubject } from "@/components/chat/segments/request-card-text";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { useChatState, useSession } from "./session";

/** A settled request as the chat recorded it, for the person's answer to it. */
export type RecordedRequest = {
  readonly blockId: string;
  readonly askedAt: number;
  readonly settlement: ChatRequestSettlement;
} & (
  | { readonly kind: "question"; readonly input: ChatRequestInput }
  | { readonly kind: "permission"; readonly subject: string }
  | { readonly kind: "secret"; readonly name: string }
);

type Message = ChatSessionState["messages"][number];
type Block = Extract<Message, { role: "assistant" }>["blocks"][number];

function recordedIn(block: Block): readonly [string, RecordedRequest] | null {
  if (
    block.type !== "tool_call" &&
    block.type !== "approval" &&
    block.type !== "file_change"
  )
    return null;
  const stamp = block.request;
  if (stamp === null || stamp.settlement === null) return null;
  const asked = {
    blockId: block.blockId,
    askedAt:
      block.type === "tool_call"
        ? (block.startedAt ?? block.timestamp)
        : block.timestamp,
    settlement: stamp.settlement,
  };
  if (block.type === "file_change")
    return [
      stamp.requestId,
      { ...asked, kind: "permission", subject: block.filePath },
    ];
  if (stamp.secret !== null)
    return [
      stamp.requestId,
      { ...asked, kind: "secret", name: stamp.secret.name },
    ];
  if (stamp.input !== null)
    return [
      stamp.requestId,
      { ...asked, kind: "question", input: stamp.input },
    ];
  return [
    stamp.requestId,
    { ...asked, kind: "permission", subject: answeredCallSubject(block) },
  ];
}

const none: ReadonlyMap<string, RecordedRequest> = new Map();
/** Each message is read once, so a streaming reply re-reads only itself. */
const read = new WeakMap<Message, ReadonlyMap<string, RecordedRequest>>();

function requestsOf(message: Message): ReadonlyMap<string, RecordedRequest> {
  if (message.role !== "assistant") return none;
  const held = read.get(message);
  if (held !== undefined) return held;
  const found = message.blocks.flatMap((block) => {
    const recorded = recordedIn(block);
    return recorded === null ? [] : [recorded];
  });
  const requests = found.length === 0 ? none : new Map(found);
  read.set(message, requests);
  return requests;
}

/** The request `requestId` names, once the block that asked it is loaded. */
export function useRecordedRequest(requestId: string): RecordedRequest | null {
  return useChatState(
    useSession(),
    (state) => {
      for (const message of state.messages) {
        const recorded = requestsOf(message).get(requestId);
        if (recorded !== undefined) return recorded;
      }
      return null;
    },
    null,
  );
}

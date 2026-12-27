import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  ChildChatApproval,
  ChildChatRequest,
} from "@/components/chat/use-open-chat-requests";

/** What each kind of request is called, one and many. */
export const KIND_NOUN: Readonly<
  Record<ChatRequest["kind"], { plural: string; label: string }>
> = {
  input: { plural: "Questions", label: "Question" },
  permission: { plural: "Permissions", label: "Permission" },
  secret: { plural: "Secrets", label: "Secret" },
};

/** "3 need you": how many requests wait on the person. */
export function openRequestsHeadline(count: number): string {
  return `${count} ${count === 1 ? "needs" : "need"} you`;
}

/**
 * An open request, and the child agent it is for when it is not ours: `child`
 * is what the child asks with its chat, for its card above the message box. An
 * approval a child's turn waits on is no request, so it has none.
 */
export type OpenRequestEntry = {
  /** The request's id, or the child's chat and approval ids. */
  readonly id: string;
  readonly kind: ChatRequest["kind"];
} & (
  | {
      readonly request: ChatRequest;
      readonly childName: null;
      readonly child: null;
    }
  | {
      readonly request: ChatRequest;
      readonly childName: string;
      readonly child: ChildChatRequest;
    }
  | {
      readonly request: null;
      readonly childName: string;
      readonly child: ChildChatApproval;
    }
);

/** What a child agent asks. */
export type ChildRequestEntry = Extract<
  OpenRequestEntry,
  { readonly childName: string }
>;

/** The block an entry's card is marked by. An approval has none of its own. */
export function entryBlockId(entry: OpenRequestEntry): string {
  return entry.request === null ? entry.id : entry.request.blockId;
}

/** "3 Questions, 1 Permission": the open requests by kind. */
export function kindsText(entries: ReadonlyArray<OpenRequestEntry>): string {
  return (["permission", "input", "secret"] as const)
    .map((kind) => ({
      kind,
      count: entries.filter((entry) => entry.kind === kind).length,
    }))
    .filter((entry) => entry.count > 0)
    .map(({ kind, count }) =>
      count === 1
        ? `1 ${KIND_NOUN[kind].label}`
        : `${count} ${KIND_NOUN[kind].plural}`,
    )
    .join(", ");
}

/**
 * The chip's accessible sentence: "3 need you: 3 Questions", or, while the
 * person steps through them (`stepped`), "Request 2 of 3: 3 Questions".
 */
export function openRequestsLabel(
  entries: ReadonlyArray<OpenRequestEntry>,
  stepped: string | null,
): string {
  const count = stepped === null ? openRequestsHeadline(entries.length) : null;
  return `${count ?? `Request ${stepped}`}: ${kindsText(entries)}`;
}

/** The DOM id of the chip's box, which the list returns focus to. */
export function requestsSegmentId(listId: string): string {
  return `${listId}-segment`;
}

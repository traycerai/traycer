import { PERSIST_PREFIX } from "@/lib/persist/keys";
import {
  readChatDraft,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";

/**
 * Which window may send a draft that two of them have open. A message that
 * leaves before its draft is saved cannot see what the other window did with
 * the draft, and two sends under two chat ids make two chats.
 *
 * The right is a Web Lock. A window that shows a draft takes it when it is
 * free, and sends at once while it holds it. A window without it asks for it
 * before it sends, and waits: the one that has it lets go only once a message
 * of its own that already left is in the saved draft.
 */
interface SendRight {
  /** How many editors of the draft this window shows. */
  shown: number;
  /** Whether a press may send at once. */
  held: boolean;
  /** Settles when a free right has been taken, or found taken. */
  taking: Promise<void> | null;
  /** Lets go of the lock, while this window has it. */
  letGo: (() => void) | null;
  /** Settles when the lock this window took last is free again. */
  freed: Promise<void>;
  /** A message that has left and is not in the saved draft yet. */
  unsaved: Promise<void> | null;
}

type DraftId = ChatDraft["id"];

interface Notice {
  /** `wanted` asks for the right; `taken` says that a window now has it. */
  readonly kind: "wanted" | "taken";
  readonly draftId: DraftId;
}

const rights = new Map<DraftId, SendRight>();
/** The drafts whose right this window waits for. */
const wanted = new Set<DraftId>();
let windows: BroadcastChannel | null = null;

function lockName(draftId: DraftId): string {
  return `${draftId}:send-right`;
}

function rightOf(draftId: DraftId): SendRight {
  const known = rights.get(draftId);
  if (known !== undefined) return known;
  const right: SendRight = {
    shown: 0,
    held: false,
    taking: null,
    letGo: null,
    freed: Promise.resolve(),
    unsaved: null,
  };
  rights.set(draftId, right);
  return right;
}

function readNotice(data: unknown): Notice | null {
  if (typeof data !== "object" || data === null) return null;
  const kind: unknown = Reflect.get(data, "kind");
  const draftId: unknown = Reflect.get(data, "draftId");
  if (kind !== "wanted" && kind !== "taken") return null;
  return typeof draftId === "string" ? { kind, draftId } : null;
}

/** The app's other windows, or `null` where they cannot be asked. */
function otherWindows(): BroadcastChannel | null {
  if (typeof globalThis.BroadcastChannel !== "function") return null;
  if (windows !== null) return windows;
  windows = new BroadcastChannel(`${PERSIST_PREFIX}:chat-draft-send-right:v1`);
  windows.addEventListener("message", (event: MessageEvent<unknown>) => {
    const notice = readNotice(event.data);
    if (notice === null) return;
    if (notice.kind === "wanted") giveUp(notice.draftId);
    // It took the right after this window had asked.
    else if (wanted.has(notice.draftId)) ask(notice.draftId);
  });
  return windows;
}

function tell(notice: Notice): void {
  otherWindows()?.postMessage(notice);
}

function ask(draftId: DraftId): void {
  tell({ kind: "wanted", draftId });
}

function giveUp(draftId: DraftId): void {
  const right = rights.get(draftId);
  if (right === undefined) return;
  right.held = false;
  const { letGo, unsaved } = right;
  right.letGo = null;
  if (letGo !== null) void (unsaved ?? Promise.resolve()).then(letGo);
}

async function takeIfFree(
  draft: Pick<ChatDraft, "id" | "userId">,
  right: SendRight,
): Promise<void> {
  // An editor that moves to another pane lets go and takes it in one step.
  await right.freed;
  const found = Promise.withResolvers<void>();
  right.freed = navigator.locks
    .request(lockName(draft.id), { ifAvailable: true }, async (lock) => {
      found.resolve();
      if (lock === null) return;
      const ended = Promise.withResolvers<void>();
      right.letGo = ended.resolve;
      tell({ kind: "taken", draftId: draft.id });
      // The window that had it may have sent the draft since this one read it.
      await readChatDraft(draft.userId, draft.id);
      if (right.letGo === ended.resolve) right.held = true;
      await ended.promise;
    })
    // Without it the draft is sent once it is saved.
    .catch(() => {
      right.letGo = null;
      found.resolve();
    });
  await found.promise;
}

/** Keeps the draft's right for this window while an editor shows the draft. */
export function keepSendRight(
  draft: Pick<ChatDraft, "id" | "userId">,
): () => void {
  if (otherWindows() === null) return () => undefined;
  const right = rightOf(draft.id);
  right.shown += 1;
  if (right.shown === 1) right.taking = takeIfFree(draft, right);
  return () => {
    right.shown -= 1;
    if (right.shown === 0) giveUp(draft.id);
  };
}

/** Whether a press may send the draft before anything about it is saved. */
export function holdsSendRight(draftId: DraftId): boolean {
  return rights.get(draftId)?.held === true;
}

/** Resolves once no other window may send the draft. */
export async function takeSendRight(draftId: DraftId): Promise<void> {
  if (otherWindows() === null) return;
  const right = rightOf(draftId);
  await right.taking;
  if (right.letGo !== null) return;
  const taken = Promise.withResolvers<void>();
  wanted.add(draftId);
  right.freed = navigator.locks
    .request(lockName(draftId), () => {
      const ended = Promise.withResolvers<void>();
      right.letGo = ended.resolve;
      right.held = true;
      taken.resolve();
      tell({ kind: "taken", draftId });
      return ended.promise;
    })
    .catch((error: unknown) => {
      right.held = false;
      right.letGo = null;
      taken.reject(error);
    });
  ask(draftId);
  await taken.promise.finally(() => wanted.delete(draftId));
}

/** Keeps the right, whoever asks for it, until `saved` settles. */
export function keepSendRightUntil(
  draftId: DraftId,
  saved: Promise<unknown>,
): void {
  const right = rightOf(draftId);
  const settled = (): void => {
    if (right.unsaved !== done) return;
    right.unsaved = null;
    if (right.shown === 0) giveUp(draftId);
  };
  const done: Promise<void> = saved.then(settled, settled);
  right.unsaved = done;
}

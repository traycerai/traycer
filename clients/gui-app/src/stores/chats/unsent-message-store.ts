/**
 * Messages a chat could not deliver, kept in that chat as "Not sent" until
 * the person retries, edits or deletes them, or the host turns out to have
 * them. Saved with the app's other undelivered sends, so they outlive a
 * restart.
 */
import { v4 as uuidv4 } from "uuid";
import { UNDELIVERED_SEND_TOMBSTONE } from "@traycer-clients/shared/undelivered-sends-operations";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { ChatQueueDeliveryPolicy } from "@traycer/protocol/host/agent/gui/subscribe";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import type { UserMessageSender } from "@traycer/protocol/persistence/epic/senders";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import {
  collectAnnotationImageHashes,
  type BrowserAnnotationRecord,
} from "@/lib/browser-view/annotation/browser-annotation-record";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import {
  registerContentRootSource,
  registerExtraImageRootSource,
} from "@/lib/composer/landing-image-budget";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { createDesktopRecordMapStorage } from "@/lib/persist/desktop-record-map-storage";
import { createRecordMapStorage } from "@/lib/persist/record-map-storage";
import {
  desktopUndeliveredSends,
  readUndeliveredSend,
  readUndeliveredSendAt,
  writeUndeliveredSends,
  requireUndeliveredSendsLoaded,
} from "@/lib/persist/undelivered-sends-port";

export interface UnsentMessage {
  /** A new loss can produce another offer under both original wire IDs. */
  readonly offerId?: string;
  /** Only the original parked dispatch can take this offer back on close. */
  readonly parkedReturnId?: string;
  readonly sendOwnerUserId?: string;
  /** Retain the original action for unknown delivery. A confirmed refusal needs a new action. */
  readonly unconfirmedActionId?: string;
  /** Main may already have put this message in the draft. Only finish that Edit. */
  readonly editing?: true;
  readonly messageId: string;
  readonly userId: string | null;
  /** The computer the chat was on, which `worktreeIntent` names folders of. */
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId: string;
  /** What the host was given, which is what a retry sends. */
  readonly content: JsonContent;
  /** Its words were said on a call, and a retry says so again. */
  readonly spoken?: true;
  /** What Edit opens: the composer's own document, or the words said. */
  readonly restoreContent: JsonContent;
  readonly browserAnnotations: ReadonlyArray<BrowserAnnotationRecord>;
  readonly sender: UserMessageSender;
  readonly settings: ChatRunSettings;
  readonly accountContext: AccountContext;
  readonly sentFromHostId: string | null;
  readonly deliveryPolicy: ChatQueueDeliveryPolicy;
  readonly worktreeIntent: WorktreeIntent | null;
  readonly sentAt: number;
  /** The host's words for refusing it; `null` when it never answered. */
  readonly reason: string | null;
}

interface UnsentMessageState {
  readonly messages: Readonly<Record<string, UnsentMessage>>;
  /** Kept in this window only, because saving them failed. */
  readonly unsavedIds: ReadonlySet<string>;
}

function savedMessages(
  state: UnsentMessageState,
): Readonly<Record<string, UnsentMessage>> {
  if (state.unsavedIds.size === 0) return state.messages;
  return Object.fromEntries(
    Object.entries(state.messages).filter(([id]) => !state.unsavedIds.has(id)),
  );
}

export const useUnsentMessageStore = create<UnsentMessageState>()(
  persist((): UnsentMessageState => ({ messages: {}, unsavedIds: new Set() }), {
    ...basePersistOptions(persistKey(STORE_KEYS.unsentMessages)),
    storage: createJSONStorage(() =>
      desktopUndeliveredSends()
        ? createDesktopRecordMapStorage(
            "messages",
            () => [],
            () => true,
          )
        : createRecordMapStorage("messages", () => true),
    ),
    partialize: (state) => ({ messages: savedMessages(state) }),
    merge: (persisted, current) => {
      const saved = (persisted as Partial<UnsentMessageState> | undefined)
        ?.messages;
      const unsaved = Object.entries(current.messages).filter(([id]) =>
        current.unsavedIds.has(id),
      );
      const messages = { ...saved, ...Object.fromEntries(unsaved) };
      // Settling one receipt reloads the map. Do not invalidate a sibling
      // read when its unique offer and all its bytes survived that reload.
      for (const [id, offer] of Object.entries(messages)) {
        const before = current.messages[id];
        if (
          offer.offerId &&
          Object.hasOwn(current.messages, id) &&
          offer.offerId === before.offerId &&
          JSON.stringify(before) === JSON.stringify(offer)
        )
          messages[id] = before;
      }
      return { ...current, messages };
    },
  }),
);

installCrossWindowRehydrate(
  useUnsentMessageStore,
  persistKey(STORE_KEYS.unsentMessages),
);

/**
 * `sent` with every inline image the composer still holds by hash named by
 * that hash instead. An image with no hash keeps its bytes: this is their
 * only copy.
 */
function withImagesByHash(
  sent: JsonContent,
  composed: JsonContent,
): JsonContent {
  const hashById = new Map<string, string>();
  for (const { id, hash } of collectImageAtoms(composed)) {
    if (hash !== null) hashById.set(id, hash);
  }
  const visit = (node: JsonContent): JsonContent => {
    if (node.type === "imageAttachment") {
      if (typeof node.attrs?.b64content !== "string") return node;
      const { id, hash: ownHash } = node.attrs;
      const composedHash =
        typeof id === "string" ? hashById.get(id) : undefined;
      const hash = typeof ownHash === "string" ? ownHash : composedHash;
      if (hash === undefined) return node;
      return { ...node, attrs: { ...node.attrs, b64content: null, hash } };
    }
    if (node.content === undefined) return node;
    return { ...node, content: node.content.map(visit) };
  };
  return visit(sent);
}

/**
 * A write that throws leaves this window's state set. A successful call
 * can still skip an individual record, so verify it before handing off custody.
 */
function saved(
  state: Pick<UnsentMessageState, "messages" | "unsavedIds">,
): boolean {
  try {
    useUnsentMessageStore.setState(state);
    return true;
  } catch {
    return false;
  }
}

/** Under the retry grant, replace the original tile's close claim before
 * dispatch. A sibling can close even before the first acknowledgement. */
export function releaseParkedReturn(message: UnsentMessage): boolean {
  if (!message.parkedReturnId) return true;
  const { parkedReturnId: _released, ...retry } = message;
  return keepUnsentMessage(retry);
}

/** Keeps a message that did not go through. Answers whether it was saved. */
export function keepUnsentMessage(message: UnsentMessage): boolean {
  const { messageId } = message;
  const { messages: held, unsavedIds } = useUnsentMessageStore.getState();
  const messages = {
    ...held,
    [messageId]: {
      ...message,
      ...(message.reason !== null ||
      (message.sendOwnerUserId && message.unconfirmedActionId)
        ? { offerId: uuidv4() }
        : {}),
      content: withImagesByHash(message.content, message.restoreContent),
    },
  };
  if (
    saved({
      messages,
      unsavedIds: new Set([...unsavedIds].filter((id) => id !== messageId)),
    })
  ) {
    // The record map may skip a tombstone or lose a desktop comparison
    // without throwing. Only release the draft for the exact stored offer.
    try {
      return unsentOfferCurrent(messages[messageId]);
    } catch {
      // An unavailable read cannot prove that this window transferred custody.
      return false;
    }
  }
  saved({ messages, unsavedIds: new Set([...unsavedIds, messageId]) });
  return false;
}

/**
 * The folders the message was to run in, or `null` once its chat has moved to
 * another computer: it then runs in the folders the chat has there.
 */
export function unsentFolders(
  message: UnsentMessage,
  hostId: string,
): WorktreeIntent | null {
  return message.hostId === hostId ? message.worktreeIntent : null;
}

export function readUnsentMessage(messageId: string): UnsentMessage | null {
  const { messages } = useUnsentMessageStore.getState();
  return Object.hasOwn(messages, messageId) ? messages[messageId] : null;
}

/** A web lock may be granted before the previous holder's change notice
 * reaches this window. Check the saved row itself while holding the lock. */
export function unsentOfferCurrent(message: UnsentMessage): boolean {
  const { messageId } = message;
  const { messages, unsavedIds } = useUnsentMessageStore.getState();
  if (!Object.hasOwn(messages, messageId)) return false;
  const current = messages[messageId];
  // A sibling's write rebuilds the entire projection. The serialized row
  // is its version, even if the projection now holds a different object.
  const record = JSON.stringify(message);
  if (current !== message && JSON.stringify(current) !== record) return false;
  if (unsavedIds.has(messageId)) return true;
  if (storedOffer(messageId) === record) return true;
  void useUnsentMessageStore.persist.rehydrate();
  return false;
}

function storedOffer(messageId: string): string | null {
  const key = recordMapStorageKey(
    persistKey(STORE_KEYS.unsentMessages),
    messageId,
  );
  return desktopUndeliveredSends()
    ? readUndeliveredSend(key)
    : localStorage.getItem(key);
}

/**
 * Called with the same per-message grant as Edit, Remove and Send again.
 * Compare the original bytes inside the desktop write too. Main may have
 * replaced the offer before this window heard about the change.
 */
export function retireCheckedOffer(
  offer: UnsentMessage,
  expected: string,
  clearRevision: number,
  current: () => boolean,
): boolean {
  const { messageId } = offer;
  const key = recordMapStorageKey(
    persistKey(STORE_KEYS.unsentMessages),
    messageId,
  );
  const owns = () =>
    current() &&
    readUnsentMessage(messageId) === offer &&
    JSON.stringify(offer) === expected &&
    !useUnsentMessageStore.getState().unsavedIds.has(messageId);
  if (
    !offer.offerId ||
    !offer.unconfirmedActionId ||
    offer.editing ||
    offer.reason !== null ||
    !owns()
  )
    return false;
  try {
    if (desktopUndeliveredSends()) {
      const { value, revision } = readUndeliveredSendAt(key);
      if (value !== expected || revision !== clearRevision || !owns())
        return false;
      const result = writeUndeliveredSends(
        [{ kind: "put", key, expected, value: UNDELIVERED_SEND_TOMBSTONE }],
        revision,
      );
      return (
        result.kind === "written" &&
        result.revision === revision &&
        result.outcomes[0] === "written"
      );
    }
    if (localStorage.getItem(key) !== expected || !owns()) return false;
    localStorage.setItem(key, UNDELIVERED_SEND_TOMBSTONE);
    return localStorage.getItem(key) === UNDELIVERED_SEND_TOMBSTONE;
  } finally {
    void useUnsentMessageStore.persist.rehydrate();
  }
}

/** Closing a tile can leave an Edit awaiting the account grant. Only a
 * durable source can take custody in place of handing back the draft. */
export function hasSavedEdit(messageId: string): boolean {
  const message = readUnsentMessage(messageId);
  return (
    message?.editing === true &&
    !useUnsentMessageStore.getState().unsavedIds.has(messageId) &&
    unsentOfferCurrent(message)
  );
}

/** Keep the text until the draft receipt is committed. A crash between the
 * two stores must leave an offer that can only finish the same transfer. */
export function beginUnsentEdit(message: UnsentMessage): UnsentMessage | null {
  const state = useUnsentMessageStore.getState();
  const { messageId } = message;
  if (message.editing && !state.unsavedIds.has(messageId))
    return unsentOfferCurrent(message) ? message : null;
  const editing = {
    ...message,
    editing: true as const,
    content: withImagesByHash(message.content, message.restoreContent),
  };
  if (
    saved({
      messages: { ...state.messages, [messageId]: editing },
      unsavedIds: new Set(
        [...state.unsavedIds].filter((id) => id !== messageId),
      ),
    })
  ) {
    if (unsentOfferCurrent(editing)) return editing;
  } else {
    // Zustand publishes before writing. Rehydrate keeps only rows still
    // marked local, including the sole copy of a failed first save.
    if (state.unsavedIds.has(messageId)) saved(state);
    void useUnsentMessageStore.persist.rehydrate();
  }
  return null;
}

/** Roll back only this browser queue's provisional Edit under its message
 * lock. A tombstone would forbid another Edit of the same waiting row. */
export function cancelWaitingEdit(message: UnsentMessage): void {
  if (
    !message.editing ||
    desktopUndeliveredSends() ||
    !unsentOfferCurrent(message)
  )
    return;
  localStorage.removeItem(
    recordMapStorageKey(
      persistKey(STORE_KEYS.unsentMessages),
      message.messageId,
    ),
  );
  void useUnsentMessageStore.persist.rehydrate();
}

/** Confirm a user withdrawal against storage, including fenced desktop writes.
 * On failure refresh the projection before retrying the same row only. */
export function withdrawUnsentMessage(messageId: string): void {
  const { unsavedIds } = useUnsentMessageStore.getState();
  const before = readUnsentMessage(messageId);
  if (before === null) return;
  for (let attempt = 0; attempt < 2; attempt++) {
    dropUnsentMessages([messageId]);
    if (unsavedIds.has(messageId)) return;
    const stored = storedOffer(messageId);
    if (stored === null || stored === "null") return;
    void useUnsentMessageStore.persist.rehydrate();
    if (stored !== JSON.stringify(before)) break;
  }
  throw new Error("The saved message could not be removed");
}

/** Drops each of these the store holds: sent after all, edited or deleted. */
export function dropUnsentMessages(messageIds: Iterable<string>): void {
  const state = useUnsentMessageStore.getState();
  if (Object.keys(state.messages).length === 0) return;
  const dropped = new Set(
    [...messageIds].filter((id) => Object.hasOwn(state.messages, id)),
  );
  if (dropped.size === 0) return;
  saved({
    messages: Object.fromEntries(
      Object.entries(state.messages).filter(([id]) => !dropped.has(id)),
    ),
    unsavedIds: new Set([...state.unsavedIds].filter((id) => !dropped.has(id))),
  });
}

function rootedMessages(): readonly UnsentMessage[] {
  requireUndeliveredSendsLoaded(persistKey(STORE_KEYS.unsentMessages));
  return Object.values(useUnsentMessageStore.getState().messages);
}

registerContentRootSource({
  contents: () =>
    rootedMessages().flatMap((message) => [
      message.content,
      message.restoreContent,
    ]),
});

registerExtraImageRootSource({
  hashes: () =>
    rootedMessages().flatMap((message) =>
      collectAnnotationImageHashes(message.browserAnnotations),
    ),
});

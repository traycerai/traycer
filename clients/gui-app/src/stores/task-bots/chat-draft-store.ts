import { createStore, get, promisifyRequest, set } from "idb-keyval";
import { v4 as uuid } from "uuid";
import { create } from "zustand";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { CHAT_SETTINGS_OVERRIDE_MASK_KEYS } from "@traycer/protocol/host/epic/unary-schemas";
import type {
  ChatRunSettingsOverrideValues,
  ChatSettingsOverrideMask,
  CreateChatRequestV18,
  CreateChatThread,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import type { ThreadFork } from "@/lib/bots-in-tasks/start-thread";
import type { LocalDraftFile } from "@/lib/composer/file-attachment-upload";
import type { AnnotationImageAtom } from "@/lib/composer/annotation-image-atoms";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import type { DraftOpening } from "@traycer/protocol/persistence/draft/opening";
import {
  composerAccountIdOf,
  currentComposerAccountId,
  dropEmptyOpeningSeed,
  noteComposerDraftRouteHost,
  readComposerDraftSnapshot,
  seedOpeningComposerDraft,
  useComposerDraftStore,
  pendingComposerDraftRecord,
  type DraftSelection,
  type ComposerRecoveryBody,
} from "@/stores/composer/composer-draft-store";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { browserTabId } from "@/lib/browser-tab-identity";
import { getDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";

interface DraftBody {
  content: JsonContent;
  selection: DraftSelection | null;
  browserAnnotations: BrowserAnnotationRecord[];
  crops: AnnotationImageAtom[];
  files: LocalDraftFile[];
  settings: ChatRunSettings | null;
  overrides: ChatRunSettingsOverrideValues;
  overrideMask: ChatSettingsOverrideMask;
}

interface DraftTarget {
  userId: string;
  epicId: string;
  hostId: string;
  thread: CreateChatThread | null;
  fork: ThreadFork | null;
  /**
   * The title a thread from a bot message is created with: the name that
   * message gives it. `null` for a bot or a fresh thread, which their host
   * names by their first message.
   */
  anchorTitle: string | null;
}

export interface ChatDraftRecovery {
  readonly id: string;
  readonly address: ChatDraftAddress;
  readonly phase: "prepared" | "installed" | "removed" | "source-cleaned";
  readonly source: {
    readonly draftId: string | null;
    readonly revision: number;
    readonly editId: string | null;
    readonly tombstoneRevision: number | null;
    readonly body?: ComposerRecoveryBody;
  };
}

export interface ChatDraft extends DraftTarget, DraftBody {
  windowId: string;
  id: string;
  chatId: string;
  messageId: string;
  clientActionId: string;
  revision: number;
  attempt: number;
  token: string | null;
  submission: {
    request: CreateChatRequestV18;
    revision: number;
    files: LocalDraftFile[];
    /**
     * Revision of the synced composer row when the send was claimed. Null on
     * a draft whose text this record still holds (made before the text
     * moved to the composer row). An edit made after the claim moves it.
     */
    bodyRevision: number | null;
    /** Draft ID of the synced composer row when the send was claimed. */
    bodyDraftId?: string | null | undefined;
    /** Composer row content captured atomically with `bodyDraftId` and `bodyRevision`. */
    bodyContent?: JsonContent | undefined;
    bodyAnnotations?: ReadonlyArray<BrowserAnnotationRecord> | undefined;
  } | null;
  destination: string | null;
  transfer: ChatDraftAddress | null;
  issue: { message: string; retryable: boolean; code?: string } | null;
  /** The destination admission and source retirement can complete separately. */
  recovery?: ChatDraftRecovery | undefined;
  /** A recorded receipt still owns the opening until composer settlement. */
  pendingBodySettlement?:
    | { readonly mismatch: ChatDraftAddress | null }
    | undefined;
}

/**
 * This device's custody of a New bot or New thread tab: its send state,
 * setting picks and browser notes, keyed by account. The typed text, images
 * and files live in the synced composer row at `{epicId, chatId}`, which
 * carries the same ids as `opening`. `content` here is only a draft made
 * before that, until the tab hands it over (`handOverChatDraftBody`).
 */
let database: import("idb-keyval").UseStore | undefined;
function storage() {
  database ??= createStore("traycer-chat-drafts", "drafts");
  return database;
}
export const useChatDrafts = create<ReadonlyMap<string, ChatDraft>>(
  () => new Map(),
);
const activeSweeps = new Set<Set<string>>();
let custodyAccountLifetime = 0;

function publish(
  userId: string,
  id: string,
  draft: ChatDraft | undefined,
  lifetime: number,
): void {
  if (lifetime !== custodyAccountLifetime) return;
  const active = currentComposerAccountId();
  if (active === null ? custodyAccountLifetime !== 0 : active !== userId)
    return;
  useChatDrafts.setState((state) => {
    const previous = state.get(id);
    if (draft === undefined && previous && previous.userId !== userId) {
      return state;
    }
    const next = new Map(state);
    if (draft === undefined) next.delete(id);
    else next.set(id, draft);
    return next;
  }, true);
}

useAuthStore.subscribe((state, previous) => {
  const nextUserId = composerAccountIdOf(state);
  if (nextUserId === composerAccountIdOf(previous)) return;
  custodyAccountLifetime += 1;
  useChatDrafts.setState((entries) => {
    if (entries.size === 0) return entries;
    if (nextUserId === null) return new Map();
    const kept = new Map<string, ChatDraft>();
    for (const [key, value] of entries) {
      if (value.userId === nextUserId) kept.set(key, value);
    }
    return kept;
  }, true);
});

const CHAT_DRAFT_TILE_ID_PREFIX = "chat-draft:";

/** One custody record per chat id and account, so every device names the tab alike. */
function chatDraftTileId(chatId: string): string {
  return `${CHAT_DRAFT_TILE_ID_PREFIX}${chatId}`;
}

/**
 * The chat a New bot or New thread tab writes its text for. A tab opened
 * before ids followed the chat names a chat no draft row has.
 */
export function chatIdOfChatDraftTile(id: string): string | null {
  return id.startsWith(CHAT_DRAFT_TILE_ID_PREFIX)
    ? id.slice(CHAT_DRAFT_TILE_ID_PREFIX.length)
    : null;
}

function newChatDraft(
  target: DraftTarget,
  ids: Pick<ChatDraft, "chatId" | "messageId" | "clientActionId">,
): ChatDraft {
  return {
    ...target,
    ...ids,
    windowId: getDesktopEpicOwnershipBridge()?.windowId ?? browserTabId(),
    id: chatDraftTileId(ids.chatId),
    content: EMPTY_CHAT_DRAFT_CONTENT,
    selection: null,
    browserAnnotations: [],
    crops: [],
    files: [],
    settings: null,
    overrides: {},
    overrideMask: {
      harnessId: false,
      model: false,
      permissionMode: false,
      reasoningEffort: false,
      serviceTier: false,
      agentMode: false,
      profileId: false,
      ultracode: false,
    },
    revision: 0,
    attempt: 0,
    token: null,
    submission: null,
    destination: null,
    transfer: null,
    issue: null,
  };
}

const EMPTY_CHAT_DRAFT_CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

export async function createChatDraft(target: DraftTarget): Promise<ChatDraft> {
  const lifetime = custodyAccountLifetime;
  const draft = newChatDraft(target, {
    chatId: uuid(),
    messageId: uuid(),
    clientActionId: uuid(),
  });
  for (const sweep of activeSweeps) sweep.add(draft.id);
  await set([draft.userId, draft.id], draft, storage());
  publish(draft.userId, draft.id, draft, lifetime);
  return draft;
}

/**
 * Custody for a synced New bot or New thread opened on this device, with
 * the ids its opening froze. An existing record for this account is kept.
 */
export async function openChatDraftForOpening(
  target: Omit<DraftTarget, "thread" | "fork" | "anchorTitle">,
  chatId: string,
  opening: DraftOpening,
): Promise<ChatDraft> {
  const lifetime = custodyAccountLifetime;
  const draft = newChatDraft(
    {
      ...target,
      thread: opening.thread,
      fork: opening.fork,
      anchorTitle: opening.anchorTitle ?? null,
    },
    {
      chatId,
      messageId: opening.messageId,
      clientActionId: opening.clientActionId,
    },
  );
  for (const sweep of activeSweeps) sweep.add(draft.id);
  const key = [draft.userId, draft.id];
  const stored = await storage()("readwrite", async (store) => {
    const current = await promisifyRequest<ChatDraft | undefined>(
      store.get(key),
    );
    if (current !== undefined) return current;
    store.put(draft, key);
    await promisifyRequest(store.transaction);
    return draft;
  });
  publish(target.userId, stored.id, stored, lifetime);
  return stored;
}

export function chatDraftOpening(draft: ChatDraft): DraftOpening {
  return {
    messageId: draft.messageId,
    clientActionId: draft.clientActionId,
    thread: draft.thread,
    fork: draft.fork,
    ...(draft.anchorTitle ? { anchorTitle: draft.anchorTitle } : {}),
  };
}

/**
 * Give the tab's synced composer row its opening and, once, the text a
 * draft made before that kept here. Confirmed or existing chats and drafts
 * with a send in flight are skipped so an ordinary successor never receives
 * a retired opening.
 */
export async function handOverChatDraftBody(draft: ChatDraft): Promise<void> {
  if (currentComposerAccountId() !== draft.userId) return;
  if (draft.destination !== null || draft.submission !== null) return;
  const existingChats = getOpenEpicRegistry()
    .peek(draft.epicId)
    ?.store.getState().chats.byId;
  if (existingChats && Object.hasOwn(existingChats, draft.chatId)) return;
  const address = { epicId: draft.epicId, chatId: draft.chatId };
  seedOpeningComposerDraft(address, chatDraftOpening(draft), draft.hostId);
  if (isEmptyLandingDraftContent(draft.content)) return;
  const prior = readComposerDraftSnapshot(address);
  if (prior.draftId !== null || !isEmptyLandingDraftContent(prior.content))
    return;
  noteComposerDraftRouteHost(address, draft.hostId);
  useComposerDraftStore
    .getState()
    .replaceDraft(address, draft.content, draft.selection);
  await changeChatDraft(draft, (current) =>
    current.submission !== null || isEmptyLandingDraftContent(current.content)
      ? current
      : { ...current, content: EMPTY_CHAT_DRAFT_CONTENT, selection: null },
  );
}

export async function readChatDraft(
  userId: string,
  id: string,
): Promise<ChatDraft | undefined> {
  const lifetime = custodyAccountLifetime;
  const draft = await get<ChatDraft>([userId, id], storage());
  if (lifetime !== custodyAccountLifetime) return undefined;
  publish(userId, id, draft, lifetime);
  return draft;
}

export async function pendingChatDraftSettlements(
  userId: string,
): Promise<ChatDraft[]> {
  const entries = await storage()("readonly", (store) =>
    promisifyRequest<ChatDraft[]>(
      store.getAll(IDBKeyRange.bound([userId], [userId, []])),
    ),
  );
  return entries.filter(
    (draft) =>
      draft.pendingBodySettlement !== undefined ||
      draft.recovery !== undefined ||
      (draft.destination !== null &&
        draft.transfer === null &&
        draft.issue?.code === "unsent"),
  );
}

/** Compare and write inside one transaction, including between windows. */
export function changeChatDraft(
  address: Pick<ChatDraft, "userId" | "id">,
  change: (current: ChatDraft) => ChatDraft | null,
): Promise<ChatDraft | undefined> {
  return writeChatDraft(address, change, null);
}

/** Receipt custody may outlive the account admission that dispatched the Send. */
export function recordChatDraftReceipt(
  address: Pick<ChatDraft, "userId" | "id">,
  change: (current: ChatDraft) => ChatDraft,
  canPublish: () => boolean,
): Promise<ChatDraft | undefined> {
  return writeChatDraft(address, change, canPublish);
}

async function writeChatDraft(
  address: Pick<ChatDraft, "userId" | "id">,
  change: (current: ChatDraft) => ChatDraft | null,
  canPublish: (() => boolean) | null,
): Promise<ChatDraft | undefined> {
  const lifetime = custodyAccountLifetime;
  const key = [address.userId, address.id];
  const result = await storage()("readwrite", async (store) => {
    const current = await promisifyRequest<ChatDraft | undefined>(
      store.get(key),
    );
    if (current === undefined) return undefined;
    const next = change(current);
    if (next === current) return current;
    if (next === null) store.delete(key);
    else store.put(next, key);
    await promisifyRequest(store.transaction);
    return next ?? undefined;
  });
  if (canPublish === null || canPublish())
    publish(address.userId, address.id, result, lifetime);
  return result;
}

export async function recordDraftPick(
  draft: ChatDraft,
  pick: Partial<ChatRunSettings>,
  settings: ChatRunSettings,
): Promise<void> {
  await changeChatDraft(draft, (current) => {
    if (!current.thread)
      return { ...current, revision: current.revision + 1, settings };
    const overrideMask = { ...current.overrideMask };
    for (const key of CHAT_SETTINGS_OVERRIDE_MASK_KEYS) {
      if (pick[key] !== undefined) overrideMask[key] = true;
    }
    return {
      ...current,
      revision: current.revision + 1,
      overrideMask,
      overrides: { ...current.overrides, ...pick },
    };
  });
}

export async function closeChatDraft(
  userId: string,
  id: string,
): Promise<void> {
  const lifetime = custodyAccountLifetime;
  const pending = pendingComposerDraftRecord();
  if (pending !== undefined) await pending;
  const closed: { address: ChatDraftAddress | null } = { address: null };
  const remaining = await changeChatDraft({ userId, id }, (current) => {
    if (lifetime !== custodyAccountLifetime || keepClosedDraftCustody(current))
      return current;
    closed.address = { epicId: current.epicId, chatId: current.chatId };
    return null;
  });
  if (remaining === undefined) {
    for (const sweep of activeSweeps) sweep.delete(id);
    if (
      lifetime === custodyAccountLifetime &&
      closed.address !== null &&
      currentComposerAccountId() === userId
    ) {
      dropEmptyOpeningSeed(closed.address);
    }
  }
}

/** A lost answer, retry or an edit waiting for its destination still owns its bytes. */
export function keepClosedDraft(draft: ChatDraft): boolean {
  if (draft.pendingBodySettlement !== undefined || draft.recovery !== undefined)
    return true;
  if (draft.transfer) return true;
  if (draft.destination !== null) return draft.issue?.code === "unsent";
  return draft.submission !== null && draft.issue?.retryable !== false;
}

/** Local picks and attachments still belong to an opening that Drafts can reopen. */
function keepClosedDraftCustody(draft: ChatDraft): boolean {
  if (keepClosedDraft(draft)) return true;
  if (draft.destination !== null || draft.submission !== null) return false;
  if (
    draft.settings === null &&
    typeof draft.anchorTitle !== "string" &&
    draft.files.length === 0 &&
    draft.browserAnnotations.length === 0 &&
    draft.crops.length === 0 &&
    !CHAT_SETTINGS_OVERRIDE_MASK_KEYS.some((key) => draft.overrideMask[key])
  )
    return false;
  if (currentComposerAccountId() !== draft.userId) return true;
  const row = readComposerDraftSnapshot({
    epicId: draft.epicId,
    chatId: draft.chatId,
  });
  return (
    row.draftId !== null &&
    row.opening?.messageId === draft.messageId &&
    row.opening.clientActionId === draft.clientActionId
  );
}

/** Reconcile only the account and window whose layout just finished loading.
 * A task transferred to a sibling window can still carry this window's id. */
export async function sweepClosedChatDrafts(
  userId: string,
  openIds: ReadonlySet<string> | (() => ReadonlySet<string>),
): Promise<void> {
  const lifetime = custodyAccountLifetime;
  const desktop = getDesktopEpicOwnershipBridge();
  const windowId = desktop?.windowId ?? browserTabId();
  const openedDuringSweep = new Set<string>();
  activeSweeps.add(openedDuringSweep);
  try {
    const elsewhere = new Set(
      ((await desktop?.ownership.snapshot()) ?? [])
        .filter((entry) => entry.windowId !== windowId)
        .map((entry) => entry.epicId),
    );
    await pendingComposerDraftRecord();
    if (lifetime !== custodyAccountLifetime) return;
    const removed: string[] = [];
    const droppedSeeds: ChatDraftAddress[] = [];
    await storage()("readwrite", (store) => {
      const cursor = store.openCursor(
        IDBKeyRange.bound([userId], [userId, []]),
      );
      cursor.onsuccess = () => {
        const entry = cursor.result;
        if (!entry || lifetime !== custodyAccountLifetime) return;
        const draft = entry.value as ChatDraft;
        const liveOpenIds = typeof openIds === "function" ? openIds() : openIds;
        if (liveOpenIds.has(draft.id) || openedDuringSweep.has(draft.id)) {
          if (draft.windowId !== windowId) entry.update({ ...draft, windowId });
        } else if (
          draft.windowId === windowId &&
          !elsewhere.has(draft.epicId) &&
          !keepClosedDraftCustody(draft)
        ) {
          entry.delete();
          removed.push(draft.id);
          droppedSeeds.push({ epicId: draft.epicId, chatId: draft.chatId });
        }
        entry.continue();
      };
      return promisifyRequest(store.transaction);
    });
    for (const id of removed) publish(userId, id, undefined, lifetime);
    if (
      lifetime === custodyAccountLifetime &&
      currentComposerAccountId() === userId
    ) {
      for (const address of droppedSeeds) dropEmptyOpeningSeed(address);
    }
  } finally {
    activeSweeps.delete(openedDuringSweep);
  }
}

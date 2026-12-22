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
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import type { ThreadFork } from "@/lib/bots-in-tasks/start-thread";
import type { LocalDraftFile } from "@/lib/composer/file-attachment-upload";
import type { AnnotationImageAtom } from "@/lib/composer/annotation-image-atoms";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";
import type { LandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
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

/** The folders a new bot starts in, and the branch or worktree of each. */
export interface ChatDraftFolders {
  readonly workspace: LandingDraftWorkspaceSnapshot;
  readonly intent: WorktreeIntent | null;
}

interface DraftTarget {
  userId: string;
  epicId: string;
  /** The computer the chat is created on. A bot's can change until its Send. */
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

export interface ChatDraft extends DraftTarget, DraftBody {
  windowId: string;
  /**
   * The folders the person chose for a new bot, by computer: a path names a
   * folder on one computer only. A computer with none here starts in the task's
   * folders there. `undefined` in a draft saved by an earlier build.
   */
  foldersByHost: Readonly<Record<string, ChatDraftFolders>> | undefined;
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
  } | null;
  destination: string | null;
  transfer: ChatDraftAddress | null;
  issue: { message: string; retryable: boolean; code?: string } | null;
}

// Only the opaque tile address is in the canvas. This store has no draft
// mirror, publication, account-switch migration, or host persistence adapter.
let database: import("idb-keyval").UseStore | undefined;
function storage() {
  database ??= createStore("traycer-chat-drafts", "drafts");
  return database;
}
export const useChatDrafts = create<ReadonlyMap<string, ChatDraft>>(
  () => new Map(),
);
const activeSweeps = new Set<Set<string>>();

function publish(id: string, draft: ChatDraft | undefined): void {
  useChatDrafts.setState((state) => {
    const next = new Map(state);
    if (draft === undefined) next.delete(id);
    else next.set(id, draft);
    return next;
  }, true);
}

export async function createChatDraft(
  target: DraftTarget,
  quote: JsonContent | null,
): Promise<ChatDraft> {
  const draft: ChatDraft = {
    ...target,
    windowId: getDesktopEpicOwnershipBridge()?.windowId ?? browserTabId(),
    foldersByHost: {},
    id: `chat-draft:${uuid()}`,
    chatId: uuid(),
    messageId: uuid(),
    clientActionId: uuid(),
    content: {
      type: "doc",
      content:
        quote === null
          ? [{ type: "paragraph" }]
          : [quote, { type: "paragraph" }],
    },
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
  for (const sweep of activeSweeps) sweep.add(draft.id);
  await set([draft.userId, draft.id], draft, storage());
  publish(draft.id, draft);
  return draft;
}

export async function readChatDraft(
  userId: string,
  id: string,
): Promise<ChatDraft | undefined> {
  const draft = await get<ChatDraft>([userId, id], storage());
  publish(id, draft);
  return draft;
}

/** Compare and write inside one transaction, including between windows. */
export async function changeChatDraft(
  address: Pick<ChatDraft, "userId" | "id">,
  change: (current: ChatDraft) => ChatDraft | null,
): Promise<ChatDraft | undefined> {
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
  publish(address.id, result);
  return result;
}

export async function editChatDraft(
  draft: ChatDraft,
  patch: Partial<DraftBody>,
): Promise<void> {
  await changeChatDraft(draft, (current) => ({
    ...current,
    ...patch,
    issue:
      current.destination !== null && current.issue === null
        ? {
            code: "unsent",
            message: "Message sent. Your later edit is unsent.",
            retryable: false,
          }
        : current.issue,
    revision: current.revision + 1,
  }));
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

/** Only a new bot chooses its computer, and only until its first Send. */
export async function moveChatDraftToHost(
  draft: ChatDraft,
  hostId: string,
): Promise<void> {
  await changeChatDraft(draft, (current) =>
    current.thread !== null ||
    current.submission !== null ||
    current.hostId === hostId
      ? current
      : { ...current, hostId, revision: current.revision + 1 },
  );
}

/** The submission carries its own copy, so this is no edit of the message. */
export async function saveChatDraftFolders(
  draft: ChatDraft,
  hostId: string,
  folders: ChatDraftFolders,
): Promise<void> {
  await changeChatDraft(draft, (current) =>
    current.submission !== null
      ? current
      : {
          ...current,
          foldersByHost: { ...current.foldersByHost, [hostId]: folders },
        },
  );
}

export async function closeChatDraft(
  userId: string,
  id: string,
): Promise<void> {
  const remaining = await changeChatDraft({ userId, id }, (current) =>
    keepClosedDraft(current) ? current : null,
  );
  if (remaining === undefined) {
    for (const sweep of activeSweeps) sweep.delete(id);
  }
}

/** A lost answer, retry or an edit waiting for its destination still owns its bytes. */
export function keepClosedDraft(draft: ChatDraft): boolean {
  if (draft.transfer) return true;
  if (draft.destination !== null) return draft.issue?.code === "unsent";
  return draft.submission !== null && draft.issue?.retryable !== false;
}

/** Reconcile only the account and window whose layout just finished loading.
 * A task transferred to a sibling window can still carry this window's id. */
export async function sweepClosedChatDrafts(
  userId: string,
  openIds: ReadonlySet<string> | (() => ReadonlySet<string>),
): Promise<void> {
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
    const removed: string[] = [];
    await storage()("readwrite", (store) => {
      const cursor = store.openCursor(
        IDBKeyRange.bound([userId], [userId, []]),
      );
      cursor.onsuccess = () => {
        const entry = cursor.result;
        if (!entry) return;
        const draft = entry.value as ChatDraft;
        const liveOpenIds = typeof openIds === "function" ? openIds() : openIds;
        if (liveOpenIds.has(draft.id) || openedDuringSweep.has(draft.id)) {
          if (draft.windowId !== windowId) entry.update({ ...draft, windowId });
        } else if (
          draft.windowId === windowId &&
          !elsewhere.has(draft.epicId) &&
          !keepClosedDraft(draft)
        ) {
          entry.delete();
          removed.push(draft.id);
        }
        entry.continue();
      };
      return promisifyRequest(store.transaction);
    });
    for (const id of removed) publish(id, undefined);
  } finally {
    activeSweeps.delete(openedDuringSweep);
  }
}

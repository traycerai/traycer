import { createStore, get, promisifyRequest, set } from "idb-keyval";
import { v4 as uuid } from "uuid";
import { z } from "zod";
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
import type { AccountContext } from "@traycer/protocol/common/schemas";
import { accountForTraycerProfileId } from "@traycer/protocol/host/traycer-account-profile";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import {
  laterTextAfterRemoval,
  openedText,
  sentBoxText,
} from "@/lib/bots-in-tasks/sent-draft-box";
import { contentHasInput } from "@/lib/composer/composer-content";
import type { ThreadStartMessage } from "@traycer/protocol/host/epic/thread-starts";
import type { ThreadFork } from "@/lib/bots-in-tasks/start-thread";
import type { LocalDraftFile } from "@/lib/composer/file-attachment-upload";
import type { AnnotationImageAtom } from "@/lib/composer/annotation-image-atoms";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";
import type { LandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
import { browserTabId } from "@/lib/browser-tab-identity";
import { appLogger, describeLogError } from "@/lib/logger";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { isWebApp } from "@/lib/mobile-app";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";
import {
  readOpenWindowRows,
  readOtherWindowRows,
  tileInWindowRows,
  tileOpenInOtherWindowRows,
} from "@/stores/epics/canvas/canvas-browser-storage";
import { boundAccountPreferences } from "@/lib/persist/preference-storage";
import { closedTabChatDraftIds } from "@/lib/tab-recovery/history";
import {
  epicsOpenInOtherWindows,
  getDesktopEpicOwnershipBridge,
} from "@/lib/windows/desktop-epic-ownership";
import { markDraftOnSandbox } from "@/stores/host/in-use-sandboxes";
import { useSeededWorkspaceSnapshotStore } from "@/stores/worktree/seeded-workspace-snapshot-store";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";
import type { SentRun } from "@/stores/composer/model-stand-in-store";

interface DraftBody {
  content: JsonContent;
  /**
   * What was typed after Send, for the box of the chat the draft creates, and
   * back under the message if the send fails.
   */
  later?: JsonContent | null;
  selection: DraftSelection | null;
  browserAnnotations: BrowserAnnotationRecord[];
  crops: AnnotationImageAtom[];
  files: LocalDraftFile[];
  settings: ChatRunSettings | null;
  /**
   * Whether the person picked the account the draft is on. Absent for one
   * shown by default, and in a draft saved by an earlier build.
   */
  accountPicked?: boolean;
  workspace: LandingDraftWorkspaceSnapshot | null;
  overrides: ChatRunSettingsOverrideValues;
  overrideMask: ChatSettingsOverrideMask;
}

/**
 * Who chose a new bot's computer. With `rule` it follows `newBotHost`; a
 * `hold` keeps that rule's answer once the draft has something in it; a
 * `person`'s pick never moves by itself.
 */
export type DraftHostChooser = "rule" | "hold" | "person";

interface DraftTarget {
  userId: string;
  epicId: string;
  /**
   * The computer the chat is created on. A fork's is fixed; any other can
   * change until Send. `POOL_HOST_ID` in a new bot's draft that no computer
   * can take.
   */
  hostId: string;
  /** Absent for a thread, and in a draft saved by an earlier build: it stays. */
  hostChosenBy?: DraftHostChooser;
  thread: CreateChatThread | null;
  fork: ThreadFork | null;
  /**
   * The title a thread from a bot message is created with: the name that
   * message gives it. `null` for a bot or a fresh thread, which their host
   * names by their first message.
   */
  anchorTitle: string | null;
  /**
   * The text of the message a thread is from, for a thread moved to a computer
   * that cannot read it. `undefined` in a draft saved by an earlier build.
   */
  anchorText: string | null | undefined;
  /**
   * The message the thread is started on, shown over its box. `undefined` in
   * a draft saved by an earlier build.
   */
  startMessage: ThreadStartMessage | null | undefined;
}

export interface ChatDraft extends DraftTarget, DraftBody {
  /**
   * The computer a thread's bot was on when the draft first left it, for when
   * the bot's row does not say. `undefined` until then.
   */
  botHostId: string | undefined;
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
    /** The box as it was sent. `undefined` in a draft an earlier build sent. */
    typed?: JsonContent;
    files: LocalDraftFile[];
    /** What the person last picked, once the message arrives. */
    pick?: ChatRunSettings | null;
    /** `undefined` until the thread's settings are read, and in earlier builds. */
    run?: SentRun;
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

// A frozen request can survive several definite refusals. Only carry that
// proof to its next attempt in this window. A missing reply breaks the chain.
const refusedAttempts = new Map<string, string>();

export function knownUnsentDraft(draft: ChatDraft): boolean {
  return (
    draft.submission === null || refusedAttempts.get(draft.id) === draft.token
  );
}

export function noteDraftRefusal(draft: ChatDraft): void {
  if (
    draft.token &&
    useChatDrafts.getState().get(draft.id)?.token === draft.token
  )
    refusedAttempts.set(draft.id, draft.token);
}

function publish(id: string, draft: ChatDraft | undefined): void {
  if (!draft || draft.token !== refusedAttempts.get(id))
    refusedAttempts.delete(id);
  if (
    draft === undefined ||
    boundAccountPreferences()?.accountId === draft.userId
  )
    markDraftOnSandbox(id, draft === undefined ? null : keptHostId(draft));
  useChatDrafts.setState((state) => {
    const next = new Map(state);
    if (draft === undefined) next.delete(id);
    else next.set(id, draft);
    return next;
  }, true);
}

/** The host an unsent draft keeps, `null` while it follows or once it is sent. */
function keptHostId(draft: ChatDraft): string | null {
  return draft.destination !== null || draft.hostChosenBy === "rule"
    ? null
    : draft.hostId;
}

function freshIds(): Pick<
  ChatDraft,
  "id" | "chatId" | "messageId" | "clientActionId"
> {
  return {
    id: `chat-draft:${uuid()}`,
    chatId: uuid(),
    messageId: uuid(),
    clientActionId: uuid(),
  };
}

const NEVER_SENT = {
  attempt: 0,
  token: null,
  submission: null,
  destination: null,
  transfer: null,
  issue: null,
} as const;

type DraftOpening = DraftTarget & { selection?: DraftSelection | null };

/** `start` is a begun paragraph to go on from, or `null` for an empty box. */
export function createChatDraft(
  target: DraftOpening,
  start: JsonContent | null,
): Promise<ChatDraft> {
  return createWrittenChatDraft(target, {
    type: "doc",
    content: [start ?? { type: "paragraph" }],
  });
}

/** A draft whose message is written already. */
export async function createWrittenChatDraft(
  target: DraftOpening,
  content: JsonContent,
): Promise<ChatDraft> {
  const draft: ChatDraft = {
    ...target,
    botHostId: undefined,
    windowId: getDesktopEpicOwnershipBridge()?.windowId ?? browserTabId(),
    ...freshIds(),
    content,
    selection: target.selection ?? null,
    browserAnnotations: [],
    crops: [],
    files: [],
    settings: null,
    workspace: null,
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
    ...NEVER_SENT,
  };
  await set([draft.userId, draft.id], draft, storage());
  publish(draft.id, draft);
  return draft;
}

export async function readChatDraft(
  userId: string,
  id: string,
): Promise<ChatDraft | undefined> {
  changedChannel();
  const draft = await get<ChatDraft>([userId, id], storage());
  publish(id, draft);
  return draft;
}

/** Another browser tab that shows the same box shows these, or its chat. */
function changedForOtherTabs(current: ChatDraft, next: ChatDraft): boolean {
  return (
    (current.destination === null && next.destination !== null) ||
    current.content !== next.content ||
    current.browserAnnotations !== next.browserAnnotations ||
    current.crops !== next.crops ||
    current.files !== next.files
  );
}

/**
 * Compare and write inside one transaction, including between windows. `change`
 * can save another draft in it too.
 */
export async function changeChatDraft(
  address: Pick<ChatDraft, "userId" | "id">,
  change:
    | ((
        current: ChatDraft,
        save: (other: ChatDraft) => void,
      ) => ChatDraft | null)
    | {
        /** Null removes the draft. Undefined leaves the window's copy alone. */
        includingMissing: (
          current: ChatDraft | undefined,
        ) => ChatDraft | null | undefined;
      },
): Promise<ChatDraft | undefined> {
  const key = [address.userId, address.id];
  const told = { now: false };
  const other = { saved: false };
  const result = await storage()("readwrite", async (store) => {
    const current = await promisifyRequest<ChatDraft | undefined>(
      store.get(key),
    );
    let next: ChatDraft | null | undefined;
    if (typeof change === "function") {
      if (current === undefined) return null;
      next = change(current, (draft) => {
        store.put(draft, [draft.userId, draft.id]);
        other.saved = true;
      });
    } else {
      next = change.includingMissing(current);
      if (next === undefined || (current === undefined && next === null))
        return next;
    }
    if (next === current) {
      if (other.saved) await promisifyRequest(store.transaction);
      return current;
    }
    told.now =
      current !== undefined &&
      next !== null &&
      changedForOtherTabs(current, next);
    if (next === null) store.delete(key);
    else store.put(next, key);
    await promisifyRequest(store.transaction);
    return next;
  });
  if (result !== undefined) publish(address.id, result ?? undefined);
  if (told.now)
    changedChannel()?.postMessage({ userId: address.userId, id: address.id });
  return result ?? undefined;
}

const changedMessageSchema = z.object({ userId: z.string(), id: z.string() });
let changes: BroadcastChannel | undefined;

/**
 * Where the website's tabs say that they saved or sent a box: nothing else
 * tells another tab that shows the same one. `null` in every other shell.
 */
function changedChannel(): BroadcastChannel | null {
  if (!isWebApp()) return null;
  if (changes === undefined) {
    changes = new BroadcastChannel(persistKey(STORE_KEYS.chatDraftSentChannel));
    changes.addEventListener("message", (event: MessageEvent<unknown>) => {
      const message = changedMessageSchema.safeParse(event.data);
      if (!message.success) return;
      const { userId, id } = message.data;
      if (useChatDrafts.getState().get(id)?.userId !== userId) return;
      readChatDraft(userId, id).catch((error: unknown) => {
        appLogger.warn("[chat-draft] a changed box was not read again", {
          error: describeLogError(error),
        });
      });
    });
  }
  return changes;
}

/**
 * Saves an edit of the box and answers the draft that holds it. `seen` is the
 * text it was made on. On the website another tab can have saved a later one:
 * that one stays, and the edit starts a draft of its own, which the caller goes
 * on in. Until a tab shows it, the task opens it (`reopenReleasedDrafts`).
 */
export async function editChatDraft(
  draft: Pick<ChatDraft, "userId" | "id">,
  { seen, ...patch }: Partial<DraftBody> & { readonly seen?: JsonContent },
): Promise<ChatDraft | undefined> {
  const split: { draft: ChatDraft | null } = { draft: null };
  const saved = await changeChatDraft(draft, (current, save) => {
    const text = openedText(current);
    if (
      !isWebApp() ||
      seen === undefined ||
      current.destination !== null ||
      jsonValuesEqual(text, seen) ||
      jsonValuesEqual(text, patch.content)
    )
      return editedDraft(current, patch);
    split.draft = editedDraft(
      { ...current, ...NEVER_SENT, ...freshIds(), windowId: RELEASED },
      patch,
    );
    save(split.draft);
    return current;
  });
  if (split.draft === null) return saved;
  publish(split.draft.id, split.draft);
  return split.draft;
}

/**
 * Deletes every saved draft of this browser. A tab that still shows one finds
 * it gone, and what it has yet to save has no row to go to.
 */
export async function clearChatDrafts(): Promise<void> {
  const cleared = await storage()("readwrite", async (store) => {
    const drafts = await promisifyRequest<ChatDraft[]>(store.getAll());
    store.clear();
    await promisifyRequest(store.transaction);
    return drafts;
  });
  for (const { userId, id } of cleared) {
    publish(id, undefined);
    changedChannel()?.postMessage({ userId, id });
  }
}

export function editedDraft(
  current: ChatDraft,
  patch: Partial<DraftBody>,
): ChatDraft {
  return {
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
  };
}

export async function recordDraftPick(
  draft: ChatDraft,
  pick: Partial<ChatRunSettings>,
  settings: ChatRunSettings,
  accountPicked: boolean,
): Promise<void> {
  await changeChatDraft(draft, (current) => {
    if (current.submission !== null || current.destination !== null) {
      return current;
    }
    // A refusal that let the draft be changed was of the account it had.
    if (!current.thread) {
      return {
        ...current,
        revision: current.revision + 1,
        settings,
        accountPicked,
        issue: null,
      };
    }
    const overrideMask = { ...current.overrideMask };
    for (const key of CHAT_SETTINGS_OVERRIDE_MASK_KEYS) {
      if (pick[key] !== undefined) overrideMask[key] = true;
    }
    return {
      ...current,
      revision: current.revision + 1,
      // What the toolbar shows again when the bot has no settings to give.
      settings,
      accountPicked,
      overrideMask,
      overrides: { ...current.overrides, ...pick },
      issue: null,
    };
  });
}

/** Whether the person picked who pays for the draft's Traycer chat. */
export function picksTraycerPayer(draft: ChatDraft): boolean {
  const { profileId } =
    draft.thread === null
      ? (draft.settings ?? { profileId: null })
      : draft.overrides;
  return (
    draft.accountPicked === true &&
    typeof profileId === "string" &&
    accountForTraycerProfileId(profileId) !== null
  );
}

/** The Traycer account named in a message that already went out, which pays for it however often it is sent again. */
export function sentTraycerPayer(draft: ChatDraft): AccountContext | null {
  const profileId = draft.submission?.request.settings?.profileId ?? null;
  return profileId === null ? null : accountForTraycerProfileId(profileId);
}

/**
 * A sign-in is one computer's, so a pick of one is not kept across a move. Who
 * pays for a Traycer chat is the same on each, so that pick is.
 */
function withoutSignInPick(
  draft: ChatDraft,
): Pick<ChatDraft, "settings" | "overrides" | "overrideMask"> {
  const overrides = { ...draft.overrides };
  delete overrides.profileBinding;
  if (picksTraycerPayer(draft))
    return {
      settings: draft.settings,
      overrides,
      overrideMask: draft.overrideMask,
    };
  const settings =
    draft.thread === null || draft.settings === null
      ? draft.settings
      : { ...draft.settings, profileId: null };
  // Another provider's thread cannot take the bot's account in its place.
  if (draft.overrideMask.harnessId)
    return {
      settings,
      overrides: { ...overrides, profileId: null },
      overrideMask: { ...draft.overrideMask, profileId: true },
    };
  delete overrides.profileId;
  return {
    settings,
    overrides,
    overrideMask: { ...draft.overrideMask, profileId: false },
  };
}

/**
 * Whether the draft's computer and folders are the person's to choose. A fork
 * stays with its source, and a thread saved without the text of the message it
 * is from stays on the one computer that can read it.
 */
export function choosesPlace(
  draft: Pick<ChatDraft, "thread" | "fork" | "anchorText">,
): boolean {
  if (draft.fork !== null) return false;
  return (
    draft.anchorText !== undefined ||
    (draft.thread?.anchorMessageId ?? null) === null
  );
}

/** Only a person's choice changes a host that a person chose. */
export async function setChatDraftHost(
  draft: Pick<ChatDraft, "userId" | "id">,
  hostId: string,
  chosenBy: DraftHostChooser,
): Promise<ChatDraft | undefined> {
  return changeChatDraft(draft, (current) => {
    const chosenByPerson = (current.hostChosenBy ?? "person") === "person";
    if (
      !choosesPlace(current) ||
      current.submission !== null ||
      current.destination !== null ||
      (chosenByPerson && chosenBy !== "person")
    ) {
      return current;
    }
    if (current.hostId === hostId)
      return current.hostChosenBy === chosenBy
        ? current
        : { ...current, hostChosenBy: chosenBy };
    return {
      ...current,
      ...withoutSignInPick(current),
      hostChosenBy: chosenBy,
      botHostId:
        current.thread === null
          ? undefined
          : (current.botHostId ?? current.hostId),
      hostId,
      workspace: null,
      revision: current.revision + 1,
    };
  });
}

/** Saves what was typed after Send, as `read` gives it when the write is made. */
export async function saveChatDraftLater(
  draft: Pick<ChatDraft, "userId" | "id">,
  read: () => JsonContent | null,
): Promise<void> {
  await changeChatDraft(draft, {
    includingMissing(current) {
      if (current === undefined) {
        // Another window can remove the delivered draft before this window sees the chat.
        const delivered = useChatDrafts.getState().get(draft.id);
        if (delivered?.userId !== draft.userId || !awaitsHandOver(delivered))
          return null;
        const later = laterTextAfterRemoval(delivered, read());
        // Keep the editor mounted until the chat arrives, even with nothing to save.
        return later === null ? undefined : { ...delivered, later };
      }
      const later = read();
      return (current.later ?? null) === later
        ? current
        : { ...current, later };
    },
  });
}

/** Names the chat a Send is about to create, before anything is sent for it. */
export async function setChatDraftChatId(
  draft: Pick<ChatDraft, "userId" | "id">,
  chatId: string,
): Promise<ChatDraft | undefined> {
  return changeChatDraft(draft, (current) =>
    current.submission !== null || current.chatId === chatId
      ? current
      : { ...current, chatId },
  );
}

export async function setChatDraftWorkspace(
  draft: Pick<ChatDraft, "userId" | "id">,
  hostId: string,
  workspace: LandingDraftWorkspaceSnapshot | null,
): Promise<ChatDraft | undefined> {
  return changeChatDraft(draft, (current) => {
    if (
      !choosesPlace(current) ||
      current.submission !== null ||
      current.destination !== null ||
      current.hostId !== hostId
    ) {
      return current;
    }
    return {
      ...current,
      workspace,
      revision: current.revision + 1,
    };
  });
}

/**
 * Returns the draft when it is kept. On the website a new browser tab starts
 * as a copy, so another one can show the same box: its text goes only when
 * the last of them closes it.
 */
export async function closeChatDraft(
  userId: string,
  id: string,
): Promise<ChatDraft | undefined> {
  const shownElsewhere =
    isWebApp() &&
    (await tileOpenInOtherWindowRows(userId, browserTabId(), id)) !== false;
  const deleted: { draft: ChatDraft | null } = { draft: null };
  const remaining = await changeChatDraft({ userId, id }, (current) => {
    if (shownElsewhere || keepClosedDraft(current)) return current;
    deleted.draft = current;
    return null;
  });
  if (remaining === undefined && deleted.draft !== null)
    clearDraftWorkspaceStaging(deleted.draft);
  return remaining;
}

function clearDraftWorkspaceStaging(draft: ChatDraft): void {
  if (draft.fork !== null) return;
  const key = {
    surface: "owner" as const,
    hostId: draft.hostId,
    epicId: draft.epicId,
    ownerKind: "chat" as const,
    ownerId: draft.id,
  };
  useWorktreeIntentStagingStore.getState().clearForAllHosts(key);
  useSeededWorkspaceSnapshotStore.getState().clear(key);
}

/** Whether anything is typed or attached. */
export function draftHasInput(
  draft: Pick<ChatDraft, "content" | "files" | "crops" | "browserAnnotations">,
): boolean {
  return (
    draft.files.length > 0 ||
    draft.crops.length > 0 ||
    draft.browserAnnotations.length > 0 ||
    contentHasInput(draft.content)
  );
}

/**
 * Whether a new bot's draft holds anything: typed, attached, or a model or
 * folder chosen. `content` is its box, which can be ahead of the saved draft.
 */
export function chatDraftOccupied(
  draft: ChatDraft,
  content: JsonContent,
): boolean {
  return (
    draft.settings !== null ||
    draft.workspace !== null ||
    draftHasInput({ ...draft, content })
  );
}

/** A lost answer, retry or an edit waiting for its destination still owns its bytes. */
export function keepClosedDraft(draft: ChatDraft): boolean {
  // A press whose send is not in the draft yet has only its box.
  if (draft.transfer || sentBoxText(draft.id) !== null) return true;
  if (draft.destination !== null)
    return draft.issue?.code === "unsent" || (draft.later ?? null) !== null;
  return draft.submission !== null && draft.issue?.retryable !== false;
}

/** Whether the chat the draft created has its message, and is owed at most what was typed since. */
export function awaitsHandOver(draft: ChatDraft): boolean {
  return draft.destination === draft.chatId && draft.issue === null;
}

/**
 * Visits the account's saved drafts in one transaction, until `visit` answers
 * false.
 */
async function visitDrafts(
  userId: string,
  visit: (draft: ChatDraft, entry: IDBCursorWithValue) => boolean,
): Promise<void> {
  await storage()("readwrite", (store) => {
    const cursor = store.openCursor(IDBKeyRange.bound([userId], [userId, []]));
    cursor.onsuccess = () => {
      const entry = cursor.result;
      if (entry && visit(entry.value as ChatDraft, entry)) entry.continue();
    };
    return promisifyRequest(store.transaction);
  });
}

/** The `windowId` of a draft that no window has. */
const RELEASED = "";

/**
 * Makes the account's unsent text no window's own. A website sign-out deletes
 * every record of what its windows had open, and a browser tab keeps its id
 * through the sign-in page: without this, its next sweep would take each of
 * its drafts for one that was closed. The task opens it again
 * (`reopenReleasedDrafts`). A sent draft that owes nothing goes.
 */
export function releaseChatDrafts(userId: string): Promise<void> {
  return visitDrafts(userId, (draft, entry) => {
    if (draft.destination === null || keepClosedDraft(draft))
      entry.update({ ...draft, windowId: RELEASED });
    else entry.delete();
    return true;
  });
}

/** The released drafts of one task, with those a running sweep releases. */
export async function readReleasedChatDrafts(
  userId: string,
  epicId: string,
): Promise<ReadonlyArray<ChatDraft>> {
  await sweeping;
  const released: ChatDraft[] = [];
  await visitDrafts(userId, (draft) => {
    if (draft.windowId === RELEASED && draft.epicId === epicId)
      released.push(draft);
    return true;
  });
  return released;
}

/**
 * Makes a released draft this browser tab's, once the tab's saved layout shows
 * it. Before that a reload would find it owned and shown nowhere, and delete it;
 * a released one opens again.
 */
export async function adoptReleasedChatDraft(draft: ChatDraft): Promise<void> {
  const shownIn = readOpenWindowRows();
  if (!(await tileInWindowRows(draft.userId, browserTabId(), draft.id))) return;
  // A sign-out released it meanwhile and removes that layout.
  if (readOpenWindowRows() !== shownIn) return;
  await changeChatDraft(draft, (current) => ({
    ...current,
    windowId: browserTabId(),
  }));
}

/** Whether the draft holds text or attachments that no chat has. */
function holdsUnsentInput(draft: ChatDraft): boolean {
  return (
    draft.destination === null &&
    (draftHasInput(draft) || (draft.later ?? null) !== null)
  );
}

let sweeping: Promise<unknown> = Promise.resolve();

/**
 * Removes the account's drafts whose tabs this window no longer has, and
 * returns the kept ones whose later text their chats are still owed. A task
 * transferred to a sibling window can still carry this window's id, and a
 * closed tab can be reopened: neither is gone. `openIds` answers `null` once
 * the layout read is no longer the account's, keeping every draft not judged
 * yet. Removes nothing when other windows or closed tabs cannot be told.
 *
 * On the website a saved layout, or none, is no proof that a person closed a
 * draft: layouts are saved apart from drafts, and a sign-out deletes them. So a
 * draft with unsent input is never removed here. One that no window shows is
 * released, and closing it once its task has opened it again deletes it.
 */
export function sweepClosedChatDrafts(
  userId: string,
  openIds: ReadonlySet<string> | (() => ReadonlySet<string> | null),
): Promise<ReadonlyArray<ChatDraft>> {
  const sweep = sweepDrafts(userId, openIds);
  sweeping = sweep.catch(() => undefined);
  return sweep;
}

async function sweepDrafts(
  userId: string,
  openIds: ReadonlySet<string> | (() => ReadonlySet<string> | null),
): Promise<ReadonlyArray<ChatDraft>> {
  const web = isWebApp();
  const windowId = getDesktopEpicOwnershipBridge()?.windowId ?? browserTabId();
  const readOpenIds = (): ReadonlySet<string> | null =>
    typeof openIds === "function" ? openIds() : openIds;
  // An open draft is this window's whatever main answers below, so that no
  // other window takes it for one of its own closed ones.
  const closed = new Set<string>();
  await visitDrafts(userId, (draft, entry) => {
    const open = readOpenIds();
    if (open === null) return false;
    if (!open.has(draft.id)) {
      // Another window's is judged below, once the windows there are are read.
      if (
        draft.windowId === windowId ||
        (web && draft.windowId !== RELEASED && holdsUnsentInput(draft))
      )
        closed.add(draft.id);
    } else if (draft.windowId !== windowId) {
      entry.update({ ...draft, windowId });
    }
    return true;
  });
  if (closed.size === 0) return [];
  const others = web ? await readOtherWindowRows(userId, windowId) : null;
  const elsewhere = web
    ? (others?.epicIds ?? null)
    : await epicsOpenInOtherWindows();
  // Read in one step with this window's closed tabs: a tab that comes back or
  // goes later is in one of the two.
  const openThen = readOpenIds();
  if (elsewhere === null || openThen === null) return [];
  const reopenable = await closedTabChatDraftIds(userId);
  const removed: ChatDraft[] = [];
  const owed: ChatDraft[] = [];
  // Another window or a tab can take a draft back until the moment it goes, so
  // who has it is asked again in the transaction that deletes it.
  await visitDrafts(userId, (draft, entry) => {
    const open = readOpenIds();
    if (open === null) return false;
    if (
      !closed.has(draft.id) ||
      open.has(draft.id) ||
      openThen.has(draft.id) ||
      reopenable.has(draft.id)
    )
      return true;
    if (others !== null && holdsUnsentInput(draft)) {
      if (
        draft.windowId !== RELEASED &&
        !others.windowIds.has(draft.windowId) &&
        !others.showTile(draft.id)
      )
        entry.update({ ...draft, windowId: RELEASED });
      return true;
    }
    if (draft.windowId !== windowId || elsewhere.has(draft.epicId)) return true;
    if (!keepClosedDraft(draft)) {
      entry.delete();
      removed.push(draft);
    } else if (awaitsHandOver(draft)) {
      owed.push(draft);
    }
    return true;
  });
  for (const draft of removed) {
    publish(draft.id, undefined);
    clearDraftWorkspaceStaging(draft);
  }
  return owed;
}

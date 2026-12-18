/**
 * The rig, the draft targets and the senders the first Send's suites
 * (`first-send-*.test.ts`) share. It mocks nothing, and each suite registers
 * `startFirstSendTest` itself.
 */
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  CreateChatRequestV18,
  CreateChatResponseV18,
} from "@traycer/protocol/host/epic/unary-schemas";
import { deriveWorkspaceMode } from "@/lib/worktree/workspace-mode";
import type { ChatDraft } from "@/stores/task-bots/chat-draft-store";

export const USER = "user-first-send";
export const EPIC = "task-first-send";
export const HOST = "host-first-send";
export const BOT = "bot-first-send";

export const SETTINGS: ChatRunSettings = {
  harnessId: "claude",
  model: "claude-sonnet",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
  ultracode: false,
};

export function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

export type Dispatch = (
  request: CreateChatRequestV18,
) => Promise<CreateChatResponseV18>;

export interface Rig {
  readonly store: typeof import("@/stores/task-bots/chat-draft-store");
  readonly send: typeof import("@/lib/bots-in-tasks/first-send");
  readonly olderComputer: typeof import("@/lib/bots-in-tasks/older-computer");
  readonly auth: typeof import("@/stores/auth/auth-store");
  readonly composer: typeof import("@/stores/composer/composer-draft-store");
  readonly messenger: typeof import("@traycer-clients/shared/host-transport/host-messenger");
}

/** A fresh module graph over a fresh fake IndexedDB, signed in as the draft's owner. */
export async function rig(): Promise<Rig> {
  globalThis.indexedDB = new IDBFactory();
  return restart();
}

/** A fresh module graph over the same fake IndexedDB, as an app restart gives. */
export async function restart(): Promise<Rig> {
  vi.resetModules();
  const loaded: Rig = {
    store: await import("@/stores/task-bots/chat-draft-store"),
    send: await import("@/lib/bots-in-tasks/first-send"),
    olderComputer: await import("@/lib/bots-in-tasks/older-computer"),
    auth: await import("@/stores/auth/auth-store"),
    composer: await import("@/stores/composer/composer-draft-store"),
    messenger:
      await import("@traycer-clients/shared/host-transport/host-messenger"),
  };
  loaded.auth.useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER, userName: USER, email: `${USER}@test.dev` },
      { userId: USER, username: USER },
      [],
    );
  return loaded;
}

export const BOT_TARGET = {
  userId: USER,
  epicId: EPIC,
  hostId: HOST,
  thread: null,
  fork: null,
} as const;
export const THREAD_TARGET = {
  ...BOT_TARGET,
  thread: { botChatId: BOT, anchorMessageId: null, anchorAt: null },
} as const;

/** The synced composer row that holds a draft's text, images and files. */
export function bodyAddress(draft: ChatDraft) {
  return { epicId: draft.epicId, chatId: draft.chatId };
}

/** The tile's edit: the person types `text` into the draft's synced composer row. */
export function editBody(rig: Rig, draft: ChatDraft, text: string): void {
  rig.composer.useComposerDraftStore
    .getState()
    .replaceDraft(bodyAddress(draft), doc(text), null);
}

/** The text the draft's composer row holds now. */
export function bodyText(rig: Rig, draft: ChatDraft): JsonContent {
  return rig.composer.readComposerDraftSnapshot(bodyAddress(draft)).content;
}

/** A tab opened on `target`, as the tile leaves it: custody plus its synced row's opening. */
export async function opened(
  rig: Rig,
  target: Parameters<typeof rig.store.createChatDraft>[0],
): Promise<ChatDraft> {
  const created = await rig.store.createChatDraft(target);
  await rig.store.handOverChatDraftBody(created);
  return created;
}

/** A setting pick the toolbar recorded on the device's custody record. */
export async function pick(
  rig: Rig,
  draft: ChatDraft,
  change: Pick<ChatDraft, "overrides" | "overrideMask">,
): Promise<void> {
  await rig.store.changeChatDraft(draft, (current) => ({
    ...current,
    ...change,
    revision: current.revision + 1,
  }));
}

/** The draft after typing `text`, as the tile that edits it holds it. */
export async function typed(
  rig: Rig,
  target: typeof BOT_TARGET | typeof THREAD_TARGET,
  text: string,
): Promise<ChatDraft> {
  const created = await opened(rig, target);
  editBody(rig, created, text);
  const read = await rig.store.readChatDraft(USER, created.id);
  if (read === undefined) throw new Error("the draft was not stored");
  return read;
}

export async function stored(rig: Rig, draft: ChatDraft): Promise<ChatDraft> {
  const read = await rig.store.readChatDraft(USER, draft.id);
  if (read === undefined) throw new Error("the draft is gone");
  return read;
}

export const created =
  (draft: ChatDraft): Dispatch =>
  () =>
    Promise.resolve({ chatId: draft.chatId, resolution: "created" });

/** A bot draft is sent with the toolbar's settings and the task's folders; a thread draft with neither. */
export function sendOf(rig: Rig, draft: ChatDraft, dispatch: Dispatch) {
  const bot = draft.thread === null;
  return rig.send.sendChatDraft(draft, {
    settings: bot ? SETTINGS : null,
    workspaceMode: bot ? deriveWorkspaceMode(1, null) : null,
    // The tile sends what its composer row holds.
    content: bodyText(rig, draft),
    dispatch,
  });
}

/** A send the test answers when it chooses; `started` settles once the request has left. */
export function held() {
  const started = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<CreateChatResponseV18>();
  const dispatch = vi.fn<Dispatch>(() => {
    started.resolve();
    return answer.promise;
  });
  return { dispatch, started: started.promise, answer: answer.resolve };
}

/** Built from the rig's own module graph, which `first-send` tests `instanceof` against. */
export function rpcError(
  r: Rig,
  code:
    | "RPC_ERROR"
    | "UNAUTHORIZED"
    | "E_CLOUD_UNREACHABLE"
    | "E_CLOUD_REQUEST_REFUSED"
    | "E_IDEMPOTENCY_CACHE_SATURATED"
    | "E_WRITE_NOT_STARTED"
    | "TASK_UPDATING"
    | "CHAT_STORE_FEATURE_UNAVAILABLE"
    | "THREAD_WORKSPACE_PENDING"
    | "ANCHOR_NOT_FOUND"
    | "THREAD_BOT_INVALID"
    | "NATIVE_THREADS_UNAVAILABLE",
): Error {
  return new r.messenger.HostRpcError({
    code,
    message: `The host said ${code}. Run traycer host restart.`,
    requestId: "r",
    method: "epic.createChat",
    fatalDetails: null,
  });
}

/** What every first Send case starts from: no stored drafts, and no spy left from the last. */
export function startFirstSendTest(): void {
  localStorage.clear();
  vi.restoreAllMocks();
}

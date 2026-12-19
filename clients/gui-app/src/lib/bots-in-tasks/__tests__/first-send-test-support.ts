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
  const loaded = await reloaded();
  signIn(loaded);
  return loaded;
}

/** As `restart`, before anyone signs in: a test can seed the new session first. */
export async function reloaded(): Promise<Rig> {
  vi.resetModules();
  return currentGraph();
}

/** The modules of the graph now loaded, which a desktop window's launch may have set up. */
export async function currentGraph(): Promise<Rig> {
  return {
    store: await import("@/stores/task-bots/chat-draft-store"),
    send: await import("@/lib/bots-in-tasks/first-send"),
    olderComputer: await import("@/lib/bots-in-tasks/older-computer"),
    auth: await import("@/stores/auth/auth-store"),
    composer: await import("@/stores/composer/composer-draft-store"),
    messenger:
      await import("@traycer-clients/shared/host-transport/host-messenger"),
  };
}

/** The draft's owner signs in, as the app does at launch and on return. */
export function signIn(rig: Rig): void {
  signInAs(rig, USER);
}

/** Another account signs in on this device. */
export function signInAs(rig: Rig, userId: string): void {
  rig.auth.useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@test.dev` },
      { userId, username: userId },
      [],
    );
}

export const BOT_TARGET = {
  userId: USER,
  epicId: EPIC,
  hostId: HOST,
  thread: null,
  fork: null,
  anchorTitle: null,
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

/** Settles once the store publishes the draft in a state `ready` accepts. */
export function publication(
  rig: Rig,
  draft: ChatDraft,
  ready: (published: ChatDraft) => boolean,
): Promise<void> {
  return new Promise((resolve) => {
    const unsubscribe = rig.store.useChatDrafts.subscribe((drafts) => {
      const published = drafts.get(draft.id);
      if (published === undefined || !ready(published)) return;
      unsubscribe();
      resolve();
    });
  });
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
  target: Parameters<typeof rig.store.createChatDraft>[0],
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

/** A local file whose hash is the real digest of its bytes. */
export async function file(
  name: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<ChatDraft["files"][number]> {
  const { sha256Hex } = await import("@/lib/composer/landing-image-store");
  return {
    hash: await sha256Hex(bytes),
    fileName: name,
    mediaType: "text/plain",
    file: new File([bytes], name, { type: "text/plain" }),
  };
}

export function withAttachment(
  text: string,
  ...files: ChatDraft["files"]
): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text },
          ...files.map((attached) => ({
            type: "fileAttachment",
            attrs: {
              id: `node-${attached.fileName}`,
              hash: attached.hash,
              fileName: attached.fileName,
              mediaType: attached.mediaType,
              size: attached.file.size,
              uploadState: null,
            },
          })),
        ],
      },
    ],
  };
}

/** The task's rows for the bot and for `chatId`, a thread of it, as `owner`'s. */
export async function chatRowArrives(
  chatId: string,
  owner: string,
): Promise<void> {
  // The harness may install its own fake IndexedDB when it loads.
  const database = globalThis.indexedDB;
  const { newEmptyEpicSession } =
    await import("@/stores/epics/open-epic/test-support/empty-epic-session");
  const { chatRow } = await import("./start-thread-harness");
  globalThis.indexedDB = database;
  const epic = newEmptyEpicSession(EPIC, HOST).handle;
  const state = epic.store.getState();
  state.applyChatRecords(
    [
      chatRow(BOT, {}, HOST),
      chatRow(
        chatId,
        { chatKind: "thread", threadOf: BOT, parentChatId: BOT },
        HOST,
      ),
    ].map((row) => ({
      ...row,
      ownerUserId: owner,
      origin: owner === USER ? ("own" as const) : ("foreign" as const),
    })),
    state.peekChatIngestSeq(),
  );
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

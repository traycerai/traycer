import type { DraftInventoryRow } from "@/lib/drafts/draft-inventory";
/**
 * Two devices of one account and the one computer they share, for the suites
 * that follow an unsent New bot or New thread from one device to another.
 *
 * Each device is its own module graph over its own fake IndexedDB, so its
 * stores, mirror session and first Send are the app's real ones. Only the
 * computer is fake: it keeps draft rows the way the host store does (an opening
 * is fixed by a row's first write), pushes every change to every subscriber,
 * and keeps the first Send per chat id with a digest of what was sent.
 */
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { DraftDocument, DraftWrite } from "@traycer/protocol/host";
import type {
  CreateChatRequestV18,
  CreateChatResponseV18,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { StreamFrameEnvelope } from "@traycer-clients/shared/host-transport/i-stream-session";
import { deriveWorkspaceMode } from "@/lib/worktree/workspace-mode";
import type { ChatDraft } from "@/stores/task-bots/chat-draft-store";

export const USER = "user-two-devices";
export const HOST = "host-two-devices";
export const EPIC = "task-two-devices";
export const BOT = "bot-two-devices";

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

type FrameListener = (frame: StreamFrameEnvelope) => void;

/** Why the computer refuses a request, as a device decides how to answer it. */
export interface ComputerFault {
  /** The next `epic.createChat` is created, then answered with a lost connection. */
  loseNextCreateAnswer: boolean;
}

/** The computer the devices share. */
export class FakeComputer {
  readonly rows = new Map<string, DraftDocument>();
  readonly tombstones = new Map<string, number>();
  readonly upserts: DraftWrite[] = [];
  /** Draft blobs by digest, as base64. */
  readonly blobs = new Map<string, string>();
  /** Every `drafts.*` method a device asked, in order, with its outcome. */
  readonly requests: string[] = [];
  readonly created: CreateChatRequestV18[] = [];
  readonly createAttempts: CreateChatRequestV18[] = [];
  readonly fault: ComputerFault = { loseNextCreateAnswer: false };
  /** The newest `drafts.upsert` minor this computer serves. */
  upsertMinor = 1;
  private storeSeq = 0;
  private readonly listeners = new Set<FrameListener>();
  private readonly firstSends = new Map<string, string>();

  /** A device's stream subscription. */
  subscribe(listener: FrameListener): void {
    this.listeners.add(listener);
  }

  list() {
    return {
      drafts: [...this.rows.values()],
      tombstones: [...this.tombstones].map(([draftId, revision]) => ({
        draftId,
        revision,
      })),
      snapshotSeq: this.storeSeq,
      scopeId: null,
    };
  }

  upsert(write: DraftWrite): DraftDocument {
    this.upserts.push(write);
    const existing = this.rows.get(write.draftId);
    const opening =
      write.kind === "chat-composer"
        ? ((existing?.kind === "chat-composer" ? existing.opening : null) ??
          write.opening)
        : null;
    if (
      write.kind === "chat-composer" &&
      existing?.kind === "chat-composer" &&
      existing.opening !== null &&
      write.opening !== null &&
      JSON.stringify(existing.opening) !== JSON.stringify(write.opening)
    ) {
      throw new Error("the opening is fixed by the row's first write");
    }
    const revision =
      (existing?.revision ?? this.tombstones.get(write.draftId) ?? 0) + 1;
    const common = {
      ...write,
      revision,
      ownerHostId: HOST,
      origin: "own" as const,
      adoption: { state: "adopted" as const, hostId: HOST },
      publication: {
        status: "unpublished" as const,
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
    };
    const document: DraftDocument =
      write.kind === "chat-composer"
        ? ({ ...common, kind: "chat-composer", opening } as DraftDocument)
        : common;
    this.rows.set(write.draftId, document);
    this.tombstones.delete(write.draftId);
    this.storeSeq += 1;
    this.push({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: this.storeSeq,
      draftId: write.draftId,
      revision,
      draft: document,
    });
    return document;
  }

  delete(draftId: string): boolean {
    const existing = this.rows.get(draftId);
    if (existing === undefined) return false;
    this.rows.delete(draftId);
    this.tombstones.set(draftId, existing.revision + 1);
    this.storeSeq += 1;
    this.push({
      kind: "delete",
      hasBinaryPayload: false,
      storeSeq: this.storeSeq,
      draftId,
      revision: existing.revision + 1,
    });
    return true;
  }

  /** The first Send per chat id: the same digest replays, another is a mismatch. */
  createChat(request: CreateChatRequestV18): CreateChatResponseV18 {
    this.createAttempts.push(request);
    const digest = JSON.stringify([
      request.initialMessage?.content,
      request.settings,
      request.overrideMask,
      request.thread,
      request.forkSource,
      request.parentId,
    ]);
    const prior = this.firstSends.get(request.chatId);
    if (prior === undefined) {
      this.firstSends.set(request.chatId, digest);
      this.created.push(request);
      return { chatId: request.chatId, resolution: "created" };
    }
    if (prior === digest) {
      return { chatId: request.chatId, resolution: "created" };
    }
    return {
      chatId: request.chatId,
      refusal: {
        kind: "mismatch",
        message: "That message was already sent.",
        remedy: "Open the thread it went to.",
        destination: { epicId: request.epicId, chatId: request.chatId },
      },
    };
  }

  private push(frame: StreamFrameEnvelope): void {
    for (const listener of this.listeners) listener(frame);
  }
}

type DeviceModules = {
  readonly store: typeof import("@/stores/task-bots/chat-draft-store");
  readonly send: typeof import("@/lib/bots-in-tasks/first-send");
  readonly auth: typeof import("@/stores/auth/auth-store");
  readonly composer: typeof import("@/stores/composer/composer-draft-store");
  readonly coordinator: typeof import("@/lib/drafts/draft-mirror-coordinator");
  readonly inventory: typeof import("@/lib/drafts/draft-inventory");
  readonly actions: typeof import("@/lib/drafts/draft-inventory-actions");
  readonly canvas: typeof import("@/stores/epics/canvas/store");
  readonly images: typeof import("@/lib/composer/landing-image-store");
  readonly blobTransport: typeof import("@/lib/drafts/draft-blob-transport");
  readonly messenger: typeof import("@traycer-clients/shared/host-transport/host-messenger");
};

/** One device: the app's modules over its own storage, mirrored to the computer. */
export interface Device extends DeviceModules {
  readonly computer: FakeComputer;
  /** The tab a "+" press opens, with its opening seeded in the synced row. */
  readonly press: (target: PressTarget) => Promise<ChatDraft>;
  /** The storage this device runs over, which a reload keeps. */
  readonly storage: IDBFactory;
  /** What the tile does on mount: seed the opening, hand the body over, bind the computer. */
  readonly mount: (draft: ChatDraft) => Promise<void>;
  /** The person types `text` into the tab's synced row. */
  readonly type: (draft: ChatDraft, text: string) => void;
  /** What the tab's synced row holds now. */
  readonly body: (draft: ChatDraft) => JsonContent;
  /** The tile's Send. */
  readonly sendNow: (draft: ChatDraft) => Promise<void>;
  /** The person signs in as someone else, whose computer is `target`. */
  readonly switchAccount: (userId: string, target: FakeComputer) => void;
  /** Holds the computer's pushes back from this device, as a slow link does. */
  readonly pauseFrames: () => void;
  /** Delivers what was held back. */
  readonly resumeFrames: () => void;
  /** Holds this device's next sends at the computer's door until released. */
  readonly holdSends: () => () => void;
  /** Waits until this device has frozen a send for `draft`. */
  readonly sendFrozen: (draft: ChatDraft) => Promise<void>;
  /** Waits until the mirror has written everything this device owes the computer. */
  readonly settle: () => Promise<void>;
  /** The chat drafts the Drafts list shows on this device. */
  readonly listed: () => readonly DraftInventoryRow[];
  readonly custody: (draft: ChatDraft) => Promise<ChatDraft | undefined>;
  /** This device's requester to the computer, for the blob reads a tile makes. */
  readonly client: Parameters<
    DeviceModules["blobTransport"]["readDraftBlobsIntoLocalStore"]
  >[1];
}

/** Waits until `ready` holds, over real microtasks and timers the mirror uses. */
export async function until(ready: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (ready()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("the condition never held");
}

/** What a "+" press opens: a bot, or a thread of the bot, anchored or forked. */
export interface PressTarget {
  readonly thread: ChatDraft["thread"];
  readonly fork: ChatDraft["fork"];
}

export const NEW_BOT: PressTarget = { thread: null, fork: null };

export function device(computer: FakeComputer): Promise<Device> {
  return build(computer, new IDBFactory(), "fresh");
}

/** The same device after the app reloaded: its storage kept, its modules new. */
export function reloaded(previous: Device): Promise<Device> {
  return build(previous.computer, previous.storage, "kept");
}

async function build(
  computer: FakeComputer,
  storage: IDBFactory,
  local: "fresh" | "kept",
): Promise<Device> {
  globalThis.indexedDB = storage;
  if (local === "fresh") localStorage.clear();
  vi.resetModules();
  const modules: DeviceModules = {
    store: await import("@/stores/task-bots/chat-draft-store"),
    send: await import("@/lib/bots-in-tasks/first-send"),
    auth: await import("@/stores/auth/auth-store"),
    composer: await import("@/stores/composer/composer-draft-store"),
    coordinator: await import("@/lib/drafts/draft-mirror-coordinator"),
    inventory: await import("@/lib/drafts/draft-inventory"),
    actions: await import("@/lib/drafts/draft-inventory-actions"),
    canvas: await import("@/stores/epics/canvas/store"),
    images: await import("@/lib/composer/landing-image-store"),
    blobTransport: await import("@/lib/drafts/draft-blob-transport"),
    messenger:
      await import("@traycer-clients/shared/host-transport/host-messenger"),
  };
  // Pin this device's storage before another device replaces the global.
  await modules.store.readChatDraft(USER, "chat-draft:prime");
  modules.auth.useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER, userName: USER, email: `${USER}@test.dev` },
      { userId: USER, username: USER },
      [],
    );
  const { HostMethodVersionUnsatisfiedError } = modules.messenger;
  let current = computer;
  const requestAsVersion = (
    method: string,
    params: unknown,
    options: {
      readonly requiredHostMethodVersion?: {
        readonly method: string;
        readonly version: { readonly major: number; readonly minor: number };
      } | null;
    },
  ): Promise<unknown> => {
    current.requests.push(method);
    try {
      if (method === "drafts.list") return Promise.resolve(current.list());
      if (method === "drafts.upsert") {
        const required = options.requiredHostMethodVersion;
        if (
          required !== undefined &&
          required !== null &&
          required.version.minor > current.upsertMinor
        ) {
          return Promise.reject(
            new HostMethodVersionUnsatisfiedError({
              requirement: required,
              negotiated: { major: 2, minor: current.upsertMinor },
              requestId: "request",
              method,
              hostId: HOST,
            }),
          );
        }
        const { draft } = params as { draft: DraftWrite };
        return Promise.resolve({ draft: current.upsert(draft) });
      }
      if (method === "drafts.readBlob") {
        const { sha256 } = params as { sha256: string };
        const bytesBase64 = current.blobs.get(sha256);
        return Promise.resolve(
          bytesBase64 === undefined
            ? { ok: false, reason: "missing" }
            : { ok: true, bytesBase64 },
        );
      }
      if (method === "drafts.putBlob") {
        const { sha256, bytesBase64 } = params as {
          sha256: string;
          bytesBase64: string;
        };
        current.blobs.set(sha256, bytesBase64);
        return Promise.resolve({ ok: true });
      }
      if (method === "drafts.delete") {
        const { draftId } = params as { draftId: string };
        return Promise.resolve({ deleted: current.delete(draftId) });
      }
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
    return Promise.reject(new Error(`unexpected ${method}`));
  };
  const requester = {
    request: requestAsVersion,
    requestAsVersion,
    requestWithOptions: requestAsVersion,
  };
  const frameHandlers: Array<
    (frame: StreamFrameEnvelope, buffer: null) => void
  > = [];
  let paused = false;
  const buffered: StreamFrameEnvelope[] = [];
  const follow = (target: FakeComputer): void => {
    target.subscribe((frame) => {
      if (paused) {
        buffered.push(frame);
        return;
      }
      for (const handler of frameHandlers) handler(frame, null);
    });
  };
  follow(computer);
  const connect = (): void => {
    modules.coordinator.acquireDraftMirrorSession({
      hostId: HOST,
      client: requester as never,
      streamClient: {
        subscribeAtVersion: () => ({
          sendClientFrame: () => undefined,
          onServerFrame: (
            handler: (frame: StreamFrameEnvelope, buffer: null) => void,
          ) => {
            frameHandlers.push(handler);
          },
          onStatusChange: () => undefined,
          hasSentOpenRequest: () => false,
          requestReconnect: () => undefined,
          close: () => undefined,
          getNegotiatedSchemaVersion: () => ({ major: 1, minor: 2 }),
        }),
      } as never,
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });
  };
  connect();
  let gate: Promise<void> = Promise.resolve();
  const addressOf = (draft: ChatDraft) => ({
    epicId: draft.epicId,
    chatId: draft.chatId,
  });
  return {
    ...modules,
    computer,
    storage,
    client: requester as never,
    press: async (target) => {
      const created = await modules.store.createChatDraft({
        userId: USER,
        epicId: EPIC,
        hostId: HOST,
        thread: target.thread,
        fork: target.fork,
      });
      await modules.store.handOverChatDraftBody(created);
      modules.coordinator.bindComposerDraftHost(addressOf(created), HOST);
      return created;
    },
    mount: async (draft) => {
      await modules.store.handOverChatDraftBody(draft);
      modules.coordinator.bindComposerDraftHost(addressOf(draft), HOST);
    },
    type: (draft, text) => {
      modules.composer.useComposerDraftStore
        .getState()
        .setSnapshot(addressOf(draft), doc(text), null);
    },
    body: (draft) =>
      modules.composer.readComposerDraftSnapshot(addressOf(draft)).content,
    sendNow: async (draft) => {
      const current =
        (await modules.store.readChatDraft(USER, draft.id)) ?? draft;
      const bot = current.thread === null;
      await modules.send.sendChatDraft(current, {
        settings: bot ? SETTINGS : null,
        workspaceMode: bot ? deriveWorkspaceMode(1, null) : null,
        content: modules.composer.readComposerDraftSnapshot(addressOf(current))
          .content,
        dispatch: async (request) => {
          await gate;
          const response = computer.createChat(request);
          if (computer.fault.loseNextCreateAnswer) {
            computer.fault.loseNextCreateAnswer = false;
            throw new modules.messenger.HostRpcError({
              code: "RPC_ERROR",
              message: "The connection was lost.",
              requestId: "request",
              method: "epic.createChat",
              fatalDetails: null,
            });
          }
          return response;
        },
      });
    },
    switchAccount: (userId, target) => {
      modules.auth.useAuthStore
        .getState()
        .setSignedIn(
          { userId, userName: userId, email: `${userId}@test.dev` },
          { userId, username: userId },
          [],
        );
      current = target;
      follow(target);
      connect();
    },
    pauseFrames: () => {
      paused = true;
    },
    resumeFrames: () => {
      paused = false;
      for (const frame of buffered.splice(0)) {
        for (const handler of frameHandlers) handler(frame, null);
      }
    },
    holdSends: () => {
      const held = Promise.withResolvers<void>();
      gate = held.promise;
      return () => {
        gate = Promise.resolve();
        held.resolve();
      };
    },
    sendFrozen: (draft) =>
      until(() => {
        const frozen = modules.store.useChatDrafts.getState().get(draft.id);
        return frozen !== undefined && frozen.submission !== null;
      }),
    settle: async () => {
      await until(
        () =>
          modules.coordinator.collectDraftMirrorDirtyWrites(HOST).length === 0,
      );
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    },
    listed: () =>
      modules.inventory.listDraftInventory({
        scope: { surface: "landing", activeDraftId: null },
        filter: "all",
        landing: [],
        composer: modules.composer.useComposerDraftStore.getState().drafts,
        newChat: {},
        openChatDraftKeys: new Set(),
        liveSessionHostIds: new Set(
          modules.coordinator.hasDraftMirrorSession(HOST) ? [HOST] : [],
        ),
        poolDrafts: undefined,
        poolScopeId: undefined,
        poolServes: undefined,
      }),
    custody: (draft) => modules.store.readChatDraft(USER, draft.id),
  };
}

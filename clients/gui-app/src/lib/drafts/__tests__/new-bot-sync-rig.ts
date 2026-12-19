import type { DraftInventoryRow } from "@/lib/drafts/draft-inventory";
/**
 * Two devices of one account and the one computer they share, for the suites
 * that follow an unsent New bot or New thread from one device to another.
 *
 * Each device is its own module graph over its own IndexedDB and Local Storage, so its
 * stores, mirror session and first Send are the app's real ones. Only the
 * computer is fake: it keeps draft rows the way the host store does (an opening
 * is fixed by a row's first write), pushes every change to every subscriber,
 * and keeps the first Send per chat id with a digest of what was sent.
 */
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { AsyncLocalStorage } from "node:async_hooks";
import { vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { DraftDocument, DraftWrite } from "@traycer/protocol/host";
import type {
  DraftsPutBlobResponseV12,
  DraftsReadBlobResponseV11,
} from "@traycer/protocol/host/drafts/schemas";
import type {
  CreateChatRequestV18,
  CreateChatResponseV18,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { StreamFrameEnvelope } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { VersionedHostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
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
  /** The next `drafts.upsert` is refused with an RPC error and stores nothing. */
  failNextUpsert: boolean;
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
  /** Every pre-send version-floor refusal recorded against this computer. */
  readonly refusals: string[] = [];
  readonly created: CreateChatRequestV18[] = [];
  readonly createAttempts: CreateChatRequestV18[] = [];
  readonly fault: ComputerFault = {
    loseNextCreateAnswer: false,
    failNextUpsert: false,
  };
  /** The newest `drafts.upsert` minor this computer serves. */
  upsertMinor = 1;
  private storeSeq = 0;
  private readonly listeners = new Set<FrameListener>();
  private readonly refusalWaiters = new Set<() => void>();
  private readonly firstSends = new Map<string, string>();

  /** A device's stream subscription. */
  subscribe(listener: FrameListener): void {
    this.listeners.add(listener);
  }

  recordRefusal(method: string): void {
    this.refusals.push(method);
    signalChange();
    queueMicrotask(() => {
      for (const waiter of this.refusalWaiters) waiter();
    });
  }

  waitForRefusals(count: number): Promise<void> {
    if (this.refusals.length >= count) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const check = (): void => {
        if (this.refusals.length < count) return;
        this.refusalWaiters.delete(check);
        resolve();
      };
      this.refusalWaiters.add(check);
    });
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
    const metadata = {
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
        ? { ...write, ...metadata, opening }
        : { ...write, ...metadata };
    this.rows.set(write.draftId, document);
    this.tombstones.delete(write.draftId);
    this.storeSeq += 1;
    signalChange();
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
    signalChange();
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
    signalChange();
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
  readonly localStorage: Storage;
  /** What the tile does on mount: seed the opening, hand the body over, bind the computer. */
  readonly mount: (draft: ChatDraft) => Promise<void>;
  /** Unmounts the tile for `draft`: invokes `bindComposerDraftHost`'s cleanup and closes custody. */
  readonly unmount: (draft: ChatDraft) => Promise<void>;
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
  /** Holds this device's next `drafts.upsert` RPCs at the computer's door until released. */
  readonly holdUpserts: () => {
    readonly started: Promise<void>;
    readonly release: () => void;
  };
  /** Holds this device's next sends at the computer's door until released. */
  readonly holdSends: () => () => void;
  /** Waits until this device has frozen a send for `draft`. */
  readonly sendFrozen: (draft: ChatDraft) => Promise<void>;
  /** Waits until the mirror has written everything this device owes the computer. */
  readonly settle: () => Promise<void>;
  /** The currently signed-in account on this device. */
  readonly userId: () => string;
  /** The chat drafts the Drafts list shows on this device. */
  readonly listed: () => readonly DraftInventoryRow[];
  readonly custody: (draft: ChatDraft) => Promise<ChatDraft | undefined>;
  readonly client: VersionedHostRequester<HostRpcRegistry>;
}

const waiters = new Set<() => void>();
let notifying = false;

/**
 * Tells every `until` that something a predicate can read has changed: the
 * computer's rows or requests, a device's stores, a request's end, a stream
 * opening. Delivered after the change's own synchronous work has finished.
 */
export function signalChange(): void {
  if (notifying) return;
  notifying = true;
  queueMicrotask(() => {
    notifying = false;
    for (const waiter of [...waiters]) waiter();
  });
}

/** Waits until `ready` holds, re-checking it on each change the rig reports. */
export function until(ready: () => boolean): Promise<void> {
  if (ready()) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const check = (): void => {
      if (!ready()) return;
      waiters.delete(check);
      resolve();
    };
    waiters.add(check);
  });
}

interface CommitHold {
  readonly arrived: () => void;
  readonly released: Promise<void>;
}

let commitHold: CommitHold | null = null;
const dispatchTransactionEvent: unknown = Reflect.get(
  IDBTransaction.prototype,
  "dispatchEvent",
);
if (typeof dispatchTransactionEvent !== "function") {
  throw new Error("IDBTransaction has no dispatchEvent");
}
IDBTransaction.prototype.dispatchEvent = function (event: Event): boolean {
  const hold = commitHold;
  if (
    hold !== null &&
    event.type === "complete" &&
    this.mode === "readwrite" &&
    this.db.name === "traycer-chat-drafts"
  ) {
    commitHold = null;
    hold.arrived();
    void hold.released.then(() => {
      Reflect.apply(dispatchTransactionEvent, this, [event]);
    });
    return true;
  }
  return Reflect.apply(dispatchTransactionEvent, this, [event]) !== false;
};

/**
 * Holds the completion of the next write to any device's draft custody. The
 * write is committed to storage; its writer is told nothing until `release`.
 */
export function holdNextCustodyCommit(): {
  readonly arrived: Promise<void>;
  readonly release: () => void;
} {
  const arrived = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  commitHold = { arrived: arrived.resolve, released: released.promise };
  return { arrived: arrived.promise, release: released.resolve };
}

/** What a "+" press opens: a bot, or a thread of the bot, anchored or forked. */
export interface PressTarget {
  readonly thread: ChatDraft["thread"];
  readonly fork: ChatDraft["fork"];
  readonly anchorTitle?: ChatDraft["anchorTitle"];
}

export const NEW_BOT: PressTarget = { thread: null, fork: null };

const deviceStorage = new AsyncLocalStorage<Storage>();
const originalLocalStorage = window.localStorage;
Object.defineProperty(window, "localStorage", {
  configurable: true,
  get: () => deviceStorage.getStore() ?? originalLocalStorage,
});

function localStorageForDevice(): Storage {
  const entries = new Map<string, string>();
  return {
    get length() {
      return entries.size;
    },
    clear: () => entries.clear(),
    getItem: (key: string) => entries.get(key) ?? null,
    key: (index: number) => Array.from(entries.keys())[index] ?? null,
    removeItem: (key: string) => {
      entries.delete(key);
    },
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
  };
}

export function device(computer: FakeComputer): Promise<Device> {
  return launchDevice(
    computer,
    new IDBFactory(),
    localStorageForDevice(),
    USER,
  );
}

/** The same device after the app reloaded: its storage kept, its modules new. */
export function reloaded(previous: Device): Promise<Device> {
  return launchDevice(
    previous.computer,
    previous.storage,
    previous.localStorage,
    previous.userId(),
  );
}

function launchDevice(
  computer: FakeComputer,
  storage: IDBFactory,
  local: Storage,
  userId: string,
): Promise<Device> {
  return deviceStorage.run(local, async () => {
    const device = await build(computer, storage, local, userId);
    // Tests call a device from outside its async context. Device operations
    // and the continuations they schedule must read that device's record.
    return new Proxy(device, {
      get(target, key, receiver) {
        const value: unknown = Reflect.get(target, key, receiver);
        if (typeof value !== "function") return value;
        return (...args: unknown[]): unknown =>
          deviceStorage.run(local, (): unknown =>
            Reflect.apply(value, target, args),
          );
      },
    });
  });
}

async function build(
  computer: FakeComputer,
  storage: IDBFactory,
  local: Storage,
  initialUser: string,
): Promise<Device> {
  globalThis.indexedDB = storage;
  vi.resetModules();
  const [
    store,
    send,
    auth,
    composer,
    coordinator,
    inventory,
    actions,
    canvas,
    images,
    blobTransport,
    messengerModule,
    protocolHost,
    hostClientModule,
    mockMessengerModule,
    mockDirModule,
    requestContextModule,
    fakeStreamModule,
    capabilityModule,
    policyModule,
  ] = await Promise.all([
    import("@/stores/task-bots/chat-draft-store"),
    import("@/lib/bots-in-tasks/first-send"),
    import("@/stores/auth/auth-store"),
    import("@/stores/composer/composer-draft-store"),
    import("@/lib/drafts/draft-mirror-coordinator"),
    import("@/lib/drafts/draft-inventory"),
    import("@/lib/drafts/draft-inventory-actions"),
    import("@/stores/epics/canvas/store"),
    import("@/lib/composer/landing-image-store"),
    import("@/lib/drafts/draft-blob-transport"),
    import("@traycer-clients/shared/host-transport/host-messenger"),
    import("@traycer/protocol/host"),
    import("@traycer-clients/shared/host-client/host-client"),
    import("@traycer-clients/shared/host-client/mock/mock-host-messenger"),
    import("@traycer-clients/shared/host-client/mock/mock-host-directory"),
    import("@traycer-clients/shared/test-fixtures/request-context"),
    import("@traycer-clients/shared/host-transport/__testing__/fake-stream-client"),
    import("@/lib/drafts/draft-capability"),
    import("@/lib/host-rpc-policy/host-method-policy-table"),
  ]);
  const modules: DeviceModules = {
    store,
    send,
    auth,
    composer,
    coordinator,
    inventory,
    actions,
    canvas,
    images,
    blobTransport,
    messenger: messengerModule,
  };
  let activeUser = initialUser;
  // Pin this device's storage before another device replaces the global.
  await modules.store.readChatDraft(activeUser, "chat-draft:prime");
  modules.auth.useAuthStore.getState().setSignedIn(
    {
      userId: activeUser,
      userName: activeUser,
      email: `${activeUser}@test.dev`,
    },
    { userId: activeUser, username: activeUser },
    [],
  );
  // Both image stores open their database on first use; open them while this
  // device's storage is the global one.
  await modules.images.imageHashKeys();
  await modules.images.ensureMeasuredImageSizes();
  modules.composer.useComposerDraftStore.subscribe(signalChange);
  modules.store.useChatDrafts.subscribe(signalChange);
  modules.auth.useAuthStore.subscribe(signalChange);
  const { HostMethodVersionUnsatisfiedError } = modules.messenger;
  let current = computer;
  let inFlightRpcs = 0;
  let upsertGate: Promise<void> = Promise.resolve();
  let onUpsertAttempt: (() => void) | null = null;
  const messengers = new WeakMap<
    FakeComputer,
    InstanceType<
      typeof mockMessengerModule.MockHostMessenger<
        typeof protocolHost.hostRpcRegistry
      >
    >
  >();
  const messengerFor = (target: FakeComputer) => {
    const existing = messengers.get(target);
    if (existing !== undefined) return existing;
    const created = new mockMessengerModule.MockHostMessenger({
      registry: protocolHost.hostRpcRegistry,
      requestId: () => "request",
      handlers: {
        "drafts.readBlob": ({ sha256 }): DraftsReadBlobResponseV11 => {
          const bytesBase64 = target.blobs.get(sha256);
          return bytesBase64 === undefined
            ? { ok: false, reason: "missing" }
            : { ok: true, bytesBase64 };
        },
        "drafts.putBlob": ({
          sha256,
          bytesBase64,
        }): DraftsPutBlobResponseV12 => {
          target.blobs.set(sha256, bytesBase64);
          return { ok: true };
        },
      },
    });
    created.setHandlerAtVersion(
      "drafts.list",
      capabilityModule.DRAFT_LIST_OPTIONS.callerVersion,
      () => target.list(),
    );
    created.setHandlerAtVersion(
      "drafts.upsert",
      capabilityModule.RELEASED_DRAFT_UPSERT_OPTIONS.callerVersion,
      ({ draft }) => {
        if (target.fault.failNextUpsert) {
          target.fault.failNextUpsert = false;
          throw new Error("The computer refused the draft write.");
        }
        return { draft: target.upsert(draft) };
      },
    );
    created.setHandlerAtVersion(
      "drafts.delete",
      capabilityModule.RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS.callerVersion,
      ({ draftId }) => ({ deleted: target.delete(draftId) }),
    );
    created.setHandlerAtVersion(
      "drafts.retract",
      capabilityModule.RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS.callerVersion,
      ({ draftId }) => ({ retracted: target.delete(draftId) }),
    );
    messengers.set(target, created);
    return created;
  };
  const checkVersionFloor = (
    target: FakeComputer,
    method: string,
    required: {
      readonly method: string;
      readonly version: { readonly major: number; readonly minor: number };
    } | null,
  ): void => {
    if (
      method === "drafts.upsert" &&
      required !== null &&
      required.version.minor > target.upsertMinor
    ) {
      target.recordRefusal(method);
      throw new HostMethodVersionUnsatisfiedError({
        requirement: required,
        negotiated: { major: 2, minor: target.upsertMinor },
        requestId: "request",
        method,
        hostId: HOST,
      });
    }
  };
  const dispatchWithTarget = async <T>(
    method: string,
    requiredHostMethodVersion: {
      readonly method: string;
      readonly version: { readonly major: number; readonly minor: number };
    } | null,
    abortSignal: AbortSignal,
    send: (
      messenger: InstanceType<
        typeof mockMessengerModule.MockHostMessenger<
          typeof protocolHost.hostRpcRegistry
        >
      >,
    ) => Promise<T>,
  ): Promise<T> => {
    const target = current;
    inFlightRpcs += 1;
    target.requests.push(method);
    signalChange();
    try {
      checkVersionFloor(target, method, requiredHostMethodVersion);
      if (method === "drafts.upsert") {
        onUpsertAttempt?.();
        await upsertGate;
        if (abortSignal.aborted) {
          throw new modules.messenger.HostRequestAbortedError({
            message: "The draft request was aborted before dispatch.",
            requestId: "request",
            method,
            mayHaveDispatched: false,
          });
        }
      }
      return await send(messengerFor(target));
    } finally {
      inFlightRpcs -= 1;
      signalChange();
    }
  };
  const checkedMessenger: import("@traycer-clients/shared/host-transport/host-messenger").IHostMessenger<
    typeof protocolHost.hostRpcRegistry
  > = {
    request: (method, params, options) =>
      dispatchWithTarget(
        method,
        options.requiredHostMethodVersion,
        options.authority.abortSignal,
        (messenger) => messenger.request(method, params, options),
      ),
    requestWithResponseTimeout: (method, params, responseTimeoutMs, options) =>
      dispatchWithTarget(
        method,
        options.requiredHostMethodVersion,
        options.authority.abortSignal,
        (messenger) =>
          messenger.requestWithResponseTimeout(
            method,
            params,
            responseTimeoutMs,
            options,
          ),
      ),
  };
  const hostEntry = { ...mockDirModule.mockLocalHostEntry, hostId: HOST };
  const hostClient = new hostClientModule.HostClient({
    registry: protocolHost.hostRpcRegistry,
    messenger: checkedMessenger,
    schedulingPolicy: policyModule.hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === HOST ? hostEntry : null),
  });
  const applyRequestContext = (userId: string): void => {
    hostClient.setRequestContext(
      requestContextModule.createRequestContextFixture({
        identity: {
          userId,
          username: userId,
          providerHandle: null,
        },
        origin: "renderer",
      }),
    );
  };
  applyRequestContext(activeUser);
  const requester = hostClient.createRequester(hostEntry);
  class SignalingStreamClient extends fakeStreamModule.FakeStreamClient {
    override subscribe(method: string, params: unknown) {
      const session = super.subscribe(method, params);
      signalChange();
      return session;
    }
  }
  let streamClient = new SignalingStreamClient(true);
  let paused = false;
  const buffered: StreamFrameEnvelope[] = [];
  const followed = new Set<FakeComputer>();
  const deliverFrame = (frame: StreamFrameEnvelope): void => {
    deviceStorage.run(local, () => {
      for (const session of streamClient.sessions) {
        if (!session.closed) session.emit(frame, null);
      }
    });
  };
  const follow = (target: FakeComputer): void => {
    if (followed.has(target)) return;
    followed.add(target);
    target.subscribe((frame) => {
      if (target !== current) return;
      if (paused) {
        buffered.push(frame);
        return;
      }
      deliverFrame(frame);
    });
  };
  follow(computer);
  const connect = (): void => {
    streamClient = new SignalingStreamClient(true);
    modules.coordinator.acquireDraftMirrorSession({
      hostId: HOST,
      client: requester,
      streamClient,
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });
    signalChange();
  };
  connect();
  let gate: Promise<void> = Promise.resolve();
  const unbindByMountKey = new Map<string, () => void>();
  const mountKey = (userId: string, draftId: string): string =>
    `${userId}\0${draftId}`;
  const bindDraftHost = (userId: string, draft: ChatDraft): void => {
    const key = mountKey(userId, draft.id);
    unbindByMountKey.get(key)?.();
    const release = modules.coordinator.bindComposerDraftHost(
      addressOf(draft),
      HOST,
    );
    unbindByMountKey.set(key, release);
  };
  const addressOf = (draft: ChatDraft) => ({
    epicId: draft.epicId,
    chatId: draft.chatId,
  });
  return {
    ...modules,
    get computer() {
      return current;
    },
    storage,
    localStorage: local,
    client: requester,
    userId: () => activeUser,
    press: async (target) => {
      const created = await modules.store.createChatDraft({
        userId: activeUser,
        epicId: EPIC,
        hostId: HOST,
        thread: target.thread,
        fork: target.fork,
        anchorTitle: target.anchorTitle ?? null,
      });
      await modules.store.handOverChatDraftBody(created);
      bindDraftHost(activeUser, created);
      return created;
    },
    mount: async (draft) => {
      await modules.store.handOverChatDraftBody(draft);
      bindDraftHost(activeUser, draft);
    },
    unmount: async (draft) => {
      const key = mountKey(draft.userId, draft.id);
      const release = unbindByMountKey.get(key);
      if (!release) throw new Error("No mounted composer for this draft");
      unbindByMountKey.delete(key);
      release();
      await modules.store.closeChatDraft(draft.userId, draft.id);
    },
    type: (draft, text) => {
      modules.composer.useComposerDraftStore
        .getState()
        .setSnapshot(addressOf(draft), doc(text), null);
    },
    body: (draft) =>
      modules.composer.readComposerDraftSnapshot(addressOf(draft)).content,
    sendNow: async (draft) => {
      const live =
        (await modules.store.readChatDraft(activeUser, draft.id)) ?? draft;
      const bot = live.thread === null;
      await modules.send.sendChatDraft(live, {
        settings: bot ? SETTINGS : null,
        workspaceMode: bot ? deriveWorkspaceMode(1, null) : null,
        content: modules.composer.readComposerDraftSnapshot(addressOf(live))
          .content,
        dispatch: async (request) => {
          await gate;
          const response = current.createChat(request);
          if (current.fault.loseNextCreateAnswer) {
            current.fault.loseNextCreateAnswer = false;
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
      activeUser = userId;
      applyRequestContext(userId);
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
        deliverFrame(frame);
      }
    },
    holdUpserts: () => {
      const held = Promise.withResolvers<void>();
      const arrived = Promise.withResolvers<void>();
      upsertGate = held.promise;
      onUpsertAttempt = () => arrived.resolve();
      return {
        started: arrived.promise,
        release: () => {
          upsertGate = Promise.resolve();
          onUpsertAttempt = null;
          held.resolve();
        },
      };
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
      await until(() => streamClient.sessions.length > 0);
      await modules.coordinator.flushDraftMirrorSessions(null);
      await until(
        () =>
          inFlightRpcs === 0 &&
          modules.coordinator.collectDraftMirrorDirtyWrites(HOST).length ===
            0 &&
          modules.composer.pendingSubmittedDraftDeletesForHost(HOST).length ===
            0,
      );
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
    custody: (draft) => modules.store.readChatDraft(activeUser, draft.id),
  };
}

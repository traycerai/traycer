/// <reference types="node" />
import "fake-indexeddb/auto";
import { writeFileSync } from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { hostRpcRegistry, type DraftDocument } from "@traycer/protocol/host";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { QueryClient } from "@tanstack/react-query";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostStreamClientBinding } from "@/hooks/host/use-host-stream-client-for";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { UndeliveredSendsTestMain } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { nodeUndeliveredSendsFs } from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { nextHandoffTransition } from "@/lib/chats/next-handoff-transition";
import type { SelectionFleetMembership } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { SelectionEvidenceKernel } from "@traycer-clients/shared/host-selection/selection-evidence-kernel";
import {
  createIncrementingIncarnationIds,
  silentAuthorityLog,
} from "@traycer-clients/shared/host-selection/selection-authority-engine";
import {
  createInProcessSelectionAuthority,
  InMemoryAuthorityIdentitySource,
  InMemoryHostFleetSource,
  InMemoryPreferredHostStore,
  inertLocalHostOutageSignal,
  unavailableLocalHostEnsurePort,
} from "@traycer-clients/shared/host-selection/in-process-selection-authority";
import {
  createFakeAuthorityClock,
  fleetHost,
} from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { DRAFT_LIST_OPTIONS } from "@/lib/drafts/draft-capability";
import { fakeDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import type { HeldLandingSendClient } from "@/lib/epics/held-landing-sends";
import type { LandingSendStamp } from "@traycer-clients/shared/landing-send-operations";

const toasts = vi.hoisted(() => ({
  error: vi.fn(),
  info: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    error: toasts.error,
    info: toasts.info,
    warning: vi.fn(),
    success: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

import { landingDraftRetirementKey } from "@/lib/persist/legacy-landing-draft-retirements";

const ALICE = "user-alice";
const BOB = "user-bob";
const HOST = "host-2";
const SERVING_HOST = "host-serving-peer";
const DRAFT = "draft-1";
const DEADLINE_MS = 90_000;
const SETTLE_RETRY_MS = 5_000;

function deferred<Value>(): {
  readonly promise: Promise<Value>;
  readonly resolve: (value: Value) => void;
} {
  const state: { resolve: (value: Value) => void } = {
    resolve: () => undefined,
  };
  const promise = new Promise<Value>((resolve) => {
    state.resolve = resolve;
  });
  return {
    promise,
    resolve: (value) => state.resolve(value),
  };
}

/**
 * Web Locks across the test's windows, which share this one global as the
 * windows of one app share an origin: one holder per name, the rest queued
 * in order, a queued request dropped when its signal aborts.
 */
class SharedLocks {
  private readonly held = new Set<string>();
  private readonly queues = new Map<string, (() => void)[]>();

  request(
    name: string,
    optionsOrTask: { readonly signal?: AbortSignal } | (() => Promise<void>),
    maybeTask: (() => Promise<void>) | undefined,
  ): Promise<void> {
    const task =
      typeof optionsOrTask === "function" ? optionsOrTask : maybeTask;
    const signal =
      typeof optionsOrTask === "function" ? undefined : optionsOrTask.signal;
    if (task === undefined) return Promise.reject(new Error("no task"));
    return new Promise<void>((resolve, reject) => {
      const run = (): void => {
        this.held.add(name);
        void task()
          .then(resolve, reject)
          .finally(() => {
            this.held.delete(name);
            this.queues.get(name)?.shift()?.();
          });
      };
      if (!this.held.has(name)) {
        run();
        return;
      }
      const queue = this.queues.get(name) ?? [];
      this.queues.set(name, queue);
      queue.push(run);
      signal?.addEventListener(
        "abort",
        () => {
          const index = queue.indexOf(run);
          if (index < 0) return;
          queue.splice(index, 1);
          reject(new DOMException("aborted", "AbortError"));
        },
        { once: true },
      );
    });
  }
}

/** A window's own copy of the transport's error classes. */
type Messenger =
  typeof import("@traycer-clients/shared/host-transport/host-messenger");

interface MirrorHostModules {
  readonly messenger: Messenger;
  readonly client: typeof import("@traycer-clients/shared/host-client/host-client");
  readonly mock: typeof import("@traycer-clients/shared/host-client/mock/mock-host-messenger");
}

/** Holds the host's replies without changing its epic or draft rows. */
class FakeHost {
  hostId = HOST;

  reachable = true;
  deleteDialable = true;
  refuseLookups = false;
  lookupReplyMs = 0;
  /** While set, the host answers only once it settles. */
  beforeReply: Promise<void> | null = null;
  readonly epics = new Set<string>();
  readonly chats = new Map<
    string,
    readonly { chatId: string; ownerUserId: string; originHostId: string }[]
  >();
  /** The epics it was asked about, in order. */
  readonly asked: string[] = [];
  readonly lookupSignals: AbortSignal[] = [];
  readonly rows = new Map<string, DraftDocument>();
  readonly upsertAttempts = new Set<string>();
  beforeUpsert: Promise<void> | null = null;
  readonly deleteAttempts: string[] = [];
  readonly retractAttempts: string[] = [];
  onDeleteAttempt: ((draftId: string) => void) | null = null;
  onRetractFailure: (() => void) | null = null;
  listCalls = 0;
  deleteBlocked = false;
  retractBlocked = false;
  beforeDelete: Promise<void> | null = null;
  beforeRetract: Promise<void> | null = null;
  readonly deleteErrors = new Map<string, string>();

  mirrorClient(userId: string, modules: MirrorHostModules) {
    const messenger = new modules.mock.MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "landing-draft-mirror",
      handlers: {},
    });
    messenger.setHandlerAtVersion(
      "drafts.list",
      DRAFT_LIST_OPTIONS.callerVersion,
      () => {
        this.listCalls += 1;
        return {
          drafts: [...this.rows.values()],
          tombstones: [],
          snapshotSeq: 1,
        };
      },
    );
    messenger.setHandlerAtVersion(
      "drafts.upsert",
      { major: 2, minor: 0 },
      async ({ draft }) => {
        this.upsertAttempts.add(draft.draftId);
        await this.beforeUpsert;
        const row = adoptedOffer(draft.draftId, this.hostId);
        this.rows.set(draft.draftId, row);
        return { draft: row };
      },
    );
    messenger.setHandlerAtVersion(
      "drafts.delete",
      { major: 1, minor: 0 },
      async ({ draftId }) => {
        this.deleteAttempts.push(draftId);
        this.onDeleteAttempt?.(draftId);
        await this.beforeDelete;
        if (this.deleteBlocked) throw new Error("delete blocked");
        const message = this.deleteErrors.get(draftId);
        if (message !== undefined)
          throw new modules.messenger.HostRpcError({
            code: "RPC_ERROR",
            message,
            requestId: "landing-draft-mirror",
            method: "drafts.delete",
            fatalDetails: null,
          });
        return { deleted: this.rows.delete(draftId) };
      },
    );
    messenger.setHandlerAtVersion(
      "drafts.retract",
      { major: 1, minor: 0 },
      async ({ draftId }) => {
        this.retractAttempts.push(draftId);
        this.onDeleteAttempt?.(draftId);
        await this.beforeRetract;
        if (this.deleteBlocked || this.retractBlocked) {
          this.onRetractFailure?.();
          throw new Error("retract blocked");
        }
        return { retracted: this.rows.delete(draftId) };
      },
    );
    const entry = { ...mockLocalHostEntry, hostId: this.hostId };
    const root = new modules.client.HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(new QueryClient()),
      findHostById: (id) => (id === entry.hostId ? entry : null),
      messenger,
    });
    const setOwner = (owner: string | null) =>
      root.setRequestContext(
        owner === null
          ? null
          : createRequestContextFixture({
              identity: {
                userId: owner,
                username: owner,
                providerHandle: null,
              },
              origin: "renderer",
            }),
      );
    setOwner(userId);
    const requester = root.createRequester(entry);
    return {
      requester,
      setOwner,
      dispose: () => root.dispose(),
    };
  }

  client(messenger: Messenger): HeldLandingSendClient {
    const request = ((
      method: string,
      params: { taskIds: string[] } | { epicId: string },
    ) => {
      if (!this.reachable) {
        return Promise.reject(
          new messenger.RetryableTransportError({
            code: "RPC_ERROR",
            message: "connection refused",
            requestId: "dial",
            method,
            fatalDetails: null,
            replaySafetyFromKey: false,
          }),
        );
      }
      const reply = this.beforeReply ?? Promise.resolve();
      if ("epicId" in params) {
        this.asked.push(params.epicId);
        return reply.then(() => ({
          kind: "snapshot",
          chats: this.chats.get(params.epicId) ?? [],
        }));
      }
      this.asked.push(...params.taskIds);
      if (this.refuseLookups)
        return Promise.reject(
          new messenger.HostRpcError({
            code: "UNAUTHORIZED",
            message: "owner sign-in required",
            requestId: "startup",
            method,
            fatalDetails: null,
          }),
        );
      const delay = this.lookupReplyMs;
      const ready =
        delay > 0
          ? new Promise<void>((resolve) => setTimeout(resolve, delay))
          : reply;
      return ready.then(() => ({
        tasks: Object.fromEntries(
          params.taskIds.map((id) => [
            id,
            this.epics.has(id)
              ? { status: "found", task: {} }
              : { status: "confirmed-absent" },
          ]),
        ),
      }));
    }) as HostRequester<HostRpcRegistry>["request"];
    return {
      request,
      requestWithSignal: (method, params, signal) => {
        if (method === "epic.getTaskContexts" && signal !== undefined)
          this.lookupSignals.push(signal);
        return request(method, params);
      },
    };
  }
}

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

/** One renderer: its own module graph, reaching main through its preload. */
interface SendWindow {
  readonly id: string;
  readonly held: typeof import("@/lib/epics/held-landing-sends");
  readonly port: typeof import("@/lib/persist/landing-sends-port");
  readonly drafts: typeof import("@/stores/home/landing-draft-store");
  readonly auth: typeof import("@/stores/auth/auth-store");
  readonly mirror: typeof import("@/lib/drafts/draft-mirror-coordinator");
  readonly bindMirror: () => void;
  /** Starts this window's driver, as the app mounts it. */
  readonly drive: () => () => void;
  readonly driveWithRetractRoute: () => void;
  readonly driveWithRetractHosts: (
    otherHosts: ReadonlyArray<FakeHost>,
  ) => () => void;
  readonly driveWithoutMirror: () => () => void;
}

const stops: (() => void)[] = [];
const mains: LandingSendsTestMain[] = [];

interface HeldHostClient {
  readonly ready: boolean;
  readonly subscribe: (listener: () => void) => () => void;
  open(): void;
}

function heldHostClient(): HeldHostClient {
  const listeners = new Set<() => void>();
  let ready = false;
  return {
    get ready() {
      return ready;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    open() {
      ready = true;
      for (const listener of listeners) listener();
    },
  };
}

async function openWindow(
  main: LandingSendsTestMain,
  window: {
    readonly id: string;
    readonly userId: string | null | undefined;
    readonly host: FakeHost;
    readonly legacySends?: UndeliveredSendsTestMain;
    readonly hostClient?: HeldHostClient;
    readonly windowStartedAt?: number;
  },
): Promise<SendWindow> {
  vi.resetModules();
  const preload = main.openWindow(window.id);
  const port = await import("@/lib/persist/landing-sends-port");
  // The desktop entry installs the channel before the app's stores load.
  port.installDesktopLandingSends(preload.landingSends);
  if (window.legacySends !== undefined) {
    const sends = await import("@/lib/persist/undelivered-sends-port");
    sends.installDesktopUndeliveredSends(
      window.legacySends.bridgeFor(window.id),
    );
    const { importLegacyLocalStorage } =
      await import("@/lib/persist/desktop-draft-import");
    await importLegacyLocalStorage(
      { importLegacy: (request) => main.service.importLegacy(request) },
      localStorage,
    );
  }
  const auth = await import("@/stores/auth/auth-store");
  if (window.userId !== undefined) signIn(auth, window.userId);
  const drafts = await import("@/stores/home/landing-draft-store");
  const projection =
    await import("@/lib/windows/per-window-projection-debounce");
  drafts.setLandingDraftDesktopProjectionBridge(
    projection.createDesktopPerWindowProjectionBridge({
      update: preload.updateWindowState,
    }),
  );
  drafts.applyLandingDraftDesktopProjection(preload.firstSnapshot());
  preload.onSnapshot((snapshot) => {
    drafts.applyLandingDraftDesktopProjection(snapshot);
  });
  const held = await import("@/lib/epics/held-landing-sends");
  const mirror = await import("@/lib/drafts/draft-mirror-coordinator");
  const messenger =
    await import("@traycer-clients/shared/host-transport/host-messenger");
  const mirrorModules = {
    messenger,
    client: await import("@traycer-clients/shared/host-client/host-client"),
    mock: await import("@traycer-clients/shared/host-client/mock/mock-host-messenger"),
  };
  stops.push(() => {
    drafts.setLandingDraftDesktopProjectionBridge(null);
  });
  const clientFor = () =>
    window.hostClient?.ready === false ? null : window.host.client(messenger);
  const subscriptions =
    window.hostClient === undefined
      ? {}
      : { subscribeClientChanges: window.hostClient.subscribe };
  const startup =
    window.windowStartedAt === undefined
      ? {}
      : { windowStartedAt: window.windowStartedAt };
  const startDeleteDriver = (
    includeStartup: boolean,
    routeHosts: ReadonlyArray<FakeHost>,
  ): (() => void) => {
    const userId = window.userId;
    if (userId === null || userId === undefined)
      throw new Error("sign in before routing deletes");
    const clients = [...routeHosts, window.host].map((host) => ({
      hostId: host.hostId,
      host,
      ...host.mirrorClient(userId, mirrorModules),
    }));
    const stop = held.startHeldLandingSends({
      clientFor,
      ...subscriptions,
      ...(includeStartup ? startup : {}),
      deleteClientFor: (hostId) => {
        if (window.hostClient?.ready === false) return null;
        const client = clients.find(({ hostId: id }) => id === hostId);
        return client?.host.deleteDialable === true ? client.requester : null;
      },
    });
    stops.push(...clients.map(({ dispose }) => dispose), stop);
    return stop;
  };
  return {
    id: window.id,
    held,
    port,
    drafts,
    auth,
    mirror,
    bindMirror: () => {
      if (window.userId === null || window.userId === undefined)
        throw new Error("sign in before binding the mirror");
      const client = window.host.mirrorClient(window.userId, mirrorModules);
      mirror.acquireDraftMirrorSession({
        hostId: HOST,
        client: client.requester,
        streamClient: fakeDraftStreamClient(),
        timing: undefined,
      });
      stops.push(() => {
        mirror.releaseDraftMirrorSession(HOST);
        client.dispose();
      });
    },
    drive: () => {
      const stop = held.startHeldLandingSends({
        clientFor,
        ...subscriptions,
        ...startup,
      });
      stops.push(stop);
      return stop;
    },
    driveWithRetractRoute: () => {
      startDeleteDriver(true, []);
    },
    driveWithRetractHosts: (otherHosts) => {
      return startDeleteDriver(true, otherHosts);
    },
    driveWithoutMirror: () => startDeleteDriver(false, []),
  };
}

/** A host's document for a landing draft it adopted. */
function adoptedOffer(draftId: string, hostId: string): DraftDocument {
  return {
    draftId,
    kind: "landing",
    target: { epicId: null, chatId: null, blockId: null },
    revision: 4,
    lastTouchedAt: 1,
    workspace: null,
    supersedes: null,
    ownerHostId: hostId,
    origin: "replica",
    adoption: { state: "adopted", hostId },
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
    portable: {
      content: doc("from the host"),
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

function signIn(
  auth: typeof import("@/stores/auth/auth-store"),
  userId: string | null,
): void {
  auth.useAuthStore.setState(
    userId === null
      ? { status: "signed-out", profile: null, contextMetadata: null }
      : {
          status: "signed-in",
          profile: { userId, userName: userId, email: `${userId}@x.test` },
          contextMetadata: { userId, username: userId },
        },
  );
}

/** The window's draft, with `text`, in main's copy of the window too. */
async function writeDraft(
  window: SendWindow,
  draftId: string,
  text: string,
): Promise<void> {
  const store = window.drafts.useLandingDraftStore.getState();
  if (!store.drafts.some(({ id }) => id === draftId))
    store.createDraftWithId(draftId, null);
  window.drafts.useLandingDraftStore
    .getState()
    .setDraftContent(draftId, doc(text), null);
  await landed(window.drafts.flushLandingDraftProjection());
}

/** Send as the composer does: main's copy brought up to date, then stamped. */
async function pressSend(
  window: SendWindow,
  epicId: string,
  accountId: string,
  draftId: string,
) {
  await landed(window.drafts.flushLandingDraftProjection());
  return window.held.beginLandingSend({
    draftId,
    epicId,
    hostId: HOST,
    accountId,
    sentAt: Date.now(),
  });
}

function shownDrafts(window: SendWindow): string[] {
  return window.drafts.useLandingDraftStore
    .getState()
    .drafts.map(({ id }) => id);
}

function textOf(window: SendWindow, draftId: string): JsonContent | null {
  return (
    window.drafts.useLandingDraftStore
      .getState()
      .drafts.find(({ id }) => id === draftId)?.content ?? null
  );
}

function stampShown(window: SendWindow, draftId: string): boolean {
  return (
    window.port.selectLandingSendStamp(
      window.port.useLandingSendStamps.getState(),
      draftId,
    ) !== null
  );
}

/**
 * Drain main's write batches directly. Time spent waiting for disk must
 * never spend any of a Send's deadline.
 */
async function landed<T>(work: Promise<T>): Promise<T> {
  const state = { done: false };
  const finish = (): void => {
    state.done = true;
  };
  void work.then(finish, finish);
  while (!state.done) {
    await Promise.allSettled(mains.map(({ disk }) => disk.flush()));
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
  return work;
}

/** Let the windows' reads, locks and timers run, `ms` of fake time. */
async function elapse(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

/** A landing apply waits out its batch window, which only fake time ends here. */
async function applyIncoming(
  target: SendWindow,
  document: DraftDocument,
): Promise<void> {
  const applied = target.mirror.applyIncomingDraftDocument(document);
  await elapse(target.mirror.LANDING_APPLY_WINDOW_MS);
  await applied;
}

async function startMain(directory: string | null) {
  const main = await LandingSendsTestMain.start(directory);
  mains.push(main);
  return main;
}

async function stageLegacyPendingHandoff(
  main: LandingSendsTestMain,
  createdAt: number,
  versionEvidence: boolean,
) {
  const sends = await UndeliveredSendsTestMain.attach({
    folder: main.directory,
    service: main.service,
    clock: main.clock,
    fs: nodeUndeliveredSendsFs,
  });
  stops.push(() => sends.store.dispose());
  const epicId = "legacy-epic";
  const key = `${ALICE}\x1f${epicId}`;
  const sourceKey = "traycer-gui-app:initial-chat-handoffs";
  localStorage.setItem(
    sourceKey,
    JSON.stringify({
      version: 4,
      state: {
        handoffs: {
          [key]: {
            key,
            epicId,
            createdAt,
            updatedAt: createdAt,
            hostId: HOST,
            userId: ALICE,
            status: "pending",
            chatId: "legacy-chat",
            clientActionId: "legacy-action",
            messageId: "legacy-message",
            content: doc("still my words"),
            settings: PICKED_SETTINGS,
            placement: null,
            worktreeIntent: null,
            failureReason: null,
            ...(versionEvidence
              ? {
                  draftDeliveries: [
                    {
                      draftId: "identified-mirrored-draft",
                      target: { hostId: HOST, accountId: ALICE },
                      fingerprint: "submitted-version",
                      sentRevision: 2,
                      sentClearGeneration: 0,
                    },
                  ],
                }
              : {}),
          },
        },
      },
    }),
  );
  const recordKey = `${sourceKey}:records:${encodeURIComponent(key)}`;
  return { sends, epicId, key, recordKey };
}

beforeEach(() => {
  // A draft a test delivered stays retired in this origin's storage.
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: new SharedLocks(),
  });
  toasts.error.mockClear();
  toasts.info.mockClear();
});

afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  for (const main of mains.splice(0)) await landed(main.remove());
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, "locks");
});

describe("a landing Send on the desktop", () => {
  it("persists a window draft without advancing the send clock", async () => {
    const main = await startMain(null);
    const window = await openWindow(main, {
      id: "w1",
      userId: ALICE,
      host: new FakeHost(),
    });
    const beforeWrite = Date.now();
    await writeDraft(window, DRAFT, "ship it");
    expect(Date.now()).toBe(beforeWrite);
    const saved: unknown = JSON.parse(
      await readFile(join(main.directory, "desktop-windows.json"), "utf8"),
    );
    expect(saved).toMatchObject({
      windows: {
        w1: { landingDrafts: [{ id: DRAFT, content: doc("ship it") }] },
      },
    });
  });

  it("consumes an already confirmed Chromium receipt with its original timestamp", async () => {
    const main = await startMain(null);
    const key = landingDraftRetirementKey(DRAFT);
    localStorage.setItem(
      key,
      JSON.stringify({
        hostId: HOST,
        pendingDelete: false,
        ownerResolved: true,
        confirmedAt: 177,
      }),
    );
    try {
      await openWindow(main, { id: "w1", userId: ALICE, host: new FakeHost() });
      expect(main.store.retiredState(DRAFT)).toBe("retired");
      expect(main.view().deliveries).toEqual([]);
      expect(
        JSON.parse(
          await readFile(join(main.directory, "landing-sends.json"), "utf8"),
        ),
      ).toMatchObject({
        body: {
          retirements: { entries: { [DRAFT]: { hostDeleteConfirmedAt: 177 } } },
        },
      });
      expect(localStorage.getItem(key)).toBeNull();
    } finally {
      localStorage.removeItem(key);
    }
  });

  it("holds a retained host draft while a legacy retirement cannot be saved", async () => {
    const main = await startMain(null);
    const host = new FakeHost();
    const key = landingDraftRetirementKey(DRAFT);
    localStorage.setItem(
      key,
      JSON.stringify({
        hostId: HOST,
        pendingDelete: true,
        ownerResolved: true,
      }),
    );
    const write = vi.spyOn(main.fs, "writeFile").mockImplementation(() => {
      throw new Error("retirement write refused");
    });
    try {
      const window = await openWindow(main, { id: "w1", userId: ALICE, host });
      const retained = adoptedOffer(DRAFT, HOST);
      expect(main.store.retiredState(DRAFT)).toBe("unknown");
      expect(
        window.port.desktopLandingDraftPresentation(DRAFT, undefined),
      ).toBe("unavailable");
      expect(
        window.drafts.applyLandingHostDocument(retained, doc("old send")),
      ).toBe(false);
      expect(
        window.drafts.applyLandingHostDocument(
          adoptedOffer("unrelated", HOST),
          doc("still live"),
        ),
      ).toBe(true);
      expect(
        window.drafts.useLandingDraftStore
          .getState()
          .drafts.map(({ id }) => id),
      ).toEqual(["unrelated"]);
      expect(localStorage.getItem(key)).not.toBeNull();
      const writes = write.mock.calls.length;
      main.clock.advance(999);
      expect(write).toHaveBeenCalledTimes(writes);
      main.clock.advance(1);
      expect(write).toHaveBeenCalledTimes(writes + 1);
      write.mockRestore();
      main.clock.advance(2_000);
      expect(main.store.retiredState(DRAFT)).toBe("retired");
      expect(
        window.port.desktopLandingDraftPresentation(DRAFT, undefined),
      ).toBe("retired");
      expect(
        window.drafts.applyLandingHostDocument(retained, doc("old send")),
      ).toBe(false);
    } finally {
      write.mockRestore();
      localStorage.removeItem(key);
    }
  });

  it("is settled at the deadline set at Send by its own account, which a reload and a sign-in do not restart", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const first = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(first, DRAFT, "ship it");
    expect((await pressSend(first, "epic-a", ALICE, DRAFT)).kind).toBe("send");
    host.epics.add("epic-a");
    await elapse(60_000);

    // The window reloads 60 s in, and its account signs out and in again.
    const reloaded = await openWindow(main, { id: "w1", userId: null, host });
    reloaded.drive();
    await elapse(1_000);
    signIn(reloaded.auth, ALICE);
    expect(stampShown(reloaded, DRAFT)).toBe(true);
    await elapse(28_000);
    expect(host.asked).toEqual([]);

    await elapse(1_000);
    expect(host.asked).toEqual(["epic-a"]);
    expect(main.stamps()).toEqual({});
    expect(main.draftIds("w1")).toEqual([]);
    expect(shownDrafts(reloaded)).toEqual([]);
    expect(toasts.info).toHaveBeenCalledWith("Task created in the background.");
  });

  it("restores the handoff's team target before opening a task recovered at the deadline", async () => {
    const host = new FakeHost();
    host.epics.add("epic-a");
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    const sent = await pressSend(window, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send" || sent.send.stamp === null)
      throw new Error("not stamped");
    const { registerInitialChatHandoff } =
      await import("@/stores/epics/initial-chat-handoff-store");
    const target = { teamId: "team-acme", environmentId: "env-acme" };
    expect(
      registerInitialChatHandoff({
        epicId: "epic-a",
        userId: ALICE,
        hostId: HOST,
        chatId: "first-chat",
        clientActionId: "first-action",
        messageId: "first-message",
        content: doc("ship it"),
        settings: PICKED_SETTINGS,
        worktreeIntent: null,
        placement: null,
        opensNewTask: true,
        createdAt: sent.send.stamp.sentAt,
        taskEnvironment: target,
      }),
    ).toBe(true);
    const reloaded = await openWindow(main, { id: "w1", userId: ALICE, host });
    const { useHostLocalTasksStore } =
      await import("@/stores/layout/host-local-tasks-store");
    const { useEpicCanvasStore } = await import("@/stores/epics/canvas/store");
    const canvas = useEpicCanvasStore.getState();
    const originalOpen = canvas.openEpicTabInBackground;
    const atOpen: unknown[] = [];
    const open = vi
      .spyOn(canvas, "openEpicTabInBackground")
      .mockImplementation((epicId, title) => {
        atOpen.push(useHostLocalTasksStore.getState().syncingTasks.get(epicId));
        return originalOpen(epicId, title);
      });
    try {
      reloaded.drive();
      await elapse(DEADLINE_MS);
      expect(atOpen).toEqual([
        expect.objectContaining({ hostId: HOST, teamId: target.teamId }),
      ]);
      expect(
        useHostLocalTasksStore.getState().teamEnvironmentIds.get(target.teamId),
      ).toBe(target.environmentId);
    } finally {
      open.mockRestore();
    }
  });

  it("is given up when the account that looked is no longer signed in once the host answers", async () => {
    const host = new FakeHost();
    host.epics.add("epic-a");
    let reply = (): void => undefined;
    host.beforeReply = new Promise<void>((resolve) => {
      reply = resolve;
    });
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    await pressSend(window, "epic-a", ALICE, DRAFT);
    window.drive();
    await elapse(DEADLINE_MS);
    expect(host.asked).toEqual(["epic-a"]);

    signIn(window.auth, BOB);
    reply();
    await elapse(0);
    expect(main.stamps()).toEqual({});
    expect(main.draftIds("w1")).toEqual([DRAFT]);
    expect(toasts.error).toHaveBeenCalledWith("Couldn't create task.");
  });

  it("waits for a window that does not know its account yet, so a sibling that does makes the one look", async () => {
    const host = new FakeHost();
    host.epics.add("epic-a");
    const main = await startMain(null);
    const sending = await openWindow(main, { id: "w1", userId: ALICE, host });
    const loading = await openWindow(main, { id: "w2", userId: null, host });
    loading.auth.useAuthStore.setState({ status: "signing-in" });
    await writeDraft(sending, DRAFT, "ship it");
    await pressSend(sending, "epic-a", ALICE, DRAFT);
    // The loading window's driver is first in line at the deadline.
    loading.drive();
    sending.drive();

    await elapse(DEADLINE_MS);
    expect(host.asked).toEqual(["epic-a"]);
    expect(main.stamps()).toEqual({});
    expect(main.draftIds("w1")).toEqual([]);
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("is given up at its deadline under another account with no look at the host, and its draft is an ordinary draft again", async () => {
    const host = new FakeHost();
    host.epics.add("epic-a");
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    await pressSend(window, "epic-a", ALICE, DRAFT);
    window.drive();
    // Bob signs in on this machine before the deadline.
    signIn(window.auth, BOB);

    await elapse(DEADLINE_MS);
    expect(host.asked).toEqual([]);
    expect(main.stamps()).toEqual({});
    expect(stampShown(window, DRAFT)).toBe(false);
    expect(main.draftIds("w1")).toEqual([DRAFT]);
    expect(textOf(window, DRAFT)).toEqual(doc("ship it"));
    expect(toasts.error).toHaveBeenCalledWith("Couldn't create task.");
  });

  it("after a relaunch at 30 s is settled at Send+90 s: delivered if the host has it, from main's copy too", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    await pressSend(window, "epic-a", ALICE, DRAFT);
    await elapse(30_000);
    await landed(main.close());
    mains.splice(mains.indexOf(main), 1);

    const relaunched = await startMain(main.directory);
    host.epics.add("epic-a");
    const after = await openWindow(relaunched, {
      id: "w1",
      userId: ALICE,
      host,
    });
    after.drive();
    expect(shownDrafts(after)).toEqual([DRAFT]);
    expect(stampShown(after, DRAFT)).toBe(true);
    await elapse(59_000);
    expect(host.asked).toEqual([]);
    await elapse(1_000);
    expect(host.asked).toEqual(["epic-a"]);
    expect(relaunched.draftIds("w1")).toEqual([]);
    expect(shownDrafts(after)).toEqual([]);
  });

  async function stopWithOverdueSend(host: FakeHost): Promise<string> {
    const original = await startMain(null);
    const sender = await openWindow(original, {
      id: "w1",
      userId: ALICE,
      host,
    });
    await writeDraft(sender, DRAFT, "ship it");
    await pressSend(sender, "epic-a", ALICE, DRAFT);
    host.epics.add("epic-a");
    await landed(original.disk.flush());
    for (const stop of stops.splice(0)) stop();
    original.stop();
    mains.splice(mains.indexOf(original), 1);
    await elapse(DEADLINE_MS + 1_000);
    return original.directory;
  }

  async function seedPartialDeadlineView(
    main: LandingSendsTestMain,
    window: SendWindow,
  ): Promise<LandingSendStamp> {
    await applyIncoming(window, adoptedOffer("unrelated", HOST));
    await writeDraft(window, "unrelated", "other draft");
    await landed(main.disk.flush());
    const send = await pressSend(window, "other-epic", ALICE, "unrelated");
    if (send.kind !== "send" || send.send.stamp === null)
      throw new Error("expected the unrelated draft's stamp");
    return send.send.stamp;
  }

  it.each([
    "unavailable",
    "unavailable with a view",
    "held",
    "fresh-only",
    "stale",
  ] as const)(
    "looks up the host again when main refuses the first deadline decision (%s)",
    async (refusal) => {
      const host = new FakeHost();
      const main = await startMain(await stopWithOverdueSend(host));
      const open = main.openWindow.bind(main);
      let negativeAttempts = 0;
      let holdRetryReads = false;
      vi.spyOn(main, "openWindow").mockImplementation((id) => {
        const preload = open(id);
        return {
          ...preload,
          landingSends: {
            ...preload.landingSends,
            call: (request) => {
              if (request.kind === "list" && holdRetryReads)
                return { kind: "unavailable", reason: "ledger held" };
              if (
                request.kind !== "settle" ||
                request.outcome === "landed" ||
                request.draftId !== DRAFT
              )
                return preload.landingSends.call(request);
              negativeAttempts += 1;
              if (negativeAttempts !== 1 || refusal === "fresh-only")
                return preload.landingSends.call(request);
              if (refusal === "stale")
                return { kind: "stale", view: main.view() };
              if (refusal === "unavailable with a view") {
                const answer = {
                  kind: "unavailable" as const,
                  reason: "account evidence is held",
                  view: { ...main.view(), coverage: "fresh-only" as const },
                };
                return answer;
              }
              return { kind: "unavailable", reason: "ledger held" };
            },
          },
        };
      });
      const window = await openWindow(main, {
        id: "w1",
        userId: ALICE,
        host,
        windowStartedAt: Date.now(),
      });
      let accountEvidenceReady = true;
      const other =
        refusal === "fresh-only"
          ? await seedPartialDeadlineView(main, window)
          : null;
      if (other !== null)
        main.store.setAccountRetirementEvidence(() => accountEvidenceReady);
      const expectSavedStamp = async (): Promise<void> => {
        const raw: unknown = JSON.parse(
          await readFile(join(main.directory, "landing-sends.json"), "utf8"),
        );
        expect(raw).toMatchObject({
          body: { stamps: { [DRAFT]: { epicId: "epic-a" } } },
        });
      };
      const reply = Promise.withResolvers<void>();
      host.beforeReply = reply.promise;
      try {
        window.drive();
        await elapse(1);
        expect(host.asked).toEqual(["epic-a"]);
        if (other !== null) {
          accountEvidenceReady = false;
          expect(
            window.port.settleLandingSend({
              draftId: "unrelated",
              stamp: other,
              outcome: "landed",
            }),
          ).toBe("unavailable");
          expect(main.view()).toMatchObject({
            coverage: "fresh-only",
            deliveries: [{ draftId: "unrelated", writePending: true }],
          });
          expect(stampShown(window, DRAFT)).toBe(true);
        }
        host.epics.delete("epic-a");
        reply.resolve();
        await elapse(0);
        expect(negativeAttempts).toBe(1);
        await expectSavedStamp();
        host.epics.add("epic-a");
        host.beforeReply = null;

        if (refusal === "held" || refusal === "fresh-only") {
          holdRetryReads = refusal === "held";
          await elapse(SETTLE_RETRY_MS);
          expect(negativeAttempts).toBe(1);
          expect(host.asked).toEqual(["epic-a"]);
          await expectSavedStamp();
          holdRetryReads = false;
          accountEvidenceReady = true;
          if (other !== null) main.store.accountRetirementEvidenceChanged();
        }
        await elapse(2 * SETTLE_RETRY_MS + 1);
        expect(host.asked).toEqual(["epic-a", "epic-a"]);
        expect(negativeAttempts).toBe(1);
        expect(main.store.retiredState(DRAFT)).toBe("retired");
        expect(shownDrafts(window)).not.toContain(DRAFT);
        expect(toasts.error).not.toHaveBeenCalled();
      } finally {
        reply.resolve();
      }
    },
  );

  async function holdImportIndex(
    directory: string,
  ): Promise<() => Promise<void>> {
    const index = join(directory, "import.json");
    const savedIndex = (await readdir(directory)).includes("import.json");
    if (savedIndex) await rename(index, `${index}.saved`);
    await mkdir(index);
    return async () => {
      await rmdir(index);
      if (savedIndex) await rename(`${index}.saved`, index);
    };
  }

  it("waits for the named host's endpoint even after its directory row is published", async () => {
    const host = new FakeHost();
    const main = await startMain(await stopWithOverdueSend(host));
    const launchedAt = Date.now();
    const window = await openWindow(main, {
      id: "w1",
      userId: undefined,
      host,
    });
    const runtime = await import("@/lib/host/runtime");
    const messenger =
      await import("@traycer-clients/shared/host-transport/host-messenger");
    const { createElement } = await import("react");
    const { render } = await import("@testing-library/react/pure");
    const directoryListeners = new Set<() => void>();
    const bindingListeners = new Set<() => void>();
    const readyEntry = { ...mockLocalHostEntry, hostId: HOST };
    let row: HostDirectoryEntry = {
      ...readyEntry,
      websocketUrl: null,
      transportDialability: "not-dialable",
    };
    let bindingPublished = false;
    const rpc = vi.fn<HostRequester<HostRpcRegistry>["request"]>();
    rpc.mockImplementation((method, params) =>
      row.websocketUrl === null
        ? Promise.reject(new Error("host is still starting"))
        : host.client(messenger).request(method, params),
    );
    const binding = {
      hostClient: {
        createRequesterForHostId: () => ({
          getActiveHostId: () => HOST,
          getActiveHost: () => row,
          request: rpc,
          requestWithSignal: rpc,
        }),
      },
      directory: {
        onChange(listener: () => void) {
          directoryListeners.add(listener);
          return { dispose: () => directoryListeners.delete(listener) };
        },
      },
    };
    vi.doMock("@/lib/host/runtime", () => ({
      ...runtime,
      getHostBindingSnapshot: () => (bindingPublished ? binding : null),
      subscribeHostBindingSnapshot(listener: () => void) {
        bindingListeners.add(listener);
        return () => bindingListeners.delete(listener);
      },
    }));
    stops.push(() => {
      vi.doUnmock("@/lib/host/runtime");
    });
    const timeOrigin = vi
      .spyOn(performance, "timeOrigin", "get")
      .mockReturnValue(launchedAt);
    stops.push(() => timeOrigin.mockRestore());
    const { HeldLandingSendsDriver } =
      await import("@/providers/held-landing-sends-driver");
    const mounted = render(createElement(HeldLandingSendsDriver));
    stops.push(mounted.unmount);
    await elapse(2_000);
    signIn(window.auth, ALICE);
    bindingPublished = true;
    for (const listener of bindingListeners) listener();
    await elapse(0);
    expect(stampShown(window, DRAFT)).toBe(true);
    expect(rpc).not.toHaveBeenCalled();

    await elapse(2_000);
    row = readyEntry;
    for (const listener of directoryListeners) listener();
    await elapse(0);
    expect(host.asked).toEqual(["epic-a"]);
    expect(main.store.retiredState(DRAFT)).toBe("retired");
    expect(shownDrafts(window)).toEqual([]);
  });

  it("settles at once when the driver mounts after the readable stamp's launch budget", async () => {
    const host = new FakeHost();
    const main = await startMain(await stopWithOverdueSend(host));
    const windowStartedAt = Date.now();
    const hostClient = heldHostClient();
    const window = await openWindow(main, {
      id: "w1",
      userId: undefined,
      host,
      hostClient,
      windowStartedAt,
    });
    expect(stampShown(window, DRAFT)).toBe(true);

    await elapse(11_000);
    window.drive();
    await elapse(1);
    expect(stampShown(window, DRAFT)).toBe(false);
    signIn(window.auth, ALICE);
    hostClient.open();
    await elapse(1_000);
    expect(host.asked).toEqual([]);
    expect(main.draftIds("w1")).toEqual([DRAFT]);
  });

  it.each([
    { recovery: "before", recoveredAfter: 11_000 },
    { recovery: "after", recoveredAfter: 11_000 },
    { recovery: "after", recoveredAfter: 9_500 },
  ])(
    "checks an overdue send when the unreadable startup ledger recovers $recovery driver mount at launch+$recoveredAfter ms",
    async ({ recovery, recoveredAfter }) => {
      const host = new FakeHost();
      const directory = await stopWithOverdueSend(host);
      const ledger = join(directory, "landing-sends.json");
      await rename(ledger, `${ledger}.saved`);
      await mkdir(ledger);
      const main = await startMain(directory);
      const windowStartedAt = Date.now();
      const window = await openWindow(main, {
        id: "w1",
        userId: ALICE,
        host,
        windowStartedAt,
      });
      if (recovery === "after") window.drive();
      await elapse(recoveredAfter);
      expect(host.asked).toEqual([]);

      await rmdir(ledger);
      await rename(`${ledger}.saved`, ledger);
      main.clock.advance(1_000);
      if (recovery === "before") {
        expect(stampShown(window, DRAFT)).toBe(true);
        await elapse(1_500);
        window.drive();
      }
      await elapse(1);
      expect(host.asked).toEqual(["epic-a"]);
      expect(main.store.retiredState(DRAFT)).toBe("retired");
    },
  );

  it.each(["held at launch", "held after launch"] as const)(
    "rechecks a create that landed before a write fault when the ledger is %s across its deadline",
    async (order) => {
      const host = new FakeHost();
      const original = await startMain(null);
      const sender = await openWindow(original, {
        id: "w1",
        userId: ALICE,
        host,
      });
      await applyIncoming(sender, adoptedOffer(DRAFT, HOST));
      await writeDraft(sender, DRAFT, "ship it");
      host.rows.set(DRAFT, adoptedOffer(DRAFT, HOST));
      const send = await pressSend(sender, "epic-a", ALICE, DRAFT);
      if (send.kind !== "send" || send.send.stamp === null)
        throw new Error("expected a saved send stamp");
      host.epics.add("epic-a");
      original.fs.failNext = "write";
      expect(
        sender.port.settleLandingSend({
          draftId: DRAFT,
          stamp: send.send.stamp,
          outcome: "landed",
        }),
      ).toBe("unavailable");
      expect(original.stamps()[DRAFT]?.epicId).toBe("epic-a");
      await landed(original.disk.flush());
      for (const stop of stops.splice(0)) stop();
      original.stop();
      mains.splice(mains.indexOf(original), 1);

      await elapse(72_000);
      const ledger = join(original.directory, "landing-sends.json");
      const holdLedger = async () => {
        await rename(ledger, `${ledger}.saved`);
        await mkdir(ledger);
      };
      if (order === "held at launch") await holdLedger();
      const main = await startMain(original.directory);
      const window = await openWindow(main, {
        id: "w1",
        userId: ALICE,
        host,
        windowStartedAt: Date.now(),
      });
      window.bindMirror();
      window.drive();
      if (order === "held after launch") {
        expect(stampShown(window, DRAFT)).toBe(true);
        const sync = vi
          .spyOn(main.fs, "syncDirectory")
          .mockImplementationOnce(() => {
            throw Object.assign(new Error("directory sync failed"), {
              code: "EIO",
            });
          });
        expect(
          window.port.retireDesktopLandingDraft("another-draft", null, true),
        ).toBe(false);
        sync.mockRestore();
        await holdLedger();
      }
      await elapse(23_000);
      expect(host.asked).toEqual([]);
      expect(main.store.retiredState(DRAFT)).toBe("unknown");

      await rmdir(ledger);
      await rename(`${ledger}.saved`, ledger);
      main.clock.advance(1_000);
      await elapse(1);
      expect(host.asked).toEqual(["epic-a"]);
      expect(main.store.retiredState(DRAFT)).toBe("retired");
      await vi.waitFor(() => expect(host.rows.has(DRAFT)).toBe(false));
      expect(shownDrafts(window)).not.toContain(DRAFT);
      expect(toasts.error).not.toHaveBeenCalled();
    },
  );

  it.each([0, 5_000])(
    "drains a confirmed delete at Quit and checks its resumed stamp with a %i ms deadline overrun",
    async (overrun) => {
      const host = new FakeHost();
      const original = await startMain(null);
      const sender = await openWindow(original, {
        id: "w1",
        userId: ALICE,
        host,
      });
      await applyIncoming(sender, adoptedOffer(DRAFT, HOST));
      await writeDraft(sender, DRAFT, "ship it");
      host.rows.set(DRAFT, adoptedOffer(DRAFT, HOST));
      sender.driveWithoutMirror();
      const finishDelete = Promise.withResolvers<void>();
      host.beforeDelete = finishDelete.promise;
      const sentAt = Date.now();
      const send = await pressSend(sender, "epic-a", ALICE, DRAFT);
      if (send.kind !== "send" || send.send.stamp === null)
        throw new Error("expected a saved send stamp");
      host.epics.add("epic-a");
      vi.spyOn(original.fs, "writeFile").mockImplementation(() => {
        throw Object.assign(new Error("directory is read-only"), {
          code: "EACCES",
        });
      });
      expect(
        sender.port.settleLandingSend({
          draftId: DRAFT,
          stamp: send.send.stamp,
          outcome: "landed",
        }),
      ).toBe("unavailable");
      expect(original.store.retiredState(DRAFT)).toBe("unknown");
      await vi.waitFor(() => expect(host.deleteAttempts).toEqual([DRAFT]));
      const ledger = join(original.directory, "landing-sends.json");
      const flush = vi.spyOn(original.store, "flushLandingRetirementsAtQuit");
      let quitFinished = false;
      const quitting = original.close().then(() => {
        quitFinished = true;
      });
      await vi.waitFor(() => expect(flush).toHaveBeenCalledOnce());
      expect(quitFinished).toBe(false);
      expect(host.rows.has(DRAFT)).toBe(true);
      finishDelete.resolve();
      await landed(quitting);
      expect(host.rows.has(DRAFT)).toBe(false);
      for (const stop of stops.splice(0)) stop();
      mains.splice(mains.indexOf(original), 1);
      expect(JSON.parse(await readFile(ledger, "utf8"))).toMatchObject({
        body: { stamps: { [DRAFT]: { epicId: "epic-a", sentAt } } },
      });

      await elapse(sentAt + 15_000 - Date.now());
      const main = await startMain(original.directory);
      const after = await openWindow(main, {
        id: "w1",
        userId: ALICE,
        host,
        windowStartedAt: Date.now(),
      });
      after.driveWithoutMirror();
      expect(stampShown(after, DRAFT)).toBe(true);
      const remaining = sentAt + DEADLINE_MS - Date.now();
      // A suspended renderer can wake after the wall-clock deadline.
      vi.setSystemTime(Date.now() + overrun);
      await elapse(remaining);
      expect(host.asked).toEqual(["epic-a"]);
      expect(main.store.retiredState(DRAFT)).toBe("retired");
      expect(shownDrafts(after)).not.toContain(DRAFT);
      expect(toasts.error).not.toHaveBeenCalled();
    },
  );

  it.each(["before Quit", "during Quit"] as const)(
    "keeps the first delete acknowledgement when the retirement write recovers %s",
    async (recovery) => {
      const main = await startMain(null);
      const host = new FakeHost();
      const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
      await applyIncoming(sender, adoptedOffer(DRAFT, HOST));
      await writeDraft(sender, DRAFT, "ship it");
      host.rows.set(DRAFT, adoptedOffer(DRAFT, HOST));
      sender.driveWithoutMirror();
      const deleteReply = Promise.withResolvers<void>();
      host.beforeDelete = deleteReply.promise;
      const send = await pressSend(sender, "epic-a", ALICE, DRAFT);
      if (send.kind !== "send" || send.send.stamp === null)
        throw new Error("expected a saved send stamp");
      const fault = vi.spyOn(main.fs, "writeFile").mockImplementation(() => {
        throw Object.assign(new Error("directory is read-only"), {
          code: "EACCES",
        });
      });
      try {
        expect(
          sender.port.settleLandingSend({
            draftId: DRAFT,
            stamp: send.send.stamp,
            outcome: "landed",
          }),
        ).toBe("unavailable");
        await vi.waitFor(() => expect(host.deleteAttempts).toEqual([DRAFT]));
        if (recovery === "before Quit") fault.mockRestore();
        let quitFinished = false;
        const quitting = main.store.flushLandingRetirementsAtQuit().then(() => {
          quitFinished = true;
        });
        if (recovery === "during Quit") {
          fault.mockRestore();
          // The renderer's settlement retry saves while Quit is waiting.
          expect(await send.send.settle("landed")).toBe("settled");
        }
        await elapse(1);
        expect.soft(main.store.retiredState(DRAFT)).toBe("retired");
        expect.soft(quitFinished).toBe(false);
        deleteReply.resolve();
        await landed(quitting);
        await elapse(0);
        expect(host.rows.has(DRAFT)).toBe(false);
        expect(host.deleteAttempts).toEqual([DRAFT]);
        const saved = await readFile(
          join(main.directory, "landing-sends.json"),
          "utf8",
        );
        expect(saved).not.toContain('"accountId"');
        expect(main.view().retiredDraftIds).toEqual([DRAFT]);
      } finally {
        fault.mockRestore();
        deleteReply.resolve();
      }
    },
  );

  it("checks an overdue stamp revealed by the index after servicing fresh sends during the hold", async () => {
    const host = new FakeHost();
    const directory = await stopWithOverdueSend(host);
    const restoreIndex = await holdImportIndex(directory);
    const main = await startMain(directory);
    const windowStartedAt = Date.now();
    const window = await openWindow(main, {
      id: "w1",
      userId: ALICE,
      host,
      windowStartedAt,
    });
    expect(main.service.unreadIndexAllowsSends()).toBe(true);
    expect(window.port.useLandingSendStamps.getState().view?.stamps).toEqual(
      {},
    );
    window.drive();

    const fresh = window.drafts.useLandingDraftStore
      .getState()
      .createDraft(null);
    await writeDraft(window, fresh, "written during startup");
    const sent = await pressSend(window, "fresh-epic", ALICE, fresh);
    expect(sent.kind).toBe("send");
    expect(stampShown(window, fresh)).toBe(true);
    host.epics.add("fresh-epic");
    await elapse(DEADLINE_MS + 1);
    expect(host.asked).toEqual(["fresh-epic"]);
    expect(stampShown(window, fresh)).toBe(false);

    await restoreIndex();
    await landed(main.service.flush());
    await elapse(1);
    expect(host.asked).toEqual(["fresh-epic", "epic-a"]);
    expect(main.store.retiredState(DRAFT)).toBe("retired");
    expect(main.draftIds("w1")).toEqual([]);
  });

  it("gives only hidden stamps a new lookup budget when the index recovers before mount", async () => {
    const host = new FakeHost();
    const directory = await stopWithOverdueSend(host);
    const restoreIndex = await holdImportIndex(directory);
    const main = await startMain(directory);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    const fresh = sender.drafts.useLandingDraftStore
      .getState()
      .createDraft(null);
    await writeDraft(sender, fresh, "written during startup");
    expect((await pressSend(sender, "fresh-epic", ALICE, fresh)).kind).toBe(
      "send",
    );
    host.epics.add("fresh-epic");
    await elapse(DEADLINE_MS + 1);

    const windowStartedAt = Date.now();
    const window = await openWindow(main, {
      id: "w2",
      userId: ALICE,
      host,
      windowStartedAt,
    });
    expect(stampShown(window, fresh)).toBe(true);
    expect(stampShown(window, DRAFT)).toBe(false);
    main.hold("w2");
    main.openWindow("w3");
    main.closeWindow("w3");
    await elapse(11_000);
    await restoreIndex();
    await landed(main.service.flush());
    window.port.readLandingSendStamps();
    expect(stampShown(window, DRAFT)).toBe(true);
    const delayedViews: string[] = [];
    const stop = window.port.useLandingSendStamps.subscribe(({ view }) => {
      if (view !== null) delayedViews.push(view.coverage);
    });
    main.deliver("w2");
    stop();
    expect(delayedViews).not.toContain("fresh-only");
    window.drive();
    await elapse(1);
    expect(host.asked).toEqual(["epic-a"]);
    expect(main.stamps()).toEqual({});
    expect(main.store.retiredState(DRAFT)).toBe("retired");
    expect(main.draftIds("w1")).toEqual([fresh]);
  });

  it.each([
    { name: "sign-in late", authAt: 4_000, clientAt: 0 },
    { name: "client late", authAt: 0, clientAt: 4_000 },
    { name: "both late", authAt: 4_000, clientAt: 8_750 },
    { name: "neither ready", authAt: null, clientAt: null },
    { name: "confirmed sign-out", authAt: null, clientAt: 0, signedOut: true },
  ])(
    "settles an overdue send after starting before startup readiness ($name)",
    async ({ authAt, clientAt, signedOut }) => {
      const host = new FakeHost();
      const main = await startMain(await stopWithOverdueSend(host));
      const launchedAt = Date.now();
      const hostClient = heldHostClient();
      if (clientAt === 0) hostClient.open();
      const window = await openWindow(main, {
        id: "w1",
        userId: authAt === 0 ? ALICE : undefined,
        host,
        hostClient,
        windowStartedAt: launchedAt,
      });
      const reply = Promise.withResolvers<void>();
      host.beforeReply = reply.promise;
      await elapse(1_500);
      window.drive();
      await elapse(1);
      expect(stampShown(window, DRAFT)).toBe(true);
      expect(host.asked).toEqual([]);
      if (authAt !== null && authAt > 0) {
        await elapse(launchedAt + authAt - Date.now());
        signIn(window.auth, ALICE);
      }
      if (clientAt !== null && clientAt > 0) {
        await elapse(launchedAt + clientAt - Date.now());
        expect(host.asked).toEqual([]);
        hostClient.open();
      }
      if (authAt !== null) {
        await elapse(900);
        expect(host.asked).toEqual(["epic-a"]);
        expect(stampShown(window, DRAFT)).toBe(true);
        reply.resolve();
        await elapse(0);
        expect(main.store.retiredState(DRAFT)).toBe("retired");
        expect(main.draftIds("w1")).toEqual([]);
        expect(shownDrafts(window)).toEqual([]);
        expect(toasts.error).not.toHaveBeenCalled();
      } else if (signedOut === true) {
        window.auth.useAuthStore.getState().setSignedOut();
        await elapse(1);
        expect(host.asked).toEqual([]);
        expect(main.draftIds("w1")).toEqual([DRAFT]);
        expect(toasts.error).toHaveBeenCalledWith("Couldn't create task.");
      } else {
        await elapse(launchedAt + 8_999 - Date.now());
        expect(stampShown(window, DRAFT)).toBe(true);
        await elapse(launchedAt + 10_000 - Date.now());
        expect(main.draftIds("w1")).toEqual([DRAFT]);
        expect(textOf(window, DRAFT)).toEqual(doc("ship it"));
        expect(toasts.error).toHaveBeenCalledWith("Couldn't create task.");
        signIn(window.auth, ALICE);
        hostClient.open();
        await elapse(1_000);
        expect(host.asked).toEqual([]);
      }
      expect(main.stamps()).toEqual({});
      expect(stampShown(window, DRAFT)).toBe(false);
    },
  );

  it.each(["refused then found", "slow positive", "past the window"] as const)(
    "uses the overdue launch window for a saved send (%s)",
    async (answer) => {
      const host = new FakeHost();
      const directory = await stopWithOverdueSend(host);
      await elapse(29_000);
      const launchedAt = Date.now();
      const main = await startMain(directory);
      const sends = await UndeliveredSendsTestMain.attach({
        folder: directory,
        service: main.service,
        clock: main.clock,
        fs: nodeUndeliveredSendsFs,
      });
      stops.push(() => sends.store.dispose());
      const client = heldHostClient();
      const window = await openWindow(main, {
        id: "w1",
        userId: ALICE,
        host,
        hostClient: client,
        windowStartedAt: launchedAt,
        legacySends: sends,
      });
      window.auth.useAuthStore.setState({ status: "unverified" });
      const { initialChatHandoffKey, registerInitialChatHandoff } =
        await import("@/stores/epics/initial-chat-handoff-store");
      const stamp = main.stamps()[DRAFT];
      const scope = { epicId: stamp.epicId, userId: ALICE, hostId: HOST };
      expect(
        registerInitialChatHandoff({
          ...scope,
          chatId: "first-chat",
          clientActionId: "first-action",
          messageId: "first-message",
          content: doc("ship it"),
          settings: PICKED_SETTINGS,
          worktreeIntent: null,
          placement: null,
          opensNewTask: true,
          createdAt: stamp.sentAt,
        }),
      ).toBe(true);
      const recordKey = `traycer-gui-app:initial-chat-handoffs:records:${encodeURIComponent(initialChatHandoffKey(scope))}`;
      host.refuseLookups = answer === "refused then found";
      if (answer === "slow positive") host.lookupReplyMs = 1_200;
      if (answer === "past the window") host.lookupReplyMs = 8_000;

      window.drive();
      await elapse(2_000);
      expect(host.asked).toEqual([]);
      client.open();
      await elapse(1_100);
      expect(host.asked.length).toBeGreaterThan(0);
      expect(stampShown(window, DRAFT)).toBe(true);
      expect(JSON.parse(sends.read(recordKey) ?? "null")).toMatchObject({
        status: "pending",
      });

      if (answer === "refused then found") {
        host.refuseLookups = false;
        signIn(window.auth, ALICE);
        await elapse(1_000);
        expect(host.asked.length).toBeGreaterThan(1);
      } else {
        expect(host.asked).toEqual([stamp.epicId]);
      }
      if (answer === "past the window") {
        await elapse(launchedAt + 8_999 - Date.now());
        expect(stampShown(window, DRAFT)).toBe(true);
        await elapse(1);
        expect(host.lookupSignals.map(({ aborted }) => aborted)).toEqual([
          true,
        ]);
        expect(main.draftIds("w1")).toEqual([DRAFT]);
        expect(JSON.parse(sends.read(recordKey) ?? "null")).toMatchObject({
          status: "failed",
          failureReason: "Couldn't create the task.",
        });
        await elapse(1_001);
        expect(main.draftIds("w1")).toEqual([DRAFT]);
        expect(host.asked).toEqual([stamp.epicId]);
        expect(toasts.error).toHaveBeenCalledTimes(1);
      } else {
        if (answer === "slow positive") {
          await elapse(100);
          expect(host.asked).toEqual([stamp.epicId]);
        }
        expect(main.store.retiredState(DRAFT)).toBe("retired");
        expect(shownDrafts(window)).toEqual([]);
        expect(toasts.error).not.toHaveBeenCalled();
        expect(JSON.parse(sends.read(recordKey) ?? "null")).toMatchObject({
          status: "pending",
        });
      }
      expect(main.stamps()).toEqual({});
    },
  );

  it("retries a refused lookup within the running send's readiness window", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    await pressSend(window, "epic-a", ALICE, DRAFT);
    host.epics.add("epic-a");
    host.refuseLookups = true;
    window.drive();

    await elapse(DEADLINE_MS);
    expect(host.asked).toEqual(["epic-a"]);
    expect(stampShown(window, DRAFT)).toBe(true);
    host.refuseLookups = false;
    await elapse(250);

    expect(host.asked).toEqual(["epic-a", "epic-a"]);
    expect(main.store.retiredState(DRAFT)).toBe("retired");
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it.each(["running", "kill and relaunch", "Clear"] as const)(
    "gives up a send even when the deadline lookup never answers (%s)",
    async (lifetime) => {
      const host = new FakeHost();
      const reply = Promise.withResolvers<void>();
      host.beforeReply = reply.promise;
      const original = await startMain(null);
      const sender = await openWindow(original, {
        id: "w1",
        userId: ALICE,
        host,
      });
      await writeDraft(sender, DRAFT, "ship it");
      await landed(original.disk.flush());
      const send = await pressSend(sender, "epic-a", ALICE, DRAFT);
      if (send.kind !== "send" || send.send.stamp === null)
        throw new Error("send was not stamped");
      const sentAt = send.send.stamp.sentAt;
      const create = sender.held.landingSendDeadlineSignal("epic-a");
      let main = original;
      let window = sender;
      if (lifetime === "kill and relaunch") {
        await elapse(1_000);
        for (const stop of stops.splice(0)) stop();
        original.stop();
        mains.splice(mains.indexOf(original), 1);
        main = await startMain(original.directory);
        window = await openWindow(main, { id: "w1", userId: ALICE, host });
      } else if (lifetime === "Clear") {
        await original.service.clear({ requestId: "clear-during-block" });
      }
      try {
        window.drive();
        await elapse(sentAt + DEADLINE_MS - Date.now() - 1);
        expect(host.asked).toEqual([]);
        expect(
          main.view().stamps[DRAFT] ?? main.view().clearedStamps[DRAFT],
        ).toMatchObject({ epicId: "epic-a", sentAt });
        await elapse(2_001);
        expect(host.asked).toEqual(["epic-a"]);
        expect(main.view()).toMatchObject({ stamps: {}, clearedStamps: {} });
        expect(stampShown(window, DRAFT)).toBe(false);
        if (lifetime !== "kill and relaunch")
          expect(create?.aborted).toBe(true);
        if (lifetime !== "Clear")
          expect(textOf(window, DRAFT)).toEqual(doc("ship it"));

        reply.resolve();
        await elapse(60_000);
        expect(host.asked).toEqual(["epic-a"]);
        expect(main.view().deliveries).toEqual([]);
      } finally {
        reply.resolve();
      }
    },
  );

  it("cancels the create at 90 s and gives up when the running lookup window ends", async () => {
    const host = new FakeHost();
    host.reachable = false;
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    await pressSend(window, "epic-a", ALICE, DRAFT);
    const create = window.held.landingSendDeadlineSignal("epic-a");
    window.drive();
    await elapse(DEADLINE_MS - 1);
    expect(create?.aborted).toBe(false);

    await elapse(1);
    expect(create?.aborted).toBe(true);
    expect(stampShown(window, DRAFT)).toBe(true);

    await elapse(1_000);
    expect(main.stamps()).toEqual({});
    expect(toasts.error).toHaveBeenCalledTimes(1);
    expect(textOf(window, DRAFT)).toEqual(doc("ship it"));

    // The host comes back holding the epic: nothing asks or delivers again.
    host.reachable = true;
    host.epics.add("epic-a");
    await elapse(10 * 60_000);
    expect(host.asked).toEqual([]);
    expect(shownDrafts(window)).toEqual([DRAFT]);
    expect(main.draftIds("w1")).toEqual([DRAFT]);
  });

  it("cancels the create when a sibling gives the send up before the sending window's own timer runs", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const origin = await openWindow(main, { id: "w1", userId: ALICE, host });
    const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
    await writeDraft(origin, DRAFT, "ship it");
    const sent = await pressSend(origin, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send" || sent.send.stamp === null)
      throw new Error("not stamped");
    const { stamp } = sent.send;
    const create = origin.held.landingSendDeadlineSignal(stamp.epicId);
    // A background window's timer has not run, though the deadline is due.
    vi.setSystemTime(stamp.sentAt + DEADLINE_MS);

    expect(
      sibling.port.settleLandingSend({
        draftId: DRAFT,
        stamp,
        outcome: "given-up",
      }),
    ).toBe("settled");
    expect(create?.aborted).toBe(true);
  });

  it("leaves the create in flight when a Clear takes its stamp before the deadline", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const origin = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(origin, DRAFT, "ship it");
    await pressSend(origin, "epic-a", ALICE, DRAFT);
    const create = origin.held.landingSendDeadlineSignal("epic-a");
    const sentAt = Date.now();

    // No fake time passes while the Clear is saved.
    await main.service.clear({ requestId: "clear" });
    expect(main.stamps()).toEqual({});
    expect(Date.now()).toBe(sentAt);
    expect(create?.aborted).toBe(false);
    await elapse(DEADLINE_MS);
    expect(create?.aborted).toBe(true);
  });

  it("keeps a delivery until every live window acknowledged it, so a write from before it is refused after any number of later deliveries", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sending = await openWindow(main, { id: "w1", userId: ALICE, host });
    const suspended = await openWindow(main, {
      id: "w2",
      userId: ALICE,
      host,
    });
    await writeDraft(sending, DRAFT, "ship it");
    const row = main.windows.get("w1").landingDrafts.at(0);
    if (row === undefined) throw new Error("no row");
    main.hold("w2");
    const sent = await pressSend(sending, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send" || sent.send.stamp === null)
      throw new Error("not stamped");
    const { stamp } = sent.send;
    expect(await sent.send.settle("landed")).toBe("settled");
    // More deliveries from another window than 1.5.x kept.
    const busy = main.openWindow("busy");
    const later = Array.from({ length: 257 }, (_, index) => `later-${index}`);
    await landed(
      busy.updateWindowState({
        landingDraftEdits: later.map((id) => ({
          kind: "create" as const,
          draft: { ...row, id },
          clearRevision: 0,
        })),
      }),
    );
    // The retention check needs a long history, independent of how long
    // the machine takes to sync each file. Keep actual replacement and
    // exercise durability failures and restart in the tests that need them.
    const write = vi
      .spyOn(main.fs, "writeFile")
      .mockImplementation((path, data) => {
        writeFileSync(path, data);
      });
    const sync = vi
      .spyOn(main.fs, "syncDirectory")
      .mockImplementation(() => undefined);
    try {
      for (const [index, draftId] of later.entries()) {
        const next = { ...stamp, epicId: `later-epic-${index}` };
        busy.landingSends.call({ kind: "stamp", draftId, stamp: next });
        busy.landingSends.call({
          kind: "settle",
          draftId,
          epicId: next.epicId,
          sentAt: next.sentAt,
          outcome: "landed",
        });
      }
    } finally {
      sync.mockRestore();
      write.mockRestore();
    }
    busy.landingSends.call({ kind: "ack", revision: later.length + 1 });
    sending.drive();
    await landed(main.disk.flush());
    await elapse(0);

    // The suspended window's write from before the first delivery lands.
    await landed(
      main.windows.update("w2", {
        landingDraftEdits: [{ kind: "create", draft: row, clearRevision: 0 }],
      }),
    );
    expect(main.draftIds("w2")).toEqual([]);
    expect(main.view().deliveries).toHaveLength(258);

    // Main publishes finality when the resumed renderer's acknowledgement arrives.
    const final = Promise.withResolvers<void>();
    const subscription = busy.landingSends.onChange((view) => {
      if (
        view?.deliveries.length === later.length + 1 &&
        view.deliveries.every(({ final }) => final)
      )
        final.resolve();
    });
    try {
      main.deliver("w2");
      suspended.drive();
      await landed(final.promise);
    } finally {
      subscription.dispose();
    }
  });

  it("serves the sends again once a stamp file unreadable at launch reads, and takes a delivered copy out then", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    await landed(main.disk.flush());
    const windowFile = join(main.directory, "desktop-windows.json");
    const beforeDelivery = await readFile(windowFile, "utf8");
    const sent = await pressSend(window, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send") throw new Error(sent.reason);
    await sent.send.settle("landed");
    await landed(main.close());
    mains.splice(mains.indexOf(main), 1);

    // A crash left the window file as it was before the delivery, and the
    // stamp file cannot be read at the next launch.
    await writeFile(windowFile, beforeDelivery);
    const stampFile = join(main.directory, "landing-sends.json");
    await rename(stampFile, `${stampFile}.saved`);
    await mkdir(stampFile);
    const relaunched = await startMain(main.directory);
    const preload = relaunched.openWindow("w1");
    expect(preload.landingSends.call({ kind: "list" }).kind).toBe(
      "unavailable",
    );
    await rmdir(stampFile);
    await rename(`${stampFile}.saved`, stampFile);

    expect(preload.landingSends.call({ kind: "list" }).kind).toBe("listed");
    expect(relaunched.draftIds("w1")).toEqual([]);
  });

  it("reads a stamp file unreadable at launch again on its own, and tells the windows", async () => {
    const main = await startMain(null);
    await landed(main.service.clear({ requestId: "first write" }));
    await landed(main.close());
    mains.splice(mains.indexOf(main), 1);
    const stampFile = join(main.directory, "landing-sends.json");
    await rename(stampFile, `${stampFile}.saved`);
    await mkdir(stampFile);
    const relaunched = await startMain(main.directory);
    const heard: unknown[] = [];
    relaunched.openWindow("w1").landingSends.onChange((view) => {
      heard.push(view);
    });
    await rmdir(stampFile);
    await rename(`${stampFile}.saved`, stampFile);

    relaunched.clock.advance(1_000);
    expect(heard).toEqual([
      {
        coverage: "complete",
        displacedDraftRevision: 1,
        stamps: {},
        clearedStamps: {},
        retiredDraftIds: [],
        deliveryRevision: 0,
        deliveries: [],
      },
    ]);
  });

  it("relaunches with the delete still owed when delivery committed before Chromium could save a receipt", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    await applyIncoming(sender, adoptedOffer(DRAFT, HOST));
    await writeDraft(sender, DRAFT, "ship it");
    host.rows.set(DRAFT, adoptedOffer(DRAFT, HOST));
    host.deleteBlocked = true;
    sender.bindMirror();
    sender.drive();
    const send = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (send.kind !== "send") throw new Error(send.reason);
    expect(await send.send.settle("landed")).toBe("settled");
    await vi.waitFor(() => expect(host.deleteAttempts).toContain(DRAFT));
    expect(main.view().deliveries).toMatchObject([{ draftId: DRAFT }]);
    window.localStorage.clear();

    // Kill main and the renderer after the delivery's synchronous commit.
    for (const stop of stops.splice(0)) stop();
    main.stop();
    mains.splice(mains.indexOf(main), 1);
    const relaunched = await startMain(main.directory);
    const after = await openWindow(relaunched, {
      id: "w1",
      userId: ALICE,
      host,
    });
    after.bindMirror();
    after.drive();
    const attemptsBeforeRetry = host.deleteAttempts.length;
    await vi.waitFor(() =>
      expect(host.deleteAttempts.length).toBeGreaterThan(attemptsBeforeRetry),
    );
    expect(shownDrafts(after)).toEqual([]);

    host.deleteBlocked = false;
    await elapse(SETTLE_RETRY_MS);
    await vi.waitFor(() => expect(relaunched.view().deliveries).toEqual([]));
    expect(host.rows.has(DRAFT)).toBe(false);
    // A stale listing may finish after the owning host acknowledged deletion.
    await applyIncoming(after, adoptedOffer(DRAFT, HOST));
    expect(shownDrafts(after)).toEqual([]);
  });

  it.each<{
    scenario: string;
    drafts: "none" | "same window" | "different window" | "saved";
    chat?: "matching" | "different ID" | "different owner";
    versionEvidence?: true;
  }>([
    { scenario: "no draft", drafts: "none" },
    { scenario: "same window", drafts: "same window" },
    { scenario: "different window", drafts: "different window" },
    { scenario: "already landed", drafts: "none", chat: "matching" },
    {
      scenario: "epic exists with another chat",
      drafts: "none",
      chat: "different ID",
    },
    {
      scenario: "same chat ID under another owner",
      drafts: "none",
      chat: "different owner",
    },
    { scenario: "landed with saved drafts", drafts: "saved", chat: "matching" },
    {
      scenario: "landed with version evidence",
      drafts: "saved",
      chat: "matching",
      versionEvidence: true,
    },
  ])(
    "settles an imported pending handoff from its original timestamp ($scenario)",
    async ({ drafts, chat, versionEvidence }) => {
      const host = new FakeHost();
      const original = await startMain(null);
      const hasSavedDrafts = drafts === "saved";
      const savedDrafts = [
        [DRAFT, "still my words"],
        ["equal-content", "still my words"],
        ["unrelated", "separate work"],
      ] as const;
      if (hasSavedDrafts) {
        const sender = await openWindow(original, {
          id: "w1",
          userId: ALICE,
          host,
        });
        for (const [id, prompt] of savedDrafts)
          await writeDraft(sender, id, prompt);
        await elapse(30_000);
        for (const stop of stops.splice(0)) stop();
        await landed(original.close());
        mains.splice(mains.indexOf(original), 1);
      }
      const main = hasSavedDrafts
        ? await startMain(original.directory)
        : original;
      if (drafts === "same window" || drafts === "different window") {
        const draftWindow = await openWindow(main, {
          id: drafts === "same window" ? "w1" : "w2",
          userId: ALICE,
          host,
        });
        await writeDraft(draftWindow, DRAFT, "still my words");
      }
      const createdAt = Date.now() - 30_000;
      const { sends, epicId, key, recordKey } = await stageLegacyPendingHandoff(
        main,
        createdAt,
        versionEvidence === true,
      );
      const renderer = await openWindow(main, {
        id: "w1",
        userId: ALICE,
        host,
        legacySends: sends,
      });
      if (chat !== undefined) {
        host.epics.add(epicId);
        host.chats.set(epicId, [
          {
            chatId: chat === "different ID" ? "another-chat" : "legacy-chat",
            ownerUserId: chat === "different owner" ? BOB : ALICE,
            originHostId: HOST,
          },
        ]);
      }
      expect(sends.read(recordKey)).toContain("legacy-message");
      renderer.drive();
      await elapse(createdAt + DEADLINE_MS - Date.now() - 1);
      expect(host.asked).toEqual([]);
      await elapse(1);
      if (chat === "matching") {
        await vi.waitFor(() => {
          const saved = sends.read(recordKey);
          expect(saved).toContain("legacy-message");
          expect(saved).not.toContain("importedPending");
        });
        const { useInitialChatHandoffStore } =
          await import("@/stores/epics/initial-chat-handoff-store");
        const handoff = useInitialChatHandoffStore.getState().handoffs[key];
        expect(handoff.status).toBe("sending");
        expect(
          nextHandoffTransition(handoff, {
            nodeId: "legacy-chat",
            snapshotLoaded: true,
            canAct: true,
            acceptedActions: {},
            messages: [],
            failedSendRestoration: null,
            deliveryMessageId: null,
          }),
        ).toEqual({ kind: "noop" });
        expect(host.asked).toEqual([epicId]);
        const expected = hasSavedDrafts
          ? savedDrafts.map(([id, prompt]) => [id, doc(prompt)])
          : [];
        expect(
          main.windows
            .landingProjection("w1")
            .landingDrafts.map(({ id, content }) => [id, content]),
        ).toEqual(expected);
        expect(shownDrafts(renderer)).toEqual(expected.map(([id]) => id));
        if (versionEvidence === true) {
          expect(main.store.retiredState("identified-mirrored-draft")).toBe(
            "live",
          );
        }
        return;
      }
      await vi.waitFor(() => expect(sends.read(recordKey)).toBe("null"));
      expect(host.asked).toEqual([epicId]);
      const restored = ["w1", "w2"].flatMap(
        (id) => main.windows.landingProjection(id).landingDrafts,
      );
      expect(restored.map(({ content }) => content)).toEqual([
        doc("still my words"),
      ]);
      if (drafts !== "none") expect(restored[0]?.id).toBe(DRAFT);
    },
  );

  it("looks up an overdue imported handoff once both its account and host are ready", async () => {
    const main = await startMain(null);
    const { sends, epicId, recordKey } = await stageLegacyPendingHandoff(
      main,
      Date.now() - DEADLINE_MS - 5_000,
      false,
    );
    const host = new FakeHost();
    host.chats.set(epicId, [
      { chatId: "legacy-chat", ownerUserId: ALICE, originHostId: HOST },
    ]);
    const hostClient = heldHostClient();
    const window = await openWindow(main, {
      id: "w1",
      userId: undefined,
      host,
      hostClient,
      legacySends: sends,
    });

    window.drive();
    await elapse(3_000);
    signIn(window.auth, ALICE);
    await elapse(3_000);
    expect(host.asked).toEqual([]);
    expect(sends.read(recordKey)).toContain("importedPending");
    hostClient.open();

    await vi.waitFor(() => {
      const saved = sends.read(recordKey);
      expect(saved).toContain("legacy-message");
      expect(saved).not.toContain("importedPending");
    });
    expect(host.asked).toEqual([epicId]);
    expect(main.draftIds("w1")).toEqual([]);
    expect(shownDrafts(window)).toEqual([]);
  });

  it.each(["same draft", "another draft"] as const)(
    "drains a released mirror's dispatched upsert for the delivered draft (%s)",
    async (overlap) => {
      const host = new FakeHost();
      const reply = Promise.withResolvers<void>();
      host.beforeUpsert = reply.promise;
      const main = await startMain(null);
      const sender = await openWindow(main, { id: "w1", userId: BOB, host });
      sender.bindMirror();
      sender.mirror.bindLandingAdoptionHost(HOST);
      try {
        await writeDraft(sender, DRAFT, "ship it");
        await vi.waitFor(() =>
          expect(host.upsertAttempts.has(DRAFT)).toBe(true),
        );
        sender.mirror.releaseDraftMirrorSession(HOST);
        const delivered =
          overlap === "same draft" ? DRAFT : "independent-delivery";
        if (delivered !== DRAFT) {
          await applyIncoming(sender, adoptedOffer(delivered, HOST));
          await writeDraft(sender, delivered, "a different prompt");
        }
        const send = await pressSend(sender, "epic-a", BOB, delivered);
        if (send.kind !== "send") throw new Error(send.reason);
        expect(await send.send.settle("landed")).toBe("settled");
        sender.driveWithoutMirror();
        await landed(sender.drafts.flushLandingDraftProjection());
        if (overlap === "another draft") {
          await vi.waitFor(() => expect(main.view().deliveries).toEqual([]));
          expect(host.deleteAttempts).toEqual([delivered]);
          expect(host.rows.has(DRAFT)).toBe(false);
          return;
        }
        await elapse(SETTLE_RETRY_MS);
        expect(main.view().deliveries).toMatchObject([
          {
            draftId: DRAFT,
            final: false,
            deleteTarget: { hostId: HOST, accountId: BOB },
          },
        ]);
        expect(host.deleteAttempts).toEqual([]);

        reply.resolve();
        await vi.waitFor(() => expect(main.view().deliveries).toEqual([]));
        expect(host.deleteAttempts).toEqual([DRAFT]);
        expect(host.rows.has(DRAFT)).toBe(false);
      } finally {
        reply.resolve();
      }
    },
  );

  it("deletes an adopted own draft plainly while its first upsert is in flight", async () => {
    const host = new FakeHost();
    const upsertAnswer = deferred<void>();
    host.beforeUpsert = upsertAnswer.promise;
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    window.bindMirror();
    window.mirror.bindLandingAdoptionHost(HOST);
    const id = window.drafts.useLandingDraftStore.getState().createDraft(null);
    await writeDraft(window, id, "ship it");

    try {
      await vi.waitFor(() => expect(host.upsertAttempts.has(id)).toBe(true));
      expect(
        window.drafts.useLandingDraftStore
          .getState()
          .drafts.find(({ id: draftId }) => draftId === id),
      ).toMatchObject({
        origin: null,
        ownerHostId: null,
        adoption: { state: "adopted", hostId: HOST },
      });

      window.drafts.useLandingDraftStore.getState().deleteDraft(id);
      await landed(window.drafts.flushLandingDraftProjection());
      await vi.waitFor(() =>
        expect(main.view().deliveries).toMatchObject([
          {
            draftId: id,
            deleteTarget: { hostId: HOST, accountId: ALICE },
          },
        ]),
      );
      expect(main.view().deliveries[0]?.deleteTarget).not.toHaveProperty(
        "retract",
      );
      expect(host.rows.has(id)).toBe(false);

      upsertAnswer.resolve(undefined);
      await vi.waitFor(() => expect(host.rows.has(id)).toBe(true));
      window.driveWithoutMirror();
      await vi.waitFor(() => expect(host.deleteAttempts).toEqual([id]));
      await vi.waitFor(() => expect(main.view().deliveries).toEqual([]));
      expect(host.rows.has(id)).toBe(false);
      expect(main.store.retiredState(id)).toBe("retired");
    } finally {
      upsertAnswer.resolve(undefined);
    }
  });

  it("retracts an absent owner's delivered draft through the signed-in placement host before confirming", async () => {
    const main = await startMain(null);
    const host = new FakeHost();
    host.deleteDialable = false;
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    const { mountSelectionAuthorityBridge } =
      await import("@/lib/host/selection-authority-bridge");
    let unmount: (() => void) | null = null;
    stops.push(() => unmount?.());
    const publishFleet = async ({
      accountId,
      complete,
      hostIds,
    }: SelectionFleetMembership) => {
      unmount?.();
      const clock = createFakeAuthorityClock(0);
      const authority = createInProcessSelectionAuthority({
        fleet: new InMemoryHostFleetSource({
          revision: 1,
          identityGeneration: 0,
          localHostId: null,
          registryComplete: complete,
          hosts: hostIds.map((hostId) => fleetHost(hostId, "remote")),
        }),
        identity: new InMemoryAuthorityIdentitySource(accountId ?? null),
        localHostEnsure: unavailableLocalHostEnsurePort,
        localOutage: inertLocalHostOutageSignal,
        preferredStore: new InMemoryPreferredHostStore(),
        clock,
        newIncarnationId: createIncrementingIncarnationIds(),
        log: silentAuthorityLog,
        poolConfigured: false,
      });
      const kernel = new SelectionEvidenceKernel({
        client: authority.client,
        now: () => clock.now(),
        log: silentAuthorityLog,
      });
      const bridge = mountSelectionAuthorityBridge({
        client: authority.client,
        kernel,
        hostLabels: { labelFor: (hostId) => hostId },
      });
      unmount = () => {
        bridge.dispose();
        kernel.dispose();
        authority.dispose();
      };
      await kernel.start();
    };
    const missing = "unregistered-host";
    const { setLandingPlacementHostReader } =
      await import("@/lib/drafts/draft-local-edits");
    setLandingPlacementHostReader(null);
    stops.push(() => setLandingPlacementHostReader(null));
    const retractReleases: (() => void)[] = [];
    stops.push(() => {
      for (const release of retractReleases) release();
    });
    await applyIncoming(sender, adoptedOffer(DRAFT, missing));
    host.rows.set(DRAFT, adoptedOffer(DRAFT, missing));
    const send = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (send.kind !== "send") throw new Error(send.reason);
    await send.send.settle("landed");
    const stopDriver = sender.driveWithoutMirror();
    await vi.waitFor(() =>
      expect(main.view().deliveries).toMatchObject([
        { draftId: DRAFT, final: true, deleteTarget: { hostId: missing } },
      ]),
    );
    for (const membership of [
      { accountId: ALICE, complete: false, hostIds: [HOST] },
      { accountId: BOB, complete: true, hostIds: [HOST] },
      { accountId: ALICE, complete: true, hostIds: [HOST, missing] },
    ]) {
      await publishFleet(membership);
      await elapse(0);
      expect(host.deleteAttempts).toEqual([]);
      expect(host.retractAttempts).toEqual([]);
      expect(main.view().deliveries).toHaveLength(1);
    }

    setLandingPlacementHostReader(null);
    await publishFleet({ accountId: ALICE, complete: true, hostIds: [] });
    await elapse(0);
    expect(host.deleteAttempts).toEqual([]);
    expect(host.retractAttempts).toEqual([]);
    expect(main.view().deliveries).toHaveLength(1);

    setLandingPlacementHostReader(() => HOST);
    host.deleteDialable = true;
    host.deleteBlocked = true;
    const firstRetractAnswer = deferred<void>();
    retractReleases.push(() => firstRetractAnswer.resolve(undefined));
    host.beforeRetract = firstRetractAnswer.promise;
    const retractFailure = deferred<void>();
    host.onRetractFailure = () => retractFailure.resolve(undefined);
    stopDriver();
    await publishFleet({ accountId: ALICE, complete: true, hostIds: [HOST] });
    const stopRouteDriver = sender.driveWithoutMirror();
    await vi.waitFor(() => expect(host.retractAttempts).toEqual([DRAFT]));
    firstRetractAnswer.resolve(undefined);
    await retractFailure.promise;
    host.onRetractFailure = null;
    expect(main.view().deliveries).toHaveLength(1);
    expect(host.rows.has(DRAFT)).toBe(true);

    host.deleteBlocked = false;
    host.beforeRetract = null;
    const retractAnswer = deferred<void>();
    retractReleases.push(() => retractAnswer.resolve(undefined));
    host.beforeRetract = retractAnswer.promise;
    await elapse(SETTLE_RETRY_MS);
    await vi.waitFor(() =>
      expect(host.retractAttempts).toEqual([DRAFT, DRAFT]),
    );
    expect(host.rows.has(DRAFT)).toBe(true);
    expect(main.view().deliveries).toMatchObject([
      {
        draftId: DRAFT,
        final: true,
        deleteTarget: { hostId: missing, accountId: ALICE },
      },
    ]);
    retractAnswer.resolve(undefined);
    await vi.waitFor(() => expect(main.view().deliveries).toEqual([]));
    expect(host.retractAttempts).toEqual([DRAFT, DRAFT]);
    expect(host.rows.has(DRAFT)).toBe(false);
    const saved: unknown = JSON.parse(
      await readFile(join(main.directory, "landing-sends.json"), "utf8"),
    );
    const confirmedAt: unknown = expect.any(Number);
    expect(saved).toMatchObject({
      body: {
        retirements: {
          entries: { [DRAFT]: { hostDeleteConfirmedAt: confirmedAt } },
        },
      },
    });

    stopRouteDriver();
    const localDraftId = "plain-local-absent";
    const localRetractAnswer = deferred<void>();
    retractReleases.push(() => localRetractAnswer.resolve(undefined));
    host.beforeRetract = localRetractAnswer.promise;
    await applyIncoming(sender, adoptedOffer(localDraftId, HOST));
    const localSend = await pressSend(sender, "epic-a", ALICE, localDraftId);
    if (localSend.kind !== "send") throw new Error(localSend.reason);
    await localSend.send.settle("landed");
    sender.driveWithoutMirror();
    await vi.waitFor(() =>
      expect(main.view().deliveries).toMatchObject([
        {
          draftId: localDraftId,
          final: true,
          deleteTarget: { hostId: HOST, accountId: ALICE },
        },
      ]),
    );
    await vi.waitFor(() => expect(host.deleteAttempts).toEqual([localDraftId]));
    await vi.waitFor(() =>
      expect(host.retractAttempts).toContain(localDraftId),
    );
    expect(main.view().deliveries).toMatchObject([
      {
        draftId: localDraftId,
        final: true,
        deleteTarget: { hostId: HOST, accountId: ALICE },
      },
    ]);
    localRetractAnswer.resolve(undefined);
    await vi.waitFor(() => expect(main.view().deliveries).toEqual([]));
  });

  it("retries a failed placement retract through the serving peer and waits for its answer", async () => {
    const main = await startMain(null);
    const placement = new FakeHost();
    const serving = new FakeHost();
    serving.hostId = SERVING_HOST;
    const sender = await openWindow(main, {
      id: "w1",
      userId: BOB,
      host: placement,
    });
    const { mountTestSelectionAuthority } =
      await import("@/lib/host/test-support/selection-authority-fixture");
    const selection = mountTestSelectionAuthority({
      hosts: [fleetHost(HOST, "remote"), fleetHost(SERVING_HOST, "remote")],
      savedPick: SERVING_HOST,
      readyComputers: [SERVING_HOST],
      pool: "disabled",
    });
    expect(selection.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: SERVING_HOST,
    });
    const { setLandingPlacementHostReader } =
      await import("@/lib/drafts/draft-local-edits");
    setLandingPlacementHostReader(() => HOST);
    stops.push(() => setLandingPlacementHostReader(null));

    const servingAnswer = deferred<void>();
    stops.push(() => servingAnswer.resolve(undefined));
    serving.beforeRetract = servingAnswer.promise;
    serving.rows.set(DRAFT, adoptedOffer(DRAFT, SERVING_HOST));
    placement.retractBlocked = true;
    await applyIncoming(sender, adoptedOffer(DRAFT, HOST));
    const send = await pressSend(sender, "epic-a", BOB, DRAFT);
    if (send.kind !== "send") throw new Error(send.reason);
    await send.send.settle("landed");
    sender.driveWithRetractHosts([serving]);

    await vi.waitFor(() =>
      expect(main.view().deliveries).toMatchObject([
        {
          draftId: DRAFT,
          final: true,
          deleteTarget: { hostId: HOST, accountId: BOB },
        },
      ]),
    );
    await vi.waitFor(() => expect(placement.deleteAttempts).toEqual([DRAFT]));
    await vi.waitFor(() => expect(placement.retractAttempts).toEqual([DRAFT]));
    await vi.waitFor(() => expect(serving.retractAttempts).toEqual([DRAFT]));
    expect(main.view().deliveries).toHaveLength(1);
    expect(serving.rows.has(DRAFT)).toBe(true);

    servingAnswer.resolve(undefined);
    await vi.waitFor(() => expect(main.view().deliveries).toEqual([]));
    expect(serving.rows.has(DRAFT)).toBe(false);
    expect(placement.retractAttempts).toEqual([DRAFT]);
    const saved: unknown = JSON.parse(
      await readFile(join(main.directory, "landing-sends.json"), "utf8"),
    );
    expect(saved).toMatchObject({
      body: { retirements: { entries: { [DRAFT]: {} } } },
    });
    expect(
      typeof (
        saved as {
          body: {
            retirements: {
              entries: Record<string, { hostDeleteConfirmedAt: unknown }>;
            };
          };
        }
      ).body.retirements.entries[DRAFT]?.hostDeleteConfirmedAt,
    ).toBe("number");
  });

  it("does not fall through to the serving peer when Clear overtakes a placement retract", async () => {
    const main = await startMain(null);
    const placement = new FakeHost();
    const serving = new FakeHost();
    serving.hostId = SERVING_HOST;
    placement.retractBlocked = true;
    const placementAnswer = deferred<void>();
    placement.beforeRetract = placementAnswer.promise;
    stops.push(() => placementAnswer.resolve(undefined));
    const sender = await openWindow(main, {
      id: "w1",
      userId: BOB,
      host: placement,
    });
    const { mountTestSelectionAuthority } =
      await import("@/lib/host/test-support/selection-authority-fixture");
    const selection = mountTestSelectionAuthority({
      hosts: [fleetHost(HOST, "remote"), fleetHost(SERVING_HOST, "remote")],
      savedPick: SERVING_HOST,
      readyComputers: [SERVING_HOST],
      pool: "disabled",
    });
    expect(selection.snapshot().servingPeer).toMatchObject({
      kind: "computer",
      hostId: SERVING_HOST,
    });
    const { setLandingPlacementHostReader } =
      await import("@/lib/drafts/draft-local-edits");
    setLandingPlacementHostReader(() => HOST);
    stops.push(() => setLandingPlacementHostReader(null));
    const { draftMirrorWriteSignal } =
      await import("@/lib/drafts/draft-mirror-write-lifetime");
    const lifetime = draftMirrorWriteSignal();
    serving.rows.set(DRAFT, adoptedOffer(DRAFT, SERVING_HOST));
    await applyIncoming(sender, adoptedOffer(DRAFT, HOST));
    const send = await pressSend(sender, "epic-a", BOB, DRAFT);
    if (send.kind !== "send") throw new Error(send.reason);
    await send.send.settle("landed");
    sender.driveWithRetractHosts([serving]);

    await vi.waitFor(() => expect(placement.retractAttempts).toEqual([DRAFT]));
    expect(serving.retractAttempts).toEqual([]);
    const clear = await landed(
      main.service.clear({ requestId: "clear-during-retract" }),
    );
    const { preferenceStorage } =
      await import("@/lib/persist/preference-storage");
    const changedClearRevision = vi
      .spyOn(preferenceStorage, "editClearRevision")
      .mockReturnValue(clear.revision);
    draftMirrorWriteSignal();
    changedClearRevision.mockRestore();
    expect(lifetime.aborted).toBe(true);
    placementAnswer.resolve(undefined);
    await elapse(0);

    expect(serving.retractAttempts).toEqual([]);
    expect(serving.rows.has(DRAFT)).toBe(true);
  });

  it("retracts through a same-account serving peer when the fleet owner has no dialable client", async () => {
    const main = await startMain(null);
    const placement = new FakeHost();
    placement.deleteDialable = false;
    const serving = new FakeHost();
    serving.hostId = SERVING_HOST;
    const sender = await openWindow(main, {
      id: "w1",
      userId: BOB,
      host: placement,
    });
    const { mountTestSelectionAuthority } =
      await import("@/lib/host/test-support/selection-authority-fixture");
    const selection = mountTestSelectionAuthority({
      hosts: [fleetHost(HOST, "remote"), fleetHost(SERVING_HOST, "remote")],
      savedPick: SERVING_HOST,
      readyComputers: [SERVING_HOST],
      pool: "disabled",
    });
    expect(selection.fleetComputers().map(({ hostId }) => hostId)).toContain(
      HOST,
    );
    expect(selection.snapshot().servingPeer).toMatchObject({
      kind: "computer",
      hostId: SERVING_HOST,
    });
    const { setLandingPlacementHostReader } =
      await import("@/lib/drafts/draft-local-edits");
    setLandingPlacementHostReader(() => HOST);
    stops.push(() => setLandingPlacementHostReader(null));
    const servingAnswer = deferred<void>();
    stops.push(() => servingAnswer.resolve(undefined));
    serving.beforeRetract = servingAnswer.promise;
    serving.rows.set(DRAFT, adoptedOffer(DRAFT, SERVING_HOST));
    await applyIncoming(sender, adoptedOffer(DRAFT, HOST));
    const send = await pressSend(sender, "epic-a", BOB, DRAFT);
    if (send.kind !== "send") throw new Error(send.reason);
    await send.send.settle("landed");
    sender.driveWithRetractHosts([serving]);

    await vi.waitFor(() => expect(serving.retractAttempts).toEqual([DRAFT]));
    expect(placement.deleteAttempts).toEqual([]);
    expect(placement.retractAttempts).toEqual([]);
    expect(main.view().deliveries).toHaveLength(1);
    expect(serving.rows.has(DRAFT)).toBe(true);

    servingAnswer.resolve(undefined);
    await vi.waitFor(() => expect(main.view().deliveries).toEqual([]));
    expect(serving.rows.has(DRAFT)).toBe(false);
    expect(main.store.retiredState(DRAFT)).toBe("retired");
  });

  it("the desktop driver retracts a replica Delete after sibling acknowledgment, without the legacy route", async () => {
    const main = await startMain(null);
    const legacyHost = new FakeHost();
    legacyHost.retractBlocked = true;
    const driverHost = new FakeHost();
    const retractAnswer = deferred<void>();
    stops.push(() => retractAnswer.resolve(undefined));
    driverHost.beforeRetract = retractAnswer.promise;
    driverHost.rows.set(DRAFT, adoptedOffer(DRAFT, "host-owner"));
    const sibling = await openWindow(main, {
      id: "w2",
      userId: BOB,
      host: legacyHost,
    });
    const window = await openWindow(main, {
      id: "w1",
      userId: BOB,
      host: legacyHost,
    });
    const localEdits = await import("@/lib/drafts/draft-local-edits");
    const notifyDelete = vi.spyOn(localEdits, "notifyDraftLocalDelete");
    stops.push(() => notifyDelete.mockRestore());
    const offer = adoptedOffer(DRAFT, "host-owner");
    window.bindMirror();
    window.mirror.bindLandingAdoptionHost(HOST);
    await applyIncoming(window, offer);
    expect(shownDrafts(window)).toEqual([DRAFT]);
    expect(window.mirror.draftMirrorSessionCountForTests()).toBe(1);
    expect(
      window.drafts.useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === DRAFT),
    ).toMatchObject({ origin: "replica", adoption: { state: "adopted" } });
    expect(main.view().deliveries).toEqual([]);
    main.hold("w2");
    const stopAcknowledgmentDriver = window.drive();

    window.drafts.deleteLandingDraftOnHost(DRAFT, HOST);
    await vi.waitFor(() =>
      expect(main.view().deliveries).toMatchObject([
        {
          draftId: DRAFT,
          deleteTarget: { hostId: HOST, accountId: BOB, retract: true },
        },
      ]),
    );
    expect(legacyHost.deleteAttempts).toEqual([]);
    expect(legacyHost.retractAttempts).toEqual([]);
    expect(driverHost.retractAttempts).toEqual([]);
    expect(main.view().deliveries).toHaveLength(1);

    main.deliver("w2");
    sibling.port.readLandingSendStamps();
    sibling.drive();
    await vi.waitFor(() =>
      expect(main.view().deliveries).toMatchObject([{ final: true }]),
    );
    await elapse(1);
    expect(notifyDelete).not.toHaveBeenCalled();
    expect(legacyHost.deleteAttempts).toEqual([]);
    expect(legacyHost.retractAttempts).toEqual([]);
    stopAcknowledgmentDriver();
    window.mirror.releaseDraftMirrorSession(HOST);
    window.port.readLandingSendStamps();
    expect(
      window.port.useLandingSendStamps.getState().view?.deliveries,
    ).toMatchObject([
      { final: true, deleteTarget: { hostId: HOST, retract: true } },
    ]);
    window.driveWithRetractHosts([driverHost]);
    await vi.waitFor(() => expect(driverHost.retractAttempts).toEqual([DRAFT]));
    expect(legacyHost.deleteAttempts).toEqual([]);
    expect(legacyHost.retractAttempts).toEqual([]);
    expect(main.view().deliveries).toHaveLength(1);

    retractAnswer.resolve(undefined);
    await vi.waitFor(() => expect(main.view().deliveries).toEqual([]));
    expect(driverHost.rows.has(DRAFT)).toBe(false);
    expect(driverHost.retractAttempts).toEqual([DRAFT]);
  });

  it.each(["no mirror write", "mirror write after Send"] as const)(
    "settles a new draft using main's publication evidence (%s)",
    async (publication) => {
      const main = await startMain(null);
      const host = new FakeHost();
      const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
      const id = sender.drafts.useLandingDraftStore
        .getState()
        .createDraft(null);
      await writeDraft(sender, id, "ship it");
      const send = await pressSend(sender, "epic-a", ALICE, id);
      if (send.kind !== "send") throw new Error(send.reason);

      if (publication === "mirror write after Send") {
        sender.bindMirror();
        sender.mirror.bindLandingAdoptionHost(HOST);
        await vi.waitFor(() => expect(host.rows.has(id)).toBe(true));
      }
      await send.send.land(() => send.send.dropAsSent());
      sender.driveWithoutMirror();
      await vi.waitFor(() => expect(main.view().deliveries).toEqual([]));
      expect(host.rows.has(id)).toBe(false);
      expect(host.deleteAttempts).toEqual(
        publication === "no mirror write" ? [] : [id],
      );
      const confirmedAt: unknown = expect.any(Number);
      expect(
        JSON.parse(
          await readFile(join(main.directory, "landing-sends.json"), "utf8"),
        ),
      ).toMatchObject({
        body: {
          retirements: {
            entries: { [id]: { hostDeleteConfirmedAt: confirmedAt } },
          },
        },
      });
    },
  );

  it("learns the owner's route for a moved successor sent before its host echo", async () => {
    const main = await startMain(null);
    const host = new FakeHost();
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    const destination = await openWindow(main, {
      id: "w2",
      userId: ALICE,
      host,
    });
    await writeDraft(sender, "predecessor", "older text");
    expect(
      sender.drafts.useLandingDraftStore
        .getState()
        .forkDraft("predecessor", DRAFT),
    ).toBe(true);
    await landed(sender.drafts.flushLandingDraftProjection());
    const moved = main.windows.moveLandingDraft("w1", "w2", DRAFT);
    if (moved === null) throw new Error("expected a transfer");
    await landed(moved.accepted);
    const send = await pressSend(destination, "epic-a", ALICE, DRAFT);
    if (send.kind !== "send") throw new Error(send.reason);
    await send.send.settle("landed");
    send.send.dropAsSent();
    const owner = "successor-owner";
    await applyIncoming(destination, {
      ...adoptedOffer(DRAFT, owner),
      supersedes: "predecessor",
    });
    expect(main.view().deliveries).toMatchObject([
      { draftId: DRAFT, deleteTarget: { hostId: owner, accountId: ALICE } },
    ]);
    expect(shownDrafts(destination)).not.toContain(DRAFT);
  });

  it.each([
    "with a mirror",
    "without a mirror",
    "client late",
    "index late",
  ] as const)(
    "confirms three saved deliveries after the same-account retract answer (%s)",
    async (routing) => {
      const ids = ["c64b05c8", "1db3501c", "790eab69"];
      const host = new FakeHost();
      host.deleteErrors.set(ids[0], "No such row");
      host.deleteErrors.set(ids[1], "Draft not found.");
      const main = await startMain(null);
      const sender = await openWindow(main, { id: "w1", userId: BOB, host });
      for (const id of ids) {
        await applyIncoming(sender, adoptedOffer(id, HOST));
        await writeDraft(sender, id, "delivered earlier");
        const send = await pressSend(sender, "epic-" + id, BOB, id);
        if (send.kind !== "send") throw new Error(send.reason);
        await send.send.settle("landed");
      }
      expect(main.view().deliveries).toHaveLength(ids.length);
      await landed(main.close());
      mains.splice(mains.indexOf(main), 1);

      const restoreIndex =
        routing === "index late" ? await holdImportIndex(main.directory) : null;
      const relaunched = await startMain(main.directory);
      const hostClient =
        routing === "client late" ? heldHostClient() : undefined;
      const after = await openWindow(relaunched, {
        id: "w1",
        userId: BOB,
        host,
        ...(hostClient === undefined ? {} : { hostClient }),
      });
      const { setLandingPlacementHostReader } =
        await import("@/lib/drafts/draft-local-edits");
      setLandingPlacementHostReader(() => HOST);
      stops.push(() => setLandingPlacementHostReader(null));
      if (routing === "with a mirror") {
        after.bindMirror();
      }
      after.driveWithRetractRoute();
      if (hostClient !== undefined) {
        await vi.waitFor(() =>
          expect(relaunched.view().deliveries.every(({ final }) => final)).toBe(
            true,
          ),
        );
        expect(relaunched.view().deliveries).toHaveLength(ids.length);
        expect(host.deleteAttempts).toEqual([]);
        hostClient.open();
      }
      if (restoreIndex !== null) {
        expect(relaunched.view().deliveries).toEqual([]);
        await elapse(1_000);
        expect(host.deleteAttempts).toEqual([]);
        await restoreIndex();
        await landed(relaunched.service.flush());
      }
      await vi.waitFor(() => expect(relaunched.view().deliveries).toEqual([]));
      expect(host.deleteAttempts).toEqual(ids);
      expect(host.retractAttempts).toEqual(ids);
      expect(relaunched.view().retiredDraftIds).toEqual(ids);
      const saved = await readFile(
        join(relaunched.directory, "landing-sends.json"),
        "utf8",
      );
      expect(saved).not.toContain("accountId");
      const confirmedAt: unknown = expect.any(Number);
      expect(JSON.parse(saved)).toMatchObject({
        body: {
          deliveries: [],
          retirements: {
            entries: Object.fromEntries(
              ids.map((id) => [id, { hostDeleteConfirmedAt: confirmedAt }]),
            ),
          },
        },
      });
      expect(shownDrafts(after)).toEqual([]);
    },
  );

  it("rejects the re-offered draft after signing back in and confirms its outstanding host delete", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const entry = { ...mockLocalHostEntry, hostId: HOST };
    let requester: HostRequester<HostRpcRegistry> | null = null;
    let binding: HostStreamClientBinding | null = null;
    const mocks = [
      "@/hooks/host/use-composer-surface-host-pin",
      "@/hooks/host/use-effective-host-id",
      "@/hooks/host/use-host-client-for-host-id",
      "@/hooks/host/use-host-stream-client-for",
      "@/hooks/host/use-host-supports-method",
      "@/hooks/host/use-reactive-host-readiness",
      "@/lib/host/stream-auth-revalidator",
    ];
    vi.doMock("@/hooks/host/use-composer-surface-host-pin", () => ({
      useComposerSurfaceHostPin: () => ({ honoredSelection: null }),
    }));
    vi.doMock("@/hooks/host/use-effective-host-id", async (importOriginal) => ({
      ...(await importOriginal<
        typeof import("@/hooks/host/use-effective-host-id")
      >()),
      useDerivedEffectiveHostId: () => (requester === null ? null : HOST),
    }));
    vi.doMock("@/hooks/host/use-host-client-for-host-id", () => ({
      useHostClientForHostId: () => requester,
      useHostDirectoryEntryForHostId: () => entry,
    }));
    vi.doMock("@/hooks/host/use-host-stream-client-for", () => ({
      useHostStreamClientBindingFor: () => binding,
    }));
    vi.doMock("@/hooks/host/use-host-supports-method", () => ({
      useHostMethodSupport: () => true,
    }));
    vi.doMock("@/hooks/host/use-reactive-host-readiness", () => ({
      useReactiveHostReadiness: () => ({ isReady: requester !== null }),
    }));
    vi.doMock("@/lib/host/stream-auth-revalidator", () => ({
      useStreamAuthRevalidator: () => null,
    }));
    stops.push(() => {
      for (const name of mocks) vi.doUnmock(name);
    });

    const renderer = await openWindow(main, { id: "w1", userId: ALICE, host });
    const client = host.mirrorClient(ALICE, {
      messenger:
        await import("@traycer-clients/shared/host-transport/host-messenger"),
      client: await import("@traycer-clients/shared/host-client/host-client"),
      mock: await import("@traycer-clients/shared/host-client/mock/mock-host-messenger"),
    });
    stops.push(client.dispose);
    const { FakeStreamClient } =
      await import("@traycer-clients/shared/host-transport/__testing__/fake-stream-client");
    const { remoteAwareOwnerIdentity } =
      await import("@/lib/host/transport-key");
    const ownerKey = remoteAwareOwnerIdentity(entry, ALICE);
    function bindStream(stream: InstanceType<typeof FakeStreamClient>): void {
      binding = {
        client: stream,
        transportKey: ownerKey,
        pin: () => undefined,
        unpin: () => undefined,
      };
    }

    const { act, render } = await import("@testing-library/react/pure");
    const { createElement } = await import("react");
    const { QueryClientProvider } = await import("@tanstack/react-query");
    const { LandingDraftMirrorMount } =
      await import("@/hooks/drafts/use-landing-draft-mirror");
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const tree = () =>
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(LandingDraftMirrorMount),
      );
    const offer = adoptedOffer(DRAFT, HOST);
    host.rows.set(DRAFT, offer);
    requester = client.requester;
    const firstStream = new FakeStreamClient(true);
    bindStream(firstStream);
    const rendered = render(tree());
    stops.push(() => {
      rendered.unmount();
      queryClient.clear();
    });

    await act(() => elapse(renderer.mirror.LANDING_APPLY_WINDOW_MS));
    expect(firstStream.sessions).toHaveLength(1);
    expect(shownDrafts(renderer)).toEqual([DRAFT]);
    await writeDraft(renderer, DRAFT, "ship it");
    host.deleteBlocked = true;
    const initialDelete = Promise.withResolvers<string>();
    host.onDeleteAttempt = initialDelete.resolve;
    renderer.drive();
    const sent = await pressSend(renderer, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send") throw new Error(sent.reason);
    expect(await sent.send.settle("landed")).toBe("settled");
    await elapse(SETTLE_RETRY_MS);
    expect(await landed(initialDelete.promise)).toBe(DRAFT);

    const stop = main.service.onAccountRetirementCleanup((hash, fence) =>
      main.store.retireAccount(hash, fence),
    );
    stops.push(stop);
    await landed(
      main.service.retireAccount({
        requestId: "sign-out-a",
        accountId: ALICE,
        accepted: () => undefined,
      }),
    );
    act(() => {
      client.setOwner(null);
      binding = null;
      requester = null;
      renderer.auth.useAuthStore.getState().setCommittedSignOutDisplay();
      rendered.rerender(tree());
    });
    expect(firstStream.sessions[0]?.closed).toBe(true);
    const rejectReoffer = vi.spyOn(
      renderer.port,
      "resolveDeliveredLandingDraftDelete",
    );
    stops.push(() => rejectReoffer.mockRestore());
    const displayedAfterSignOut: string[][] = [];
    stops.push(
      renderer.drafts.useLandingDraftStore.subscribe(({ drafts }) =>
        displayedAfterSignOut.push(drafts.map(({ id }) => id)),
      ),
    );
    const signedOutDeletes = host.deleteAttempts.length;
    const signedOutLists = host.listCalls;
    await elapse(SETTLE_RETRY_MS);
    expect(host.deleteAttempts).toHaveLength(signedOutDeletes);
    expect(host.listCalls).toBe(signedOutLists);
    expect(host.rows.get(DRAFT)).toEqual(offer);

    act(() => {
      renderer.auth.useAuthStore
        .getState()
        .setSignedIn(
          { userId: ALICE, userName: ALICE, email: ALICE + "@x.test" },
          { userId: ALICE, username: ALICE },
          [],
        );
      requester = client.requester;
      rendered.rerender(tree());
    });
    expect(host.listCalls).toBe(signedOutLists);
    const secondStream = new FakeStreamClient(true);
    act(() => {
      client.setOwner(ALICE);
      bindStream(secondStream);
      rendered.rerender(tree());
    });
    await act(() => elapse(renderer.mirror.LANDING_APPLY_WINDOW_MS));
    expect(secondStream.sessions).toHaveLength(1);
    expect(host.listCalls).toBeGreaterThan(signedOutLists);
    expect(rejectReoffer).toHaveBeenCalledWith(DRAFT, {
      accountId: ALICE,
      hostId: HOST,
    });
    expect(shownDrafts(renderer)).toEqual([]);
    expect(displayedAfterSignOut.flat()).not.toContain(DRAFT);
    expect(host.rows.get(DRAFT)).toEqual(offer);
    const snapshotWhileBlocked = main.view();
    expect(snapshotWhileBlocked.deliveries).toMatchObject([
      { draftId: DRAFT, deleteTarget: { accountId: ALICE, hostId: HOST } },
    ]);

    const drained = Promise.withResolvers<void>();
    stops.push(
      renderer.port.useLandingSendStamps.subscribe(({ view }) => {
        if (view?.deliveries.length === 0) drained.resolve();
      }),
    );
    host.deleteBlocked = false;
    await elapse(30_000);
    await landed(drained.promise);
    expect(main.view().deliveries).toEqual([]);
    expect(host.deleteAttempts.length).toBeGreaterThan(signedOutDeletes);
    expect(host.rows.has(DRAFT)).toBe(false);
    expect(main.store.retiredState(DRAFT)).toBe("retired");
    expect(shownDrafts(renderer)).toEqual([]);
    const durable: unknown = JSON.parse(
      await readFile(join(main.directory, "landing-sends.json"), "utf8"),
    );
    const confirmedAt: unknown = expect.any(Number);
    expect(durable).toMatchObject({
      body: {
        deliveries: [],
        retirements: {
          entries: { [DRAFT]: { hostDeleteConfirmedAt: confirmedAt } },
        },
      },
    });
  });

  it("commits an ordinary discard before removal and retries its owning host after Clear", async () => {
    const host = new FakeHost();
    const first = await startMain(null);
    const window = await openWindow(first, { id: "w1", userId: ALICE, host });
    const sibling = await openWindow(first, { id: "w2", userId: ALICE, host });
    const offer = adoptedOffer(DRAFT, HOST);
    host.rows.set(DRAFT, offer);
    await applyIncoming(window, offer);
    await applyIncoming(sibling, offer);
    await landed(window.drafts.flushLandingDraftProjection());
    await landed(sibling.drafts.flushLandingDraftProjection());
    first.hold("w2");
    window.drafts.useLandingDraftStore.getState().deleteDraft(DRAFT);
    expect(first.store.retiredState(DRAFT)).toBe("retired");
    expect(shownDrafts(window)).toEqual([]);
    expect(first.windows.landingProjection("w2").landingDrafts).toEqual([]);
    await landed(first.service.clear({ requestId: "clear after discard" }));
    first.stop();
    mains.splice(mains.indexOf(first), 1);

    const main = await startMain(first.directory);
    const reloaded = await openWindow(main, { id: "w1", userId: ALICE, host });
    expect(host.rows.has(DRAFT)).toBe(true);
    reloaded.bindMirror();
    reloaded.driveWithRetractRoute();
    await vi.waitFor(() => expect(host.rows.has(DRAFT)).toBe(false));
    await applyIncoming(reloaded, offer);
    expect(shownDrafts(reloaded)).toEqual([]);
  });

  it("records a create delivered after Clear and keeps the other account drafts", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(sender, DRAFT, "ship it");
    host.rows.set(DRAFT, adoptedOffer(DRAFT, HOST));
    const other = "unsent-account-draft";
    host.rows.set(other, adoptedOffer(other, HOST));
    const send = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (send.kind !== "send") throw new Error(send.reason);
    await landed(main.service.clear({ requestId: "clear-while-held" }));
    expect(main.stamps()).toEqual({});

    expect(await send.send.settle("landed")).toBe("stale");
    expect(main.view().deliveries).toMatchObject([{ draftId: DRAFT }]);
    await landed(main.service.clear({ requestId: "clear-before-delete" }));
    sender.bindMirror();
    sender.drive();
    await vi.waitFor(() => expect(main.view().deliveries).toEqual([]));
    expect([...host.rows.keys()]).toEqual([other]);
    expect(shownDrafts(sender)).toEqual([other]);
  });

  it("rejects a host mirror upsert before the receiving window hears the delivery", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
    await writeDraft(sender, DRAFT, "ship it");
    const send = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (send.kind !== "send") throw new Error(send.reason);
    main.hold("w2");
    await send.send.settle("landed");

    await applyIncoming(sibling, adoptedOffer(DRAFT, HOST));
    expect(shownDrafts(sibling)).toEqual([]);
  });

  it("does not turn a sibling's older host mirror into a fresh sendable draft", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
    const offer = adoptedOffer(DRAFT, HOST);
    if (offer.kind !== "landing") throw new Error("not a landing draft");
    await applyIncoming(sibling, offer);
    await landed(sibling.drafts.flushLandingDraftProjection());
    await applyIncoming(sender, {
      ...offer,
      revision: 5,
      portable: { ...offer.portable, content: doc("final text that was sent") },
    });
    await landed(sender.drafts.flushLandingDraftProjection());
    expect(textOf(sibling, DRAFT)).toEqual(offer.portable.content);
    const sent = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send") throw new Error(sent.reason);
    expect(await sent.send.settle("landed")).toBe("settled");
    sent.send.dropAsSent();
    await landed(main.disk.flush());
    await elapse(0);
    const persisted = main.windows.get("w2").landingDrafts;
    const successor = persisted.at(0)?.id;
    const admission =
      successor === undefined
        ? null
        : (await pressSend(sibling, "epic-duplicate", ALICE, successor)).kind;
    expect({
      persisted: persisted.map(({ content }) => content),
      shown: shownDrafts(sibling),
      admission,
    }).toEqual({ persisted: [], shown: [], admission: null });
  });

  it("consumes the host row when a clear-spared create lands just before the deadline", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    const offer = adoptedOffer(DRAFT, HOST);
    await applyIncoming(sender, offer);
    await landed(sender.drafts.flushLandingDraftProjection());
    const sent = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send") throw new Error(sent.reason);
    const createSignal = sender.held.landingSendDeadlineSignal("epic-a");
    expect(createSignal).toBeDefined();
    await main.service.clear({ requestId: "clear-before-the-host-answer" });
    expect(main.view().clearedStamps[DRAFT]?.epicId).toBe("epic-a");
    sender.drive();
    await elapse(DEADLINE_MS - 1);
    expect(host.asked).toEqual([]);
    expect(createSignal?.aborted).toBe(false);
    host.epics.add("epic-a");
    expect(await sent.send.settle("landed")).toBe("stale");
    expect(main.view().deliveries).toMatchObject([{ draftId: DRAFT }]);
    await landed(main.close());
    mains.splice(mains.indexOf(main), 1);
    const restarted = await startMain(main.directory);
    const after = await openWindow(restarted, {
      id: "w1",
      userId: ALICE,
      host,
    });
    await applyIncoming(after, offer);
    const repeat = await pressSend(after, "epic-duplicate", ALICE, DRAFT);
    expect({ shown: shownDrafts(after), admission: repeat.kind }).toEqual({
      shown: [],
      admission: "refused",
    });
  });

  it.each(["prepare", "restore"] as const)(
    "refuses a cached saved draft through %s while its delivery notice is held",
    async (entryPoint) => {
      const host = new FakeHost();
      const main = await startMain(null);
      const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
      const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
      const saved = await import("@/lib/tab-recovery/saved-draft");
      const { tabCommandCoordinator } =
        await import("@/stores/tabs/tab-command-coordinator");
      await writeDraft(sender, DRAFT, "ship it");
      await writeDraft(sibling, DRAFT, "ship it");
      sibling.drafts.useLandingDraftStore.getState().closeDraft(DRAFT);
      await landed(sibling.drafts.flushLandingDraftProjection());
      const sent = await pressSend(sender, "epic-a", ALICE, DRAFT);
      if (sent.kind !== "send") throw new Error(sent.reason);
      main.hold("w2");
      expect(await sent.send.settle("landed")).toBe("settled");

      const item = {
        kind: "draft" as const,
        draftId: DRAFT,
        hostId: null,
        index: 0,
      };
      if (entryPoint === "prepare") {
        await expect(saved.prepareSavedDraft(item, () => true)).resolves.toBe(
          false,
        );
      } else {
        tabCommandCoordinator.restoreClosedHeaderTabs([item], null);
        const row = sibling.drafts.useLandingDraftStore
          .getState()
          .drafts.find(({ id }) => id === DRAFT);
        expect(row?.closed).toBe(true);
      }
    },
  );

  it("does not publish a stale window restore when Clear overtakes ledger recovery", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(window, DRAFT, "saved before Clear");
    const fault = vi.spyOn(main.fs, "readFile").mockImplementationOnce(() => {
      throw Object.assign(new Error("read denied"), { code: "EIO" });
    });
    main.store.load();
    fault.mockRestore();
    expect(main.store.retirementReady()).toBe(false);
    const restored: string[] = [];
    const onSnapshot = (change: {
      readonly snapshot: {
        readonly landingDraftsRestored?: readonly string[] | undefined;
      };
    }): void => {
      restored.push(...(change.snapshot.landingDraftsRestored ?? []));
    };
    main.windows.on("change", onSnapshot);
    try {
      await landed(main.service.clear({ requestId: "clear during recovery" }));
      expect(restored).toEqual([]);
      main.clock.advance(1_000);
      expect(main.store.retirementReady()).toBe(true);
      expect(main.windows.landingProjection("w1").landingDrafts).toEqual([]);
      expect(restored).toEqual([]);
    } finally {
      main.windows.off("change", onSnapshot);
    }
  });

  it("withholds saved rows and projects a fresh draft while the ledger cannot be read", async () => {
    const host = new FakeHost();
    const first = await startMain(null);
    await landed(first.service.clear({ requestId: "initialize ledger" }));
    const previous = await openWindow(first, { id: "w1", userId: ALICE, host });
    await writeDraft(previous, DRAFT, "persisted draft");
    await landed(first.close());
    mains.splice(mains.indexOf(first), 1);
    const path = join(first.directory, "landing-sends.json");
    await rename(path, `${path}.saved`);
    await mkdir(path);
    const main = await startMain(first.directory);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    expect(main.windows.get("w1").landingDrafts).toEqual([]);
    await landed(main.windows.update("w1", { landingDrafts: [] }));
    const fresh = window.drafts.useLandingDraftStore
      .getState()
      .createDraft(null);
    await landed(window.drafts.flushLandingDraftProjection());
    expect(shownDrafts(window)).toEqual([fresh]);
    expect(main.windows.get("w1").landingDrafts.map(({ id }) => id)).toEqual([
      fresh,
    ]);
    await rmdir(path);
    await rename(`${path}.saved`, path);
    main.clock.advance(1_000);
    await vi.waitFor(() =>
      expect(shownDrafts(window)).toEqual(
        expect.arrayContaining([DRAFT, fresh]),
      ),
    );
  });

  it("retries host-only drafts when landing-sends becomes readable and still refuses a delivered row", async () => {
    const host = new FakeHost();
    const initial = await startMain(null);
    const sender = await openWindow(initial, { id: "w1", userId: ALICE, host });
    await writeDraft(sender, DRAFT, "ship it");
    const sent = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send") throw new Error(sent.reason);
    await sent.send.settle("landed");
    await landed(initial.close());
    mains.splice(mains.indexOf(initial), 1);

    const stampFile = join(initial.directory, "landing-sends.json");
    await rename(stampFile, `${stampFile}.saved`);
    await mkdir(stampFile);
    const main = await startMain(initial.directory);
    const unsent = "host-only-unsent";
    host.rows.set(DRAFT, adoptedOffer(DRAFT, HOST));
    host.rows.set(unsent, adoptedOffer(unsent, HOST));
    const window = await openWindow(main, { id: "w2", userId: ALICE, host });
    window.bindMirror();
    await vi.waitFor(() => expect(host.listCalls).toBeGreaterThan(0));
    expect(shownDrafts(window)).toEqual([]);

    await rmdir(stampFile);
    await rename(`${stampFile}.saved`, stampFile);
    main.clock.advance(1_000);
    await vi.waitFor(() => expect(shownDrafts(window)).toEqual([unsent]));
    expect(host.deleteAttempts).toEqual([]);
  });

  it("unlocks an account draft at the end of the lookup window when the host cannot confirm absence", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    const offer = adoptedOffer(DRAFT, HOST);
    await applyIncoming(sender, offer);
    await landed(sender.drafts.flushLandingDraftProjection());
    const initial = await pressSend(sender, "epic-never-created", ALICE, DRAFT);
    if (initial.kind !== "send") throw new Error(initial.reason);
    await landed(main.service.clear({ requestId: "clear-before-the-create" }));
    await landed(main.close());
    mains.splice(mains.indexOf(main), 1);

    const restarted = await startMain(main.directory);
    const w = await openWindow(restarted, { id: "w1", userId: ALICE, host });
    await applyIncoming(w, offer);
    host.reachable = false;
    w.drive();
    await elapse(DEADLINE_MS + 1_000);
    expect(restarted.view().clearedStamps).toEqual({});

    host.reachable = true;
    await elapse(SETTLE_RETRY_MS);
    expect(host.asked).toEqual([]);
    expect(shownDrafts(w)).toContain(DRAFT);
    expect(await pressSend(w, "epic-next", ALICE, DRAFT)).toMatchObject({
      kind: "send",
    });
  });

  it("retains a real sibling edit when the host ack for it arrives between Send and delivery", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
    const offer = adoptedOffer(DRAFT, HOST);
    if (offer.kind !== "landing") throw new Error("not a landing draft");
    await applyIncoming(sender, offer);
    await applyIncoming(sibling, offer);
    await landed(sender.drafts.flushLandingDraftProjection());
    await landed(sibling.drafts.flushLandingDraftProjection());
    const sent = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send") throw new Error(sent.reason);

    await writeDraft(sibling, DRAFT, "new unsent text");
    expect(main.windows.get("w2").landingDrafts[0]?.localContentEdit).toBe(
      true,
    );
    const edit = sibling.drafts.useLandingDraftStore
      .getState()
      .drafts.find(({ id }) => id === DRAFT);
    if (edit === undefined) throw new Error("missing edit");
    sibling.drafts.landingDraftRememberSynced(DRAFT, 5, edit.generation, HOST);
    await applyIncoming(sibling, {
      ...offer,
      revision: 5,
      portable: { ...offer.portable, content: doc("new unsent text") },
    });
    await landed(sibling.drafts.flushLandingDraftProjection());
    expect(main.windows.get("w2").landingDrafts[0]?.content).toEqual(
      doc("new unsent text"),
    );
    expect(await sent.send.settle("landed")).toBe("settled");
    await landed(main.disk.flush());
    await elapse(0);
    const replacement = main.windows.get("w2").landingDrafts.at(0);
    expect(replacement?.content).toEqual(doc("new unsent text"));
    expect(replacement?.id).not.toBe(DRAFT);
  });

  it("keeps recent-tab recovery when the delivery ledger is temporarily unreadable", async () => {
    const host = new FakeHost();
    const first = await startMain(null);
    const closed = await openWindow(first, { id: "w1", userId: ALICE, host });
    await writeDraft(closed, DRAFT, "keep this");
    closed.drafts.useLandingDraftStore.getState().closeDraft(DRAFT);
    const deliveredId = "already-delivered";
    await writeDraft(closed, deliveredId, "send this");
    const send = await pressSend(closed, "epic-delivered", ALICE, deliveredId);
    if (send.kind !== "send") throw new Error(send.reason);
    await send.send.settle("landed");
    await landed(first.close());
    mains.splice(mains.indexOf(first), 1);
    const path = join(first.directory, "landing-sends.json");
    await rename(path, `${path}.saved`);
    await mkdir(path);
    const main = await startMain(first.directory);
    const reopened = await openWindow(main, { id: "w1", userId: ALICE, host });
    const history = await import("@/lib/tab-recovery/history");
    const { reopenClosedTab } = await import("@/lib/tab-recovery/reopen");
    const latest = {
      kind: "draft" as const,
      draftId: DRAFT,
      hostId: null,
      index: 0,
    };
    history.useTabRecoveryHistory.setState({
      ready: true,
      entries: [
        {
          kind: "header",
          id: "saved",
          items: [latest, { ...latest, draftId: deliveredId, index: 1 }],
          bulk: true,
        },
      ],
    });
    const router = {
      getPathname: () => "/",
      navigateHome: vi.fn(),
      navigateSettings: vi.fn(),
      navigateToEpic: vi.fn(),
      navigateToEpicTab: vi.fn(),
      navigateToEpicList: vi.fn(),
      navigateSettingsSection: vi.fn(),
      navigateToTabIntent: vi.fn(),
      goBack: vi.fn(),
      goForward: vi.fn(),
      isHistoryNavAvailable: () => false,
      canGoBack: () => false,
      canGoForward: () => false,
    };
    await reopenClosedTab(router);
    expect(history.useTabRecoveryHistory.getState().entries).toMatchObject([
      { id: "saved", items: [{ draftId: DRAFT }, { draftId: deliveredId }] },
    ]);

    await rmdir(path);
    await rename(`${path}.saved`, path);
    main.clock.advance(1_000);
    await reopenClosedTab(router);
    expect(history.useTabRecoveryHistory.getState().entries).toEqual([]);
    expect(
      reopened.drafts.useLandingDraftStore.getState().drafts,
    ).toMatchObject([{ id: DRAFT, closed: false }]);
  });

  it.each(["reload", "process loss"])(
    "unlocks a confirmed-absent cleared send after renderer %s",
    async (end) => {
      const host = new FakeHost();
      const main = await startMain(null);
      const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
      const offer = adoptedOffer(DRAFT, HOST);
      await applyIncoming(sender, offer);
      await landed(sender.drafts.flushLandingDraftProjection());
      const initial = await pressSend(
        sender,
        "epic-never-created",
        ALICE,
        DRAFT,
      );
      if (initial.kind !== "send") throw new Error(initial.reason);
      await landed(
        main.service.clear({ requestId: "clear-before-the-create" }),
      );
      sender.drafts.setLandingDraftDesktopProjectionBridge(null);

      // Either replace the document in the same window or lose its process.
      // In the latter case the dead window remains registered during recovery.
      if (end === "process loss") main.loseRenderer("w1");
      const reloaded = await openWindow(main, {
        id: end === "reload" ? "w1" : "w2",
        userId: ALICE,
        host,
      });
      await applyIncoming(reloaded, offer);
      reloaded.drive();
      await elapse(DEADLINE_MS + 10_000);
      expect(host.asked).toContain("epic-never-created");
      expect(shownDrafts(reloaded)).toContain(DRAFT);
      expect(
        await pressSend(reloaded, "epic-next", ALICE, DRAFT),
      ).toMatchObject({
        kind: "send",
      });
    },
  );

  it("keeps a host-acknowledged sibling edit made after Send when the wall clock steps back", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
    const offer = adoptedOffer(DRAFT, HOST);
    await applyIncoming(sender, offer);
    await applyIncoming(sibling, offer);
    await landed(sender.drafts.flushLandingDraftProjection());
    await landed(sibling.drafts.flushLandingDraftProjection());
    const sent = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send") throw new Error(sent.reason);
    vi.setSystemTime(Date.now() - 1_000);

    sibling.drafts.useLandingDraftStore
      .getState()
      .setDraftContent(DRAFT, doc("new unsent text"), null);
    const edit = sibling.drafts.useLandingDraftStore
      .getState()
      .drafts.find(({ id }) => id === DRAFT);
    if (edit === undefined) throw new Error("missing edit");
    sibling.drafts.landingDraftRememberSynced(DRAFT, 5, edit.generation, HOST);
    await landed(sibling.drafts.flushLandingDraftProjection());
    expect(main.windows.get("w2").landingDrafts[0]?.content).toEqual(
      doc("new unsent text"),
    );
    expect(await sent.send.settle("landed")).toBe("settled");
    await landed(main.disk.flush());
    await elapse(0);
    expect(
      main.windows.get("w2").landingDrafts.map(({ content }) => content),
    ).toEqual([doc("new unsent text")]);
  });

  it("hides cached tabs and inventory during an uncertain delivery and shows only live rows on recovery", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
    const inventory = await import("@/lib/drafts/draft-inventory");
    const healthyId = "healthy";
    await writeDraft(sender, DRAFT, "ship it");
    await writeDraft(sibling, DRAFT, "ship it");
    await writeDraft(sibling, healthyId, "keep it");
    const sent = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send" || sent.send.stamp === null)
      throw new Error("not stamped");

    const presented = (): { tabs: string[]; draftRows: string[] } => {
      const landing = sibling.drafts.useLandingDraftStore.getState().drafts;
      return {
        tabs: landing
          .filter(sibling.drafts.isOpenLandingDraft)
          .map(({ id }) => id),
        draftRows: inventory
          .listDraftInventory({
            landing,
            scope: { surface: "landing", activeDraftId: null },
            filter: "current",
            composer: {},
            newChat: {},
            openChatDraftKeys: new Set(),
            liveSessionHostIds: new Set(),
          })
          .map(({ id }) => id),
      };
    };
    // Writing the second draft closed the first on this device, which stays a
    // Drafts row.
    expect(presented()).toEqual({
      tabs: [healthyId],
      draftRows: [DRAFT, healthyId],
    });
    const observed: boolean[] = [];
    const stop = sibling.port.useLandingSendStamps.subscribe(({ view }) => {
      observed.push(view !== null);
    });
    try {
      const fault = vi
        .spyOn(main.fs, "syncDirectory")
        .mockImplementation(() => {
          throw Object.assign(new Error("directory sync failed"), {
            code: "EIO",
          });
        });
      try {
        expect(
          sender.port.settleLandingSend({
            draftId: DRAFT,
            stamp: sent.send.stamp,
            outcome: "landed",
          }),
        ).toBe("unavailable");
        expect(observed).toEqual([false]);
        expect(presented()).toEqual({ tabs: [], draftRows: [] });
        expect(textOf(sibling, healthyId)).toEqual(doc("keep it"));
        expect(sibling.mirror.captureLocalOrdinaryDraft(healthyId)).toBeNull();
      } finally {
        fault.mockRestore();
      }

      main.clock.advance(1_000);
      expect(observed).toEqual([false, true]);
      expect(presented()).toEqual({
        tabs: [healthyId],
        draftRows: [healthyId],
      });
    } finally {
      stop();
    }
  });

  it("keeps a host-confirmed send held when its answer first arrives during another send's ledger hold", async () => {
    const main = await startMain(null);
    const host = new FakeHost();
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    const otherId = "awaiting-landed-answer";
    await writeDraft(sender, DRAFT, "first send");
    await writeDraft(sender, otherId, "second send");
    const first = await pressSend(sender, "epic-first", ALICE, DRAFT);
    const second = await pressSend(sender, "epic-second", ALICE, otherId);
    if (
      first.kind !== "send" ||
      first.send.stamp === null ||
      second.kind !== "send" ||
      second.send.stamp === null
    )
      throw new Error("expected real desktop stamps");
    const fault = vi.spyOn(main.fs, "syncDirectory").mockImplementation(() => {
      throw Object.assign(new Error("directory sync failed"), { code: "EIO" });
    });
    try {
      expect(
        sender.port.settleLandingSend({
          draftId: DRAFT,
          stamp: first.send.stamp,
          outcome: "landed",
        }),
      ).toBe("unavailable");
      expect(
        sender.port.settleLandingSend({
          draftId: otherId,
          stamp: second.send.stamp,
          outcome: "landed",
        }),
      ).toBe("unavailable");
      expect(main.store.retiredState(otherId)).toBe("unknown");
    } finally {
      fault.mockRestore();
    }
    // Main's read recovery runs before the sending document's next retry.
    main.clock.advance(1_000);
    expect({
      live: main.store.retiredState(otherId) === "live",
      allowed:
        sender.port.desktopLandingDraftPresentation(otherId, undefined) ===
        "allowed",
      projected: main.draftIds("w1").includes(otherId),
    }).toEqual({ live: false, allowed: false, projected: false });
  });

  it("filters a first snapshot serialized before the delivery", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
    await writeDraft(sender, DRAFT, "ship it");
    const snapshot = main.windows.landingProjection("w1");
    const send = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (send.kind !== "send") throw new Error(send.reason);
    main.hold("w2");
    await send.send.settle("landed");

    sibling.drafts.setLandingDraftDesktopProjectionBridge(null);
    sibling.drafts.applyLandingDraftDesktopProjection(snapshot);
    expect(shownDrafts(sibling)).toEqual([]);
  });

  it("drops the settling window's draft, and opens the epic, when main's answer to the landing is lost", async () => {
    const host = new FakeHost();
    host.epics.add("epic-a");
    const answer = Promise.withResolvers<void>();
    host.beforeReply = answer.promise;
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    await pressSend(window, "epic-a", ALICE, DRAFT);
    window.drive();
    await elapse(DEADLINE_MS);
    expect(host.asked).toEqual(["epic-a"]);

    main.loseNextReply("w1", "settle");
    answer.resolve();
    await elapse(0);
    // Main saved it, and its removal from the window file is on disk; this
    // window did not hear so, and main keeps the evidence for it. (No fake
    // time passes: the retry is not yet due.)
    await main.disk.flush();
    await elapse(0);
    expect(main.stamps()).toEqual({});
    expect(main.view().deliveries).toHaveLength(1);
    expect(shownDrafts(window)).toEqual([DRAFT]);

    await elapse(SETTLE_RETRY_MS);
    expect(shownDrafts(window)).toEqual([]);
    expect(toasts.info).toHaveBeenCalledWith("Task created in the background.");
    await landed(main.disk.flush());
    await elapse(0);
    expect(main.view().deliveries).toMatchObject([
      { draftId: DRAFT, final: true },
    ]);
  });

  it("keeps a delivery while the window file has not saved its removal, whatever a later delivery with nothing to remove does", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    await writeDraft(window, "draft-edited", "and this");
    const first = await pressSend(window, "epic-a", ALICE, DRAFT);
    const second = await pressSend(window, "epic-b", ALICE, "draft-edited");
    if (first.kind !== "send" || second.kind !== "send")
      throw new Error("not stamped");
    await writeDraft(window, "draft-edited", "edited after Send");
    await landed(main.disk.flush());
    // The window file cannot be saved from here on.
    const windowFile = join(main.directory, "desktop-windows.json");
    await rename(windowFile, `${windowFile}.saved`);
    await mkdir(windowFile);

    await first.send.settle("landed");
    await second.send.settle("landed");
    window.drive();
    await elapse(0);
    expect(main.view().deliveries.map(({ draftId }) => draftId)).toEqual([
      DRAFT,
      "draft-edited",
    ]);
    await rmdir(windowFile);
    await rename(`${windowFile}.saved`, windowFile);
  });

  it("keeps a delivery for a live window that has not acknowledged it, though its first read of the sends failed", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const origin = await openWindow(main, { id: "w1", userId: ALICE, host });
    const open = main.openWindow.bind(main);
    vi.spyOn(main, "openWindow").mockImplementation((id) => {
      const preload = open(id);
      if (id !== "w2") return preload;
      let first = true;
      return {
        ...preload,
        landingSends: {
          ...preload.landingSends,
          // Its first read never reaches main.
          call: (request) => {
            if (!first) return preload.landingSends.call(request);
            first = false;
            return { kind: "unavailable", reason: "main did not answer" };
          },
        },
      };
    });
    const other = await openWindow(main, { id: "w2", userId: ALICE, host });
    await writeDraft(origin, DRAFT, "ship it");
    await writeDraft(other, DRAFT, "ship it");
    const row = main.windows.get("w2").landingDrafts.at(0);
    if (row === undefined) throw new Error("no row");
    main.hold("w2");
    const sent = await pressSend(origin, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send") throw new Error(sent.reason);
    expect(await sent.send.settle("landed")).toBe("settled");
    origin.drive();
    await landed(main.disk.flush());
    await elapse(0);

    // Its write from before the delivery arrives.
    await landed(
      main.windows.update("w2", {
        landingDraftEdits: [{ kind: "create", draft: row, clearRevision: 0 }],
      }),
    );
    expect(main.draftIds("w2")).toEqual([]);
  });

  it("keeps a delivery while the window file cannot be read, and takes its copy out of that file once it reads", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    await applyIncoming(sender, adoptedOffer(DRAFT, HOST));
    await writeDraft(sender, DRAFT, "ship it");
    await landed(main.disk.flush());
    const windowFile = join(main.directory, "desktop-windows.json");
    const beforeDelivery = await readFile(windowFile, "utf8");
    const sent = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send") throw new Error(sent.reason);
    await sent.send.settle("landed");
    await landed(main.close());
    mains.splice(mains.indexOf(main), 1);

    // A crash left the window file as it was before the delivery, and the
    // next launch cannot read it; a window that did not hold the draft opens.
    await writeFile(windowFile, beforeDelivery);
    await rename(windowFile, `${windowFile}.saved`);
    await mkdir(windowFile);
    const relaunched = await startMain(main.directory);
    const other = await openWindow(relaunched, {
      id: "w2",
      userId: ALICE,
      host,
    });
    const { setLandingPlacementHostReader } =
      await import("@/lib/drafts/draft-local-edits");
    setLandingPlacementHostReader(() => HOST);
    stops.push(() => setLandingPlacementHostReader(null));
    other.bindMirror();
    other.driveWithRetractRoute();
    await vi.waitFor(() =>
      expect(relaunched.view().retiredDraftIds).toEqual([DRAFT]),
    );
    expect(relaunched.view().deliveries).toHaveLength(1);

    // The file reads again, and the next write takes the copy out of it.
    await rmdir(windowFile);
    await rename(`${windowFile}.saved`, windowFile);
    await writeDraft(other, "draft-2", "another");
    await landed(relaunched.disk.flush());
    await elapse(0);
    const saved: unknown = JSON.parse(await readFile(windowFile, "utf8"));
    expect(saved).toMatchObject({ windows: { w1: { landingDrafts: [] } } });
    await landed(relaunched.disk.flush());
    await elapse(0);
    expect(relaunched.view().deliveries).toEqual([]);
  });

  it("keeps a landing the create confirmed before the deadline, through main's write retry, though a sibling reaches the deadline unable to look", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const origin = await openWindow(main, { id: "w1", userId: ALICE, host });
    const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
    await writeDraft(origin, DRAFT, "ship it");
    const sent = await pressSend(origin, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send") throw new Error(sent.reason);
    sibling.drive();
    await elapse(DEADLINE_MS - 1_000);

    // The create's answer at +89 s; main does not save it the first time.
    main.fs.failNext = "rename";
    const confirmed = sent.send.settle("landed");
    await elapse(0);
    expect(main.stamps()[DRAFT]).toBeDefined();
    host.reachable = false;
    for (const delay of [5_000, 10_000, 20_000, 30_000, 30_000]) {
      main.fs.failNext = "rename";
      await elapse(delay - 1);
      expect(main.fs.failNext).toBe("rename");
      await elapse(1);
      expect(main.fs.failNext).toBe(null);
      expect(main.stamps()[DRAFT]).toBeDefined();
    }
    await elapse(30_000);

    expect(await confirmed).toBe("settled");
    expect(main.stamps()).toEqual({});
    expect(main.draftIds("w1")).toEqual([]);
    expect(main.view().deliveries.map(({ draftId }) => draftId)).toEqual([
      DRAFT,
    ]);
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("does not try the delete until the last live window acknowledges or closes", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    await openWindow(main, { id: "w2", userId: ALICE, host });
    await applyIncoming(sender, adoptedOffer(DRAFT, HOST));
    await writeDraft(sender, DRAFT, "ship it");
    host.rows.set(DRAFT, adoptedOffer(DRAFT, HOST));
    sender.bindMirror();
    sender.drive();
    const send = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (send.kind !== "send") throw new Error(send.reason);
    await send.send.settle("landed");
    await landed(main.disk.flush());
    expect(host.deleteAttempts).toEqual([]);

    main.closeWindow("w2");
    await vi.waitFor(() => expect(main.view().deliveries).toEqual([]));
    expect(host.deleteAttempts).toEqual([DRAFT]);
  });

  it("opens no epic in another account's session when the deadline's landing is saved on a retry after the account changed", async () => {
    const host = new FakeHost();
    host.epics.add("epic-a");
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    await pressSend(window, "epic-a", ALICE, DRAFT);
    window.drive();
    await elapse(DEADLINE_MS - 1);
    // Alice's look finds it; main does not save the landing the first time.
    main.fs.failNext = "rename";
    await elapse(1);
    expect(host.asked).toEqual(["epic-a"]);
    expect(main.stamps()[DRAFT]).toBeDefined();

    signIn(window.auth, BOB);
    await elapse(SETTLE_RETRY_MS);
    expect(main.stamps()).toEqual({});
    expect(main.draftIds("w1")).toEqual([]);
    const canvas = await import("@/stores/epics/canvas/store");
    expect(canvas.useEpicCanvasStore.getState().openTabOrder).toEqual([]);
    expect(toasts.info).not.toHaveBeenCalled();
  });

  it("never brings a delivered draft back from a write made before the delivery, whole or as an edit", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    const row = main.windows.get("w1").landingDrafts.at(0);
    if (row === undefined) throw new Error("no row");
    const sent = await pressSend(window, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send") throw new Error(sent.reason);
    await sent.send.settle("landed");
    await elapse(0);
    expect(main.draftIds("w1")).toEqual([]);

    await landed(
      main.windows.update("w1", {
        landingDraftEdits: [{ kind: "create", draft: row, clearRevision: 0 }],
      }),
    );
    await landed(
      main.windows.update("w1", {
        landingDrafts: [row],
        activeLandingDraftId: DRAFT,
      }),
    );
    expect(main.draftIds("w1")).toEqual([]);
  });

  it("keeps a sibling edit already on its way under a fresh ID after restart", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
    await writeDraft(sender, DRAFT, "ship it");
    await writeDraft(sibling, DRAFT, "ship it");
    const send = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (send.kind !== "send") throw new Error(send.reason);
    main.hold("w2");
    sibling.drafts.useLandingDraftStore
      .getState()
      .setDraftContent(DRAFT, doc("an unsent edit"), null);

    await send.send.settle("landed");
    await landed(sibling.drafts.flushLandingDraftProjection());
    main.deliver("w2");
    const replacement = main.draftIds("w2").at(0);
    if (replacement === undefined) throw new Error("no draft with the edit");
    expect(replacement).not.toBe(DRAFT);
    expect(textOf(sibling, replacement)).toEqual(doc("an unsent edit"));
    await landed(
      Promise.all([
        sender.drafts.flushLandingDraftProjection(),
        sibling.drafts.flushLandingDraftProjection(),
      ]),
    );
    sender.drafts.setLandingDraftDesktopProjectionBridge(null);
    sibling.drafts.setLandingDraftDesktopProjectionBridge(null);
    await landed(main.close());
    mains.splice(mains.indexOf(main), 1);

    const relaunched = await startMain(main.directory);
    const after = await openWindow(relaunched, {
      id: "w2",
      userId: ALICE,
      host,
    });
    expect(shownDrafts(after)).toEqual([replacement]);
    expect(textOf(after, replacement)).toEqual(doc("an unsent edit"));
    await landed(after.drafts.flushLandingDraftProjection());
  });

  it("serves no delivered draft from a window file written before the delivery", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    await landed(main.disk.flush());
    const windowFile = join(main.directory, "desktop-windows.json");
    const beforeDelivery = await readFile(windowFile, "utf8");
    const sent = await pressSend(window, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send") throw new Error(sent.reason);
    await sent.send.settle("landed");
    await elapse(0);
    await landed(main.close());
    mains.splice(mains.indexOf(main), 1);

    // A crash left the window file as it was before the delivery.
    await writeFile(windowFile, beforeDelivery);
    const relaunched = await startMain(main.directory);
    expect(relaunched.draftIds("w1")).toEqual([]);
  });

  it("shows as sending in a sibling window, never as a draft to send, until it is given up", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sending = await openWindow(main, { id: "w1", userId: ALICE, host });
    const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
    await writeDraft(sending, DRAFT, "ship it");
    await writeDraft(sibling, DRAFT, "ship it");
    await pressSend(sending, "epic-a", ALICE, DRAFT);
    sibling.drive();
    expect(stampShown(sibling, DRAFT)).toBe(true);
    expect((await pressSend(sibling, "epic-b", ALICE, DRAFT)).kind).toBe(
      "refused",
    );

    await elapse(DEADLINE_MS);
    expect(stampShown(sibling, DRAFT)).toBe(false);
    expect(stampShown(sending, DRAFT)).toBe(false);
  });

  it("stamps one Send of a draft when a sibling sends it before hearing of the first", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const first = await openWindow(main, { id: "w1", userId: ALICE, host });
    const second = await openWindow(main, { id: "w2", userId: ALICE, host });
    await writeDraft(first, DRAFT, "ship it");
    await writeDraft(second, DRAFT, "ship it");
    main.hold("w2");
    await pressSend(first, "epic-a", ALICE, DRAFT);
    expect(stampShown(second, DRAFT)).toBe(false);

    expect(await pressSend(second, "epic-b", ALICE, DRAFT)).toEqual({
      kind: "refused",
      reason: "sending",
    });
    expect(Object.values(main.stamps()).map(({ epicId }) => epicId)).toEqual([
      "epic-a",
    ]);
    expect(second.held.landingSendDeadlineSignal("epic-b")).toBeUndefined();
  });

  it("stamps only the content main holds: an edit not yet in main is not sent", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    window.drafts.useLandingDraftStore
      .getState()
      .setDraftContent(DRAFT, doc("ship it now"), null);

    expect(
      window.held.beginLandingSend({
        draftId: DRAFT,
        epicId: "epic-a",
        hostId: HOST,
        accountId: ALICE,
        sentAt: Date.now(),
      }),
    ).toEqual({ kind: "refused", reason: "changed" });
    expect((await pressSend(window, "epic-a", ALICE, DRAFT)).kind).toBe("send");
  });

  it("sends nothing when main does not save the stamp, and settles with the same outcome when main does not save it the first time", async () => {
    const host = new FakeHost();
    host.epics.add("epic-a");
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    main.fs.failNext = "write";
    expect(await pressSend(window, "epic-a", ALICE, DRAFT)).toEqual({
      kind: "refused",
      reason: "unavailable",
    });
    expect(main.stamps()).toEqual({});
    expect(window.held.landingSendDeadlineSignal("epic-a")).toBeUndefined();

    await pressSend(window, "epic-a", ALICE, DRAFT);
    window.drive();
    await elapse(DEADLINE_MS - 1);
    main.fs.failNext = "rename";
    await elapse(1);
    expect(host.asked).toEqual(["epic-a"]);
    expect(main.stamps()).not.toEqual({});
    expect(main.store.retiredState(DRAFT)).toBe("unknown");
    expect(main.draftIds("w1")).toEqual([]);
    const fresh = window.port.allocateLandingDraftId();
    expect(
      window.drafts.useLandingDraftStore.getState().forkDraft(DRAFT, fresh),
    ).toBe(false);
    // The host loses the epic before the retry: the outcome stays.
    host.epics.clear();
    await elapse(5_000);
    expect(host.asked).toEqual(["epic-a"]);
    expect(main.stamps()).toEqual({});
    expect(main.draftIds("w1")).toEqual([]);
  });

  it("gives up a stamp whose answer was lost before the window sent anything, at its deadline", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    main.loseNextReply("w1", "stamp");
    expect(await pressSend(window, "epic-a", ALICE, DRAFT)).toEqual({
      kind: "refused",
      reason: "unavailable",
    });
    // Main saved it: every window shows it as sending.
    expect(stampShown(sibling, DRAFT)).toBe(true);
    sibling.drive();

    await elapse(DEADLINE_MS);
    expect(host.asked).toEqual(["epic-a"]);
    expect(main.stamps()).toEqual({});
    expect(textOf(window, DRAFT)).toEqual(doc("ship it"));
    expect(stampShown(window, DRAFT)).toBe(false);
  });

  it("applies nothing when an accepted Clear overtakes the deadline's look", async () => {
    const host = new FakeHost();
    host.epics.add("epic-a");
    let reply = (): void => undefined;
    host.beforeReply = new Promise<void>((resolve) => {
      reply = resolve;
    });
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    await pressSend(window, "epic-a", ALICE, DRAFT);
    window.drive();
    await elapse(DEADLINE_MS);
    expect(host.asked).toEqual(["epic-a"]);

    await main.service.clear({ requestId: "clear" });
    expect(main.stamps()).toEqual({});
    reply();
    await elapse(0);
    expect(toasts.info).not.toHaveBeenCalled();
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("fences the settlement of an earlier Send once the draft is sent again", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    const first = await pressSend(window, "epic-a", ALICE, DRAFT);
    if (first.kind !== "send") throw new Error(first.reason);
    const { stamp } = first.send;
    if (stamp === null) throw new Error("not stamped");
    await first.send.settle("given-up");
    await elapse(0);
    await pressSend(window, "epic-b", ALICE, DRAFT);

    expect(
      await window.held.settleLandingSendOnce(DRAFT, stamp, "landed", null),
    ).toBe("stale");
    expect(Object.values(main.stamps()).map(({ epicId }) => epicId)).toEqual([
      "epic-b",
    ]);
    expect(main.draftIds("w1")).toEqual([DRAFT]);
  });

  it("keeps its stamp across a move to another window, and a landing takes the moved copy", async () => {
    const host = new FakeHost();
    host.epics.add("epic-a");
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    const other = await openWindow(main, { id: "w2", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    await pressSend(window, "epic-a", ALICE, DRAFT);
    const transfer = main.windows.moveLandingDraft("w1", "w2", DRAFT);
    if (transfer === null) throw new Error("not moved");
    await landed(transfer.accepted);
    expect(main.draftIds("w2")).toEqual([DRAFT]);
    expect(Object.keys(main.stamps())).toEqual([DRAFT]);
    other.drive();

    await elapse(DEADLINE_MS);
    expect(main.draftIds("w2")).toEqual([]);
    expect(main.draftIds("w1")).toEqual([]);
    expect(main.windows.rollbackLandingDraftMove(transfer)).toBeNull();
  });
});

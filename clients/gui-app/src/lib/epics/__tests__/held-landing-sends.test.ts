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
// The first load of this module's graph can outlast a case's time limit on a
// busy machine. Loaded here, it counts against no case.
import "@/lib/epics/held-landing-sends";

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    success: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

import { landingDraftRetirementKey } from "@/lib/persist/legacy-landing-draft-retirements";
import { savedLandingSends } from "../../../../../desktop/src/electron-main/desktop-state/__tests__/saved-landing-sends";

const ALICE = "user-alice";
const BOB = "user-bob";
const HOST = "host-2";
const SERVING_HOST = "host-serving-peer";
const DRAFT = "draft-1";
const DEADLINE_MS = 90_000;
const SETTLE_RETRY_MS = 5_000;
/** Clear no longer writes a ledger by itself. An empty file is enough to hold. */
const EMPTY_LANDING_SENDS = `${JSON.stringify({
  formatVersion: 2,
  generation: 0,
  body: {
    chatSends: [],
    deliveries: [],
    deliveryRevision: 0,
    retirements: { sequence: 0, entries: {}, hardCapActive: false },
  },
})}\n`;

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
  readonly checkedLandingHost: (hostId: string) => string;
  readonly messenger: Messenger;
  readonly client: typeof import("@traycer-clients/shared/host-client/host-client");
  readonly mock: typeof import("@traycer-clients/shared/host-client/mock/mock-host-messenger");
}

class FakeHost {
  hostId = HOST;

  deleteDialable = true;
  readonly epics = new Set<string>();
  readonly chats = new Map<
    string,
    readonly { chatId: string; ownerUserId: string; originHostId: string }[]
  >();
  /** The epics it was asked about, in order. */
  readonly asked: string[] = [];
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
    const storeId = modules.checkedLandingHost(this.hostId);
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
          storeId,
          drafts: [...this.rows.values()],
          tombstones: [],
          snapshotSeq: 1,
        };
      },
    );
    messenger.setHandlerAtVersion(
      "drafts.upsert",
      { major: 2, minor: 1 },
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

  client(): HeldLandingSendClient {
    const request = ((
      _method: string,
      params: { taskIds: string[] } | { epicId: string },
    ) => {
      if ("epicId" in params) {
        this.asked.push(params.epicId);
        return Promise.resolve({
          kind: "snapshot",
          chats: this.chats.get(params.epicId) ?? [],
        });
      }
      this.asked.push(...params.taskIds);
      return Promise.resolve({
        tasks: Object.fromEntries(
          params.taskIds.map((id) => [
            id,
            this.epics.has(id)
              ? { status: "found", task: {} }
              : { status: "confirmed-absent" },
          ]),
        ),
      });
    }) as HostRequester<HostRpcRegistry>["request"];
    return {
      request,
      requestWithSignal: (method, params) => request(method, params),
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
  readonly port: typeof import("@/lib/persist/landing-sends-port");
  /** The drafts this window asked main about, in order. */
  readonly askedAbout: string[];
  /** Re-read main's landing sends into this window's store. */
  readonly refreshSends: () => void;
  readonly drafts: typeof import("@/stores/home/landing-draft-store");
  readonly auth: typeof import("@/stores/auth/auth-store");
  readonly mirror: typeof import("@/lib/drafts/draft-mirror-coordinator");
  readonly bindMirror: () => void;
  /** Starts this window's driver, as the app mounts it. */
  readonly drive: () => () => void;
  readonly driveWithRetractHosts: (
    otherHosts: ReadonlyArray<FakeHost>,
  ) => () => void;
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
  },
): Promise<SendWindow> {
  vi.resetModules();
  const preload = main.openWindow(window.id);
  const port = await import("@/lib/persist/landing-sends-port");
  // The desktop entry installs the channel before the app's stores load.
  const askedAbout: string[] = [];
  port.installDesktopLandingSends({
    ...preload.landingSends,
    call: (request) => {
      if (request.kind === "check-draft") askedAbout.push(request.draftId);
      if (request.kind === "check-drafts") askedAbout.push(...request.draftIds);
      return preload.landingSends.call(request);
    },
  });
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
    checkedLandingHost: (
      await import("@/lib/drafts/__tests__/checked-landing-host")
    ).checkedLandingHost,
    mock: await import("@traycer-clients/shared/host-client/mock/mock-host-messenger"),
  };
  stops.push(() => {
    drafts.setLandingDraftDesktopProjectionBridge(null);
  });
  const clientFor = () =>
    window.hostClient?.ready === false ? null : window.host.client();
  const subscriptions =
    window.hostClient === undefined
      ? {}
      : { subscribeClientChanges: window.hostClient.subscribe };
  const startDeleteDriver = (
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
    port,
    askedAbout,
    refreshSends: () => {
      const answer = preload.landingSends.call({ kind: "list" });
      if (answer.kind !== "listed") return;
      port.useLandingSendStamps.setState({
        view: answer.view,
        ledgerRead: answer.view.coverage === "complete" ? "readable" : "held",
      });
    },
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
      });
      stops.push(stop);
      return stop;
    },
    driveWithRetractHosts: startDeleteDriver,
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

/** Record a confirmed delivery and project the delivered id out of the window. */
async function confirmDelivered(
  window: SendWindow,
  draftId: string,
  accountId: string,
): Promise<void> {
  const draft = window.drafts.useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === draftId);
  const adoptedHost =
    draft?.adoption.state === "adopted" ? draft.adoption.hostId : null;
  const hostId = draft?.ownerHostId ?? adoptedHost ?? HOST;
  const recorded = window.port.recordDesktopDraftDelivery({
    draftId,
    target: { hostId, accountId },
  });
  if (!recorded) throw new Error(`delivery was not recorded for ${draftId}`);
  await landed(window.drafts.flushLandingDraftProjection());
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

const POLL_MS = 50;
const POLL_BUDGET_MS = 1_000;

function windowFileChanges(): number {
  return mains.reduce((sum, { disk }) => sum + disk.changeCount(), 0);
}

/**
 * Every change main's readable window files were asked to hold has had its
 * write. A file that could not be read is left to its own retry, which fake
 * time drives.
 */
async function drainWindowFiles(): Promise<void> {
  for (;;) {
    const before = windowFileChanges();
    await Promise.allSettled(
      mains
        .filter(({ disk }) => disk.loadedAuthoritatively())
        .map(({ disk }) => disk.flush()),
    );
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    if (windowFileChanges() === before) return;
  }
}

/**
 * Poll `check` on fake time, 50 ms a step for at most one second, the steps
 * `vi.waitFor` takes; but each step waits for main's window-file writes
 * instead of a wall-clock interval, so a slow disk neither spends a deadline
 * nor runs out a real-time budget.
 */
async function eventually(check: () => void): Promise<void> {
  for (let spent = POLL_MS; ; spent += POLL_MS) {
    await elapse(POLL_MS);
    await drainWindowFiles();
    try {
      check();
      return;
    } catch (error) {
      if (spent >= POLL_BUDGET_MS) throw error;
    }
  }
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
});

afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  for (const main of mains.splice(0)) await landed(main.remove());
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, "locks");
});

describe("desktop landing receipts and imported handoffs", () => {
  it("drops every sent draft by the list a delivery brings, without asking main about any draft", async () => {
    const main = await startMain(null);
    const window = await openWindow(main, {
      id: "w1",
      userId: ALICE,
      host: new FakeHost(),
    });
    for (const id of ["open-1", "open-2", "sent-elsewhere", DRAFT])
      await writeDraft(window, id, `text of ${id}`);
    const { useLandingDraftStore } = window.drafts;
    const omitted = (id: string) =>
      [
        id,
        { id, adoptionHostId: HOST, closed: false, closedOnThisDevice: false },
      ] as const;
    useLandingDraftStore.setState({
      omittedDrafts: new Map([omitted("omitted"), omitted("omitted-sent")]),
    });
    // Sent before this window follows the deliveries: one sweep finds all three.
    for (const draftId of ["sent-elsewhere", "omitted-sent", DRAFT])
      window.port.recordDesktopDraftDelivery({
        draftId,
        target: { hostId: HOST, accountId: ALICE },
      });
    expect(shownDrafts(window)).toContain(DRAFT);
    window.askedAbout.length = 0;

    window.drive();

    expect(window.askedAbout).toEqual([]);
    expect(shownDrafts(window)).toEqual(["open-1", "open-2"]);
    expect([...useLandingDraftStore.getState().omittedDrafts.keys()]).toEqual([
      "omitted",
    ]);
  });

  it("asks main about no draft either while the sent draft's task is being placed", async () => {
    const main = await startMain(null);
    const window = await openWindow(main, {
      id: "w1",
      userId: ALICE,
      host: new FakeHost(),
    });
    for (const id of ["open", "sent-elsewhere", DRAFT])
      await writeDraft(window, id, `text of ${id}`);
    window.drive();
    window.askedAbout.length = 0;

    window.drafts.placeConfirmedLandingDraft(DRAFT, () => {
      for (const draftId of ["sent-elsewhere", DRAFT])
        window.port.recordDesktopDraftDelivery({
          draftId,
          target: { hostId: HOST, accountId: ALICE },
        });
      expect(shownDrafts(window)).toEqual(["open", DRAFT]);
    });

    expect(window.askedAbout).toEqual([]);
  });

  it("still hands main a receipt only this window holds, and drops its draft", async () => {
    const main = await startMain(null);
    const window = await openWindow(main, {
      id: "w1",
      userId: ALICE,
      host: new FakeHost(),
    });
    for (const id of ["open", "sent-long-ago", DRAFT])
      await writeDraft(window, id, `text of ${id}`);
    window.drive();
    localStorage.setItem(
      landingDraftRetirementKey("sent-long-ago"),
      JSON.stringify({
        hostId: HOST,
        pendingDelete: false,
        ownerResolved: true,
        retract: false,
      }),
    );

    window.port.recordDesktopDraftDelivery({
      draftId: DRAFT,
      target: { hostId: HOST, accountId: ALICE },
    });

    expect(shownDrafts(window)).toEqual(["open"]);
    expect(main.view().retiredDraftIds).toContain("sent-long-ago");
  });

  it("drops nothing by a list that is not complete", async () => {
    const main = await startMain(null);
    const window = await openWindow(main, {
      id: "w1",
      userId: ALICE,
      host: new FakeHost(),
    });
    await writeDraft(window, DRAFT, "still mine");
    window.drive();
    const { view } = window.port.useLandingSendStamps.getState();
    if (view === null) throw new Error("expected main's list");

    window.port.useLandingSendStamps.setState({
      view: {
        ...view,
        coverage: "fresh-only",
        retiredDraftIds: [DRAFT],
        deliveryRevision: view.deliveryRevision + 1,
      },
      ledgerRead: "held",
    });

    expect(shownDrafts(window)).toEqual([DRAFT]);
  });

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
      expect(JSON.parse(savedLandingSends(main.directory))).toMatchObject({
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
    await confirmDelivered(sending, DRAFT, ALICE);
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
    const line = vi
      .spyOn(main.fs, "writeAt")
      .mockImplementation((path, at, data) => {
        nodeUndeliveredSendsFs.writeAt(path, at, data, { kind: "keep" });
      });
    const sync = vi
      .spyOn(main.fs, "syncDirectory")
      .mockImplementation(() => undefined);
    try {
      for (const draftId of later) {
        busy.landingSends.call({
          kind: "retire-draft",
          draftId,
          clearRevision: 0,
          deleteTarget: { hostId: HOST, accountId: ALICE },
          hostDeleted: false,
          hostDelivered: true,
        });
      }
    } finally {
      sync.mockRestore();
      line.mockRestore();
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

  it("serves the sends again once a landing-sends file unreadable at launch reads, and takes a delivered copy out then", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    await landed(main.disk.flush());
    const windowFile = join(main.directory, "desktop-windows.json");
    const beforeDelivery = await readFile(windowFile, "utf8");
    await confirmDelivered(window, DRAFT, ALICE);
    await landed(main.close());
    mains.splice(mains.indexOf(main), 1);

    // A crash left the window file as it was before the delivery, and the
    // landing-sends file cannot be read at the next launch.
    await writeFile(windowFile, beforeDelivery);
    const sendsFile = join(main.directory, "landing-sends.json");
    await rename(sendsFile, `${sendsFile}.saved`);
    await mkdir(sendsFile);
    const relaunched = await startMain(main.directory);
    const preload = relaunched.openWindow("w1");
    expect(preload.landingSends.call({ kind: "list" }).kind).toBe(
      "unavailable",
    );
    await rmdir(sendsFile);
    await rename(`${sendsFile}.saved`, sendsFile);

    expect(preload.landingSends.call({ kind: "list" }).kind).toBe("listed");
    expect(relaunched.draftIds("w1")).toEqual([]);
  });

  it("reads a landing-sends file unreadable at launch again on its own, and tells the windows", async () => {
    const main = await startMain(null);
    await landed(main.close());
    mains.splice(mains.indexOf(main), 1);
    const sendsFile = join(main.directory, "landing-sends.json");
    await writeFile(sendsFile, EMPTY_LANDING_SENDS);
    await rename(sendsFile, `${sendsFile}.saved`);
    await mkdir(sendsFile);
    const relaunched = await startMain(main.directory);
    const heard: unknown[] = [];
    relaunched.openWindow("w1").landingSends.onChange((view) => {
      heard.push(view);
    });
    await rmdir(sendsFile);
    await rename(`${sendsFile}.saved`, sendsFile);

    relaunched.clock.advance(1_000);
    expect(heard).toEqual([
      {
        coverage: "complete",
        displacedDraftRevision: 1,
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
    await confirmDelivered(sender, DRAFT, ALICE);
    await eventually(() => expect(host.deleteAttempts).toContain(DRAFT));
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
    await eventually(() =>
      expect(host.deleteAttempts.length).toBeGreaterThan(attemptsBeforeRetry),
    );
    expect(shownDrafts(after)).toEqual([]);

    host.deleteBlocked = false;
    await elapse(SETTLE_RETRY_MS);
    await eventually(() => expect(relaunched.view().deliveries).toEqual([]));
    expect(host.rows.has(DRAFT)).toBe(false);
    // A stale listing may finish after the owning host acknowledged deletion.
    await applyIncoming(after, adoptedOffer(DRAFT, HOST));
    expect(shownDrafts(after)).toEqual([]);
  });

  it.each<{
    scenario: string;
    drafts:
      | "none"
      | "same window"
      | "different window"
      | "saved"
      | "rich mismatch"
      | "device only";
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
      scenario: "same text with different rich structure",
      drafts: "rich mismatch",
      chat: "different ID",
    },
    {
      scenario: "same document in a different device-only draft",
      drafts: "device only",
      chat: "different ID",
    },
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
      const separateCopy =
        drafts === "rich mismatch" || drafts === "device only";
      const hasSavedDrafts = drafts === "saved" || separateCopy;
      const taskIntro = {
        kind: "task",
        badgeColor: null,
        openedAt: Date.now(),
        accountId: ALICE,
        hostId: HOST,
      } as const;
      const richContent: JsonContent = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "still my " },
              { type: "text", text: "words", marks: [{ type: "bold" }] },
            ],
          },
        ],
      };
      const savedDrafts = [
        [DRAFT, "still my words"],
        ["equal-content", "still my words"],
        ["unrelated", "separate work"],
      ] as const;
      if (hasSavedDrafts) {
        await seedSavedDrafts();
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
      if (drafts === "device only") {
        checkDeviceOnlyMark();
      }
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
      // The fake clock can fire the startup batch before its I/O ends.
      await main.disk.flush();
      expect(main.disk.durableWindowSnapshots()).not.toBeNull();
      expect(host.asked).toEqual([]);
      await elapse(1);
      if (chat === "matching") {
        await checkMatchingChat();
        return;
      }
      await eventually(() => expect(sends.read(recordKey)).toBe("null"));
      expect(host.asked).toEqual([epicId]);
      const restored = ["w1", "w2"].flatMap(
        (id) => main.windows.landingProjection(id).landingDrafts,
      );
      if (separateCopy) {
        await checkSeparateCopy();
      } else {
        expect(restored.map(({ content }) => content)).toEqual([
          doc("still my words"),
        ]);
        if (drafts !== "none") expect(restored[0]?.id).toBe(DRAFT);
      }

      async function seedSavedDrafts(): Promise<void> {
        const sender = await openWindow(original, {
          id: "w1",
          userId: ALICE,
          host,
        });
        if (drafts === "device only") {
          const store = sender.drafts.useLandingDraftStore.getState();
          store.createDraftWithId(DRAFT, null);
          store.setDraftIntro(DRAFT, taskIntro);
        }
        const rows = separateCopy ? savedDrafts.slice(0, 1) : savedDrafts;
        for (const [id, prompt] of rows) await writeDraft(sender, id, prompt);
        if (drafts === "rich mismatch") {
          sender.drafts.useLandingDraftStore
            .getState()
            .setDraftContent(DRAFT, richContent, null);
          await landed(sender.drafts.flushLandingDraftProjection());
        }
        await elapse(30_000);
        for (const stop of stops.splice(0)) stop();
        await landed(original.close());
        mains.splice(mains.indexOf(original), 1);
      }

      function checkDeviceOnlyMark(): void {
        const marked = renderer.drafts.useLandingDraftStore
          .getState()
          .drafts.find(({ id }) => id === DRAFT);
        expect(marked?.intro).toEqual(taskIntro);
        expect(marked?.content).toEqual(doc("still my words"));
        expect(renderer.port.desktopLandingDraftAdmission(DRAFT)).toBe(
          "allowed",
        );
      }

      async function checkMatchingChat(): Promise<void> {
        await eventually(() => {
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
            restorationHeld: false,
            deliveryMessageId: null,
            openingSettled: false,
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
      }

      async function checkSeparateCopy(): Promise<void> {
        const originalDraft =
          drafts === "device only"
            ? {
                id: DRAFT,
                content: null,
                deviceOnly: {
                  intro: taskIntro,
                  content: doc("still my words"),
                },
              }
            : { id: DRAFT, content: richContent };
        expect(restored).toContainEqual(expect.objectContaining(originalDraft));
        const saved: unknown = JSON.parse(
          await readFile(join(main.directory, "desktop-windows.json"), "utf8"),
        );
        const savedRows: unknown = expect.arrayContaining([
          expect.objectContaining(originalDraft),
          expect.objectContaining({ content: doc("still my words") }),
        ]);
        expect(saved).toMatchObject({
          windows: {
            w1: {
              landingDrafts: savedRows,
            },
          },
        });
        expect(restored).toHaveLength(2);
        expect(
          restored
            .filter(({ id }) => id !== DRAFT)
            .map(({ content }) => content),
        ).toEqual([doc("still my words")]);
      }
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

    await eventually(() => {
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
        await eventually(() =>
          expect(host.upsertAttempts.has(DRAFT)).toBe(true),
        );
        sender.mirror.releaseDraftMirrorSession(HOST);
        const delivered =
          overlap === "same draft" ? DRAFT : "independent-delivery";
        if (delivered !== DRAFT) {
          await applyIncoming(sender, adoptedOffer(delivered, HOST));
          await writeDraft(sender, delivered, "a different prompt");
        }
        await confirmDelivered(sender, delivered, BOB);
        sender.driveWithRetractHosts([]);
        await landed(sender.drafts.flushLandingDraftProjection());
        if (overlap === "another draft") {
          await eventually(() => expect(main.view().deliveries).toEqual([]));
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
        await eventually(() => expect(main.view().deliveries).toEqual([]));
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
      await eventually(() => expect(host.upsertAttempts.has(id)).toBe(true));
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
      await eventually(() =>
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
      await eventually(() => expect(host.rows.has(id)).toBe(true));
      window.driveWithRetractHosts([]);
      await eventually(() => expect(host.deleteAttempts).toEqual([id]));
      await eventually(() => expect(main.view().deliveries).toEqual([]));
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
    await confirmDelivered(sender, DRAFT, ALICE);
    const stopDriver = sender.driveWithRetractHosts([]);
    await eventually(() =>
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
    const stopRouteDriver = sender.driveWithRetractHosts([]);
    await eventually(() => expect(host.retractAttempts).toEqual([DRAFT]));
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
    await eventually(() =>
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
    await eventually(() => expect(main.view().deliveries).toEqual([]));
    expect(host.retractAttempts).toEqual([DRAFT, DRAFT]);
    expect(host.rows.has(DRAFT)).toBe(false);
    const saved: unknown = JSON.parse(savedLandingSends(main.directory));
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
    await confirmDelivered(sender, localDraftId, ALICE);
    sender.driveWithRetractHosts([]);
    await eventually(() =>
      expect(main.view().deliveries).toMatchObject([
        {
          draftId: localDraftId,
          final: true,
          deleteTarget: { hostId: HOST, accountId: ALICE },
        },
      ]),
    );
    await eventually(() => expect(host.deleteAttempts).toEqual([localDraftId]));
    await eventually(() =>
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
    await eventually(() => expect(main.view().deliveries).toEqual([]));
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
      hosts: [fleetHost(HOST, "remote"), fleetHost(SERVING_HOST, "local")],
      localHostId: SERVING_HOST,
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
    await confirmDelivered(sender, DRAFT, BOB);
    sender.driveWithRetractHosts([serving]);

    await eventually(() =>
      expect(main.view().deliveries).toMatchObject([
        {
          draftId: DRAFT,
          final: true,
          deleteTarget: { hostId: HOST, accountId: BOB },
        },
      ]),
    );
    await eventually(() => expect(placement.deleteAttempts).toEqual([DRAFT]));
    await eventually(() => expect(placement.retractAttempts).toEqual([DRAFT]));
    await eventually(() => expect(serving.retractAttempts).toEqual([DRAFT]));
    expect(main.view().deliveries).toHaveLength(1);
    expect(serving.rows.has(DRAFT)).toBe(true);

    servingAnswer.resolve(undefined);
    await eventually(() => expect(main.view().deliveries).toEqual([]));
    expect(serving.rows.has(DRAFT)).toBe(false);
    expect(placement.retractAttempts).toEqual([DRAFT]);
    const saved: unknown = JSON.parse(savedLandingSends(main.directory));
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
      hosts: [fleetHost(HOST, "remote"), fleetHost(SERVING_HOST, "local")],
      localHostId: SERVING_HOST,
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
    await confirmDelivered(sender, DRAFT, BOB);
    sender.driveWithRetractHosts([serving]);

    await eventually(() => expect(placement.retractAttempts).toEqual([DRAFT]));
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
      hosts: [fleetHost(HOST, "remote"), fleetHost(SERVING_HOST, "local")],
      localHostId: SERVING_HOST,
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
    await confirmDelivered(sender, DRAFT, BOB);
    sender.driveWithRetractHosts([serving]);

    await eventually(() => expect(serving.retractAttempts).toEqual([DRAFT]));
    expect(placement.deleteAttempts).toEqual([]);
    expect(placement.retractAttempts).toEqual([]);
    expect(main.view().deliveries).toHaveLength(1);
    expect(serving.rows.has(DRAFT)).toBe(true);

    servingAnswer.resolve(undefined);
    await eventually(() => expect(main.view().deliveries).toEqual([]));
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
    await eventually(() =>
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
    sibling.refreshSends();
    sibling.drive();
    await eventually(() =>
      expect(main.view().deliveries).toMatchObject([{ final: true }]),
    );
    await elapse(1);
    expect(notifyDelete).not.toHaveBeenCalled();
    expect(legacyHost.deleteAttempts).toEqual([]);
    expect(legacyHost.retractAttempts).toEqual([]);
    stopAcknowledgmentDriver();
    window.mirror.releaseDraftMirrorSession(HOST);
    window.refreshSends();
    expect(
      window.port.useLandingSendStamps.getState().view?.deliveries,
    ).toMatchObject([
      { final: true, deleteTarget: { hostId: HOST, retract: true } },
    ]);
    window.driveWithRetractHosts([driverHost]);
    await eventually(() => expect(driverHost.retractAttempts).toEqual([DRAFT]));
    expect(legacyHost.deleteAttempts).toEqual([]);
    expect(legacyHost.retractAttempts).toEqual([]);
    expect(main.view().deliveries).toHaveLength(1);

    retractAnswer.resolve(undefined);
    await eventually(() => expect(main.view().deliveries).toEqual([]));
    expect(driverHost.rows.has(DRAFT)).toBe(false);
    expect(driverHost.retractAttempts).toEqual([DRAFT]);
  });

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
    const retired = destination.port.retireDesktopLandingDraft(
      DRAFT,
      null,
      false,
    );
    if (!retired) throw new Error(`delivery was not recorded for ${DRAFT}`);
    await landed(destination.drafts.flushLandingDraftProjection());
    destination.drafts.dropRetiredLandingDrafts(null);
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
        await confirmDelivered(sender, id, BOB);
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
      after.driveWithRetractHosts([]);
      if (hostClient !== undefined) {
        await eventually(() =>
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
      await eventually(() => expect(relaunched.view().deliveries).toEqual([]));
      expect(host.deleteAttempts).toEqual(ids);
      expect(host.retractAttempts).toEqual(ids);
      expect(relaunched.view().retiredDraftIds).toEqual(ids);
      const saved = savedLandingSends(relaunched.directory);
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
      useComposerSurfacePick: () => ({ honoredSelection: null }),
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
      checkedLandingHost: (
        await import("@/lib/drafts/__tests__/checked-landing-host")
      ).checkedLandingHost,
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
    await confirmDelivered(renderer, DRAFT, ALICE);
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
    const durable: unknown = JSON.parse(savedLandingSends(main.directory));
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
    reloaded.driveWithRetractHosts([]);
    await eventually(() => expect(host.rows.has(DRAFT)).toBe(false));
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
    await landed(main.service.clear({ requestId: "clear-while-held" }));
    await confirmDelivered(sender, DRAFT, ALICE);
    expect(main.view().deliveries).toMatchObject([{ draftId: DRAFT }]);
    await landed(main.service.clear({ requestId: "clear-before-delete" }));
    sender.bindMirror();
    sender.drive();
    await eventually(() => expect(main.view().deliveries).toEqual([]));
    expect([...host.rows.keys()]).toEqual([other]);
    expect(shownDrafts(sender)).toEqual([other]);
  });

  it("rejects a host mirror upsert before the receiving window hears the delivery", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
    await writeDraft(sender, DRAFT, "ship it");
    main.hold("w2");
    await confirmDelivered(sender, DRAFT, ALICE);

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
    await confirmDelivered(sender, DRAFT, ALICE);
    await landed(main.disk.flush());
    await elapse(0);
    const persisted = main.windows.get("w2").landingDrafts;
    expect({
      persisted: persisted.map(({ content }) => content),
      shown: shownDrafts(sibling),
    }).toEqual({ persisted: [], shown: [] });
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
      main.hold("w2");
      await confirmDelivered(sender, DRAFT, ALICE);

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
    await writeFile(path, EMPTY_LANDING_SENDS);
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
    await eventually(() =>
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
    await confirmDelivered(sender, DRAFT, ALICE);
    await landed(initial.close());
    mains.splice(mains.indexOf(initial), 1);

    const sendsFile = join(initial.directory, "landing-sends.json");
    await rename(sendsFile, `${sendsFile}.saved`);
    await mkdir(sendsFile);
    const main = await startMain(initial.directory);
    const unsent = "host-only-unsent";
    host.rows.set(DRAFT, adoptedOffer(DRAFT, HOST));
    host.rows.set(unsent, adoptedOffer(unsent, HOST));
    const window = await openWindow(main, { id: "w2", userId: ALICE, host });
    window.bindMirror();
    await eventually(() => expect(host.listCalls).toBeGreaterThan(0));
    expect(shownDrafts(window)).toEqual([]);

    await rmdir(sendsFile);
    await rename(`${sendsFile}.saved`, sendsFile);
    main.clock.advance(1_000);
    await eventually(() => expect(shownDrafts(window)).toEqual([unsent]));
    expect(host.deleteAttempts).toEqual([]);
  });

  it("keeps recent-tab recovery when the delivery ledger is temporarily unreadable", async () => {
    const host = new FakeHost();
    const first = await startMain(null);
    const closed = await openWindow(first, { id: "w1", userId: ALICE, host });
    await writeDraft(closed, DRAFT, "keep this");
    closed.drafts.useLandingDraftStore.getState().closeDraft(DRAFT);
    const deliveredId = "already-delivered";
    await writeDraft(closed, deliveredId, "send this");
    await confirmDelivered(closed, deliveredId, ALICE);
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
    // Writing the second draft leaves the first tab open beside it.
    expect(presented()).toEqual({
      tabs: [DRAFT, healthyId],
      draftRows: [DRAFT, healthyId],
    });
    const fault = vi.spyOn(main.fs, "syncDirectory").mockImplementation(() => {
      throw Object.assign(new Error("directory sync failed"), { code: "EIO" });
    });
    try {
      expect(
        sender.port.recordDesktopDraftDelivery({
          draftId: DRAFT,
          target: { hostId: HOST, accountId: ALICE },
        }),
      ).toBe(false);
      expect(sibling.port.useLandingSendStamps.getState().ledgerRead).toBe(
        "held",
      );
      expect(sibling.port.useLandingSendStamps.getState().view).toBeNull();
      expect(presented()).toEqual({ tabs: [], draftRows: [] });
      expect(textOf(sibling, healthyId)).toEqual(doc("keep it"));
    } finally {
      fault.mockRestore();
    }

    main.clock.advance(1_000);
    expect(sibling.port.useLandingSendStamps.getState().ledgerRead).toBe(
      "readable",
    );
    expect(presented()).toEqual({
      tabs: [healthyId],
      draftRows: [healthyId],
    });
  });

  it("filters a first snapshot serialized before the delivery", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
    await writeDraft(sender, DRAFT, "ship it");
    const snapshot = main.windows.landingProjection("w1");
    main.hold("w2");
    await confirmDelivered(sender, DRAFT, ALICE);

    sibling.drafts.setLandingDraftDesktopProjectionBridge(null);
    sibling.drafts.applyLandingDraftDesktopProjection(snapshot);
    expect(shownDrafts(sibling)).toEqual([]);
  });

  it("keeps a delivery while the window file has not saved its removal, whatever a later delivery with nothing to remove does", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    await landed(main.disk.flush());
    // The window file cannot be saved from here on.
    const windowFile = join(main.directory, "desktop-windows.json");
    await rename(windowFile, `${windowFile}.saved`);
    await mkdir(windowFile);

    await confirmDelivered(window, DRAFT, ALICE);
    await confirmDelivered(window, "draft-never-shown", ALICE);
    window.drive();
    await elapse(0);
    // Main has dropped the row, but only in memory: the window file still holds it.
    expect(main.windows.get("w1").landingDrafts).toEqual([]);
    expect(main.view().deliveries.map(({ draftId }) => draftId)).toEqual([
      DRAFT,
      "draft-never-shown",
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
    await confirmDelivered(origin, DRAFT, ALICE);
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
    await confirmDelivered(sender, DRAFT, ALICE);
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
    other.driveWithRetractHosts([]);
    await eventually(() =>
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
    await confirmDelivered(sender, DRAFT, ALICE);
    await landed(main.disk.flush());
    expect(host.deleteAttempts).toEqual([]);

    main.closeWindow("w2");
    await eventually(() => expect(main.view().deliveries).toEqual([]));
    expect(host.deleteAttempts).toEqual([DRAFT]);
  });

  it("never brings a delivered draft back from a write made before the delivery, whole or as an edit", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    const row = main.windows.get("w1").landingDrafts.at(0);
    if (row === undefined) throw new Error("no row");
    await confirmDelivered(window, DRAFT, ALICE);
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

  it("serves no delivered draft from a window file written before the delivery", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const window = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(window, DRAFT, "ship it");
    await landed(main.disk.flush());
    const windowFile = join(main.directory, "desktop-windows.json");
    const beforeDelivery = await readFile(windowFile, "utf8");
    await confirmDelivered(window, DRAFT, ALICE);
    await elapse(0);
    await landed(main.close());
    mains.splice(mains.indexOf(main), 1);

    // A crash left the window file as it was before the delivery.
    await writeFile(windowFile, beforeDelivery);
    const relaunched = await startMain(main.directory);
    expect(relaunched.draftIds("w1")).toEqual([]);
  });
});

/// <reference types="node" />
import { rm } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import { CURRENT_EPIC_VERSION } from "@traycer-clients/shared/epic/epic-version";
import { nodeUndeliveredSendsFs } from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import type { HostRpcRegistry } from "@/lib/host";
import {
  connectUndeliveredSendsPreferences,
  UndeliveredSendsTestMain,
} from "@/lib/persist/__tests__/undelivered-sends-test-main";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import type { HeldLandingSendClient } from "@/lib/epics/held-landing-sends";
import type { LandingCreateRequest } from "@/stores/epics/initial-chat-handoff-store";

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
// What Clear local app state reaches beyond the stores under test, as the
// wipe suite stubs it.
vi.mock("@/lib/windows/per-window-projection-debounce", () => ({
  drainActiveDesktopPerWindowProjection: () => Promise.resolve(),
}));
vi.mock("@/stores/tabs/desktop-tabs-persistence", () => ({
  drainDesktopTabsPersistence: () => Promise.resolve(),
}));
vi.mock("@/lib/tab-recovery/history", () => ({
  resetTabRecoveryHistory: () => Promise.resolve(),
  pruneRecoveryDraft: () => undefined,
}));
vi.mock("@/stores/epics/canvas/canvas-browser-storage", () => ({
  CANVAS_BROWSER_DB_NAME: "traycer-gui-app:epic-canvas",
  retireCanvasBrowserStorage: () => Promise.resolve(),
}));
vi.mock("@/lib/appearance/appearance-cache", () => ({
  APPEARANCE_DB_NAME: "traycer-gui-app:appearance",
  clearAppearanceCache: () => Promise.resolve(),
}));

const ALICE = "user-alice";
const BOB = "user-bob";
const HOST = "host-2";
const DRAFT = "draft-1";
const HANDOFFS = "traycer-gui-app:initial-chat-handoffs";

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

/**
 * The host: off the network until `reachable`, and it creates an epic once
 * per idempotency key, as the real one dedupes a keyed `epic.create`. Its
 * errors are built from the asking window's module graph, so that window
 * reads them by class.
 */
class FakeHost {
  reachable = false;
  /** While `false` a create goes out and its reply is lost, uncreated. */
  answersCreates = true;
  /** The host's answer to the next creates; `null` creates the epic. */
  refusesWith: string | null = null;
  readonly epics = new Set<string>();
  readonly creates: {
    readonly key: string | null;
    readonly params: LandingCreateRequest;
  }[] = [];

  client(messenger: Messenger): HeldLandingSendClient {
    const request = ((method: string, params: { taskIds: string[] }) => {
      if (!this.reachable)
        return Promise.reject(unreachable(messenger, method));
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
      requestWithOptions: (_method, params, options) => {
        if (!this.reachable) {
          return Promise.reject(unreachable(messenger, "epic.create"));
        }
        this.creates.push({ key: options.idempotencyKey, params });
        if (!this.answersCreates) {
          return Promise.reject(
            new messenger.HostTransportFailureError({
              code: "RPC_ERROR",
              message: "the connection closed before a reply",
              requestId: "create",
              method: "epic.create",
              fatalDetails: null,
            }),
          );
        }
        if (this.refusesWith !== null) {
          return Promise.reject(
            new messenger.HostRpcError({
              code: "RPC_ERROR",
              message: this.refusesWith,
              requestId: "create",
              method: "epic.create",
              fatalDetails: null,
            }),
          );
        }
        this.epics.add(params.epic.id);
        return Promise.resolve({ roomInfo: null, initialTurnStarted: true });
      },
    };
  }
}

function unreachable(
  messenger: Messenger,
  method: string,
): InstanceType<Messenger["RetryableTransportError"]> {
  return new messenger.RetryableTransportError({
    code: "RPC_ERROR",
    message: "connection refused",
    requestId: "dial",
    method,
    fatalDetails: null,
    replaySafetyFromKey: false,
  });
}

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function createRequest(epicId: string, userId: string): LandingCreateRequest {
  return {
    epic: {
      id: epicId,
      title: "",
      initialUserPrompt: "fix the login bug",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "todo",
      createdAt: 1,
      updatedAt: 1,
      createdBy: "alice@example.com",
      version: CURRENT_EPIC_VERSION,
    },
    repoIdentifiers: [],
    workspaces: [],
    chat: {
      chatId: `chat-${epicId}`,
      parentId: null,
      hostId: HOST,
      title: "",
      workspaceMode: "folderless",
      worktreeIntent: null,
      initialMessage: {
        messageId: `message-${epicId}`,
        clientActionId: `action-${epicId}`,
        content: MESSAGE_CONTENT,
        sender: { type: "user", userId },
        settings: PICKED_SETTINGS,
        accountContext: { type: "PERSONAL" },
        sentFromHostId: null,
      },
    },
    owner: null,
  };
}

/** One renderer: its own module graph, reaching main through its own bridge. */
interface HeldWindow {
  readonly handoffs: typeof import("@/stores/epics/initial-chat-handoff-store");
  readonly held: typeof import("@/lib/epics/held-landing-sends");
  readonly drafts: typeof import("@/stores/home/landing-draft-store");
  readonly auth: typeof import("@/stores/auth/auth-store");
  readonly preferences: typeof import("@/lib/persist/preference-storage");
  readonly wipe: typeof import("@/lib/persist/wipe");
  /** Starts this window's driver, as the app mounts it. */
  readonly drive: () => void;
}

const stops: (() => void)[] = [];

async function openWindow(
  main: UndeliveredSendsTestMain,
  window: {
    readonly id: string;
    readonly userId: string | null;
    readonly host: FakeHost;
    /** The landing draft it shows. */
    readonly draftId: string;
  },
): Promise<HeldWindow> {
  const { id: windowId, userId, host, draftId } = window;
  vi.resetModules();
  const port = await import("@/lib/persist/undelivered-sends-port");
  // The desktop entry installs the channel before the app's stores load.
  port.installDesktopUndeliveredSends(main.bridgeFor(windowId));
  const auth = await import("@/stores/auth/auth-store");
  signIn(auth, userId);
  const handoffs = await import("@/stores/epics/initial-chat-handoff-store");
  const held = await import("@/lib/epics/held-landing-sends");
  const messenger =
    await import("@traycer-clients/shared/host-transport/host-messenger");
  const drafts = await import("@/stores/home/landing-draft-store");
  showDraft(drafts, draftId);
  return {
    handoffs,
    held,
    drafts,
    auth,
    preferences: await import("@/lib/persist/preference-storage"),
    wipe: await import("@/lib/persist/wipe"),
    drive: () => {
      stops.push(
        held.startHeldLandingSends({
          clientFor: () => host.client(messenger),
        }),
      );
    },
  };
}

/** The landing draft a window shows, holding the message about to be sent. */
function showDraft(
  drafts: typeof import("@/stores/home/landing-draft-store"),
  draftId: string,
): void {
  drafts.useLandingDraftStore.setState({
    drafts: [
      {
        id: draftId,
        content: MESSAGE_CONTENT,
        selection: null,
        lastTouchedAt: 1,
        settings: null,
        composerMode: "chat",
        workspace: drafts.emptyLandingDraftWorkspaceSnapshot(),
        ...drafts.freshLandingMirrorState(),
      },
    ],
    activeDraftId: draftId,
  });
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

/** Send from the landing draft as the composer does, the create held. */
function pressSend(
  window: HeldWindow,
  epicId: string,
  userId: string,
  draftId: string,
): void {
  const draft = window.drafts.useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === draftId);
  if (draft === undefined) throw new Error("no draft");
  const scope = { hostId: HOST, userId, epicId };
  const saved = window.handoffs.registerInitialChatHandoff({
    ...scope,
    chatId: `chat-${epicId}`,
    content: MESSAGE_CONTENT,
    settings: PICKED_SETTINGS,
    worktreeIntent: null,
    placement: null,
    messageId: `message-${epicId}`,
    clientActionId: `action-${epicId}`,
    createdAt: 1,
    landing: {
      draftId,
      draftFingerprint: window.handoffs.landingDraftFingerprint(draft.content),
      request: null,
      landedAt: null,
    },
  });
  expect(saved).toBe(true);
  expect(
    window.handoffs.saveLandingRequest(
      scope,
      `action-${epicId}`,
      createRequest(epicId, userId),
    ),
  ).toBe(true);
}

function handoffOf(window: HeldWindow, epicId: string, userId: string) {
  return window.handoffs.selectInitialChatHandoff(
    window.handoffs.useInitialChatHandoffStore.getState(),
    { hostId: HOST, userId, epicId },
  );
}

function draftIds(window: HeldWindow): string[] {
  return window.drafts.useLandingDraftStore
    .getState()
    .drafts.map(({ id }) => id);
}

/** Let the drivers' reads, locks and timers run, `ms` of fake time. */
async function settle(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

const mains: UndeliveredSendsTestMain[] = [];

async function start(
  directory: string | null,
): Promise<UndeliveredSendsTestMain> {
  const main = await UndeliveredSendsTestMain.start(
    directory,
    nodeUndeliveredSendsFs,
  );
  mains.push(main);
  return main;
}

beforeEach(() => {
  localStorage.clear();
  toasts.error.mockClear();
  toasts.info.mockClear();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: new SharedLocks(),
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, "locks");
  const folders = new Set(mains.map((main) => main.directory));
  for (const main of mains.splice(0)) await main.close();
  for (const folder of folders) {
    await rm(folder, { recursive: true, force: true });
  }
});

describe("a landing Send held without an answer", () => {
  it("is sent again under its epic id when its account signs back in, never as another account", async () => {
    const host = new FakeHost();
    const main = await start(null);
    const window = await openWindow(main, {
      id: "w0",
      userId: ALICE,
      host,
      draftId: DRAFT,
    });
    window.drive();
    pressSend(window, "epic-1", ALICE, DRAFT);
    await settle(5_000);
    expect(host.creates).toEqual([]);

    // Sign out while held, then the host comes back under another account.
    signIn(window.auth, null);
    signIn(window.auth, BOB);
    host.reachable = true;
    await settle(120_000);
    expect(host.creates).toEqual([]);
    expect(handoffOf(window, "epic-1", ALICE)?.landing?.landedAt).toBeNull();

    signIn(window.auth, ALICE);
    await settle(1_000);
    expect(host.creates).toEqual([
      { key: "epic-1", params: createRequest("epic-1", ALICE) },
    ]);
    expect(host.epics).toEqual(new Set(["epic-1"]));
    expect(handoffOf(window, "epic-1", ALICE)).toMatchObject({
      status: "sending",
    });
    expect(
      handoffOf(window, "epic-1", ALICE)?.landing?.landedAt,
    ).not.toBeNull();
  });

  it("is delivered once after a relaunch, and a create whose answer was lost is found, not sent again", async () => {
    const host = new FakeHost();
    const main = await start(null);
    const before = await openWindow(main, {
      id: "w0",
      userId: ALICE,
      host,
      draftId: DRAFT,
    });
    pressSend(before, "epic-held", ALICE, DRAFT);
    // This one reached the host; only its answer was lost.
    pressSend(before, "epic-answered", ALICE, DRAFT);
    host.epics.add("epic-answered");

    // A kill, a renderer wipe: nothing of the window survives but main.
    localStorage.clear();
    await main.close();
    const relaunched = await start(main.directory);
    const after = await openWindow(relaunched, {
      id: "w0",
      userId: ALICE,
      host,
      draftId: DRAFT,
    });
    after.drive();
    host.reachable = true;
    await settle(1_000);

    expect(host.creates.map(({ key }) => key)).toEqual(["epic-held"]);
    for (const epicId of ["epic-held", "epic-answered"]) {
      expect(handoffOf(after, epicId, ALICE)?.landing?.landedAt).not.toBeNull();
    }
    await settle(600_000);
    expect(host.creates).toHaveLength(1);
  });

  it("waits out any hold, fails only on the host's answer, and shows that failure", async () => {
    const host = new FakeHost();
    const main = await start(null);
    const window = await openWindow(main, {
      id: "w0",
      userId: ALICE,
      host,
      draftId: DRAFT,
    });
    window.drive();
    pressSend(window, "epic-1", ALICE, DRAFT);

    // Well past the 90 s at which the composer's own create gives up.
    await settle(10 * 60_000);
    expect(handoffOf(window, "epic-1", ALICE)).toMatchObject({
      status: "pending",
      landing: { landedAt: null },
    });
    expect(toasts.error).not.toHaveBeenCalled();
    // Back, but every reply to the create is lost.
    host.reachable = true;
    host.answersCreates = false;
    await settle(10 * 60_000);
    expect(host.creates.length).toBeGreaterThan(1);
    expect(handoffOf(window, "epic-1", ALICE)?.landing?.landedAt).toBeNull();
    expect(toasts.error).not.toHaveBeenCalled();
    host.answersCreates = true;
    await settle(30_000);
    expect(new Set(host.creates.map(({ key }) => key))).toEqual(
      new Set(["epic-1"]),
    );
    expect(host.epics).toEqual(new Set(["epic-1"]));
    expect(
      handoffOf(window, "epic-1", ALICE)?.landing?.landedAt,
    ).not.toBeNull();

    showDraft(window.drafts, "draft-2");
    pressSend(window, "epic-2", ALICE, "draft-2");
    host.refusesWith = "The workspace is not on this device.";
    await settle(1_000);
    expect(handoffOf(window, "epic-2", ALICE)).toMatchObject({
      status: "failed",
    });
    expect(handoffOf(window, "epic-2", ALICE)?.landing).toBeUndefined();
    expect(toasts.error).toHaveBeenCalled();
    // Failed, its draft is the person's to send again.
    expect(
      window.handoffs.selectHeldLandingSendForDraft(
        window.handoffs.useInitialChatHandoffStore.getState(),
        "draft-2",
      ),
    ).toBeNull();
    expect(draftIds(window)).toEqual(["draft-2"]);
  });

  it("takes its draft out of every window once delivered, but not a draft edited since", async () => {
    const host = new FakeHost();
    const main = await start(null);
    const first = await openWindow(main, {
      id: "w0",
      userId: ALICE,
      host,
      draftId: DRAFT,
    });
    const second = await openWindow(main, {
      id: "w1",
      userId: ALICE,
      host,
      draftId: DRAFT,
    });
    first.drive();
    second.drive();
    pressSend(first, "epic-1", ALICE, DRAFT);
    host.reachable = true;
    await settle(1_000);

    expect(host.creates.map(({ key }) => key)).toEqual(["epic-1"]);
    expect(draftIds(first)).toEqual([]);
    expect(draftIds(second)).toEqual([]);
    expect(toasts.info).toHaveBeenCalledTimes(1);

    const third = await openWindow(main, {
      id: "w2",
      userId: ALICE,
      host,
      draftId: "draft-2",
    });
    third.drive();
    const fourth = await openWindow(main, {
      id: "w3",
      userId: ALICE,
      host,
      draftId: "draft-2",
    });
    host.reachable = false;
    pressSend(third, "epic-2", ALICE, "draft-2");
    fourth.drafts.useLandingDraftStore
      .getState()
      .setDraftContent("draft-2", doc("and the signup bug"), null);
    fourth.drive();
    host.reachable = true;
    await settle(5_000);
    expect(host.creates.map(({ key }) => key)).toEqual(["epic-1", "epic-2"]);
    expect(draftIds(third)).toEqual([]);
    expect(draftIds(fourth)).toEqual(["draft-2"]);
  });

  it("shows as sending in a sibling window, never as a draft to send, until it lands", async () => {
    const host = new FakeHost();
    const main = await start(null);
    const first = await openWindow(main, {
      id: "w0",
      userId: ALICE,
      host,
      draftId: DRAFT,
    });
    const second = await openWindow(main, {
      id: "w1",
      userId: ALICE,
      host,
      draftId: DRAFT,
    });
    second.drive();
    pressSend(first, "epic-1", ALICE, DRAFT);
    await settle(5_000);

    const heldIn = (window: HeldWindow) =>
      window.handoffs.selectHeldLandingSendForDraft(
        window.handoffs.useInitialChatHandoffStore.getState(),
        DRAFT,
      );
    expect(heldIn(second)).toMatchObject({ epicId: "epic-1", userId: ALICE });
    // Another account's window shows it too, as that account's.
    const other = await openWindow(main, {
      id: "w2",
      userId: BOB,
      host,
      draftId: DRAFT,
    });
    expect(heldIn(other)).toMatchObject({ userId: ALICE });

    host.reachable = true;
    await settle(30_000);
    expect(heldIn(first)).toBeNull();
    expect(heldIn(second)).toBeNull();
  });

  it("is kept through an accepted Clear, which takes its draft, and delivered after a relaunch", async () => {
    const host = new FakeHost();
    const main = await start(null);
    const window = await openWindow(main, {
      id: "w0",
      userId: ALICE,
      host,
      draftId: DRAFT,
    });
    pressSend(window, "epic-held", ALICE, DRAFT);
    pressSend(window, "epic-landed", ALICE, DRAFT);
    window.handoffs.useInitialChatHandoffStore
      .getState()
      .markLanded({ hostId: HOST, userId: ALICE, epicId: "epic-landed" }, 2);

    await window.preferences.openDesktopPreferences(
      connectUndeliveredSendsPreferences(main),
    );
    await window.wipe.clearAllPersistedStores({ hostClear: null });
    const kept = Object.values(
      window.handoffs.useInitialChatHandoffStore.getState().handoffs,
    ).map(({ epicId }) => epicId);
    expect(kept).toEqual(["epic-held"]);
    expect(draftIds(window)).toEqual([]);

    await main.close();
    const relaunched = await start(main.directory);
    const after = await openWindow(relaunched, {
      id: "w0",
      userId: ALICE,
      host,
      draftId: DRAFT,
    });
    after.drafts.useLandingDraftStore.setState({ drafts: [] });
    after.drive();
    host.reachable = true;
    await settle(1_000);
    expect(host.creates.map(({ key }) => key)).toEqual(["epic-held"]);
    expect(
      relaunched.read(
        `${HANDOFFS}:records:${encodeURIComponent(`${ALICE}\u001fepic-landed`)}`,
      ),
    ).toBeNull();
  });
});

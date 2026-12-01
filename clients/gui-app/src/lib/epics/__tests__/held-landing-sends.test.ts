/// <reference types="node" />
import { rm } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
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
 * The host, off the network until `reachable`. It is only ever asked whether
 * an epic exists: nothing settling a held send creates one.
 */
class FakeHost {
  reachable = false;
  /** While set, the host answers only once it settles. */
  beforeReply: Promise<void> | null = null;
  readonly epics = new Set<string>();
  /** The epics it was asked about, in order. */
  readonly asked: string[] = [];

  client(messenger: Messenger): HeldLandingSendClient {
    const request = ((method: string, params: { taskIds: string[] }) => {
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
      this.asked.push(...params.taskIds);
      const reply = this.beforeReply ?? Promise.resolve();
      return reply.then(() => ({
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
    return { request };
  }
}

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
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
  /** The landing drafts this window told main's copy of it to remove. */
  readonly removedInMain: string[];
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
    /** The landing drafts it shows. */
    readonly draftIds: readonly string[];
  },
): Promise<HeldWindow> {
  const { id: windowId, userId, host, draftIds: shown } = window;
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
  showDrafts(drafts, shown);
  // What main's copy of this window is told of its landing drafts.
  const removedInMain: string[] = [];
  drafts.setLandingDraftDesktopProjectionBridge({
    update: (patch) => {
      for (const edit of patch.landingDraftEdits ?? []) {
        if (edit.kind === "remove") removedInMain.push(edit.draftId);
      }
      return Promise.resolve();
    },
    flush: () => Promise.resolve(),
    dispose: () => undefined,
  });
  return {
    handoffs,
    held,
    drafts,
    auth,
    preferences: await import("@/lib/persist/preference-storage"),
    wipe: await import("@/lib/persist/wipe"),
    removedInMain,
    drive: () => {
      stops.push(
        held.startHeldLandingSends({
          clientFor: () => host.client(messenger),
        }),
      );
    },
  };
}

/** The landing drafts a window shows, each holding the message to send. */
function showDrafts(
  drafts: typeof import("@/stores/home/landing-draft-store"),
  draftIds: readonly string[],
): void {
  drafts.useLandingDraftStore.setState({
    drafts: draftIds.map((id) => ({
      id,
      content: MESSAGE_CONTENT,
      selection: null,
      lastTouchedAt: 1,
      settings: null,
      composerMode: "chat" as const,
      workspace: drafts.emptyLandingDraftWorkspaceSnapshot(),
      ...drafts.freshLandingMirrorState(),
    })),
    activeDraftId: draftIds[0] ?? null,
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

/**
 * Hold a Send of `draftId` as the composer registers it, now: its handoff,
 * and the draft it came from as sent. Answers whether it was saved.
 */
function pressSend(
  window: HeldWindow,
  epicId: string,
  userId: string,
  draftId: string,
): boolean {
  const draft = window.drafts.useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === draftId);
  if (draft === undefined) throw new Error("no draft");
  return window.handoffs.registerInitialChatHandoff({
    hostId: HOST,
    userId,
    epicId,
    chatId: `chat-${epicId}`,
    content: MESSAGE_CONTENT,
    settings: PICKED_SETTINGS,
    worktreeIntent: null,
    placement: null,
    messageId: `message-${epicId}`,
    clientActionId: `action-${epicId}`,
    createdAt: Date.now(),
    landing: {
      draftId,
      draftFingerprint: window.handoffs.landingDraftFingerprint(draft.content),
      landedAt: null,
    },
  });
}

function handoffOf(window: HeldWindow, epicId: string, userId: string) {
  return window.handoffs.selectInitialChatHandoff(
    window.handoffs.useInitialChatHandoffStore.getState(),
    { hostId: HOST, userId, epicId },
  );
}

function heldFor(window: HeldWindow, draftId: string) {
  return window.handoffs.selectHeldLandingSendForDraft(
    window.handoffs.useInitialChatHandoffStore.getState(),
    draftId,
  );
}

function draftIds(window: HeldWindow): string[] {
  return window.drafts.useLandingDraftStore
    .getState()
    .drafts.map(({ id }) => id);
}

function recordKey(userId: string, epicId: string): string {
  return `${HANDOFFS}:records:${encodeURIComponent(`${userId}\u001f${epicId}`)}`;
}

/** Let the windows' reads, locks and timers run, `ms` of fake time. */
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
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(1_767_225_600_000);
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
  it("is settled by its own account at the deadline set at Send, which a sign-out and sign-in do not restart", async () => {
    const host = new FakeHost();
    const main = await start(null);
    const window = await openWindow(main, {
      id: "w0",
      userId: ALICE,
      host,
      draftIds: [DRAFT],
    });
    window.drive();
    expect(pressSend(window, "epic-1", ALICE, DRAFT)).toBe(true);
    // The create reached the host; its answer was lost with the identity.
    host.epics.add("epic-1");
    host.reachable = true;
    await settle(5_000);
    signIn(window.auth, null);
    await settle(55_000);
    signIn(window.auth, ALICE);
    await settle(29_999);
    expect(host.asked).toEqual([]);
    expect(handoffOf(window, "epic-1", ALICE)?.landing?.landedAt).toBeNull();

    await settle(1);
    expect(host.asked).toEqual(["epic-1"]);
    expect(
      handoffOf(window, "epic-1", ALICE)?.landing?.landedAt,
    ).not.toBeNull();
    expect(draftIds(window)).toEqual([]);
  });

  it("is retired at its deadline under another account, with no look at the host, and its draft handed back", async () => {
    const host = new FakeHost();
    host.reachable = true;
    const main = await start(null);
    const window = await openWindow(main, {
      id: "w0",
      userId: ALICE,
      host,
      draftIds: [DRAFT],
    });
    window.drive();
    expect(pressSend(window, "epic-1", ALICE, DRAFT)).toBe(true);
    await settle(5_000);
    signIn(window.auth, null);
    signIn(window.auth, BOB);
    await settle(84_999);
    expect(heldFor(window, DRAFT)?.userId).toBe(ALICE);

    await settle(1);
    expect(host.asked).toEqual([]);
    expect(handoffOf(window, "epic-1", ALICE)).toMatchObject({
      status: "failed",
    });
    expect(heldFor(window, DRAFT)).toBeNull();
    expect(draftIds(window)).toEqual([DRAFT]);
    expect(toasts.error).toHaveBeenCalledTimes(1);
  });

  it("after a relaunch, is settled at the deadline set at Send: delivered if the host has it, else handed back", async () => {
    const host = new FakeHost();
    const main = await start(null);
    const before = await openWindow(main, {
      id: "w0",
      userId: ALICE,
      host,
      draftIds: [DRAFT, "draft-2"],
    });
    expect(pressSend(before, "epic-held", ALICE, DRAFT)).toBe(true);
    expect(pressSend(before, "epic-answered", ALICE, "draft-2")).toBe(true);
    host.epics.add("epic-answered");

    // A kill 30 s in: nothing of the window survives but main.
    await settle(30_000);
    localStorage.clear();
    await main.close();
    const relaunched = await start(main.directory);
    const after = await openWindow(relaunched, {
      id: "w0",
      userId: ALICE,
      host,
      draftIds: [DRAFT, "draft-2"],
    });
    after.drive();
    host.reachable = true;
    await settle(59_000);
    expect(host.asked).toEqual([]);
    expect(heldFor(after, DRAFT)?.epicId).toBe("epic-held");

    await settle(1_000);
    expect(host.asked.toSorted()).toEqual(["epic-answered", "epic-held"]);
    expect(
      handoffOf(after, "epic-answered", ALICE)?.landing?.landedAt,
    ).not.toBeNull();
    expect(handoffOf(after, "epic-held", ALICE)).toMatchObject({
      status: "failed",
    });
    expect(draftIds(after)).toEqual([DRAFT]);
    expect(heldFor(after, DRAFT)).toBeNull();
    expect(toasts.error).toHaveBeenCalledTimes(1);
  });

  it("gives up at 90 s, shows it, and nothing delivers it after, whenever the host comes back", async () => {
    const host = new FakeHost();
    const main = await start(null);
    const window = await openWindow(main, {
      id: "w0",
      userId: ALICE,
      host,
      draftIds: [DRAFT, "draft-gone"],
    });
    window.drive();
    const sentAt = Date.now();
    expect(pressSend(window, "epic-1", ALICE, DRAFT)).toBe(true);
    expect(pressSend(window, "epic-2", ALICE, "draft-gone")).toBe(true);
    // The composer's own create, cancelled at the deadline.
    const { release } = window.held.holdLandingSend("epic-1", sentAt);
    const create = window.held.landingSendDeadlineSignal("epic-1");
    // A draft that went while its Send was held still comes back as text.
    window.drafts.useLandingDraftStore.getState().deleteDraft("draft-gone");

    await settle(60_000);
    host.reachable = true;
    await settle(29_999);
    expect(handoffOf(window, "epic-1", ALICE)?.status).toBe("pending");
    expect(create?.aborted).toBe(false);
    expect(toasts.error).not.toHaveBeenCalled();
    await settle(1);
    expect(create?.aborted).toBe(true);
    release();
    await settle(0);

    expect(host.asked.toSorted()).toEqual(["epic-1", "epic-2"]);
    expect(handoffOf(window, "epic-1", ALICE)).toMatchObject({
      status: "failed",
    });
    expect(handoffOf(window, "epic-1", ALICE)?.landing).toBeUndefined();
    expect(heldFor(window, DRAFT)).toBeNull();
    expect(toasts.error).toHaveBeenCalledTimes(2);
    const drafts = window.drafts.useLandingDraftStore.getState().drafts;
    expect(drafts.map(({ id }) => id)).toContain(DRAFT);
    expect(
      drafts.filter(({ id }) => id !== DRAFT).map(({ content }) => content),
    ).toEqual([MESSAGE_CONTENT]);

    await settle(10 * 60_000);
    expect(host.asked).toHaveLength(2);
    expect(host.epics).toEqual(new Set());
    expect(main.read(recordKey(ALICE, "epic-1"))).toContain('"failed"');
  });

  it("takes its draft out of every window and main's copy of each once delivered, but not a draft edited since", async () => {
    const host = new FakeHost();
    host.reachable = true;
    const main = await start(null);
    const first = await openWindow(main, {
      id: "w0",
      userId: ALICE,
      host,
      draftIds: [DRAFT],
    });
    const second = await openWindow(main, {
      id: "w1",
      userId: ALICE,
      host,
      draftIds: [DRAFT],
    });
    first.drive();
    second.drive();
    expect(pressSend(first, "epic-1", ALICE, DRAFT)).toBe(true);
    host.epics.add("epic-1");
    await settle(90_000);

    expect(host.asked).toEqual(["epic-1"]);
    expect(draftIds(first)).toEqual([]);
    expect(draftIds(second)).toEqual([]);
    expect(first.removedInMain).toEqual([DRAFT]);
    expect(second.removedInMain).toEqual([DRAFT]);
    expect(toasts.info).toHaveBeenCalledTimes(1);

    const third = await openWindow(main, {
      id: "w2",
      userId: ALICE,
      host,
      draftIds: ["draft-2"],
    });
    const fourth = await openWindow(main, {
      id: "w3",
      userId: ALICE,
      host,
      draftIds: ["draft-2"],
    });
    third.drive();
    fourth.drive();
    expect(pressSend(third, "epic-2", ALICE, "draft-2")).toBe(true);
    host.epics.add("epic-2");
    fourth.drafts.useLandingDraftStore
      .getState()
      .setDraftContent("draft-2", doc("and the signup bug"), null);
    await settle(90_000);
    expect(draftIds(third)).toEqual([]);
    expect(third.removedInMain).toEqual(["draft-2"]);
    expect(draftIds(fourth)).toEqual(["draft-2"]);
    expect(fourth.removedInMain).toEqual([]);
  });

  it("holds its draft in a sibling window, never as a draft to send, until it is handed back", async () => {
    const host = new FakeHost();
    host.reachable = true;
    const main = await start(null);
    const first = await openWindow(main, {
      id: "w0",
      userId: ALICE,
      host,
      draftIds: [DRAFT],
    });
    const second = await openWindow(main, {
      id: "w1",
      userId: ALICE,
      host,
      draftIds: [DRAFT],
    });
    second.drive();
    expect(pressSend(first, "epic-1", ALICE, DRAFT)).toBe(true);
    await settle(5_000);
    expect(heldFor(second, DRAFT)).toMatchObject({
      epicId: "epic-1",
      userId: ALICE,
    });
    // Another account's window holds it too, as that account's.
    const other = await openWindow(main, {
      id: "w2",
      userId: BOB,
      host,
      draftIds: [DRAFT],
    });
    expect(heldFor(other, DRAFT)).toMatchObject({ userId: ALICE });

    await settle(85_000);
    expect(heldFor(first, DRAFT)).toBeNull();
    expect(heldFor(second, DRAFT)).toBeNull();
    expect(draftIds(second)).toEqual([DRAFT]);
  });

  it("admits one Send of a draft when a sibling sends it before hearing of the first", async () => {
    const host = new FakeHost();
    const main = await start(null);
    const first = await openWindow(main, {
      id: "w0",
      userId: ALICE,
      host,
      draftIds: [DRAFT],
    });
    const sibling = await openWindow(main, {
      id: "w1",
      userId: ALICE,
      host,
      draftIds: [DRAFT],
    });
    main.hold("w1");
    const sends: string[] = [];
    const send = (window: HeldWindow, epicId: string) =>
      window.held.admitLandingDraftSend(DRAFT, () => {
        expect(pressSend(window, epicId, ALICE, DRAFT)).toBe(true);
        sends.push(epicId);
      });
    await expect(send(first, "epic-first")).resolves.toBe("admitted");
    expect(heldFor(sibling, DRAFT)).toBeNull();
    await expect(send(sibling, "epic-second")).resolves.toBe("held");

    expect(sends).toEqual(["epic-first"]);
    expect(main.read(recordKey(ALICE, "epic-first"))).not.toBeNull();
    expect(main.read(recordKey(ALICE, "epic-second"))).toBeNull();
    expect(heldFor(sibling, DRAFT)?.epicId).toBe("epic-first");
  });

  it("refuses a Send whose check against the other windows could not be read", async () => {
    const host = new FakeHost();
    const main = await start(null);
    const first = await openWindow(main, {
      id: "w0",
      userId: ALICE,
      host,
      draftIds: [DRAFT],
    });
    const bridgeFor = main.bridgeFor.bind(main);
    let failList = false;
    vi.spyOn(main, "bridgeFor").mockImplementation((id) => {
      const bridge = bridgeFor(id);
      return {
        ...bridge,
        call: (request) => {
          if (
            failList &&
            request.kind === "list" &&
            request.name === HANDOFFS
          ) {
            failList = false;
            return { kind: "unavailable", reason: "held for one read" };
          }
          return bridge.call(request);
        },
      };
    });
    const sibling = await openWindow(main, {
      id: "w1",
      userId: ALICE,
      host,
      draftIds: [DRAFT],
    });
    main.hold("w1");
    expect(pressSend(first, "epic-first", ALICE, DRAFT)).toBe(true);
    expect(heldFor(sibling, DRAFT)).toBeNull();
    failList = true;
    const admission = await sibling.held.admitLandingDraftSend(DRAFT, () => {
      expect(pressSend(sibling, "epic-second", ALICE, DRAFT)).toBe(true);
    });
    expect(admission).toBe("unchecked");
    expect(main.read(recordKey(ALICE, "epic-second"))).toBeNull();
  });

  it("takes a delivered draft out of a window whose drafts load after it landed", async () => {
    const host = new FakeHost();
    host.reachable = true;
    const main = await start(null);
    const first = await openWindow(main, {
      id: "w0",
      userId: ALICE,
      host,
      draftIds: [DRAFT],
    });
    const late = await openWindow(main, {
      id: "w1",
      userId: ALICE,
      host,
      draftIds: [],
    });
    first.drive();
    late.drive();
    expect(pressSend(first, "epic-1", ALICE, DRAFT)).toBe(true);
    host.epics.add("epic-1");
    await settle(90_000);
    expect(draftIds(first)).toEqual([]);
    expect(handoffOf(late, "epic-1", ALICE)?.landing?.landedAt).not.toBeNull();

    showDrafts(late.drafts, [DRAFT]);
    await settle(0);
    expect(draftIds(late)).toEqual([]);
    expect(late.removedInMain).toEqual([DRAFT]);
  });

  it("hands nothing back when an accepted Clear overtakes the deadline's look", async () => {
    const host = new FakeHost();
    host.reachable = true;
    const answer = Promise.withResolvers<void>();
    host.beforeReply = answer.promise;
    const main = await start(null);
    const window = await openWindow(main, {
      id: "w0",
      userId: ALICE,
      host,
      draftIds: [DRAFT],
    });
    window.drive();
    expect(pressSend(window, "epic-1", ALICE, DRAFT)).toBe(true);
    await settle(90_000);
    expect(host.asked).toEqual(["epic-1"]);
    // The Clear is heard through the preferences before the sends' notice.
    main.hold("w0");
    await window.preferences.openDesktopPreferences(
      connectUndeliveredSendsPreferences(main),
    );
    await window.wipe.clearAllPersistedStores({ hostClear: null });
    expect(main.read(recordKey(ALICE, "epic-1"))).toBeNull();
    expect(draftIds(window)).toEqual([]);

    answer.resolve();
    await settle(1_000);
    expect(draftIds(window)).toEqual([]);
    expect(main.read(recordKey(ALICE, "epic-1"))).toBeNull();
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("leaves nothing to hand back once an accepted Clear took it", async () => {
    const host = new FakeHost();
    host.reachable = true;
    const main = await start(null);
    const window = await openWindow(main, {
      id: "w0",
      userId: ALICE,
      host,
      draftIds: [DRAFT],
    });
    window.drive();
    expect(pressSend(window, "epic-1", ALICE, DRAFT)).toBe(true);
    await window.preferences.openDesktopPreferences(
      connectUndeliveredSendsPreferences(main),
    );
    await window.wipe.clearAllPersistedStores({ hostClear: null });
    expect(
      window.handoffs.useInitialChatHandoffStore.getState().handoffs,
    ).toEqual({});
    expect(main.read(recordKey(ALICE, "epic-1"))).toBeNull();

    await settle(10 * 60_000);
    expect(host.asked).toEqual([]);
    expect(draftIds(window)).toEqual([]);
    expect(toasts.error).not.toHaveBeenCalled();
  });
});

/// <reference types="node" />
import { mkdir, readFile, rename, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { EMPTY_LANDING_DRAFT_CONTENT } from "@/stores/home/landing-draft-content";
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

const ALICE = "user-alice";
const BOB = "user-bob";
const HOST = "host-2";
const DRAFT = "draft-1";
const DEADLINE_MS = 90_000;
const SETTLE_RETRY_MS = 5_000;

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
 * an epic exists: nothing settling a send creates one.
 */
class FakeHost {
  reachable = true;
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

/** One renderer: its own module graph, reaching main through its preload. */
interface SendWindow {
  readonly id: string;
  readonly held: typeof import("@/lib/epics/held-landing-sends");
  readonly port: typeof import("@/lib/persist/landing-sends-port");
  readonly drafts: typeof import("@/stores/home/landing-draft-store");
  readonly auth: typeof import("@/stores/auth/auth-store");
  readonly retirement: typeof import("@/lib/drafts/landing-draft-retirement");
  /** Starts this window's driver, as the app mounts it. */
  readonly drive: () => void;
}

const stops: (() => void)[] = [];
const mains: LandingSendsTestMain[] = [];

async function openWindow(
  main: LandingSendsTestMain,
  window: {
    readonly id: string;
    readonly userId: string | null;
    readonly host: FakeHost;
  },
): Promise<SendWindow> {
  vi.resetModules();
  const preload = main.openWindow(window.id);
  const port = await import("@/lib/persist/landing-sends-port");
  // The desktop entry installs the channel before the app's stores load.
  port.installDesktopLandingSends(preload.landingSends);
  const auth = await import("@/stores/auth/auth-store");
  signIn(auth, window.userId);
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
  const messenger =
    await import("@traycer-clients/shared/host-transport/host-messenger");
  stops.push(() => {
    drafts.setLandingDraftDesktopProjectionBridge(null);
  });
  return {
    id: window.id,
    held,
    port,
    drafts,
    auth,
    retirement: await import("@/lib/drafts/landing-draft-retirement"),
    drive: () => {
      stops.push(
        held.startHeldLandingSends({
          clientFor: () => window.host.client(messenger),
        }),
      );
    },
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
      content: EMPTY_LANDING_DRAFT_CONTENT,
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
 * Wait for `work`, which waits on main's window file: its writes go out in
 * batches on a timer, and land on the real disk.
 */
async function landed<T>(work: Promise<T>): Promise<T> {
  const state = { done: false };
  const tracked = work.finally(() => {
    state.done = true;
  });
  while (!state.done) {
    await vi.advanceTimersByTimeAsync(100);
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
  return tracked;
}

/** Let the windows' reads, locks and timers run, `ms` of fake time. */
async function elapse(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

/**
 * Let main and the windows run until main's view stops changing: each
 * retirement main decides is heard and acknowledged in a further round.
 */
async function quiet(main: LandingSendsTestMain): Promise<void> {
  let before = "";
  for (let round = 0; round < 20; round += 1) {
    await landed(main.disk.flush());
    await elapse(0);
    const now = JSON.stringify(main.view());
    if (now === before) return;
    before = now;
  }
  throw new Error("main's view never settled");
}

async function startMain(directory: string | null) {
  const main = await LandingSendsTestMain.start(directory);
  mains.push(main);
  return main;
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
    expect(toasts.info).toHaveBeenCalledWith("Epic created in the background.");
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
    expect(toasts.error).toHaveBeenCalledWith("Couldn't create epic.");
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
    expect(toasts.error).toHaveBeenCalledWith("Couldn't create epic.");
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

  it("gives up at 90 s, cancels the create, says so, and nothing delivers it after, whenever the host comes back", async () => {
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
    await elapse(DEADLINE_MS);
    expect(create?.aborted).toBe(false);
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

    // It wakes, hears of them, and acknowledges once main holds its writes.
    main.deliver("w2");
    suspended.drive();
    await quiet(main);
    // The busy window, a bare preload, acknowledges main's retirements.
    busy.landingSends.call({
      kind: "ack",
      revision: main.view().deliveryRevision,
    });
    await quiet(main);
    expect(main.view().deliveries).toEqual([]);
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
      { stamps: {}, deliveryRevision: 0, deliveries: [] },
    ]);
  });

  it("retires a delivered draft no window keeps, after a relaunch too, so a host that offers it back is sent a delete and the row stays gone", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(sender, DRAFT, "ship it");
    // A closed window's copy, with no renderer to hear of the delivery.
    const row = main.windows.get("w1").landingDrafts.at(0);
    if (row === undefined) throw new Error("no row");
    await landed(
      main.windows.update("w3", {
        landingDraftEdits: [{ kind: "create", draft: row, clearRevision: 0 }],
      }),
    );
    const sent = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send") throw new Error(sent.reason);
    await sent.send.settle("landed");
    // The app quits before any window retired it.
    globalThis.localStorage.clear();
    await landed(main.close());
    mains.splice(mains.indexOf(main), 1);

    const relaunched = await startMain(main.directory);
    expect(relaunched.view().deliveries).toHaveLength(1);
    const after = await openWindow(relaunched, {
      id: "w1",
      userId: ALICE,
      host,
    });
    expect(after.retirement.landingDraftIsRetired(DRAFT)).toBe(false);
    // Another Send lands before this window has followed the deliveries.
    await writeDraft(after, "draft-2", "and this");
    const second = await pressSend(after, "epic-b", ALICE, "draft-2");
    if (second.kind !== "send") throw new Error(second.reason);
    await second.send.settle("landed");
    await landed(relaunched.disk.flush());
    await elapse(0);
    expect(relaunched.view().deliveries.map(({ draftId }) => draftId)).toEqual([
      DRAFT,
      "draft-2",
    ]);
    after.drive();
    await landed(relaunched.disk.flush());
    await elapse(0);
    expect(after.retirement.landingDraftIsRetired(DRAFT)).toBe(true);
    expect(relaunched.view().deliveries).toEqual([]);

    // The host that adopted the closed window's copy offers it back.
    const mirror = await import("@/lib/drafts/draft-mirror-coordinator");
    await mirror.applyIncomingDraftDocument(adoptedOffer(DRAFT, "host-a"));
    expect(
      after.drafts.useLandingDraftStore.getState().drafts.map(({ id }) => id),
    ).not.toContain(DRAFT);
    expect(
      after.retirement
        .pendingLandingDraftDeletesForHost("host-a")
        .map(({ draftId }) => draftId),
    ).toEqual([DRAFT]);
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

    main.loseNextReply("w1");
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
    expect(toasts.info).toHaveBeenCalledWith("Epic created in the background.");
    await landed(main.disk.flush());
    await elapse(0);
    expect(main.view().deliveries).toEqual([]);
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
    // Its copy was edited: this delivery removes nothing of its own.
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
    other.drive();
    await elapse(0);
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

  it("keeps a delivery while its retirement is kept only in memory, until storage holds it", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(sender, DRAFT, "ship it");
    const sent = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send") throw new Error(sent.reason);
    // Main takes every copy as sent out: no window keeps one.
    await sent.send.settle("landed");
    const write = Storage.prototype.setItem.bind(globalThis.localStorage);
    // Storage refuses retirement receipts only.
    const refused = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((key, value) => {
        if (sender.retirement.isLandingDraftRetirementKey(key))
          throw new DOMException("full", "QuotaExceededError");
        write(key, value);
      });

    sender.drive();
    await landed(main.disk.flush());
    await elapse(0);
    expect(sender.retirement.landingDraftIsRetired(DRAFT)).toBe(true);
    expect(main.view().deliveries).toHaveLength(1);

    refused.mockRestore();
    await elapse(SETTLE_RETRY_MS);
    await landed(main.disk.flush());
    await elapse(0);
    expect(
      Object.keys(globalThis.localStorage).filter((key) =>
        sender.retirement.isLandingDraftRetirementKey(key),
      ),
    ).toHaveLength(1);
    expect(main.view().deliveries).toEqual([]);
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

  it("once delivered, takes its draft out of every window and main's copy of each, but keeps a copy edited since, after a relaunch and in its reopened window too", async () => {
    const host = new FakeHost();
    host.epics.add("epic-a");
    const main = await startMain(null);
    const sending = await openWindow(main, { id: "w1", userId: ALICE, host });
    const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
    const closed = await openWindow(main, { id: "w3", userId: ALICE, host });
    await writeDraft(sending, DRAFT, "ship it");
    await writeDraft(sibling, DRAFT, "ship it");
    await writeDraft(closed, DRAFT, "ship it");
    main.hold("w3");
    await pressSend(sending, "epic-a", ALICE, DRAFT);
    // The sibling's copy is edited after the Send.
    await writeDraft(sibling, DRAFT, "ship it, and the docs");
    sending.drive();

    await elapse(DEADLINE_MS);
    expect(main.draftIds("w1")).toEqual([]);
    expect(main.draftIds("w3")).toEqual([]);
    expect(shownDrafts(sending)).toEqual([]);
    // The draft lives on in the sibling: nothing retires its id, so no
    // window's storage event or later hydration drops it, and no host delete
    // goes for it.
    expect(sending.retirement.landingDraftIsRetired(DRAFT)).toBe(false);
    expect(
      Object.keys(globalThis.localStorage).filter((key) =>
        sending.retirement.isLandingDraftRetirementKey(key),
      ),
    ).toEqual([]);
    expect(textOf(sibling, DRAFT)).toEqual(doc("ship it, and the docs"));
    expect(main.draftIds("w2")).toEqual([DRAFT]);

    // The held window's own write of the text as sent lands late: refused.
    await landed(closed.drafts.flushLandingDraftProjection());
    main.deliver("w3");
    expect(shownDrafts(closed)).toEqual([]);
    // Its notice took its copy alone too: still no receipt for a sibling's
    // storage event to act on.
    expect(
      Object.keys(globalThis.localStorage).filter((key) =>
        closed.retirement.isLandingDraftRetirementKey(key),
      ),
    ).toEqual([]);
    expect(textOf(sibling, DRAFT)).toEqual(doc("ship it, and the docs"));
    await landed(main.close());
    mains.splice(mains.indexOf(main), 1);
    const relaunched = await startMain(main.directory);
    expect(relaunched.draftIds("w1")).toEqual([]);
    expect(relaunched.draftIds("w3")).toEqual([]);
    expect(relaunched.windows.get("w2").landingDrafts).toMatchObject([
      { id: DRAFT, content: doc("ship it, and the docs") },
    ]);
    const reopened = await openWindow(relaunched, {
      id: "w2",
      userId: ALICE,
      host,
    });
    expect(textOf(reopened, DRAFT)).toEqual(doc("ship it, and the docs"));
  });

  it("keeps a sibling's edit that was on its way to main when the Send landed, after a relaunch and in its reopened window, while the text as sent stays out", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    const open = main.openWindow.bind(main);
    const editArrives = Promise.withResolvers<void>();
    let holdEdits = false;
    vi.spyOn(main, "openWindow").mockImplementation((id) => {
      const preload = open(id);
      if (id !== "w2") return preload;
      return {
        ...preload,
        // The sibling's edit is on its way to main.
        updateWindowState: async (patch) => {
          if (
            holdEdits &&
            (patch.landingDraftEdits ?? []).some(({ kind }) => kind === "set")
          )
            await editArrives.promise;
          return preload.updateWindowState(patch);
        },
      };
    });
    const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
    await writeDraft(sender, DRAFT, "ship it");
    await writeDraft(sibling, DRAFT, "ship it");
    const sent = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send") throw new Error(sent.reason);
    sender.drive();
    main.hold("w2");
    holdEdits = true;
    sibling.drafts.useLandingDraftStore
      .getState()
      .setDraftContent(DRAFT, doc("ship it, and the docs"), null);
    await elapse(0);
    expect(textOf(sibling, DRAFT)).toEqual(doc("ship it, and the docs"));
    const asSent = main.windows.get("w2").landingDrafts.at(0);
    if (asSent === undefined) throw new Error("no row");
    expect(asSent.content).toEqual(doc("ship it"));

    expect(await sent.send.settle("landed")).toBe("settled");
    sent.send.dropAsSent();
    expect(main.draftIds("w2")).toEqual([]);
    editArrives.resolve();
    await landed(sibling.drafts.flushLandingDraftProjection());
    expect(main.windows.get("w2").landingDrafts).toMatchObject([
      { id: DRAFT, content: doc("ship it, and the docs") },
    ]);
    // The sibling has not acknowledged: nothing retired the id meanwhile.
    await landed(main.disk.flush());
    await elapse(0);
    expect(sender.retirement.landingDraftIsRetired(DRAFT)).toBe(false);
    // A write of the text as sent is still refused.
    await landed(
      main.windows.update("w3", {
        landingDraftEdits: [
          { kind: "create", draft: asSent, clearRevision: 0 },
        ],
      }),
    );
    expect(main.draftIds("w3")).toEqual([]);

    await landed(main.close());
    mains.splice(mains.indexOf(main), 1);
    const relaunched = await startMain(main.directory);
    expect(relaunched.windows.get("w2").landingDrafts).toMatchObject([
      { id: DRAFT, content: doc("ship it, and the docs") },
    ]);
    const reopened = await openWindow(relaunched, {
      id: "w2",
      userId: ALICE,
      host,
    });
    expect(textOf(reopened, DRAFT)).toEqual(doc("ship it, and the docs"));
  });

  it("fences the content a Send delivered when its host offers it back, while another window's edited copy lives on", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    const adopted = adoptedOffer(DRAFT, "host-a");
    if (adopted.kind !== "landing") throw new Error("not a landing offer");
    const sentDoc: DraftDocument = {
      ...adopted,
      portable: { ...adopted.portable, content: doc("ship it") },
    };
    const senderMirror = await import("@/lib/drafts/draft-mirror-coordinator");
    await senderMirror.applyIncomingDraftDocument(sentDoc);
    await landed(sender.drafts.flushLandingDraftProjection());
    const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
    await writeDraft(sibling, DRAFT, "ship it, and the docs");
    const asSent = main.windows.get("w1").landingDrafts.at(0);
    if (asSent === undefined) throw new Error("no row");
    const sent = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send") throw new Error(sent.reason);
    expect(await sent.send.settle("landed")).toBe("settled");
    sent.send.dropAsSent();
    sender.drive();
    sibling.drive();
    await landed(main.disk.flush());
    await elapse(0);
    expect(main.view().deliveries).toMatchObject([
      { draftId: DRAFT, kept: true, final: true },
    ]);
    expect(sender.retirement.landingDraftIsRetired(DRAFT)).toBe(false);

    // A new window's mirror is offered the document as sent.
    const after = await openWindow(main, { id: "w3", userId: ALICE, host });
    const mirror = await import("@/lib/drafts/draft-mirror-coordinator");
    await mirror.applyIncomingDraftDocument(sentDoc);
    await landed(after.drafts.flushLandingDraftProjection());
    expect(textOf(after, DRAFT)).toBeNull();
    expect((await pressSend(after, "epic-b", ALICE, DRAFT)).kind).toBe(
      "refused",
    );
    // Main refuses it too, from any window.
    await landed(
      main.windows.update("w3", {
        landingDraftEdits: [
          { kind: "create", draft: asSent, clearRevision: 0 },
        ],
      }),
    );
    expect(main.draftIds("w3")).toEqual([]);
    expect(main.windows.get("w2").landingDrafts).toMatchObject([
      { id: DRAFT, content: doc("ship it, and the docs") },
    ]);
    expect(after.retirement.landingDraftIsRetired(DRAFT)).toBe(false);
  });

  it("keeps a sibling's edit on its way to main across a second Send of the same draft, and retires the id only once its latest delivery is final", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const w1 = await openWindow(main, { id: "w1", userId: ALICE, host });
    const w2 = await openWindow(main, { id: "w2", userId: ALICE, host });
    const open = main.openWindow.bind(main);
    const editArrives = Promise.withResolvers<void>();
    let holdEdits = false;
    vi.spyOn(main, "openWindow").mockImplementation((id) => {
      const preload = open(id);
      if (id !== "w3") return preload;
      return {
        ...preload,
        updateWindowState: async (patch) => {
          if (
            holdEdits &&
            (patch.landingDraftEdits ?? []).some(({ kind }) => kind === "set")
          )
            await editArrives.promise;
          return preload.updateWindowState(patch);
        },
      };
    });
    const w3 = await openWindow(main, { id: "w3", userId: ALICE, host });
    await writeDraft(w1, DRAFT, "first version");
    await writeDraft(w2, DRAFT, "second version");
    await writeDraft(w3, DRAFT, "second version");
    w1.drive();
    w2.drive();
    w3.drive();
    const first = await pressSend(w1, "epic-a", ALICE, DRAFT);
    if (first.kind !== "send") throw new Error(first.reason);
    expect(await first.send.settle("landed")).toBe("settled");
    first.send.dropAsSent();
    await landed(main.disk.flush());
    await elapse(0);
    expect(main.view().deliveries).toMatchObject([{ final: true, kept: true }]);

    main.hold("w3");
    holdEdits = true;
    const second = await pressSend(w2, "epic-b", ALICE, DRAFT);
    if (second.kind !== "send") throw new Error(second.reason);
    w3.drafts.useLandingDraftStore
      .getState()
      .setDraftContent(DRAFT, doc("third version"), null);
    await elapse(0);
    expect(main.windows.get("w3").landingDrafts).toMatchObject([
      { id: DRAFT, content: doc("second version") },
    ]);
    expect(await second.send.settle("landed")).toBe("settled");
    second.send.dropAsSent();
    await landed(main.disk.flush());
    await elapse(0);
    const retiredBeforeThirdEditReachedMain =
      w1.retirement.landingDraftIsRetired(DRAFT);
    const receiptsBeforeEdit = main
      .view()
      .deliveries.map(({ revision }) => revision);
    editArrives.resolve();
    await landed(w3.drafts.flushLandingDraftProjection());
    main.deliver("w3");
    await landed(main.close());
    mains.splice(mains.indexOf(main), 1);
    const relaunched = await startMain(main.directory);
    const reopened = await openWindow(relaunched, {
      id: "w3",
      userId: ALICE,
      host,
    });
    expect({
      retiredBeforeThirdEditReachedMain,
      receiptsBeforeEdit,
      main: relaunched.windows
        .get("w3")
        .landingDrafts.map(({ content }) => content),
      reopened: textOf(reopened, DRAFT),
    }).toEqual({
      retiredBeforeThirdEditReachedMain: false,
      receiptsBeforeEdit: [1, 2],
      main: [doc("third version")],
      reopened: doc("third version"),
    });
  });

  it("retires and forgets a delivered draft no window keeps while another draft's delivery stays kept, never counting the kept one as retired", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
    await writeDraft(sender, DRAFT, "ship it");
    await writeDraft(sibling, DRAFT, "ship it, and the docs");
    await writeDraft(sender, "draft-2", "and this");
    sender.drive();
    sibling.drive();
    const kept = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (kept.kind !== "send") throw new Error(kept.reason);
    expect(await kept.send.settle("landed")).toBe("settled");
    kept.send.dropAsSent();
    const gone = await pressSend(sender, "epic-b", ALICE, "draft-2");
    if (gone.kind !== "send") throw new Error(gone.reason);
    expect(await gone.send.settle("landed")).toBe("settled");
    gone.send.dropAsSent();
    await quiet(main);

    expect(sender.retirement.landingDraftIsRetired("draft-2")).toBe(true);
    expect(sender.retirement.landingDraftIsRetired(DRAFT)).toBe(false);
    expect(main.view().deliveries).toMatchObject([
      { draftId: DRAFT, revision: 1, kept: true, final: true },
    ]);

    // The sibling's copy goes, so the kept delivery's id is retired only now.
    sibling.drafts.useLandingDraftStore.getState().deleteDraft(DRAFT);
    await landed(sibling.drafts.flushLandingDraftProjection());
    await quiet(main);
    expect(sender.retirement.landingDraftIsRetired(DRAFT)).toBe(true);
    expect(main.view().deliveries).toEqual([]);
  });

  it("does not retire an adopted edit main accepted after it sent an unkept view", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    const senderMirror = await import("@/lib/drafts/draft-mirror-coordinator");
    const adopted = adoptedOffer(DRAFT, "host-a");
    if (adopted.kind !== "landing") throw new Error("not a landing offer");
    await senderMirror.applyIncomingDraftDocument({
      ...adopted,
      portable: { ...adopted.portable, content: doc("shipped") },
    });
    await landed(sender.drafts.flushLandingDraftProjection());
    const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
    const mirror = await import("@/lib/drafts/draft-mirror-coordinator");
    await openWindow(main, { id: "w3", userId: ALICE, host });
    main.hold("w3");
    const sent = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send") throw new Error(sent.reason);
    expect(await sent.send.settle("landed")).toBe("settled");
    sent.send.dropAsSent();
    sender.drive();
    sibling.drive();
    await landed(main.disk.flush());
    await elapse(0);
    expect(main.view().deliveries).toMatchObject([
      { final: false, kept: false },
    ]);

    main.hold("w1");
    main.hold("w2");
    main.closeWindow("w3");
    expect(main.view().deliveries).toMatchObject([
      { final: true, kept: false },
    ]);
    const edit = doc("edited on the host after Send and here");
    await mirror.applyIncomingDraftDocument({
      ...adopted,
      revision: adopted.revision + 1,
      portable: {
        ...adopted.portable,
        content: doc("edited on the host after Send"),
      },
    });
    await writeDraft(sibling, DRAFT, "edited on the host after Send and here");
    expect(main.view().deliveries).toMatchObject([{ final: true, kept: true }]);
    expect(main.windows.get("w2").landingDrafts).toMatchObject([
      { id: DRAFT, content: edit },
    ]);

    main.deliver("w1");
    await landed(main.disk.flush());
    await elapse(0);
    const retired = sender.retirement.landingDraftIsRetired(DRAFT);
    const deliveryCount = main.view().deliveries.length;
    await landed(main.close());
    mains.splice(mains.indexOf(main), 1);
    const relaunched = await startMain(main.directory);
    const reopened = await openWindow(relaunched, {
      id: "w2",
      userId: ALICE,
      host,
    });
    expect({
      retired,
      deliveryCount,
      reopened: textOf(reopened, DRAFT),
    }).toEqual({
      retired: false,
      deliveryCount: 1,
      reopened: edit,
    });
  });

  it("refuses a copy of a draft main decided to retire, a write on its way included and after a relaunch, until every window heard the decision", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
    await writeDraft(sender, DRAFT, "ship it");
    // The draft as edited elsewhere: another draft's row, under its id.
    await writeDraft(sender, "draft-2", "ship it, edited elsewhere");
    const other = main.windows
      .get("w1")
      .landingDrafts.find(({ id }) => id === "draft-2");
    if (other === undefined) throw new Error("no row");
    const edited = { ...other, id: DRAFT };
    // A window with no renderer: it acknowledges the delivery, then nothing.
    const bare = main.openWindow("w3");
    sender.drive();
    sibling.drive();
    const sent = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send") throw new Error(sent.reason);
    expect(await sent.send.settle("landed")).toBe("settled");
    sent.send.dropAsSent();
    bare.landingSends.call({ kind: "ack", revision: 1 });
    await quiet(main);
    expect(sender.retirement.landingDraftIsRetired(DRAFT)).toBe(true);
    expect(main.view().deliveries).toMatchObject([
      { draftId: DRAFT, final: true, kept: false },
    ]);

    await landed(
      bare.updateWindowState({
        landingDraftEdits: [
          { kind: "create", draft: edited, clearRevision: 0 },
        ],
      }),
    );
    expect(main.draftIds("w3")).toEqual([]);

    await landed(main.close());
    mains.splice(mains.indexOf(main), 1);
    const relaunched = await startMain(main.directory);
    await landed(
      relaunched.windows.update("w3", {
        landingDraftEdits: [
          { kind: "create", draft: edited, clearRevision: 0 },
        ],
      }),
    );
    expect(relaunched.draftIds("w3")).toEqual([]);
  });

  it("drops a window's copy written after the Send once main decides to retire the draft, and main refuses that copy when it arrives", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const open = main.openWindow.bind(main);
    const editArrives = Promise.withResolvers<void>();
    let holdEdits = false;
    vi.spyOn(main, "openWindow").mockImplementation((id) => {
      const preload = open(id);
      if (id !== "w2") return preload;
      return {
        ...preload,
        updateWindowState: async (patch) => {
          if (holdEdits && (patch.landingDraftEdits ?? []).length > 0)
            await editArrives.promise;
          return preload.updateWindowState(patch);
        },
      };
    });
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
    // A window with no renderer, closed later: until then the delivery is
    // not final.
    main.openWindow("w3");
    await writeDraft(sender, DRAFT, "ship it");
    sender.drive();
    sibling.drive();
    const sent = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send") throw new Error(sent.reason);
    expect(await sent.send.settle("landed")).toBe("settled");
    sent.send.dropAsSent();
    await quiet(main);
    expect(main.view().deliveries).toMatchObject([
      { draftId: DRAFT, final: false, kept: false },
    ]);

    // The sibling writes the draft again, on its way to main.
    holdEdits = true;
    const store = sibling.drafts.useLandingDraftStore.getState();
    store.createDraftWithId(DRAFT, null);
    sibling.drafts.useLandingDraftStore
      .getState()
      .setDraftContent(DRAFT, doc("written after the Send"), null);
    main.closeWindow("w3");
    await quiet(main);
    expect(sender.retirement.landingDraftIsRetired(DRAFT)).toBe(true);
    expect(
      sibling.drafts.useLandingDraftStore.getState().drafts.map(({ id }) => id),
    ).not.toContain(DRAFT);

    editArrives.resolve();
    await landed(sibling.drafts.flushLandingDraftProjection());
    await quiet(main);
    expect(main.draftIds("w2")).toEqual([]);
  });

  it.each(["before", "after"])(
    "keeps an edited copy recovered from the unread window file, with the driver started %s recovery",
    async (startDriver) => {
      const host = new FakeHost();
      const main = await startMain(null);
      const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
      const sibling = await openWindow(main, { id: "w2", userId: ALICE, host });
      await writeDraft(sender, DRAFT, "ship it");
      await writeDraft(sibling, DRAFT, "ship it, with my edit");
      const sent = await pressSend(sender, "epic-a", ALICE, DRAFT);
      if (sent.kind !== "send") throw new Error(sent.reason);
      expect(await sent.send.settle("landed")).toBe("settled");
      sent.send.dropAsSent();
      await landed(main.disk.flush());
      expect(main.view().deliveries).toMatchObject([{ kept: true }]);
      await landed(main.close());
      mains.splice(mains.indexOf(main), 1);

      const windowFile = join(main.directory, "desktop-windows.json");
      await rename(windowFile, `${windowFile}.saved`);
      await mkdir(windowFile);
      const relaunched = await startMain(main.directory);
      expect(relaunched.disk.loadedAuthoritatively()).toBe(false);
      const other = await openWindow(relaunched, {
        id: "w3",
        userId: ALICE,
        host,
      });
      if (startDriver === "before") other.drive();
      await quiet(relaunched);
      const beforeRecovery: unknown = JSON.parse(
        await readFile(join(main.directory, "landing-sends.json"), "utf8"),
      );
      const locallyRetiredWhileUnread =
        other.retirement.landingDraftIsRetired(DRAFT);

      await rmdir(windowFile);
      await rename(`${windowFile}.saved`, windowFile);
      await writeDraft(other, "new-draft", "the next write");
      await landed(relaunched.disk.flush());
      await quiet(relaunched);
      expect(relaunched.disk.loadedAuthoritatively()).toBe(true);
      const keptAtRecovery = relaunched
        .view()
        .deliveries.some(({ draftId, kept }) => draftId === DRAFT && kept);
      if (startDriver === "after") {
        other.drive();
        await quiet(relaunched);
      }
      const reopened = await openWindow(relaunched, {
        id: "w2",
        userId: ALICE,
        host,
      });
      const saved: unknown = JSON.parse(await readFile(windowFile, "utf8"));
      expect(beforeRecovery).toHaveProperty("body.retiring", {});
      expect({
        locallyRetiredWhileUnread,
        keptAtRecovery,
        retiredAfterRecovery: other.retirement.landingDraftIsRetired(DRAFT),
        reopened: textOf(reopened, DRAFT),
      }).toEqual({
        locallyRetiredWhileUnread: false,
        keptAtRecovery: true,
        retiredAfterRecovery: false,
        reopened: doc("ship it, with my edit"),
      });
      expect(saved).toMatchObject({
        windows: {
          w2: { landingDrafts: [{ content: doc("ship it, with my edit") }] },
        },
      });
    },
  );

  it("retires a delivery no window keeps once the window file unread at launch reads, not before", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(sender, DRAFT, "ship it");
    const sent = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send") throw new Error(sent.reason);
    expect(await sent.send.settle("landed")).toBe("settled");
    sent.send.dropAsSent();
    await landed(main.disk.flush());
    // The app quits before any window retired it.
    globalThis.localStorage.clear();
    await landed(main.close());
    mains.splice(mains.indexOf(main), 1);

    const windowFile = join(main.directory, "desktop-windows.json");
    await rename(windowFile, `${windowFile}.saved`);
    await mkdir(windowFile);
    const relaunched = await startMain(main.directory);
    const other = await openWindow(relaunched, {
      id: "w3",
      userId: ALICE,
      host,
    });
    other.drive();
    await quiet(relaunched);
    expect(relaunched.view().deliveries).toMatchObject([
      { draftId: DRAFT, final: true, kept: true },
    ]);
    expect(other.retirement.landingDraftIsRetired(DRAFT)).toBe(false);

    await rmdir(windowFile);
    await rename(`${windowFile}.saved`, windowFile);
    await writeDraft(other, "new-draft", "the next write");
    await landed(relaunched.disk.flush());
    await quiet(relaunched);
    expect(other.retirement.landingDraftIsRetired(DRAFT)).toBe(true);
    expect(relaunched.view().deliveries).toEqual([]);
  });

  it("retires a delivery no window keeps once the only window that had not acknowledged it closes", async () => {
    const host = new FakeHost();
    const main = await startMain(null);
    const sender = await openWindow(main, { id: "w1", userId: ALICE, host });
    await writeDraft(sender, DRAFT, "ship it");
    await openWindow(main, { id: "w2", userId: ALICE, host });
    main.hold("w2");
    const sent = await pressSend(sender, "epic-a", ALICE, DRAFT);
    if (sent.kind !== "send") throw new Error(sent.reason);
    expect(await sent.send.settle("landed")).toBe("settled");
    sent.send.dropAsSent();
    sender.drive();
    await landed(main.disk.flush());
    await elapse(0);
    expect(main.view().deliveries).toMatchObject([
      { draftId: DRAFT, kept: false, final: false },
    ]);

    main.closeWindow("w2");
    await elapse(0);
    expect(sender.retirement.landingDraftIsRetired(DRAFT)).toBe(true);
    expect(main.view().deliveries).toEqual([]);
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
    expect(main.draftIds("w1")).toEqual([DRAFT]);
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
    main.loseNextReply("w1");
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

    await landed(main.service.clear({ requestId: "clear" }));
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
    await landed(transfer.durable);
    expect(main.draftIds("w2")).toEqual([DRAFT]);
    expect(Object.keys(main.stamps())).toEqual([DRAFT]);
    other.drive();

    await elapse(DEADLINE_MS);
    expect(main.draftIds("w2")).toEqual([]);
    expect(main.draftIds("w1")).toEqual([]);
    expect(main.windows.rollbackLandingDraftMove(transfer)).toBeNull();
  });
});

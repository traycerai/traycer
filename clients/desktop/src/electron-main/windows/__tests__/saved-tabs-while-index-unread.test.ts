/**
 * Starts in which main cannot read `import.json` yet: the real window file,
 * window state, owner list and index, joined as desktop startup joins them.
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import type {
  PerWindowEpicViewTab,
  PerWindowLandingDraft,
  PerWindowSnapshot,
  PerWindowStatePatch,
} from "../../../ipc-contracts/window-types";
import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import { bindDesktopAccountRetirement } from "../../desktop-state/desktop-account-retirement";
import { DesktopStateAdmissions } from "../../desktop-state/desktop-state-admissions";
import { DESKTOP_STATE_ROUTES } from "../../desktop-state/desktop-state-routes";
import { DesktopStateService } from "../../desktop-state/desktop-state-service";
import { LandingSendStore } from "../../desktop-state/landing-send-store";
import {
  nodeUndeliveredSendsFs,
  UndeliveredSendsStore,
} from "../../desktop-state/undelivered-sends-store";
import {
  createTrackedFs,
  FakeClock,
  FsControl,
  RecordingLogger,
} from "../../desktop-state/__tests__/desktop-state-test-support";
import { DesktopStateStore } from "../desktop-state-store";
import { EpicWindowOwnership } from "../epic-window-ownership";
import { PerWindowState } from "../per-window-state";

const ALICE = "alice";
const BOB = "bob";
const saved = { id: "tab-saved", epicId: "epic-saved", name: "Saved" };
const other = { id: "tab-other", epicId: "epic-other", name: "Other" };
const opened = { id: "tab-opened", epicId: "epic-opened", name: "Opened" };

let root: string;
let directory: string;
let filePath: string;
let running: App | null = null;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "traycer-index-unread-"));
  // A Clear deletes every file beside the index, so the window file is not there.
  directory = join(root, "desktop-state");
  await mkdir(directory);
  filePath = join(root, "desktop-windows.json");
});

afterEach(async () => {
  await running?.quit();
  await rm(root, { recursive: true, force: true });
});

const routeOf = ({ epicId, id }: PerWindowEpicViewTab): string =>
  `/epics/${epicId}/${id}`;

/** What a window saves with `tabs` open, the last one in front. */
function windowWith(tabs: readonly PerWindowEpicViewTab[]): PerWindowSnapshot {
  const front = tabs.at(-1);
  return {
    epicTabs: tabs,
    activeTabId: front?.id ?? null,
    canvasByTabId: Object.fromEntries(
      tabs.map(({ id }) => [id, { tiles: [`tile-${id}`] }]),
    ),
    landingDrafts: [],
    activeLandingDraftId: null,
    tabStripLayout: {
      version: 2,
      items: tabs.map(({ id }) => ({
        kind: "tab",
        id: `tab:epic:${id}`,
        ref: { kind: "epic", id },
      })),
      activeItemId: front === undefined ? null : `tab:epic:${front.id}`,
    },
    activeRoute: front === undefined ? "/" : routeOf(front),
  };
}

function draft(id: string): PerWindowLandingDraft {
  return {
    id,
    content: { type: "doc" },
    selection: null,
    lastTouchedAt: 0,
    settings: null,
    workspace: null,
    closed: null,
  };
}

const inFront = (id: string) => ({
  landingDrafts: [draft(id)],
  activeLandingDraftId: id,
  activeRoute: `/draft/${id}`,
});

/** `window` with the start-page draft `id` in front of its tabs. */
function behindDraft(window: PerWindowSnapshot, id: string): PerWindowSnapshot {
  return {
    ...window,
    neutralActiveRoute: window.activeRoute ?? null,
    ...inFront(id),
  };
}

/** Saves `windows` for `accountId`; `null` is a run from before accounts. */
async function savedBy(
  accountId: string | null,
  windows: Readonly<Record<string, PerWindowSnapshot>>,
): Promise<void> {
  const file = new DesktopStateStore({
    filePath,
    logger: new RecordingLogger(),
  });
  await file.load();
  if (accountId !== null)
    await file.mountLandingAccount(
      credentialAccountHash(accountId),
      () => true,
      () => true,
    );
  const written = file.setWindowSnapshots(windows, [], null);
  await file.flush();
  await written;
}

async function openIndex(unread: () => boolean): Promise<DesktopStateService> {
  const control = new FsControl();
  control.readFileError = (path) =>
    unread() && /^import(-copy)?\.json$/.test(basename(path))
      ? Object.assign(new Error("EIO"), { code: "EIO" })
      : null;
  const service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: createTrackedFs(control),
    clock: new FakeClock(0),
    logger: new RecordingLogger(),
  });
  await service.load();
  return service;
}

interface App {
  /** The windows a start opens again. */
  readonly restorable: () => readonly string[];
  readonly signIn: (accountId: string) => void;
  readonly signOut: () => Promise<void>;
  /** The window loads the account that is signed in. */
  readonly bind: (windowId: string) => Promise<void>;
  /** Main can read its index, does so and binds its windows again. */
  readonly readIndex: () => Promise<void>;
  readonly whenIndexIsRead: (run: () => void) => void;
  /** A Clear is accepted, which reads the index first. */
  readonly clear: () => Promise<void>;
  readonly served: (windowId: string) => PerWindowSnapshot;
  readonly tabs: (windowId: string) => readonly string[];
  readonly drafts: (windowId: string) => readonly string[];
  readonly owners: () => readonly string[];
  /** The id main gives the window for a new draft. */
  readonly newDraftId: (windowId: string) => string;
  /** The window saves what it now has open. */
  readonly save: (
    windowId: string,
    change: PerWindowStatePatch,
  ) => Promise<void>;
  readonly close: (windowId: string, survivors: readonly string[]) => void;
  readonly quit: () => Promise<void>;
}

async function start(indexReadable: boolean): Promise<App> {
  let unread = !indexReadable;
  const index = await openIndex(() => unread);
  const file = new DesktopStateStore({
    filePath,
    logger: new RecordingLogger(),
  });
  await file.load();
  const stops = [file.bindClearFence(index)];
  const session = new DesktopAuthSession();
  const accounts = new DesktopStateAdmissions(session);
  stops.push(() => accounts.dispose());
  const sendFiles = {
    directory,
    fs: nodeUndeliveredSendsFs,
    clock: new FakeClock(0),
    logger: new RecordingLogger(),
    ledger: index,
  };
  const undelivered = new UndeliveredSendsStore(sendFiles);
  undelivered.load();
  stops.push(() => undelivered.dispose());
  const landing = new LandingSendStore(sendFiles);
  landing.load();
  stops.push(() => landing.dispose());
  const ownership = new EpicWindowOwnership(file);
  const windows = new PerWindowState(file);
  windows.on("change", ({ snapshot }) => {
    if (snapshot.landingAccountChanged === true) ownership.restoreMountedTabs();
  });
  stops.push(
    bindDesktopAccountRetirement(index, session, {
      undelivered,
      landing,
      windows: file,
      liveWindows: () => windows,
    }),
    windows.followAccounts(accounts),
  );
  windows.bindDeliveredLandingDrafts(landing);
  windows.followAcceptedClear(() => index.publishedClearRevision());

  const bound = new Set<string>();
  const signedIn = (): string => {
    const { accountId } = accounts.current();
    if (accountId === null) throw new Error("nobody is signed in");
    return accountId;
  };
  const bindInMain = async (windowId: string): Promise<void> => {
    const { admissionId } = accounts.current();
    expect(
      await windows.bindLandingAccount(windowId, signedIn(), admissionId),
    ).toBe(true);
    bound.add(windowId);
  };
  const bindAgain = async (): Promise<void> => {
    for (const windowId of bound) await bindInMain(windowId);
  };
  const setSession = (
    snapshot: Parameters<DesktopAuthSession["setVerified"]>[0],
  ): void => {
    bound.clear();
    session.setVerified(snapshot, session.beginSet());
  };
  const served = (windowId: string): PerWindowSnapshot =>
    windows.landingProjection(windowId);

  const app: App = {
    restorable: () =>
      file.getRestorableWindowEntries().map(({ windowId }) => windowId),
    signIn: (accountId) =>
      setSession({
        status: "signed-in",
        token: `synthetic-${accountId}`,
        profile: {
          userId: accountId,
          userName: accountId,
          email: `${accountId}@example.test`,
        },
        credentialVersion: 0,
      }),
    signOut: async () => {
      const accountId = signedIn();
      setSession({
        status: "signed-out",
        token: null,
        profile: null,
        credentialVersion: 0,
      });
      await index.retireAccount({
        requestId: "sign-out",
        accountId,
        accepted: () => undefined,
      });
    },
    bind: async (windowId) => {
      const { admissionId, clearRevision } = accounts.current();
      expect(
        accounts.bind(windowId, admissionId, signedIn(), clearRevision ?? 0),
      ).toBe(true);
      await bindInMain(windowId);
    },
    readIndex: async () => {
      unread = false;
      await index.flush();
      await bindAgain();
    },
    whenIndexIsRead: (run) => {
      const stop = index.onChange(({ kind }) => {
        if (kind !== "ledger-ready") return;
        stop();
        run();
      });
    },
    clear: async () => {
      unread = false;
      await index.clear({ requestId: "clear" });
      await bindAgain();
    },
    served,
    tabs: (windowId) => served(windowId).epicTabs.map(({ id }) => id),
    drafts: (windowId) => served(windowId).landingDrafts.map(({ id }) => id),
    owners: () =>
      ownership
        .snapshot()
        .map(({ windowId, epicId }) => `${windowId}: ${epicId}`)
        .toSorted(),
    newDraftId: (windowId) => {
      const { response } = landing.call(
        { kind: "allocate-draft" },
        windowId,
        {},
      );
      if (response.kind !== "draft-allocated")
        throw new Error("main gave no id for a new draft");
      return response.draftId;
    },
    save: async (windowId, change) => {
      const answer = await windows.update(windowId, {
        ...change,
        landingAdmissionId: served(windowId).landingAdmissionId,
      });
      expect(answer.landingRejected).toBeUndefined();
    },
    close: (windowId, survivors) => {
      bound.delete(windowId);
      windows.closeWindow(windowId, survivors);
      accounts.forgetWindow(windowId);
    },
    quit: async () => {
      running = null;
      await file.flush();
      await index.flush();
      for (const stop of stops.toReversed()) stop();
    },
  };
  running = app;
  return app;
}

/** A start that shows `accountId` the windows `windowIds`. */
async function startAs(
  accountId: string,
  indexReadable: boolean,
  windowIds: readonly string[],
): Promise<App> {
  const app = await start(indexReadable);
  app.signIn(accountId);
  for (const windowId of windowIds) await app.bind(windowId);
  return app;
}

describe("the account's saved tabs while main cannot read its index", () => {
  it("are in their windows from the first bind, with their owners named, and stay as the index is read", async () => {
    const a = windowWith([saved]);
    const b = windowWith([other]);
    await savedBy(ALICE, { a, b });
    const app = await startAs(ALICE, false, ["a", "b"]);
    const owners = ["a: epic-saved", "b: epic-other"];
    expect(app.served("a")).toMatchObject(a);
    expect(app.served("b")).toMatchObject(b);
    expect(app.owners()).toEqual(owners);

    await app.readIndex();
    expect(app.served("a")).toMatchObject(a);
    expect(app.served("b")).toMatchObject(b);
    expect(app.owners()).toEqual(owners);
  });

  it("outlast a save the window made before it heard of the second bind", async () => {
    await savedBy(ALICE, { a: windowWith([saved]) });
    const app = await startAs(ALICE, false, ["a"]);
    const shown = app.served("a").epicTabs;
    await app.readIndex();
    await app.save("a", windowWith([...shown, opened]));
    expect(app.tabs("a")).toEqual([saved.id, opened.id]);

    await app.quit();
    const next = await startAs(ALICE, true, ["a"]);
    expect(next.tabs("a")).toEqual([saved.id, opened.id]);
  });

  it("stay closed when the person closed them, and in the window they were moved to", async () => {
    await savedBy(ALICE, {
      a: windowWith([opened, saved]),
      b: windowWith([other]),
    });
    const app = await startAs(ALICE, false, ["a", "b"]);
    await app.save("b", windowWith([other, saved]));
    await app.save("a", windowWith([]));
    await app.readIndex();
    expect(app.tabs("a")).toEqual([]);
    expect(app.tabs("b")).toEqual([other.id, saved.id]);

    await app.quit();
    const next = await startAs(ALICE, true, ["a", "b"]);
    expect(next.tabs("a")).toEqual([]);
    expect(next.tabs("b")).toEqual([other.id, saved.id]);
  });

  it("are there at every start while the index stays unread, and the held drafts wait unchanged", async () => {
    await savedBy(ALICE, {
      a: { ...windowWith([saved]), landingDrafts: [draft("draft-1")] },
    });
    for (const tabs of [[saved], [saved, opened], [saved, opened]]) {
      const app = await startAs(ALICE, false, ["a"]);
      expect(app.tabs("a")).toEqual(tabs.map(({ id }) => id));
      expect(app.drafts("a")).toEqual([]);
      await app.save("a", windowWith([saved, opened]));
      await app.quit();
    }

    const next = await startAs(ALICE, true, ["a"]);
    expect(next.tabs("a")).toEqual([saved.id, opened.id]);
    expect(next.drafts("a")).toEqual(["draft-1"]);
  });

  it("are in one window only when a run before accounts had the same tab in another", async () => {
    await savedBy(ALICE, { b: windowWith([saved]) });
    await savedBy(null, { a: windowWith([other, saved]) });
    const app = await startAs(ALICE, false, ["a", "b"]);
    expect([...app.tabs("a"), ...app.tabs("b")].toSorted()).toEqual([
      other.id,
      saved.id,
    ]);
  });

  it("are shown to their own account only", async () => {
    await savedBy(ALICE, { a: windowWith([saved]) });
    await savedBy(BOB, { a: windowWith([other]) });
    const app = await startAs(ALICE, false, ["a"]);
    expect(app.tabs("a")).toEqual([saved.id]);
    app.signIn(BOB);
    await app.bind("a");
    expect(app.tabs("a")).toEqual([other.id]);
    app.signIn(ALICE);
    await app.bind("a");
    expect(app.tabs("a")).toEqual([saved.id]);

    await app.readIndex();
    await app.quit();
    const next = await startAs(BOB, true, ["a"]);
    expect(next.tabs("a")).toEqual([other.id]);
  });

  it("come back with the held draft after a sign-out and sign-in, once the index is read", async () => {
    await savedBy(ALICE, {
      a: { ...windowWith([saved]), landingDrafts: [draft("draft-1")] },
    });
    const app = await startAs(ALICE, false, ["a"]);
    expect(app.tabs("a")).toEqual([saved.id]);
    await app.signOut();
    app.signIn(ALICE);
    // Main takes no account until the index holds the sign-out.
    await expect(app.bind("a")).rejects.toThrow("not ready");

    await app.readIndex();
    await app.bind("a");
    expect(app.tabs("a")).toEqual([saved.id]);
    expect(app.drafts("a")).toEqual(["draft-1"]);
  });

  it("stay when a Clear is accepted, which takes the held drafts", async () => {
    await savedBy(ALICE, {
      a: { ...windowWith([saved]), landingDrafts: [draft("draft-1")] },
      b: windowWith([other]),
    });
    const app = await startAs(ALICE, false, ["a", "b"]);
    await app.clear();
    expect(app.tabs("a")).toEqual([saved.id]);
    expect(app.tabs("b")).toEqual([other.id]);

    await app.quit();
    const next = await startAs(ALICE, true, ["a", "b"]);
    expect(next.tabs("a")).toEqual([saved.id]);
    expect(next.drafts("a")).toEqual([]);
    expect(next.tabs("b")).toEqual([other.id]);
  });
});

describe("a start-page draft held back while main cannot read its index", () => {
  it.each([
    {
      from: "the account's own run",
      accountId: ALICE,
      window: behindDraft(windowWith([saved]), "draft-1"),
    },
    {
      from: "a run before accounts",
      accountId: null,
      window: { ...windowWith([saved]), ...inFront("draft-1") },
    },
  ])(
    "comes back to the front of the tabs already shown, saved by $from",
    async ({ accountId, window }) => {
      await savedBy(accountId, { a: window });
      const app = await startAs(ALICE, false, ["a"]);
      expect(app.tabs("a")).toEqual([saved.id]);
      expect(app.drafts("a")).toEqual([]);
      expect(app.served("a")).toMatchObject({
        activeRoute: null,
        landingRoutePending: true,
      });

      await app.readIndex();
      expect(app.tabs("a")).toEqual([saved.id]);
      expect(app.drafts("a")).toEqual(["draft-1"]);
      expect(app.served("a").activeRoute).toBe("/draft/draft-1");
    },
  );

  it.each([
    {
      chosen: "the task",
      change: windowWith([saved]),
      route: routeOf(saved),
      drafts: ["draft-1"],
    },
    {
      chosen: "a new draft",
      change: inFront("draft-new"),
      route: "/draft/draft-new",
      drafts: ["draft-1", "draft-new"],
    },
  ])(
    "leaves $chosen in front that the person chose meanwhile",
    async ({ change, route, drafts }) => {
      await savedBy(ALICE, { a: behindDraft(windowWith([saved]), "draft-1") });
      const app = await startAs(ALICE, false, ["a"]);
      await app.save("a", change);
      await app.readIndex();
      expect(app.served("a").activeRoute).toBe(route);
      expect(app.drafts("a").toSorted()).toEqual(drafts);
      expect(app.tabs("a")).toEqual([saved.id]);
    },
  );

  it("is not waited for any more once the person went to a task, not after a reload nor at the next start", async () => {
    await savedBy(ALICE, { a: behindDraft(windowWith([saved]), "draft-1") });
    const first = await startAs(ALICE, false, ["a"]);
    await first.save("a", windowWith([saved]));
    await first.bind("a");
    expect(first.served("a").activeRoute).toBe(routeOf(saved));
    expect(first.served("a").landingRoutePending).toBeUndefined();
    await first.quit();

    const next = await startAs(ALICE, false, ["a"]);
    expect(next.served("a").activeRoute).toBe(routeOf(saved));
    expect(next.served("a").landingRoutePending).toBeUndefined();
    await next.save("a", windowWith([]));
    expect(next.served("a").landingRoutePending).toBeUndefined();
    await next.readIndex();
    expect(next.served("a").activeRoute).toBe("/");
    expect(next.drafts("a")).toEqual(["draft-1"]);
  });

  it("gives way to the task behind it when a Clear had already covered it", async () => {
    await savedBy(ALICE, { a: behindDraft(windowWith([saved]), "draft-1") });
    // The app went before the window file could follow this Clear.
    const earlier = await openIndex(() => false);
    await earlier.clear({ requestId: "clear" });
    await earlier.flush();

    const app = await startAs(ALICE, false, ["a"]);
    await app.readIndex();
    expect(app.tabs("a")).toEqual([saved.id]);
    expect(app.drafts("a")).toEqual([]);
    expect(app.served("a").activeRoute).toBe(routeOf(saved));
    expect(app.served("a").landingRoutePending).toBeUndefined();
  });

  it.each(["before the index is read", "as the index is read"])(
    "goes to Drafts in the window that stays when its own was closed %s",
    async (when) => {
      await savedBy(ALICE, {
        a: behindDraft(windowWith([saved]), "draft-a"),
        b: behindDraft(windowWith([other]), "draft-b"),
      });
      const app = await startAs(ALICE, false, ["a", "b"]);
      const closeB = (): void => app.close("b", ["a"]);
      if (when === "as the index is read") app.whenIndexIsRead(closeB);
      else closeB();
      await app.readIndex();
      const expectHandedOver = ({ served, tabs }: App): void => {
        expect(tabs("a")).toEqual([saved.id]);
        expect(served("a").activeRoute).toBe("/draft/draft-a");
        const [own, handed] = served("a").landingDrafts;
        expect(own.closedOnThisDevice).toBeUndefined();
        expect(handed).toEqual({
          ...draft("draft-b"),
          closedOnThisDevice: true,
        });
      };
      expectHandedOver(app);
      await app.quit();

      const next = await startAs(ALICE, true, ["a"]);
      expect(next.restorable()).toEqual(["a"]);
      expectHandedOver(next);
    },
  );

  it("leaves its closed window closed at every start while the index stays unread", async () => {
    await savedBy(ALICE, {
      a: windowWith([saved]),
      b: {
        ...windowWith([other]),
        landingDrafts: [{ ...draft("draft-b"), closedOnThisDevice: true }],
      },
    });
    const app = await startAs(ALICE, false, ["a", "b"]);
    app.close("b", ["a"]);
    await app.quit();
    for (const _start of [1, 2]) {
      const next = await startAs(ALICE, false, ["a"]);
      expect(next.restorable()).toEqual(["a"]);
      expect(next.tabs("a")).toEqual([saved.id]);
      await next.quit();
    }

    const read = await startAs(ALICE, true, ["a"]);
    expect(read.drafts("a")).toEqual(["draft-b"]);
  });

  it("goes along with the drafts its window made in this start", async () => {
    await savedBy(ALICE, {
      a: windowWith([saved]),
      b: { ...windowWith([other]), landingDrafts: [draft("draft-b")] },
    });
    const app = await startAs(ALICE, false, ["a", "b"]);
    const made = app.newDraftId("b");
    await app.save("b", inFront(made));
    app.close("b", ["a"]);
    await app.quit();

    const next = await startAs(ALICE, true, ["a"]);
    expect(next.restorable()).toEqual(["a"]);
    expect(next.drafts("a").toSorted()).toEqual(["draft-b", made].toSorted());
  });

  it("stays with its window when no other window of the account is open", async () => {
    await savedBy(ALICE, { b: behindDraft(windowWith([other]), "draft-b") });
    const app = await startAs(ALICE, false, ["b"]);
    app.whenIndexIsRead(() => app.close("b", ["signed-out-window"]));
    await app.readIndex();
    await app.quit();

    const next = await start(true);
    expect(next.restorable()).toEqual(["b"]);
    next.signIn(ALICE);
    await next.bind("b");
    expect(next.drafts("b")).toEqual(["draft-b"]);
    expect(next.tabs("b")).toEqual([]);
  });
});

/**
 * One chat's box in two website tabs: the store loaded twice over one
 * `localStorage`, with the `storage` events delivered by hand.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { DraftDocument } from "@traycer/protocol/host/drafts/schemas";
import type { DraftState } from "@/stores/composer/composer-draft-store";
import type { DraftNumbering } from "@/lib/drafts/draft-numbering";
import {
  composerDocument,
  SUPPORTED_DELETE_VERSIONS,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  recordMapStorageKey,
  recordMapStoragePrefix,
} from "@/lib/persist/keys";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  ACCT_A,
  ADDRESS,
  CHAT_KEY,
  COMPOSER_KEY,
  EMAIL_A,
  EPIC_ID,
  hashedImageDoc,
  installPhoneDraftFixture,
  loadPhoneModules,
  pendingImageDoc,
  saved,
  signInVerified,
  typed,
} from "./per-account-task-drafts-phone.fixture";

installPhoneDraftFixture();

let locks: FakeWebLocks;
/** What the other tab has not heard of yet, by the value it last saw. */
const heard = new Map<string, string | null>();

// Time stands still. A test's tabs outlive it, and one that still waits to save
// what it held back would do so in the storage of a later test.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  locks = installFakeWebLocks();
  heard.clear();
});

afterEach(() => {
  locks.releaseAll();
  locks.restore();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type ComposerModule = typeof import("@/stores/composer/composer-draft-store");

interface Tab {
  readonly mod: ComposerModule;
  readonly store: ComposerModule["useComposerDraftStore"];
  readonly row: () => DraftState | undefined;
  readonly text: () => string;
  readonly type: (text: string) => Promise<void>;
  /** Delivers every key the other tab has written since the last delivery. */
  readonly listen: () => void;
  /** {@link Tab.listen}, and waits for what the tab saves then. */
  readonly hear: () => Promise<void>;
  /** The page is closed, or loaded again: the browser frees its locks. */
  readonly end: () => Promise<void>;
  /** The browser frees the page's locks while it keeps the page aside. */
  readonly loseLock: () => void;
  /** The browser kept the page through a Back and shows it again. */
  readonly shownAgain: () => Promise<void>;
}

async function openTab(web: boolean): Promise<Tab> {
  // Each tab has a session storage of its own.
  window.sessionStorage.clear();
  return loadPage(web);
}

/** A tab that starts with the session storage of the one opened last. */
async function loadPage(web: boolean): Promise<Tab> {
  const listeners = new Map<string, EventListenerOrEventListenerObject[]>();
  const spy = vi
    .spyOn(window, "addEventListener")
    .mockImplementation((type: string, listener) => {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    });
  const emit = (event: Event): void => {
    for (const listener of listeners.get(event.type) ?? []) {
      if (typeof listener === "function") listener(event);
    }
  };
  const modules = await loadPhoneModules();
  spy.mockRestore();
  (await import("@/lib/mobile-app")).setWebApp(web);
  (await import("@/lib/browser-tab-identity")).browserTabId();
  signInVerified(modules.useAuthStore, ACCT_A, EMAIL_A);
  await saved();
  const { thisPage } = await import("@/lib/persist/draft-author");
  const loseLock = (): void => {
    locks.release([`traycer-draft-author:${thisPage()}`]);
  };
  const store = modules.composerMod.useComposerDraftStore;
  const listen = (): void => {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key === null) continue;
      const newValue = window.localStorage.getItem(key);
      if (heard.get(key) === newValue) continue;
      heard.set(key, newValue);
      emit(new StorageEvent("storage", { key, newValue }));
    }
  };
  const row = (): DraftState | undefined => store.getState().drafts[CHAT_KEY];
  return {
    mod: modules.composerMod,
    store,
    row,
    text: (): string => JSON.stringify(row()?.content ?? null),
    type: async (text: string) => {
      store.getState().setSnapshot(ADDRESS, typed(text), null);
      await saved();
    },
    listen,
    hear: async () => {
      listen();
      await saved();
    },
    loseLock,
    end: async () => {
      loseLock();
      await saved();
    },
    shownAgain: async () => {
      emit(new PageTransitionEvent("pageshow", { persisted: true }));
      await saved();
    },
  };
}

const words = (text: string): string => JSON.stringify(typed(text));

const paragraphs = (...texts: readonly string[]) => ({
  type: "doc",
  content: texts.flatMap((text) => typed(text).content ?? []),
});

/** The text the box's row has in storage. */
const stored = (tab: Tab): string =>
  JSON.stringify(tab.mod.readStoredComposerDraftContent(ADDRESS));

const storage = (): Record<string, string> => ({ ...window.localStorage });

/** The storage key of one of the boxes' records. */
const recordKey = (kind: string, id: string): string =>
  recordMapStoragePrefix(recordMapStorageKey(COMPOSER_KEY, ACCT_A)) +
  encodeURIComponent(JSON.stringify([kind, id]));

/** The saved rows of the chats' boxes. */
function savedRows(): readonly (readonly [string, string])[] {
  const prefix =
    recordMapStoragePrefix(recordMapStorageKey(COMPOSER_KEY, ACCT_A)) +
    encodeURIComponent('["drafts",');
  return Object.entries(storage()).filter(([key]) => key.startsWith(prefix));
}

/** Steps the `Date` on. */
function steppedClock(): () => void {
  return () => {
    vi.setSystemTime(Date.now() + 5);
  };
}

/**
 * `act` in a tab whose browser still shows it `old`, as a browser can under the
 * storage lock. What that tab writes lands on top of what was saved since.
 */
async function actBehind(
  old: Record<string, string>,
  act: () => void | Promise<void>,
): Promise<void> {
  const newer = storage();
  for (const key of Object.keys(newer)) {
    if (!(key in old)) window.localStorage.removeItem(key);
  }
  for (const [key, value] of Object.entries(old))
    window.localStorage.setItem(key, value);
  await act();
  await saved();
  for (const [key, value] of Object.entries(newer)) {
    if (window.localStorage.getItem(key) === (old[key] ?? null))
      window.localStorage.setItem(key, value);
  }
}

/**
 * Each tab is told of the whole storage as it is now, and then of what that
 * made the other one save.
 */
async function everyoneReads(a: Tab, b: Tab): Promise<void> {
  heard.clear();
  await b.hear();
  heard.clear();
  await a.hear();
  await b.hear();
  await a.hear();
}

function moveCaret(tab: Tab): void {
  tab.store.getState().setSelection(ADDRESS, { from: 2, to: 2 }, "host-1");
}

function changeTitle(tab: Tab): void {
  tab.store.getState().setComposerDraftTitles(ADDRESS, "Chat", "Task");
}

/**
 * The computer's version `revision`. As a mirror session does, a tab takes a
 * frame only while its own box holds nothing unsent.
 */
async function frame(tab: Tab, revision: number, text: string): Promise<void> {
  await fromPhone(tab, tab.row()?.draftId ?? "", revision, text);
}

/** A document of this chat's box with `text`, typed at `typedAt`. */
function computerDocument(
  draftId: string,
  revision: number,
  text: string,
  typedAt: number,
): Extract<DraftDocument, { kind: "chat-composer" }> {
  const listed = composerDocument(draftId, revision, ADDRESS);
  if (listed.kind !== "chat-composer") throw new Error("not a chat's box");
  return {
    ...listed,
    ownerHostId: "host-1",
    lastTouchedAt: typedAt,
    portable: { ...listed.portable, content: typed(text) },
  };
}

/** `text`, typed on the phone in draft `draftId`, as the computer tells `tab`. */
async function fromPhone(
  tab: Tab,
  draftId: string,
  revision: number,
  text: string,
): Promise<void> {
  await install(tab, computerDocument(draftId, revision, text, Date.now()));
}

async function install(tab: Tab, document: DraftDocument): Promise<void> {
  if (tab.mod.composerDraftIsDirty(document.draftId)) return;
  tab.mod.applyComposerHostDocument(document);
  await saved();
}

/**
 * The cloud's version `revision` of the draft `tab` holds. It counts the
 * revisions itself, so one can be lower than the computer's and still later.
 */
async function cloudFrame(
  tab: Tab,
  revision: number,
  text: string,
): Promise<void> {
  const document: DraftDocument & DraftNumbering = {
    ...computerDocument(tab.row()?.draftId ?? "", revision, text, Date.now()),
    numberedBy: "cloud",
  };
  tab.mod.applyComposerHostDocument(document);
  await saved();
}

/** The computer takes what `tab` holds now, as revision `revision`. */
async function acknowledge(tab: Tab, revision: number): Promise<void> {
  const row = tab.row();
  if (row === undefined || row.draftId === null)
    throw new Error("nothing to acknowledge");
  tab.mod.composerDraftRememberSynced(row.draftId, revision, row.generation, {
    ownerHostId: "host-1",
    numberedBy: undefined,
  });
  await saved();
}

/** A second chat of the same task. */
const OTHER = { epicId: EPIC_ID, chatId: "chat-2" };
const OTHER_KEY = chatDraftKey(OTHER);

/**
 * The draft list of `tab`, which must be the tab opened last. It deletes a
 * chat's box and returns the press of that delete's Undo.
 */
async function draftList(
  tab: Tab,
): Promise<
  (address: typeof OTHER) => Promise<() => boolean | Promise<boolean>>
> {
  const { deleteComposerDraftRow } =
    await import("@/lib/drafts/draft-inventory-actions");
  const { PressLegs } = await import("@/hooks/use-write-press");
  return async (address) => {
    const draftId = tab.store.getState().drafts[chatDraftKey(address)]?.draftId;
    const outcome = await deleteComposerDraftRow(
      {
        ...address,
        draftId: draftId ?? "",
        ownerHostId: null,
        foreign: false,
      },
      null,
    );
    if (!outcome.deleted || outcome.undo === null) throw new Error("no Undo");
    const { undo } = outcome;
    return () =>
      undo({
        signIn: null,
        notice: { shows: () => false, hold: () => undefined },
        legs: new PressLegs(),
      });
  };
}

/** Tab A has typed "one two", unsent, and tab B has heard it. */
async function typedAndHeard(): Promise<readonly [Tab, Tab]> {
  const a = await openTab(true);
  const b = await openTab(true);
  await a.type("one");
  await b.hear();
  await a.type("one two");
  await b.hear();
  return [a, b];
}

/** `text` over a file that is still uploading. */
const withFile = (text: string) => ({
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text }] },
    {
      type: "paragraph",
      content: [
        {
          type: "fileAttachment",
          attrs: {
            id: "f1",
            hash: "a".repeat(64),
            fileName: "a.txt",
            mediaType: "text/plain",
            size: 3,
            uploadState: "pending",
          },
        },
      ],
    },
  ],
});

/**
 * Tab B holds "one" and a file that is still uploading. Tab A has typed on, and
 * B has not heard of it.
 */
async function behindAnUpload(): Promise<readonly [Tab, Tab]> {
  const a = await openTab(true);
  const b = await openTab(true);
  a.store.getState().setSnapshot(ADDRESS, withFile("one"), null);
  await saved();
  await b.hear();
  a.store.getState().setSnapshot(ADDRESS, withFile("one two three"), null);
  await saved();
  return [a, b];
}

/** The file's upload ends in `tab`, as its box records it. */
async function endUpload(tab: Tab, kind: "stored" | "remove"): Promise<void> {
  const { settleFileNodeInContent } =
    await import("@/lib/composer/file-attachments");
  const settled = settleFileNodeInContent(
    tab.row()?.content ?? { type: "doc" },
    "f1",
    { kind },
  );
  if (settled === null) throw new Error("the tab has no file");
  tab.store.getState().setSnapshot(ADDRESS, settled, null);
  await saved();
}

function send(tab: Tab): void {
  tab.store
    .getState()
    .fenceAndDetachSubmittedDraft(ADDRESS, tab.row()?.draftId ?? "", {
      clearAndRetire: "host-1",
    });
}

function clear(tab: Tab): void {
  tab.store.getState().clearDraft(ADDRESS);
}

interface Connection {
  /** The texts this tab sent. */
  readonly sent: readonly string[];
  readonly reconnect: () => Promise<void>;
  /** The computer's stream tells this tab of `document`. */
  readonly tell: (document: DraftDocument) => Promise<void>;
  /** Listings asked for from now on arrive when the returned function is called. */
  readonly holdListings: () => () => void;
  /** Runs `act` once, between the computer's reading for listing `nth` from now and its answer. */
  readonly duringListing: (nth: number, act: () => Promise<void>) => void;
  /** Runs `act` once, while the next save still waits for its turn on the connection. */
  readonly whileQueued: (act: () => Promise<void>) => void;
}

interface Computer {
  /** Connects the tab opened last. */
  readonly connect: () => Promise<Connection>;
  readonly text: () => string;
  readonly caret: () => unknown;
  /** Another device saves `document`. */
  readonly save: (document: DraftDocument) => void;
  /** Saves are taken, and their answers wait until the returned function is called. */
  readonly holdAnswers: () => () => void;
  /** The next save is taken, and its answer is lost. */
  readonly loseNextAnswer: () => void;
}

/**
 * A computer that takes every save, as the last one it gets. One that checks
 * saves takes only what was made on the version it holds.
 */
function startComputer(checksSaves: boolean): Computer {
  let held: DraftDocument | null = null;
  let losing = false;
  let answers = Promise.resolve();
  const isStale = (madeOn: number | undefined): boolean =>
    checksSaves && madeOn !== (held?.revision ?? 0);
  const take = (draft: DraftDocument): DraftDocument => {
    held = {
      ...composerDocument(draft.draftId, draft.revision, ADDRESS),
      ...draft,
      ownerHostId: "host-1",
      revision: (held?.revision ?? 0) + 1,
    };
    return held;
  };
  return {
    text: () =>
      held?.kind === "chat-composer"
        ? JSON.stringify(held.portable.content)
        : "",
    caret: () =>
      held?.kind === "chat-composer" ? held.portable.selection : null,
    save: (document) => {
      held = document;
    },
    holdAnswers: () => {
      const gate = Promise.withResolvers<void>();
      answers = gate.promise;
      return () => {
        answers = Promise.resolve();
        gate.resolve();
      };
    },
    loseNextAnswer: () => {
      losing = true;
    },
    connect: async () => {
      const coordinator = await import("@/lib/drafts/draft-mirror-coordinator");
      const { drivenDraftStreamClient } =
        await import("@/lib/drafts/__tests__/draft-mirror-test-stream");
      const { withDraftTestRequestMethods } =
        await import("@/lib/drafts/__tests__/draft-test-request-methods");
      const { DEFAULT_DRAFT_MIRROR_TIMING } =
        await import("@/lib/drafts/draft-mirror-timing");
      const { hostDispatchIsCurrent } =
        await import("@traycer/protocol/host-transport/dispatch-lifetime");
      onTestFinished(() => {
        coordinator.resetDraftMirrorCoordinatorForTests();
      });
      const sent: string[] = [];
      let listings = Promise.resolve();
      let listingsUntilAct = 0;
      let act = (): Promise<void> => Promise.resolve();
      let queued: (() => Promise<void>) | null = null;
      const request = async (
        method: string,
        params: {
          readonly draft: DraftDocument;
          readonly expectedRevision?: number;
        },
        options: { readonly dispatchSignal?: AbortSignal } | undefined,
      ): Promise<unknown> => {
        if (method === "drafts.list") {
          const listed = {
            drafts: held === null ? [] : [held],
            tombstones: [],
            snapshotSeq: held?.revision ?? 0,
            scopeId: null,
            ...(checksSaves ? { storeId: "store-1" } : {}),
          };
          await listings;
          listingsUntilAct -= 1;
          if (listingsUntilAct === 0) await act();
          return listed;
        }
        if (method !== "drafts.upsert") throw new Error(`unexpected ${method}`);
        if (params.draft.kind !== "chat-composer")
          throw new Error("not a chat's box");
        const waiting = queued;
        queued = null;
        if (waiting !== null) {
          await waiting();
          await saved();
        }
        if (!hostDispatchIsCurrent(options?.dispatchSignal ?? null))
          throw new Error("aborted before it was sent");
        if (isStale(params.expectedRevision))
          return { outcome: "conflict", draft: held };
        sent.push(JSON.stringify(params.draft.portable.content));
        const draft = take(params.draft);
        await answers;
        if (losing) {
          losing = false;
          throw new Error("the answer was lost");
        }
        return { draft };
      };
      if (checksSaves) {
        const { recordNegotiatedHostManifest } =
          await import("@traycer-clients/shared/host-transport/negotiated-manifest-registry");
        recordNegotiatedHostManifest("host-1", {
          "drafts.list": { major: 2, minor: 2 },
          "drafts.upsert": { major: 2, minor: 1 },
        });
      }
      const stream = drivenDraftStreamClient(() => undefined);
      coordinator.bindComposerDraftHost(ADDRESS, "host-1");
      const session = coordinator.acquireDraftMirrorSession({
        hostId: "host-1",
        client: withDraftTestRequestMethods({ request }) as never,
        streamClient: stream.client,
        timing: DEFAULT_DRAFT_MIRROR_TIMING,
      });
      // The start saves what is unsent; the second save takes what that one put off.
      const reconnect = async (): Promise<void> => {
        await session.refresh();
        await saved();
        await coordinator.flushDraftMirrorSessions(null);
        await saved();
      };
      await reconnect();
      return {
        sent,
        reconnect,
        tell: async (draft) => {
          stream.emitFrame({
            kind: "upsert",
            draftId: draft.draftId,
            revision: draft.revision,
            storeSeq: draft.revision,
            draft,
            hasBinaryPayload: false,
          });
          await Promise.resolve();
        },
        holdListings: () => {
          const gate = Promise.withResolvers<void>();
          listings = gate.promise;
          return () => {
            listings = Promise.resolve();
            gate.resolve();
          };
        },
        duringListing: (nth, next) => {
          listingsUntilAct = nth;
          act = next;
        },
        whileQueued: (next) => {
          queued = next;
        },
      };
    },
  };
}

/** Moves the time. */
function stoppedTime(): (ms: number) => Promise<void> {
  return async (ms) => {
    await vi.advanceTimersByTimeAsync(ms);
    await saved();
  };
}

/** Longer than a tab waits before it sends what a gone page typed. */
const QUIET_MS = 6_000;

/**
 * Types `text` in `tab` and returns the note of the save that the tab keeps in
 * storage while it writes the row.
 */
async function typeAndCatchHalfDone(tab: Tab, text: string): Promise<string> {
  const writes = vi.spyOn(Storage.prototype, "setItem");
  await tab.type(text);
  const note = writes.mock.calls.find(
    ([key]) => key === recordKey("pending", "active"),
  )?.[1];
  writes.mockRestore();
  if (note === undefined) throw new Error("no save was noted down");
  return note;
}

describe("a chat's box in two website tabs", () => {
  it("follows what the other tab types, and keeps it under its own typing", async () => {
    const [a, b] = await typedAndHeard();
    await acknowledge(a, 2);
    await b.hear();
    await a.type("one two three");
    await b.hear();

    expect(b.text()).toBe(words("one two three"));

    await b.type("one two three four");
    await a.hear();
    expect(a.text()).toBe(words("one two three four"));
    expect(stored(b)).toBe(words("one two three four"));
  });

  it("leaves the typing tab's caret and its unsent edit alone", async () => {
    const a = await openTab(true);
    const b = await openTab(true);
    await a.type("one");
    await b.hear();
    a.store.getState().setSelection(ADDRESS, { from: 2, to: 2 }, "host-1");
    await a.type("one two");
    a.store.getState().setSelection(ADDRESS, { from: 3, to: 3 }, "host-1");
    const sent = a.row()?.generation ?? 0;
    await a.type("one two three");
    const before = a.row();

    // The other tab's write comes back to this one.
    await b.hear();
    b.store.getState().setSelection(ADDRESS, { from: 1, to: 1 }, "host-1");
    await saved();
    await a.hear();

    expect(a.row()?.resetEpoch).toBe(before?.resetEpoch);
    expect(a.row()?.selection).toEqual(before?.selection);
    a.mod.composerDraftRememberSynced(before?.draftId ?? "", 2, sent, {
      ownerHostId: "host-1",
      numberedBy: undefined,
    });
    expect(a.mod.composerDraftIsDirty(before?.draftId ?? "")).toBe(true);
  });

  it("is clean again once the other tab's text is acknowledged, and takes the next version", async () => {
    const [a, b] = await typedAndHeard();
    await acknowledge(a, 2);
    await b.hear();

    expect(b.mod.composerDraftIsDirty(b.row()?.draftId ?? "")).toBe(false);
    await frame(b, 5, "from the computer");
    expect(b.text()).toBe(words("from the computer"));
  });

  it("empties once the other tab clears the box", async () => {
    const [a, b] = await typedAndHeard();

    a.store.getState().clearDraft(ADDRESS);
    await saved();
    await b.hear();

    expect(b.text()).not.toContain("one");
  });

  it("keeps an edit that still waits to be saved, and reads again after it", async () => {
    const a = await openTab(true);
    const b = await openTab(true);
    await a.type("one");
    await b.hear();
    await a.type("from a");
    const release = locks.holdGrants();
    b.store.getState().setSnapshot(ADDRESS, typed("from b"), null);
    const reads = vi.spyOn(b.store.persist, "rehydrate");

    const delivered = b.hear();
    expect(b.text()).toBe(words("from b"));
    release();
    await delivered;

    expect(reads).toHaveBeenCalledTimes(2);
    expect(b.text()).toBe(words("from b"));
    expect(stored(b)).toBe(words("from b"));
  });

  it("keeps the letters typed last when another tab saves an older copy of the box", async () => {
    const later = steppedClock();
    const a = await openTab(true);
    const b = await openTab(true);
    await a.type("one two");
    await b.hear();
    const older = Object.entries({ ...window.localStorage }).filter(
      ([, value]) => String(value).includes("one two"),
    );
    expect(older.length).toBeGreaterThan(0);
    later();
    await a.type("one two three");
    await a.hear();

    // The other tab saves a title over the row it was shown late.
    for (const [key, value] of older)
      window.localStorage.setItem(
        key,
        String(value).replace('"epicTitle":null', '"epicTitle":"Task"'),
      );
    await a.hear();
    await saved();

    expect(a.text()).toBe(words("one two three"));
    expect(stored(a)).toBe(words("one two three"));
    await b.hear();
    expect(b.text()).toBe(words("one two three"));

    // And neither tab answers the other again.
    await a.hear();
    const settled = { ...window.localStorage };
    await b.hear();
    await a.hear();
    expect({ ...window.localStorage }).toEqual(settled);
  });

  it("takes an older-dated version of the computer's once its own text is acknowledged", async () => {
    const [a, b] = await typedAndHeard();
    await acknowledge(a, 2);
    await b.hear();
    const typedAt = a.row()?.lastTouchedAt ?? 0;

    // From a device whose clock is far behind.
    const document = computerDocument(
      a.row()?.draftId ?? "",
      5,
      "from another device",
      1,
    );
    await install(b, document);
    await install(a, document);

    expect(a.text()).toBe(words("from another device"));
    expect(a.row()?.lastTouchedAt).toBeLessThan(typedAt);
  });

  it.each([
    { does: "moves its caret", hasTyped: false, act: moveCaret },
    { does: "moves its caret", hasTyped: true, act: moveCaret },
    { does: "changes the title", hasTyped: false, act: changeTitle },
    { does: "changes the title", hasTyped: true, act: changeTitle },
  ])(
    "keeps every letter when a tab that is behind $does (it had typed: $hasTyped)",
    async ({ hasTyped, act }) => {
      const later = steppedClock();
      const a = await openTab(true);
      const b = await openTab(true);
      if (hasTyped) {
        await b.type("ab");
        await a.hear();
      }
      later();
      await a.type("abc");
      await b.hear();
      if (hasTyped) {
        later();
        await b.type("abcd");
        await a.hear();
      }
      const old = storage();
      later();
      await a.type("abcdefgh");

      later();
      await actBehind(old, () => act(b));
      await everyoneReads(a, b);

      expect([a.text(), b.text(), stored(a)]).toEqual([
        words("abcdefgh"),
        words("abcdefgh"),
        words("abcdefgh"),
      ]);
    },
  );

  it("keeps every letter for a click in a tab that has not heard of the other's typing", async () => {
    const later = steppedClock();
    const a = await openTab(true);
    const b = await openTab(true);
    await a.type("one");
    await b.hear();
    later();
    await a.type("one two three");
    later();
    const rows = savedRows();
    expect(rows).toHaveLength(1);

    moveCaret(b);
    await saved();
    await everyoneReads(a, b);

    expect({
      a: a.text(),
      b: b.text(),
      row: stored(a),
      rows: savedRows(),
    }).toEqual({
      a: words("one two three"),
      b: words("one two three"),
      row: words("one two three"),
      rows,
    });
  });

  it("leaves each tab its own letters when both type without seeing the other", async () => {
    const later = steppedClock();
    const a = await openTab(true);
    const b = await openTab(true);
    await a.type("one");
    await b.hear();
    const start = storage();
    later();
    await a.type("one a");
    later();
    await actBehind(start, () => {
      b.store.getState().setSnapshot(ADDRESS, typed("one b"), null);
    });
    await everyoneReads(a, b);
    expect([a.text(), b.text()]).toEqual([words("one a"), words("one b")]);

    later();
    moveCaret(a);
    await saved();
    await everyoneReads(a, b);
    expect([a.text(), b.text()]).toEqual([words("one a"), words("one b")]);

    later();
    await a.type("one a a");
    await everyoneReads(a, b);
    expect([a.text(), b.text()]).toEqual([words("one a a"), words("one b")]);
  });

  it("saves what is typed on the computer's version, and the other tab follows", async () => {
    const later = steppedClock();
    const [a, b] = await typedAndHeard();
    await acknowledge(a, 2);
    await b.hear();
    await frame(b, 5, "from the computer");

    later();
    await b.type("from the computer, and on");
    await a.hear();

    expect([a.text(), stored(b)]).toEqual([
      words("from the computer, and on"),
      words("from the computer, and on"),
    ]);
  });

  it.each([
    { web: true, says: true },
    { web: false, says: false },
  ])(
    "saves who typed a row only on the website (website: $web)",
    async ({ web, says }) => {
      const a = await openTab(web);
      await a.type("one");

      const rows = Object.values(storage()).join("\n");
      expect(rows).toContain("one");
      expect(/(editedBy|edits)\\*":/.test(rows)).toBe(says);
    },
  );

  it("keeps a draft that was deleted elsewhere deleted, in the row and in the other tab", async () => {
    const [a, b] = await typedAndHeard();
    await acknowledge(a, 2);
    await b.hear();

    b.mod.applyComposerHostDelete(b.row()?.draftId ?? "");
    await saved();
    await a.hear();

    expect(b.text()).not.toContain("one");
    expect(a.text()).not.toContain("one");
    expect(stored(b)).not.toContain("one");
  });

  it("keeps a chat's text when a tab that is behind hears of another chat's box from the computer", async () => {
    const a = await openTab(true);
    const b = await openTab(true);
    await a.type("one");
    await b.hear();
    // A send leaves the box empty and with no draft of its own.
    send(a);
    await saved();
    await b.hear();
    expect(b.row()?.draftId).toBeNull();
    b.store.getState().setSnapshot(OTHER, typed("other"), null);
    await saved();
    moveCaret(b);
    await saved();
    const old = storage();
    await a.type("abc");

    await actBehind(old, () => {
      const row = b.store.getState().drafts[OTHER_KEY];
      b.mod.composerDraftRememberSynced(
        row?.draftId ?? "",
        2,
        row?.generation ?? 0,
        { ownerHostId: "host-1", numberedBy: undefined },
      );
    });

    expect(stored(a)).toBe(words("abc"));
  });

  it("keeps a chat's undone delete when a tab that is behind undoes another chat's", async () => {
    const a = await openTab(true);
    const listA = await draftList(a);
    const b = await openTab(true);
    const listB = await draftList(b);
    await a.type("one");
    const undo = await listA(ADDRESS);
    await b.hear();
    b.store.getState().setSnapshot(OTHER, typed("other"), null);
    await saved();
    const undoOther = await listB(OTHER);
    // B's empty box of the first chat now differs from its saved row.
    moveCaret(b);
    await saved();
    const old = storage();
    expect(await undo()).toBe(true);
    await saved();
    expect(stored(a)).toBe(words("one"));

    let undone = false;
    await actBehind(old, async () => {
      undone = await undoOther();
    });

    expect(undone).toBe(true);
    expect(stored(a)).toBe(words("one"));
  });

  it("puts an undone delete's text back in the box and in its saved row", async () => {
    const a = await openTab(true);
    const list = await draftList(a);
    await a.type("one");
    const undo = await list(ADDRESS);
    expect(stored(a)).not.toContain("one");

    expect(await undo()).toBe(true);
    await saved();

    expect([a.text(), stored(a)]).toEqual([words("one"), words("one")]);
  });

  it.each([
    { outcome: "ends", kind: "stored" as const, chips: 1 },
    { outcome: "fails", kind: "remove" as const, chips: 0 },
  ])(
    "keeps the later text when a file's upload $outcome in a tab that has not heard of it",
    async ({ kind, chips }) => {
      const [a, b] = await behindAnUpload();

      await endUpload(b, kind);
      await everyoneReads(a, b);

      for (const text of [a.text(), b.text(), stored(b)]) {
        expect(text).toContain("one two three");
        expect(text.split('"fileAttachment"')).toHaveLength(chips + 1);
        expect(text).not.toContain("pending");
      }
    },
  );

  it("keeps a file added in one tab and the letters typed in one that has not heard of it", async () => {
    const a = await openTab(true);
    const b = await openTab(true);
    await a.type("one");
    await b.hear();
    a.store.getState().setSnapshot(ADDRESS, withFile("one"), null);
    await saved();

    await b.type("one two");

    expect(stored(a)).toContain('"fileAttachment"');
    // Both pages close, and what one of them wrote over is not in memory.
    await a.end();
    await b.end();
    const c = await openTab(true);
    expect(c.text()).toContain('"fileAttachment"');
    // The other text comes back in the box once this one is sent.
    send(c);
    c.store.getState().completeSubmittedDraftDelete(c.row()?.draftId ?? "");
    await saved();
    const d = await openTab(true);
    expect(d.text()).toBe(words("one two"));
  });

  it("does not bring back a removed file when its upload ends in another tab", async () => {
    const [a, b] = await behindAnUpload();
    await endUpload(a, "remove");

    await endUpload(b, "stored");
    await everyoneReads(a, b);

    for (const text of [a.text(), b.text(), stored(b)]) {
      expect(text).toContain("one two three");
      expect(text).not.toContain("fileAttachment");
    }
  });

  it("says it is behind before sending, and reads the other tab's later text", async () => {
    const a = await openTab(true);
    const b = await openTab(true);
    await a.type("one");
    await b.hear();
    await a.type("one two three");
    const draftId = b.row()?.draftId ?? "";
    expect(a.mod.catchUpWithStoredComposerDraft(draftId)).toBe(false);

    expect(b.mod.catchUpWithStoredComposerDraft(draftId)).toBe(true);
    await saved();

    expect(b.text()).toBe(words("one two three"));
    expect(b.mod.composerDraftIsDirty(draftId)).toBe(true);
    expect(b.mod.catchUpWithStoredComposerDraft(draftId)).toBe(false);
    expect(a.mod.catchUpWithStoredComposerDraft(draftId)).toBe(false);
  });

  it("is not behind in a tab opened after the typing one closed", async () => {
    const a = await openTab(true);
    await a.type("one");
    await a.end();
    const c = await openTab(true);
    const draftId = c.row()?.draftId ?? "";

    expect(c.text()).toBe(words("one"));
    expect(c.mod.composerDraftIsDirty(draftId)).toBe(true);
    expect(c.mod.catchUpWithStoredComposerDraft(draftId)).toBe(false);
  });

  it.each([
    { does: "sends", web: true, behindSays: true, act: send },
    { does: "clears", web: true, behindSays: true, act: clear },
    { does: "sends", web: false, behindSays: false, act: send },
  ])(
    "says whether a tab is behind one that $does the box (website: $web)",
    async ({ web, behindSays, act }) => {
      const a = await openTab(web);
      await a.type("one");
      const b = await openTab(web);
      const draftId = b.row()?.draftId ?? "";

      act(a);
      await saved();

      expect(b.mod.catchUpWithStoredComposerDraft(draftId)).toBe(behindSays);
      await saved();
      expect(b.text().includes("one")).toBe(!behindSays);
    },
  );

  it("lets each tab send its own letters when both have typed", async () => {
    const a = await openTab(true);
    const b = await openTab(true);
    await a.type("one");
    await b.hear();
    await a.type("one a");
    await b.type("one b");
    const draftId = b.row()?.draftId ?? "";

    expect(a.mod.catchUpWithStoredComposerDraft(draftId)).toBe(false);
    expect(b.mod.catchUpWithStoredComposerDraft(draftId)).toBe(false);
    expect([a.text(), b.text()]).toEqual([words("one a"), words("one b")]);
  });

  it("sends the computer only the newer text from a tab that is behind as it connects", async () => {
    const pass = stoppedTime();
    const a = await openTab(true);
    const b = await openTab(true);
    await a.type("one");
    await b.hear();
    await a.type("one two three");
    await a.end();
    const { sent } = await startComputer(false).connect();
    // The text it hears of then has to stand still too.
    await pass(2 * QUIET_MS);

    expect(sent).toEqual([words("one two three")]);
  });

  it("sends no text of a gone page once another tab typed on while the files are prepared", async () => {
    const preparing = Promise.withResolvers<void>();
    const prepared = Promise.withResolvers<void>();
    vi.doMock("@/lib/drafts/draft-blob-transport", async (original) => ({
      ...(await original<typeof import("@/lib/drafts/draft-blob-transport")>()),
      putDraftBlobsForWrite: async () => {
        preparing.resolve();
        await prepared.promise;
        return [];
      },
    }));
    onTestFinished(() => {
      vi.doUnmock("@/lib/drafts/draft-blob-transport");
    });
    const pass = stoppedTime();
    const a = await openTab(true);
    const c = await openTab(true);
    const b = await openTab(true);
    await a.type("one");
    await b.hear();
    heard.clear();
    await c.hear();
    await a.end();
    const { sent } = await startComputer(false).connect();

    const passing = pass(QUIET_MS);
    await preparing.promise;
    await c.type("one two three");
    await b.hear();
    prepared.resolve();
    await passing;
    await pass(QUIET_MS);

    expect(b.text()).toBe(words("one two three"));
    expect(sent).toEqual([]);
  });

  it.each([{ left: "a half-done save" }, { left: "a set-aside copy" }])(
    "asks for no save lock in a tab that hears of another's letters beside $left",
    async ({ left }) => {
      const a = await openTab(true);
      const b = await openTab(true);
      await a.type("one");
      await b.hear();
      const halfDone = await typeAndCatchHalfDone(a, "one two");
      // As a browser can show it: the other tab's write, while it happens.
      if (left === "a half-done save")
        window.localStorage.setItem(recordKey("pending", "active"), halfDone);
      else {
        window.localStorage.setItem(
          recordKey("conflict", `@${ACCT_A}/${CHAT_KEY}`),
          JSON.stringify({ aside: { ...a.row(), draftId: "aside" } }),
        );
      }
      const asked = vi.spyOn(navigator.locks, "request");
      await saved();
      const ownAsks = asked.mock.calls.length;
      asked.mockClear();

      // `hear` ends with the same wait, and nothing else may ask.
      await b.hear();

      expect(b.text()).toBe(words("one two"));
      expect(asked).toHaveBeenCalledTimes(ownAsks);
    },
  );

  it("finishes the save a crashed tab left half-done", async () => {
    const a = await openTab(true);
    await a.type("one");
    const [[rowKey, before]] = savedRows();
    const halfDone = await typeAndCatchHalfDone(a, "one two");
    // It stopped with the save noted down and the row not yet written.
    window.localStorage.setItem(rowKey, before);
    window.localStorage.setItem(recordKey("pending", "active"), halfDone);

    const c = await openTab(true);
    await saved();

    expect(c.text()).toBe(words("one two"));
    expect(stored(c)).toBe(words("one two"));
    expect(storage()).not.toHaveProperty([recordKey("pending", "active")]);
  });

  it.each([
    { box: "never used here", used: false },
    { box: "sent from before", used: true },
  ])(
    "keeps text typed on the phone in a box $box when another tab types in another chat",
    async ({ used }) => {
      const a = await openTab(true);
      if (used) {
        await a.type("one");
        send(a);
        await saved();
      }
      const b = await openTab(true);
      await fromPhone(a, "phone-draft", 3, "from the phone");

      b.store.getState().setSnapshot(OTHER, typed("other"), null);
      await saved();
      await a.hear();

      expect(a.text()).toBe(words("from the phone"));
      expect(a.row()?.draftId).toBe("phone-draft");
    },
  );

  it("shows the phone's later text after a reload, with nothing unsent", async () => {
    const a = await openTab(true);
    await a.type("one");
    await acknowledge(a, 1);
    await frame(a, 2, "one and more from the phone");

    const reloaded = await openTab(true);

    expect(reloaded.text()).toBe(words("one and more from the phone"));
    expect(
      reloaded.mod.composerDraftIsDirty(reloaded.row()?.draftId ?? ""),
    ).toBe(false);
  });

  it("takes the cloud's version after the computer's higher count, here, in the other tab and after a reload", async () => {
    const a = await openTab(true);
    const b = await openTab(true);
    await a.type("one");
    await acknowledge(a, 5);
    await b.hear();

    await cloudFrame(a, 2, "one and more from the cloud");
    await b.hear();
    const reloaded = await openTab(true);

    const later = words("one and more from the cloud");
    expect([a.text(), b.text(), reloaded.text()]).toEqual([
      later,
      later,
      later,
    ]);
    expect(reloaded.row()?.numberedBy).toBe("cloud");
  });

  it("owes nothing once the cloud took the other tab's text, whatever the computer counted", async () => {
    const a = await openTab(true);
    const b = await openTab(true);
    await a.type("one");
    await acknowledge(a, 5);
    await b.hear();
    await a.type("one two");
    await b.hear();
    const draftId = b.row()?.draftId ?? "";
    expect(b.mod.composerDraftIsDirty(draftId)).toBe(true);

    a.mod.composerDraftRememberSynced(draftId, 2, a.row()?.generation ?? 0, {
      ownerHostId: "host-1",
      numberedBy: "cloud",
    });
    await saved();
    await b.hear();

    expect(b.mod.composerDraftIsDirty(draftId)).toBe(false);
  });

  it("deletes a draft typed on the phone from the drafts list", async () => {
    const a = await openTab(true);
    const { deleteComposerDraftRow } =
      await import("@/lib/drafts/draft-inventory-actions");
    const { negotiateDraftDeleteVersions, rawDeleteWitness } =
      await import("@/lib/drafts/__tests__/draft-listing-test-support");
    await fromPhone(a, "phone-draft", 3, "from the phone");
    negotiateDraftDeleteVersions("host-1", SUPPORTED_DELETE_VERSIONS);

    const outcome = await deleteComposerDraftRow(
      {
        ...ADDRESS,
        draftId: "phone-draft",
        ownerHostId: "host-1",
        foreign: false,
        deleteWitness: rawDeleteWitness("host-1", "phone-draft", 3),
      },
      null,
    );

    expect(outcome.deleted).toBe(true);
    expect(a.text()).not.toContain("from the phone");
    expect(stored(a)).not.toContain("from the phone");
  });

  it("saves no version of the computer's over later letters this tab has not heard", async () => {
    const a = await openTab(true);
    const b = await openTab(true);
    await a.type("one");
    await acknowledge(a, 1);
    await b.hear();
    await a.type("one two three");

    // B holds nothing unsent, so it takes the version and offers it for saving.
    await frame(b, 2, "from the phone");
    expect(stored(b)).toBe(words("one two three"));

    await b.hear();
    expect([a.text(), b.text()]).toEqual([
      words("one two three"),
      words("one two three"),
    ]);
  });

  it("gets later letters back from their tab when an old view let the computer's version be saved over them", async () => {
    const pass = stoppedTime();
    const a = await openTab(true);
    const b = await openTab(true);
    await a.type("one");
    await acknowledge(a, 1);
    await b.hear();
    const old = storage();
    await a.type("one two three");

    await actBehind(old, async () => {
      await frame(b, 2, "from the phone");
      await pass(QUIET_MS);
    });
    expect(stored(b)).toBe(words("from the phone"));
    await everyoneReads(a, b);

    expect([a.text(), b.text(), stored(a)]).toEqual([
      words("one two three"),
      words("one two three"),
      words("one two three"),
    ]);
  });

  it("keeps a picture that is still being stored when another tab types in another chat", async () => {
    const a = await openTab(true);
    const b = await openTab(true);
    a.store
      .getState()
      .setSnapshot(ADDRESS, pendingImageDoc("look", "image-1"), null);
    await saved();
    expect(stored(a)).not.toContain("image-1");
    const before = a.row();

    b.store.getState().setSnapshot(OTHER, typed("other"), null);
    await saved();
    await a.hear();

    expect(a.row()?.content).toEqual(pendingImageDoc("look", "image-1"));
    // The editor is only written again for a new epoch.
    expect(a.row()?.resetEpoch).toBe(before?.resetEpoch);
    expect(a.mod.composerDraftIsDirty(before?.draftId ?? "")).toBe(true);

    const hash = "b".repeat(64);
    a.store
      .getState()
      .setSnapshot(ADDRESS, hashedImageDoc("look", "image-1", hash), null);
    await saved();
    expect(stored(b)).toContain(hash);
  });

  it("types on top of what another tab wrote while the browser kept this page aside", async () => {
    const a = await openTab(true);
    const b = await openTab(true);
    await a.type("one");
    await b.hear();
    await b.type("one two three");

    await a.shownAgain();

    expect(a.text()).toBe(words("one two three"));
  });

  it("sends the computer what another tab typed when that tab is gone before it did", async () => {
    const pass = stoppedTime();
    const a = await openTab(true);
    const b = await openTab(true);
    await a.type("one");
    await b.hear();
    const { sent, reconnect } = await startComputer(false).connect();
    await pass(60_000);
    await reconnect();
    expect(sent).toEqual([]);

    await a.end();
    await pass(QUIET_MS);

    expect(sent).toEqual([words("one")]);
    expect(b.mod.composerDraftIsDirty(b.row()?.draftId ?? "")).toBe(false);
  });

  /**
   * The computer has all that A typed. B, connected, has heard only "one two",
   * and its browser goes on showing it that during `act`.
   */
  async function behindInB(
    openB: () => Promise<Tab>,
    act: (
      late: Connection & { readonly b: Tab; readonly a: Tab },
      pass: (ms: number) => Promise<void>,
    ) => Promise<void>,
  ): Promise<{
    readonly sent: readonly string[];
    readonly texts: readonly string[];
  }> {
    const pass = stoppedTime();
    const computer = startComputer(false);
    const a = await openTab(true);
    const own = await computer.connect();
    await a.type("one two");
    const b = await openB();
    await b.hear();
    const late = await computer.connect();
    const old = storage();
    await a.type("one two three");
    await pass(QUIET_MS);
    expect(own.sent.at(-1)).toBe(words("one two three"));
    await actBehind(old, () => act({ ...late, a, b }, pass));
    await everyoneReads(a, b);
    return {
      sent: late.sent,
      texts: [a.text(), b.text(), stored(a), computer.text()],
    };
  }

  const allThree = Array.from({ length: 4 }, () => words("one two three"));

  it.each([
    { tab: "a tab", openB: () => openTab(true) },
    { tab: "a duplicate of the typing tab", openB: () => loadPage(true) },
  ])(
    "sends no older text of another tab's from $tab that has not heard the later one",
    async ({ openB }) => {
      const { sent, texts } = await behindInB(
        openB,
        async ({ b, reconnect }, pass) => {
          moveCaret(b);
          await pass(60_000);
          await reconnect();
        },
      );

      expect(sent).toEqual([]);
      expect(texts).toEqual(allThree);
    },
  );

  it("takes the computer's later text when the typing tab closed and the older one is all it has heard", async () => {
    const { sent, texts } = await behindInB(
      () => openTab(true),
      async ({ a, b }, pass) => {
        await a.end();
        await pass(QUIET_MS);
        expect(b.text()).toBe(words("one two three"));
      },
    );

    expect(sent).toEqual([]);
    expect(texts).toEqual(allThree);
  });

  it("leaves the typing tab's save on its way alone when a tab that is behind is clicked", async () => {
    const pass = stoppedTime();
    const computer = startComputer(false);
    const a = await openTab(true);
    await computer.connect();
    await a.type("one");
    await pass(QUIET_MS);
    const b = await openTab(true);
    await a.type("one two");
    await b.hear();
    const late = await computer.connect();
    const old = storage();
    const answer = computer.holdAnswers();
    await a.type("one two three");
    await actBehind(old, async () => {
      await pass(1_000);
      moveCaret(b);
      await late.reconnect();
      answer();
      await pass(QUIET_MS);
    });
    await everyoneReads(a, b);

    expect(late.sent).toEqual([]);
    expect([a.text(), stored(a), computer.text()]).toEqual([
      words("one two three"),
      words("one two three"),
      words("one two three"),
    ]);
  });

  it.each([
    { clock: "an hour behind", by: -3_600_000 },
    { clock: "an hour ahead", by: 3_600_000 },
  ])(
    "keeps a closed tab's text and a phone's whose clock is $clock, each once",
    async ({ by }) => {
      const pass = stoppedTime();
      const computer = startComputer(false);
      const a = await openTab(true);
      await computer.connect();
      await a.type("one");
      await pass(QUIET_MS);
      const b = await openTab(true);
      const c = await openTab(true);
      const { sent } = await computer.connect();
      const draftId = a.row()?.draftId ?? "";
      computer.save(
        computerDocument(draftId, 9, "from the phone", Date.now() + by),
      );
      await a.type("one two");
      await a.end();
      await c.hear();
      computer.loseNextAnswer();
      await pass(60_000);

      const both = JSON.stringify(paragraphs("from the phone", "one two"));
      expect(computer.text()).toBe(both);
      expect(sent).toEqual([both]);
      expect([c.text(), stored(c)]).toEqual([both, both]);
      expect(c.mod.composerDraftIsDirty(draftId)).toBe(false);
      expect(b.text()).toBe(words("one"));
    },
  );

  it.each([
    { when: "never", nth: 0, phone: "phone nine" },
    { when: "before the join is asked for", nth: 1, phone: "phone ten" },
    { when: "while the join is asked for", nth: 2, phone: "phone ten" },
    { when: "while the join is queued", nth: null, phone: "phone ten" },
  ])(
    "joins a closed tab's text once with the phone's latest, which saves again $when",
    async ({ nth, phone }) => {
      const pass = stoppedTime();
      const computer = startComputer(false);
      const a = await openTab(true);
      const first = await computer.connect();
      await a.type("one");
      await pass(QUIET_MS);
      const c = await openTab(true);
      const { sent, tell, duringListing, whileQueued } =
        await computer.connect();
      const draftId = a.row()?.draftId ?? "";
      computer.save(computerDocument(draftId, 9, "phone nine", Date.now()));
      await a.type("one two");
      await a.end();
      await c.hear();
      const savesAgain = async (): Promise<void> => {
        const later = computerDocument(draftId, 10, "phone ten", Date.now());
        computer.save(later);
        await tell(later);
      };
      if (nth === null) whileQueued(savesAgain);
      else duringListing(nth, savesAgain);
      await pass(60_000);

      const both = JSON.stringify(paragraphs(phone, "one two"));
      // Whichever tab gets the turn sends it.
      expect([...first.sent, ...sent]).toEqual([words("one"), both]);
      expect([computer.text(), c.text(), stored(c)]).toEqual([
        both,
        both,
        both,
      ]);
      expect(c.mod.composerDraftIsDirty(draftId)).toBe(false);
    },
  );

  it("saves a closed tab's text with its caret when the computer still has what it was typed on", async () => {
    const pass = stoppedTime();
    const computer = startComputer(false);
    const a = await openTab(true);
    await computer.connect();
    await a.type("one");
    await pass(QUIET_MS);
    const c = await openTab(true);
    await computer.connect();
    a.store
      .getState()
      .setSnapshot(ADDRESS, typed("one two"), { from: 8, to: 8 });
    await saved();
    await a.end();
    await c.hear();
    await pass(60_000);

    expect(computer.text()).toBe(words("one two"));
    expect(computer.caret()).toEqual({ from: 8, to: 8 });
  });

  it("keeps the phone's text when it saves while a closed tab's text is queued", async () => {
    const pass = stoppedTime();
    const computer = startComputer(false);
    const a = await openTab(true);
    const first = await computer.connect();
    await a.type("one");
    await pass(QUIET_MS);
    const c = await openTab(true);
    const { sent, tell, whileQueued } = await computer.connect();
    const draftId = a.row()?.draftId ?? "";
    await a.type("one two");
    await a.end();
    await c.hear();
    whileQueued(async () => {
      const later = computerDocument(draftId, 2, "phone ten", Date.now());
      computer.save(later);
      await tell(later);
    });
    await pass(60_000);

    const both = JSON.stringify(paragraphs("phone ten", "one two"));
    // Whichever tab gets the turn sends it.
    expect([...first.sent, ...sent]).toEqual([words("one"), both]);
    expect([computer.text(), c.text(), stored(c)]).toEqual([both, both, both]);
  });

  it.each([
    { computer: "a computer that takes every save", checksSaves: false },
    { computer: "a computer that checks saves", checksSaves: true },
  ])(
    "keeps every word once when the answer to a join is lost and typing goes on: $computer",
    async ({ checksSaves }) => {
      const pass = stoppedTime();
      const computer = startComputer(checksSaves);
      const a = await openTab(true);
      await computer.connect();
      await a.type("one");
      await pass(QUIET_MS);
      const c = await openTab(true);
      const { sent } = await computer.connect();
      const draftId = a.row()?.draftId ?? "";
      computer.save(computerDocument(draftId, 9, "phone nine", Date.now()));
      await a.type("one two");
      await a.end();
      await c.hear();
      computer.loseNextAnswer();
      while (sent.length === 0) await pass(500);
      await c.type("one two three");
      await pass(60_000);

      const all = JSON.stringify(paragraphs("phone nine", "one two three"));
      expect([computer.text(), c.text(), stored(c)]).toEqual([all, all, all]);
      expect(c.mod.composerDraftIsDirty(draftId)).toBe(false);
    },
  );

  it("sends a closed tab's text from one of the tabs that waited for it", async () => {
    const pass = stoppedTime();
    const computer = startComputer(false);
    const a = await openTab(true);
    await a.type("one");
    const b = await openTab(true);
    const fromB = await computer.connect();
    const c = await openTab(true);
    const fromC = await computer.connect();
    expect([...fromB.sent, ...fromC.sent]).toEqual([]);

    await a.end();
    await pass(QUIET_MS);

    expect([...fromB.sent, ...fromC.sent]).toEqual([words("one")]);
    for (const tab of [b, c])
      expect(tab.mod.composerDraftIsDirty(tab.row()?.draftId ?? "")).toBe(
        false,
      );
  });

  it("sends the latest text of a page that waited for another tab's turn", async () => {
    const pass = stoppedTime();
    const computer = startComputer(false);
    const a = await openTab(true);
    await a.type("one");
    const b = await openTab(true);
    const fromB = await computer.connect();
    const c = await openTab(true);
    const fromC = await computer.connect();
    await a.end();
    const old = storage();
    const answer = fromB.holdListings();
    await pass(QUIET_MS);
    await c.type("one two");
    await pass(3_000);
    await c.type("one two three");
    await pass(3_000);
    expect(fromC.sent).toEqual([]);

    // B is not shown what C typed, and so sends what it asked for.
    await actBehind(old, async () => {
      answer();
      await pass(QUIET_MS);
    });
    await b.hear();

    expect(fromB.sent).toEqual([words("one")]);
    expect(fromC.sent).toEqual([words("one two three")]);
    expect(computer.text()).toBe(words("one two three"));
  });

  it.each([{ told: true }, { told: false }])(
    "keeps what a page types after the browser freed its lock and brought it back (told of it: $told)",
    async ({ told }) => {
      const pass = stoppedTime();
      const computer = startComputer(false);
      const a = await openTab(true);
      const fromA = await computer.connect();
      await a.type("one");
      const b = await openTab(true);
      const fromB = await computer.connect();
      const before = fromA.sent.length;
      a.loseLock();
      const answer = fromB.holdListings();
      await pass(QUIET_MS);

      if (told) await a.shownAgain();
      await a.type("one two");
      answer();
      await pass(60_000);
      await everyoneReads(a, b);

      expect(fromB.sent.filter((text) => text !== words("one"))).toEqual([]);
      expect(fromA.sent.slice(before).at(-1)).toBe(words("one two"));
      expect([a.text(), b.text(), stored(a), computer.text()]).toEqual(
        Array.from({ length: 4 }, () => words("one two")),
      );
    },
  );

  it("replaces the closed tab's own earlier text, which it had changed while that was being saved", async () => {
    const pass = stoppedTime();
    const computer = startComputer(false);
    const a = await openTab(true);
    await computer.connect();
    const answer = computer.holdAnswers();
    await a.type("one");
    await pass(1_000);
    expect(computer.text()).toBe(words("one"));
    await a.type("two");
    answer();
    await pass(0);
    expect(savedRows()[0][1]).toContain('"hostRevision":1');
    const b = await openTab(true);
    computer.holdAnswers();
    const { sent } = await computer.connect();
    await a.end();
    await pass(QUIET_MS);

    expect(b.text()).toBe(words("two"));
    expect(sent.every((text) => text === words("two"))).toBe(true);
    expect(computer.text()).toBe(words("two"));
  });

  it.each([
    { meanwhile: "nothing else happens", other: null, both: "here one" },
    {
      meanwhile: "another tab types in another chat",
      other: OTHER,
      both: "here one",
    },
    {
      meanwhile: "another tab typed first",
      other: ADDRESS,
      both: "so here one",
    },
  ])(
    "keeps the phone's text and what is typed here, each once, in every tab when $meanwhile",
    async ({ other, both: typedHere }) => {
      const pass = stoppedTime();
      const computer = startComputer(false);
      const a = await openTab(true);
      const { tell } = await computer.connect();
      await a.type("one");
      await pass(QUIET_MS);
      const b = await openTab(true);
      const document = computerDocument(
        a.row()?.draftId ?? "",
        9,
        "one from the phone",
        Date.now(),
      );
      if (other !== ADDRESS) await a.type(typedHere);
      if (other !== null) {
        b.store.getState().setSnapshot(other, typed("here one"), null);
        await saved();
        await a.hear();
      }
      if (other === ADDRESS) await a.type(typedHere);
      computer.save(document);
      await tell(document);
      await pass(QUIET_MS);
      await pass(QUIET_MS);
      await everyoneReads(a, b);

      const both = words(`${typedHere} from the phone`);
      expect([a.text(), b.text(), stored(a), computer.text()]).toEqual([
        both,
        both,
        both,
        both,
      ]);
      expect(a.mod.composerDraftIsDirty(a.row()?.draftId ?? "")).toBe(false);
    },
  );

  it("sends no text it had prepared before the browser freed its lock and another page went on from it", async () => {
    const preparing = Promise.withResolvers<void>();
    const prepared = Promise.withResolvers<void>();
    let holdsBack = false;
    vi.doMock("@/lib/drafts/draft-blob-transport", async (original) => ({
      ...(await original<typeof import("@/lib/drafts/draft-blob-transport")>()),
      putDraftBlobsForWrite: async () => {
        if (!holdsBack) return [];
        holdsBack = false;
        preparing.resolve();
        await prepared.promise;
        return [];
      },
    }));
    onTestFinished(() => {
      vi.doUnmock("@/lib/drafts/draft-blob-transport");
    });
    const pass = stoppedTime();
    const computer = startComputer(false);
    const a = await openTab(true);
    const fromA = await computer.connect();
    holdsBack = true;
    await a.type("one");
    const old = storage();
    const passing = pass(1_000);
    await preparing.promise;
    await passing;
    a.loseLock();
    const b = await openTab(true);
    await computer.connect();
    await pass(QUIET_MS);
    expect(computer.text()).toBe(words("one"));
    await b.type("two");
    await pass(QUIET_MS);
    expect(computer.text()).toBe(words("two"));

    await actBehind(old, async () => {
      prepared.resolve();
      await pass(1_000);
    });

    expect(fromA.sent).toEqual([]);
    expect(computer.text()).toBe(words("two"));
  });

  it.each([
    { how: "refuses", ask: () => Promise.reject(new Error("refused")) },
    {
      how: "throws for",
      ask: () => {
        throw new Error("thrown");
      },
    },
    { how: "never answers", ask: () => new Promise<never>(() => undefined) },
  ])(
    "sends its own text and nobody else's when the browser $how its locks",
    async ({ ask }) => {
      const pass = stoppedTime();
      const computer = startComputer(false);
      const a = await openTab(true);
      await a.type("one");
      await a.end();
      const b = await openTab(true);
      const { sent } = await computer.connect();
      locks.answerWith("traycer-draft-", ask);
      await pass(200_000);
      expect(sent).toEqual([]);

      await b.type("one two");
      await pass(200_000);

      expect(sent).toEqual([words("one two")]);
      expect(b.mod.composerDraftIsDirty(b.row()?.draftId ?? "")).toBe(false);
    },
  );

  it("asks for no save lock and writes nothing while another page types, whichever arrives first", async () => {
    const pass = stoppedTime();
    const a = await openTab(true);
    const b = await openTab(true);
    const { tell } = await startComputer(false).connect();
    const asked = vi.spyOn(navigator.locks, "request");
    const written = vi.spyOn(Storage.prototype, "setItem");
    const byB = { locks: 0, writes: 0 };
    const inB = async (act: () => void | Promise<void>): Promise<void> => {
      asked.mockClear();
      written.mockClear();
      await act();
      await vi.advanceTimersByTimeAsync(400);
      byB.locks += asked.mock.calls.filter(
        ([name]) => name === "traycer-account-retirement",
      ).length;
      byB.writes += written.mock.calls.length;
    };
    const text = "one two three";
    for (let length = 1; length <= text.length; length += 1) {
      await a.type(text.slice(0, length));
      const document = computerDocument(
        a.row()?.draftId ?? "",
        length,
        text.slice(0, length),
        Date.now(),
      );
      // The computer's word comes before the browser shows the save, and after.
      if (length % 2 === 1) await inB(() => tell(document));
      await inB(b.listen);
      await acknowledge(a, length);
      await inB(b.listen);
      if (length % 2 === 0) await inB(() => tell(document));
    }
    expect(b.text()).toBe(words(text));
    await inB(() => pass(QUIET_MS).then(() => undefined));

    // `pass` asks once itself, for the test.
    expect(byB).toEqual({ locks: 1, writes: 0 });
  });

  it("keeps the computer's text it has not saved yet, and saves it once the box is quiet", async () => {
    const pass = stoppedTime();
    const a = await openTab(true);
    const b = await openTab(true);
    await a.type("one");
    await acknowledge(a, 1);
    await b.hear();
    await frame(b, 2, "one from the phone");
    const other = await openTab(true);
    await fromPhone(other, a.row()?.draftId ?? "", 2, "one from the phone");
    expect(stored(b)).toBe(words("one"));

    a.store.getState().setSnapshot(OTHER, typed("other"), null);
    await saved();
    await b.hear();
    await pass(4_000);
    expect(b.text()).toBe(words("one from the phone"));
    expect(stored(b)).toBe(words("one"));

    await pass(QUIET_MS);
    expect(stored(b)).toBe(words("one from the phone"));
    const reloaded = await openTab(true);
    expect(reloaded.text()).toBe(words("one from the phone"));
  });

  it("saves what is typed on top of the computer's text it has not saved yet", async () => {
    const a = await openTab(true);
    const b = await openTab(true);
    await a.type("one");
    await acknowledge(a, 1);
    await b.hear();
    await frame(b, 2, "one from the phone");

    await b.hear();
    await b.type("one from the phone and here");
    await a.hear();

    expect([a.text(), stored(a)]).toEqual([
      words("one from the phone and here"),
      words("one from the phone and here"),
    ]);
  });

  it("saves nothing once the box is quiet when the typing page saved the computer's version itself", async () => {
    const pass = stoppedTime();
    const a = await openTab(true);
    const b = await openTab(true);
    await a.type("one");
    const draftId = a.row()?.draftId ?? "";
    // B has not heard of the box, and hears nothing from the browser until the end.
    await install(b, computerDocument(draftId, 1, "one", Date.now()));
    await acknowledge(a, 1);
    const asked = vi.spyOn(navigator.locks, "request");
    const written = vi.spyOn(Storage.prototype, "setItem");

    await vi.advanceTimersByTimeAsync(QUIET_MS);

    expect(asked).not.toHaveBeenCalled();
    expect(written).not.toHaveBeenCalled();
    await pass(0);
    expect(b.row()).toMatchObject({ draftId, hostRevision: 1 });
    expect(b.text()).toBe(words("one"));
  });

  it("ends with the newest save it heard of when its own next edit put off the read that waited", async () => {
    const a = await openTab(true);
    const b = await openTab(true);
    await a.type("one");
    await b.hear();
    const [[rowKey]] = savedRows();
    const rows: string[] = [];
    for (const text of ["one two", "one two three"]) {
      await a.type(text);
      rows.push(window.localStorage.getItem(rowKey) ?? "");
    }
    const hearRow = (index: number): void => {
      window.localStorage.setItem(rowKey, rows[index]);
      b.listen();
    };
    const release = locks.holdGrants();
    b.store.getState().setSnapshot(OTHER, typed("first"), null);
    hearRow(0);
    // Deliver the next change just before the waiting read, after the first edit reached storage.
    let delivered = false;
    locks.onGrant((name) => {
      if (delivered || name !== "traycer-account-retirement") return;
      if (
        !savedRows().some(
          ([key, row]) => key !== rowKey && row.includes('"first"'),
        )
      )
        return;
      delivered = true;
      b.store.getState().setSnapshot(OTHER, typed("second"), null);
      hearRow(1);
    });
    const current = Promise.withResolvers<void>();
    onTestFinished(
      b.store.subscribe(() => {
        if (delivered && b.text() === words("one two three")) current.resolve();
      }),
    );
    release();
    await current.promise;
    await saved();

    expect(b.text()).toBe(words("one two three"));
    expect(b.store.getState().drafts[OTHER_KEY]?.content).toEqual(
      typed("second"),
    );
  });

  it("asks once for the save lock while its own edit waits, however much another page types", async () => {
    const a = await openTab(true);
    const b = await openTab(true);
    await a.type("one");
    await b.hear();
    const release = locks.holdGrants();
    b.store.getState().setSnapshot(ADDRESS, typed("from b"), null);
    const asked = vi.spyOn(navigator.locks, "request");
    const [[rowKey, row]] = savedRows();
    for (let time = 1; time <= 50; time += 1) {
      window.localStorage.setItem(rowKey, row.replace("one", `one ${time}`));
      b.listen();
    }
    const asks = asked.mock.calls.filter(
      ([name]) => name === "traycer-account-retirement",
    );
    release();
    await saved();

    expect(asks).toHaveLength(1);
  });

  it("sends a message that came back to the box as this page's own", async () => {
    const pass = stoppedTime();
    const a = await openTab(true);
    const { sent } = await startComputer(false).connect();
    a.mod.restorePhoneComposerDraft(ADDRESS, "returned", typed("again"), []);
    await saved();
    await pass(1_000);

    expect(sent).toEqual([words("again")]);
  });

  it("saves the name of the chat a text was pasted in", async () => {
    const a = await openTab(true);
    await a.type("one");
    changeTitle(a);
    await saved();

    const reloaded = await openTab(true);

    expect(reloaded.row()).toMatchObject({
      chatTitle: "Chat",
      epicTitle: "Task",
    });
  });

  it.each([
    {
      does: "adds text that only begins the box's",
      box: typed("yes, do the other one"),
      added: typed("yes"),
      expected: paragraphs("yes, do the other one", "yes"),
    },
    {
      does: "adds text whose file the box does not have",
      box: typed("one"),
      added: withFile("one"),
      expected: {
        type: "doc",
        content: [...(typed("one").content ?? []), ...withFile("one").content],
      },
    },
    {
      does: "adds nothing after an earlier try did",
      box: paragraphs("box", "later"),
      added: typed("later"),
      expected: paragraphs("box", "later"),
    },
    {
      does: "adds nothing after an earlier try filled an empty box that grew",
      box: paragraphs("later", "and more"),
      added: typed("later"),
      expected: paragraphs("later", "and more"),
    },
  ])("$does", async ({ box, added, expected }) => {
    const a = await openTab(true);
    a.store.getState().setSnapshot(ADDRESS, box, null);
    await saved();

    expect(a.mod.addUnsentText(ADDRESS, added, [])).toBe(true);
    await saved();

    expect([a.text(), stored(a)]).toEqual([
      JSON.stringify(expected),
      JSON.stringify(expected),
    ]);
  });

  it("reads nothing for another tab's save off the website", async () => {
    const a = await openTab(false);
    const b = await openTab(false);
    const reads = vi.spyOn(b.store.persist, "rehydrate");

    await a.type("one");
    await b.hear();

    expect(reads).not.toHaveBeenCalled();
  });
});

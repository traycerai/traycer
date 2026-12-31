/**
 * The website's start-page drafts in two browser tabs: the store loaded twice
 * over one `localStorage`, with the `storage` events delivered by hand.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
import { landingDraftKey } from "@/lib/persist/keys";
import { phoneDraftLifetimeKey } from "@/lib/persist/phone-draft-lifetime";
import { isLandingDraftRetirementKey } from "@/lib/drafts/landing-draft-retirement";
import { readLandingRetirementAt } from "@/lib/persist/legacy-landing-draft-retirements";
import { SETTINGS } from "@/lib/bots-in-tasks/__tests__/first-send-test-support";
import { landingDraftRowKey } from "@/stores/home/landing-draft-rows";

const USER = "two-tabs-user";
const NAME = landingDraftKey(USER);
const HASH = "ab".repeat(32);

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

const listedDocument: Extract<DraftDocument, { kind: "landing" }> = {
  draftId: "one",
  kind: "landing",
  target: { epicId: null, chatId: null, blockId: null },
  revision: 0,
  lastTouchedAt: 2,
  workspace: null,
  supersedes: null,
  ownerHostId: "host-1",
  origin: "replica",
  adoption: { state: "adopted", hostId: "host-1" },
  publication: {
    status: "current",
    lastPublishedAt: 1,
    publishedRevision: 1,
    halted: null,
  },
  portable: {
    content: doc(""),
    selection: null,
    runSettings: null,
    composerMode: "chat",
    blobHashes: [],
    closed: false,
  },
};

interface Tab {
  readonly number: number;
  readonly store: typeof import("@/stores/home/landing-draft-store");
  readonly registry: typeof import("@/stores/home/draft-runtime-registry");
  readonly images: typeof import("@/lib/composer/stored-image-hashes");
  readonly edits: typeof import("@/lib/drafts/draft-local-edits");
  readonly auth: typeof import("@/stores/auth/auth-store");
  readonly emit: (event: Event) => void;
}

/** A write one tab made, which the others have not heard of yet. */
const events: {
  readonly key: string;
  readonly newValue: string | null;
  readonly from: number;
}[] = [];
/** Runs once, before the next write of tab 1. */
let beforeWrite: (() => void) | null = null;
let writer = 0;
let clock = 1_000;

async function openTab(number: number): Promise<Tab> {
  vi.resetModules();
  const listeners: {
    readonly type: string;
    readonly listener: EventListenerOrEventListenerObject;
  }[] = [];
  const spy = vi
    .spyOn(window, "addEventListener")
    .mockImplementation((type: string, listener) => {
      listeners.push({ type, listener });
    });
  const { setWebApp } = await import("@/lib/mobile-app");
  setWebApp(true);
  const auth = await import("@/stores/auth/auth-store");
  const store = await import("@/stores/home/landing-draft-store");
  const registry = await import("@/stores/home/draft-runtime-registry");
  const images = await import("@/lib/composer/stored-image-hashes");
  const edits = await import("@/lib/drafts/draft-local-edits");
  auth.useAuthStore.setState({
    status: "signed-in",
    profile: { userId: USER, userName: USER, email: "u@example.test" },
    contextMetadata: { userId: USER, username: USER },
  });
  spy.mockRestore();
  return {
    number,
    store,
    registry,
    images,
    edits,
    auth,
    emit: (event) => {
      for (const { type, listener } of listeners) {
        if (type === event.type && typeof listener === "function")
          listener(event);
      }
    },
  };
}

function act<T>(tab: Tab, run: () => T): T {
  writer = tab.number;
  return run();
}

/** Delivers every write to the other tabs until nobody writes any more. */
async function deliver(tabs: readonly Tab[]): Promise<void> {
  for (let delivered = 0; events.length > 0; delivered += 1) {
    if (delivered > 50) throw new Error("the tabs answer each other for ever");
    const event = events.shift();
    if (event === undefined) return;
    for (const tab of tabs) {
      if (tab.number === event.from) continue;
      act(tab, () =>
        tab.emit(
          new StorageEvent("storage", {
            key: event.key,
            newValue: event.newValue,
          }),
        ),
      );
    }
    await Promise.resolve();
  }
}

const drafts = (tab: Tab) => tab.store.useLandingDraftStore.getState();

function draftOf(tab: Tab, id: string) {
  return drafts(tab).drafts.find((draft) => draft.id === id);
}

const textOf = (tab: Tab, id: string): string =>
  JSON.stringify(draftOf(tab, id)?.content ?? null);

const storedText = (id: string): string =>
  window.localStorage.getItem(landingDraftRowKey(NAME, id, false)) ?? "";

function type(tab: Tab, id: string, text: string): void {
  clock += 10;
  act(tab, () => drafts(tab).setDraftContent(id, doc(text), null));
}

function create(tab: Tab, id: string, text: string): void {
  act(tab, () => drafts(tab).createDraftWithId(id, null));
  type(tab, id, text);
}

/** Two tabs that both hold draft "one". */
async function twoTabs(): Promise<readonly [Tab, Tab]> {
  const a = await openTab(1);
  const b = await openTab(2);
  create(a, "one", "first");
  await deliver([a, b]);
  return [a, b];
}

beforeEach(() => {
  writer = 0;
  clock = 1_000;
  window.localStorage.clear();
  events.length = 0;
  beforeWrite = null;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  // The real methods, one for each storage the spies below stand in front of.
  const storages = [window.localStorage, window.sessionStorage].map(
    (storage) => ({
      storage,
      write: Storage.prototype.setItem.bind(storage),
      remove: Storage.prototype.removeItem.bind(storage),
    }),
  );
  const real = (storage: Storage) => {
    const found = storages.find((entry) => entry.storage === storage);
    if (found === undefined) throw new Error("an unknown storage");
    return found;
  };
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key,
    value,
  ) {
    if (writer === 1 && beforeWrite !== null) {
      const run = beforeWrite;
      beforeWrite = null;
      run();
    }
    const before = this.getItem(key);
    real(this).write(key, value);
    if (before !== value && this === window.localStorage)
      events.push({ key, newValue: value, from: writer });
  });
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (
    this: Storage,
    key,
  ) {
    const before = this.getItem(key);
    real(this).remove(key);
    if (before !== null && this === window.localStorage)
      events.push({ key, newValue: null, from: writer });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.localStorage.clear();
  vi.resetModules();
});

describe("start-page drafts in two browser tabs", () => {
  it("prunes only old confirmed deletion marks when listing saved drafts", async () => {
    const a = await openTab(1);
    const old = clock - 30 * 24 * 60 * 60 * 1_000 - 1;
    const receipts = new Map<string, string>();
    for (const id of ["old", "recent", "pending", "unconfirmed"]) {
      create(a, id, id);
      act(a, () => drafts(a).deleteDraft(id));
      const key = Object.keys(window.localStorage).find(
        (key) => isLandingDraftRetirementKey(key) && key.endsWith(`:${id}`),
      );
      if (key === undefined) throw new Error("missing retirement receipt");
      receipts.set(id, key);
      const receipt = readLandingRetirementAt(key);
      if (receipt === undefined)
        throw new Error("unreadable retirement receipt");
      if (id === "unconfirmed") window.localStorage.removeItem(key);
      else
        window.localStorage.setItem(
          key,
          JSON.stringify({
            ...receipt,
            pendingDelete: id === "pending",
            confirmedAt: id === "recent" ? clock : old,
          }),
        );
    }

    const reloaded = await openTab(2);

    expect(drafts(reloaded).drafts).toEqual([]);
    expect(storedText("old")).toBe("");
    for (const id of ["recent", "pending", "unconfirmed"])
      expect(storedText(id)).toBe("null");
    expect(
      window.localStorage.getItem(receipts.get("old") ?? ""),
    ).not.toBeNull();
  });

  /**
   * Tab B's save of "newer in b" as a write that is still to land: tab A has
   * read the row without it.
   */
  async function saveInFlight() {
    const [a, b] = await twoTabs();
    const row = landingDraftRowKey(NAME, "one", false);
    const older = storedText("one");
    type(b, "one", "newer in b");
    const newer = storedText("one");
    window.localStorage.setItem(row, older);
    events.length = 0;
    const land = (text: string): void => {
      const before = writer;
      writer = 2;
      window.localStorage.setItem(row, text);
      writer = before;
    };
    return { a, b, older, newer, land };
  }

  const textsIn = (tab: Tab): string[] =>
    drafts(tab).drafts.map((draft) => JSON.stringify(draft.content));

  it.each(["between its read and the end of the row", "just after it"])(
    "keeps a save of the other tab that lands %s when a tab discards the draft",
    async (when) => {
      const { a, b, newer, land } = await saveInFlight();
      if (when !== "just after it") beforeWrite = () => land(newer);

      act(a, () => drafts(a).deleteDraft("one"));
      if (when === "just after it") land(newer);
      await deliver([a, b]);

      expect(textsIn(a)).toEqual([JSON.stringify(doc("newer in b"))]);
      expect(textsIn(b)).toEqual([JSON.stringify(doc("newer in b"))]);
    },
  );

  it("adds nothing for a late save of text the discarding tab knew", async () => {
    const { a, b, older, land } = await saveInFlight();

    act(a, () => drafts(a).deleteDraft("one"));
    land(older);
    await deliver([a, b]);

    expect(textsIn(a)).toEqual([]);
  });

  it("tells a tab that a draft it shows was ended by the other one", async () => {
    const [a, b] = await twoTabs();
    create(b, "two", "from b");
    await deliver([a, b]);
    const heard = vi.fn(() => draftOf(b, "two") === undefined);
    b.store.subscribeDraftEndedElsewhere(heard);

    act(a, () => drafts(a).deleteDraft("two"));
    await deliver([a, b]);

    // By the time it hears, the draft has left the tab.
    expect(heard).toHaveReturnedWith(true);
  });

  it("does not end the text the other tab typed when a tab closes its empty view", async () => {
    const a = await openTab(1);
    const b = await openTab(2);
    act(a, () => drafts(a).createDraftWithId("one", null));
    await deliver([a, b]);
    type(b, "one", "typed in b");

    // A has not heard of the text yet.
    act(a, () => drafts(a).closeDraft("one"));

    expect(storedText("one")).toContain("typed in b");
    await deliver([a, b]);
    expect(textOf(b, "one")).toContain("typed in b");
    expect(draftOf(b, "one")?.closed).toBe(false);
    expect(textOf(a, "one")).toContain("typed in b");
    expect(draftOf(a, "one")?.closedOnThisDevice).toBe(true);
  });

  it("keeps the text a tab never saw when it discards its older view", async () => {
    const [a, b] = await twoTabs();
    type(b, "one", "newer in b");

    act(a, () => drafts(a).deleteDraft("one"));
    await deliver([a, b]);

    for (const tab of [a, b]) {
      expect(draftOf(tab, "one")).toBeUndefined();
      const kept = drafts(tab).drafts;
      expect(kept).toHaveLength(1);
      expect(JSON.stringify(kept[0]?.content)).toContain("newer in b");
    }
    expect(storedText("one")).toBe("null");
  });

  it("keeps a draft made in one tab when the other edits another one", async () => {
    const a = await openTab(1);
    const b = await openTab(2);
    create(b, "two", "from b");
    create(a, "one", "from a");
    type(b, "two", "from b again");

    expect(storedText("one")).toContain("from a");
    expect(storedText("two")).toContain("from b again");

    await deliver([a, b]);
    expect(textOf(a, "two")).toContain("from b again");
    expect(textOf(b, "one")).toContain("from a");
  });

  it("opens a draft only in the tab that opened it", async () => {
    const [a, b] = await twoTabs();
    create(b, "two", "from b");
    await deliver([a, b]);

    expect(a.store.readLandingDraftView().openDraftIds).toEqual(["one"]);
    expect(b.store.readLandingDraftView().openDraftIds).toEqual(["two"]);
  });

  it("shows the other tab's edit in the open editor, then writes only its own next edit", async () => {
    const [a, b] = await twoTabs();
    create(b, "two", "from b");
    await deliver([a, b]);
    const editor = act(b, () => b.registry.draftRuntimeRegistry.attach("one"));

    type(a, "one", "from a again");
    await deliver([a, b]);
    expect(JSON.stringify(editor?.store.getState().content)).toContain(
      "from a again",
    );

    type(b, "two", "b again");
    expect(events.map(({ key }) => key)).toEqual([
      landingDraftRowKey(NAME, "two", false),
    ]);
  });

  it("writes nothing for a moved caret or a repeated event", async () => {
    const [a, b] = await twoTabs();

    act(a, () => drafts(a).setDraftSelection("one", { from: 1, to: 1 }));
    act(b, () =>
      b.emit(
        new StorageEvent("storage", {
          key: landingDraftRowKey(NAME, "one", false),
        }),
      ),
    );

    expect(events).toEqual([]);
  });

  it("ends with one text when both tabs save the same draft at the same moment", async () => {
    const [a, b] = await twoTabs();
    clock += 10;
    act(a, () => drafts(a).setDraftContent("one", doc("same A"), null));
    act(b, () => drafts(b).setDraftContent("one", doc("same B"), null));

    await deliver([a, b]);

    expect(textOf(a, "one")).toBe(textOf(b, "one"));
    expect(storedText("one")).toContain(
      textOf(a, "one").includes("same A") ? "same A" : "same B",
    );
    expect(events).toEqual([]);
  });

  it("has the later tab write once more when storage ends with the older text", async () => {
    const [a, b] = await twoTabs();
    type(b, "one", "older");
    const older = storedText("one");
    type(a, "one", "later");
    // Both saved from the same read, and the older write landed last.
    act(b, () =>
      window.localStorage.setItem(
        landingDraftRowKey(NAME, "one", false),
        older,
      ),
    );

    await deliver([a, b]);

    expect(storedText("one")).toContain("later");
    expect(textOf(a, "one")).toContain("later");
    expect(textOf(b, "one")).toContain("later");
    expect(events).toEqual([]);
  });

  it("does not put old text back when a setting is changed on it", async () => {
    const [a, b] = await twoTabs();
    type(a, "one", "newer");

    clock += 10;
    act(b, () => drafts(b).setDraftAccountFollowsDefault("one", false));
    expect(storedText("one")).toContain("newer");

    await deliver([a, b]);
    expect(textOf(b, "one")).toContain("newer");
    expect(textOf(a, "one")).toContain("newer");
  });

  it("brings a setting changed in one tab to the other", async () => {
    const [a, b] = await twoTabs();

    clock += 10;
    act(a, () => drafts(a).setDraftAccountFollowsDefault("one", false));
    await deliver([a, b]);

    expect(draftOf(b, "one")?.accountFollowsDefault).toBe(false);
  });

  it("does not let an acknowledgement on its way cover the other tab's edit", async () => {
    const [a, b] = await twoTabs();
    const before = draftOf(b, "one")?.generation ?? 0;
    type(a, "one", "from a again");
    await deliver([a, b]);

    act(b, () =>
      b.store.landingDraftRememberSynced("one", 1, before, {
        ownerHostId: "host-1",
        numberedBy: undefined,
      }),
    );

    const draft = draftOf(b, "one");
    expect(draft?.generation).toBeGreaterThan(draft?.syncedGeneration ?? 0);
  });

  it("keeps typing that is not saved yet when the other tab's row arrives", async () => {
    const [a, b] = await twoTabs();
    const editor = act(b, () => b.registry.draftRuntimeRegistry.attach("one"));
    type(a, "one", "from a");
    clock += 10;
    editor?.setSnapshot(doc("typed in b"), null);

    await deliver([a, b]);

    expect(textOf(b, "one")).toContain("typed in b");
    expect(textOf(a, "one")).toContain("typed in b");
    expect(storedText("one")).toContain("typed in b");
  });

  it("takes a row in only after a send being prepared ends", async () => {
    const [a, b] = await twoTabs();
    const editor = act(b, () => b.registry.draftRuntimeRegistry.attach("one"));
    const attempt = act(
      b,
      () =>
        editor?.startSubmission(
          {
            refKey: "",
            activeItemId: null,
            focusedRefKey: null,
            layoutRevision: "",
          },
          null,
        ) ?? null,
    );
    if (attempt === null) throw new Error("expected a send to start");

    type(a, "one", "while sending");
    await deliver([a, b]);
    expect(textOf(b, "one")).toContain("first");

    act(b, () => b.registry.draftRuntimeRegistry.complete(attempt));
    await Promise.resolve();
    expect(textOf(b, "one")).toContain("while sending");
    expect(events).toEqual([]);
  });

  it("is not brought back by a late save of the other tab", async () => {
    const [a, b] = await twoTabs();
    act(a, () => drafts(a).deleteDraft("one"));

    type(b, "one", "late save");
    await deliver([a, b]);

    expect(draftOf(a, "one")).toBeUndefined();
    expect(draftOf(b, "one")).toBeUndefined();
    expect(storedText("one")).toBe("null");
  });

  it("keeps unsaved typing under a new id when the other tab deletes the draft", async () => {
    const [a, b] = await twoTabs();
    const editor = act(b, () => b.registry.draftRuntimeRegistry.attach("one"));
    clock += 10;
    editor?.setSnapshot(doc("not saved yet"), null);

    act(a, () => drafts(a).deleteDraft("one"));
    await deliver([a, b]);

    const kept = drafts(b).drafts;
    expect(kept).toHaveLength(1);
    expect(kept[0]?.id).not.toBe("one");
    expect(JSON.stringify(kept[0]?.content)).toContain("not saved yet");
    expect(storedText("one")).toBe("null");
    expect(textOf(a, kept[0]?.id ?? "")).toContain("not saved yet");
  });

  it("does not open in the other tab a draft closed and opened again in one", async () => {
    const [a, b] = await twoTabs();

    clock += 10;
    act(a, () => drafts(a).closeDraft("one"));
    await deliver([a, b]);
    clock += 10;
    act(a, () => drafts(a).openDraft("one"));
    await deliver([a, b]);

    expect(draftOf(b, "one")?.closed).toBe(false);
    expect(b.store.readLandingDraftView().openDraftIds).toEqual([]);
  });

  it("keeps a marked draft out of the shared rows until the marker goes", async () => {
    const a = await openTab(1);
    create(a, "one", "first");
    const shared = landingDraftRowKey(NAME, "one", false);
    const deviceOnly = landingDraftRowKey(NAME, "one", true);

    clock += 10;
    act(a, () =>
      drafts(a).setDraftIntro("one", {
        kind: "task",
        environment: {
          id: "personal",
          bucket: "personal",
          ownerId: null,
          hostId: null,
        },
        badgeColor: null,
        openedAt: 1,
        accountId: USER,
        hostId: null,
      }),
    );
    type(a, "one", "marked");
    expect(window.localStorage.getItem(shared)).toBeNull();
    expect(window.localStorage.getItem(deviceOnly)).toContain("marked");

    clock += 10;
    act(a, () => drafts(a).setDraftIntro("one", null));
    expect(window.localStorage.getItem(shared)).toContain("marked");
    expect(window.localStorage.getItem(deviceOnly)).toBeNull();
  });

  it("takes in what it missed when the browser shows the page again", async () => {
    const [a, b] = await twoTabs();
    type(a, "one", "while b was away");
    events.length = 0;

    act(b, () =>
      b.emit(new PageTransitionEvent("pageshow", { persisted: true })),
    );

    expect(textOf(b, "one")).toContain("while b was away");
  });

  it("counts a picture that only a row not taken in yet names", async () => {
    const a = await openTab(1);
    const b = await openTab(2);
    act(a, () => drafts(a).createDraftWithId("one", null));
    act(a, () =>
      drafts(a).setDraftContent(
        "one",
        {
          type: "doc",
          content: [
            {
              type: "imageAttachment",
              attrs: {
                id: "img-1",
                hash: HASH,
                fileName: "shot.png",
                mimeType: "image/png",
                size: 1,
              },
            },
          ],
        },
        null,
      ),
    );

    const inUse = new Set<string>();
    b.images.addStoredImageHashes(inUse);

    expect(draftOf(b, "one")).toBeUndefined();
    expect(inUse).toContain(HASH);
  });

  it("keeps the other tab's text when a file upload ends here", async () => {
    const [a, b] = await twoTabs();
    const file = (uploadState: string | null): JsonContent => ({
      type: "fileAttachment",
      attrs: {
        id: "file-1",
        hash: HASH,
        fileName: "notes.pdf",
        mimeType: "application/pdf",
        size: 1,
        uploadState,
      },
    });
    clock += 10;
    act(a, () =>
      drafts(a).setDraftContent(
        "one",
        { type: "doc", content: [file("pending")] },
        null,
      ),
    );
    const editor = act(a, () => a.registry.draftRuntimeRegistry.attach("one"));
    await deliver([a, b]);

    clock += 10;
    act(b, () =>
      drafts(b).setDraftContent(
        "one",
        {
          type: "doc",
          content: [...(doc("typed in b").content ?? []), file("pending")],
        },
        null,
      ),
    );
    await deliver([a, b]);
    const shown = editor?.store.getState().content;
    expect(JSON.stringify(shown)).toContain("typed in b");

    // The upload ends: the editor rewrites the node in the text it now shows.
    clock += 10;
    act(a, () => {
      editor?.setSnapshot(
        {
          type: "doc",
          content: (shown?.content ?? []).map((node) =>
            node.type === "fileAttachment" ? file(null) : node,
          ),
        },
        null,
      );
      editor?.flush();
    });
    await deliver([a, b]);

    for (const text of [
      textOf(a, "one"),
      textOf(b, "one"),
      storedText("one"),
    ]) {
      expect(text).toContain("typed in b");
      expect(text).not.toContain("pending");
    }
  });

  it("keeps each tab's Ultracode choice, and drops it when the agent changes", async () => {
    const [a, b] = await twoTabs();
    clock += 10;
    act(a, () =>
      drafts(a).setDraftSettings("one", { ...SETTINGS, ultracode: true }),
    );
    await deliver([a, b]);

    type(b, "one", "from b");
    await deliver([a, b]);
    expect(textOf(a, "one")).toContain("from b");
    expect(draftOf(a, "one")?.settings?.ultracode).toBe(true);
    expect(storedText("one")).not.toContain("ultracode");

    clock += 10;
    act(b, () =>
      drafts(b).setDraftSettings("one", { ...SETTINGS, harnessId: "codex" }),
    );
    await deliver([a, b]);
    expect(draftOf(a, "one")?.settings).toMatchObject({
      harnessId: "codex",
      ultracode: false,
    });
  });

  it.each([
    ["keeps it and puts the row back", true],
    ["drops it", false],
  ])(
    "when the other tab's computer no longer lists a draft, a tab that has it open or not %s",
    async (_what, open) => {
      const [a, b] = await twoTabs();
      act(a, () =>
        a.store.useLandingDraftStore.setState((state) => ({
          drafts: state.drafts.map((draft) => ({
            ...draft,
            adoption: { state: "adopted", hostId: "host-1" },
            syncedGeneration: draft.generation,
          })),
        })),
      );
      await deliver([a, b]);
      if (!open) act(a, () => a.store.restoreLandingDraftView(null));

      act(b, () => drafts(b).dropLocalMirror("one"));
      await deliver([a, b]);

      expect(draftOf(a, "one") !== undefined).toBe(open);
      expect(storedText("one") !== "").toBe(open);
    },
  );

  it("lets later typing here win over a row time from a clock that is ahead", async () => {
    const [a, b] = await twoTabs();
    act(a, () =>
      a.store.useLandingDraftStore.setState((state) => ({
        drafts: state.drafts.map((draft) => ({
          ...draft,
          content: doc("from a fast clock"),
          lastTouchedAt: clock + 300_000,
        })),
      })),
    );

    type(b, "one", "typed later");
    await deliver([a, b]);

    expect(textOf(a, "one")).toContain("typed later");
    expect(storedText("one")).toContain("typed later");
  });

  it.each([
    ["sends it once", false, 1],
    ["sends nothing once it was acknowledged", true, 0],
  ])(
    "after 5 seconds a tab that took an unsent edit in %s",
    async (_what, acknowledged, sends) => {
      const [a, b] = await twoTabs();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const sent = vi.fn<(draftId: string) => void>();
      b.edits.setDraftLocalEditListener(sent);
      type(a, "one", "unsent");
      await deliver([a, b]);
      expect(sent).not.toHaveBeenCalled();

      if (acknowledged) {
        const generation = draftOf(b, "one")?.generation ?? 0;
        act(b, () =>
          b.store.landingDraftRememberSynced("one", 1, generation, {
            ownerHostId: "host-1",
            numberedBy: undefined,
          }),
        );
      }
      vi.advanceTimersByTime(5_000);

      expect(sent).toHaveBeenCalledTimes(sends);
    },
  );

  it("keeps text that a full storage refused when the other tab's older row arrives", async () => {
    const [a, b] = await twoTabs();
    type(b, "one", "older, from b");
    const full = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("quota", "QuotaExceededError");
      });
    type(a, "one", "newer, only here");
    full.mockRestore();
    expect(storedText("one")).toContain("older, from b");

    await deliver([a, b]);

    expect(textOf(a, "one")).toContain("newer, only here");
  });

  it("saves text later that a full storage refused to take back from an older row", async () => {
    const [a, b] = await twoTabs();
    const key = landingDraftRowKey(NAME, "one", false);
    const older = storedText("one");
    create(a, "two", "another draft");
    type(a, "one", "newer, from a");
    await deliver([a, b]);
    window.localStorage.setItem(key, older);
    events.length = 0;
    const full = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("quota", "QuotaExceededError");
      });
    act(a, () => a.emit(new StorageEvent("storage", { key, newValue: older })));
    full.mockRestore();
    expect(storedText("one")).toBe(older);

    type(a, "two", "a change");

    expect(storedText("one")).toContain("newer, from a");
  });

  it("restores which drafts are open without saving, so a full storage cannot fail it", async () => {
    const [a] = await twoTabs();
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("quota", "QuotaExceededError");
      });
    type(a, "one", "refused");
    write.mockClear();

    act(a, () => a.store.restoreLandingDraftView({ openDraftIds: [] }));

    expect(write).not.toHaveBeenCalled();

    expect(a.store.readLandingDraftView().openDraftIds).toEqual([]);
  });

  it("opens the same draft again when the account is gone for a moment", async () => {
    const [a] = await twoTabs();
    const view = a.store.readLandingDraftView();

    act(a, () =>
      a.auth.useAuthStore.setState({
        status: "signed-out",
        profile: null,
        contextMetadata: null,
      }),
    );
    expect(drafts(a).drafts).toEqual([]);
    act(a, () =>
      a.auth.useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: USER, username: USER },
      }),
    );

    expect(a.store.readLandingDraftView()).toEqual(view);
  });

  it("does not flush queued text through another tab's clear before hearing its events", async () => {
    const [a, b] = await twoTabs();
    const editor = act(b, () => b.registry.draftRuntimeRegistry.attach("one"));
    if (editor === null) throw new Error("expected the draft editor");
    editor.setSnapshot(doc("queued before clear"), null);

    act(a, () => {
      window.localStorage.setItem(phoneDraftLifetimeKey, "clearing:next");
      window.localStorage.removeItem(landingDraftRowKey(NAME, "one", false));
      window.localStorage.setItem(phoneDraftLifetimeKey, "next");
    });
    act(b, () => b.registry.draftRuntimeRegistry.flush("one"));
    await deliver([a, b]);

    const reloaded = await openTab(3);
    expect(drafts(reloaded).drafts).toEqual([]);
    expect(storedText("one")).toBe("");
  });

  const applies = (tab: Tab, text: string, revision: number) =>
    act(tab, () =>
      tab.store.applyLandingHostDocument(
        {
          ...listedDocument,
          revision,
          origin: revision === 0 ? "replica" : "own",
          portable: { ...listedDocument.portable, content: doc(text) },
        },
        doc(text),
      ),
    );

  /** The computer has draft "one", and then the cloud's older `text` covers it. */
  function coverWith(tab: Tab, text: string): void {
    act(tab, () =>
      tab.store.landingDraftRememberSynced(
        "one",
        3,
        draftOf(tab, "one")?.generation ?? 0,
        { ownerHostId: "host-1", numberedBy: undefined },
      ),
    );
    applies(tab, "first and 26 letters", 3);
    applies(tab, text, 0);
  }

  /** Both tabs show the cloud's older text over a draft that was theirs. */
  async function coveredInBoth() {
    const [a, b] = await twoTabs();
    coverWith(a, "first");
    await deliver([a, b]);
    const edits = (tab: Tab): void => {
      act(tab, () => {
        drafts(tab).forkDraft("one", "two");
        drafts(tab).endForkedDraft("one");
      });
      type(tab, "two", "first word");
    };
    return { a, b, applies, edits };
  }

  it("leaves a draft the cloud's older text covered when the other tab edits that text", async () => {
    const { a, b, applies, edits } = await coveredInBoth();

    edits(b);
    await deliver([a, b]);
    applies(a, "first", 0);
    await deliver([a, b]);

    for (const tab of [a, b])
      expect(drafts(tab).drafts).toMatchObject([
        { id: "two", content: doc("first word"), supersedes: null },
      ]);
    applies(a, "first and 26 letters", 3);
    await deliver([a, b]);
    for (const tab of [a, b])
      expect(textOf(tab, "one")).toContain("26 letters");
  });

  it.each([
    { how: "deletes it", leaves: false },
    { how: "types over the cloud's text in it", leaves: true },
  ])(
    "moves a tab to its next draft, and its address with it, when the other tab $how",
    async ({ leaves }) => {
      const a = await openTab(1);
      const b = await openTab(2);
      const { tabCommandCoordinator } =
        await import("@/stores/tabs/tab-command-coordinator");
      const { useTabsStore } = await import("@/stores/tabs/store");
      tabCommandCoordinator.resetReconciliationForTesting();
      tabCommandCoordinator.installSourceReconciliation();
      create(b, "older", "older text");
      create(b, "one", "first and 26 letters");
      await deliver([a, b]);
      const shown = () => useTabsStore.getState().activeItemId;
      act(b, () =>
        tabCommandCoordinator.activateTab({
          kind: "draft",
          draftId: "one",
          settings: null,
          create: false,
        }),
      );
      expect(shown()).toBe("tab:draft:one");
      const heard = vi.fn(shown);
      b.store.subscribeDraftEndedElsewhere(heard);

      if (leaves) {
        coverWith(a, "first");
        await deliver([a, b]);
        act(a, () => {
          drafts(a).forkDraft("one", "two");
          drafts(a).endForkedDraft("one");
        });
      } else act(a, () => drafts(a).deleteDraft("one"));
      await deliver([a, b]);

      expect(shown()).toBe("tab:draft:older");
      // By the time it hears, the strip has moved: the address goes there.
      expect(heard).toHaveLastReturnedWith("tab:draft:older");
      expect(textOf(b, "older")).toBe(JSON.stringify(doc("older text")));
    },
  );

  it("never saves a key typed over the cloud's text under the draft's own id", async () => {
    const { a, b, applies } = await coveredInBoth();
    const editor = act(a, () => a.registry.draftRuntimeRegistry.attach("one"));
    if (editor === null) throw new Error("expected the draft editor");

    editor.setSnapshot(doc("first w"), null);
    act(a, () => {
      drafts(a).forkDraft("one", "two");
      drafts(a).endForkedDraft("one");
      // The old editor sends one more key before it is gone.
      editor.setSnapshot(doc("first wo"), null);
      editor.flush();
    });

    expect(
      events
        .filter(({ key }) => key === landingDraftRowKey(NAME, "one", false))
        .map(({ newValue }) => newValue),
    ).toEqual([null]);
    await deliver([a, b]);
    for (const tab of [a, b])
      expect(drafts(tab).drafts.map(({ id }) => id)).toEqual(["two"]);

    applies(b, "first and 26 letters", 3);
    await deliver([a, b]);
    act(a, () => {
      editor.setSnapshot(doc("first wor"), null);
      editor.flush();
    });
    await deliver([a, b]);
    for (const tab of [a, b])
      expect(draftOf(tab, "one")).toMatchObject({
        origin: "own",
        content: doc("first and 26 letters"),
      });
  });

  it("keeps the computer's text when a tab that has not heard of it types over the old one", async () => {
    const { a, b, applies } = await coveredInBoth();
    const editor = act(b, () => b.registry.draftRuntimeRegistry.attach("one"));
    if (editor === null) throw new Error("expected the draft editor");
    applies(a, "first and 26 letters", 4);

    editor.setSnapshot(doc("first w"), null);
    act(b, () => {
      drafts(b).forkDraft("one", "two");
      drafts(b).endForkedDraft("one");
    });

    expect(draftOf(b, "two")).toMatchObject({
      content: doc("first w"),
      supersedes: null,
    });
    expect(draftOf(b, "one")).toMatchObject({
      origin: "own",
      closedOnThisDevice: true,
    });
    await deliver([a, b]);
    for (const tab of [a, b])
      expect(textOf(tab, "one")).toContain("26 letters");
    expect(storedText("one")).toContain("26 letters");
  });

  it("keeps the computer's text when a tab that has not heard of it deletes or sends the old one", async () => {
    const { a, b, applies } = await coveredInBoth();
    applies(a, "first and 26 letters", 4);

    act(b, () => drafts(b).deleteDraft("one"));
    await deliver([a, b]);

    for (const tab of [a, b])
      expect(textOf(tab, "one")).toContain("26 letters");
  });

  it("empties its drafts and puts no row back when another tab clears local data", async () => {
    const [a, b] = await twoTabs();

    act(a, () => {
      window.localStorage.setItem(phoneDraftLifetimeKey, "clearing:next");
      window.localStorage.removeItem(landingDraftRowKey(NAME, "one", false));
    });
    await deliver([a, b]);

    expect(drafts(b).drafts).toEqual([]);
    expect(storedText("one")).toBe("");
  });
});

describe("a start-page store whose files load with the account already known", () => {
  it.each([
    { shell: "the website, which says so only after that", website: true },
    { shell: "a shell that is not the website", website: false },
  ])("saves a new draft in $shell", async ({ website }) => {
    vi.resetModules();
    const { setWebApp } = await import("@/lib/mobile-app");
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: USER, userName: USER, email: "u@example.test" },
      contextMetadata: { userId: USER, username: USER },
    });
    const { useLandingDraftStore } =
      await import("@/stores/home/landing-draft-store");
    if (website) setWebApp(true);

    useLandingDraftStore.getState().createDraftWithId("one", null);
    useLandingDraftStore.getState().setDraftContent("one", doc("typed"), null);

    // The website saves one row per draft; every other shell keeps one record.
    const record = window.localStorage.getItem(NAME) ?? "";
    expect(storedText("one").includes("typed")).toBe(website);
    expect(record.includes("typed")).toBe(!website);
  });
});

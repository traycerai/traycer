/**
 * The website's start-page drafts in two browser tabs: the store loaded twice
 * over one `localStorage`, with the `storage` events delivered by hand.
 */
import { afterEach, beforeEach, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
import { landingDraftKey } from "@/lib/persist/keys";
import { landingDraftRowKey } from "@/stores/home/landing-draft-rows";

export const USER = "two-tabs-user";
export const NAME = landingDraftKey(USER);
export const HASH = "ab".repeat(32);

export function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

export const listedDocument: Extract<DraftDocument, { kind: "landing" }> = {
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

export interface Tab {
  readonly number: number;
  readonly store: typeof import("@/stores/home/landing-draft-store");
  readonly registry: typeof import("@/stores/home/draft-runtime-registry");
  readonly images: typeof import("@/lib/composer/stored-image-hashes");
  readonly edits: typeof import("@/lib/drafts/draft-local-edits");
  readonly auth: typeof import("@/stores/auth/auth-store");
  readonly emit: (event: Event) => void;
}

/** A write one tab made, which the others have not heard of yet. */
export const events: {
  readonly key: string;
  readonly newValue: string | null;
  readonly from: number;
}[] = [];
export const storage: {
  /** Runs once, before the next write of tab 1. */
  beforeWrite: (() => void) | null;
  writer: number;
  clock: number;
} = { beforeWrite: null, writer: 0, clock: 1_000 };

export async function openTab(number: number): Promise<Tab> {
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

export function act<T>(tab: Tab, run: () => T): T {
  storage.writer = tab.number;
  return run();
}

/** Delivers every write to the other tabs until nobody writes any more. */
export async function deliver(tabs: readonly Tab[]): Promise<void> {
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

export const drafts = (tab: Tab) => tab.store.useLandingDraftStore.getState();

export function draftOf(tab: Tab, id: string) {
  return drafts(tab).drafts.find((draft) => draft.id === id);
}

export const textOf = (tab: Tab, id: string): string =>
  JSON.stringify(draftOf(tab, id)?.content ?? null);

export const storedText = (id: string): string =>
  window.localStorage.getItem(landingDraftRowKey(NAME, id, false)) ?? "";

export function type(tab: Tab, id: string, text: string): void {
  storage.clock += 10;
  act(tab, () => drafts(tab).setDraftContent(id, doc(text), null));
}

export function create(tab: Tab, id: string, text: string): void {
  act(tab, () => drafts(tab).createDraftWithId(id, null));
  type(tab, id, text);
}

/** Two tabs that both hold draft "one". */
export async function twoTabs(): Promise<readonly [Tab, Tab]> {
  const a = await openTab(1);
  const b = await openTab(2);
  create(a, "one", "first");
  await deliver([a, b]);
  return [a, b];
}

beforeEach(() => {
  storage.writer = 0;
  storage.clock = 1_000;
  window.localStorage.clear();
  events.length = 0;
  storage.beforeWrite = null;
  vi.spyOn(Date, "now").mockImplementation(() => storage.clock);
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
    if (storage.writer === 1 && storage.beforeWrite !== null) {
      const run = storage.beforeWrite;
      storage.beforeWrite = null;
      run();
    }
    const before = this.getItem(key);
    real(this).write(key, value);
    if (before !== value && this === window.localStorage)
      events.push({ key, newValue: value, from: storage.writer });
  });
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (
    this: Storage,
    key,
  ) {
    const before = this.getItem(key);
    real(this).remove(key);
    if (before !== null && this === window.localStorage)
      events.push({ key, newValue: null, from: storage.writer });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.localStorage.clear();
  vi.resetModules();
});

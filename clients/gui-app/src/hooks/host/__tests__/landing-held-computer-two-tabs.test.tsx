/**
 * The website's start-page draft open in two browser tabs: each holds the
 * computer of its own window. The stores and the placement hook are loaded
 * twice over one `localStorage`, with the `storage` events delivered by hand.
 */
import {
  act,
  cleanup,
  renderHook,
  type RenderHookResult,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ComposerPlacement } from "@/hooks/host/use-composer-placement";
import { typed } from "@/lib/drafts/__tests__/draft-listing-test-support";
import { landingDraftKey } from "@/lib/persist/keys";
import { landingDraftRowKey } from "@/stores/home/landing-draft-rows";

vi.mock("@/lib/browser-tab-identity", () => ({
  browserTabId: () => "tab-test",
  generateBrowserTabId: () => "page-test",
  subscribeBrowserTabId: () => () => {},
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: [] }),
}));
vi.mock("@/lib/composer/new-bot-account-facts", async (importOriginal) =>
  (
    await import("@/hooks/host/__tests__/new-task-host-seams")
  ).newAccountFactsModule(await importOriginal()),
);
vi.mock("@/hooks/host/use-new-bot-host", async () =>
  (
    await import("@/hooks/host/__tests__/new-task-host-seams")
  ).newBotHostModule(),
);

const USER = "user-me";
const DRAFT = "draft-1";
const SERVING = "host-serving";
const PICKED = "host-picked";
const ROW = landingDraftRowKey(landingDraftKey(USER), DRAFT, false);

/** The writes of the draft's row, by tab, that the other has not heard of. */
const events: { readonly newValue: string | null; readonly from: number }[] =
  [];
let writer = 0;
let writes = 0;
let clock = 1_000;

async function openTab(number: number): Promise<Tab> {
  vi.resetModules();
  const listeners: EventListenerOrEventListenerObject[] = [];
  const listen = vi
    .spyOn(window, "addEventListener")
    .mockImplementation((type: string, listener) => {
      if (type === "storage") listeners.push(listener);
    });
  const { setWebApp } = await import("@/lib/mobile-app");
  setWebApp(true);
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  const store = await import("@/stores/home/landing-draft-store");
  const { useComposerPlacement } =
    await import("@/hooks/host/use-composer-placement");
  const picks = await import("@/stores/host/surface-host-selection-store");
  const seams = await import("@/hooks/host/__tests__/new-task-host-seams");
  const fixture =
    await import("@/lib/composer/__tests__/new-task-host-fixture");
  const { mountTestSelectionAuthority } =
    await import("@/lib/host/test-support/selection-authority-fixture");
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: USER, userName: USER, email: "me@example.test" },
    contextMetadata: { userId: USER, username: USER },
  });
  listen.mockRestore();
  mountTestSelectionAuthority({
    hosts: [SERVING, PICKED].map((hostId) => ({
      hostId,
      kind: "remote",
      teamOwned: false,
      route: "relay",
    })),
    accountId: USER,
    readyComputers: [SERVING, PICKED],
  }).publishRegistry([SERVING, PICKED]);
  seams.accountFactsOverride.current = fixture.accountFacts({
    hosts: [
      fixture.computerOption(SERVING, "me", false),
      fixture.computerOption(PICKED, "me", false),
    ],
    servingHostId: SERVING,
    unleased: [],
  });
  return {
    number,
    store,
    held: () =>
      store.useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === DRAFT)?.heldComputerId,
    pick: (hostId: string) =>
      picks.useSurfaceHostSelectionStore
        .getState()
        .setSelection(picks.composerSurfaceKey("tab-test"), hostId),
    show: () => renderHook(() => useComposerPlacement(null, DRAFT)),
    hear: (event: StorageEvent) => {
      for (const listener of listeners)
        if (typeof listener === "function") listener(event);
    },
  };
}

interface Tab {
  readonly number: number;
  readonly store: typeof import("@/stores/home/landing-draft-store");
  readonly held: () => string | undefined;
  readonly pick: (hostId: string) => void;
  readonly show: () => RenderHookResult<ComposerPlacement, unknown>;
  readonly hear: (event: StorageEvent) => void;
}

const drafts = (tab: Tab) => tab.store.useLandingDraftStore.getState();

function inTab<T>(tab: Tab, run: () => T): T {
  writer = tab.number;
  const results: T[] = [];
  act(() => {
    results.push(run());
  });

  return results[0];
}

/** Ten simulated seconds, in which each write reaches the other tab in 20 ms. */
function tenSeconds(tabs: readonly Tab[]): void {
  for (let passed = 0; passed < 10_000 && events.length > 0; passed += 20) {
    clock += 20;
    const event = events.shift();
    for (const tab of tabs)
      if (event !== undefined && tab.number !== event.from)
        inTab(tab, () =>
          tab.hear(
            new StorageEvent("storage", { key: ROW, newValue: event.newValue }),
          ),
        );
  }
}

beforeEach(() => {
  window.localStorage.clear();
  events.length = 0;
  writes = 0;
  clock = 1_000;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  const write = Storage.prototype.setItem.bind(window.localStorage);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
    const changed = window.localStorage.getItem(key) !== value;
    write(key, value);
    if (key !== ROW || !changed) return;
    writes += 1;
    events.push({ newValue: value, from: writer });
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  vi.resetModules();
});

it("holds a computer in the tab that follows, beside a tab with a pick, and both fall silent", async () => {
  const a = await openTab(1);
  const b = await openTab(2);
  const tabs = [a, b];
  inTab(a, () => {
    drafts(a).createDraftWithId(DRAFT, null);
    drafts(a).setDraftContent(DRAFT, typed("hello"), null);
    a.pick(PICKED);
  });
  tenSeconds(tabs);
  writes = 0;

  const picked = inTab(a, a.show);
  const following = inTab(b, b.show);
  tenSeconds(tabs);

  expect(writes).toBeLessThan(5);
  expect(events).toEqual([]);
  expect(b.held()).toBe(SERVING);
  expect(a.held()).toBeUndefined();
  expect(following.result.current.target.resolvedHostId).toBe(SERVING);
  expect(picked.result.current.target.resolvedHostId).toBe(PICKED);

  // What one tab types reaches the other, whose own computer stays.
  inTab(a, () => drafts(a).setDraftContent(DRAFT, typed("hello you"), null));
  tenSeconds(tabs);
  expect(JSON.stringify(drafts(b).drafts)).toContain("hello you");
  expect(b.held()).toBe(SERVING);
  expect(a.held()).toBeUndefined();
});

it("keeps a tab's computer over its reload, and gives it to no other tab", async () => {
  const a = await openTab(1);
  inTab(a, () => {
    drafts(a).createDraftWithId(DRAFT, null);
    drafts(a).setDraftContent(DRAFT, typed("hello"), null);
    drafts(a).setHeldComputer(DRAFT, PICKED);
  });
  const view = JSON.stringify(a.store.readLandingDraftView());

  const reloaded = await openTab(2);
  expect(reloaded.held()).toBeUndefined();
  inTab(reloaded, () =>
    reloaded.store.restoreLandingDraftView(JSON.parse(view)),
  );

  expect(reloaded.held()).toBe(PICKED);
  expect(
    inTab(reloaded, reloaded.show).result.current.target.resolvedHostId,
  ).toBe(PICKED);
});

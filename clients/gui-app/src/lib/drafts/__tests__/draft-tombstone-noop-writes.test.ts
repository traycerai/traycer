import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as idbKeyval from "idb-keyval";
import { signallingDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import {
  acquireDraftMirrorSession,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  configureTabRecoveryHistory,
  flushTabRecoveryHistory,
  recordClosedHeaderTab,
  resetTabRecoveryHistory,
  useTabRecoveryHistory,
} from "@/lib/tab-recovery/history";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  browserLandingDraftKey,
  installBrowserDraftOwner,
} from "@/stores/home/__tests__/browser-draft-storage.fixture";
import {
  installComposerWebLocks,
  removeComposerWebLocks,
  type ComposerWebLocks,
} from "@/stores/composer/__tests__/composer-web-locks-fixture";

vi.mock("idb-keyval", async (importOriginal) => {
  const actual = await importOriginal<typeof import("idb-keyval")>();
  return { ...actual, set: vi.fn(actual.set) };
});

const HOST_ID = "host-tombstones";
const ACCOUNT_ID = "tombstone-account";
const COMPOSER_KEY = "traycer-composer:v1";
let locks: ComposerWebLocks;
const TOMBSTONE_COUNT = 200;

function writesTo(
  setItem: { readonly mock: { readonly calls: ReadonlyArray<unknown[]> } },
  key: string,
): number {
  return setItem.mock.calls.filter((call) => call[0] === key).length;
}

beforeEach(async () => {
  locks = installComposerWebLocks();
  window.localStorage.clear();
  await useComposerDraftStore.persist.rehydrate();
  await resetTabRecoveryHistory();
  installFreshIndexedDb();
  Reflect.set(globalThis, "runnerHost", {
    windows: { windowId: "tombstone-window" },
  });
  await configureTabRecoveryHistory(null);
  await configureTabRecoveryHistory(ACCOUNT_ID);
  installBrowserDraftOwner(ACCOUNT_ID);
  useTabRecoveryHistory.setState({ entries: [], ready: true });
});

afterEach(() => {
  removeComposerWebLocks();
  resetDraftMirrorCoordinatorForTests();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  resetLandingDraftRetirementsForTests();
  vi.restoreAllMocks();
});

describe("drafts listing tombstones for ids no store holds", () => {
  it("rewrites no persisted store and no recovery history", async () => {
    // The one id something does hold, so the history is non-empty and the
    // guard is what decides, not an empty-history shortcut.
    recordClosedHeaderTab({
      kind: "draft",
      draftId: "held-draft",
      hostId: null,
      index: 0,
    });
    await flushTabRecoveryHistory();

    const subscribed = Promise.withResolvers<void>();
    // Listed tombstones are applied synchronously before the stream opens, so
    // the subscribe call is the bootstrap's own marker that they are done.
    const tombstones = Array.from({ length: TOMBSTONE_COUNT }, (_, index) => ({
      draftId: `gone-${String(index)}`,
      revision: index + 1,
    }));

    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const idbSet = vi.mocked(idbKeyval.set);
    idbSet.mockClear();

    acquireDraftMirrorSession({
      hostId: HOST_ID,
      client: withDraftTestRequestMethods({
        request: (method: string) =>
          method === "drafts.list"
            ? Promise.resolve({
                drafts: [],
                tombstones,
                snapshotSeq: 1,
                scopeId: null,
              })
            : Promise.reject(new Error(`unexpected ${method}`)),
      }) as never,
      streamClient: signallingDraftStreamClient(() => {
        subscribed.resolve();
      }),
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });
    await subscribed.promise;
    await flushTabRecoveryHistory();

    await locks.idle();
    expect(writesTo(setItem, COMPOSER_KEY)).toBe(0);
    expect(writesTo(setItem, browserLandingDraftKey())).toBe(0);
    expect(idbSet).not.toHaveBeenCalled();
  });
});

describe("completeSubmittedDraftDelete", () => {
  it("removes a pending submitted delete and persists the store", async () => {
    useComposerDraftStore.setState({
      pendingSubmittedDraftDeletes: {
        "sent-draft": { hostId: HOST_ID, retract: false },
      },
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    useComposerDraftStore.getState().completeSubmittedDraftDelete("sent-draft");

    expect(
      useComposerDraftStore.getState().pendingSubmittedDraftDeletes,
    ).toEqual({});
    await locks.idle();
    expect(writesTo(setItem, COMPOSER_KEY)).toBeGreaterThan(0);
  });
});

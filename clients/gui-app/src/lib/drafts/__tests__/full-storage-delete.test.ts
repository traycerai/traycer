/**
 * Deleting drafts and clearing the local data with a full Local Storage. The
 * notice asks for the clear, so that works without room for one character. What
 * cannot be deleted then says so, and stays.
 */
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import * as coordinator from "@/lib/drafts/draft-mirror-coordinator";
import {
  deleteComposerDraftRow,
  deleteLandingDraftRow,
  type DraftRowDeleteOutcome,
} from "@/lib/drafts/draft-inventory-actions";
import { checkedLandingHost } from "@/lib/drafts/__tests__/checked-landing-host";
import {
  composerDocument,
  typed,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import {
  CHECKED_DRAFT_MANIFEST,
  computerDrafts,
  mirrorComputer,
  putNewChatDraft,
} from "@/lib/drafts/__tests__/listing-draft-host";
import { setWebApp } from "@/lib/mobile-app";
import { withAccountStorageLock } from "@/lib/persist/account-storage-lock";
import { readLeavingDrafts } from "@/lib/persist/draft-owner";
import { landingDraftKey } from "@/lib/persist/keys";
import { phoneDraftLifetimeKey } from "@/lib/persist/phone-draft-lifetime";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import { clearAllPersistedStores } from "@/lib/persist/wipe";
import {
  readComposerDraftSnapshot,
  readStoredComposerDraftContent,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  drafts,
  FILLER,
  fillStorage,
  notice,
  reset,
  signIn,
  stored,
  type,
  USER,
} from "@/stores/home/__tests__/full-storage.fixture";
import { landingDraftRowKey } from "@/stores/home/landing-draft-rows";

const HOST = "delete-computer";
const CHAT = { epicId: "epic-1", chatId: "chat-1" };
const OTHER = { epicId: "epic-1", chatId: "chat-2" };
const LONG = "words ".repeat(2_000);

let locks: FakeWebLocks;
beforeEach(() => {
  locks = installFakeWebLocks();
  installFreshIndexedDb();
  setWebApp(true);
  reset();
  signIn(USER);
});

afterEach(() => {
  reset();
  locks.restore();
  setWebApp(false);
});

function pageMayGo(): boolean {
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  return !leaving.defaultPrevented;
}

const everyTurnDone = () => withAccountStorageLock(() => undefined);

/** All that Local Storage holds, but for what other sites' code put there. */
function used(): number {
  return Object.keys(window.localStorage).reduce(
    (sum, key) => sum + (window.localStorage.getItem(key)?.length ?? 0),
    0,
  );
}

async function computerWithDrafts(text: string) {
  const computer = {
    ...computerDrafts(HOST, USER),
    storeId: checkedLandingHost(HOST),
  };
  recordNegotiatedHostManifest(HOST, {
    ...CHECKED_DRAFT_MANIFEST,
    "drafts.deleteChecked": { major: 1, minor: 1 },
  });
  const document = composerDocument("chat-1", 1, CHAT);
  if (document.kind !== "chat-composer") throw new Error("not a chat draft");
  computer.rows.set("chat-1", {
    ...document,
    ownerHostId: HOST,
    adoption: { state: "adopted", hostId: HOST },
    portable: { ...document.portable, content: typed(text) },
  });
  putNewChatDraft(computer, {
    draftId: "new-1",
    epicId: "epic-1",
    content: typed(LONG),
    revision: 1,
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { listed } = mirrorComputer(coordinator, computer);
  await listed;
  // The list's chat drafts are saved once their boxes are quiet.
  await vi.advanceTimersByTimeAsync(6_000);
  vi.useRealTimers();
  useComposerDraftStore.getState().setSnapshot(OTHER, typed("other"), null);
  await everyTurnDone();
  return computer;
}

function deleteChat() {
  const { hostRevision } = readComposerDraftSnapshot(CHAT);
  return deleteComposerDraftRow(
    {
      ...CHAT,
      draftId: "chat-1",
      ownerHostId: HOST,
      foreign: false,
      deleteWitness: coordinator.listedDeleteWitness(
        HOST,
        "chat-1",
        hostRevision,
      ),
    },
    null,
  );
}

it("deletes a start-page draft and has room again", () => {
  drafts().createDraftWithId("one", null);
  type("one", LONG);
  fillStorage();
  const before = used();

  const [draft] = drafts().drafts;
  expect(deleteLandingDraftRow(draft, null, null).deleted).toBe(true);

  expect(stored("one")).not.toContain("words");
  expect(used()).toBeLessThan(before - LONG.length / 2);
});

/** Leaves `free` characters of room. */
function fillTo(free: number): void {
  fillStorage();
  const filler = window.localStorage.getItem(FILLER) ?? "";
  window.localStorage.setItem(FILLER, filler.slice(free));
}

const WAITS = Symbol("waits");
const settled = async (
  outcome: DraftRowDeleteOutcome | Promise<DraftRowDeleteOutcome>,
) => {
  await everyTurnDone();
  await everyTurnDone();
  return Promise.race([outcome, Promise.resolve(WAITS)]);
};

it.each([0, 1_000])(
  "says that a chat's draft was not deleted with %s characters free, and keeps it",
  async (free) => {
    const computer = await computerWithDrafts("fix the login bug");
    fillTo(free);

    expect(await settled(deleteChat())).toEqual({ deleted: false });

    expect(readComposerDraftSnapshot(CHAT).content).toEqual(
      typed("fix the login bug"),
    );
    expect(readStoredComposerDraftContent(CHAT)).toEqual(
      typed("fix the login bug"),
    );
    expect(computer.rows.has("chat-1")).toBe(true);

    window.localStorage.removeItem(FILLER);
    expect(await settled(deleteChat())).toMatchObject({ deleted: true });
    expect(JSON.stringify(readStoredComposerDraftContent(CHAT))).not.toContain(
      "login",
    );
  },
);

it("does not wait for another chat's words that do not fit", async () => {
  await computerWithDrafts(LONG);
  fillStorage();
  useComposerDraftStore
    .getState()
    .setSnapshot(OTHER, typed(LONG.repeat(3)), null);
  await everyTurnDone();
  expect(notice()).toBeDefined();

  expect(await settled(deleteChat())).toEqual({ deleted: false });

  expect(readStoredComposerDraftContent(CHAT)).toEqual(typed(LONG));
  expect(readComposerDraftSnapshot(OTHER).content).toEqual(
    typed(LONG.repeat(3)),
  );
});

it("does not count a computer's New agent draft that does not fit as the person's words", async () => {
  fillStorage();
  await computerWithDrafts(LONG);
  expect(
    useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
  ).toMatchObject({ draftId: "new-1" });

  signIn(null);

  expect(JSON.stringify(readLeavingDrafts().boxes)).not.toContain("words");
});

it.each([
  ["", false],
  [" that never had a clear before", true],
])(
  "clears the local data of a browser%s, and asks nothing",
  async (_name, first) => {
    await computerWithDrafts(LONG);
    drafts().createDraftWithId("one", null);
    type("one", LONG);
    if (first) window.localStorage.removeItem(phoneDraftLifetimeKey);
    fillStorage();
    type("one", `${LONG} and more`);
    useComposerDraftStore.getState().setSnapshot(OTHER, typed(LONG), null);
    await everyTurnDone();
    expect(pageMayGo()).toBe(false);

    await clearAllPersistedStores({ hostClear: null });

    expect(pageMayGo()).toBe(true);
    expect(notice()).toBeUndefined();
    expect(
      window.localStorage.getItem(
        landingDraftRowKey(landingDraftKey(USER), "one", false),
      ),
    ).toBeNull();
    expect(JSON.stringify({ ...window.localStorage })).not.toContain(
      "words words",
    );
  },
);

it("clears when other code of the site takes all the room", async () => {
  window.localStorage.clear();
  fillStorage();
  await expect(
    clearAllPersistedStores({ hostClear: null }),
  ).resolves.toBeUndefined();
});

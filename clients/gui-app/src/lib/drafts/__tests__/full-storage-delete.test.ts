/**
 * What the notice of a full storage asks a person to do has to work then: each
 * way to delete drafts, with a Local Storage that has no room for a character.
 */
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import * as coordinator from "@/lib/drafts/draft-mirror-coordinator";
import {
  deleteComposerDraftRow,
  deleteLandingDraftRow,
  deleteNewChatDraftRow,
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
import { PressLegs, type WritePress } from "@/hooks/use-write-press";
import { setWebApp } from "@/lib/mobile-app";
import { withAccountStorageLock } from "@/lib/persist/account-storage-lock";
import { landingDraftKey } from "@/lib/persist/keys";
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

const press = (): WritePress => ({
  signIn: null,
  notice: { shows: () => false, hold: () => undefined },
  legs: new PressLegs(),
});

const everyTurnDone = () => withAccountStorageLock(() => undefined);

/** All that Local Storage holds, but for what other sites' code put there. */
function used(): number {
  return Object.keys(window.localStorage).reduce(
    (sum, key) => sum + (window.localStorage.getItem(key)?.length ?? 0),
    0,
  );
}

async function computerWithDrafts() {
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
    portable: { ...document.portable, content: typed(LONG) },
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

it("deletes a chat's draft, has room again, and Undo brings it back", async () => {
  await computerWithDrafts();
  fillStorage();
  const before = used();

  const outcome = await deleteChat();
  expect(outcome.deleted).toBe(true);

  expect(JSON.stringify(readStoredComposerDraftContent(CHAT))).not.toContain(
    "words",
  );
  expect(used()).toBeLessThan(before - LONG.length / 2);

  window.localStorage.removeItem(FILLER);
  if (!outcome.deleted || outcome.undo === null) throw new Error("no undo");
  expect(await outcome.undo(press())).toBe(true);
  await everyTurnDone();
  expect(readStoredComposerDraftContent(CHAT)).toEqual(typed(LONG));
});

it("deletes a draft of the New agent box and has room again", async () => {
  await computerWithDrafts();
  fillStorage();
  const before = used();

  const outcome = deleteNewChatDraftRow(
    { epicId: "epic-1", draftId: "new-1", ownerHostId: HOST },
    null,
    press(),
  );
  await everyTurnDone();

  expect(outcome.deleted).toBe(true);
  expect(
    useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
  ).toBeUndefined();
  expect(used()).toBeLessThan(before - LONG.length / 2);
  expect(notice()).toBeUndefined();
});

it("saves another chat's refused words with the room a delete made", async () => {
  await computerWithDrafts();
  fillStorage();
  useComposerDraftStore
    .getState()
    .setSnapshot(OTHER, typed("other words that did not fit"), null);
  await everyTurnDone();
  expect(notice()).toBeDefined();

  expect((await deleteChat()).deleted).toBe(true);
  await everyTurnDone();

  expect(readStoredComposerDraftContent(OTHER)).toEqual(
    typed("other words that did not fit"),
  );
  expect(notice()).toBeUndefined();
});

it("clears the local data", async () => {
  await computerWithDrafts();
  drafts().createDraftWithId("one", null);
  type("one", LONG);
  fillStorage();

  await clearAllPersistedStores({ hostClear: null });

  expect(
    window.localStorage.getItem(
      landingDraftRowKey(landingDraftKey(USER), "one", false),
    ),
  ).toBeNull();
  expect(JSON.stringify(window.localStorage)).not.toContain("words words");
});

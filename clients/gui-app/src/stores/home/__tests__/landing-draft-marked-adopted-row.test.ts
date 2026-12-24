import { afterEach, beforeEach, expect, it } from "vitest";
import { landingDraftKey } from "@/lib/persist";
import { useAuthStore } from "@/stores/auth/auth-store";
import { landingDocument } from "@/lib/drafts/__tests__/draft-listing-test-support";
import {
  setDraftLocalDeleteListener,
  setDraftLocalEditListener,
  setDraftLocalFlushListener,
} from "@/lib/drafts/draft-local-edits";
import { resetDraftMirrorCoordinatorForTests } from "@/lib/drafts/draft-mirror-coordinator";
import {
  landingDraftIsRetired,
  resetLandingDraftRetirementsForTests,
} from "@/lib/drafts/landing-draft-retirement";
import { setMobileApp } from "@/lib/mobile-app";
import { EMPTY_LANDING_DRAFT_CONTENT } from "@/stores/home/landing-draft-content";
import type { LandingDraftIntro } from "@/stores/home/landing-draft-intro";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  applyLandingHostDelete,
  applyLandingHostDocument,
  applyLandingHostDocuments,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

const ID = "legacy-marked-adopted";
const TEST_OWNER = "marked-adopted-test-owner";
const LANDING_DRAFT_PERSIST_KEY = landingDraftKey(TEST_OWNER);
const MARKER: LandingDraftIntro = {
  kind: "task",
  badgeColor: null,
  openedAt: 1,
  accountId: null,
  hostId: null,
};

const deletes: string[] = [];

function resetStores(): void {
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  window.localStorage.clear();
  resetLandingDraftRetirementsForTests();
  resetDraftMirrorCoordinatorForTests();
  draftRuntimeRegistry.resetForTesting();
}

beforeEach(() => {
  resetStores();
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: TEST_OWNER, userName: TEST_OWNER, email: "" },
    contextMetadata: { userId: TEST_OWNER, username: TEST_OWNER },
  });
  deletes.length = 0;
  setMobileApp(true);
  setDraftLocalEditListener(() => undefined);
  setDraftLocalFlushListener(() => undefined);
  setDraftLocalDeleteListener((id) => deletes.push(id));
});

afterEach(() => {
  setMobileApp(false);
  setDraftLocalEditListener(null);
  setDraftLocalFlushListener(null);
  setDraftLocalDeleteListener(null);
  resetStores();
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
});

/** A reload: the store starts empty and reads what was saved, device-only rows too. */
async function rehydrate(): Promise<void> {
  const keys = [
    LANDING_DRAFT_PERSIST_KEY,
    `${LANDING_DRAFT_PERSIST_KEY}:device-only`,
  ];
  const saved = keys.map(
    (key) => [key, window.localStorage.getItem(key)] as const,
  );
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  for (const [key, value] of saved) {
    if (value !== null) window.localStorage.setItem(key, value);
  }
  await useLandingDraftStore.persist.rehydrate();
}

/** An adopted empty resume row, then marked. */
function seedMarkedAdoptedRow(): void {
  const empty = landingDocument(ID, 3, "");
  expect(
    applyLandingHostDocuments([
      {
        ...empty,
        portable: { ...empty.portable, content: EMPTY_LANDING_DRAFT_CONTENT },
      },
    ]),
  ).toEqual([{ taken: true }]);
  useLandingDraftStore.getState().setResumeDraft(ID);
  useLandingDraftStore.getState().setDraftIntro(ID, MARKER);
}

it("a row both marked and synced, reloaded, takes a newer remote edit and keeps it through Close without a delete", async () => {
  seedMarkedAdoptedRow();
  const before = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === ID);
  expect(before?.adoption.state).toBe("adopted");
  expect(before?.intro).toBeDefined();

  await rehydrate();
  const reloaded = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === ID);
  expect(reloaded?.adoption.state).toBe("adopted");
  expect(reloaded?.intro).toBeDefined();

  // Another device's newer revision, with text.
  const remote = landingDocument(ID, 4, "typed on the laptop");
  expect(applyLandingHostDocument(remote, remote.portable.content)).toBe(true);
  const withText = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === ID);
  expect(withText?.content).toEqual(remote.portable.content);
  expect(withText?.intro).toEqual(MARKER);

  useLandingDraftStore.getState().closeDraft(ID);

  const closed = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === ID);
  expect(closed?.closed).toBe(true);
  expect(closed?.content).toEqual(remote.portable.content);
  expect(deletes).toEqual([]);
  expect(landingDraftIsRetired(ID)).toBe(false);
});

it.each(["still held", "deleted first"] as const)(
  "a host document that supersedes a marked draft, its ancestor %s, gives its successor the same marker",
  (ancestor) => {
    seedMarkedAdoptedRow();
    if (ancestor === "deleted first") {
      applyLandingHostDelete(ID);
      expect(
        useLandingDraftStore.getState().drafts.map((draft) => draft.id),
      ).not.toContain(ID);
    }
    const successor = {
      ...landingDocument("marked-successor", 4, "typed on the laptop"),
      supersedes: ID,
    };

    expect(
      applyLandingHostDocument(successor, successor.portable.content),
    ).toBe(true);

    const row = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === "marked-successor");
    expect(row?.intro).toEqual(MARKER);
  },
);

it("a fork of a marked draft carries its marker", () => {
  seedMarkedAdoptedRow();

  expect(useLandingDraftStore.getState().forkDraft(ID, "marked-fork")).toBe(
    true,
  );

  const fork = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === "marked-fork");
  expect(fork?.intro).toEqual(MARKER);
});

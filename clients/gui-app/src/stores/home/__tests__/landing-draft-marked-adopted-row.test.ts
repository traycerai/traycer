import { afterEach, beforeEach, expect, it } from "vitest";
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
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  applyLandingHostDocument,
  applyLandingHostDocuments,
  LANDING_DRAFT_PERSIST_KEY,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

const ID = "legacy-marked-adopted";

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

it("a row both marked and synced, reloaded, takes a newer remote edit and keeps it through Close without a delete", async () => {
  // What the earlier code made: an adopted empty resume row, then marked.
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
  useLandingDraftStore.getState().setDraftIntro(ID, {
    kind: "task",
    environment: {
      id: "personal",
      bucket: "personal",
      ownerId: null,
      hostId: null,
    },
    badgeColor: null,
    openedAt: 1,
    accountId: null,
    hostId: null,
  });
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

  useLandingDraftStore.getState().closeDraft(ID);

  const closed = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === ID);
  expect(closed?.closed).toBe(true);
  expect(closed?.content).toEqual(remote.portable.content);
  expect(deletes).toEqual([]);
  expect(landingDraftIsRetired(ID)).toBe(false);
});

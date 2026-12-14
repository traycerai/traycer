/**
 * The window between a New task press and the draft its
 * navigation lands on, on the installed phone app. The navigation is stood in
 * for by a mock that answers the new-draft intent as the coordinator does on
 * the phone (resume the open draft, else mint one) and can be held until the
 * test runs it; the store, runtime registry, delete action and host-document
 * apply are real.
 */
import type { UseNavigateResult } from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { landingDocument } from "@/lib/drafts/__tests__/draft-listing-test-support";
import { PressLegs, type WritePress } from "@/hooks/use-write-press";
import { deleteLandingDraftRow } from "@/lib/drafts/draft-inventory-actions";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { useAuthStore } from "@/stores/auth/auth-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  applyLandingHostDocuments,
  isOpenLandingDraft,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { openIntroDraft, type IntroDraftEnvironment } from "../intro-drafts";

const world = vi.hoisted(() => ({
  queued: false,
  pending: null as (() => void) | null,
}));

vi.mock("@/lib/mobile-app", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isMobileApp: () => true,
}));
vi.mock("@/lib/composer/composer-host-snapshot", () => ({
  readComposerHostIdSnapshot: () => "host-a",
}));
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  navigateToTabIntent: (
    _navigate: unknown,
    intent: { readonly kind: string },
  ) => {
    if (intent.kind !== "new-draft") return;
    const run = (): void => {
      const state = useLandingDraftStore.getState();
      const resumable = state.drafts.find(isOpenLandingDraft);
      if (resumable === undefined) state.createDraft(null);
      else useLandingDraftStore.setState({ activeDraftId: resumable.id });
    };
    if (world.queued) world.pending = run;
    else run();
  },
}));

const navigate: UseNavigateResult<string> = vi.fn();

const PERSONAL: IntroDraftEnvironment = {
  id: "personal",
  bucket: "personal",
  ownerId: null,
  hostId: null,
};
const TEAM: IntroDraftEnvironment = {
  id: "env-acme",
  bucket: "team",
  ownerId: "org-acme",
  hostId: null,
};

const HELLO: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
};

function press(): void {
  openIntroDraft(navigate, { environment: TEAM }, undefined, false);
}

function row(id: string) {
  return useLandingDraftStore.getState().drafts.find((d) => d.id === id);
}

function writePress(): WritePress {
  return {
    signIn: null,
    notice: { shows: () => false, hold: () => undefined },
    legs: new PressLegs(),
  };
}

function personalIntro() {
  return {
    kind: "task" as const,
    environment: PERSONAL,
    badgeColor: null,
    openedAt: 1,
    accountId: "user-1",
    hostId: "host-a",
  };
}

function reset(): void {
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  draftRuntimeRegistry.resetForTesting();
  resetLandingDraftRetirementsForTests();
  window.localStorage.clear();
}

beforeEach(() => {
  vi.useFakeTimers();
  world.queued = false;
  world.pending = null;
  reset();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "U", email: "u@example.com" },
      { userId: "user-1", username: "U" },
      [],
    );
});

afterEach(() => {
  vi.useRealTimers();
  useAuthStore.getState().setSignedOut();
  reset();
});

describe("New task pressed while the resume draft is absent and its navigation waits", () => {
  it("does not mark the synced draft with text restored meanwhile", () => {
    const id = "restored-with-text";
    useLandingDraftStore.setState({ resumeDraftId: id });
    world.queued = true;
    press();

    expect(
      applyLandingHostDocuments([landingDocument(id, 3, "synced words")]),
    ).toEqual([{ taken: true }]);
    const restored = row(id);
    useLandingDraftStore.setState({ resumeDraftId: id });
    const run = world.pending;
    world.pending = null;
    run?.();
    vi.advanceTimersByTime(1_000);

    expect(row(id)?.intro).toBeUndefined();
    expect(row(id)?.content).toEqual(restored?.content);
    expect(JSON.stringify(row(id)?.content)).toContain("synced words");
  });
});

describe("New task that resumed a synced draft with text", () => {
  it("leaves a Personal draft restored by Undo and reopened inside the claim window as Personal", () => {
    // A closed Personal draft, then the synced draft with text on top.
    const store = useLandingDraftStore.getState();
    const personalId = store.createDraft(null);
    store.setDraftContent(personalId, HELLO, null);
    store.setDraftIntro(personalId, personalIntro());
    store.closeDraft(personalId);
    const synced = "synced-with-text";
    applyLandingHostDocuments([landingDocument(synced, 3, "synced words")]);
    useLandingDraftStore.setState({
      resumeDraftId: synced,
      activeDraftId: synced,
    });

    press();
    expect(row(synced)?.intro).toBeUndefined();

    vi.advanceTimersByTime(1_000);
    const listed = row(personalId);
    if (listed === undefined) throw new Error("expected the draft");
    const outcome = deleteLandingDraftRow(listed, null, null);
    if (!outcome.deleted || outcome.undo === null) {
      throw new Error("expected an undoable delete");
    }
    expect(outcome.undo(writePress())).toBe(true);
    const restored = useLandingDraftStore
      .getState()
      .drafts.find((d) => d.intro !== undefined);
    if (restored === undefined) throw new Error("expected a restored draft");
    vi.advanceTimersByTime(1_000);
    useLandingDraftStore.getState().openDraft(restored.id);
    vi.advanceTimersByTime(10_000);

    expect(row(restored.id)?.intro).toMatchObject({
      kind: "task",
      environment: { id: PERSONAL.id },
    });
    expect(row(synced)?.intro).toBeUndefined();
  });
});

describe.each(["edit", "hold"] as const)(
  "a New task under another environment pressed over a Personal task with an unwritten %s",
  (work) => {
    it("keeps its environment, and its content after the flush", () => {
      const store = useLandingDraftStore.getState();
      const id = store.createDraft(null);
      store.setDraftIntro(id, personalIntro());
      const runtime = draftRuntimeRegistry.attach(id);
      if (runtime === null) throw new Error("expected a runtime");
      const release = work === "hold" ? runtime.beginWork() : () => undefined;
      if (work === "edit") runtime.setSnapshot(HELLO, null);

      press();
      vi.advanceTimersByTime(1_000);
      if (work === "hold") runtime.setSnapshot(HELLO, null);
      release();
      draftRuntimeRegistry.flushAll();

      expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
      expect(row(id)?.intro).toMatchObject({
        kind: "task",
        environment: { id: PERSONAL.id },
      });
      expect(row(id)?.content).toEqual(HELLO);
      draftRuntimeRegistry.detach(id);
    });
  },
);

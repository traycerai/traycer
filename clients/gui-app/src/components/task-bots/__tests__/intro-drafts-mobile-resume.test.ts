import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UseNavigateResult } from "@tanstack/react-router";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  isOpenLandingDraft,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { openIntroDraft } from "../intro-drafts";

const world = vi.hoisted(() => ({
  mobileApp: true,
  /** Hold the new-draft navigation until the test runs it. */
  queued: false,
  pending: null as (() => void) | null,
}));

vi.mock("@/lib/mobile-app", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isMobileApp: () => world.mobileApp,
}));
vi.mock("@/lib/composer/composer-host-snapshot", () => ({
  readComposerHostIdSnapshot: () => "host-a",
  readComposerPickSnapshot: () => "host-a",
  readComposerPlacementSnapshot: () => ({ hostId: "host-a", byRule: false }),
}));
// The new-draft intent, as the tab command coordinator answers it: the
// installed mobile app has one stable composer, so it resumes the draft
// already open; anywhere else, or with none open, it makes a new one.
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  navigateToTabIntent: (
    _navigate: unknown,
    intent: { readonly kind: string },
  ) => {
    if (intent.kind !== "new-draft") return;
    const run = (): void => {
      const state = useLandingDraftStore.getState();
      const resumable = world.mobileApp
        ? state.drafts.find(isOpenLandingDraft)
        : undefined;
      if (resumable === undefined) state.createDraft(null);
      else useLandingDraftStore.setState({ activeDraftId: resumable.id });
    };
    if (world.queued) world.pending = run;
    else run();
  },
}));

const navigate: UseNavigateResult<string> = vi.fn();

const TASK_INTRO = {
  kind: "task" as const,
  badgeColor: null,
  openedAt: 1,
  accountId: "user-1",
  hostId: "host-a",
};

const HELLO: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
};

/** A new task, open. */
function openDraft(): string {
  const draftId = useLandingDraftStore.getState().createDraft(null);
  useLandingDraftStore.getState().setDraftIntro(draftId, TASK_INTRO);
  return draftId;
}

function pressNew() {
  openIntroDraft(navigate, undefined);
}

/** Lets the held new-draft navigation through, as its commit does. */
function runQueuedNavigation(): void {
  const run = world.pending;
  world.pending = null;
  if (run !== null) run();
}

function row(draftId: string) {
  return useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId);
}

beforeEach(() => {
  vi.useFakeTimers();
  world.mobileApp = true;
  world.queued = false;
  world.pending = null;
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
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
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useAuthStore.getState().setSignedOut();
});

describe("on the installed phone, New task resumes the one draft", () => {
  it("keeps a task draft and its text when its edit has not been stored yet", () => {
    const draftId = openDraft();
    const runtime = draftRuntimeRegistry.attach(draftId);
    if (runtime === null) throw new Error("expected the draft's runtime");
    runtime.setSnapshot(HELLO, null);

    pressNew();
    vi.advanceTimersByTime(300);

    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    expect(row(draftId)?.intro).toEqual(TASK_INTRO);
    expect(JSON.stringify(row(draftId)?.content)).toContain("Hello");
    draftRuntimeRegistry.detach(draftId);
  });

  it("keeps a task draft while an upload or a dictation holds it, though its document is empty", () => {
    const draftId = openDraft();
    const runtime = draftRuntimeRegistry.attach(draftId);
    if (runtime === null) throw new Error("expected the draft's runtime");
    const release = runtime.beginWork();

    pressNew();
    release();
    vi.advanceTimersByTime(300);

    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    expect(row(draftId)?.intro).toEqual(TASK_INTRO);
    draftRuntimeRegistry.detach(draftId);
  });

  it("does not take a draft made later for the press it refused to apply", () => {
    const draftId = openDraft();
    useLandingDraftStore.getState().setDraftContent(draftId, HELLO, null);
    pressNew();

    vi.advanceTimersByTime(1_000);
    const later = useLandingDraftStore.getState().createDraft(null);
    vi.advanceTimersByTime(1_000);

    expect(row(later)?.intro).toBeUndefined();
    expect(row(draftId)?.intro).toMatchObject({ kind: "task" });
  });
});

describe("on the installed phone, the draft New task resumes is restored while its navigation waits", () => {
  /**
   * A new task that the press does not see: it is not in the
   * drafts when the + runs, and comes back during the queued navigation, as a
   * restore of the one draft does. `held` makes it an empty document with an
   * upload on its way; otherwise it holds text.
   */
  function pressWhileAbsent(work: "text" | "upload"): {
    readonly draftId: string;
    readonly restore: () => void;
  } {
    const draftId = openDraft();
    if (work === "text") {
      useLandingDraftStore.getState().setDraftContent(draftId, HELLO, null);
    } else {
      draftRuntimeRegistry.attach(draftId)?.beginWork();
    }
    const restored = row(draftId);
    if (restored === undefined) throw new Error("expected the draft");
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    world.queued = true;
    pressNew();
    return {
      draftId,
      restore: () => {
        useLandingDraftStore.setState({
          drafts: [restored],
          activeDraftId: draftId,
        });
        runQueuedNavigation();
      },
    };
  }

  it.each(["text", "upload"] as const)(
    "keeps a task draft as it was when it comes back with %s in it",
    (work) => {
      const { draftId, restore } = pressWhileAbsent(work);

      restore();
      vi.advanceTimersByTime(1_000);

      expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
      expect(row(draftId)?.intro).toEqual(TASK_INTRO);
      if (work === "text") {
        expect(JSON.stringify(row(draftId)?.content)).toContain("Hello");
      }
      draftRuntimeRegistry.detach(draftId);
    },
  );

  it("still marks a draft the navigation minted new and empty", () => {
    world.queued = true;
    pressNew();

    runQueuedNavigation();

    const minted = useLandingDraftStore.getState().drafts.at(0);
    expect(minted?.intro).toMatchObject({ kind: "task" });
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UseNavigateResult } from "@tanstack/react-router";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  isOpenLandingDraft,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  openIntroDraft,
  type IntroDraftEnvironment,
  type IntroDraftKind,
} from "../intro-drafts";

const world = vi.hoisted(() => ({ mobileApp: true }));

vi.mock("@/lib/mobile-app", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isMobileApp: () => world.mobileApp,
}));
vi.mock("@/lib/composer/composer-host-snapshot", () => ({
  readComposerHostIdSnapshot: () => "host-a",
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
    const state = useLandingDraftStore.getState();
    const resumable = world.mobileApp
      ? state.drafts.find(isOpenLandingDraft)
      : undefined;
    if (resumable === undefined) state.createDraft(null);
    else useLandingDraftStore.setState({ activeDraftId: resumable.id });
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

const OTHER_KIND = { task: "factory", factory: "task" } as const;

/** A Personal draft of `kind`, open, with its editor attached. */
function openDraft(kind: IntroDraftKind): string {
  const draftId = useLandingDraftStore.getState().createDraft(null);
  useLandingDraftStore.getState().setDraftIntro(draftId, {
    kind,
    environment: PERSONAL,
    badgeColor: null,
    openedAt: 1,
    accountId: "user-1",
    hostId: "host-a",
  });
  return draftId;
}

function pressNew(kind: IntroDraftKind, environment: IntroDraftEnvironment) {
  openIntroDraft(
    navigate,
    { kind, environment, badgeColor: null },
    undefined,
    false,
  );
}

function row(draftId: string) {
  return useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId);
}

beforeEach(() => {
  vi.useFakeTimers();
  world.mobileApp = true;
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

describe("on the installed phone, a + for the other kind resumes the one draft", () => {
  it.each(["task", "factory"] as const)(
    "keeps a %s draft's kind, environment and text when its edit has not been stored yet",
    (kind) => {
      const draftId = openDraft(kind);
      const runtime = draftRuntimeRegistry.attach(draftId);
      if (runtime === null) throw new Error("expected the draft's runtime");
      runtime.setSnapshot(HELLO, null);

      pressNew(OTHER_KIND[kind], TEAM);
      vi.advanceTimersByTime(300);

      expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
      expect(row(draftId)?.intro).toMatchObject({
        kind,
        environment: { id: PERSONAL.id },
      });
      expect(JSON.stringify(row(draftId)?.content)).toContain("Hello");
      draftRuntimeRegistry.detach(draftId);
    },
  );

  it.each(["task", "factory"] as const)(
    "keeps a %s draft's kind and environment while an upload or a dictation holds it, though its document is empty",
    (kind) => {
      const draftId = openDraft(kind);
      const runtime = draftRuntimeRegistry.attach(draftId);
      if (runtime === null) throw new Error("expected the draft's runtime");
      const release = runtime.beginWork();

      pressNew(OTHER_KIND[kind], TEAM);
      release();
      vi.advanceTimersByTime(300);

      expect(row(draftId)?.intro).toMatchObject({
        kind,
        environment: { id: PERSONAL.id },
      });
      draftRuntimeRegistry.detach(draftId);
    },
  );

  it("still switches the kind and environment of a draft nothing has touched", () => {
    const draftId = openDraft("task");
    draftRuntimeRegistry.attach(draftId);

    pressNew("factory", TEAM);

    expect(row(draftId)?.intro).toMatchObject({
      kind: "factory",
      environment: { id: TEAM.id },
    });
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    draftRuntimeRegistry.detach(draftId);
  });

  it("does not take a draft made later for the + it refused to apply", () => {
    const draftId = openDraft("task");
    useLandingDraftStore.getState().setDraftContent(draftId, HELLO, null);
    pressNew("factory", TEAM);

    vi.advanceTimersByTime(1_000);
    const later = useLandingDraftStore.getState().createDraft(null);
    vi.advanceTimersByTime(1_000);

    expect(row(later)?.intro).toBeUndefined();
    expect(row(draftId)?.intro).toMatchObject({ kind: "task" });
  });
});

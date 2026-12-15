import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UseNavigateResult } from "@tanstack/react-router";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  draftTabIntent,
  newMarkedDraftTabIntent,
} from "@/lib/tab-navigation/intents";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  isOpenLandingDraft,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { openIntroDraft, type IntroDraftEnvironment } from "../intro-drafts";

const navigateToTabIntent = vi.hoisted(() => vi.fn());

vi.mock("@/lib/composer/composer-host-snapshot", () => ({
  readComposerHostIdSnapshot: () => "host-a",
}));
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  navigateToTabIntent,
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

const TYPED: JsonContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Typed before" }] },
  ],
};

function pressNewTask(): void {
  openIntroDraft(navigate, { environment: PERSONAL }, undefined, false);
}

beforeEach(() => {
  navigateToTabIntent.mockReset();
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
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useAuthStore.getState().setSignedOut();
});

describe("New task pressed again", () => {
  it("goes back to the same empty intro draft", () => {
    pressNewTask();
    // The navigation the press makes opens the draft, which the list's
    // marker then claims.
    const draftId = useLandingDraftStore.getState().createDraft(null);
    expect(navigateToTabIntent).toHaveBeenCalledTimes(1);
    useLandingDraftStore.getState().setDraftIntro(draftId, {
      kind: "task",
      environment: PERSONAL,
      badgeColor: null,
      openedAt: 1,
      accountId: "user-1",
      hostId: "host-a",
    });

    pressNewTask();
    pressNewTask();

    expect(navigateToTabIntent).toHaveBeenLastCalledWith(
      navigate,
      draftTabIntent(draftId),
      undefined,
    );
    expect(navigateToTabIntent).toHaveBeenCalledTimes(3);
    expect(useLandingDraftStore.getState().drafts.map(({ id }) => id)).toEqual([
      draftId,
    ]);
    expect(
      useLandingDraftStore.getState().drafts.filter(isOpenLandingDraft),
    ).toHaveLength(1);
  });

  it("opens a fresh draft when the open intro draft has text, keeping the typed draft", () => {
    pressNewTask();
    const draftId = useLandingDraftStore.getState().createDraft(null);
    expect(navigateToTabIntent).toHaveBeenCalledTimes(1);
    useLandingDraftStore.getState().setDraftContent(draftId, TYPED, null);
    useLandingDraftStore.getState().setDraftIntro(draftId, {
      kind: "task",
      environment: PERSONAL,
      badgeColor: null,
      openedAt: 1,
      accountId: "user-1",
      hostId: "host-a",
    });

    pressNewTask();

    expect(navigateToTabIntent).toHaveBeenLastCalledWith(
      navigate,
      newMarkedDraftTabIntent(),
      undefined,
    );
    expect(navigateToTabIntent).toHaveBeenCalledTimes(2);
    const freshId = useLandingDraftStore.getState().createDraft(null);
    const typed = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId);
    const fresh = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === freshId);
    expect(typed?.content).toEqual(TYPED);
    expect(typed?.intro?.environment.id).toBe(PERSONAL.id);
    expect(fresh?.intro?.environment.id).toBe(PERSONAL.id);
  });
});

describe("New task asked for in another environment", () => {
  function pressNewTaskIn(environment: IntroDraftEnvironment): void {
    openIntroDraft(navigate, { environment }, undefined, false);
  }

  function openedDraft(withText: boolean): string {
    pressNewTask();
    const draftId = useLandingDraftStore.getState().createDraft(null);
    if (withText) {
      useLandingDraftStore.getState().setDraftContent(draftId, TYPED, null);
    }
    useLandingDraftStore.getState().setDraftIntro(draftId, {
      kind: "task",
      environment: PERSONAL,
      badgeColor: null,
      openedAt: 1,
      accountId: "user-1",
      hostId: "host-a",
    });
    return draftId;
  }

  function environmentOf(draftId: string): string | undefined {
    return useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId)?.intro?.environment.id;
  }

  it("moves the empty draft to that environment and opens it", () => {
    const draftId = openedDraft(false);

    pressNewTaskIn(TEAM);

    expect(environmentOf(draftId)).toBe(TEAM.id);
    expect(navigateToTabIntent).toHaveBeenLastCalledWith(
      navigate,
      draftTabIntent(draftId),
      undefined,
    );
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
  });

  it("leaves a draft with text where it was started and opens a fresh draft in the pressed environment", () => {
    const draftId = openedDraft(true);

    pressNewTaskIn(TEAM);

    expect(navigateToTabIntent).toHaveBeenLastCalledWith(
      navigate,
      newMarkedDraftTabIntent(),
      undefined,
    );
    const freshId = useLandingDraftStore.getState().createDraft(null);
    expect(environmentOf(freshId)).toBe(TEAM.id);
    expect(environmentOf(draftId)).toBe(PERSONAL.id);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId)?.content,
    ).toEqual(TYPED);
  });
});

describe("A section's + while the draft's editor is still writing", () => {
  function markedDraft(): string {
    const draftId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().setDraftIntro(draftId, {
      kind: "task",
      environment: PERSONAL,
      badgeColor: null,
      openedAt: 1,
      accountId: "user-1",
      hostId: "host-a",
    });
    return draftId;
  }

  function pressIn(environment: IntroDraftEnvironment): void {
    openIntroDraft(navigate, { environment }, undefined, false);
  }

  function row(draftId: string) {
    return useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId);
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens a fresh draft and keeps the writing draft's text and environment when text is typed before the editor has stored it", () => {
    const draftId = markedDraft();
    const runtime = draftRuntimeRegistry.attach(draftId);
    if (runtime === null) throw new Error("expected the draft's runtime");
    runtime.setSnapshot(
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Hello" }] },
        ],
      },
      null,
    );
    // The stored row is still empty for the 300 ms before the flush.
    expect(JSON.stringify(row(draftId)?.content)).not.toContain("Hello");

    pressIn(TEAM);
    expect(navigateToTabIntent).toHaveBeenLastCalledWith(
      navigate,
      newMarkedDraftTabIntent(),
      undefined,
    );
    const freshId = useLandingDraftStore.getState().createDraft(null);
    vi.advanceTimersByTime(300);

    expect(row(freshId)?.intro?.environment.id).toBe(TEAM.id);
    expect(row(draftId)?.intro?.environment.id).toBe(PERSONAL.id);
    expect(JSON.stringify(row(draftId)?.content)).toContain("Hello");
    draftRuntimeRegistry.detach(draftId);
  });

  it("opens a fresh draft and keeps a task draft where it is while an upload or a dictation holds it, though its document is empty", () => {
    const draftId = markedDraft();
    const runtime = draftRuntimeRegistry.attach(draftId);
    if (runtime === null) throw new Error("expected the draft's runtime");
    const release = runtime.beginWork();

    pressIn(TEAM);

    expect(navigateToTabIntent).toHaveBeenLastCalledWith(
      navigate,
      newMarkedDraftTabIntent(),
      undefined,
    );
    const freshId = useLandingDraftStore.getState().createDraft(null);
    expect(row(freshId)?.intro?.environment.id).toBe(TEAM.id);
    expect(row(draftId)?.intro?.environment.id).toBe(PERSONAL.id);
    release();
    draftRuntimeRegistry.detach(draftId);
  });

  it("still moves a task draft nothing has touched, with its editor attached", () => {
    const draftId = markedDraft();
    draftRuntimeRegistry.attach(draftId);

    pressIn(TEAM);

    expect(row(draftId)?.intro?.environment.id).toBe(TEAM.id);
    draftRuntimeRegistry.detach(draftId);
  });
});

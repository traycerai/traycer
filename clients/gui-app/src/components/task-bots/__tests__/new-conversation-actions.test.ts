import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UseNavigateResult } from "@tanstack/react-router";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { noteNewDraftOpened } from "@/lib/drafts/new-draft-opened";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import * as actions from "../new-conversation-actions";

// The composer's host when a draft opens.
vi.mock("@/lib/composer/composer-host-snapshot", () => ({
  readComposerHostIdSnapshot: () => "host-a",
  readComposerPickSnapshot: () => "host-a",
  readComposerPlacementSnapshot: () => ({ hostId: "host-a", byRule: false }),
}));

const navigation = vi.hoisted(() => ({
  /** What the new-draft navigation does: the test makes the draft it would make. */
  open: vi.fn<(...args: readonly unknown[]) => void>(),
}));

// Without the real module: it loads the new-task actions, which load this mock
// back, so the actions are imported statically above as they are imported.
vi.mock("@/lib/tab-navigation", () => ({
  navigateToTabIntent: (...args: readonly unknown[]) => {
    navigation.open(...args);
  },
}));

const TYPED: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
};

function row(draftId: string) {
  return useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId);
}

function resetWorld(): void {
  actions.__resetNewTaskActionsForTesting();
  useLandingDraftStore.setState({
    drafts: [],
    activeDraftId: null,
    pendingLandingDraftId: null,
  });
  // The drafts are persisted.
  localStorage.clear();
}

beforeEach(() => {
  navigation.open.mockReset();
  // The navigation makes the draft it opens, as the real one does: an opener
  // waits for that draft to claim it, and one left waiting would claim the
  // next case's draft.
  navigation.open.mockImplementation(() => {
    useLandingDraftStore.getState().createDraft(null);
  });
  resetWorld();
});

afterEach(resetWorld);

describe("startNewTask", () => {
  it("opens the task once, with its replace option, as soon as a target is registered", () => {
    const navigate: UseNavigateResult<string> = vi.fn();
    actions.startNewTask({ replace: true });

    expect(navigation.open).not.toHaveBeenCalled();

    const unregister = actions.registerNewTaskTarget({ navigate });

    expect(navigation.open).toHaveBeenCalledTimes(1);
    expect(navigation.open.mock.calls[0][0]).toBe(navigate);
    expect(navigation.open.mock.calls[0][2]).toEqual({ replace: true });

    // A target published again opens nothing more.
    unregister();
    actions.registerNewTaskTarget({ navigate });

    expect(navigation.open).toHaveBeenCalledTimes(1);
  });

  it("keeps only the last request made before a target is registered", () => {
    actions.startNewTask({ replace: true });
    actions.startNewTask({ replace: false });

    actions.registerNewTaskTarget({ navigate: vi.fn() });

    expect(navigation.open).toHaveBeenCalledTimes(1);
    expect(navigation.open.mock.calls[0][2]).toEqual({ replace: false });
  });

  it("opens a request made before the shell published once, though the shell registers, leaves and registers again", () => {
    actions.startNewTask({ replace: false });
    const target = { navigate: vi.fn() };

    // A development double mount: the effect, its cleanup, the effect again.
    const unregister = actions.registerNewTaskTarget(target);
    unregister();
    actions.registerNewTaskTarget(target);

    expect(navigation.open).toHaveBeenCalledTimes(1);
  });

  it("opens an intro draft marked as a new task, with no environment in its marker", () => {
    actions.registerNewTaskTarget({ navigate: vi.fn() });

    actions.startNewTask({ replace: false });

    expect(navigation.open).toHaveBeenCalledTimes(1);
    expect(navigation.open.mock.calls[0][2]).toEqual({ replace: false });
    const draftId = useLandingDraftStore.getState().activeDraftId;
    if (draftId === null) throw new Error("expected the new draft");
    expect(row(draftId)?.intro).toEqual({
      kind: "task",
      badgeColor: null,
      openedAt: row(draftId)?.intro?.openedAt,
      accountId: null,
      hostId: "host-a",
    });
  });
});

describe("a window landing on a new draft from outside the New task controls", () => {
  it("marks the draft as a new task at once, with no target registered", () => {
    const draftId = useLandingDraftStore.getState().createDraft(null);

    noteNewDraftOpened(draftId);

    expect(row(draftId)?.intro).toMatchObject({
      kind: "task",
      hostId: "host-a",
    });
  });

  it("leaves a draft with text as it is", () => {
    const draftId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().setDraftContent(draftId, TYPED, null);

    noteNewDraftOpened(draftId);

    expect(row(draftId)?.intro).toBeUndefined();
  });

  it("leaves a draft already marked as it is", () => {
    const draftId = useLandingDraftStore.getState().createDraft(null);
    const marker = {
      kind: "task" as const,
      badgeColor: null,
      openedAt: 5,
      accountId: null,
      hostId: "host-b",
    };
    useLandingDraftStore.getState().setDraftIntro(draftId, marker);

    noteNewDraftOpened(draftId);

    expect(row(draftId)?.intro).toEqual(marker);
  });
});

describe("registerNewTaskTarget", () => {
  it("leaves a newer target in place when a stale one is unregistered", () => {
    const staleNavigate: UseNavigateResult<string> = vi.fn();
    const newerNavigate: UseNavigateResult<string> = vi.fn();
    const unregisterStale = actions.registerNewTaskTarget({
      navigate: staleNavigate,
    });
    const unregisterNewer = actions.registerNewTaskTarget({
      navigate: newerNavigate,
    });

    unregisterStale();
    actions.startNewTask({ replace: false });

    expect(navigation.open).toHaveBeenCalledTimes(1);
    expect(navigation.open.mock.calls[0][0]).toBe(newerNavigate);

    // The newer target's own unregister takes it away: a new task waits again.
    unregisterNewer();
    actions.startNewTask({ replace: false });

    expect(navigation.open).toHaveBeenCalledTimes(1);
  });
});

describe("__resetNewTaskActionsForTesting", () => {
  it("forgets a request waiting for a target, so the next target opens nothing", () => {
    actions.startNewTask({ replace: false });

    actions.__resetNewTaskActionsForTesting();
    actions.registerNewTaskTarget({ navigate: vi.fn() });

    expect(navigation.open).not.toHaveBeenCalled();
  });

  it("forgets the target, so a new task waits for the next one", () => {
    actions.registerNewTaskTarget({ navigate: vi.fn() });

    actions.__resetNewTaskActionsForTesting();
    actions.startNewTask({ replace: false });

    expect(navigation.open).not.toHaveBeenCalled();
  });
});

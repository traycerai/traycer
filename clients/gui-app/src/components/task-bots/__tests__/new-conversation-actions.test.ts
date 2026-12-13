import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskListEnvironmentOption } from "@/components/layout/tabs/side-strip/task-list-grouping";
import type { UseNavigateResult } from "@tanstack/react-router";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import * as actions from "../new-conversation-actions";
import type { IntroDraftEnvironment, IntroDraftSpec } from "../intro-drafts";

// The composer's host when a draft opens.
vi.mock("@/lib/composer/composer-host-snapshot", () => ({
  readComposerHostIdSnapshot: () => "host-a",
}));

const navigation = vi.hoisted(() => ({
  /** What the new-draft navigation does: the test makes the draft it would make. */
  open: vi.fn<(...args: readonly unknown[]) => void>(),
}));

// Without the real module: it loads the new-task actions, which load this mock
// back, so the actions are imported statically below as they are imported.
vi.mock("@/lib/tab-navigation", () => ({
  navigateToTabIntent: (...args: readonly unknown[]) => {
    navigation.open(...args);
  },
}));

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

/** The task list's environments, as the target carries them. */
const LIST_ENVIRONMENTS: readonly TaskListEnvironmentOption[] = [
  {
    id: PERSONAL.id,
    directoryId: "env-personal",
    ownerId: null,
    bucket: "personal",
    label: "Personal",
    hostId: null,
  },
  {
    id: TEAM.id,
    directoryId: TEAM.id,
    ownerId: TEAM.ownerId,
    bucket: "team",
    label: "acme",
    hostId: null,
  },
];

const TYPED: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
};

function taskSpec(environment: IntroDraftEnvironment): IntroDraftSpec {
  return { kind: "task", environment, badgeColor: null };
}

/** A target read from the answered directory. */
function readyTarget(
  spec: IntroDraftSpec,
  navigate: UseNavigateResult<string>,
) {
  return { spec, environments: [], navigate, answered: true };
}

/**
 * What a case works with. The modules are imported once, at the top of the
 * file, where collecting them has no test timeout; `beforeEach` forgets the
 * actions' module state, so one case's waiting request or target is not the
 * next one's.
 */
function load() {
  const navigate: UseNavigateResult<string> = vi.fn();
  const row = (draftId: string) =>
    useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId);
  return Promise.resolve({
    actions,
    useLandingDraftStore,
    useSideTabStripStore,
    navigate,
    row,
  });
}

function resetWorld(): void {
  actions.__resetNewTaskActionsForTesting();
  useLandingDraftStore.setState({
    drafts: [],
    activeDraftId: null,
    pendingLandingDraftId: null,
  });
  useSideTabStripStore.setState({
    excludedEnvironmentIds: [],
    foldedSectionKeys: [],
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

afterEach(() => {
  vi.useRealTimers();
  resetWorld();
});

describe("startNewTask", () => {
  it("opens the task once, with its replace option, as soon as a target is registered", async () => {
    const { actions, navigate } = await load();

    actions.startNewTask({ replace: true, environmentId: null });

    expect(navigation.open).not.toHaveBeenCalled();

    const unregister = actions.registerNewTaskTarget(
      readyTarget(taskSpec(PERSONAL), navigate),
    );

    expect(navigation.open).toHaveBeenCalledTimes(1);
    expect(navigation.open.mock.calls[0][0]).toBe(navigate);
    expect(navigation.open.mock.calls[0][2]).toEqual({ replace: true });

    // A target published again (the environments moved) opens nothing more.
    unregister();
    actions.registerNewTaskTarget(readyTarget(taskSpec(TEAM), navigate));

    expect(navigation.open).toHaveBeenCalledTimes(1);
  });

  it("keeps only the last request made before a target is registered", async () => {
    const { actions, navigate } = await load();
    actions.startNewTask({ replace: true, environmentId: null });
    actions.startNewTask({ replace: false, environmentId: null });

    actions.registerNewTaskTarget(readyTarget(taskSpec(PERSONAL), navigate));

    expect(navigation.open).toHaveBeenCalledTimes(1);
    expect(navigation.open.mock.calls[0][2]).toEqual({ replace: false });
  });

  it("opens an intro draft marked as a new task under the target's spec, and unfolds its section", async () => {
    const {
      actions,
      useLandingDraftStore,
      useSideTabStripStore,
      navigate,
      row,
    } = await load();
    navigation.open.mockImplementation(() => {
      useLandingDraftStore.getState().createDraft(null);
    });
    useSideTabStripStore.getState().setSectionFolded(TEAM.id, true);
    actions.registerNewTaskTarget(readyTarget(taskSpec(TEAM), navigate));
    expect(useSideTabStripStore.getState().foldedSectionKeys).toEqual([
      TEAM.id,
    ]);

    actions.startNewTask({ replace: false, environmentId: null });

    expect(navigation.open).toHaveBeenCalledTimes(1);
    expect(navigation.open.mock.calls[0][2]).toEqual({ replace: false });
    const draftId = useLandingDraftStore.getState().activeDraftId;
    if (draftId === null) throw new Error("expected the new draft");
    expect(row(draftId)?.intro).toMatchObject({
      kind: "task",
      environment: TEAM,
      badgeColor: null,
      hostId: "host-a",
    });
    expect(useSideTabStripStore.getState().foldedSectionKeys).toEqual([]);
  });

  it("opens in the environment asked for, not the target's own, and unfolds only that section", async () => {
    const {
      actions,
      useSideTabStripStore,
      useLandingDraftStore,
      navigate,
      row,
    } = await load();
    useSideTabStripStore.getState().setSectionFolded(PERSONAL.id, true);
    useSideTabStripStore.getState().setSectionFolded(TEAM.id, true);
    actions.registerNewTaskTarget({
      ...readyTarget(taskSpec(PERSONAL), navigate),
      environments: LIST_ENVIRONMENTS,
    });

    actions.startNewTask({ replace: false, environmentId: TEAM.id });

    const draftId = useLandingDraftStore.getState().activeDraftId;
    if (draftId === null) throw new Error("expected the new draft");
    expect(row(draftId)?.intro).toMatchObject({
      kind: "task",
      environment: { id: TEAM.id, bucket: "team", ownerId: TEAM.ownerId },
    });
    expect(useSideTabStripStore.getState().foldedSectionKeys).toEqual([
      PERSONAL.id,
    ]);
  });

  it("keeps a place picked from a section when the directory answers with another default", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    actions.registerNewTaskTarget({
      ...target(taskSpec(PERSONAL), navigate, { answered: false }),
      environments: LIST_ENVIRONMENTS,
    });

    actions.startNewTask({ replace: false, environmentId: PERSONAL.id });
    const draftId = useLandingDraftStore.getState().activeDraftId;
    if (draftId === null) throw new Error("expected the new draft");
    expect(row(draftId)?.intro?.provisional).toBeUndefined();

    actions.registerNewTaskTarget({
      ...target(taskSpec(TEAM), navigate, { answered: true }),
      environments: LIST_ENVIRONMENTS,
    });

    expect(row(draftId)?.intro?.environment).toEqual(PERSONAL);
  });

  it("takes a draft's guessed place for the person's own when its + is pressed", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    actions.registerNewTaskTarget({
      ...target(taskSpec(PERSONAL), navigate, { answered: false }),
      environments: LIST_ENVIRONMENTS,
    });
    actions.startNewTask({ replace: false, environmentId: null });
    const draftId = useLandingDraftStore.getState().activeDraftId;
    if (draftId === null) throw new Error("expected the new draft");
    expect(row(draftId)?.intro?.provisional).toBe(true);

    actions.startNewTask({ replace: false, environmentId: PERSONAL.id });
    actions.registerNewTaskTarget({
      ...target(taskSpec(TEAM), navigate, { answered: true }),
      environments: LIST_ENVIRONMENTS,
    });

    expect(row(draftId)?.intro?.provisional).toBeUndefined();
    expect(row(draftId)?.intro?.environment).toEqual(PERSONAL);
  });

  it("opens nothing for an environment the list does not have", async () => {
    const { actions, useLandingDraftStore, navigate } = await load();
    actions.registerNewTaskTarget({
      ...readyTarget(taskSpec(PERSONAL), navigate),
      environments: LIST_ENVIRONMENTS,
    });

    actions.startNewTask({ replace: false, environmentId: "env-gone" });

    expect(navigation.open).not.toHaveBeenCalled();
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });

  it("opens under the spec the shell published last", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    navigation.open.mockImplementation(() => {
      useLandingDraftStore.getState().createDraft(null);
    });
    const unregisterFirst = actions.registerNewTaskTarget(
      readyTarget(taskSpec(PERSONAL), navigate),
    );
    unregisterFirst();
    actions.registerNewTaskTarget(readyTarget(taskSpec(TEAM), navigate));

    actions.startNewTask({ replace: false, environmentId: null });

    const draftId = useLandingDraftStore.getState().activeDraftId;
    if (draftId === null) throw new Error("expected the new draft");
    expect(row(draftId)?.intro?.environment).toEqual(TEAM);
  });
});

describe("markNewDraftAsNewTask", () => {
  it("marks a draft opened before any target was registered when a target registers", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    const draftId = useLandingDraftStore.getState().createDraft(null);

    actions.markNewDraftAsNewTask(draftId);

    expect(row(draftId)?.intro).toBeUndefined();

    actions.registerNewTaskTarget(readyTarget(taskSpec(TEAM), navigate));

    expect(row(draftId)?.intro).toMatchObject({
      kind: "task",
      environment: TEAM,
    });
  });

  it("marks the draft at once once a target is registered", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    actions.registerNewTaskTarget(readyTarget(taskSpec(PERSONAL), navigate));
    const draftId = useLandingDraftStore.getState().createDraft(null);

    actions.markNewDraftAsNewTask(draftId);

    expect(row(draftId)?.intro).toMatchObject({
      kind: "task",
      environment: PERSONAL,
    });
  });

  it("marks a draft once: a second target does not mark it again", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    const draftId = useLandingDraftStore.getState().createDraft(null);
    actions.markNewDraftAsNewTask(draftId);
    const unregister = actions.registerNewTaskTarget(
      readyTarget(taskSpec(PERSONAL), navigate),
    );
    expect(row(draftId)?.intro?.environment).toEqual(PERSONAL);
    // The marker is taken off again, so the draft is empty and unmarked as
    // when it was opened: a target published later must not claim it anew.
    useLandingDraftStore.getState().setDraftIntro(draftId, null);
    unregister();

    actions.registerNewTaskTarget(readyTarget(taskSpec(TEAM), navigate));

    expect(row(draftId)?.intro).toBeUndefined();
  });

  it.each(["before", "after"] as const)(
    "leaves a draft with text as it is, %s a target is registered",
    async (when) => {
      const { actions, useLandingDraftStore, navigate, row } = await load();
      const draftId = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore.getState().setDraftContent(draftId, TYPED, null);
      const register = () =>
        actions.registerNewTaskTarget(
          readyTarget(taskSpec(PERSONAL), navigate),
        );
      if (when === "after") register();

      actions.markNewDraftAsNewTask(draftId);
      if (when === "before") register();

      expect(row(draftId)?.intro).toBeUndefined();
    },
  );

  it.each(["before", "after"] as const)(
    "leaves a draft already marked, a factory for one, as it is, %s a target is registered",
    async (when) => {
      const { actions, useLandingDraftStore, navigate, row } = await load();
      const draftId = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore.getState().setDraftIntro(draftId, {
        kind: "factory",
        environment: TEAM,
        badgeColor: "green",
        openedAt: 5,
        accountId: null,
        hostId: "host-a",
      });
      const register = () =>
        actions.registerNewTaskTarget(
          readyTarget(taskSpec(PERSONAL), navigate),
        );
      if (when === "after") register();

      actions.markNewDraftAsNewTask(draftId);
      if (when === "before") register();

      expect(row(draftId)?.intro).toEqual({
        kind: "factory",
        environment: TEAM,
        badgeColor: "green",
        openedAt: 5,
        accountId: null,
        hostId: "host-a",
      });
    },
  );
});

describe("registerNewTaskTarget", () => {
  it("leaves a newer target in place when a stale one is unregistered", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    navigation.open.mockImplementation(() => {
      useLandingDraftStore.getState().createDraft(null);
    });
    const unregisterStale = actions.registerNewTaskTarget(
      readyTarget(taskSpec(PERSONAL), navigate),
    );
    const unregisterNewer = actions.registerNewTaskTarget(
      readyTarget(taskSpec(TEAM), navigate),
    );

    unregisterStale();
    actions.startNewTask({ replace: false, environmentId: null });

    expect(navigation.open).toHaveBeenCalledTimes(1);
    const draftId = useLandingDraftStore.getState().activeDraftId;
    if (draftId === null) throw new Error("expected the new draft");
    expect(row(draftId)?.intro?.environment).toEqual(TEAM);

    // The newer target's own unregister takes it away: a new task waits again.
    unregisterNewer();
    actions.startNewTask({ replace: false, environmentId: null });

    expect(navigation.open).toHaveBeenCalledTimes(1);
  });
});

/** A target whose spec may be read before the directory answered. */
function target(
  spec: IntroDraftSpec,
  navigate: UseNavigateResult<string>,
  state: { readonly answered: boolean },
) {
  return { spec, environments: [], navigate, ...state };
}

describe("a target read before the environment directory answered", () => {
  it("opens a request made before the shell published as soon as one registers, exactly once", async () => {
    const { actions, navigate } = await load();
    actions.startNewTask({ replace: true, environmentId: null });

    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { answered: false }),
    );
    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { answered: true }),
    );

    expect(navigation.open).toHaveBeenCalledTimes(1);
    expect(navigation.open.mock.calls[0][2]).toEqual({ replace: true });
  });

  it("opens a new task at once, without waiting for the directory", async () => {
    const { actions, navigate } = await load();
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { answered: false }),
    );

    actions.startNewTask({ replace: false, environmentId: null });

    expect(navigation.open).toHaveBeenCalledTimes(1);
  });

  it("marks a draft the window opened on at once, without waiting for the directory", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    const draftId = useLandingDraftStore.getState().createDraft(null);
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { answered: false }),
    );

    actions.markNewDraftAsNewTask(draftId);

    expect(row(draftId)?.intro?.kind).toBe("task");
  });

  it("opens a request made before the shell published once, though the shell registers, leaves and registers again", async () => {
    const { actions, navigate } = await load();
    actions.startNewTask({ replace: false, environmentId: null });
    const ready = target(taskSpec(PERSONAL), navigate, {
      answered: true,
    });

    // A development double mount: the effect, its cleanup, the effect again.
    const unregister = actions.registerNewTaskTarget(ready);
    unregister();
    actions.registerNewTaskTarget(ready);

    expect(navigation.open).toHaveBeenCalledTimes(1);
  });
});

describe("a draft marked before the environment directory answered", () => {
  it("takes the environment read from the directory once it answers", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { answered: false }),
    );
    const draftId = useLandingDraftStore.getState().createDraft(null);
    actions.markNewDraftAsNewTask(draftId);
    expect(row(draftId)?.intro?.environment).toEqual(PERSONAL);

    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { answered: true }),
    );

    expect(row(draftId)?.intro).toMatchObject({
      kind: "task",
      environment: TEAM,
    });
  });

  it("takes it too when a New task control opened it", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    navigation.open.mockImplementation(() => {
      useLandingDraftStore.getState().createDraft(null);
    });
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { answered: false }),
    );
    actions.startNewTask({ replace: false, environmentId: null });
    const draftId = useLandingDraftStore.getState().activeDraftId;
    if (draftId === null) throw new Error("expected the new draft");
    expect(row(draftId)?.intro?.environment).toEqual(PERSONAL);

    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { answered: true }),
    );

    expect(row(draftId)?.intro?.environment).toEqual(TEAM);
  });

  it("takes it too when the person has typed in it by then, while it is open", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { answered: false }),
    );
    const draftId = useLandingDraftStore.getState().createDraft(null);
    actions.markNewDraftAsNewTask(draftId);
    useLandingDraftStore.getState().setDraftContent(draftId, TYPED, null);

    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { answered: true }),
    );

    expect(row(draftId)?.intro?.environment).toEqual(TEAM);
  });

  it("keeps its environment once it is no longer open", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { answered: false }),
    );
    const draftId = useLandingDraftStore.getState().createDraft(null);
    actions.markNewDraftAsNewTask(draftId);
    useLandingDraftStore.getState().setDraftContent(draftId, TYPED, null);
    useLandingDraftStore.getState().closeDraft(draftId);

    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { answered: true }),
    );

    expect(row(draftId)?.intro?.environment).toEqual(PERSONAL);
  });

  it("is moved once only: a later answered target does not move it again", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { answered: false }),
    );
    const draftId = useLandingDraftStore.getState().createDraft(null);
    actions.markNewDraftAsNewTask(draftId);
    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { answered: true }),
    );

    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { answered: true }),
    );

    expect(row(draftId)?.intro?.environment).toEqual(TEAM);
  });

  it("is not moved when it was marked under the answered directory", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { answered: true }),
    );
    const draftId = useLandingDraftStore.getState().createDraft(null);
    actions.markNewDraftAsNewTask(draftId);

    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { answered: true }),
    );

    expect(row(draftId)?.intro?.environment).toEqual(PERSONAL);
  });
});

describe("the provisional environment and a person's choice", () => {
  it("marks a draft opened before the directory answered as provisional, and confirms it once it does", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { answered: false }),
    );
    const draftId = useLandingDraftStore.getState().createDraft(null);
    actions.markNewDraftAsNewTask(draftId);
    expect(row(draftId)?.intro?.provisional).toBe(true);

    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { answered: true }),
    );

    expect(row(draftId)?.intro?.environment).toEqual(TEAM);
    expect(row(draftId)?.intro?.provisional).toBeUndefined();
  });

  it("does not mark a draft opened under the answered directory as provisional", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { answered: true }),
    );
    const draftId = useLandingDraftStore.getState().createDraft(null);

    actions.markNewDraftAsNewTask(draftId);

    expect(row(draftId)?.intro?.provisional).toBeUndefined();
  });

  it("keeps an environment written without the provisional mark, as a person's choice is", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { answered: false }),
    );
    const draftId = useLandingDraftStore.getState().createDraft(null);
    actions.markNewDraftAsNewTask(draftId);
    const marked = row(draftId)?.intro;
    if (marked === undefined) throw new Error("expected a marker");
    const { provisional: _provisional, ...chosen } = marked;
    useLandingDraftStore
      .getState()
      .setDraftIntro(draftId, { ...chosen, environment: PERSONAL });

    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { answered: true }),
    );

    expect(row(draftId)?.intro?.environment).toEqual(PERSONAL);
  });

  it("confirms a provisional draft restored from storage, which no earlier run of this window marked", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    const draftId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().setDraftIntro(draftId, {
      kind: "task",
      environment: PERSONAL,
      badgeColor: null,
      openedAt: 1,
      accountId: null,
      hostId: null,
      provisional: true,
    });

    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { answered: true }),
    );

    expect(row(draftId)?.intro?.environment).toEqual(TEAM);
    expect(row(draftId)?.intro?.provisional).toBeUndefined();
  });
});

describe("newTaskSendHold: what a send from a provisional new task waits for", () => {
  /** A new task marked provisional under an unanswered target, and that target's door. */
  async function provisionalTask() {
    const loaded = await load();
    const { actions, useLandingDraftStore, navigate, row } = loaded;
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { answered: false }),
    );
    const draftId = useLandingDraftStore.getState().createDraft(null);
    actions.markNewDraftAsNewTask(draftId);
    expect(row(draftId)?.intro?.provisional).toBe(true);
    return { ...loaded, draftId };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    { title: "no draft", make: () => null },
    { title: "a draft that is not marked", make: (id: string) => id },
  ])("does not hold a send from $title", async ({ make }) => {
    const { actions, useLandingDraftStore, navigate } = await load();
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { answered: false }),
    );
    const draftId = useLandingDraftStore.getState().createDraft(null);

    expect(actions.newTaskSendHold(make(draftId))).toBeNull();
  });

  it("does not hold a send from a draft marked as a factory", async () => {
    const { actions, useLandingDraftStore, navigate } = await load();
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { answered: false }),
    );
    const draftId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().setDraftIntro(draftId, {
      kind: "factory",
      environment: TEAM,
      badgeColor: "green",
      openedAt: 1,
      accountId: null,
      hostId: "host-a",
      provisional: true,
    });

    expect(actions.newTaskSendHold(draftId)).toBeNull();
  });

  it("does not hold a send from a new task whose environment is not provisional", async () => {
    const { actions, useLandingDraftStore, navigate } = await load();
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { answered: true }),
    );
    const draftId = useLandingDraftStore.getState().createDraft(null);
    actions.markNewDraftAsNewTask(draftId);

    // Even with the directory not answering any more.
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { answered: false }),
    );

    expect(actions.newTaskSendHold(draftId)).toBeNull();
  });

  it("does not hold a send once the directory has answered, whatever the draft's marker says", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { answered: false }),
    );
    const draftId = useLandingDraftStore.getState().createDraft(null);
    actions.markNewDraftAsNewTask(draftId);
    // The answered target arrives; a marker still provisional (one written
    // after it, as a late mark would be) is not waited on.
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { answered: true }),
    );
    const marked = row(draftId)?.intro;
    if (marked === undefined) throw new Error("expected a marker");
    useLandingDraftStore
      .getState()
      .setDraftIntro(draftId, { ...marked, provisional: true });

    expect(actions.newTaskSendHold(draftId)).toBeNull();
  });

  it("holds a send from a provisional new task until the bound, and not a moment less", async () => {
    vi.useFakeTimers();
    const { actions, draftId } = await provisionalTask();
    let settled = false;
    const hold = actions.newTaskSendHold(draftId);
    if (hold === null) throw new Error("expected a hold");
    void hold.then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(actions.NEW_TASK_SEND_HOLD_MS - 1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    expect(actions.NEW_TASK_SEND_HOLD_MS).toBe(3_000);
  });

  it("releases the hold when an answered target registers, with the draft already confirmed under the answered environment", async () => {
    vi.useFakeTimers();
    const { actions, navigate, draftId, row } = await provisionalTask();
    let environmentAtRelease: unknown = "not released";
    let provisionalAtRelease: unknown = "not released";
    const hold = actions.newTaskSendHold(draftId);
    if (hold === null) throw new Error("expected a hold");
    void hold.then(() => {
      environmentAtRelease = row(draftId)?.intro?.environment;
      provisionalAtRelease = row(draftId)?.intro?.provisional;
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(environmentAtRelease).toBe("not released");

    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { answered: true }),
    );
    await vi.advanceTimersByTimeAsync(0);

    // Released well before the bound, and the marker was confirmed first.
    expect(environmentAtRelease).toEqual(TEAM);
    expect(provisionalAtRelease).toBeUndefined();
  });

  it("releases every send held at once when the directory answers", async () => {
    vi.useFakeTimers();
    const { actions, useLandingDraftStore, navigate, draftId } =
      await provisionalTask();
    const otherId = useLandingDraftStore.getState().createDraft(null);
    actions.markNewDraftAsNewTask(otherId);
    const released: string[] = [];
    for (const id of [draftId, otherId]) {
      const hold = actions.newTaskSendHold(id);
      if (hold === null) throw new Error("expected a hold");
      void hold.then(() => {
        released.push(id);
      });
    }

    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { answered: true }),
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(released.toSorted()).toEqual([draftId, otherId].toSorted());
  });

  it("goes out at the bound when the directory never answers", async () => {
    vi.useFakeTimers();
    const { actions, draftId } = await provisionalTask();
    const hold = actions.newTaskSendHold(draftId);
    if (hold === null) throw new Error("expected a hold");
    let settled = false;
    void hold.then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(actions.NEW_TASK_SEND_HOLD_MS);

    expect(settled).toBe(true);
  });

  it("leaves nothing to release once a hold has timed out: a later answer does nothing more", async () => {
    vi.useFakeTimers();
    const { actions, navigate, draftId } = await provisionalTask();
    let releases = 0;
    const hold = actions.newTaskSendHold(draftId);
    if (hold === null) throw new Error("expected a hold");
    void hold.then(() => {
      releases += 1;
    });
    await vi.advanceTimersByTimeAsync(actions.NEW_TASK_SEND_HOLD_MS);
    expect(releases).toBe(1);

    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { answered: true }),
    );
    await vi.advanceTimersByTimeAsync(actions.NEW_TASK_SEND_HOLD_MS);

    expect(releases).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("takes its timer away when the directory answers first", async () => {
    vi.useFakeTimers();
    const { actions, navigate, draftId } = await provisionalTask();
    expect(actions.newTaskSendHold(draftId)).not.toBeNull();
    const timersWhileHeld = vi.getTimerCount();

    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { answered: true }),
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(timersWhileHeld).toBeGreaterThan(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("__resetNewTaskActionsForTesting", () => {
  it("forgets a request waiting for a target, so the next target opens nothing", async () => {
    const { actions, navigate } = await load();
    actions.startNewTask({ replace: false, environmentId: null });

    actions.__resetNewTaskActionsForTesting();
    actions.registerNewTaskTarget(readyTarget(taskSpec(PERSONAL), navigate));

    expect(navigation.open).not.toHaveBeenCalled();
  });

  it("forgets a draft waiting for a target, so the next target marks nothing", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    const draftId = useLandingDraftStore.getState().createDraft(null);
    actions.markNewDraftAsNewTask(draftId);

    actions.__resetNewTaskActionsForTesting();
    actions.registerNewTaskTarget(readyTarget(taskSpec(PERSONAL), navigate));

    expect(row(draftId)?.intro).toBeUndefined();
  });

  it("forgets the target, so a new task waits for the next one", async () => {
    const { actions, navigate } = await load();
    actions.registerNewTaskTarget(readyTarget(taskSpec(PERSONAL), navigate));

    actions.__resetNewTaskActionsForTesting();
    actions.startNewTask({ replace: false, environmentId: null });

    expect(navigation.open).not.toHaveBeenCalled();
  });

  it("drops the sends held for the directory, which an answer then releases no more", async () => {
    vi.useFakeTimers();
    const { actions, useLandingDraftStore, navigate } = await load();
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { answered: false }),
    );
    const draftId = useLandingDraftStore.getState().createDraft(null);
    actions.markNewDraftAsNewTask(draftId);
    let released = false;
    void actions.newTaskSendHold(draftId)?.then(() => {
      released = true;
    });

    actions.__resetNewTaskActionsForTesting();
    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { answered: true }),
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(released).toBe(false);
  });
});

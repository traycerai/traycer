import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UseNavigateResult } from "@tanstack/react-router";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { IntroDraftEnvironment, IntroDraftSpec } from "../intro-drafts";

// The composer's host when a draft opens.
vi.mock("@/lib/composer/composer-host-snapshot", () => ({
  readComposerHostIdSnapshot: () => "host-a",
}));

const navigation = vi.hoisted(() => ({
  /** What the new-draft navigation does: the test makes the draft it would make. */
  open: vi.fn<(...args: readonly unknown[]) => void>(),
}));

vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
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
  return { spec, navigate, answered: true };
}

/**
 * The module graph afresh: the actions keep a request made before the app
 * shell published its target in module state, which one test must not leave to
 * the next.
 */
async function load() {
  vi.resetModules();
  const [actions, { useLandingDraftStore }, { useSideTabStripStore }] =
    await Promise.all([
      import("../new-conversation-actions"),
      import("@/stores/home/landing-draft-store"),
      import("@/stores/layout/side-tab-strip-store"),
    ]);
  const navigate: UseNavigateResult<string> = vi.fn();
  const row = (draftId: string) =>
    useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId);
  return { actions, useLandingDraftStore, useSideTabStripStore, navigate, row };
}

beforeEach(() => {
  navigation.open.mockReset();
  // The drafts are persisted: a fresh module graph reads the last test's.
  localStorage.clear();
});

afterEach(() => {
  vi.resetModules();
  localStorage.clear();
});

describe("startNewTask", () => {
  it("opens the task once, with its replace option, as soon as a target is registered", async () => {
    const { actions, navigate } = await load();

    actions.startNewTask({ replace: true });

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
    actions.startNewTask({ replace: true });
    actions.startNewTask({ replace: false });

    actions.registerNewTaskTarget(readyTarget(taskSpec(PERSONAL), navigate));

    expect(navigation.open).toHaveBeenCalledTimes(1);
    expect(navigation.open.mock.calls[0][2]).toEqual({ replace: false });
  });

  it("opens an intro draft marked as a new task under the target's spec, and unfolds the Tasks category", async () => {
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
    useSideTabStripStore.getState().setCategoryFolded("tasks", true);
    actions.registerNewTaskTarget(readyTarget(taskSpec(TEAM), navigate));
    expect(useSideTabStripStore.getState().tasksFolded).toBe(true);

    actions.startNewTask({ replace: false });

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
    expect(useSideTabStripStore.getState().tasksFolded).toBe(false);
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

    actions.startNewTask({ replace: false });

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
    actions.startNewTask({ replace: false });

    expect(navigation.open).toHaveBeenCalledTimes(1);
    const draftId = useLandingDraftStore.getState().activeDraftId;
    if (draftId === null) throw new Error("expected the new draft");
    expect(row(draftId)?.intro?.environment).toEqual(TEAM);

    // The newer target's own unregister takes it away: a new task waits again.
    unregisterNewer();
    actions.startNewTask({ replace: false });

    expect(navigation.open).toHaveBeenCalledTimes(1);
  });
});

/** A target whose spec may be read before the directory answered. */
function target(
  spec: IntroDraftSpec,
  navigate: UseNavigateResult<string>,
  state: { readonly answered: boolean },
) {
  return { spec, navigate, ...state };
}

describe("a target read before the environment directory answered", () => {
  it("opens a request made before the shell published as soon as one registers, exactly once", async () => {
    const { actions, navigate } = await load();
    actions.startNewTask({ replace: true });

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

    actions.startNewTask({ replace: false });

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
    actions.startNewTask({ replace: false });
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
    actions.startNewTask({ replace: false });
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

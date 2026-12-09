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

/** A target that may open a new task now, read from the answered directory. */
function readyTarget(
  spec: IntroDraftSpec,
  navigate: UseNavigateResult<string>,
) {
  return { spec, navigate, ready: true, answered: true };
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

/** A target whose spec is read before the directory answered, or not ready to open. */
function target(
  spec: IntroDraftSpec,
  navigate: UseNavigateResult<string>,
  state: { readonly ready: boolean; readonly answered: boolean },
) {
  return { spec, navigate, ...state };
}

describe("a target that is not ready yet", () => {
  it("holds a new task until a ready target registers, and then opens it exactly once", async () => {
    const { actions, navigate } = await load();
    actions.startNewTask({ replace: true });

    const unregisterWaiting = actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { ready: false, answered: false }),
    );
    expect(navigation.open).not.toHaveBeenCalled();

    // The shell publishes again, now ready, as its effect does.
    unregisterWaiting();
    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { ready: true, answered: true }),
    );

    expect(navigation.open).toHaveBeenCalledTimes(1);
    expect(navigation.open.mock.calls[0][2]).toEqual({ replace: true });
  });

  it("opens nothing when asked while the target is not ready, and opens it the moment it is", async () => {
    const { actions, navigate } = await load();
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { ready: false, answered: false }),
    );

    actions.startNewTask({ replace: false });

    expect(navigation.open).not.toHaveBeenCalled();

    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { ready: true, answered: false }),
    );

    expect(navigation.open).toHaveBeenCalledTimes(1);
  });

  it("marks a draft opened before the target was ready once it is, and not before", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    const draftId = useLandingDraftStore.getState().createDraft(null);
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { ready: false, answered: false }),
    );

    actions.markNewDraftAsNewTask(draftId);

    expect(row(draftId)?.intro).toBeUndefined();

    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { ready: true, answered: false }),
    );

    expect(row(draftId)?.intro?.kind).toBe("task");
  });

  it("opens a request made before the shell published once, though the shell registers, leaves and registers again", async () => {
    const { actions, navigate } = await load();
    actions.startNewTask({ replace: false });
    const ready = target(taskSpec(PERSONAL), navigate, {
      ready: true,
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
  it("takes the environment read from the directory once it answers, while it is still empty", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { ready: true, answered: false }),
    );
    const draftId = useLandingDraftStore.getState().createDraft(null);
    actions.markNewDraftAsNewTask(draftId);
    expect(row(draftId)?.intro?.environment).toEqual(PERSONAL);

    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { ready: true, answered: true }),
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
      target(taskSpec(PERSONAL), navigate, { ready: true, answered: false }),
    );
    actions.startNewTask({ replace: false });
    const draftId = useLandingDraftStore.getState().activeDraftId;
    if (draftId === null) throw new Error("expected the new draft");
    expect(row(draftId)?.intro?.environment).toEqual(PERSONAL);

    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { ready: true, answered: true }),
    );

    expect(row(draftId)?.intro?.environment).toEqual(TEAM);
  });

  it("keeps its environment when the person has typed in it by then", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { ready: true, answered: false }),
    );
    const draftId = useLandingDraftStore.getState().createDraft(null);
    actions.markNewDraftAsNewTask(draftId);
    useLandingDraftStore.getState().setDraftContent(draftId, TYPED, null);

    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { ready: true, answered: true }),
    );

    expect(row(draftId)?.intro?.environment).toEqual(PERSONAL);
  });

  it("is moved once only: a later answered target does not move it again", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { ready: true, answered: false }),
    );
    const draftId = useLandingDraftStore.getState().createDraft(null);
    actions.markNewDraftAsNewTask(draftId);
    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { ready: true, answered: true }),
    );

    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { ready: true, answered: true }),
    );

    expect(row(draftId)?.intro?.environment).toEqual(TEAM);
  });

  it("is not moved when it was marked under the answered directory", async () => {
    const { actions, useLandingDraftStore, navigate, row } = await load();
    actions.registerNewTaskTarget(
      target(taskSpec(PERSONAL), navigate, { ready: true, answered: true }),
    );
    const draftId = useLandingDraftStore.getState().createDraft(null);
    actions.markNewDraftAsNewTask(draftId);

    actions.registerNewTaskTarget(
      target(taskSpec(TEAM), navigate, { ready: true, answered: true }),
    );

    expect(row(draftId)?.intro?.environment).toEqual(PERSONAL);
  });
});

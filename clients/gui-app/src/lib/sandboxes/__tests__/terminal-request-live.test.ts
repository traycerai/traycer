import { renderHook } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { openLandingStagedTerminal } from "@/components/composer/use-staged-sandbox-send";
import { useLandingReturnedSandbox } from "@/hooks/sandboxes/use-returned-sandbox-stage";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { readTerminalRequest } from "@/lib/sandboxes/pending-stage-storage";
import {
  runStagedSandbox,
  type StagedSandboxRunDeps,
} from "@/lib/sandboxes/staged-sandbox-run";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import {
  composerSurfaceKey,
  tabSurfaceKey,
} from "@/stores/host/surface-host-selection-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import type { SandboxCreateFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import {
  harness,
  listOf,
  NEW_HOST_ID,
  PERSONAL_NEW,
  row,
  WINDOW_SURFACE_KEY,
} from "./staged-sandbox-run-harness";

const LOST: SandboxCreateFetchResult = {
  kind: "network-error",
  detail: "reply lost",
};

function signIn(): void {
  const previous = useAuthStore.getState();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-a", username: "A" },
  });
  onTestFinished(() => {
    useAuthStore.setState({
      status: previous.status,
      profile: previous.profile,
      contextMetadata: previous.contextMetadata,
    });
  });
}

/** Fake Web Locks, with every lock request recorded so a test can await its answer. */
function installLocks() {
  const locks = installFakeWebLocks();
  const manager = navigator.locks;
  const original = manager.request.bind(manager);
  const recorded: Promise<unknown>[] = [];
  Object.defineProperty(manager, "request", {
    configurable: true,
    value: (
      name: string,
      second: unknown,
      third: unknown,
    ): Promise<unknown> => {
      const answer: unknown = Reflect.apply(original, manager, [
        name,
        second,
        third,
      ]);
      const promise = Promise.resolve(answer);
      recorded.push(promise);
      return promise;
    },
  });
  onTestFinished(() => {
    locks.releaseAll();
    locks.restore();
  });
  return {
    locks,
    mark: (): number => recorded.length,
    /** Waits until a lock was asked for since `mark`, and every such ask has answered. */
    settled: async (mark: number): Promise<void> => {
      await vi.waitFor(() => expect(recorded.length).toBeGreaterThan(mark));
      await Promise.allSettled(recorded.slice(mark));
    },
  };
}

/** Another window: its own module graph, the same storage and locks. */
async function openWindow() {
  vi.resetModules();
  const auth = await import("@/stores/auth/auth-store");
  auth.useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-a", username: "A" },
  });
  return {
    staged: await import("@/stores/composer/staged-sandbox-store"),
    run: await import("@/lib/sandboxes/staged-sandbox-run"),
    returned: await import("@/hooks/sandboxes/use-returned-sandbox-stage"),
  };
}

interface PressContext {
  readonly run: typeof runStagedSandbox;
  readonly staged: {
    readonly useStagedSandboxStore: typeof useStagedSandboxStore;
  };
}

const THIS_WINDOW: PressContext = {
  run: runStagedSandbox,
  staged: { useStagedSandboxStore },
};

function press(
  key: string,
  taskId: string,
  deps: StagedSandboxRunDeps,
  context: PressContext,
): Promise<void> {
  context.staged.useStagedSandboxStore
    .getState()
    .report(key, { sendTaken: true });
  return context.run(
    key,
    false,
    { taskId, resume: false },
    { ...deps, userId: "user-a" },
  );
}

describe("a terminal request while another window's run is live", () => {
  const target = { ...PERSONAL_NEW, name: "live-terminal" };

  async function liveRunOnTab(name: string) {
    signIn();
    const tools = installLocks();
    const tab = tabSurfaceKey("new-terminal", name);
    const answer = Promise.withResolvers<SandboxCreateFetchResult>();
    const a = harness({ createSandbox: () => answer.promise }, true, 1_000_000);
    useStagedSandboxStore.getState().stage(tab, target);
    const pressed = press(tab, "task-live", a.deps, THIS_WINDOW);
    onTestFinished(async () => {
      answer.resolve(LOST);
      await pressed;
      useStagedSandboxStore.getState().clear(tab);
    });
    await vi.waitFor(() => expect(a.auth.requests).toHaveLength(1));
    const key = a.auth.requests[0].clientRequestId;
    if (!key) throw new Error("expected a terminal create key");
    return { tools, tab, key, a, answer, pressed };
  }

  it("keeps the request when another window picks another host on the tab", async () => {
    const { tools, tab, key } = await liveRunOnTab("tab-live-pick");
    const b = await openWindow();
    const picker = renderHook(() => b.returned.useTaskTerminalRequest(tab));
    onTestFinished(() => {
      picker.unmount();
    });
    expect(b.staged.readStagedSandbox(tab)?.clientRequestId).toBe(key);
    const mark = tools.mark();

    await b.staged.useStagedSandboxStore
      .getState()
      .pick(tab, { ...target, name: "another-host" }, null);
    await tools.settled(mark);

    expect(readTerminalRequest("user-a", tab)?.clientRequestId).toBe(key);
  });

  it("declines a keyless press of the same target while the run is live, and creates nothing", async () => {
    const { tab } = await liveRunOnTab("tab-live-adopt");
    const b = await openWindow();
    b.staged.useStagedSandboxStore.getState().stage(tab, target);
    const other = harness({ createSandbox: () => LOST }, true, 1_000_000);

    await press(tab, "task-live", other.deps, {
      run: b.run.runStagedSandbox,
      staged: b.staged,
    });

    expect(other.auth.requests).toEqual([]);
    expect(b.staged.readStagedSandbox(tab)).toMatchObject({
      clientRequestId: null,
      failure: {
        kind: "refused",
        message: "Couldn't start live-terminal",
      },
    });
  });

  it("keeps the request a finished run saved when its Cancel meets another window's adoption", async () => {
    const { tools, tab, key, answer, pressed } =
      await liveRunOnTab("tab-ended-cancel");
    answer.resolve(LOST);
    await pressed;
    const b = await openWindow();
    b.staged.useStagedSandboxStore.getState().stage(tab, target);
    const hanging = Promise.withResolvers<SandboxCreateFetchResult>();
    const adopter = harness(
      { createSandbox: () => hanging.promise },
      true,
      1_000_000,
    );
    const adopted = press(tab, "task-live", adopter.deps, {
      run: b.run.runStagedSandbox,
      staged: b.staged,
    });
    onTestFinished(async () => {
      hanging.resolve(LOST);
      await adopted;
    });
    await vi.waitFor(() => expect(adopter.auth.requests).toHaveLength(1));
    expect(adopter.auth.requests[0].clientRequestId).toBe(key);
    const mark = tools.mark();

    useStagedSandboxStore.getState().cancel(tab);
    await tools.settled(mark);

    expect(readTerminalRequest("user-a", tab)?.clientRequestId).toBe(key);
  });
});

describe("a terminal press on the Start Page window surface", () => {
  it("saves its request under the draft shown when the press is repeated", async () => {
    signIn();
    installLocks();
    const surface = composerSurfaceKey("live-window-surface");
    const drafts = useLandingDraftStore.getState();
    drafts.createDraftWithId("draft-one", null);
    drafts.createDraftWithId("draft-two", null);
    onTestFinished(() => {
      useLandingDraftStore.setState({
        drafts: drafts.drafts,
        activeDraftId: drafts.activeDraftId,
      });
      useStagedSandboxStore.getState().clear(surface);
    });
    useLandingDraftStore.setState({ activeDraftId: "draft-one" });
    const answer = Promise.withResolvers<SandboxCreateFetchResult>();
    const { auth, deps } = harness(
      { createSandbox: () => answer.promise },
      true,
      1_000_000,
    );
    const runs: Promise<void>[] = [];
    onTestFinished(async () => {
      answer.resolve(LOST);
      await Promise.allSettled(runs);
    });
    const open = (): void => {
      const ask = openLandingStagedTerminal(
        surface,
        WINDOW_SURFACE_KEY,
        (key, fresh, request) => {
          runs.push(
            runStagedSandbox(key, fresh, request, {
              ...deps,
              userId: "user-a",
            }),
          );
        },
      );
      expect(ask.kind).toBe("taken");
    };
    useStagedSandboxStore.getState().stage(surface, PERSONAL_NEW);

    open();
    await vi.waitFor(() => expect(auth.requests).toHaveLength(1));
    const key = auth.requests[0].clientRequestId;
    useStagedSandboxStore.getState().cancel(surface);
    useLandingDraftStore.setState({ activeDraftId: "draft-two" });
    open();

    await vi.waitFor(() =>
      expect(readTerminalRequest("user-a", "draft-two")?.clientRequestId).toBe(
        key,
      ),
    );
    expect(readStagedSandbox(surface)?.ownerId).toBe("draft-two");
  });

  it("retires the saved request when Open terminal opens on an already-awake sandbox", async () => {
    signIn();
    const { locks } = installLocks();
    const draftId = "draft-awake-terminal";
    const surface = composerSurfaceKey("awake-window-surface");
    const drafts = useLandingDraftStore.getState();
    drafts.createDraftWithId(draftId, null);
    onTestFinished(() => {
      useLandingDraftStore.setState({
        drafts: drafts.drafts,
        activeDraftId: drafts.activeDraftId,
      });
      useStagedSandboxStore.getState().clear(surface);
    });
    useLandingDraftStore.setState({ activeDraftId: draftId });
    const { auth, deps } = harness(
      {
        lists: [
          listOf(
            row({
              state: "awake",
              guestConfigured: false,
              failureCode: "SETTINGS_SYNC_FAILED",
            }),
          ),
        ],
      },
      true,
      1_000_000,
    );
    useStagedSandboxStore.getState().stage(surface, PERSONAL_NEW);
    const runs: Promise<void>[] = [];
    const firstAsk = openLandingStagedTerminal(
      surface,
      WINDOW_SURFACE_KEY,
      (key, fresh, request) => {
        runs.push(
          runStagedSandbox(key, fresh, request, {
            ...deps,
            userId: "user-a",
          }),
        );
      },
    );
    expect(firstAsk.kind).toBe("taken");
    await Promise.all(runs);
    const key = auth.requests[0]?.clientRequestId;
    expect(readTerminalRequest("user-a", draftId)?.clientRequestId).toBe(key);
    expect(readStagedSandbox(surface)?.failure?.kind).toBe("settings");

    const awakeAsk = openLandingStagedTerminal(
      surface,
      WINDOW_SURFACE_KEY,
      () => undefined,
    );
    expect(awakeAsk).toEqual({ kind: "awake", hostId: NEW_HOST_ID });
    await vi.waitFor(() => expect(locks.heldNames()).toEqual([]));

    useStagedSandboxStore.getState().clearAll();
    await useStagedSandboxStore.persist.rehydrate();
    const restored = renderHook(() =>
      useLandingReturnedSandbox(surface, draftId, true),
    );
    onTestFinished(() => {
      restored.unmount();
    });

    expect(readStagedSandbox(surface)).toBeNull();
    expect(readTerminalRequest("user-a", draftId)).toBeNull();
  });
});

describe("a repeated press that waits for its request while the cancelled run ends", () => {
  it("runs again on the same key", async () => {
    signIn();
    const { locks } = installLocks();
    const tab = tabSurfaceKey("new-terminal", "tab-rejoin-again");
    const first = Promise.withResolvers<SandboxCreateFetchResult>();
    let creates = 0;
    const { auth, deps } = harness(
      { createSandbox: () => (creates++ === 0 ? first.promise : LOST) },
      true,
      1_000_000,
    );
    useStagedSandboxStore
      .getState()
      .stage(tab, { ...PERSONAL_NEW, name: "rejoin-again" });
    const one = press(tab, "task-rejoin", deps, THIS_WINDOW);
    onTestFinished(async () => {
      first.resolve(LOST);
      await one;
      useStagedSandboxStore.getState().clear(tab);
    });
    await vi.waitFor(() => expect(auth.requests).toHaveLength(1));
    const key = auth.requests[0].clientRequestId;
    useStagedSandboxStore.getState().cancel(tab);
    await vi.waitFor(() =>
      expect(readTerminalRequest("user-a", tab)).toBeNull(),
    );

    const release = locks.holdGrants();
    onTestFinished(() => {
      release();
    });
    const two = press(tab, "task-rejoin", deps, THIS_WINDOW);
    // The first run ends while the second still waits for its request.
    first.resolve(LOST);
    await one;
    release();
    await two;

    expect(auth.requests.map((request) => request.clientRequestId)).toEqual([
      key,
      key,
    ]);
  });
});

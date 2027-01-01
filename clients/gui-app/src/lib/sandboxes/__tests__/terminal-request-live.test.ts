import {
  persistKey,
  recordMapStorageKey,
  STORE_KEYS,
} from "@/lib/persist/keys";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { openLandingStagedTerminal } from "@/components/composer/use-staged-sandbox-send";
import { useLandingReturnedSandbox } from "@/hooks/sandboxes/use-returned-sandbox-stage";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import {
  holdTerminalRequestLive,
  readTerminalRequest,
  swapTerminalRequest,
} from "@/lib/sandboxes/pending-stage-storage";
import {
  runStagedSandbox,
  stagedRunActive,
  type StagedSandboxRunDeps,
} from "@/lib/sandboxes/staged-sandbox-run";
import {
  holdHandoffOwner,
  ownerGoneOnUnmount,
  readStagedSandbox,
  stagedCreateNeedsFreshKey,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import {
  composerSurfaceKey,
  tabSurfaceKey,
} from "@/stores/host/surface-host-selection-store";
import {
  ACME_ACCOUNT,
  chooseAcme,
} from "@/hooks/sandboxes/__tests__/sandbox-payer-fixture";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import type { SandboxCreateFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { TeamEnvironmentFetchResult } from "@traycer-clients/shared/host-client/sandbox-secrets";
import {
  created,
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

/** Fake Web Locks, with every lock request recorded so a test can await or pause it. */
function installLocks() {
  const locks = installFakeWebLocks();
  const manager = navigator.locks;
  const original = manager.request.bind(manager);
  const recorded: Promise<unknown>[] = [];
  const traps: Array<{
    readonly match: (name: string) => boolean;
    readonly after: boolean;
    readonly requested: PromiseWithResolvers<void>;
    readonly release: PromiseWithResolvers<void>;
  }> = [];
  Object.defineProperty(manager, "request", {
    configurable: true,
    value: (
      name: string,
      second: unknown,
      third: unknown,
    ): Promise<unknown> => {
      const idx = traps.findIndex((trap) => trap.match(name));
      const trap = idx === -1 ? null : traps.splice(idx, 1)[0];
      const run = (): Promise<unknown> =>
        Promise.resolve(
          Reflect.apply(original, manager, [name, second, third]),
        );
      let promise: Promise<unknown>;
      if (trap === null) {
        promise = run();
      } else if (trap.after) {
        promise = run().then(async (value) => {
          trap.requested.resolve();
          await trap.release.promise;
          return value;
        });
      } else {
        trap.requested.resolve();
        promise = trap.release.promise.then(run);
      }
      recorded.push(promise);
      return promise;
    },
  });
  onTestFinished(() => {
    for (const trap of traps.splice(0)) trap.release.resolve();
    locks.releaseAll();
    locks.restore();
  });
  const addTrap = (match: (name: string) => boolean, after: boolean) => {
    const requested = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    traps.push({ match, after, requested, release });
    onTestFinished(() => {
      release.resolve();
    });
    return {
      requested: requested.promise,
      release: (): void => {
        release.resolve();
      },
    };
  };
  return {
    locks,
    mark: (): number => recorded.length,
    /** Pauses the next lock request matching `match` before it runs. */
    pauseNext: (match: (name: string) => boolean) => addTrap(match, false),
    /** Pauses the next lock request matching `match` after its callback ran, before it resolves. */
    pauseAfterNext: (match: (name: string) => boolean) => addTrap(match, true),
    /** Waits until every lock request started since `mark` (including follow-ups) has settled. */
    drainFrom: async (mark: number): Promise<void> => {
      let seen = mark;
      while (seen < recorded.length) {
        const batch = recorded.slice(seen);
        seen = recorded.length;
        await Promise.allSettled(batch);
      }
    },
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
  function draftTerminal(kind: string) {
    signIn();
    chooseAcme();
    const personalWins = kind === "replaced by Personal";
    const replaced = kind === "replaced" || personalWins;
    if (kind !== "legacy" && kind !== "matching" && !personalWins)
      useAccountContextStore.setState({
        accountContext: { type: "PERSONAL" },
      });
    const locks = installLocks();
    const surface = composerSurfaceKey("terminal-window");
    const drafts = useLandingDraftStore.getState();
    const anchor = "draft-saved";
    drafts.createDraftWithId(anchor, null);
    useLandingDraftStore.setState({ activeDraftId: anchor });
    const target = { ...PERSONAL_NEW, name: "kept-box" };
    const saved = { userId: "user-a", target, clientRequestId: "original" };
    const valid = {
      ...saved,
      createAccount: personalWins
        ? ({ type: "PERSONAL" } as const)
        : ACME_ACCOUNT,
    };
    const key = recordMapStorageKey(
      persistKey(STORE_KEYS.stagedSandboxSend),
      `terminal-request:user-a:${anchor}`,
    );
    const bad = kind === "broken" || replaced;
    const readable = kind === "legacy" ? saved : valid;
    const record = bad
      ? { ...saved, createAccount: { type: "TEAM" } }
      : readable;
    const raw = JSON.stringify(
      kind === "unreadable key" ? { ...valid, clientRequestId: 17 } : record,
    );
    localStorage.setItem(key, raw);
    const { auth, deps, directory } = harness(
      { createSandbox: () => LOST },
      true,
      1_000_000,
    );
    const store = useStagedSandboxStore.getState();
    store.stage(surface, target);
    onTestFinished(() => {
      directory.dispose();
      store.clear(surface);
      useLandingDraftStore.setState({
        drafts: drafts.drafts,
        activeDraftId: drafts.activeDraftId,
      });
      localStorage.removeItem(key);
    });
    const open = async () => {
      const runs: Promise<void>[] = [];
      const ask = openLandingStagedTerminal(
        surface,
        WINDOW_SURFACE_KEY,
        (id, fresh, request) => {
          runs.push(
            runStagedSandbox(id, fresh, request, {
              ...deps,
              userId: "user-a",
            }),
          );
        },
      );
      expect(ask.kind).toBe("taken");
      await Promise.all(runs);
    };
    return {
      auth,
      open,
      locks,
      valid,
      key,
      surface,
      raw,
      anchor,
      saved,
      replaced,
    };
  }

  it.each([
    "Acme",
    "unreadable key",
    "matching",
    "legacy",
    "broken",
    "replaced",
    "replaced by Personal",
  ])(
    "opens a terminal on the active draft with a saved request (%s)",
    async (kind) => {
      const {
        auth,
        open,
        locks,
        valid,
        key,
        surface,
        raw,
        anchor,
        saved,
        replaced,
      } = draftTerminal(kind);
      if (replaced) {
        const write = locks.pauseNext((name) => name === `traycer:${key}`);
        const pending = open();
        await Promise.race([
          write.requested,
          pending.then(() => {
            throw new Error("press stopped before writing");
          }),
        ]);
        localStorage.setItem(key, JSON.stringify(valid));
        write.release();
        await pending;
        expect(auth.requests).toEqual([]);
        expect(readTerminalRequest("user-a", anchor)).toEqual(valid);
      }
      await open();
      if (kind === "unreadable key") {
        expect(readStagedSandbox(surface)?.failure?.kind).toBe("refused");
        expect(auth.requests).toEqual([]);
        expect(localStorage.getItem(key)).toBe(raw);
        return;
      }
      if (replaced || kind === "Acme" || kind === "legacy") {
        expect(auth.requests).toEqual([]);
        const credits =
          kind === "legacy" || valid.createAccount.type === "PERSONAL"
            ? "your"
            : "Acme's";
        expect(readStagedSandbox(surface)?.failure).toMatchObject({
          message: `This sandbox was already requested and uses ${credits} credits. Open the terminal again to start it.`,
        });
        await open();
      }
      expect(auth.requests).toHaveLength(1);
      const bad = kind === "broken";
      const accountContext = bad ? { type: "PERSONAL" } : valid.createAccount;
      if (kind === "legacy")
        expect(auth.requests[0].accountContext).toBeUndefined();
      else expect(auth.requests[0].accountContext).toEqual(accountContext);
      if (bad) {
        expect(auth.requests[0].clientRequestId).not.toBe(
          saved.clientRequestId,
        );
        expect(readTerminalRequest("user-a", anchor)).toMatchObject({
          clientRequestId: auth.requests[0].clientRequestId,
          createAccount: accountContext,
        });
      } else
        expect(auth.requests[0].clientRequestId).toBe(saved.clientRequestId);
    },
  );

  it("declines a terminal press when the stored key now names another payer", async () => {
    signIn();
    installLocks();
    const tab = tabSurfaceKey("new-terminal", "changed-payer");
    const { auth, deps, directory } = harness(
      { createSandbox: () => LOST },
      true,
      1_000_000,
    );
    const stored = {
      userId: "user-a",
      target: { ...PERSONAL_NEW, name: "kept-box" },
      clientRequestId: "same-key",
      createAccount: { type: "TEAM", teamId: "acme" },
    } as const;
    expect(await swapTerminalRequest("user-a", tab, null, stored)).toBe(true);
    const store = useStagedSandboxStore.getState();
    store.stage(tab, stored.target);
    store.report(tab, {
      clientRequestId: stored.clientRequestId,
      createAccount: { type: "PERSONAL" },
    });
    onTestFinished(async () => {
      directory.dispose();
      store.clear(tab);
      await swapTerminalRequest("user-a", tab, stored, null);
    });
    await press(tab, "task", deps, THIS_WINDOW);
    expect.soft(auth.requests).toEqual([]);
    expect(readTerminalRequest("user-a", tab)).toEqual(stored);
  });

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

describe("a press superseded while waiting on its terminal request locks", () => {
  const target = { ...PERSONAL_NEW, name: "wait-target" };

  it("does not replace a saved create if only its payer changes while a fresh press waits to write", async () => {
    signIn();
    const tools = installLocks();
    const tab = tabSurfaceKey("new-terminal", "payer-during-write");
    const saved = {
      userId: "user-a",
      target,
      clientRequestId: "previous",
      createAccount: { type: "PERSONAL" },
    } as const;
    const changed = {
      ...saved,
      createAccount: { type: "TEAM", teamId: "acme" },
    } as const;
    const storageKey = recordMapStorageKey(
      persistKey(STORE_KEYS.stagedSandboxSend),
      `terminal-request:user-a:${tab}`,
    );
    expect(await swapTerminalRequest("user-a", tab, null, saved)).toBe(true);
    const { auth, deps, directory } = harness(
      { createSandbox: () => LOST },
      true,
      1_000_000,
    );
    const store = useStagedSandboxStore.getState();
    store.stage(tab, target);
    store.report(tab, {
      sendTaken: true,
      clientRequestId: saved.clientRequestId,
      createAccount: saved.createAccount,
    });
    onTestFinished(() => {
      directory.dispose();
      store.clear(tab);
      localStorage.removeItem(storageKey);
    });
    const write = tools.pauseNext((name) => name === `traycer:${storageKey}`);
    const pending = runStagedSandbox(
      tab,
      true,
      { taskId: "task", resume: false },
      { ...deps, userId: "user-a" },
    );
    await Promise.race([
      write.requested,
      pending.then(() => {
        throw new Error("Press ended before saving");
      }),
    ]);
    localStorage.setItem(storageKey, JSON.stringify(changed));
    write.release();
    await pending;
    expect(auth.requests).toEqual([]);
    expect(readTerminalRequest("user-a", tab)).toEqual(changed);
  });

  it("writes no orphaned request and stamps no refusal when pick replaces the stage during swapTerminalRequest", async () => {
    signIn();
    const tools = installLocks();
    const tab = tabSurfaceKey("new-terminal", "tab-pick-during-swap");
    const { auth, deps } = harness(
      { createSandbox: () => LOST },
      true,
      1_000_000,
    );
    useStagedSandboxStore.getState().stage(tab, target);
    onTestFinished(() => {
      useStagedSandboxStore.getState().clear(tab);
    });
    const writeTrap = tools.pauseNext(
      (name) => !name.startsWith("traycer:terminal-live:"),
    );

    const pending = press(tab, "task-pick-swap", deps, THIS_WINDOW);
    await writeTrap.requested;
    await useStagedSandboxStore
      .getState()
      .pick(tab, { ...target, name: "replacement-target" }, null);
    writeTrap.release();
    await pending;
    await vi.waitFor(() => expect(tools.locks.heldNames()).toEqual([]));

    expect(auth.requests).toEqual([]);
    expect(readTerminalRequest("user-a", tab)).toBeNull();
    expect(readStagedSandbox(tab)).toMatchObject({
      target: { kind: "new", name: "replacement-target" },
      failure: null,
    });
  });

  it("leaves storage empty when cancel lands while swapTerminalRequest waits for its write lock", async () => {
    signIn();
    const tools = installLocks();
    const tab = tabSurfaceKey("new-terminal", "tab-cancel-during-swap");
    const { auth, deps } = harness(
      { createSandbox: () => LOST },
      true,
      1_000_000,
    );
    useStagedSandboxStore.getState().stage(tab, target);
    onTestFinished(() => {
      useStagedSandboxStore.getState().clear(tab);
    });
    const writeTrap = tools.pauseNext(
      (name) => !name.startsWith("traycer:terminal-live:"),
    );

    const pending = press(tab, "task-cancel-swap", deps, THIS_WINDOW);
    await writeTrap.requested;
    const cancelMark = tools.mark();
    useStagedSandboxStore.getState().cancel(tab);
    // Cancel's retirement finishes while the press's write lock is still queued.
    await tools.settled(cancelMark);
    writeTrap.release();
    await pending;
    await vi.waitFor(() => expect(tools.locks.heldNames()).toEqual([]));

    expect(auth.requests).toEqual([]);
    expect(readTerminalRequest("user-a", tab)).toBeNull();
    expect(readStagedSandbox(tab)?.failure).toBeNull();
  });

  it("does not drop a newer run's live lock when an older holdTerminalRequestLive resolves late", async () => {
    signIn();
    const tools = installLocks();
    const surface = composerSurfaceKey("stale-live-window-surface");
    const drafts = useLandingDraftStore.getState();
    drafts.createDraftWithId("draft-stale-live", null);
    drafts.createDraftWithId("draft-fresh-live", null);
    onTestFinished(() => {
      useLandingDraftStore.setState({
        drafts: drafts.drafts,
        activeDraftId: drafts.activeDraftId,
      });
      useStagedSandboxStore.getState().clear(surface);
    });

    const staleLiveTrap = tools.pauseNext(
      (name) =>
        name.startsWith("traycer:terminal-live:") &&
        name.includes("draft-stale-live"),
    );
    const first = harness({ createSandbox: () => LOST }, true, 1_000_000);
    const secondAnswer = Promise.withResolvers<SandboxCreateFetchResult>();
    const second = harness(
      { createSandbox: () => secondAnswer.promise },
      true,
      1_000_000,
    );
    const runs: Promise<void>[] = [];
    onTestFinished(async () => {
      secondAnswer.resolve(LOST);
      await Promise.allSettled(runs);
    });

    useLandingDraftStore.setState({ activeDraftId: "draft-stale-live" });
    useStagedSandboxStore.getState().stage(surface, target);
    openLandingStagedTerminal(
      surface,
      WINDOW_SURFACE_KEY,
      (key, fresh, request) => {
        runs.push(
          runStagedSandbox(key, fresh, request, {
            ...first.deps,
            userId: "user-a",
          }),
        );
      },
    );
    await staleLiveTrap.requested;

    // Pick a replacement on Draft 2 and start a new live run while Press 1 is paused.
    await useStagedSandboxStore
      .getState()
      .pick(surface, { ...target, name: "fresh-live" }, null);
    useLandingDraftStore.setState({ activeDraftId: "draft-fresh-live" });
    openLandingStagedTerminal(
      surface,
      WINDOW_SURFACE_KEY,
      (key, fresh, request) => {
        runs.push(
          runStagedSandbox(key, fresh, request, {
            ...second.deps,
            userId: "user-a",
          }),
        );
      },
    );
    await vi.waitFor(() => expect(second.auth.requests).toHaveLength(1));

    // Unblock the stale press's live lock; Press 2's live lock must remain held.
    staleLiveTrap.release();
    await runs[0];

    expect(
      tools.locks
        .heldNames()
        .some(
          (name) =>
            name.startsWith("traycer:terminal-live:") &&
            name.includes("draft-fresh-live"),
        ),
    ).toBe(true);
    expect(
      tools.locks
        .heldNames()
        .some(
          (name) =>
            name.startsWith("traycer:terminal-live:") &&
            name.includes("draft-stale-live"),
        ),
    ).toBe(false);
    expect(first.auth.requests).toEqual([]);
    expect(readTerminalRequest("user-a", "draft-stale-live")).toBeNull();
  });
});

describe("Start Page anchor preservation, rejoin during prepareCreate, and terminal-then-send retirement", () => {
  it("keeps an inherited key anchored to Draft 1 across Cancel and switch to Draft 2, and retires Draft 1 on handoff", async () => {
    signIn();
    const { locks } = installLocks();
    const surface = composerSurfaceKey("inherited-reanchor-surface");
    const drafts = useLandingDraftStore.getState();
    drafts.createDraftWithId("draft-inherited-1", null);
    drafts.createDraftWithId("draft-inherited-2", null);
    const releaseOwner = holdHandoffOwner(
      surface,
      "draft-inherited-1",
      ownerGoneOnUnmount,
    );
    onTestFinished(() => {
      releaseOwner();
      useLandingDraftStore.setState({
        drafts: drafts.drafts,
        activeDraftId: drafts.activeDraftId,
      });
      useStagedSandboxStore.getState().clear(surface);
    });
    const saved = {
      target: { ...PERSONAL_NEW, name: "inherited-box" },
      clientRequestId: "key-inherited-d1",
      userId: "user-a",
    };
    expect(
      await swapTerminalRequest("user-a", "draft-inherited-1", null, saved),
    ).toBe(true);
    useLandingDraftStore.setState({ activeDraftId: "draft-inherited-1" });
    const restored = renderHook(() =>
      useLandingReturnedSandbox(surface, "draft-inherited-1", true),
    );
    onTestFinished(() => {
      restored.unmount();
    });
    expect(readStagedSandbox(surface)?.clientRequestId).toBe(
      saved.clientRequestId,
    );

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

    open();
    await vi.waitFor(() => expect(auth.requests).toHaveLength(1));
    expect(readStagedSandbox(surface)?.ownerId).toBe("draft-inherited-1");

    useLandingDraftStore.setState({ activeDraftId: "draft-inherited-2" });
    useStagedSandboxStore.getState().cancel(surface);
    open();
    expect(readStagedSandbox(surface)?.ownerId).toBe("draft-inherited-1");

    answer.resolve(created);
    await Promise.all(runs);
    await vi.waitFor(() =>
      expect(readTerminalRequest("user-a", "draft-inherited-1")).toBeNull(),
    );
    await vi.waitFor(() => expect(locks.heldNames()).toEqual([]));

    expect(readTerminalRequest("user-a", "draft-inherited-2")).toBeNull();
  });

  it("dispatches Create under Draft 2 without spurious refusal when rejoined during prepareCreate", async () => {
    signIn();
    const { locks } = installLocks();
    const surface = composerSurfaceKey("rejoin-prepare-create-surface");
    const drafts = useLandingDraftStore.getState();
    drafts.createDraftWithId("draft-prep-1", null);
    drafts.createDraftWithId("draft-prep-2", null);
    onTestFinished(() => {
      useLandingDraftStore.setState({
        drafts: drafts.drafts,
        activeDraftId: drafts.activeDraftId,
      });
      useStagedSandboxStore.getState().clear(surface);
    });
    useLandingDraftStore.setState({ activeDraftId: "draft-prep-1" });
    // A team create still waits for its environment inside prepareCreate.
    const environmentGate = Promise.withResolvers<TeamEnvironmentFetchResult>();
    const environmentAnswer = {
      kind: "ok" as const,
      environmentId: "env-acme",
    };
    const { auth, deps } = harness(
      { createSandbox: () => LOST },
      true,
      1_000_000,
    );
    const environmentSpy = vi
      .spyOn(auth, "getTeamEnvironment")
      .mockReturnValueOnce(environmentGate.promise);
    const runs: Promise<void>[] = [];
    onTestFinished(async () => {
      environmentGate.resolve(environmentAnswer);
      await Promise.allSettled(runs);
      environmentSpy.mockRestore();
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

    useStagedSandboxStore.getState().stage(surface, {
      ...PERSONAL_NEW,
      configuration: { kind: "team", teamId: "team-acme", teamName: "Acme" },
    });
    open();
    await vi.waitFor(() => expect(environmentSpy).toHaveBeenCalledTimes(1));
    const key = readStagedSandbox(surface)?.clientRequestId;
    if (!key) throw new Error("expected create key");

    useStagedSandboxStore.getState().cancel(surface);
    await vi.waitFor(() =>
      expect(readTerminalRequest("user-a", "draft-prep-1")).toBeNull(),
    );
    useLandingDraftStore.setState({ activeDraftId: "draft-prep-2" });
    open();
    await vi.waitFor(() =>
      expect(
        readTerminalRequest("user-a", "draft-prep-2")?.clientRequestId,
      ).toBe(key),
    );
    await vi.waitFor(() =>
      expect(readStagedSandbox(surface)?.phase).toBe("creating"),
    );

    expect(auth.requests).toEqual([]);
    environmentGate.resolve(environmentAnswer);
    await Promise.all(runs);
    await vi.waitFor(() => expect(locks.heldNames()).toEqual([]));

    expect(auth.requests.map((request) => request.clientRequestId)).toEqual([
      key,
    ]);
    expect(readStagedSandbox(surface)?.failure?.kind).not.toBe("refused");
    expect(readTerminalRequest("user-a", "draft-prep-1")).toBeNull();
    expect(readTerminalRequest("user-a", "draft-prep-2")?.clientRequestId).toBe(
      key,
    );
  });

  it.each(["handoff", "fail"] as const)(
    "retires a terminal-first saved request after Send takes the stage on %s",
    async (outcome) => {
      signIn();
      const { locks } = installLocks();
      const draftId = `draft-term-then-send-${outcome}`;
      const surface = composerSurfaceKey(`term-then-send-${outcome}`);
      const drafts = useLandingDraftStore.getState();
      drafts.createDraftWithId(draftId, null);
      const releaseOwner = holdHandoffOwner(
        surface,
        draftId,
        ownerGoneOnUnmount,
      );
      onTestFinished(() => {
        releaseOwner();
        useLandingDraftStore.setState({
          drafts: drafts.drafts,
          activeDraftId: drafts.activeDraftId,
        });
        useStagedSandboxStore.getState().clear(surface);
      });
      useLandingDraftStore.setState({ activeDraftId: draftId });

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
      useStagedSandboxStore.getState().stage(surface, PERSONAL_NEW);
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
      await vi.waitFor(() => expect(auth.requests).toHaveLength(1));
      const key = auth.requests[0].clientRequestId;
      expect(readTerminalRequest("user-a", draftId)?.clientRequestId).toBe(key);

      // User presses Send while the terminal-first create is running.
      useStagedSandboxStore
        .getState()
        .report(surface, { ownerId: draftId, sendTaken: true });

      answer.resolve(
        outcome === "handoff" ? created : refusal(502, "provider_failed"),
      );
      await Promise.all(runs);
      await vi.waitFor(
        () => expect(readTerminalRequest("user-a", draftId)).toBeNull(),
        { timeout: 1_000 },
      );
      await vi.waitFor(() => expect(locks.heldNames()).toEqual([]));
    },
  );
});

describe("concurrent double-click rejoins, live-hold leases, and pre-entry Cancel + re-press", () => {
  const target = { ...PERSONAL_NEW, name: "rejoin-double-target" };

  async function cancelledLiveRunOnTab(name: string) {
    signIn();
    const tools = installLocks();
    const tab = tabSurfaceKey("new-terminal", name);
    const answer = Promise.withResolvers<SandboxCreateFetchResult>();
    const a = harness({ createSandbox: () => answer.promise }, true, 1_000_000);
    useStagedSandboxStore.getState().stage(tab, target);
    const first = press(tab, "task-double", a.deps, THIS_WINDOW);
    onTestFinished(async () => {
      answer.resolve(LOST);
      await first;
      useStagedSandboxStore.getState().clear(tab);
    });
    await vi.waitFor(() => expect(a.auth.requests).toHaveLength(1));
    const key = a.auth.requests[0].clientRequestId;
    if (!key) throw new Error("expected a terminal create key");
    useStagedSandboxStore.getState().cancel(tab);
    await vi.waitFor(() =>
      expect(readTerminalRequest("user-a", tab)).toBeNull(),
    );
    await vi.waitFor(() => expect(tools.locks.heldNames()).toEqual([]));
    return { tools, tab, key, a };
  }

  it("keeps the saved key and live lock when a double-click rejoin lands after Click 1 wrote K1", async () => {
    const { tools, tab, key, a } = await cancelledLiveRunOnTab(
      "tab-double-rejoin-after-write",
    );
    const afterWrite = tools.pauseAfterNext(
      (name) => !name.startsWith("traycer:terminal-live:"),
    );

    const click1 = press(tab, "task-double", a.deps, THIS_WINDOW);
    await afterWrite.requested;
    const click2 = press(tab, "task-double", a.deps, THIS_WINDOW);
    const mark = tools.mark();
    afterWrite.release();
    await Promise.all([click1, click2]);
    await tools.drainFrom(mark);

    expect(readStagedSandbox(tab)?.phase).toBe("creating");
    expect(readTerminalRequest("user-a", tab)?.clientRequestId).toBe(key);
    expect(
      tools.locks
        .heldNames()
        .some(
          (name) =>
            name.startsWith("traycer:terminal-live:") &&
            name.includes("tab-double-rejoin-after-write"),
        ),
    ).toBe(true);
  });

  it("keeps the live lock held against another window when a double-click rejoin lands before Click 1 writes", async () => {
    const { tools, tab, key, a } = await cancelledLiveRunOnTab(
      "tab-double-rejoin-before-write",
    );
    const beforeWrite = tools.pauseNext(
      (name) => !name.startsWith("traycer:terminal-live:"),
    );

    const click1 = press(tab, "task-double", a.deps, THIS_WINDOW);
    await beforeWrite.requested;
    const click2 = press(tab, "task-double", a.deps, THIS_WINDOW);
    const mark = tools.mark();
    beforeWrite.release();
    await Promise.all([click1, click2]);
    await tools.drainFrom(mark);

    expect(readStagedSandbox(tab)?.phase).toBe("creating");
    expect(readTerminalRequest("user-a", tab)?.clientRequestId).toBe(key);
    expect(
      tools.locks
        .heldNames()
        .some(
          (name) =>
            name.startsWith("traycer:terminal-live:") &&
            name.includes("tab-double-rejoin-before-write"),
        ),
    ).toBe(true);

    // Another window picking another host cannot retire K1 while Run 1 is live.
    const b = await openWindow();
    const picker = renderHook(() => b.returned.useTaskTerminalRequest(tab));
    onTestFinished(() => {
      picker.unmount();
    });
    const pickMark = tools.mark();
    await b.staged.useStagedSandboxStore
      .getState()
      .pick(tab, { ...target, name: "other-host" }, null);
    await tools.settled(pickMark);
    expect(readTerminalRequest("user-a", tab)?.clientRequestId).toBe(key);
  });

  it("transfers live-hold release ownership to the adopting caller", async () => {
    signIn();
    const { locks } = installLocks();
    const tab = tabSurfaceKey("new-terminal", "tab-live-lease");

    const releaseFirst = await holdTerminalRequestLive({
      surfaceKey: tab,
      userId: "user-a",
      anchor: tab,
      owner: "key-lease",
      isCurrent: () => true,
    });
    expect(releaseFirst).not.toBeNull();
    const releaseAdopter = await holdTerminalRequestLive({
      surfaceKey: tab,
      userId: "user-a",
      anchor: tab,
      owner: "key-lease",
      isCurrent: () => true,
    });
    expect(releaseAdopter).not.toBeNull();

    // Prior caller releasing cannot drop the adopted hold.
    await releaseFirst?.();
    expect(
      locks
        .heldNames()
        .some(
          (name) =>
            name.startsWith("traycer:terminal-live:") &&
            name.includes("tab-live-lease"),
        ),
    ).toBe(true);

    // Adopter releasing drops it cleanly.
    await releaseAdopter?.();
    expect(locks.heldNames()).toEqual([]);
  });

  it.each(["write-lock", "live-lock"] as const)(
    "completes Press 2 without refusal or leaked live lock when Cancel and Press 2 run while Press 1 awaits %s",
    async (pauseKind) => {
      signIn();
      const tools = installLocks();
      const tab = tabSurfaceKey(
        "new-terminal",
        `tab-cancel-repress-${pauseKind}`,
      );
      const first = harness({ createSandbox: () => LOST }, true, 1_000_000);
      const answer2 = Promise.withResolvers<SandboxCreateFetchResult>();
      const second = harness(
        { createSandbox: () => answer2.promise },
        true,
        1_000_000,
      );
      useStagedSandboxStore.getState().stage(tab, target);
      onTestFinished(() => {
        answer2.resolve(LOST);
        useStagedSandboxStore.getState().clear(tab);
      });

      const trap = tools.pauseNext((name) =>
        pauseKind === "live-lock"
          ? name.startsWith("traycer:terminal-live:")
          : !name.startsWith("traycer:terminal-live:"),
      );
      const press1 = press(tab, "task-pre-entry", first.deps, THIS_WINDOW);
      await trap.requested;
      expect(stagedRunActive(tab)).toBe(true);
      const k1 = readStagedSandbox(tab)?.clientRequestId;
      if (!k1) throw new Error("expected create key from Press 1");

      // Cancel while Press 1 has not entered `running`, then press again.
      useStagedSandboxStore.getState().cancel(tab);
      const press2 = press(tab, "task-pre-entry", second.deps, THIS_WINDOW);
      await vi.waitFor(() =>
        expect(readTerminalRequest("user-a", tab)?.clientRequestId).toBe(k1),
      );

      // Unblock Press 1's stale lock and let both finish.
      const mark = tools.mark();
      trap.release();
      await press1;
      answer2.resolve(LOST);
      await press2;
      await tools.drainFrom(mark);

      expect(first.auth.requests).toEqual([]);
      expect(
        second.auth.requests.map((request) => request.clientRequestId),
      ).toEqual([k1]);
      const stageAfter = readStagedSandbox(tab);
      expect(stageAfter?.failure?.kind).not.toBe("refused");
      expect(stageAfter !== null && stagedCreateNeedsFreshKey(stageAfter)).toBe(
        false,
      );
      await vi.waitFor(() => expect(tools.locks.heldNames()).toEqual([]), {
        timeout: 1_000,
      });

      // No live lock leaked: another window can immediately retire the saved record.
      const saved = readTerminalRequest("user-a", tab);
      expect(saved?.clientRequestId).toBe(k1);
      expect(await swapTerminalRequest("user-a", tab, saved, null)).toBe(true);
      expect(readTerminalRequest("user-a", tab)).toBeNull();
    },
  );
});

describe("replacement press while superseded run is in flight and cross-draft Send takeover", () => {
  it("runs a replacement press after pick while the superseded run's Create is still in flight, and keeps its live hold when the old run finishes", async () => {
    signIn();
    const tools = installLocks();
    const tab = tabSurfaceKey("new-terminal", "tab-pick-while-live-creating");
    const answer1 = Promise.withResolvers<SandboxCreateFetchResult>();
    const first = harness(
      { createSandbox: () => answer1.promise },
      true,
      1_000_000,
    );
    const answer2 = Promise.withResolvers<SandboxCreateFetchResult>();
    const second = harness(
      { createSandbox: () => answer2.promise },
      true,
      1_000_000,
    );
    useStagedSandboxStore
      .getState()
      .stage(tab, { ...PERSONAL_NEW, name: "first-target" });
    const run1 = press(tab, "task-replace", first.deps, THIS_WINDOW);
    let run2: Promise<void> = Promise.resolve();
    onTestFinished(async () => {
      answer1.resolve(LOST);
      answer2.resolve(LOST);
      await Promise.allSettled([run1, run2]);
      useStagedSandboxStore.getState().clear(tab);
    });
    await vi.waitFor(() => expect(first.auth.requests).toHaveLength(1));
    const k1 = first.auth.requests[0].clientRequestId;
    if (!k1) throw new Error("expected first create key");

    // Pick a replacement target while Run 1's Create is still in flight.
    await useStagedSandboxStore
      .getState()
      .pick(tab, { ...PERSONAL_NEW, name: "second-target" }, null);
    await vi.waitFor(() =>
      expect(readTerminalRequest("user-a", tab)).toBeNull(),
    );
    await vi.waitFor(() => expect(tools.locks.heldNames()).toEqual([]));

    // Press Open terminal on Target 2: must not wedge behind Run 1 in `running`.
    run2 = press(tab, "task-replace", second.deps, THIS_WINDOW);
    await vi.waitFor(() => expect(second.auth.requests).toHaveLength(1), {
      timeout: 1_000,
    });
    const k2 = second.auth.requests[0].clientRequestId;
    expect(k2).toBeTruthy();
    expect(k2).not.toBe(k1);
    expect(readTerminalRequest("user-a", tab)?.clientRequestId).toBe(k2);

    // Run 1 finishes afterward: must not clear Run 2 from `running` or drop its live lock.
    answer1.resolve(LOST);
    await run1;
    expect(stagedRunActive(tab)).toBe(true);
    expect(
      tools.locks
        .heldNames()
        .some(
          (name) =>
            name.startsWith("traycer:terminal-live:") &&
            name.includes("tab-pick-while-live-creating"),
        ),
    ).toBe(true);

    const b = await openWindow();
    const picker = renderHook(() => b.returned.useTaskTerminalRequest(tab));
    onTestFinished(() => {
      picker.unmount();
    });
    const pickMark = tools.mark();
    await b.staged.useStagedSandboxStore
      .getState()
      .pick(tab, { ...PERSONAL_NEW, name: "other-window-pick" }, null);
    await tools.settled(pickMark);
    expect(readTerminalRequest("user-a", tab)?.clientRequestId).toBe(k2);
  });

  it.each(["handoff", "fail"] as const)(
    "keeps Draft 1's anchor when Draft 2 takes Send during acquireRunEntry, dispatches K1, and retires Draft 1 on %s",
    async (outcome) => {
      signIn();
      const tools = installLocks();
      const draft1 = `draft-send-lock-1-${outcome}`;
      const draft2 = `draft-send-lock-2-${outcome}`;
      const surface = composerSurfaceKey(`send-lock-${outcome}`);
      const drafts = useLandingDraftStore.getState();
      drafts.createDraftWithId(draft1, null);
      drafts.createDraftWithId(draft2, null);
      const releaseOwner = holdHandoffOwner(
        surface,
        draft2,
        ownerGoneOnUnmount,
      );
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
        releaseOwner();
        useLandingDraftStore.setState({
          drafts: drafts.drafts,
          activeDraftId: drafts.activeDraftId,
        });
        useStagedSandboxStore.getState().clear(surface);
      });

      useLandingDraftStore.setState({ activeDraftId: draft1 });
      useStagedSandboxStore.getState().stage(surface, PERSONAL_NEW);
      const writeTrap = tools.pauseNext(
        (name) => !name.startsWith("traycer:terminal-live:"),
      );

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
      await writeTrap.requested;

      // Draft 2 takes Send via `report({ ownerId: draft2, sendTaken: true })` while Run 1 awaits lock.
      useStagedSandboxStore
        .getState()
        .report(surface, { ownerId: draft2, sendTaken: true });
      writeTrap.release();

      await vi.waitFor(() => expect(auth.requests).toHaveLength(1), {
        timeout: 1_000,
      });
      const k1 = auth.requests[0].clientRequestId;
      expect(readTerminalRequest("user-a", draft1)?.clientRequestId).toBe(k1);

      answer.resolve(
        outcome === "handoff" ? created : refusal(502, "provider_failed"),
      );
      await Promise.all(runs);
      await vi.waitFor(
        () => expect(readTerminalRequest("user-a", draft1)).toBeNull(),
        { timeout: 1_000 },
      );
      expect(readTerminalRequest("user-a", draft2)).toBeNull();
      await vi.waitFor(() => expect(tools.locks.heldNames()).toEqual([]));
    },
  );

  it.each(["handoff", "fail"] as const)(
    "retires Draft 1's restored saved request when Draft 2 takes Send from staged phase and finishes with %s",
    async (outcome) => {
      signIn();
      const tools = installLocks();
      const draft1 = `draft-restored-send-1-${outcome}`;
      const draft2 = `draft-restored-send-2-${outcome}`;
      const surface = composerSurfaceKey(`restored-send-${outcome}`);
      const drafts = useLandingDraftStore.getState();
      drafts.createDraftWithId(draft1, null);
      drafts.createDraftWithId(draft2, null);
      const releaseOwner = holdHandoffOwner(
        surface,
        draft2,
        ownerGoneOnUnmount,
      );
      onTestFinished(() => {
        releaseOwner();
        useLandingDraftStore.setState({
          drafts: drafts.drafts,
          activeDraftId: drafts.activeDraftId,
        });
        useStagedSandboxStore.getState().clear(surface);
      });

      const saved = {
        target: { ...PERSONAL_NEW, name: `restored-d1-${outcome}` },
        clientRequestId: `key-restored-d1-${outcome}`,
        userId: "user-a",
      };
      expect(await swapTerminalRequest("user-a", draft1, null, saved)).toBe(
        true,
      );
      useStagedSandboxStore.getState().stage(surface, saved.target);
      useStagedSandboxStore.getState().report(surface, {
        ownerId: draft1,
        clientRequestId: saved.clientRequestId,
        keptCreateRequestId: saved.clientRequestId,
      });

      // Draft 2 takes the staged request for Send and runs it.
      const { auth, deps } = harness(
        {
          createSandbox: () =>
            outcome === "handoff" ? created : refusal(502, "provider_failed"),
        },
        true,
        1_000_000,
      );
      useStagedSandboxStore
        .getState()
        .report(surface, { ownerId: draft2, sendTaken: true });
      await runStagedSandbox(
        surface,
        false,
        { taskId: null, resume: false },
        { ...deps, userId: "user-a" },
      );

      expect(auth.requests.map((request) => request.clientRequestId)).toEqual([
        saved.clientRequestId,
      ]);
      await vi.waitFor(
        () => expect(readTerminalRequest("user-a", draft1)).toBeNull(),
        { timeout: 1_000 },
      );
      expect(readTerminalRequest("user-a", draft2)).toBeNull();
      await vi.waitFor(() => expect(tools.locks.heldNames()).toEqual([]));
    },
  );
});

describe("stale remembered terminal anchor pruning after non-installed Cancel", () => {
  it.each(["before-cancel", "after-cancel"] as const)(
    "re-anchors to Draft 2 when another window retires an inherited Draft 1 key %s",
    async (retireTiming) => {
      signIn();
      const { locks } = installLocks();
      const draft1 = `draft-stale-anchor-1-${retireTiming}`;
      const draft2 = `draft-stale-anchor-2-${retireTiming}`;
      const surface = composerSurfaceKey(`stale-anchor-${retireTiming}`);
      const drafts = useLandingDraftStore.getState();
      drafts.createDraftWithId(draft1, null);
      drafts.createDraftWithId(draft2, null);
      onTestFinished(() => {
        useLandingDraftStore.setState({
          drafts: drafts.drafts,
          activeDraftId: drafts.activeDraftId,
        });
        useStagedSandboxStore.getState().clear(surface);
      });

      const saved = {
        target: { ...PERSONAL_NEW, name: `inherited-${retireTiming}` },
        clientRequestId: `key-inherited-${retireTiming}`,
        userId: "user-a",
      };
      expect(await swapTerminalRequest("user-a", draft1, null, saved)).toBe(
        true,
      );
      useLandingDraftStore.setState({ activeDraftId: draft1 });
      const restored = renderHook(() =>
        useLandingReturnedSandbox(surface, draft1, true),
      );
      onTestFinished(() => {
        restored.unmount();
      });
      expect(readStagedSandbox(surface)?.clientRequestId).toBe(
        saved.clientRequestId,
      );

      // Window A presses on Draft 1 (remembering { K1, draft1 }) and fails with network-error.
      const first = harness({ createSandbox: () => LOST }, true, 1_000_000);
      const runs1: Promise<void>[] = [];
      const firstAsk = openLandingStagedTerminal(
        surface,
        WINDOW_SURFACE_KEY,
        (key, fresh, request) => {
          runs1.push(
            runStagedSandbox(key, fresh, request, {
              ...first.deps,
              userId: "user-a",
            }),
          );
        },
      );
      expect(firstAsk.kind).toBe("taken");
      await Promise.all(runs1);
      await vi.waitFor(() => expect(locks.heldNames()).toEqual([]));
      expect(first.auth.requests.map((r) => r.clientRequestId)).toEqual([
        saved.clientRequestId,
      ]);

      // Retire K1 from draft1 either before or after Window A clicks Cancel.
      if (retireTiming === "before-cancel") {
        expect(await swapTerminalRequest("user-a", draft1, saved, null)).toBe(
          true,
        );
        useStagedSandboxStore.getState().cancel(surface);
      } else {
        useStagedSandboxStore.getState().cancel(surface);
        expect(await swapTerminalRequest("user-a", draft1, saved, null)).toBe(
          true,
        );
      }
      expect(readTerminalRequest("user-a", draft1)).toBeNull();

      // Switch to Draft 2 and press Open terminal: must save under Draft 2, not Draft 1.
      useLandingDraftStore.setState({ activeDraftId: draft2 });
      const second = harness({ createSandbox: () => LOST }, true, 1_000_000);
      const runs2: Promise<void>[] = [];
      const secondAsk = openLandingStagedTerminal(
        surface,
        WINDOW_SURFACE_KEY,
        (key, fresh, request) => {
          runs2.push(
            runStagedSandbox(key, fresh, request, {
              ...second.deps,
              userId: "user-a",
            }),
          );
        },
      );
      expect(secondAsk.kind).toBe("taken");
      await Promise.all(runs2);
      await vi.waitFor(() => expect(locks.heldNames()).toEqual([]));

      expect(readStagedSandbox(surface)?.ownerId).toBe(draft2);
      expect(readTerminalRequest("user-a", draft2)?.clientRequestId).toBe(
        saved.clientRequestId,
      );
      expect(readTerminalRequest("user-a", draft1)).toBeNull();
    },
  );

  it("re-anchors to Draft 2 when Cancel and Draft 2 press land while Draft 1 awaits holdTerminalRequestLive", async () => {
    signIn();
    const tools = installLocks();
    const draft1 = "draft-cancel-live-wait-1";
    const draft2 = "draft-cancel-live-wait-2";
    const surface = composerSurfaceKey("cancel-live-wait-reanchor");
    const drafts = useLandingDraftStore.getState();
    drafts.createDraftWithId(draft1, null);
    drafts.createDraftWithId(draft2, null);
    const releaseOwner = holdHandoffOwner(surface, draft2, ownerGoneOnUnmount);
    const first = harness({ createSandbox: () => LOST }, true, 1_000_000);
    const answer2 = Promise.withResolvers<SandboxCreateFetchResult>();
    const second = harness(
      { createSandbox: () => answer2.promise },
      true,
      1_000_000,
    );
    const runs: Promise<void>[] = [];
    onTestFinished(async () => {
      answer2.resolve(LOST);
      await Promise.allSettled(runs);
      releaseOwner();
      useLandingDraftStore.setState({
        drafts: drafts.drafts,
        activeDraftId: drafts.activeDraftId,
      });
      useStagedSandboxStore.getState().clear(surface);
    });

    useLandingDraftStore.setState({ activeDraftId: draft1 });
    useStagedSandboxStore.getState().stage(surface, PERSONAL_NEW);
    const liveTrap = tools.pauseNext(
      (name) =>
        name.startsWith("traycer:terminal-live:") && name.includes(draft1),
    );

    const ask1 = openLandingStagedTerminal(
      surface,
      WINDOW_SURFACE_KEY,
      (key, fresh, request) => {
        runs.push(
          runStagedSandbox(key, fresh, request, {
            ...first.deps,
            userId: "user-a",
          }),
        );
      },
    );
    expect(ask1.kind).toBe("taken");
    await liveTrap.requested;
    const k1 = readStagedSandbox(surface)?.clientRequestId;
    if (!k1) throw new Error("expected create key from Draft 1 press");

    // Cancel before Press 1 acquires its live lock, switch to Draft 2, and press Open terminal.
    useStagedSandboxStore.getState().cancel(surface);
    useLandingDraftStore.setState({ activeDraftId: draft2 });
    const ask2 = openLandingStagedTerminal(
      surface,
      WINDOW_SURFACE_KEY,
      (key, fresh, request) => {
        runs.push(
          runStagedSandbox(key, fresh, request, {
            ...second.deps,
            userId: "user-a",
          }),
        );
      },
    );
    expect(ask2.kind).toBe("taken");
    await vi.waitFor(() => expect(second.auth.requests).toHaveLength(1), {
      timeout: 1_000,
    });

    expect(second.auth.requests[0]?.clientRequestId).toBe(k1);
    expect(readTerminalRequest("user-a", draft2)?.clientRequestId).toBe(k1);
    expect(readTerminalRequest("user-a", draft1)).toBeNull();

    // Resolving Press 1 afterward must not touch Draft 2's saved request or remembered anchor.
    liveTrap.release();
    await runs[0];
    expect(first.auth.requests).toEqual([]);
    expect(readTerminalRequest("user-a", draft2)?.clientRequestId).toBe(k1);
    expect(readTerminalRequest("user-a", draft1)).toBeNull();

    // Completing Press 2 cleanly retires Draft 2's saved request.
    answer2.resolve(created);
    await runs[1];
    await vi.waitFor(
      () => expect(readTerminalRequest("user-a", draft2)).toBeNull(),
      { timeout: 1_000 },
    );
    expect(readTerminalRequest("user-a", draft1)).toBeNull();
    await vi.waitFor(() => expect(tools.locks.heldNames()).toEqual([]));
  });
});

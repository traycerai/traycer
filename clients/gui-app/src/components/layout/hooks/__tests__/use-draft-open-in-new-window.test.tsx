/**
 * `useDraftOpenInNewWindowFlow` - the draft-move sibling of
 * `use-epic-open-in-new-window-t10-adapter.test.tsx`, driven the same way
 * (a real `useTabsStore`/`useLandingDraftStore`, a controllable
 * `DesktopWindowsBridge`, the real hook rendered via `RouterProvider`), but
 * without the epic flow's ownership/split-adapter machinery - a draft has no
 * ownership registry and no unsynced-edits gate. `landing-image-move.ts` is
 * mocked (`vi.mock`) so this suite never touches IndexedDB; that module's
 * own contract is covered separately in
 * `src/lib/composer/__tests__/landing-image-move.test.ts`.
 */
import { useEffect, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  useDraftOpenInNewWindowFlow,
  type DraftNewWindowFlow,
} from "@/components/layout/hooks/use-draft-open-in-new-window";
import { openLandingStagedTerminal } from "@/components/composer/use-staged-sandbox-send";
import { draftPathname } from "@/lib/routes";
import type {
  DesktopOpenDraftInNewWindowResult,
  DesktopOwnershipClaimResult,
  DesktopPerWindowSnapshot,
  DesktopWindowsBridge,
} from "@/lib/windows/types";
import {
  discardDraftImageHandoff,
  draftHasIngestingImages,
  stageDraftImageHandoff,
} from "@/lib/composer/landing-image-move";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import type { LandingDraftIntro } from "@/stores/home/landing-draft-intro";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import {
  composerSurfaceKey,
  landingDraftOwnSurfaceKey,
} from "@/stores/host/surface-host-selection-store";
import { useTabsStore } from "@/stores/tabs/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import type { TabRef } from "@/stores/tabs/types";
import type { StoredReturnedSandbox } from "@/lib/sandboxes/returned-sandbox";
import { sandboxMutationKeys } from "@/lib/query-keys";
import {
  created,
  deferredCreateHarness,
  PERSONAL_NEW,
} from "@/lib/sandboxes/__tests__/staged-sandbox-run-harness";

vi.mock("@/lib/composer/landing-image-move", () => ({
  draftImageHashes: vi.fn(() => []),
  draftHasIngestingImages: vi.fn(() => false),
  stageDraftImageHandoff: vi.fn(() => Promise.resolve()),
  discardDraftImageHandoff: vi.fn(() => Promise.resolve()),
  adoptDraftImageHandoff: vi.fn(() => Promise.resolve()),
}));

function emptySnapshot(): DesktopPerWindowSnapshot {
  return {
    epicTabs: [],
    activeTabId: null,
    canvasByTabId: {},
    landingDrafts: [],
    activeLandingDraftId: null,
    tabStripLayout: null,
    activeRoute: null,
  };
}

/** Base bridge surface the draft flow never reads (ownership/perWindowState/
 * authSession/requestOpenEpicInNewWindow) - present only to satisfy the
 * `DesktopWindowsBridge` type. */
function baseBridgeFields(): Omit<
  DesktopWindowsBridge,
  "windowId" | "requestOpenDraftInNewWindow"
> {
  const claimResult: DesktopOwnershipClaimResult = { ok: true };
  return {
    list: () => Promise.resolve([]),
    onChange: () => ({ dispose: () => undefined }),
    requestNew: () => Promise.resolve(),
    requestFocus: () => Promise.resolve(),
    requestClose: () => Promise.resolve(),
    requestOpenEpicInNewWindow: () =>
      Promise.reject(new Error("not used by the draft move flow")),
    ownership: {
      snapshot: () => Promise.resolve([]),
      claim: () => Promise.resolve(claimResult),
      release: () => Promise.resolve(),
      onChange: () => ({ dispose: () => undefined }),
    },
    perWindowState: {
      get: () => Promise.resolve(emptySnapshot()),
      update: () => Promise.resolve(),
      onChange: () => ({ dispose: () => undefined }),
    },
    authSession: {
      get: () =>
        Promise.resolve({
          status: "signed-out",
          token: null,
          profile: null,
          credentialVersion: 0,
        }),
      set: () =>
        Promise.resolve({ outcome: "accepted" as const, credentialVersion: 0 }),
      onChange: () => ({ dispose: () => undefined }),
    },
  };
}

/** An older-shell double: no `requestOpenDraftInNewWindow` at all, mirroring
 * a preload built before draft moves existed. */
function buildBridgeWithoutDraftMove(): DesktopWindowsBridge {
  return { windowId: "window-a", ...baseBridgeFields() };
}

interface ControllableDraftMoveBridge {
  readonly bridge: DesktopWindowsBridge;
  readonly requestedDraftIds: string[];
  readonly returnedSandboxesAtRequest: Array<StoredReturnedSandbox | null>;
  resolve(result: DesktopOpenDraftInNewWindowResult): void;
}

function buildControllableDraftMoveBridge(): ControllableDraftMoveBridge {
  const requestedDraftIds: string[] = [];
  const returnedSandboxesAtRequest: Array<StoredReturnedSandbox | null> = [];
  let resolveLatest:
    | ((result: DesktopOpenDraftInNewWindowResult) => void)
    | null = null;
  const bridge: DesktopWindowsBridge = {
    windowId: "window-a",
    ...baseBridgeFields(),
    requestOpenDraftInNewWindow: (draftId: string) => {
      requestedDraftIds.push(draftId);
      returnedSandboxesAtRequest.push(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === draftId)?.returnedSandbox ??
          null,
      );
      return new Promise<DesktopOpenDraftInNewWindowResult>((resolve) => {
        resolveLatest = resolve;
      });
    },
  };
  return {
    bridge,
    requestedDraftIds,
    returnedSandboxesAtRequest,
    resolve: (result) => resolveLatest?.(result),
  };
}

/** Seeds a real draft (landing-draft store) that is also present as an
 * ordinary tab-strip item (tabs store) - the tab strip presence is what lets
 * `tabCommandCoordinator.closeRefAfterConfirmed` actually remove it; a ref
 * absent from the strip is a no-op close. */
function seedDraftTab(draftId: string): void {
  useLandingDraftStore.getState().createDraftWithId(draftId, null);
  const ref: TabRef = { kind: "draft", id: draftId };
  useTabsStore.setState({
    version: 2,
    items: [{ kind: "tab", id: `tab:draft:${draftId}`, ref }],
    activeItemId: `tab:draft:${draftId}`,
    stripOrder: [ref],
    systemTabs: { history: null, settings: null },
  });
}

/** A New task draft's marker. */
const TASK_INTRO: LandingDraftIntro = {
  kind: "task",
  environment: {
    id: "personal",
    bucket: "personal",
    ownerId: null,
    hostId: null,
  },
  badgeColor: null,
  openedAt: 1,
  accountId: null,
  hostId: null,
};

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

let flowRef: DraftNewWindowFlow | null = null;

function FlowHarness({
  bridge,
}: {
  readonly bridge: DesktopWindowsBridge | null;
}): ReactNode {
  const flow = useDraftOpenInNewWindowFlow(bridge);
  useEffect(() => {
    flowRef = flow;
  });
  return null;
}

// Return type inferred: naming `createRouter`'s concrete RouterCore
// instantiation here would only restate the library's generics.
function renderFlow(bridge: DesktopWindowsBridge | null, initialRoute: string) {
  const rootRoute = createRootRoute({
    component: () => <FlowHarness bridge={bridge} />,
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: [initialRoute] }),
  });
  render(<RouterProvider router={router} />);
  return router;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe("useDraftOpenInNewWindowFlow", () => {
  beforeEach(() => {
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    useStagedSandboxStore.setState({ bySurface: {} });
    flowRef = null;
    vi.clearAllMocks();
    // `clearAllMocks` clears calls, not implementations - a test that arms the
    // ingest barrier has to be un-armed explicitly or it leaks forward.
    vi.mocked(draftHasIngestingImages).mockReturnValue(false);
  });

  afterEach(() => {
    cleanup();
    draftRuntimeRegistry.resetForTesting();
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    useStagedSandboxStore.setState({ bySurface: {} });
  });

  it("no-ops - no IPC call, no image staging, no store mutation - when the bridge lacks requestOpenDraftInNewWindow", async () => {
    seedDraftTab("draft-a");
    const bridge = buildBridgeWithoutDraftMove();
    renderFlow(bridge, draftPathname("draft-a"));
    await flush();

    act(() => {
      flowRef?.requestOpenInNewWindow({ draftId: "draft-a" });
    });
    await flush();

    expect(vi.mocked(stageDraftImageHandoff)).not.toHaveBeenCalled();
    expect(vi.mocked(discardDraftImageHandoff)).not.toHaveBeenCalled();
    expect(useLandingDraftStore.getState().drafts.map((d) => d.id)).toEqual([
      "draft-a",
    ]);
    expect(useTabsStore.getState().items).toEqual([
      {
        kind: "tab",
        id: "tab:draft:draft-a",
        ref: { kind: "draft", id: "draft-a" },
      },
    ]);
  });

  it.each(["window composer", "setup draft"])(
    "moves a pending create key from the %s and leaves its sandbox alone",
    async (surface) => {
      const draftId = surface === "setup draft" ? "draft-own-move" : "draft-b";
      seedDraftTab(draftId);
      const windows = buildControllableDraftMoveBridge();
      const surfaceKey =
        surface === "setup draft"
          ? landingDraftOwnSurfaceKey(draftId)
          : composerSurfaceKey(windows.bridge.windowId);
      const pending = deferredCreateHarness(Date.now(), "creating");
      const stop = vi.spyOn(pending.auth, "runSandboxVerb");
      const { runStagedSandbox: runActual } = await vi.importActual<
        typeof import("@/lib/sandboxes/staged-sandbox-run")
      >("@/lib/sandboxes/staged-sandbox-run");
      const stage = useStagedSandboxStore.getState();
      stage.stage(surfaceKey, PERSONAL_NEW);
      stage.report(surfaceKey, { ownerId: draftId });
      const running = runActual(
        surfaceKey,
        false,
        { taskId: null, resume: false },
        pending.deps,
      );
      await pending.createDispatched;
      const router = renderFlow(windows.bridge, draftPathname(draftId));
      await flush();

      act(() => {
        flowRef?.requestOpenInNewWindow({ draftId });
      });
      await vi.waitFor(() => {
        expect(windows.requestedDraftIds).toEqual([draftId]);
      });

      const requestId = pending.auth.requests[0]?.clientRequestId;
      expect(requestId).toEqual(expect.any(String));
      const target = readStagedSandbox(surfaceKey)?.target;
      if (target === undefined) throw new Error("expected the staged target");
      expect(windows.returnedSandboxesAtRequest).toMatchObject([
        { target, clientRequestId: requestId },
      ]);
      expect(vi.mocked(stageDraftImageHandoff)).toHaveBeenCalledWith(
        draftId,
        [],
      );

      act(() => {
        windows.resolve({ result: "moved", windowId: "window-b" });
      });
      await vi.waitFor(() => {
        expect(useLandingDraftStore.getState().drafts).toEqual([]);
      });
      expect(readStagedSandbox(surfaceKey)).toBeNull();

      pending.resolveCreate(created);
      await running;

      // Removed from BOTH the source-of-truth draft store and the tab strip -
      // the coordinator's real close path, not a bespoke removal.
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
      expect(useTabsStore.getState().items).toEqual([]);
      expect(vi.mocked(discardDraftImageHandoff)).not.toHaveBeenCalled();
      expect(stop).not.toHaveBeenCalled();
      // The moved draft's own route was active - navigates back to landing.
      expect(router.state.location.pathname).toBe("/");
    },
  );

  it("lets a confirmed move absorb a terminal ask for its unsent stage", async () => {
    seedDraftTab("draft-moving-terminal");
    const windows = buildControllableDraftMoveBridge();
    const surfaceKey = composerSurfaceKey(windows.bridge.windowId);
    const pending = deferredCreateHarness(Date.now(), "creating");
    const stop = vi.spyOn(pending.auth, "runSandboxVerb");
    const { runStagedSandbox: runActual } = await vi.importActual<
      typeof import("@/lib/sandboxes/staged-sandbox-run")
    >("@/lib/sandboxes/staged-sandbox-run");
    const stage = useStagedSandboxStore.getState();
    stage.stage(surfaceKey, PERSONAL_NEW);
    let running: Promise<void> | null = null;
    const runner = (
      key: string,
      fresh: boolean,
      request: {
        readonly taskId: string | null;
        readonly resume: boolean;
      },
    ): void => {
      running = runActual(key, fresh, request, pending.deps);
    };
    renderFlow(windows.bridge, draftPathname("draft-moving-terminal"));
    await flush();

    act(() => {
      flowRef?.requestOpenInNewWindow({ draftId: "draft-moving-terminal" });
    });
    await vi.waitFor(() => {
      expect(windows.requestedDraftIds).toEqual(["draft-moving-terminal"]);
    });

    const terminalAsk = openLandingStagedTerminal(
      surfaceKey,
      surfaceKey,
      runner,
    );
    expect(terminalAsk).toEqual({ kind: "moving" });
    expect(running).toBeNull();
    expect(pending.auth.requests).toEqual([]);

    act(() => {
      windows.resolve({ result: "moved", windowId: "window-b" });
    });
    await vi.waitFor(() => {
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
    });

    expect(windows.returnedSandboxesAtRequest).toMatchObject([
      { target: PERSONAL_NEW, clientRequestId: null },
    ]);
    expect(readStagedSandbox(surfaceKey)).toBeNull();
    expect(stop).not.toHaveBeenCalled();
  });

  it.each(["refused", "confirmed"] as const)(
    "holds a known create's Close stop until the move is %s",
    async (outcome) => {
      const draftId = `draft-close-during-move-${outcome}`;
      seedDraftTab(draftId);
      const windows = buildControllableDraftMoveBridge();
      const surfaceKey = composerSurfaceKey(windows.bridge.windowId);
      const pending = deferredCreateHarness(Date.now(), "awake");
      const settingsRequested = Promise.withResolvers<void>();
      const settingsAnswer = Promise.withResolvers<"unsupported">();
      onTestFinished(() => {
        settingsAnswer.resolve("unsupported");
        windows.resolve({ result: "not-found", windowId: "" });
      });
      const stop = vi.spyOn(pending.auth, "runSandboxVerb");
      const { runStagedSandbox: runActual } = await vi.importActual<
        typeof import("@/lib/sandboxes/staged-sandbox-run")
      >("@/lib/sandboxes/staged-sandbox-run");
      const stage = useStagedSandboxStore.getState();
      stage.stage(surfaceKey, PERSONAL_NEW);
      stage.report(surfaceKey, { ownerId: draftId });
      const running = runActual(
        surfaceKey,
        false,
        { taskId: null, resume: false },
        {
          ...pending.deps,
          readSettings: () => {
            settingsRequested.resolve();
            return settingsAnswer.promise;
          },
        },
      );
      await pending.createDispatched;
      pending.resolveCreate(created);
      await settingsRequested.promise;
      expect(readStagedSandbox(surfaceKey)?.createdSandboxId).toBe(
        created.accepted.sandboxId,
      );

      renderFlow(windows.bridge, draftPathname(draftId));
      await flush();
      act(() => {
        flowRef?.requestOpenInNewWindow({ draftId });
      });
      await vi.waitFor(() => {
        expect(windows.requestedDraftIds).toEqual([draftId]);
      });
      const movedStage = readStagedSandbox(surfaceKey);
      if (movedStage === null) throw new Error("expected the moved stage");
      expect(windows.returnedSandboxesAtRequest).toMatchObject([
        {
          target: movedStage.target,
          clientRequestId: movedStage.clientRequestId,
        },
      ]);

      expect(
        tabCommandCoordinator.closeRefAfterConfirmed({
          kind: "draft",
          id: draftId,
        }),
      ).toBe(true);
      expect(readStagedSandbox(surfaceKey)).toBeNull();

      if (outcome === "confirmed") {
        act(() => {
          windows.resolve({ result: "moved", windowId: "window-b" });
        });
        await vi.waitFor(() => {
          expect(useLandingDraftStore.getState().drafts).toEqual([]);
        });
        expect(stop).not.toHaveBeenCalled();
      } else {
        act(() => {
          windows.resolve({ result: "not-found", windowId: "" });
        });
        await vi.waitFor(() => {
          const mutation = pending.deps.queryClient.getMutationCache().find({
            mutationKey: sandboxMutationKeys.releaseStop(
              created.accepted.sandboxId,
            ),
          });
          expect(mutation?.state.status).toBe("success");
        });
        expect(stop).toHaveBeenCalledExactlyOnceWith(
          created.accepted.sandboxId,
          "stop",
          null,
          expect.any(Number),
        );
      }

      settingsAnswer.resolve("unsupported");
      await running;
    },
  );

  it("does not wait for a create id when Close happens during a refused move", async () => {
    const draftId = "draft-late-close-during-move";
    seedDraftTab(draftId);
    const windows = buildControllableDraftMoveBridge();
    const surfaceKey = composerSurfaceKey(windows.bridge.windowId);
    const pending = deferredCreateHarness(Date.now(), "awake");
    onTestFinished(() => {
      pending.resolveCreate(created);
      windows.resolve({ result: "not-found", windowId: "" });
    });
    const stop = vi.spyOn(pending.auth, "runSandboxVerb");
    const { runStagedSandbox: runActual } = await vi.importActual<
      typeof import("@/lib/sandboxes/staged-sandbox-run")
    >("@/lib/sandboxes/staged-sandbox-run");
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    useStagedSandboxStore.getState().report(surfaceKey, { ownerId: draftId });
    const running = runActual(
      surfaceKey,
      false,
      { taskId: null, resume: false },
      pending.deps,
    );
    await pending.createDispatched;

    renderFlow(windows.bridge, draftPathname(draftId));
    await flush();
    act(() => {
      flowRef?.requestOpenInNewWindow({ draftId });
    });
    await vi.waitFor(() => {
      expect(windows.requestedDraftIds).toEqual([draftId]);
    });

    expect(
      tabCommandCoordinator.closeRefAfterConfirmed({
        kind: "draft",
        id: draftId,
      }),
    ).toBe(true);
    act(() => {
      windows.resolve({ result: "not-found", windowId: "" });
    });
    await vi.waitFor(() => {
      expect(vi.mocked(discardDraftImageHandoff)).toHaveBeenCalledWith(draftId);
    });

    pending.resolveCreate(created);
    await running;
    expect(stop).not.toHaveBeenCalled();
  });

  it("allows another move after saving the sandbox choice fails", async () => {
    const draftId = "draft-failed-sandbox-snapshot";
    // Drafts are saved only under a signed-in account; seed after binding it.
    useAuthStore.setState({
      contextMetadata: { userId: "draft-move-account", username: "U" },
    });
    onTestFinished(() => useAuthStore.setState({ contextMetadata: null }));
    seedDraftTab(draftId);
    const windows = buildControllableDraftMoveBridge();
    const surfaceKey = composerSurfaceKey(windows.bridge.windowId);
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    renderFlow(windows.bridge, draftPathname(draftId));
    await flush();

    const storage = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementationOnce(() => {
        throw new DOMException("storage is full", "QuotaExceededError");
      });
    onTestFinished(() => storage.mockRestore());
    act(() => flowRef?.requestOpenInNewWindow({ draftId }));
    await flush();

    expect(storage.mock.calls[0]?.[0]).toBe(
      useLandingDraftStore.persist.getOptions().name,
    );
    expect(windows.requestedDraftIds).toEqual([]);
    expect(
      useLandingDraftStore.getState().drafts[0]?.returnedSandbox,
    ).toBeNull();

    act(() => flowRef?.requestOpenInNewWindow({ draftId }));
    await flush();
    expect(windows.requestedDraftIds).toEqual([draftId]);
    act(() => windows.resolve({ result: "moved", windowId: "window-b" }));
    await flush();
    expect(readStagedSandbox(surfaceKey)).toBeNull();
  });

  it.each([
    ["a New task draft leaves no copy behind", "draft-intro", true, []],
    [
      "an ordinary draft is kept closed, as a close keeps it",
      "draft-plain",
      false,
      ["draft-plain"],
    ],
  ] as const)(
    "after a move of a typed draft: %s",
    async (_name, draftId, deviceOnly, left) => {
      seedDraftTab(draftId);
      useLandingDraftStore
        .getState()
        .setDraftContent(draftId, typed("Typed"), null);
      if (deviceOnly) {
        useLandingDraftStore.getState().setDraftIntro(draftId, TASK_INTRO);
      }
      const windows = buildControllableDraftMoveBridge();
      renderFlow(windows.bridge, draftPathname(draftId));
      await flush();
      act(() => {
        flowRef?.requestOpenInNewWindow({ draftId: draftId });
      });
      await flush();

      act(() => {
        windows.resolve({ result: "moved", windowId: "window-b" });
      });
      await flush();

      expect(useLandingDraftStore.getState().drafts.map((d) => d.id)).toEqual(
        left,
      );
      expect(useTabsStore.getState().items).toEqual([]);
    },
  );

  it.each([
    ["written to the draft", "draft-typed-on", false],
    ["still in its editor", "draft-typed-in-editor", true],
  ] as const)(
    "after a move of a New task draft typed into while its window opened (%s): it is kept closed with what was typed",
    async (_name, draftId, inEditor) => {
      seedDraftTab(draftId);
      useLandingDraftStore
        .getState()
        .setDraftContent(draftId, typed("Typed"), null);
      useLandingDraftStore.getState().setDraftIntro(draftId, TASK_INTRO);
      const windows = buildControllableDraftMoveBridge();
      renderFlow(windows.bridge, draftPathname(draftId));
      await flush();
      act(() => {
        flowRef?.requestOpenInNewWindow({ draftId: draftId });
      });
      await flush();
      expect(windows.requestedDraftIds).toEqual([draftId]);

      // The new window is slow to open, and typing goes on in this one.
      if (inEditor) {
        draftRuntimeRegistry
          .attach(draftId)
          ?.setSnapshot(typed("Typed more"), null);
      } else {
        useLandingDraftStore
          .getState()
          .setDraftContent(draftId, typed("Typed more"), null);
      }
      act(() => {
        windows.resolve({ result: "moved", windowId: "window-b" });
      });
      await flush();

      const left = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId);
      expect(left?.content).toEqual(typed("Typed more"));
      expect(useTabsStore.getState().items).toEqual([]);
    },
  );

  it("leaves the draft open when the move IPC resolves not-found, and discards the staged handoff", async () => {
    seedDraftTab("draft-c");
    const windows = buildControllableDraftMoveBridge();
    renderFlow(windows.bridge, draftPathname("draft-c"));
    await flush();

    act(() => {
      flowRef?.requestOpenInNewWindow({ draftId: "draft-c" });
    });
    await flush();

    act(() => {
      windows.resolve({ result: "not-found", windowId: "" });
    });
    await flush();

    expect(useLandingDraftStore.getState().drafts.map((d) => d.id)).toEqual([
      "draft-c",
    ]);
    expect(useTabsStore.getState().items).toEqual([
      {
        kind: "tab",
        id: "tab:draft:draft-c",
        ref: { kind: "draft", id: "draft-c" },
      },
    ]);
    expect(vi.mocked(discardDraftImageHandoff)).toHaveBeenCalledWith("draft-c");
  });

  it("holds the move until a still-ingesting attachment settles - nothing staged, nothing sent, in the meantime", async () => {
    seedDraftTab("draft-d");
    vi.mocked(draftHasIngestingImages).mockReturnValue(true);
    const windows = buildControllableDraftMoveBridge();
    renderFlow(windows.bridge, draftPathname("draft-d"));
    await flush();

    act(() => {
      flowRef?.requestOpenInNewWindow({ draftId: "draft-d" });
    });
    await flush();

    // A pasted image whose `LandingImageWrite.put` has not landed yet has no hash to stage
    // and is stripped from the projection, so a move started here would carry
    // the draft over without it and then close the only copy that had it.
    expect(vi.mocked(stageDraftImageHandoff)).not.toHaveBeenCalled();
    expect(windows.requestedDraftIds).toEqual([]);

    // The ingest lands: the node now carries a hash, and the store write that
    // records it is what releases the barrier.
    vi.mocked(draftHasIngestingImages).mockReturnValue(false);
    act(() => {
      useLandingDraftStore.setState((state) => ({ drafts: [...state.drafts] }));
    });
    await flush();

    expect(vi.mocked(stageDraftImageHandoff)).toHaveBeenCalledWith(
      "draft-d",
      [],
    );
    expect(windows.requestedDraftIds).toEqual(["draft-d"]);
  });

  it("discards the staged handoff when the move IPC rejects, so the bytes are not stranded", async () => {
    seedDraftTab("draft-e");
    const bridge: DesktopWindowsBridge = {
      windowId: "window-a",
      ...baseBridgeFields(),
      requestOpenDraftInNewWindow: () =>
        Promise.reject(new Error("destination window failed to load")),
    };
    renderFlow(bridge, draftPathname("draft-e"));
    await flush();

    act(() => {
      flowRef?.requestOpenInNewWindow({ draftId: "draft-e" });
    });
    await flush();

    expect(vi.mocked(stageDraftImageHandoff)).toHaveBeenCalledWith(
      "draft-e",
      [],
    );
    expect(vi.mocked(discardDraftImageHandoff)).toHaveBeenCalledWith("draft-e");
    expect(useLandingDraftStore.getState().drafts.map((d) => d.id)).toEqual([
      "draft-e",
    ]);
  });
});

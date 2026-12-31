import {
  FIRST_ACCOUNT,
  line,
  startWorld,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  WORDS,
  endProcess,
  installHeldBodyJournalSuiteHooks,
  nextName,
  typeAndNeverConfirm,
} from "@/lib/registries/test-support/held-body-journal-suite";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createFakeBridgePair } from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-bridge-pair";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { AppUpdateHeaderButton } from "@/components/layout/header/app-update-button";
import { AppUpdateToastController } from "@/components/layout/bridges/app-update-toast-controller";
import { TooltipProvider } from "@/components/ui/tooltip";
import { appLogger } from "@/lib/logger";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { liveHandleHasUnsyncedEdits } from "@/stores/epics/open-epic/session-registry";
import {
  createBodyObligationWorker,
  openBodyObligationStore,
} from "@/stores/epics/open-epic/test-support/body-obligation-worker";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type {
  DesktopAppUpdateCheckIntent,
  DesktopAppUpdateChannelChange,
  DesktopAppUpdateSnapshot,
  DesktopAppUpdatesBridge,
} from "@/lib/windows/types";

// A retained buffer has lost its transport and cannot sync before restart.
// Live work can still drain if its transport can sync it. Pending or
// dropped memory-only edits also need confirmation. Check both retained and
// live work since the registry merges them in its public unsynced list.

// Capture sonner's content to click the actual Restart button and test
// the toast wiring as well as its handler.
const toastMock = vi.hoisted(() => {
  const calls: { last: ReactNode | null } = { last: null };
  const toast = vi.fn((message: ReactNode) => {
    calls.last = message;
  });
  return Object.assign(toast, {
    dismiss: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
    success: vi.fn(),
    calls,
  });
});

vi.mock("sonner", () => ({
  toast: toastMock,
}));

const IDLE_SNAPSHOT: DesktopAppUpdateSnapshot = {
  sequence: 0,
  status: "idle",
  currentVersion: "1.0.0",
  allowPrerelease: false,
  latestVersion: null,
  latestCompatibilityEpoch: null,
  downloadProgress: null,
  installBlockedReason: null,
  installGuidance: null,
  installInFlight: false,
  errorMessage: null,
  lastCheckedAt: null,
  lastCheckIntent: null,
};

function readySnapshot(sequence: number): DesktopAppUpdateSnapshot {
  return {
    ...IDLE_SNAPSHOT,
    sequence,
    status: "ready",
    latestVersion: "1.2.3",
    latestCompatibilityEpoch: null,
    lastCheckedAt: "2026-06-15T00:00:00.000Z",
    lastCheckIntent: "automatic",
  };
}

class FakeAppUpdatesBridge implements DesktopAppUpdatesBridge {
  snapshot: DesktopAppUpdateSnapshot;
  readonly downloadUpdate = vi.fn(() => Promise.resolve(this.snapshot));
  readonly installUpdate = vi.fn(() => Promise.resolve(this.snapshot));
  // Annotated with the full change type. Inference from this default narrows
  // `outcome` to the literal `"changed"`, which then rejects a
  // `mockResolvedValue` for `refused-update-pending` - the macOS standing
  // refusal, which is exactly the case worth testing.
  readonly setAllowPrerelease = vi.fn(
    (): Promise<DesktopAppUpdateChannelChange> =>
      Promise.resolve({ outcome: "changed", snapshot: this.snapshot }),
  );
  readonly resolveCompatRecovery = vi.fn(() =>
    Promise.resolve({
      route: "manual" as const,
      rcCandidateVersion: null,
      stagedVersion: null,
    }),
  );
  private readonly handlers = new Set<
    (snapshot: DesktopAppUpdateSnapshot) => void
  >();

  constructor(snapshot: DesktopAppUpdateSnapshot) {
    this.snapshot = snapshot;
  }

  getSnapshot(): Promise<DesktopAppUpdateSnapshot> {
    return Promise.resolve(this.snapshot);
  }

  checkForUpdates(
    _intent: DesktopAppUpdateCheckIntent,
  ): Promise<DesktopAppUpdateSnapshot> {
    return Promise.resolve(this.snapshot);
  }

  onChange(handler: (snapshot: DesktopAppUpdateSnapshot) => void): {
    dispose(): void;
  } {
    this.handlers.add(handler);
    return {
      dispose: () => {
        this.handlers.delete(handler);
      },
    };
  }

  emit(snapshot: DesktopAppUpdateSnapshot): void {
    this.snapshot = snapshot;
    for (const handler of this.handlers) handler(snapshot);
  }

  subscriptionCount(): number {
    return this.handlers.size;
  }
}

function makeHost(appUpdates: DesktopAppUpdatesBridge): IRunnerHost {
  const host = new MockRunnerHost({
    signInUrl: "https://example.invalid/signin",
    authnBaseUrl: "https://example.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const proto = Object.getPrototypeOf(host) as object;
  return Object.assign(Object.create(proto) as IRunnerHost, host, {
    appUpdates,
  });
}

function renderWithHost(
  ui: ReactNode,
  appUpdates: DesktopAppUpdatesBridge,
): void {
  render(
    <RunnerHostProvider runnerHost={makeHost(appUpdates)}>
      <TooltipProvider>{ui}</TooltipProvider>
    </RunnerHostProvider>,
  );
}

const EPIC_ID = "epic-retained-update";

// replaceMounted retains the dirty outgoing handle and detaches its transport.
function seedRetainedBuffer(liveDirty: boolean): {
  readonly liveIsDirty: () => boolean;
} {
  const registry = __getOpenEpicRegistryForTests();
  const outgoing = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: silentLaneFactories(),
    // Use null so unexpected writes fail.
    writeCommand: null,
  });
  outgoing.store.setState({
    epic: {
      ...outgoing.store.getState().epic,
      title: "Rewrite the onboarding",
    },
    isDirty: true,
    unsyncedQueueSize: 3,
  });
  registry.acquireMounted(EPIC_ID, () => outgoing);

  const incoming = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  if (liveDirty) {
    incoming.store.setState({ isDirty: true, unsyncedQueueSize: 1 });
  }
  registry.replaceMounted(EPIC_ID, outgoing, incoming, {
    hostStamp: "host-a",
    ownerIdentityKey: "key-a",
  });
  return {
    liveIsDirty: () => liveHandleHasUnsyncedEdits(incoming.store.getState()),
  };
}

function assertRetainedPremise(
  live: { readonly liveIsDirty: () => boolean },
  expectedLiveDirty: boolean,
): void {
  const registry = __getOpenEpicRegistryForTests();
  expect(registry.retainedCountForTests(EPIC_ID)).toBe(1);
  expect(live.liveIsDirty()).toBe(expectedLiveDirty);
  expect(registry.getUnsyncedEdits().length).toBe(1);
}

// Require a prompt naming the epic. A disconnected button also skips install.
async function expectPromptedInsteadOfInstalling(
  bridge: FakeAppUpdatesBridge,
  epicId: string,
): Promise<void> {
  // Restart affects all windows. Wait for the asynchronous check,
  // which falls back to local work if main cannot answer.
  await waitFor(() => {
    expect(useDesktopDialogStore.getState().activeDialog).toBe(
      "update-unsynced-confirm",
    );
  });
  expect(bridge.installUpdate).not.toHaveBeenCalled();
  const dialog = useDesktopDialogStore.getState();
  expect(dialog.updateUnsyncedEpics.map((row) => row.epicId)).toEqual([epicId]);
  expect(__getOpenEpicRegistryForTests().retainedCountForTests(epicId)).toBe(1);
}

// Detect appLifecycle on window.runnerHost so shells without an Electron
// preload can run the same renderer.
interface WindowWithRunnerHost {
  runnerHost?: unknown;
}

function installOtherWindowUnsyncable(
  entries: ReadonlyArray<{ readonly epicId: string; readonly title: string }>,
): () => void {
  return installAppLifecycle(() =>
    Promise.resolve({
      epics: entries.map((entry) => ({
        epicId: entry.epicId,
        title: entry.title,
        queueSize: 2,
        isDirty: true,
        unsyncable: true,
      })),
    }),
  );
}

function installAppLifecycle(
  unsyncableWorkAcrossWindows: () => Promise<{
    readonly epics: ReadonlyArray<{
      readonly epicId: string;
      readonly title: string;
      readonly queueSize: number;
      readonly isDirty: boolean;
      readonly unsyncable: boolean;
    }>;
  }>,
): () => void {
  const target = window as Window & WindowWithRunnerHost;
  const previous = target.runnerHost;
  target.runnerHost = {
    appLifecycle: { unsyncableWorkAcrossWindows },
  };
  return () => {
    target.runnerHost = previous;
  };
}

describe("app update install vs a retained unsynced buffer", () => {
  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    useDesktopDialogStore.getState().close();
    vi.restoreAllMocks();
  });

  it("the header button prompts instead of installing when work cannot be saved", async () => {
    const live = seedRetainedBuffer(false);
    assertRetainedPremise(live, false);

    const bridge = new FakeAppUpdatesBridge(readySnapshot(1));
    renderWithHost(<AppUpdateHeaderButton layout="icon" />, bridge);

    fireEvent.click(await screen.findByTestId("app-update-header-button"));

    await expectPromptedInsteadOfInstalling(bridge, EPIC_ID);
  });

  it("the toast Restart prompts instead of installing when work cannot be saved", async () => {
    const live = seedRetainedBuffer(false);
    assertRetainedPremise(live, false);

    const bridge = new FakeAppUpdatesBridge(IDLE_SNAPSHOT);
    renderWithHost(<AppUpdateToastController />, bridge);
    await waitFor(() => {
      expect(bridge.subscriptionCount()).toBe(1);
    });
    act(() => {
      bridge.emit(readySnapshot(1));
    });

    const content = toastMock.calls.last;
    if (content === null) {
      throw new Error("expected the ready-update toast to have been raised");
    }
    render(<>{content}</>);
    fireEvent.click(await screen.findByRole("button", { name: "Restart" }));

    await expectPromptedInsteadOfInstalling(bridge, EPIC_ID);
  });

  // Only the live half can drain. Restart would still lose the retained work.
  it("a retained buffer beside a DIRTY live session still prompts", async () => {
    const live = seedRetainedBuffer(true);
    assertRetainedPremise(live, true);

    const bridge = new FakeAppUpdatesBridge(readySnapshot(1));
    renderWithHost(<AppUpdateHeaderButton layout="icon" />, bridge);

    fireEvent.click(await screen.findByTestId("app-update-header-button"));

    await expectPromptedInsteadOfInstalling(bridge, EPIC_ID);
  });

  // Updates bypass quit interception. Leave this registry empty to prove
  // the prompt protects work held solely by another window.
  it("prompts for a retained buffer held by ANOTHER window", async () => {
    const restore = installOtherWindowUnsyncable([
      { epicId: "epic-in-window-b", title: "Rewrite the onboarding" },
    ]);
    try {
      expect(__getOpenEpicRegistryForTests().getUnsyncedEdits().length).toBe(0);

      const bridge = new FakeAppUpdatesBridge(readySnapshot(1));
      renderWithHost(<AppUpdateHeaderButton layout="icon" />, bridge);

      fireEvent.click(await screen.findByTestId("app-update-header-button"));

      await waitFor(() => {
        expect(useDesktopDialogStore.getState().activeDialog).toBe(
          "update-unsynced-confirm",
        );
      });
      expect(bridge.installUpdate).not.toHaveBeenCalled();
      expect(
        useDesktopDialogStore
          .getState()
          .updateUnsyncedEpics.map((row) => row.epicId),
      ).toEqual(["epic-in-window-b"]);
    } finally {
      restore();
    }
  });

  it("falls back to local unsyncable work when the app-wide IPC check rejects", async () => {
    const restore = installAppLifecycle(() =>
      Promise.reject(new Error("ipc: main is not answering")),
    );
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      expect(__getOpenEpicRegistryForTests().getUnsyncedEdits().length).toBe(0);

      const bridge = new FakeAppUpdatesBridge(readySnapshot(1));
      renderWithHost(<AppUpdateHeaderButton layout="icon" />, bridge);

      fireEvent.click(await screen.findByTestId("app-update-header-button"));

      await waitFor(() => {
        expect(bridge.installUpdate).toHaveBeenCalledTimes(1);
      });
      expect(useDesktopDialogStore.getState().activeDialog).toBeNull();
    } finally {
      errorSpy.mockRestore();
      restore();
    }
  });

  it("prompts for local unsyncable work even if the app-wide IPC check rejects", async () => {
    const live = seedRetainedBuffer(false);
    assertRetainedPremise(live, false);
    const restore = installAppLifecycle(() =>
      Promise.reject(new Error("ipc: main is not answering")),
    );
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      const bridge = new FakeAppUpdatesBridge(readySnapshot(1));
      renderWithHost(<AppUpdateHeaderButton layout="icon" />, bridge);

      fireEvent.click(await screen.findByTestId("app-update-header-button"));

      await expectPromptedInsteadOfInstalling(bridge, EPIC_ID);
    } finally {
      errorSpy.mockRestore();
      restore();
    }
  });

  it("a syncable dirty session installs with NO prompt - b2a1097a is preserved", async () => {
    const registry = __getOpenEpicRegistryForTests();
    const handle = openStoreForTest({
      epicId: "epic-syncable",
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    handle.store.setState({
      epic: { ...handle.store.getState().epic, title: "Syncable" },
      isDirty: true,
      unsyncedQueueSize: 2,
    });
    registry.acquireMounted("epic-syncable", () => handle);

    // Require unsynced work so an empty registry cannot pass.
    expect(registry.getUnsyncedEdits().length).toBe(1);
    expect(registry.retainedCountForTests("epic-syncable")).toBe(0);

    const bridge = new FakeAppUpdatesBridge(readySnapshot(1));
    renderWithHost(<AppUpdateHeaderButton layout="icon" />, bridge);

    fireEvent.click(await screen.findByTestId("app-update-header-button"));

    await waitFor(() => {
      expect(bridge.installUpdate).toHaveBeenCalledTimes(1);
    });
    expect(useDesktopDialogStore.getState().activeDialog).toBeNull();
  });

  it("prompts when a live session holds pending or dropped memory-only body edits", async () => {
    const epicId = "epic-memory-only";
    const artifactId = "artifact-memory-only";
    const registry = __getOpenEpicRegistryForTests();
    const errorSpy = vi
      .spyOn(appLogger, "error")
      .mockImplementation(() => undefined);
    const pair = createFakeBridgePair("sync");
    const worker = createBodyObligationWorker(pair);
    const { handle } = openBodyObligationStore(pair, epicId);

    try {
      handle.projection.apply({ installedArm: "lanes" }, 1);
      registry.acquireMounted(epicId, () => handle);

      const lease = handle.store
        .getState()
        .acquireResidentArtifactBodyLease(artifactId, "linger");
      await lease.resident;

      const fragment = handle.store.getState().getArtifactFragment(artifactId);
      if (fragment === null) {
        throw new Error("artifact body did not become resident");
      }

      const typeParagraph = (text: string): void => {
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.insert(0, [new Y.XmlText(text)]);
        fragment.insert(0, [paragraph]);
      };

      // 1. While the worker holds body/update without admitting it, the edit
      //    lives only in renderer memory and is unsyncable.
      typeParagraph("held edit");
      expect(worker.bodyUpdateCalls).toHaveLength(1);
      expect(handle.readOwedBodyCuts?.(artifactId)[0]?.state()).toBe("pending");
      expect(handle.store.getState().isDirty).toBe(true);
      expect(registry.unsyncableWork()).toEqual([
        expect.objectContaining({
          epicId,
          isDirty: true,
          unsyncable: true,
        }),
      ]);

      // 2. Worker ownership makes the edit syncable even while the room
      //    diverges and the live session stays dirty. The post-flush read
      //    skips untracked cuts when marking stalled journal writes.
      worker.respondBodyUpdate(0, {
        outcome: { kind: "queued", reason: "worker accepted" },
        admission: { kind: "worker-owned", dirtyRevision: 2 },
      });
      await waitFor(() => {
        expect(handle.readOwedBodyCuts?.(artifactId)[0]?.state()).toBe(
          "worker-owned",
        );
      });
      handle.projection.apply(
        { isDirty: true, locallyDivergentRoomIds: [artifactId] },
        2,
      );
      expect(handle.store.getState().isDirty).toBe(true);
      expect(registry.unsyncableWork()).toEqual([]);
      expect(registry.getUnsyncedEditsAfterFlush()).toEqual([
        expect.objectContaining({
          epicId,
          isDirty: true,
          unsyncable: false,
        }),
      ]);

      // 3. When the worker drops a subsequent body/update, the second cut
      //    transitions to recoverable, stays unsyncable, and blocks Restart.
      typeParagraph("dropped edit");
      expect(worker.bodyUpdateCalls).toHaveLength(2);
      const droppedCut = handle.readOwedBodyCuts?.(artifactId)[1];
      expect(droppedCut?.state()).toBe("pending");
      worker.respondBodyUpdate(1, {
        outcome: { kind: "dropped", reason: "worker holds no replica" },
        admission: { kind: "refused" },
      });
      await waitFor(() => {
        expect(droppedCut?.state()).toBe("recoverable");
      });

      expect(handle.store.getState().isDirty).toBe(true);
      expect(registry.unsyncableWork()).toEqual([
        expect.objectContaining({
          epicId,
          isDirty: true,
          unsyncable: true,
        }),
      ]);

      const bridge = new FakeAppUpdatesBridge(readySnapshot(1));
      renderWithHost(<AppUpdateHeaderButton layout="icon" />, bridge);

      fireEvent.click(await screen.findByTestId("app-update-header-button"));

      await waitFor(() => {
        expect(useDesktopDialogStore.getState().activeDialog).toBe(
          "update-unsynced-confirm",
        );
      });
      expect(bridge.installUpdate).not.toHaveBeenCalled();
      expect(
        useDesktopDialogStore
          .getState()
          .updateUnsyncedEpics.map((row) => row.epicId),
      ).toEqual([epicId]);
      expect(registry.retainedCountForTests(epicId)).toBe(0);
    } finally {
      worker.destroy();
      handle.dispose();
      errorSpy.mockRestore();
    }
  });
});

describe("installing an update with kept words", () => {
  installHeldBodyJournalSuiteHooks();

  it("installs without asking and restores the document on the next open", async () => {
    const options = { name: nextName(), userId: FIRST_ACCOUNT };
    const world = await startWorld(options);
    await typeAndNeverConfirm(world);
    const { requestAppUpdateInstall } =
      await import("@/lib/app-update/request-app-update-install");
    const bridge = new FakeAppUpdatesBridge(readySnapshot(1));
    await requestAppUpdateInstall(bridge);
    expect(bridge.installUpdate).toHaveBeenCalledOnce();
    endProcess();
    const reopened = await startWorld(options);
    await waitFor(() =>
      expect(reopened.rig.snapshot().shown).toEqual(line(WORDS)),
    );
  });
});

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
import { createMainBridgeEndpoint } from "@traycer-clients/shared/replica-runtime/worker/bridge-endpoint";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { createFakeBridgePair } from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-bridge-pair";
import { stubMainCallHandlers } from "@traycer-clients/shared/replica-runtime/worker/test-support/stub-main-call-handlers";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { AppUpdateHeaderButton } from "@/components/layout/header/app-update-button";
import { AppUpdateToastController } from "@/components/layout/bridges/app-update-toast-controller";
import { TooltipProvider } from "@/components/ui/tooltip";
import { appLogger } from "@/lib/logger";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { liveHandleHasUnsyncedEdits } from "@/stores/epics/open-epic/session-registry";
import { createProcessBackedAccountingPort } from "@/stores/epics/open-epic/runtime/process-backed-accounting-port";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";
import {
  createOpenEpicStore,
  type EpicRuntimeBinding,
} from "@/stores/epics/open-epic/store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type {
  DesktopAppUpdateCheckIntent,
  DesktopAppUpdateChannelChange,
  DesktopAppUpdateSnapshot,
  DesktopAppUpdatesBridge,
} from "@/lib/windows/types";

/**
 * REPRODUCTION - an app-update install destroys a RETAINED unsynced buffer
 * with nothing asked.
 *
 * Scoped deliberately to a retained buffer rather than to "any unsynced
 * edits". A dirty session that still holds a transport drains through it, and
 * `b2a1097a` removed the restart confirmation on exactly that reasoning; a
 * reproduction seeded with a generic dirty session would therefore reproduce a
 * case we are deliberately NOT fixing, and a fix built from it would revert
 * that commit. Retention is the narrower state `30819ce6` created three weeks
 * afterwards: `retainDirtyHandle` calls `detachTransport()`, so the buffer is
 * a live `Y.Doc` with no socket, un-syncable by construction.
 *
 * Every arm asserts its premise positively before anything is clicked, and
 * names WHICH of the three states it is in rather than inheriting whatever the
 * seeding happened to leave: a retained buffer exists, and the live session is
 * explicitly clean or explicitly dirty. Neither half alone identifies the case
 * - "an unsynced row exists" is equally true of the syncable case, and "the
 * live session is clean" is true of a healthy app with nothing pending at all.
 *
 * The clean arms isolate the case; the dirty arm exists so the isolation is
 * not mistaken for the fix's trigger. A reproduction narrows deliberately, and
 * a predicate must not inherit that narrowing - see the mixed-case arm at the
 * bottom for the predicate this distinction rules out.
 */

/**
 * The toast never reaches the DOM on its own - `showAppUpdateToast` hands its
 * content to sonner, which owns the host. Mocked so the fixture can render the
 * real toast content and click the real "Restart" affordance, rather than
 * calling the `onRestart` callback directly: invoking the handler would prove
 * the handler installs, not that the SURFACE a user actually clicks does.
 */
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

/**
 * Drives the real retention path rather than poking the registry's internals:
 * a dirty outgoing handle replaced by a clean incoming one is what
 * `replaceMounted` turns into a retention, and `retainDirtyHandle` is what
 * detaches its transport. Constructing the retained state any other way would
 * be testing a state the product cannot reach.
 */
function seedRetainedBuffer(liveDirty: boolean): {
  readonly liveIsDirty: () => boolean;
} {
  const registry = __getOpenEpicRegistryForTests();
  const outgoing = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: silentLaneFactories(),
    // Explicit: `null` means this suite never writes, so a write in
    // one that said so fails rather than resolving quietly.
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
    // Explicit: `null` means this suite never writes, so a write in
    // one that said so fails rather than resolving quietly.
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
  // Half 1: the un-syncable buffer really is retained. `retainedCountForTests`
  // is the ONLY accessor that can see this - the public reads merge live and
  // retained deliberately - which is itself why the fix needs new plumbing.
  expect(registry.retainedCountForTests(EPIC_ID)).toBe(1);
  // Half 2: the live session's dirtiness is PINNED, so each arm states which
  // of the three states it is in rather than inheriting whatever the seeding
  // happened to leave. The clean arms are what keep this fixture off the
  // syncable case that `b2a1097a` deliberately left alone.
  expect(live.liveIsDirty()).toBe(expectedLiveDirty);
  // And the merged row exists off the retained buffer alone - which is exactly
  // why `getUnsyncedEdits().length > 0` cannot be the fix's predicate: it is
  // equally true here and in the syncable case.
  expect(registry.getUnsyncedEdits().length).toBe(1);
}

/**
 * The fixed behaviour, asserted as a POSITIVE consequence.
 *
 * "`installUpdate` was not called" alone is an absence, and the absence is also
 * what a build that never wired the button produces - so it is paired with the
 * confirmation actually being raised, NAMING the epic whose work is at risk.
 * A gate that fired but raised nothing would be a worse bug than the one being
 * fixed: the user would click Restart and simply get nothing.
 */
async function expectPromptedInsteadOfInstalling(
  bridge: FakeAppUpdatesBridge,
  epicId: string,
): Promise<void> {
  // AWAITED because the check is now a round trip: the install door asks MAIN
  // for the unsyncable set across every window, since `installUpdate()`
  // restarts the whole app and one renderer can only see its own registry.
  // The dialog therefore opens a microtask after the click rather than inside
  // it.
  await waitFor(() => {
    expect(useDesktopDialogStore.getState().activeDialog).toBe(
      "update-unsynced-confirm",
    );
  });
  expect(bridge.installUpdate).not.toHaveBeenCalled();
  const dialog = useDesktopDialogStore.getState();
  expect(dialog.updateUnsyncedEpics.map((row) => row.epicId)).toEqual([epicId]);
  // And the work is still there to be decided about.
  expect(__getOpenEpicRegistryForTests().retainedCountForTests(epicId)).toBe(1);
}

/**
 * Installs the desktop-only `appLifecycle` namespace this shell would carry,
 * answering with work held by ANOTHER window. Returns the teardown.
 *
 * The namespace is read off `window`, not off the React host context, because
 * that is how every gui-app consumer of a desktop-only namespace feature
 * detects it - the renderer must run unchanged on shells that have no Electron
 * preload at all.
 */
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

  /**
   * The MIXED case, and the one a predicate mirroring this fixture's premise
   * pair would silently drop.
   *
   * An epic can hold a retained buffer AND a dirty live session at once. The
   * live half will drain through its transport; the retained half never can,
   * and the restart destroys it just the same - so this must prompt. A
   * predicate written as `retained && !liveDirty`, which is the natural thing
   * to write from the two arms above, drops exactly this case, and drops it in
   * the direction of data loss.
   *
   * `unsyncableWork()` must therefore read the retained bucket ALONE and ignore
   * live state entirely - which is also the honest reading of its name: which
   * work here can never sync? Without this arm the two candidate predicates are
   * indistinguishable on the fixture set.
   */
  it("a retained buffer beside a DIRTY live session still prompts", async () => {
    const live = seedRetainedBuffer(true);
    assertRetainedPremise(live, true);

    const bridge = new FakeAppUpdatesBridge(readySnapshot(1));
    renderWithHost(<AppUpdateHeaderButton layout="icon" />, bridge);

    fireEvent.click(await screen.findByTestId("app-update-header-button"));

    // Fires even though the live session is dirty: the predicate reads the
    // retention ALONE. `retained && !liveDirty` would drop exactly this case.
    await expectPromptedInsteadOfInstalling(bridge, EPIC_ID);
  });

  /**
   * THE MULTI-WINDOW CASE, and the one every arm above is blind to.
   *
   * `installUpdate()` quits and relaunches the whole Electron app, and the
   * update quit deliberately bypasses the unsynced-edits interception - so this
   * prompt is the only thing standing between the restart and a retained
   * buffer. But the check used to read a MODULE-SCOPED registry, which holds
   * only the Epics open in the window that was clicked. A user with a retained
   * buffer in window B who clicked Update in window A saw no prompt at all and
   * lost it.
   *
   * This renderer's own registry is deliberately EMPTY here: every other arm
   * would pass on a build that never asks main, and this one cannot.
   */
  it("prompts for a retained buffer held by ANOTHER window", async () => {
    const restore = installOtherWindowUnsyncable([
      { epicId: "epic-in-window-b", title: "Rewrite the onboarding" },
    ]);
    try {
      // Premise: nothing local. The old predicate answers "nothing to lose"
      // here, which is exactly the defect.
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
      // NAMED, not merely counted: main's answer has to reach the dialog, or
      // the user gets a confirmation about nothing.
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
    // The negative control, and the reason this fix is not a revert of #683.
    // A dirty LIVE session with no retention still holds its transport and
    // drains, which is the world the user removed the confirmation for. If this
    // ever starts prompting, the scope has widened into their decision.
    const registry = __getOpenEpicRegistryForTests();
    const handle = openStoreForTest({
      epicId: "epic-syncable",
      userId: null,
      factories: silentLaneFactories(),
      // Explicit: `null` means this suite never writes, so a write in
      // one that said so fails rather than resolving quietly.
      writeCommand: null,
    });
    handle.store.setState({
      epic: { ...handle.store.getState().epic, title: "Syncable" },
      isDirty: true,
      unsyncedQueueSize: 2,
    });
    registry.acquireMounted("epic-syncable", () => handle);

    // Premise: there IS unsynced work, and none of it is unsyncable. Without
    // the first half this passes on an empty registry.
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
    const pendingBodyUpdateCallIds: number[] = [];
    const unsubscribeWorker = pair.worker.subscribe((message) => {
      if (!isMainToWorkerFrame(message) || message.frame !== "call") return;
      if (message.call.kind === "body/materialize") {
        const seed = new Y.Doc();
        const update = Y.encodeStateAsUpdate(seed);
        seed.destroy();
        pair.worker.post(
          {
            frame: "result",
            callId: message.callId,
            result: {
              outcome: "ok",
              value: {
                docKey: message.call.request.artifactId,
                update,
                hold: "hold-1",
                docGuid: "guid-1",
                attachment: "attachment-1",
                seedMode: "full",
                hostStateVector: null,
                awarenessFrames: [],
              },
            },
          },
          [],
        );
        return;
      }
      if (message.call.kind === "body/update") {
        pendingBodyUpdateCallIds.push(message.callId);
      }
    });
    const main = createMainBridgeEndpoint(pair.main, stubMainCallHandlers({}));
    const runtime: EpicRuntimeBinding = {
      port: main,
      command: () => undefined,
      awarenessOut: () => undefined,
      currentUser: () => undefined,
      detach: () => undefined,
      dispose: () => undefined,
    };
    const handle = createOpenEpicStore({
      epicId,
      userId: null,
      hostId: "test-host",
      onWakeTransport: () => undefined,
      runtime,
      accounting: createProcessBackedAccountingPort({
        hostId: "test-host",
        epicId,
        environment: createRendererRuntimeEnvironment(),
      }),
    });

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
      expect(pendingBodyUpdateCallIds).toHaveLength(1);
      expect(handle.store.getState().isDirty).toBe(true);
      expect(registry.unsyncableWork()).toEqual([
        expect.objectContaining({
          epicId,
          isDirty: true,
          unsyncable: true,
        }),
      ]);

      // 2. Once the worker admits ownership, the session stays dirty yet
      //    becomes syncable again (no false prompt on a healthy worker queue).
      const acceptedCallId = pendingBodyUpdateCallIds.shift();
      if (acceptedCallId === undefined) {
        throw new Error("expected an outstanding body/update call");
      }
      pair.worker.post(
        {
          frame: "result",
          callId: acceptedCallId,
          result: {
            outcome: "ok",
            value: {
              outcome: { kind: "queued", reason: "worker accepted" },
              admission: { kind: "worker-owned", dirtyRevision: 2 },
            },
          },
        },
        [],
      );
      await waitFor(() => {
        expect(registry.unsyncableWork()).toEqual([]);
      });
      expect(handle.store.getState().isDirty).toBe(true);

      // 3. When the worker drops a subsequent body/update, the unjournaled
      //    renderer edit stays unsyncable and blocks Restart with a prompt.
      typeParagraph("dropped edit");
      expect(pendingBodyUpdateCallIds).toHaveLength(1);
      const droppedCallId = pendingBodyUpdateCallIds.shift();
      if (droppedCallId === undefined) {
        throw new Error("expected a second body/update call");
      }
      pair.worker.post(
        {
          frame: "result",
          callId: droppedCallId,
          result: {
            outcome: "ok",
            value: {
              outcome: {
                kind: "dropped",
                reason: "worker holds no replica",
              },
              admission: { kind: "refused" },
            },
          },
        },
        [],
      );
      await waitFor(() => {
        expect(errorSpy).toHaveBeenCalledTimes(1);
      });

      expect(pendingBodyUpdateCallIds).toHaveLength(0);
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
      main.dispose();
      unsubscribeWorker();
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

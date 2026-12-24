import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  type RenderResult,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type {
  SessionImportCandidate,
  SessionImportCandidateState,
  SessionImportGroup,
} from "@traycer/protocol/host/session-import/candidate";
import type { SessionImportScanTotals } from "@traycer/protocol/host/session-import/scan";
import type { StreamCloseReason } from "@traycer-clients/shared/host-transport/i-stream-session";
import type {
  SessionImportScanCallbacks,
  SessionImportScanClientOptions,
} from "@traycer-clients/shared/host-transport/session-import-scan-client";
import type { SessionImportStatusResponse } from "@traycer/protocol/host/session-import/contracts";
import type { SessionImportRunRequest } from "@/components/session-import/session-import-run-handle";
import type { SessionImportSurface } from "@/components/session-import/session-import-tone";
import type { StreamRuntimeBinding } from "@/lib/host/stream-runtime-context";
import {
  importedCountNoun,
  SESSION_IMPORT_DEFAULT_SCAN_WINDOW,
  sessionImportGroupKey,
} from "@/components/session-import/session-import-model";

/**
 * Captures the callbacks the REAL `useSessionImportScan` hook hands to
 * `SessionImportScanClient`, so a test can play server frames straight into
 * the reducer via `onGroup` / `onProviderFailed` / `onComplete` - the same
 * seam `migration-run-controller.test.tsx` uses for the migration stream.
 * Mocking one level up (the hook itself) would skip the reducer entirely,
 * which is the thing this suite is meant to cover.
 */
interface ScanClientHarness {
  callbacks: SessionImportScanCallbacks | null;
  updatedAfter: number | null | undefined;
  readonly close: Mock<() => void>;
}

const scanClient = vi.hoisted((): ScanClientHarness => ({
  callbacks: null,
  updatedAfter: undefined,
  close: vi.fn(),
}));

const startSessionImportRunMock = vi.hoisted(() =>
  vi.fn<
    (
      request: SessionImportRunRequest,
      binding: StreamRuntimeBinding | null,
    ) => void
  >(),
);
const attachSessionImportRunMock = vi.hoisted(() => vi.fn());
const sessionImportCheckStatusMock = vi.hoisted(() => ({
  data: {
    active: null,
    lastCompleted: null,
  } as SessionImportStatusResponse | undefined,
  isError: false,
  isFetching: false,
  isPending: false,
  isSuccess: true,
  refetch: vi.fn(),
}));
const analyticsTrackMock = vi.hoisted(() => vi.fn());
const taskOpenedMock = vi.hoisted(() => vi.fn());

vi.mock(
  "@traycer-clients/shared/host-transport/session-import-scan-client",
  () => ({
    SessionImportScanClient: class {
      constructor(options: SessionImportScanClientOptions) {
        scanClient.callbacks = options.callbacks;
        scanClient.updatedAfter = options.updatedAfter;
      }

      close(): void {
        scanClient.close();
      }
    },
  }),
);

/**
 * Stands in for the app-wide stream binding. A non-null client is all
 * `useSessionImportScan` needs to proceed past its null-guard; the fake
 * `SessionImportScanClient` above never touches it. Its identity must be
 * STABLE: the real `useWsStreamClient` is a `useSyncExternalStore` read that
 * returns the same client across renders, and the scan effect keys its
 * subscription on that identity - a stub minted per render would re-subscribe
 * forever.
 *
 * Client and host live in one mutable value because the real binding carries
 * them that way, which is what lets a test replace the transport while naming
 * the same machine (a reconnect) or a different one (a host switch).
 */
interface StreamBindingHarness {
  client: object;
  hostId: string | null;
}

const streamBinding = vi.hoisted((): StreamBindingHarness => ({
  client: { stream: "test" },
  hostId: "host-a",
}));
vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useWsStreamClient: () => streamBinding.client,
  useStreamHostId: () => streamBinding.hostId,
  useStreamRuntimeBinding: () => ({
    wsStreamClient: streamBinding.client,
    hostId: streamBinding.hostId,
    retain: null,
  }),
}));

// The wizard warms the TARGET host's harness catalog while the user is still
// choosing sessions (it is what lets an `auto` default survive an import to a
// remote host). Both hooks reach the host runtime, which this suite does not
// stand up - and the warm is a side effect, not what any test here asserts, so
// they are stubbed at the same seam as the stream binding above.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  useGuiHarnessesQueryForClient: () => ({ data: undefined }),
}));

vi.mock("@/components/session-import/session-import-run-handle", () => ({
  attachSessionImportRun: attachSessionImportRunMock,
  startSessionImportRun: startSessionImportRunMock,
}));

// Imported rows delegate their navigation to a separate host mutation. Keep
// this suite focused on wizard wiring and selection semantics; the button's
// destination and navigation checks belong to its own component test.
vi.mock("@/components/session-import/session-import-open-task-button", () => ({
  SessionImportOpenTaskButton: (props: {
    readonly onTaskOpened: () => void;
    readonly onBeforeTaskOpen: (() => Promise<boolean>) | null;
  }) => (
    <button type="button" aria-label="Open task" onClick={props.onTaskOpened}>
      Open task
    </button>
  ),
}));

vi.mock("@/hooks/session-import/use-session-import-check-status-query", () => ({
  useSessionImportCheckStatus: () => sessionImportCheckStatusMock,
}));

vi.mock("@/lib/analytics", () => ({
  Analytics: { getInstance: () => ({ track: analyticsTrackMock }) },
  AnalyticsEvent: { SessionImportStarted: "session_import_started" },
}));

import {
  SessionImportWizard,
  type SessionImportSecondaryAction,
} from "@/components/session-import/session-import-wizard";
import { useSessionImportScan } from "@/components/session-import/use-session-import-scan";
import {
  sessionImportRunFor,
  useSessionImportRunStore,
} from "@/stores/session-import/session-import-run-store";

/**
 * Stands in for the two real callers (`SessionImportDialog`,
 * `OnboardingPage`): both start their own `useSessionImportScan` and hand the
 * handle down as a prop, gated on the run store being idle exactly like the
 * dialog does. Routing through this keeps every test's scan-client mock
 * (`scanClient.callbacks`) working unchanged - only the wizard's own prop
 * shape moved.
 */
function TestWizard(props: {
  readonly surface: SessionImportSurface;
  readonly onImportStarted: () => void;
  readonly secondaryAction: SessionImportSecondaryAction | null;
}) {
  const runIdle = useSessionImportRunStore(
    (state) =>
      sessionImportRunFor(state, streamBinding.hostId).status === "idle",
  );
  const scan = useSessionImportScan(runIdle);
  return (
    <SessionImportWizard
      {...props}
      hostPicker={null}
      scan={scan}
      onTaskOpened={taskOpenedMock}
      onBeforeTaskOpen={null}
    />
  );
}

const ZERO_TOTALS: SessionImportScanTotals = {
  groups: 0,
  sessions: 0,
  importable: 0,
  alreadyInTraycer: 0,
  unreadable: 0,
};

const IMPORTABLE_STATE: SessionImportCandidateState = { kind: "importable" };

function alreadyInTraycerState(): SessionImportCandidateState {
  return { kind: "already_in_traycer", epicId: "epic-1", chatId: "chat-1" };
}

function unreadableState(): SessionImportCandidateState {
  return {
    kind: "unreadable",
    reason: "source_unreadable",
    detail: "Corrupt session file",
  };
}

function candidate(input: {
  readonly harness: GuiHarnessId;
  readonly nativeSessionId: string;
  readonly title: string;
  readonly state: SessionImportCandidateState;
  readonly updatedAt?: number;
}): SessionImportCandidate {
  return {
    harness: input.harness,
    nativeSessionId: input.nativeSessionId,
    title: input.title,
    firstPrompt: null,
    createdAt: 1_000,
    updatedAt: input.updatedAt ?? 1_000,
    messageCount: null,
    hasSubagents: false,
    state: input.state,
  };
}

function importableCandidate(
  harness: GuiHarnessId,
  nativeSessionId: string,
  title: string,
): SessionImportCandidate {
  return candidate({
    harness,
    nativeSessionId,
    title,
    state: IMPORTABLE_STATE,
  });
}

function alreadyInTraycerCandidate(
  harness: GuiHarnessId,
  nativeSessionId: string,
  title: string,
): SessionImportCandidate {
  return candidate({
    harness,
    nativeSessionId,
    title,
    state: alreadyInTraycerState(),
  });
}

function unreadableCandidate(
  harness: GuiHarnessId,
  nativeSessionId: string,
  title: string,
): SessionImportCandidate {
  return candidate({
    harness,
    nativeSessionId,
    title,
    state: unreadableState(),
  });
}

function folderGroup(input: {
  readonly path: string;
  readonly sessions: ReadonlyArray<SessionImportCandidate>;
}): SessionImportGroup {
  return {
    location: { kind: "folder", path: input.path, workspaceId: null },
    gitBacked: false,
    sessions: [...input.sessions],
  };
}

function missingFolderGroup(input: {
  readonly path: string;
  readonly sessions: ReadonlyArray<SessionImportCandidate>;
}): SessionImportGroup {
  return {
    location: { kind: "missing_folder", path: input.path },
    gitBacked: false,
    sessions: [...input.sessions],
  };
}

function renderWizard(onImportStarted: () => void): RenderResult {
  return render(
    <TestWizard
      surface="dialog"
      onImportStarted={onImportStarted}
      secondaryAction={null}
    />,
  );
}

function findProviderPill(harness: GuiHarnessId): HTMLElement {
  const pill = screen
    .getAllByTestId("session-import-provider-pill")
    .find((element) => element.getAttribute("data-harness") === harness);
  if (pill === undefined) {
    throw new Error(`Expected a provider pill for harness ${harness}`);
  }
  return pill;
}

/**
 * Replays what the stream runtime does when its client is replaced: publishes
 * a new client (and whichever machine it now dials) and lets the wizard
 * re-render, which is the only thing that re-runs the scan effect.
 */
function replaceStreamClient(
  rerender: RenderResult["rerender"],
  hostId: string,
): void {
  streamBinding.client = { stream: hostId };
  streamBinding.hostId = hostId;
  rerender(
    <TestWizard
      surface="dialog"
      onImportStarted={vi.fn()}
      secondaryAction={null}
    />,
  );
}

const FATAL_CLOSE: StreamCloseReason = {
  kind: "fatalError",
  signInVerdict: null,
  details: {
    code: "INTERNAL",
    reason: "The host stopped answering mid-scan.",
    incompatibleMethods: null,
    upgradeGuidance: null,
  },
};

function requireCallbacks(): SessionImportScanCallbacks {
  const callbacks = scanClient.callbacks;
  if (callbacks === null) {
    throw new Error("Expected the scan client's callbacks to be captured.");
  }
  return callbacks;
}

function requireGroupElement(groupKey: string): HTMLElement {
  const groups = screen.getAllByTestId("session-import-group");
  const match = groups.find(
    (element) => element.getAttribute("data-group-key") === groupKey,
  );
  if (match === undefined) {
    throw new Error(`Expected a group element for key ${groupKey}`);
  }
  return match;
}

beforeEach(() => {
  streamBinding.client = { stream: "host-a" };
  streamBinding.hostId = "host-a";
  scanClient.callbacks = null;
  scanClient.updatedAfter = undefined;
  scanClient.close.mockClear();
  startSessionImportRunMock.mockClear();
  attachSessionImportRunMock.mockClear();
  sessionImportCheckStatusMock.data = {
    active: null,
    lastCompleted: null,
  };
  sessionImportCheckStatusMock.isError = false;
  sessionImportCheckStatusMock.isFetching = false;
  sessionImportCheckStatusMock.isPending = false;
  sessionImportCheckStatusMock.isSuccess = true;
  sessionImportCheckStatusMock.refetch.mockClear();
  analyticsTrackMock.mockClear();
  taskOpenedMock.mockClear();
  useSessionImportRunStore.setState({ runs: new Map() });
});

afterEach(() => {
  cleanup();
  useSessionImportRunStore.setState({ runs: new Map() });
});

describe("<SessionImportWizard />", () => {
  it("fills in progressively as group frames arrive and clears the spinner on complete", () => {
    renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    expect(screen.getByTestId("session-import-scan-spinner")).toBeTruthy();
    expect(screen.queryAllByTestId("session-import-group")).toHaveLength(0);

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [importableCandidate("claude", "s1", "First session")],
        }),
      );
    });

    expect(screen.queryAllByTestId("session-import-group")).toHaveLength(1);
    expect(screen.getByTestId("session-import-scan-spinner")).toBeTruthy();

    act(() => {
      callbacks.onComplete(ZERO_TOTALS);
    });

    expect(screen.queryByTestId("session-import-scan-spinner")).toBeNull();
  });

  it("keeps a group's rows collapsed until its toggle is clicked, twice", () => {
    renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [
            importableCandidate("claude", "s1", "Session one"),
            importableCandidate("claude", "s2", "Session two"),
            importableCandidate("claude", "s3", "Session three"),
          ],
        }),
      );
    });

    expect(screen.queryAllByTestId("session-import-row")).toHaveLength(0);

    fireEvent.click(screen.getByTestId("session-import-group-toggle"));
    expect(screen.getAllByTestId("session-import-row")).toHaveLength(3);

    fireEvent.click(screen.getByTestId("session-import-group-toggle"));
    expect(screen.queryAllByTestId("session-import-row")).toHaveLength(0);
  });

  it("pre-selects every importable candidate, including a missing-folder group's", () => {
    renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [
            importableCandidate("claude", "s1", "Session one"),
            importableCandidate("claude", "s2", "Session two"),
          ],
        }),
      );
    });
    act(() => {
      callbacks.onGroup(
        missingFolderGroup({
          path: "/repo/gone",
          sessions: [importableCandidate("codex", "s3", "Orphaned session")],
        }),
      );
    });

    expect(screen.getByTestId("session-import-submit").textContent).toBe(
      "Import 3 sessions",
    );
    // The "Folder not found" pill is gone: a missing folder now renders under
    // the shared "Deleted Folders" header instead of its own per-folder pill.
    expect(screen.getByText("Deleted Folders")).toBeTruthy();
  });

  it("folds two missing-folder groups into one Deleted Folders group, showing each row's own folder and toggling all of them together", () => {
    renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        missingFolderGroup({
          path: "/repo/gone-a",
          sessions: [
            importableCandidate("claude", "s1", "Session from gone-a"),
          ],
        }),
      );
    });
    act(() => {
      callbacks.onGroup(
        missingFolderGroup({
          path: "/repo/gone-b",
          sessions: [importableCandidate("codex", "s2", "Session from gone-b")],
        }),
      );
    });

    // Both missing folders fold into ONE rendered group.
    expect(screen.getAllByTestId("session-import-group")).toHaveLength(1);
    expect(screen.getByText("Deleted Folders")).toBeTruthy();

    fireEvent.click(screen.getByTestId("session-import-group-toggle"));
    const folderLabels = screen
      .getAllByTestId("session-import-row-folder")
      .map((element) => element.textContent);
    expect(folderLabels).toEqual(
      expect.arrayContaining(["/repo/gone-a", "/repo/gone-b"]),
    );

    // The group's own checkbox governs every row across both folders.
    fireEvent.click(screen.getByTestId("session-import-group-select"));
    for (const row of screen.getAllByTestId("session-import-row")) {
      expect(row.getAttribute("aria-checked")).not.toBe("true");
    }

    fireEvent.click(screen.getByTestId("session-import-group-select"));
    for (const row of screen.getAllByTestId("session-import-row")) {
      expect(row.getAttribute("aria-checked")).toBe("true");
    }
  });

  it("marks the unreadable row disabled and unticked, the importable one ticked", () => {
    renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [
            importableCandidate("claude", "s1", "Importable session"),
            unreadableCandidate("claude", "s3", "Broken session"),
          ],
        }),
      );
    });
    fireEvent.click(screen.getByTestId("session-import-group-toggle"));

    const rows = screen.getAllByTestId("session-import-row");
    expect(rows).toHaveLength(2);

    const unavailableRows = rows.filter(
      (row) => row.getAttribute("data-selectable") === "false",
    );
    expect(unavailableRows).toHaveLength(1);
    for (const row of unavailableRows) {
      expect(row.getAttribute("aria-checked")).not.toBe("true");
    }

    const selectableRows = rows.filter(
      (row) => row.getAttribute("data-selectable") === "true",
    );
    expect(selectableRows).toHaveLength(1);
    expect(selectableRows[0].getAttribute("aria-checked")).toBe("true");
  });

  it("keeps an unavailable row's tooltip reachable and refuses to toggle it", () => {
    renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [
            importableCandidate("claude", "s1", "Importable session"),
            unreadableCandidate("claude", "s2", "Broken session"),
          ],
        }),
      );
    });
    fireEvent.click(screen.getByTestId("session-import-group-toggle"));

    const row = screen.getByRole("checkbox", { name: "Broken session" });
    // A DOM-disabled button emits no pointer events in a real browser, which
    // is exactly what used to silence this tooltip. jsdom dispatches to
    // disabled nodes anyway, so the absent attribute is the honest proxy.
    expect(row.hasAttribute("disabled")).toBe(false);
    expect(row.getAttribute("aria-disabled")).toBe("true");

    fireEvent.focus(row);
    expect(screen.getByRole("tooltip").textContent).toContain(
      "Corrupt session file",
    );

    fireEvent.click(row);
    expect(screen.getByTestId("session-import-submit").textContent).toBe(
      "Import 1 session",
    );
  });

  it("never renders an already-imported session, whichever host sent it", () => {
    // A current host hides these at the scan; this is the client-side backstop
    // for an older host that still streams them.
    renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [
            importableCandidate("claude", "s1", "New session"),
            alreadyInTraycerCandidate("claude", "s2", "Already there"),
          ],
        }),
      );
    });
    fireEvent.click(screen.getByTestId("session-import-group-toggle"));

    expect(screen.getAllByTestId("session-import-row")).toHaveLength(1);
    expect(screen.queryByText("Already there")).toBeNull();
    expect(screen.queryByText("In Traycer")).toBeNull();
  });

  it("shows imported rows after a compatible scan and opens their task without selecting them", () => {
    renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [
            importableCandidate("claude", "s1", "New session"),
            alreadyInTraycerCandidate("claude", "s2", "Already there"),
          ],
        }),
      );
      callbacks.onImportedSupport("supported");
    });

    const showImported = screen.getByTestId("session-import-show-imported");
    expect(showImported.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(showImported);
    fireEvent.click(screen.getByTestId("session-import-group-toggle"));

    const rows = screen.getAllByTestId("session-import-row");
    expect(rows).toHaveLength(2);
    const importedRow = rows.find((row) =>
      row.textContent.includes("Already there"),
    );
    if (importedRow === undefined) {
      throw new Error("Expected imported row to be visible");
    }
    expect(importedRow.getAttribute("data-selectable")).toBe("false");
    expect(importedRow.getAttribute("role")).not.toBe("checkbox");
    expect(screen.getByRole("button", { name: "Open task" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Open task" }));
    expect(taskOpenedMock).toHaveBeenCalledTimes(1);
    expect(startSessionImportRunMock).not.toHaveBeenCalled();
  });

  it("keeps an imported-only group visible while disabling Import", () => {
    renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [
            alreadyInTraycerCandidate("claude", "s1", "Already there"),
          ],
        }),
      );
      callbacks.onImportedSupport("supported");
    });
    fireEvent.click(screen.getByTestId("session-import-show-imported"));

    expect(screen.getAllByTestId("session-import-group")).toHaveLength(1);
    expect(
      screen.getByTestId("session-import-submit").getAttribute("disabled"),
    ).toBe("");
    expect(screen.getByTestId("session-import-submit").textContent).toBe(
      "Import 0 sessions",
    );
  });

  it("preserves importable picks and expanded groups while toggling imported visibility", () => {
    renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [
            importableCandidate("claude", "s1", "New session"),
            alreadyInTraycerCandidate("claude", "s2", "Already there"),
          ],
        }),
      );
      callbacks.onImportedSupport("supported");
    });

    const showImported = screen.getByTestId("session-import-show-imported");
    fireEvent.click(showImported);
    fireEvent.click(screen.getByTestId("session-import-group-toggle"));
    expect(
      screen
        .getByRole("checkbox", { name: "New session" })
        .getAttribute("aria-checked"),
    ).toBe("true");

    fireEvent.click(showImported);
    expect(screen.queryByText("Already there")).toBeNull();
    fireEvent.click(showImported);
    expect(
      screen
        .getByTestId("session-import-group-toggle")
        .getAttribute("aria-expanded"),
    ).toBe("true");
    expect(
      screen
        .getByRole("checkbox", { name: "New session" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("opens the scan bounded to the default window", () => {
    const before = Date.now();
    renderWizard(vi.fn());
    const after = Date.now();

    const windowDays = SESSION_IMPORT_DEFAULT_SCAN_WINDOW;
    if (windowDays === null) {
      throw new Error("the default scan window is expected to be bounded");
    }
    const windowMs = windowDays * 24 * 60 * 60 * 1000;
    const bound = scanClient.updatedAfter;
    if (typeof bound !== "number") {
      throw new Error("scan opened with no updatedAfter bound");
    }
    expect(bound).toBeGreaterThanOrEqual(before - windowMs);
    expect(bound).toBeLessThanOrEqual(after - windowMs);
  });

  it("counts only pickable sessions in the footer's denominator", () => {
    renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [
            importableCandidate("claude", "s1", "Importable session"),
            alreadyInTraycerCandidate("claude", "s2", "Already there"),
            unreadableCandidate("claude", "s3", "Broken session"),
          ],
        }),
      );
    });

    expect(
      screen.getByTestId("session-import-selection-count").textContent,
    ).toBe("1 session selected");
  });

  it("the submit button and the selection count agree with importedCountNoun - one shared source, not two copies of the word", () => {
    renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [importableCandidate("claude", "s1", "Session one")],
        }),
      );
    });

    // n = 1: both surfaces agree with the helper's own answer, never a
    // hardcoded "session"/"sessions" literal - a future copy change that
    // moves the table in `importedCountNoun` moves both assertions with it.
    expect(screen.getByTestId("session-import-submit").textContent).toBe(
      `Import 1 ${importedCountNoun(1)}`,
    );
    expect(
      screen.getByTestId("session-import-selection-count").textContent,
    ).toBe(`1 ${importedCountNoun(1)} selected`);

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/b",
          sessions: [importableCandidate("codex", "s2", "Session two")],
        }),
      );
    });

    // n = 2: same two surfaces, same shared source.
    expect(screen.getByTestId("session-import-submit").textContent).toBe(
      `Import 2 ${importedCountNoun(2)}`,
    );
    expect(
      screen.getByTestId("session-import-selection-count").textContent,
    ).toBe(`2 ${importedCountNoun(2)} selected`);
  });

  it("shows the scan's own failure inline, with the groups it already delivered still on screen", () => {
    renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [importableCandidate("claude", "s1", "Claude session")],
        }),
      );
    });
    act(() => {
      callbacks.onConnectionStatus("closed", FATAL_CLOSE);
    });

    expect(
      screen.getByTestId("session-import-scan-error").textContent,
    ).toContain("The host stopped answering mid-scan.");
    expect(screen.getAllByTestId("session-import-group")).toHaveLength(1);
    expect(screen.queryByTestId("session-import-empty")).toBeNull();
  });

  it("clears and restores one group's selection via its own checkbox, leaving the other group alone", () => {
    renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [
            importableCandidate("claude", "s1", "Session one"),
            importableCandidate("claude", "s2", "Session two"),
          ],
        }),
      );
    });
    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/b",
          sessions: [importableCandidate("codex", "s3", "Session three")],
        }),
      );
    });

    expect(screen.getByTestId("session-import-submit").textContent).toBe(
      "Import 3 sessions",
    );

    const groupAKey = sessionImportGroupKey({
      kind: "folder",
      path: "/repo/a",
      workspaceId: null,
    });
    const groupASelect = within(requireGroupElement(groupAKey)).getByTestId(
      "session-import-group-select",
    );

    fireEvent.click(groupASelect);
    expect(screen.getByTestId("session-import-submit").textContent).toBe(
      "Import 1 session",
    );

    fireEvent.click(groupASelect);
    expect(screen.getByTestId("session-import-submit").textContent).toBe(
      "Import 3 sessions",
    );
  });

  it("narrows visible groups on search without changing the submit count", () => {
    renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/alpha",
          sessions: [importableCandidate("claude", "s1", "Alpha work")],
        }),
      );
    });
    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/beta",
          sessions: [importableCandidate("claude", "s2", "Beta work")],
        }),
      );
    });

    expect(screen.getAllByTestId("session-import-group")).toHaveLength(2);
    expect(screen.getByTestId("session-import-submit").textContent).toBe(
      "Import 2 sessions",
    );

    fireEvent.change(screen.getByTestId("session-import-search"), {
      target: { value: "alpha" },
    });

    expect(screen.getAllByTestId("session-import-group")).toHaveLength(1);
    expect(screen.getByTestId("session-import-submit").textContent).toBe(
      "Import 2 sessions, 1 hidden",
    );
    expect(
      screen.getByTestId("session-import-selection-count").textContent,
    ).toContain("1 hidden by your search");

    act(() => callbacks.onComplete(ZERO_TOTALS));
    fireEvent.change(screen.getByTestId("session-import-search"), {
      target: { value: "no matching session" },
    });
    expect(
      screen.getByText("No sessions match “no matching session”"),
    ).toBeTruthy();
    expect(screen.queryByTestId("session-import-selection-count")).toBeNull();
    expect(screen.getByTestId("session-import-submit").textContent).toBe(
      "Import 2 hidden sessions",
    );

    fireEvent.change(screen.getByTestId("session-import-search"), {
      target: { value: "" },
    });

    expect(screen.getAllByTestId("session-import-group")).toHaveLength(2);
  });

  it("names the sessions a search hides on the Import button, and Deselect all drops them and focuses the search", () => {
    renderWizard(vi.fn());
    act(() => {
      requireCallbacks().onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [
            importableCandidate("claude", "s1", "Alpha one"),
            importableCandidate("claude", "s2", "Alpha two"),
            importableCandidate("claude", "s3", "Beta work"),
          ],
        }),
      );
      requireCallbacks().onComplete(ZERO_TOTALS);
    });
    const search = screen.getByTestId("session-import-search");
    const submit = screen.getByTestId("session-import-submit");

    fireEvent.change(search, { target: { value: "Alpha" } });
    expect(submit.textContent).toBe("Import 3 sessions, 1 hidden");

    fireEvent.change(search, { target: { value: "no matching session" } });
    expect(submit.textContent).toBe("Import 3 hidden sessions");

    const clear = screen.getByRole("button", { name: "Deselect all 3" });
    clear.focus();
    fireEvent.click(clear);

    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: "" } });
    expect(screen.getByTestId("session-import-submit").textContent).toBe(
      "Import 0 sessions",
    );
  });

  it("shows a pill per harness with live counts, and switching one off hides its group and drops it from the submission", () => {
    renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [importableCandidate("claude", "s1", "Claude session")],
        }),
      );
    });

    expect(screen.getAllByTestId("session-import-provider-pill")).toHaveLength(
      1,
    );

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/b",
          sessions: [
            importableCandidate("codex", "s2", "Codex session"),
            importableCandidate("codex", "s3", "Second codex session"),
          ],
        }),
      );
    });

    // The app's provider order puts codex ahead of claude regardless of which
    // one the scan happened to report first.
    const pills = screen.getAllByTestId("session-import-provider-pill");
    expect(pills.map((pill) => pill.getAttribute("data-harness"))).toEqual([
      "codex",
      "claude",
    ]);
    expect(findProviderPill("codex").textContent).toContain("2");
    expect(findProviderPill("claude").textContent).toContain("1");
    expect(screen.getAllByTestId("session-import-group")).toHaveLength(2);

    fireEvent.click(findProviderPill("codex"));

    expect(screen.getAllByTestId("session-import-group")).toHaveLength(1);
    expect(findProviderPill("codex").getAttribute("aria-checked")).toBe(
      "false",
    );
    // The pill still reports what the scan actually found - switching a
    // provider out is scope, not amnesia about its count.
    expect(findProviderPill("codex").textContent).toContain("2");

    fireEvent.click(screen.getByRole("button", { name: "Import 1 session" }));

    expect(startSessionImportRunMock).toHaveBeenCalledTimes(1);
    expect(startSessionImportRunMock.mock.calls[0][0].selections).toEqual([
      { harness: "claude", nativeSessionId: "s1" },
    ]);
  });

  it("keeps a populated onboarding scan blocked while the status check is pending", () => {
    sessionImportCheckStatusMock.data = undefined;
    sessionImportCheckStatusMock.isPending = true;
    sessionImportCheckStatusMock.isFetching = true;
    sessionImportCheckStatusMock.isSuccess = false;

    const onImportStarted = vi.fn();
    render(
      <TestWizard
        surface="onboarding"
        onImportStarted={onImportStarted}
        secondaryAction={null}
      />,
    );
    const callbacks = requireCallbacks();
    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [importableCandidate("claude", "s1", "Onboarding session")],
        }),
      );
    });

    const submit = screen.getByTestId("session-import-submit");
    expect(submit.hasAttribute("disabled")).toBe(true);
    fireEvent.click(submit);
    expect(startSessionImportRunMock).not.toHaveBeenCalled();
    expect(onImportStarted).not.toHaveBeenCalled();
    expect(screen.getByTestId("session-import-status-spinner")).toBeTruthy();
  });

  it("attaches to an import already running on the host without submitting scan selections", () => {
    const activeRun = { runId: "run-active", done: 1, total: 2 };
    sessionImportCheckStatusMock.data = {
      active: activeRun,
      lastCompleted: null,
    };

    const onImportStarted = vi.fn();
    renderWizard(onImportStarted);
    const callbacks = requireCallbacks();
    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [importableCandidate("claude", "s1", "Existing selection")],
        }),
      );
    });

    expect(attachSessionImportRunMock).toHaveBeenCalledWith(
      expect.objectContaining({ hostId: "host-a" }),
      activeRun,
    );
    const submit = screen.getByTestId("session-import-submit");
    expect(submit.hasAttribute("disabled")).toBe(true);
    fireEvent.click(submit);
    expect(startSessionImportRunMock).not.toHaveBeenCalled();
    expect(onImportStarted).not.toHaveBeenCalled();
  });

  it("allows an idle status answer to submit the populated selection", () => {
    const onImportStarted = vi.fn();
    renderWizard(onImportStarted);
    const callbacks = requireCallbacks();
    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [importableCandidate("claude", "s1", "Idle session")],
        }),
      );
    });

    const submit = screen.getByTestId("session-import-submit");
    expect(submit.hasAttribute("disabled")).toBe(false);
    fireEvent.click(submit);
    expect(startSessionImportRunMock).toHaveBeenCalledTimes(1);
    expect(onImportStarted).toHaveBeenCalledTimes(1);
  });

  it("blocks on a status error and offers a retry", () => {
    sessionImportCheckStatusMock.data = undefined;
    sessionImportCheckStatusMock.isError = true;
    sessionImportCheckStatusMock.isSuccess = false;

    renderWizard(vi.fn());
    const callbacks = requireCallbacks();
    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [importableCandidate("claude", "s1", "Retry session")],
        }),
      );
    });

    expect(screen.getByRole("alert").textContent).toContain(
      "Couldn’t check for an active import.",
    );
    expect(
      screen.getByTestId("session-import-submit").hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(sessionImportCheckStatusMock.refetch).toHaveBeenCalledTimes(1);
    expect(startSessionImportRunMock).not.toHaveBeenCalled();
  });

  it("shows an inline provider-failure notice without blocking groups delivered after it", () => {
    renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onProviderFailed({
        harness: "codex",
        reason: "source_unreadable",
        detail: "Could not read ~/.codex/sessions",
      });
    });

    const notice = screen.getByTestId("session-import-provider-failure");
    expect(notice.textContent).toContain("Could not read ~/.codex/sessions");

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [importableCandidate("claude", "s1", "Claude session")],
        }),
      );
    });

    expect(screen.getAllByTestId("session-import-group")).toHaveLength(1);
    expect(screen.getByTestId("session-import-provider-failure")).toBeTruthy();
  });

  it("says sessions are MISSING, not unreadable, when the failing provider already delivered rows", () => {
    renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [importableCandidate("codex", "s1", "Codex session")],
        }),
      );
      callbacks.onProviderFailed({
        harness: "codex",
        reason: "source_unreadable",
        detail: "Listed 1 Codex session, then Codex stopped responding.",
      });
    });

    const notice = screen.getByTestId("session-import-provider-failure");
    expect(notice.textContent).toContain("Some Codex sessions are missing.");
    expect(notice.textContent).not.toContain("Couldn’t read");
    expect(notice.textContent).toContain("then Codex stopped responding.");
    // The row the walk did produce is still on offer.
    expect(screen.getAllByTestId("session-import-group")).toHaveLength(1);
  });

  it("submits ticked candidates with a titles map keyed by harness:nativeSessionId and notifies the caller", () => {
    const onImportStarted = vi.fn();
    renderWizard(onImportStarted);
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [
            importableCandidate("claude", "s1", "Alpha session"),
            alreadyInTraycerCandidate("claude", "s2", "Already there"),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByTestId("session-import-submit"));

    expect(startSessionImportRunMock).toHaveBeenCalledTimes(1);
    const request = startSessionImportRunMock.mock.calls[0][0];
    expect(request.selections).toEqual([
      { harness: "claude", nativeSessionId: "s1" },
    ]);
    expect(request.titles.size).toBe(1);
    expect(request.titles.get("claude:s1")).toBe("Alpha session");
    expect(onImportStarted).toHaveBeenCalledTimes(1);
    expect(analyticsTrackMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the groups and the user's ticks when the transport comes back on the same host", () => {
    const { rerender } = renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [
            importableCandidate("claude", "s1", "Session one"),
            importableCandidate("claude", "s2", "Session two"),
          ],
        }),
      );
    });
    fireEvent.click(screen.getByTestId("session-import-group-toggle"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Session two" }));

    expect(screen.getByTestId("session-import-submit").textContent).toBe(
      "Import 1 session",
    );

    replaceStreamClient(rerender, "host-a");

    expect(screen.getAllByTestId("session-import-group")).toHaveLength(1);
    // The deliberate untick is the point: a reconnect that re-delivered the
    // group and re-applied the pre-select-on-arrival rule would silently put
    // "Session two" back.
    expect(screen.getByTestId("session-import-submit").textContent).toBe(
      "Import 1 session",
    );
  });

  it("drops the previous host's groups and selection when the stream switches machines", () => {
    const { rerender } = renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [importableCandidate("claude", "s1", "Session one")],
        }),
      );
    });

    expect(screen.getByTestId("session-import-submit").textContent).toBe(
      "Import 1 session",
    );

    replaceStreamClient(rerender, "host-b");

    // Host B has never heard of `claude:s1`, and its own `/repo/a` - if it has
    // one at all - is a different directory. Carrying either across would
    // submit one machine's sessions to another.
    expect(screen.queryAllByTestId("session-import-group")).toHaveLength(0);
    expect(screen.getByTestId("session-import-submit").textContent).toBe(
      "Import 0 sessions",
    );
    expect(screen.getByTestId("session-import-scan-spinner")).toBeTruthy();
  });

  it("keeps a switched-off harness's pill after a rescan returns nothing for it, and restores its rows once switched back on", () => {
    const { rerender } = renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [importableCandidate("claude", "s1", "Claude session")],
        }),
      );
    });
    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/b",
          sessions: [importableCandidate("codex", "s2", "Codex session")],
        }),
      );
    });

    fireEvent.click(findProviderPill("codex"));
    expect(screen.getAllByTestId("session-import-group")).toHaveLength(1);

    // A fresh scan (a host switch) keeps disabledHarnesses and nothing else,
    // so this one lands with codex still switched out and no codex session in
    // sight - yet the pill has to survive with no group left to read a count
    // off, because it is the only way back to turning codex on again.
    replaceStreamClient(rerender, "host-b");
    const rescanned = requireCallbacks();
    act(() => {
      rescanned.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [importableCandidate("claude", "s3", "Claude session")],
        }),
      );
    });
    act(() => {
      rescanned.onComplete(ZERO_TOTALS);
    });

    const codexPillAfterRescan = findProviderPill("codex");
    expect(codexPillAfterRescan.getAttribute("aria-checked")).toBe("false");
    // The scan settled with nothing for codex, so the pill says 0 plainly -
    // the old "—" placeholder read as a minus control.
    expect(codexPillAfterRescan.textContent).toContain("0");

    fireEvent.click(codexPillAfterRescan);
    act(() => {
      rescanned.onGroup(
        folderGroup({
          path: "/repo/c",
          sessions: [
            importableCandidate("codex", "s4", "Codex session restored"),
          ],
        }),
      );
    });

    expect(screen.getAllByTestId("session-import-group")).toHaveLength(2);
    const restoredGroupKey = sessionImportGroupKey({
      kind: "folder",
      path: "/repo/c",
      workspaceId: null,
    });
    fireEvent.click(
      within(requireGroupElement(restoredGroupKey)).getByTestId(
        "session-import-group-toggle",
      ),
    );
    expect(
      screen
        .getByRole("checkbox", { name: "Codex session restored" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("reports the groups the submission covers, not every group the scan found", () => {
    renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/kept",
          sessions: [importableCandidate("claude", "s1", "Kept session")],
        }),
      );
    });
    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/cleared",
          sessions: [importableCandidate("claude", "s2", "Cleared session")],
        }),
      );
    });
    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/unusable",
          sessions: [
            alreadyInTraycerCandidate("claude", "s3", "Already there"),
            unreadableCandidate("claude", "s4", "Broken session"),
          ],
        }),
      );
    });

    const clearedKey = sessionImportGroupKey({
      kind: "folder",
      path: "/repo/cleared",
      workspaceId: null,
    });
    fireEvent.click(
      within(requireGroupElement(clearedKey)).getByTestId(
        "session-import-group-select",
      ),
    );

    fireEvent.click(screen.getByTestId("session-import-submit"));

    // Two groups the user is not importing from: one they cleared, one that
    // never offered anything pickable.
    expect(analyticsTrackMock).toHaveBeenCalledWith("session_import_started", {
      surface: "dialog",
      session_count: 1,
      group_count: 1,
    });
  });

  it("renders the empty state when the scan completes with nothing found", () => {
    renderWizard(vi.fn());
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onComplete(ZERO_TOTALS);
    });

    expect(screen.getByTestId("session-import-empty")).toBeTruthy();
    expect(screen.queryAllByTestId("session-import-group")).toHaveLength(0);
  });

  it("offers Import more on the summary, and pressing it retires the run and brings the list back", () => {
    render(
      <TestWizard
        surface="dialog"
        onImportStarted={vi.fn()}
        secondaryAction={{ label: "Close", onSelect: vi.fn() }}
      />,
    );
    act(() => {
      const store = useSessionImportRunStore.getState();
      store.markStarting("host-a", new Map([["claude:s1", "One"]]));
      store.applyStarted("host-a", {
        runId: "run-1",
        total: 1,
        attached: false,
      });
      store.applyComplete("host-a", {
        runId: "run-1",
        counts: { imported: 1, skippedAlreadyImported: 0, failed: 0 },
      });
    });
    expect(screen.getByTestId("session-import-summary")).toBeTruthy();
    // The summary holds: nothing retires it but the button (or a reopen).
    expect(screen.queryByTestId("session-import-submit")).toBeNull();
    const more = screen.getByTestId("session-import-more");
    expect(more.textContent).toBe("Import more");

    fireEvent.click(more);

    expect(
      useSessionImportRunStore.getState().runs.get("host-a"),
    ).toBeUndefined();
    expect(screen.queryByTestId("session-import-summary")).toBeNull();
    expect(screen.getByTestId("session-import-submit")).toBeTruthy();
  });

  it("labels the way back from a failed run as Back to sessions", () => {
    renderWizard(vi.fn());
    act(() => {
      const store = useSessionImportRunStore.getState();
      store.markStarting("host-a", new Map());
      store.applyError("host-a");
    });
    expect(screen.getByTestId("session-import-more").textContent).toBe(
      "Back to sessions",
    );
  });

  it("on the onboarding surface, renders its own Import button that starts the run and notifies the caller", () => {
    const onImportStarted = vi.fn();
    render(
      <TestWizard
        surface="onboarding"
        onImportStarted={onImportStarted}
        secondaryAction={null}
      />,
    );
    const callbacks = requireCallbacks();

    act(() => {
      callbacks.onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [importableCandidate("claude", "s1", "Onboarding session")],
        }),
      );
    });

    // Both surfaces submit through the wizard's own button now - the tour used
    // to submit through its Continue instead, which imported the default
    // selection without an explicit ask.
    expect(
      screen.getByTestId("session-import-selection-count").textContent,
    ).toBe("1 of 1 selected");

    fireEvent.click(screen.getByTestId("session-import-submit"));

    expect(startSessionImportRunMock).toHaveBeenCalledTimes(1);
    expect(startSessionImportRunMock.mock.calls[0][0].selections).toEqual([
      { harness: "claude", nativeSessionId: "s1" },
    ]);
    expect(onImportStarted).toHaveBeenCalledTimes(1);
  });

  it("renders onboarding tasks in one flat list ordered by most recent update", () => {
    render(
      <TestWizard
        surface="onboarding"
        onImportStarted={vi.fn()}
        secondaryAction={null}
      />,
    );
    act(() => {
      requireCallbacks().onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [
            candidate({
              harness: "claude",
              nativeSessionId: "s1",
              title: "Oldest task",
              state: IMPORTABLE_STATE,
              updatedAt: 1_000,
            }),
            candidate({
              harness: "claude",
              nativeSessionId: "s2",
              title: "Middle task",
              state: IMPORTABLE_STATE,
              updatedAt: 2_000,
            }),
          ],
        }),
      );
      requireCallbacks().onGroup(
        folderGroup({
          path: "/repo/b",
          sessions: [
            candidate({
              harness: "codex",
              nativeSessionId: "s3",
              title: "Newest task",
              state: IMPORTABLE_STATE,
              updatedAt: 3_000,
            }),
          ],
        }),
      );
    });

    expect(screen.queryByTestId("session-import-group")).toBeNull();
    expect(
      screen
        .getAllByTestId("session-import-row")
        .map((row) => row.getAttribute("aria-label")),
    ).toEqual([
      "Newest task in /repo/b",
      "Middle task in /repo/a",
      "Oldest task in /repo/a",
    ]);
  });

  it("updates onboarding selection when a task is deselected and reselected by the master checkbox", () => {
    const onImportStarted = vi.fn();
    render(
      <TestWizard
        surface="onboarding"
        onImportStarted={onImportStarted}
        secondaryAction={null}
      />,
    );
    act(() => {
      requireCallbacks().onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [
            importableCandidate("claude", "s1", "Session one"),
            importableCandidate("claude", "s2", "Session two"),
          ],
        }),
      );
    });

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Session one in /repo/a" }),
    );
    expect(
      screen.getByTestId("session-import-selection-count").textContent,
    ).toBe("1 of 2 selected");
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Select all available sessions shown",
      }),
    );
    expect(
      screen.getByTestId("session-import-selection-count").textContent,
    ).toBe("2 of 2 selected");

    fireEvent.click(screen.getByTestId("session-import-submit"));
    expect(startSessionImportRunMock.mock.calls[0][0].selections).toEqual([
      { harness: "claude", nativeSessionId: "s1" },
      { harness: "claude", nativeSessionId: "s2" },
    ]);
    expect(onImportStarted).toHaveBeenCalledTimes(1);
  });

  it("preserves onboarding selection and task labels across Sessions and By project views", () => {
    render(
      <TestWizard
        surface="onboarding"
        onImportStarted={vi.fn()}
        secondaryAction={null}
      />,
    );
    act(() => {
      requireCallbacks().onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [
            candidate({
              harness: "claude",
              nativeSessionId: "s1",
              title: "Oldest task",
              state: IMPORTABLE_STATE,
              updatedAt: 1_000,
            }),
            candidate({
              harness: "claude",
              nativeSessionId: "s2",
              title: "Newest task",
              state: IMPORTABLE_STATE,
              updatedAt: 3_000,
            }),
          ],
        }),
      );
      requireCallbacks().onGroup(
        folderGroup({
          path: "/repo/b",
          sessions: [
            candidate({
              harness: "codex",
              nativeSessionId: "s3",
              title: "Middle task",
              state: IMPORTABLE_STATE,
              updatedAt: 2_000,
            }),
          ],
        }),
      );
    });

    expect(
      screen.getByRole("radiogroup", { name: "Import view" }),
    ).toBeTruthy();
    expect(
      screen.getByRole<HTMLInputElement>("radio", { name: "Sessions" }).checked,
    ).toBe(true);
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Newest task in /repo/a" }),
    );
    expect(
      screen.getByTestId("session-import-selection-count").textContent,
    ).toBe("2 of 3 selected");

    fireEvent.click(screen.getByRole("radio", { name: "By project" }));

    expect(
      screen.getByRole<HTMLInputElement>("radio", { name: "By project" })
        .checked,
    ).toBe(true);
    expect(screen.getByText("a", { exact: true })).toBeTruthy();
    expect(screen.getByText("b", { exact: true })).toBeTruthy();
    expect(
      screen.getByRole("checkbox", { name: "a: 1 of 2 sessions selected" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("checkbox", { name: "b: All 1 session selected" }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("checkbox", { name: "Newest task in /repo/a" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      screen
        .getByRole("checkbox", { name: "Oldest task in /repo/a" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      screen
        .getByRole("checkbox", { name: "Middle task in /repo/b" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      screen.queryByRole("button", { name: /Review tasks in/ }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: "Sessions" }));

    expect(
      screen
        .getAllByTestId("session-import-row")
        .map((row) => row.getAttribute("aria-label")),
    ).toEqual([
      "Newest task in /repo/a",
      "Middle task in /repo/b",
      "Oldest task in /repo/a",
    ]);
    expect(
      screen
        .getByRole("checkbox", { name: "Newest task in /repo/a" })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("heads a fully-imported onboarding project with All imported, not a count of nothing", () => {
    render(
      <TestWizard
        surface="onboarding"
        onImportStarted={vi.fn()}
        secondaryAction={null}
      />,
    );
    act(() => {
      const callbacks = requireCallbacks();
      callbacks.onGroup(
        folderGroup({
          path: "/repo/done",
          sessions: [
            alreadyInTraycerCandidate("claude", "s1", "Landed one"),
            alreadyInTraycerCandidate("claude", "s2", "Landed two"),
          ],
        }),
      );
      callbacks.onGroup(
        folderGroup({
          path: "/repo/unreadable",
          sessions: [unreadableCandidate("claude", "s3", "Broken one")],
        }),
      );
      callbacks.onImportedSupport("supported");
    });
    fireEvent.click(screen.getByTestId("session-import-show-imported"));
    fireEvent.click(screen.getByRole("radio", { name: "By project" }));

    expect(screen.getByText("All imported")).toBeTruthy();
    // Not selectable either, but for a different reason - so not "All imported".
    expect(screen.getByText("1 session")).toBeTruthy();
    expect(
      screen
        .getAllByTestId("session-import-row")
        .filter((row) => row.getAttribute("data-imported") === "true"),
    ).toHaveLength(2);
  });
});

const DESKTOP_VIEWPORT_WIDTH = window.innerWidth;

/**
 * The phone shape is keyed to the VIEWPORT (`useIsMobileViewport`, 768px), so a
 * width is all these tests have to set. The global `matchMedia` stub never
 * fires a change, which is right here: the snapshot is read at render.
 */
function setViewportWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
}

describe("<SessionImportWizard /> on a phone", () => {
  afterEach(() => setViewportWidth(DESKTOP_VIEWPORT_WIDTH));

  function renderPhoneTour(): void {
    setViewportWidth(393);
    render(
      <TestWizard
        surface="onboarding"
        onImportStarted={vi.fn()}
        secondaryAction={null}
      />,
    );
    act(() => {
      requireCallbacks().onGroup(
        folderGroup({
          path: "/repo/a",
          sessions: [
            importableCandidate("claude", "s1", "One"),
            importableCandidate("claude", "s2", "Two"),
          ],
        }),
      );
    });
  }

  it("collapses the toolbar into one bar: a filter control, a search that expands, and no loose scope chips", () => {
    renderPhoneTour();

    // One bar. The four controls the pointer toolbar spreads over five rows are
    // behind the filter sheet, so none of them is on the act.
    expect(screen.getByTestId("session-import-filters")).toBeTruthy();
    expect(screen.queryByTestId("session-import-scan-window")).toBeNull();
    expect(
      screen.queryAllByTestId("session-import-provider-pill"),
    ).toHaveLength(0);
    expect(screen.queryByTestId("session-import-show-imported")).toBeNull();
    expect(screen.queryByRole("radio", { name: "By project" })).toBeNull();

    // Search is an icon until it is asked for. Both of its names count the
    // things being imported, so they say "sessions" (`importedCountNoun`).
    expect(screen.queryByTestId("session-import-search")).toBeNull();
    const searchToggle = screen.getByTestId("session-import-search-toggle");
    expect(screen.getByRole("button", { name: "Search sessions" })).toBe(
      searchToggle,
    );
    fireEvent.click(searchToggle);
    expect(
      screen.getByTestId("session-import-search").getAttribute("placeholder"),
    ).toBe("Search sessions or folders");

    // The selection line still heads the list, and the button carries the count
    // so the standalone label does not repeat it.
    expect(
      screen.getByTestId("session-import-selection-count").textContent,
    ).toBe("2 of 2 selected");
    expect(screen.queryByTestId("session-import-footer-count")).toBeNull();
    expect(screen.getByTestId("session-import-submit").textContent).toContain(
      "Import 2 sessions",
    );
  });

  it("keeps hidden selections visible and imports them when phone search has no matches", () => {
    renderPhoneTour();
    act(() => requireCallbacks().onComplete(ZERO_TOTALS));
    fireEvent.click(screen.getByTestId("session-import-search-toggle"));
    fireEvent.change(screen.getByTestId("session-import-search"), {
      target: { value: "no matching session" },
    });
    expect(
      screen.getByText("No sessions match “no matching session”"),
    ).toBeTruthy();
    expect(screen.queryByTestId("session-import-selection-count")).toBeNull();
    expect(
      screen.queryByRole("checkbox", {
        name: "Select all available sessions shown",
      }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Import 2 hidden sessions" })
        .className,
    ).toContain("onboarding-button--outline");
    fireEvent.click(
      screen.getByRole("button", { name: "Import 2 hidden sessions" }),
    );
    expect(startSessionImportRunMock.mock.calls[0][0].selections).toEqual([
      { harness: "claude", nativeSessionId: "s1" },
      { harness: "claude", nativeSessionId: "s2" },
    ]);
  });

  it("marks the filter control once any filter differs from its default", () => {
    renderPhoneTour();

    expect(screen.queryByTestId("session-import-filters-dot")).toBeNull();

    fireEvent.click(screen.getByTestId("session-import-filters"));
    const filterSheet = screen.getByRole("dialog", { name: "Filters" });
    expect(
      filterSheet.classList.contains(
        "data-[side=bottom]:max-h-[min(85svh,calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)))]",
      ),
    ).toBe(true);
    expect(
      filterSheet.classList.contains(
        "data-[side=bottom]:max-h-[calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom))]",
      ),
    ).toBe(false);
    expect(filterSheet.classList.contains("max-h-[85svh]")).toBe(false);
    fireEvent.click(screen.getByRole("radio", { name: "By project" }));

    expect(screen.getByTestId("session-import-filters-dot")).toBeTruthy();
    expect(
      screen
        .getByTestId("session-import-filters")
        .getAttribute("data-filtered"),
    ).toBe("true");
  });

  it("leaves the Settings dialog's own toolbar alone at the same width", () => {
    setViewportWidth(393);
    renderWizard(vi.fn());

    expect(screen.queryByTestId("session-import-filters")).toBeNull();
    expect(screen.getByTestId("session-import-search")).toBeTruthy();
    expect(screen.getByTestId("session-import-scan-window")).toBeTruthy();
  });
});

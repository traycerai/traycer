import { blockRelay } from "@/lib/host/test-support/relay-block";
import { transportEvidenceRelay } from "@/lib/host/transport-evidence";
import {
  ChatComputerMoving,
  useChatComputerMove,
} from "@/hooks/epic/use-task-computer-move";
import { createLegacyChatSessionHarness } from "@/stores/chats/__tests__/chat-session-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import { moveComputer } from "@/components/epic-canvas/__tests__/computer-move-fixture";
import {
  recordConfirmedSandboxEnd,
  forgetEndedSandboxes,
} from "@/stores/sandboxes/listed-sandbox-states-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  type RenderResult,
} from "@testing-library/react";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { HOST_OLDER_THAN_DATA_FATAL_CODE } from "@traycer/protocol/host/store-formats";
import { hostControllerStatusQueryOptions } from "@/hooks/runner/use-runner-host-controller-status-query";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import type { HostReachability } from "@/hooks/agent/use-host-reachability";
import {
  buildIncompatibleReason,
  deriveUpgradeGuidance,
  missingMethodDetail,
} from "@traycer/protocol/framework/compat-helpers";
import { chatSubscribeV18 } from "@traycer/protocol/host/agent/gui/contracts";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  forgetEndedSandboxHost,
  recordEndedSandboxHost,
} from "@/stores/sandboxes/ended-sandbox-hosts-store";
import type { PreSnapshotRetryEvidence } from "@/stores/chats/chat-session-store";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useOlderHostUpdate } from "@/hooks/host/use-older-host-update";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  ChatTilePreContent,
  ChatTileSetAside,
  type ChatTilePreContentSession,
} from "../chat-tile-runtime-gate";
import { ChatStateLineContext } from "../chat-state-line";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  CHAT_LOAD_DEADLINE_MS,
  STALLED_CHAT_LOAD_ATTEMPTS,
  STALLED_CHAT_LOAD_ELAPSED_MS,
  type ChatLoadWait,
  type ChatTilePreContentFrame,
} from "../chat-pre-content";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import {
  buildOverviewManagement,
  NOT_INSTALLED_CONTROLLER_STATUS,
} from "@/components/settings/panels/__tests__/host-overview-test-support";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { olderComputerNotice } from "@/lib/bots-in-tasks/older-computer";

vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: vi.fn(() => null),
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: vi.fn(),
}));
vi.mock("@/hooks/host/use-older-host-update", () => ({
  useOlderHostUpdate: vi.fn(),
}));
vi.mock("@/hooks/host/use-host-provisioning-progress", () => ({
  useHostProvisioningProgress: () => null,
}));

vi.mock(
  "@traycer-clients/shared/host-client/minimum-host-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/minimum-host-version")
      >();
    return { ...actual, MINIMUM_HOST_VERSION: "1.3.0" };
  },
);

// The lease is keyed by the tab's host. The real hook reads a context this
// suite has no reason to mount a provider for.
vi.mock(
  "@/components/epic-canvas/hooks/use-tab-host-id",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/hooks/use-tab-host-id")
    >()),
    useTabHostId: () => "host-1",
  }),
);

const HOST_ID = "host-1";
const LABEL = "MacBook Pro";
const TEST_ID = "chat-tile-pre-content-chat-1";
const SPINNER_ID = `${TEST_ID}-spinner`;
const INITIAL_DIALOG_STATE = useDesktopDialogStore.getState();

const READY: HostLeaseSnapshot = {
  hostId: HOST_ID,
  status: "ready",
  dead: null,
};

function publishLease(lease: HostLeaseSnapshot | null): void {
  useSelectionAuthorityStore.getState().applyKernelSnapshot({
    attached: true,
    targetHostId: HOST_ID,
    effectiveHostId: HOST_ID,
    servingPeer: { kind: "computer", hostId: HOST_ID },
    noPeerPresentation: null,
    leases: lease === null ? [] : [lease],
    selectionRevision: 1,
  });
}

const requestHostUpdate = vi.fn();

function publishHostVersion(version: string | null): void {
  const entry = remoteEntry(HOST_ID, null);
  const versionedEntry: RemoteHostDirectoryEntry = {
    ...entry,
    version,
    remoteStatus: { ...entry.remoteStatus, appVersion: version },
  };
  vi.mocked(useHostDirectoryEntry).mockReturnValue(versionedEntry);
}

function reachability(status: HostReachability["status"]): HostReachability {
  return {
    status,
    hostLabel: LABEL,
    unavailability: status === "unreachable" ? "offline" : null,
    basis: "directory",
    hostKind: "local",
  };
}

/** The wait `ChatTile` records at its first render. */
function firstRenderWait(): ChatLoadWait {
  return {
    startedAt: Date.now(),
    elapsedStart: performance.now(),
    attemptsBefore: 0,
    inheritsStreak: true,
  };
}

function frameFor(
  wait: ChatLoadWait,
  status: HostReachability["status"],
  restartWait: (attemptsNow: number) => void,
): ChatTilePreContentFrame {
  return frameForHostKind(wait, status, restartWait, "local");
}

function frameForHostKind(
  wait: ChatLoadWait,
  status: HostReachability["status"],
  restartWait: (attemptsNow: number) => void,
  hostKind: HostReachability["hostKind"],
): ChatTilePreContentFrame {
  return {
    wait,
    restartWait,
    reachability: { ...reachability(status), hostKind },
    hasReadySession: false,
    sandbox: null,
  };
}

function session(
  overrides: Partial<ChatTilePreContentSession>,
): ChatTilePreContentSession {
  return {
    fatalClose: null,
    connectionStatus: "connecting",
    retries: null,
    onRetry: vi.fn(),
    changeHost: null,
    ...overrides,
  };
}

function streak(
  count: number,
  firstAt: number,
  code: string | null,
): PreSnapshotRetryEvidence {
  return {
    count,
    firstAt,
    firstElapsedAt: performance.now() - Math.max(0, Date.now() - firstAt),
    code,
    reason: code === null ? null : `${code}: refused`,
  };
}

// The host's name is a query for a host the directory cannot name, so the body
// mounts under a query client, as it does in the app.
const queryClient = new QueryClient();

function WithQueryClient(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

function renderPreContent(
  frame: ChatTilePreContentFrame,
  sessionValue: ChatTilePreContentSession | null,
): RenderResult {
  return renderPreContentOver("body", frame, sessionValue);
}

function renderPreContentOver(
  calmWait: "body" | "transcript",
  frame: ChatTilePreContentFrame,
  sessionValue: ChatTilePreContentSession | null,
): RenderResult {
  return render(
    <ChatTilePreContent
      calmWait={calmWait}
      chatId="chat-1"
      testId={TEST_ID}
      frame={frame}
      session={sessionValue}
    />,
    { wrapper: WithQueryClient },
  );
}

function body(): HTMLElement {
  return screen.getByTestId(TEST_ID);
}

function arm(): string | null {
  return body().getAttribute("data-arm");
}

beforeEach(() => {
  vi.mocked(useReactiveLocalHostId).mockReturnValue(null);
  publishHostVersion(null);
  requestHostUpdate.mockClear();
  vi.mocked(useOlderHostUpdate).mockReturnValue({
    update: requestHostUpdate,
    stopWork: null,
    pending: false,
    writable: true,
    remotePending: false,
    remoteRequired: false,
    remoteRequested: false,
    localStatus: null,
    failure: null,
  });
  publishLease(READY);
  useDesktopDialogStore.setState({ reportIssueAvailable: true });
});

afterEach(() => {
  forgetEndedSandboxes();
  cleanup();
  vi.useRealTimers();
  useSelectionAuthorityStore.getState().reset();
  useDesktopDialogStore.setState(INITIAL_DIALOG_STATE, true);
  forgetEndedSandboxHost(HOST_ID);
});

it.each(["1.2.0", "2.0.0-rc.1"])(
  "offers reopen only for an incompatible local owner of a chat waiting on the cloud (%s)",
  async (runningRuntimeVersion) => {
    vi.mocked(useReactiveLocalHostId).mockReturnValue(HOST_ID);
    const reopenForHostUpdate = vi.fn(() => Promise.resolve());
    const hostManagement = buildOverviewManagement({
      reopenForHostUpdate,
      getHostControllerStatus: () =>
        Promise.resolve({
          ...NOT_INSTALLED_CONTROLLER_STATUS,
          runningRuntimeVersion,
          reachable: true,
          lastEnsureFailure: {
            code: "E_WINDOWS_HOST_REOPEN_REQUIRED",
            message: "Update blocked",
          },
        }),
    });
    const runner = createFakeRunnerHost({ hostManagement });
    const frame = frameForHostKind(
      firstRenderWait(),
      "checking",
      vi.fn(),
      "pool",
    );
    const tile = () => (
      <RunnerHostContext value={runner}>
        <ChatTilePreContent
          calmWait="body"
          chatId="chat-1"
          testId={TEST_ID}
          frame={frame}
          session={session({})}
        />
      </RunnerHostContext>
    );
    const client = new QueryClient();
    await client.fetchQuery(hostControllerStatusQueryOptions(hostManagement));
    const mounted = render(tile(), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    if (runningRuntimeVersion === "2.0.0-rc.1") {
      expect(
        screen.queryByRole("button", { name: "Reopen Traycer" }),
      ).toBeNull();
      expect(body()).toBeTruthy();
      return;
    }
    fireEvent.click(
      await screen.findByRole("button", { name: "Reopen Traycer" }),
    );
    await vi.waitFor(() =>
      expect(reopenForHostUpdate).toHaveBeenCalledTimes(1),
    );
    vi.mocked(useReactiveLocalHostId).mockReturnValue("another-host");
    mounted.rerender(tile());
    expect(screen.queryByRole("button", { name: "Reopen Traycer" })).toBeNull();
  },
);

describe("<ChatTilePreContent />: a sandbox a member destroyed", () => {
  const FATAL = {
    code: "CHAT_INVALID",
    reason: "CHAT_INVALID: nope",
    upgradeGuidance: null,
  };

  it("keeps the failure body when the only evidence is a local Destroy press", () => {
    recordEndedSandboxHost(HOST_ID, {
      name: "build-box",
      at: 1_000,
      actor: { userId: "u-me", displayName: null },
    });
    renderPreContent(
      frameFor(firstRenderWait(), "reachable", vi.fn()),
      session({ connectionStatus: "closed", fatalClose: FATAL }),
    );
    expect(arm()).toBe("failed");
  });

  it("renders no failure body for a fatal close on an ended host, since the chat says who destroyed it", () => {
    recordConfirmedSandboxEnd(HOST_ID, null);
    recordEndedSandboxHost(HOST_ID, {
      name: "e2e-sbx-win2",
      at: 1_000,
      actor: { userId: "u-me", displayName: null },
    });

    const { container } = renderPreContent(
      frameFor(firstRenderWait(), "reachable", vi.fn()),
      session({ connectionStatus: "closed", fatalClose: FATAL }),
    );

    expect(container.innerHTML).toBe("");
  });

  it("still renders the failure body for a fatal close on a host nobody destroyed", () => {
    renderPreContent(
      frameFor(firstRenderWait(), "reachable", vi.fn()),
      session({ connectionStatus: "closed", fatalClose: FATAL }),
    );

    expect(arm()).toBe("failed");
  });
});

describe("<ChatTilePreContent />: a chat its own host set aside", () => {
  const SET_ASIDE_SENTENCE =
    "This agent couldn't be updated to the new version. Nothing in it was deleted. Report it so we can fix it.";
  const SET_ASIDE = {
    code: "CHAT_SET_ASIDE",
    reason: `CHAT_SET_ASIDE: ${SET_ASIDE_SENTENCE}`,
    upgradeGuidance: null,
  };

  it.each([
    ["the task's own computer", "local"],
    ["another computer", "remote"],
  ] as const)(
    "shows the set-aside sentence and Report, and no Try again, on %s",
    (_where, hostKind) => {
      renderPreContent(
        frameForHostKind(firstRenderWait(), "reachable", vi.fn(), hostKind),
        session({ connectionStatus: "closed", fatalClose: SET_ASIDE }),
      );

      expect(screen.getByText(SET_ASIDE_SENTENCE)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Report issue" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(arm()).not.toBe("failed");
    },
  );

  it("is not the generic failure body", () => {
    renderPreContent(
      frameFor(firstRenderWait(), "reachable", vi.fn()),
      session({ connectionStatus: "closed", fatalClose: SET_ASIDE }),
    );

    expect(screen.queryByText(/could not be opened/i)).toBeNull();
  });

  it("leaves another fatal close on the generic body, with Try again", () => {
    renderPreContent(
      frameFor(firstRenderWait(), "reachable", vi.fn()),
      session({
        connectionStatus: "closed",
        fatalClose: {
          code: "CHAT_STORE_UNUSABLE",
          reason: "CHAT_STORE_UNUSABLE: damaged",
          upgradeGuidance: null,
        },
      }),
    );

    expect(arm()).toBe("failed");
    expect(screen.queryByText(SET_ASIDE_SENTENCE)).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("<ChatTilePreContent />: the calm waits", () => {
  it("shows neutral conversation copy without the host from the first frame, spins politely, and offers nothing", () => {
    renderPreContent(
      frameFor(firstRenderWait(), "reachable", vi.fn()),
      session({}),
    );

    expect(arm()).toBe("loading");
    expect(body().getAttribute("role")).toBe("status");
    expect(body().getAttribute("aria-live")).toBe("polite");
    expect(screen.getByText("Loading conversation…")).toBeTruthy();
    expect(body().textContent).not.toContain(LABEL);
    expect(screen.getByTestId(SPINNER_ID)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("adds the taking-longer line at 20 s, and the buttons only at 60 s", () => {
    vi.useFakeTimers();
    renderPreContent(
      frameFor(firstRenderWait(), "reachable", vi.fn()),
      session({ connectionStatus: "open" }),
    );
    const line = `Taking longer than usual. It will appear here as soon as "${LABEL}" sends it.`;

    act(() => {
      vi.advanceTimersByTime(STALLED_CHAT_LOAD_ELAPSED_MS - 1);
    });
    expect(screen.queryByText(line)).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByText("Loading conversation…")).toBeTruthy();
    expect(screen.getByText(line)).toBeTruthy();
    expect(arm()).toBe("loading");
    expect(screen.queryByRole("button")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(
        CHAT_LOAD_DEADLINE_MS - STALLED_CHAT_LOAD_ELAPSED_MS - 1,
      );
    });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(arm()).toBe("taking-too-long");
    expect(screen.getByText("This agent hasn't loaded yet.")).toBeTruthy();
    expect(
      screen.getByText(
        `"${LABEL}" is connected but hasn't sent it yet. It will appear here as soon as it arrives.`,
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Report issue" })).toBeTruthy();
    // Not an error: loading continues underneath, so the spinner and the
    // polite live region stay.
    expect(screen.getByTestId(SPINNER_ID)).toBeTruthy();
    expect(body().getAttribute("role")).toBe("status");
  });

  it("keeps the wait when the handle arrives at 40 s, so the buttons still come 60 s after the first render", () => {
    vi.useFakeTimers();
    const frame = frameFor(firstRenderWait(), "reachable", vi.fn());
    // Two different parents, so React mounts a NEW instance for the handle
    // phase - as `ChatTile`'s handle-pending branch and its session view do.
    const { rerender } = render(
      <div>
        <ChatTilePreContent
          calmWait="body"
          chatId="chat-1"
          testId={TEST_ID}
          frame={frame}
          session={null}
        />
      </div>,
      { wrapper: WithQueryClient },
    );
    const began = body().getAttribute("data-wait-began-at");
    expect(body().getAttribute("data-has-handle")).toBe("false");

    act(() => {
      vi.advanceTimersByTime(40_000);
    });
    rerender(
      <section>
        <ChatTilePreContent
          calmWait="body"
          chatId="chat-1"
          testId={TEST_ID}
          frame={frame}
          session={session({})}
        />
      </section>,
    );
    expect(body().getAttribute("data-has-handle")).toBe("true");
    expect(body().getAttribute("data-wait-began-at")).toBe(began);

    act(() => {
      vi.advanceTimersByTime(CHAT_LOAD_DEADLINE_MS - 40_000 - 1);
    });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  // The wake pulse and the host-version move both
  // call the store's automatic `retry()`, which clears `snapshotLoaded` on a
  // tile whose transcript is on screen. The tile's anchor is its first render,
  // so a tile open for an hour would otherwise show the "hasn't loaded yet"
  // card on the replacement subscription's FIRST frame.
  it("gives an automatic reload its own 60 s, however long the tile has been open", () => {
    vi.useFakeTimers();
    const frame = frameFor(firstRenderWait(), "reachable", vi.fn());
    const { rerender } = renderPreContent(frame, session({}));
    const firstWaitBeganAt = body().getAttribute("data-wait-began-at");

    // An hour of transcript on screen, then the stream goes terminal and the
    // wake pulse re-subscribes.
    act(() => {
      vi.advanceTimersByTime(3_600_000);
    });
    const reloadStartedAt = Date.now();
    rerender(
      <ChatTilePreContent
        calmWait="body"
        chatId="chat-1"
        testId={TEST_ID}
        frame={frameFor(
          {
            startedAt: reloadStartedAt,
            elapsedStart: performance.now(),
            attemptsBefore: 0,
            inheritsStreak: false,
          },
          "reachable",
          vi.fn(),
        )}
        session={session({})}
      />,
    );

    expect(body().getAttribute("data-wait-began-at")).toBe(
      String(reloadStartedAt),
    );
    expect(body().getAttribute("data-wait-began-at")).not.toBe(
      firstWaitBeganAt,
    );
    expect(arm()).toBe("loading");
    expect(screen.getByText("Loading conversation…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

    act(() => {
      vi.advanceTimersByTime(CHAT_LOAD_DEADLINE_MS - 1);
    });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(arm()).toBe("taking-too-long");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("does not stop at the shared 15 s tile budget without a handle, and offers no Try again at the deadline", () => {
    vi.useFakeTimers();
    renderPreContent(frameFor(firstRenderWait(), "reachable", vi.fn()), null);

    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(arm()).toBe("loading");
    expect(screen.getByText("Loading conversation…")).toBeTruthy();
    expect(body().textContent).not.toContain(LABEL);
    expect(screen.queryByRole("button")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(STALLED_CHAT_LOAD_ELAPSED_MS - 15_000);
    });
    expect(arm()).toBe("loading");
    expect(screen.getByText("Loading conversation…")).toBeTruthy();
    expect(
      screen.getByText(`Taking longer than usual. Waiting for "${LABEL}".`),
    ).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(
        CHAT_LOAD_DEADLINE_MS - STALLED_CHAT_LOAD_ELAPSED_MS,
      );
    });
    expect(arm()).toBe("taking-too-long");
    expect(screen.getByText(`"${LABEL}" hasn't answered.`)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByRole("button", { name: "Report issue" })).toBeTruthy();
    expect(screen.queryByTestId(SPINNER_ID)).toBeNull();
  });

  it("keeps three refusals from a host that is not up in waiting-for-host, with no buttons", () => {
    publishLease({ hostId: HOST_ID, status: "connecting", dead: null });
    renderPreContent(
      frameFor(firstRenderWait(), "host-starting", vi.fn()),
      session({
        connectionStatus: "reconnecting",
        retries: streak(STALLED_CHAT_LOAD_ATTEMPTS, Date.now(), null),
      }),
    );

    expect(arm()).toBe("waiting-for-host");
    expect(
      screen.getByText(`This agent will open once "${LABEL}" is ready.`),
    ).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says what happens to this agent under a starting strip, and never repeats the strip", () => {
    vi.useFakeTimers();
    publishLease({
      hostId: HOST_ID,
      status: "restarting-expected",
      dead: null,
    });
    renderPreContent(
      frameFor(firstRenderWait(), "host-starting", vi.fn()),
      session({
        connectionStatus: "reconnecting",
        retries: streak(1, Date.now(), null),
      }),
    );

    expect(
      screen.getByText(`This agent will open once "${LABEL}" is ready.`),
    ).toBeTruthy();
    expect(body().textContent).not.toContain("Waiting for the host to start");
    act(() => {
      vi.advanceTimersByTime(STALLED_CHAT_LOAD_ELAPSED_MS);
    });
    expect(screen.getByText("This keeps retrying on its own.")).toBeTruthy();
    expect(body().textContent).not.toContain("Waiting for the host to start");
  });

  it("neither spins nor says Waiting or Loading under an offline strip with no handle", () => {
    publishLease(null);
    renderPreContent(frameFor(firstRenderWait(), "unreachable", vi.fn()), null);

    expect(arm()).toBe("waiting-for-host");
    expect(
      screen.getByText(`This agent will open once "${LABEL}" is available.`),
    ).toBeTruthy();
    expect(screen.queryByTestId(SPINNER_ID)).toBeNull();
    expect(body().textContent).not.toMatch(/Waiting|Loading/);
  });
});

describe("<ChatTilePreContent />: a sandbox on its way", () => {
  const LINE = "Connecting to build-box…";
  const frameWhileSandboxWaits = (
    hostAnswers: boolean,
  ): ChatTilePreContentFrame => ({
    ...frameFor(firstRenderWait(), "reachable", vi.fn()),
    sandbox: {
      line: { allowsPoolActions: false, line: LINE, actions: null },
      hostAnswers,
    },
  });
  const failedLoad = (): ChatTilePreContentSession =>
    session({
      connectionStatus: "closed",
      fatalClose: {
        code: "CHAT_STORE_UNUSABLE",
        reason: "CHAT_STORE_UNUSABLE: damaged",
        upgradeGuidance: null,
      },
    });

  it.each([false, true])(
    "says the sandbox's wait in the loading line's place (host answers: %s)",
    (hostAnswers) => {
      renderPreContent(frameWhileSandboxWaits(hostAnswers), session({}));

      expect(arm()).toBe("sandbox-wait");
      expect(screen.getByText(LINE)).toBeTruthy();
      expect(screen.queryByText(/Loading/)).toBeNull();
    },
  );

  it("shows the wait for a load that failed only because the sandbox does not answer yet", () => {
    renderPreContent(frameWhileSandboxWaits(false), failedLoad());

    expect(arm()).toBe("sandbox-wait");
  });

  it("shows a failed load, with Try again, once the host answers", () => {
    renderPreContent(frameWhileSandboxWaits(true), failedLoad());

    expect(arm()).toBe("failed");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText(LINE)).toBeNull();
  });

  it("leaves the wait to the footer over a drawn transcript", () => {
    const { container } = renderPreContentOver(
      "transcript",
      frameWhileSandboxWaits(false),
      session({}),
    );

    expect(container.textContent).toBe("");
  });

  describe("while the message box says the same line, its payer not known yet", () => {
    const renderBesideBox = (
      calmWait: "body" | "transcript",
      hostAnswers: boolean,
      sessionValue: ChatTilePreContentSession,
    ): RenderResult =>
      render(
        <ChatStateLineContext
          value={{ allowsPoolActions: false, line: LINE, actions: null }}
        >
          <ChatTilePreContent
            calmWait={calmWait}
            chatId="chat-1"
            testId={TEST_ID}
            frame={frameWhileSandboxWaits(hostAnswers)}
            session={sessionValue}
          />
        </ChatStateLineContext>,
        { wrapper: WithQueryClient },
      );

    it("still shows a failed load once the host answers", () => {
      renderBesideBox("body", true, failedLoad());

      expect(arm()).toBe("failed");
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    });

    it.each([false, true])(
      "never covers a drawn first message (host answers: %s)",
      (hostAnswers) => {
        const { container } = renderBesideBox(
          "transcript",
          hostAnswers,
          session({}),
        );

        expect(container.textContent).toBe("");
      },
    );
  });
});

describe("<ChatTilePreContent /> over a transcript drawn before the snapshot", () => {
  it("renders nothing for a calm wait", () => {
    const { container } = renderPreContentOver(
      "transcript",
      frameFor(firstRenderWait(), "reachable", vi.fn()),
      session({}),
    );

    expect(screen.queryByTestId(TEST_ID)).toBeNull();
    expect(screen.queryByText(/Loading/)).toBeNull();
    expect(container.textContent).toBe("");
  });

  it("renders nothing for a host that is not up yet", () => {
    const { container } = renderPreContentOver(
      "transcript",
      frameFor(firstRenderWait(), "unreachable", vi.fn()),
      session({}),
    );

    expect(screen.queryByTestId(TEST_ID)).toBeNull();
    expect(container.textContent).toBe("");
  });

  it("still renders the failure body, with Try again, once the connection is lost", () => {
    renderPreContentOver(
      "transcript",
      frameFor(firstRenderWait(), "reachable", vi.fn()),
      session({ connectionStatus: "closed" }),
    );

    expect(arm()).toBe("taking-too-long");
    expect(
      screen.getByText(`The connection to "${LABEL}" was lost.`),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("<ChatTilePreContent />: escalation and Try again", () => {
  it("inherits an already-elapsed streak on mount instead of restarting the budget", () => {
    vi.useFakeTimers();
    const firstAt = Date.now() - CHAT_LOAD_DEADLINE_MS - 1;
    renderPreContent(
      frameFor(firstRenderWait(), "reachable", vi.fn()),
      session({
        connectionStatus: "reconnecting",
        retries: streak(1, firstAt, null),
      }),
    );

    expect(arm()).toBe("taking-too-long");
    expect(body().getAttribute("data-wait-began-at")).toBe(String(firstAt));
  });

  it("escalates a store with nothing retrying it at once, without a spinner", () => {
    renderPreContent(
      frameFor(firstRenderWait(), "reachable", vi.fn()),
      session({ connectionStatus: "closed" }),
    );

    expect(arm()).toBe("taking-too-long");
    expect(
      screen.getByText(`The connection to "${LABEL}" was lost.`),
    ).toBeTruthy();
    expect(screen.queryByTestId(SPINNER_ID)).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("sends Try again to the person's retry after beginning a new wait, which returns the tile to loading", () => {
    vi.useFakeTimers();
    const restartWait = vi.fn<(attemptsNow: number) => void>();
    const onRetry = vi.fn();
    const refusals = streak(
      STALLED_CHAT_LOAD_ATTEMPTS,
      Date.now(),
      "SESSION_CLOSED",
    );
    const { rerender } = renderPreContent(
      frameFor(firstRenderWait(), "reachable", restartWait),
      session({ connectionStatus: "reconnecting", retries: refusals, onRetry }),
    );
    expect(arm()).toBe("taking-too-long");
    expect(
      screen.getByText(
        `"${LABEL}" has not opened it after 3 attempts. This keeps retrying on its own.`,
      ),
    ).toBeTruthy();
    expect(body().getAttribute("data-error-code")).toBe("SESSION_CLOSED");

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(restartWait).toHaveBeenCalledWith(STALLED_CHAT_LOAD_ATTEMPTS);
    // The new wait first: the retry can throw.
    expect(restartWait.mock.invocationCallOrder[0]).toBeLessThan(
      onRetry.mock.invocationCallOrder[0] ?? Number.NaN,
    );

    // `ChatTile` answers with a new wait; the store keeps its streak.
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    const clickWait: ChatLoadWait = {
      startedAt: Date.now(),
      elapsedStart: performance.now(),
      attemptsBefore: STALLED_CHAT_LOAD_ATTEMPTS,
      inheritsStreak: false,
    };
    rerender(
      <ChatTilePreContent
        calmWait="body"
        chatId="chat-1"
        testId={TEST_ID}
        frame={frameFor(clickWait, "reachable", restartWait)}
        session={session({
          connectionStatus: "connecting",
          retries: refusals,
          onRetry,
        })}
      />,
    );
    expect(arm()).toBe("loading");
    expect(body().getAttribute("data-wait-began-at")).toBe(
      String(clickWait.startedAt),
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it.each(["before dispatch", "after commit"])(
    "mounts a chat closed %s and keeps its verdict through Done",
    (order) => {
      const { contextMetadata } = useAuthStore.getState();
      useAuthStore.setState({
        contextMetadata: { userId: "viewer", username: "Viewer" },
      });
      const start = () => moveComputer(HOST_ID, "viewer", "team");
      const alreadyMoving = order === "after commit" ? start() : null;
      const chat = createLegacyChatSessionHarness({
        hostId: HOST_ID,
        snapshotHostId: HOST_ID,
        userId: "viewer",
        epicId: "epic-1",
        chatId: "chat-1",
      });
      try {
        chat.callbacks().onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code: "CHAT_INVALID",
              reason: "CHAT_INVALID: nope",
              retryable: false,
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          },
          null,
          null,
        );
        const finish = alreadyMoving ?? start();
        const onRetry = vi.fn();
        const frame = {
          ...frameFor(firstRenderWait(), "reachable", vi.fn()),
          servingHostId: HOST_ID,
        };
        function Pane() {
          const moving = useChatComputerMove(HOST_ID, chat.handle) !== null;
          const state = chat.handle.store.getState();
          return (
            <ChatComputerMoving value={moving}>
              <div inert={moving}>
                <ChatTilePreContent
                  calmWait="body"
                  chatId="chat-1"
                  testId={TEST_ID}
                  frame={frame}
                  session={session({
                    connectionStatus: state.connectionStatus,
                    fatalClose: state.fatalClose,
                    onRetry,
                  })}
                />
              </div>
            </ChatComputerMoving>
          );
        }
        const view = render(<Pane />, { wrapper: WithQueryClient });
        const check = () => {
          if (order === "before dispatch") {
            expect(arm()).toBe("loading");
            expect(
              screen.queryByRole("button", { name: "Try again" }),
            ).toBeNull();
          } else {
            const retry = screen.getByRole("button", { name: "Try again" });
            expect(retry.closest("[inert]")).toBeNull();
            fireEvent.click(retry);
          }
        };
        check();
        finish();
        check();
        expect(onRetry).toHaveBeenCalledTimes(order === "after commit" ? 2 : 0);
        view.unmount();
      } finally {
        chat.handle.dispose();
        useAuthStore.setState({ contextMetadata });
      }
    },
  );

  it.each([HOST_ID, "host-2"])(
    "offers retry for a refusal from the chat's serving host %s while the tab host moves",
    (servingHostId) => {
      const { contextMetadata } = useAuthStore.getState();
      useAuthStore.setState({
        contextMetadata: { userId: "viewer", username: "Viewer" },
      });
      try {
        moveComputer(HOST_ID, "viewer", "team");
        const onRetry = vi.fn();
        const { unmount } = renderPreContent(
          {
            ...frameFor(firstRenderWait(), "reachable", vi.fn()),
            servingHostId,
          },
          session({
            connectionStatus: "closed",
            fatalClose: {
              code: "CHAT_INVALID",
              reason: "CHAT_INVALID: nope",
              upgradeGuidance: null,
            },
            onRetry,
          }),
        );
        expect(arm()).toBe("failed");
        fireEvent.click(screen.getByRole("button", { name: "Try again" }));
        expect(onRetry).toHaveBeenCalledTimes(1);
        unmount();
      } finally {
        useAuthStore.setState({ contextMetadata });
      }
    },
  );

  it("starts a fresh budget after a Try again from the fatal body - time spent on the error was not loading time", () => {
    vi.useFakeTimers();
    const restartWait = vi.fn<(attemptsNow: number) => void>();
    const onRetry = vi.fn();
    const { rerender } = renderPreContent(
      frameFor(firstRenderWait(), "reachable", restartWait),
      session({
        connectionStatus: "closed",
        fatalClose: {
          code: "CHAT_INVALID",
          reason: "CHAT_INVALID: nope",
          upgradeGuidance: null,
        },
        onRetry,
      }),
    );
    expect(arm()).toBe("failed");

    act(() => {
      vi.advanceTimersByTime(CHAT_LOAD_DEADLINE_MS + 1);
    });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(restartWait).toHaveBeenCalledWith(0);

    const clickWait: ChatLoadWait = {
      startedAt: Date.now(),
      elapsedStart: performance.now(),
      attemptsBefore: 0,
      inheritsStreak: false,
    };
    rerender(
      <ChatTilePreContent
        calmWait="body"
        chatId="chat-1"
        testId={TEST_ID}
        frame={frameFor(clickWait, "reachable", restartWait)}
        session={session({ connectionStatus: "connecting", onRetry })}
      />,
    );
    expect(arm()).toBe("loading");
    act(() => {
      vi.advanceTimersByTime(CHAT_LOAD_DEADLINE_MS - 1);
    });
    expect(arm()).toBe("loading");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(arm()).toBe("taking-too-long");
  });

  it("offers the host update on a stalled load only when the versions prove the host is behind", () => {
    publishHostVersion("1.2.0");
    const { unmount } = renderPreContent(
      frameFor(firstRenderWait(), "reachable", vi.fn()),
      session({
        connectionStatus: "reconnecting",
        retries: streak(STALLED_CHAT_LOAD_ATTEMPTS, Date.now(), null),
      }),
    );
    expect(screen.getByText("Host update needed")).toBeTruthy();
    expect(screen.getByTestId("chat-tile-host-update").textContent).toBe(
      "Update now",
    );
    unmount();

    publishHostVersion(MINIMUM_HOST_VERSION);
    renderPreContent(
      frameFor(firstRenderWait(), "reachable", vi.fn()),
      session({
        connectionStatus: "reconnecting",
        retries: streak(STALLED_CHAT_LOAD_ATTEMPTS, Date.now(), null),
      }),
    );
    expect(screen.getByText("This agent hasn't loaded yet.")).toBeTruthy();
    expect(screen.queryByTestId("chat-tile-host-update")).toBeNull();
  });

  it("carries the host's code and every stage token in the report", () => {
    vi.useFakeTimers();
    renderPreContent(
      frameFor(firstRenderWait(), "reachable", vi.fn()),
      session({
        connectionStatus: "reconnecting",
        retries: streak(
          STALLED_CHAT_LOAD_ATTEMPTS,
          Date.now(),
          "SESSION_NOT_READY",
        ),
      }),
    );
    act(() => {
      vi.advanceTimersByTime(12_345);
    });

    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
    expect(
      useDesktopDialogStore.getState().reportIssueDraftContext?.publicPrefill,
    ).toEqual({
      title: "This agent hasn't loaded",
      message:
        "stage=taking-too-long evidence=refused attempts=3 elapsedS=12 stream=reconnecting lease=ready strip=none",
      code: "SESSION_NOT_READY",
      source: "Agent",
    });
  });
});

describe("<ChatTilePreContent />: verdicts", () => {
  const missingChatSubscribe = missingMethodDetail(
    "chat.subscribe",
    "client",
    chatSubscribeV18.schemaVersion,
    null,
    "theirs",
  );
  const incompatibleChatSubscribe = {
    code: "INCOMPATIBLE",
    reason: buildIncompatibleReason([missingChatSubscribe]),
    upgradeGuidance: deriveUpgradeGuidance([missingChatSubscribe]),
  };

  it.each([
    {
      host: "pool",
      hostKind: "pool",
      title: "This agent could not be opened.",
      detail: "Incompatible methods: chat.subscribe",
      offersHostUpdate: false,
    },
    {
      host: "computer",
      hostKind: "local",
      title: "Host update needed",
      detail: olderComputerNotice(LABEL, "chat"),
      offersHostUpdate: true,
    },
  ] as const)(
    "uses the $host remedy for a producer-shaped chat.subscribe incompatibility when no published copy can open",
    ({ hostKind, title, detail, offersHostUpdate }) => {
      renderPreContent(
        frameForHostKind(firstRenderWait(), "reachable", vi.fn(), hostKind),
        session({
          connectionStatus: "closed",
          fatalClose: incompatibleChatSubscribe,
        }),
      );

      expect(arm()).toBe(offersHostUpdate ? "failed-host-update" : "failed");
      expect(screen.getByText(title)).toBeTruthy();
      expect(screen.getByText(detail)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Report issue" })).toBeTruthy();
      if (offersHostUpdate) {
        expect(screen.getByTestId("chat-tile-host-update").textContent).toBe(
          "Update now",
        );
      } else {
        expect(screen.queryByTestId("chat-tile-host-update")).toBeNull();
      }
    },
  );

  it("lets a fatal close win over a dead lease, a refusal streak and the deadline", () => {
    publishLease({
      hostId: HOST_ID,
      status: "dead",
      dead: { reason: "offline" },
    });
    const now = Date.now();
    renderPreContent(
      frameFor(
        {
          startedAt: now - CHAT_LOAD_DEADLINE_MS,
          elapsedStart: performance.now() - CHAT_LOAD_DEADLINE_MS,
          attemptsBefore: 0,
          inheritsStreak: true,
        },
        "unreachable",
        vi.fn(),
      ),
      session({
        connectionStatus: "closed",
        fatalClose: {
          code: "CHAT_INVALID",
          reason: "CHAT_INVALID: this agent no longer exists",
          upgradeGuidance: null,
        },
        retries: streak(5, now - 1, null),
      }),
    );

    expect(arm()).toBe("failed");
    expect(screen.getByText("This agent could not be opened.")).toBeTruthy();
    expect(screen.getByText("This agent no longer exists")).toBeTruthy();
    expect(body().getAttribute("data-error-code")).toBe("CHAT_INVALID");
    // The attempt is over: no spinner, and the live region ESCALATES rather
    // than going away. The wait and the verdict are the same element, so a
    // region that stops being live at the swap announces nothing.
    expect(screen.queryByTestId(SPINNER_ID)).toBeNull();
    expect(body().getAttribute("role")).toBe("alert");
    expect(body().getAttribute("aria-live")).toBe("assertive");
  });

  it("offers the host update and Try again for HOST_OLDER_THAN_DATA", () => {
    publishHostVersion("1.2.0");
    const onRetry = vi.fn();
    renderPreContent(
      frameFor(firstRenderWait(), "reachable", vi.fn()),
      session({
        connectionStatus: "closed",
        fatalClose: {
          code: HOST_OLDER_THAN_DATA_FATAL_CODE,
          reason:
            "HOST_OLDER_THAN_DATA: Chat store at ... was written by a newer build",
          upgradeGuidance: {
            hostShouldUpgrade: true,
            clientShouldUpgrade: false,
          },
        },
        onRetry,
      }),
    );

    expect(arm()).toBe("failed-host-update");
    expect(screen.getByText("Host update needed")).toBeTruthy();
    expect(
      screen.getByText("Chat store at ... was written by a newer build"),
    ).toBeTruthy();
    const update = screen.getByTestId("chat-tile-host-update");
    expect(update.textContent).toBe("Update now");
    fireEvent.click(update);
    expect(useOlderHostUpdate).toHaveBeenCalledWith(HOST_ID);
    expect(requestHostUpdate).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("does not reinstate a dead lease over a remote chat waiting for the relay", () => {
    publishLease({
      hostId: HOST_ID,
      status: "dead",
      dead: { reason: "offline" },
    });
    blockRelay(HOST_ID);
    renderPreContent(
      frameForHostKind(firstRenderWait(), "reachable", vi.fn(), "remote"),
      null,
    );
    expect(arm()).not.toBe("host-gone");
    act(() => {
      transportEvidenceRelay.reportDialRefusal(
        HOST_ID,
        "refusal",
        "remote-relay",
        false,
      );
    });
    expect(arm()).toBe("host-gone");
  });

  it("says the lease's sentence for a dead host, with Try again only once a handle exists", () => {
    publishLease({
      hostId: HOST_ID,
      status: "dead",
      dead: { reason: "removed" },
    });
    const frame = frameFor(firstRenderWait(), "unreachable", vi.fn());
    const { rerender } = renderPreContent(frame, null);

    expect(arm()).toBe("host-gone");
    expect(
      screen.getByText(
        `Host "${LABEL}" was removed from your account, so this agent can't be loaded.`,
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByRole("button", { name: "Report issue" })).toBeTruthy();
    expect(screen.queryByTestId(SPINNER_ID)).toBeNull();

    rerender(
      <ChatTilePreContent
        calmWait="body"
        chatId="chat-1"
        testId={TEST_ID}
        frame={frame}
        session={session({})}
      />,
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("the chat's kind in the pre-content and set-aside sentences", () => {
  const opened: OpenedStoreForTest[] = [];

  function chatRow(
    id: string,
    overrides: Partial<ChatProjection>,
  ): ChatProjection {
    return {
      id,
      title: "",
      parentId: null,
      createdAt: 0,
      updatedAt: 0,
      userId: null,
      ownedByViewer: true,
      hostId: HOST_ID,
      isTitleEditedByUser: false,
      docResident: false,
      pendingMove: false,
      archivedAt: null,
      settings: null,
      ...overrides,
    };
  }

  /** A task that holds chat-1 as a bot, chat-2 as a thread, chat-3 as an agent. */
  function taskWithKinds(): OpenedStoreForTest {
    const handle = openStoreForTest({
      epicId: "epic-kinds",
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    opened.push(handle);
    const rows = [
      chatRow("chat-1", {}),
      chatRow("chat-2", { chatKind: "thread" }),
      chatRow("chat-3", { parentId: "chat-1", parentKind: "chat" }),
    ];
    handle.store.setState({
      chats: {
        allIds: rows.map((row) => row.id),
        byId: Object.fromEntries(rows.map((row) => [row.id, row])),
      },
    });
    return handle;
  }

  function inTask(handle: OpenedStoreForTest, node: ReactNode): RenderResult {
    return render(
      <EpicSessionContext.Provider value={handle}>
        {node}
      </EpicSessionContext.Provider>,
      { wrapper: WithQueryClient },
    );
  }

  afterEach(() => {
    for (const handle of opened) handle.dispose();
    opened.length = 0;
  });

  it.each([
    ["chat-1", "bot"],
    ["chat-2", "thread"],
    ["chat-3", "worker"],
  ] as const)(
    "names %s a %s in the set-aside notice and in its report",
    (chatId, noun) => {
      inTask(
        taskWithKinds(),
        <ChatTileSetAside chatId={chatId} testId={TEST_ID} />,
      );
      expect(
        screen.getByText(
          `This ${noun} couldn't be updated to the new version. Nothing in it was deleted. Report it so we can fix it.`,
        ),
      ).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Report issue" }));

      expect(useDesktopDialogStore.getState().reportIssueContext?.title).toBe(
        `This ${noun} couldn't be updated`,
      );
    },
  );

  it("says agent in the set-aside notice for a chat the task does not hold, and outside a task", () => {
    inTask(
      taskWithKinds(),
      <ChatTileSetAside chatId="missing" testId={TEST_ID} />,
    );
    expect(screen.getByText(/^This agent couldn't be updated/)).toBeTruthy();
    cleanup();
    render(<ChatTileSetAside chatId="chat-1" testId={TEST_ID} />, {
      wrapper: WithQueryClient,
    });
    expect(screen.getByText(/^This agent couldn't be updated/)).toBeTruthy();
  });

  it.each(["chat-1", "chat-2", "chat-3", "missing"] as const)(
    "keeps the loading headline neutral for %s without naming the kind or host",
    (chatId) => {
      inTask(
        taskWithKinds(),
        <ChatTilePreContent
          calmWait="body"
          chatId={chatId}
          testId={TEST_ID}
          frame={frameFor(firstRenderWait(), "reachable", vi.fn())}
          session={session({})}
        />,
      );
      expect(screen.getByText("Loading conversation…")).toBeTruthy();
      expect(body().textContent).not.toContain(LABEL);
    },
  );

  it.each([
    ["chat-1", "bot"],
    ["chat-2", "thread"],
    ["chat-3", "worker"],
  ] as const)(
    "names %s a %s in the stalled headline while keeping the host in the detail",
    (chatId, noun) => {
      inTask(
        taskWithKinds(),
        <ChatTilePreContent
          calmWait="body"
          chatId={chatId}
          testId={TEST_ID}
          frame={frameFor(firstRenderWait(), "reachable", vi.fn())}
          session={session({ connectionStatus: "closed" })}
        />,
      );
      expect(screen.getByText(`This ${noun} hasn't loaded yet.`)).toBeTruthy();
      expect(
        screen.getByText(`The connection to "${LABEL}" was lost.`),
      ).toBeTruthy();
    },
  );

  it("names the kind in the set-aside notice a fatal close reaches", () => {
    inTask(
      taskWithKinds(),
      <ChatTilePreContent
        calmWait="body"
        chatId="chat-1"
        testId={TEST_ID}
        frame={frameFor(firstRenderWait(), "reachable", vi.fn())}
        session={session({
          connectionStatus: "closed",
          fatalClose: {
            code: "CHAT_SET_ASIDE",
            reason: "CHAT_SET_ASIDE: whatever",
            upgradeGuidance: null,
          },
        })}
      />,
    );
    expect(screen.getByText(/^This bot couldn't be updated/)).toBeTruthy();
    expect(
      screen.queryByText(/^This (agent|thread) couldn't be updated/),
    ).toBeNull();
  });
});

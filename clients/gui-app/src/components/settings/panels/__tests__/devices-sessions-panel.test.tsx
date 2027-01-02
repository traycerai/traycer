import { createDeferred } from "@/components/comments/__tests__/comment-submit-test-support";
import type { ReactNode } from "react";
import type { UserSessionListItem } from "@traycer/protocol/auth/devices-sessions";
import {
  act,
  cleanup,
  fireEvent,
  render as renderUi,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { toast } from "sonner";
import type { StepUpCredential } from "@/lib/auth/step-up-flow";
import { StepUpRequiredError } from "@/lib/auth/step-up-flow";
import {
  StepUpCanceledError,
  type StepUpPromptRequest,
} from "@/lib/auth/step-up-prompt";
import { SignOutConfirmDialog } from "@/components/auth/sign-out-confirm-dialog";
import { createEnvironmentCloud } from "@traycer-clients/shared/environment/__tests__/environment-cloud-test-support";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";

/**
 * Captures the active step-up prompt so tests can cancel/verify without driving
 * Radix dialog DOM (same pattern as host-credential-provision-provider tests).
 */
const dialogState = vi.hoisted<{
  request: StepUpPromptRequest | null;
  onCancel: (() => void) | null;
  onVerified: ((credential: StepUpCredential) => void) | null;
  onPrompt: (() => void) | null;
  useRealDialog: boolean;
}>(() => ({
  request: null,
  onCancel: null,
  onVerified: null,
  onPrompt: null,
  useRealDialog: false,
}));

/** The OS hand-off at the runner host boundary. */
const openExternalLink = vi.hoisted(() =>
  vi.fn<(url: string) => Promise<void>>(() => Promise.resolve()),
);
const requestStepUpChallenge = vi.hoisted(() => vi.fn());
const revokeMutateAsync = vi.hoisted(() =>
  vi.fn(
    (_input: {
      readonly familyId: string;
      readonly useStepUpCredential: boolean;
    }): Promise<{
      readonly familyId: string;
      readonly revoked: true;
      readonly stoppedSandbox: boolean;
    }> => Promise.reject(new StepUpRequiredError()),
  ),
);

const revokeAllMutateAsync = vi.hoisted(() =>
  vi.fn((): Promise<unknown> =>
    Promise.resolve({ ok: true, sandboxesStillRunning: [] }),
  ),
);

const sessionsState = vi.hoisted<{
  sessions: readonly UserSessionListItem[];
  /** What the read holds: the list above, nothing yet, or a `null` answer. */
  data: "list" | "none" | "null";
  isError: boolean;
}>(() => ({
  sessions: [],
  data: "list",
  isError: false,
}));

const refetchSessions = vi.hoisted(() => vi.fn());
const openSettings = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/settings-navigation")>()),
  navigateToSettingsSection: openSettings,
}));

const signOutMock = vi.hoisted(() =>
  vi.fn<() => Promise<boolean>>(() => Promise.resolve(true)),
);

vi.mock("@/hooks/auth/use-user-sessions-query", () => ({
  useAuthFetchUserSessions: () => ({
    data: {
      list: { sessions: sessionsState.sessions },
      none: undefined,
      null: null,
    }[sessionsState.data],
    isError: sessionsState.isError,
    isFetching: false,
    refetch: refetchSessions,
  }),
}));

vi.mock("@/hooks/auth/use-revoke-user-session-mutation", () => ({
  useAuthRevokeUserSession: () => ({
    isPending: false,
    mutateAsync: revokeMutateAsync,
  }),
}));

vi.mock("@/hooks/auth/use-revoke-all-sessions-mutation", () => ({
  useAuthRevokeAllSessions: () => ({
    isPending: false,
    mutateAsync: revokeAllMutateAsync,
  }),
}));

vi.mock("@/lib/host", () => ({
  useAuthService: () => ({
    prepareSessionRevocation: (familyId: string | null) => ({
      isCurrent: () => true,
      confirmRevoked: () =>
        familyId === null ||
        sessionsState.sessions.some(
          (session) => session.familyId === familyId && session.current,
        ),
      finishSignOut: signOutMock,
    }),
    prepareSignOut: () => () => {
      throw new Error("Already revoked sessions must not self sign out");
    },
  }),
  useHostBinding: () => ({
    auth: {
      prepareSessionRevocation: (familyId: string | null) => ({
        isCurrent: () => true,
        confirmRevoked: () =>
          familyId === null ||
          sessionsState.sessions.some(
            (session) => session.familyId === familyId && session.current,
          ),
        finishSignOut: signOutMock,
      }),
      requestStepUpChallenge,
      // The GitHub section reads the person's link; none leaves it empty.
      environmentCloud: () => ({
        ...createEnvironmentCloud("fixture bearer"),
        transport: () => Promise.resolve({ status: 404, text: "{}" }),
      }),
    },
  }),
}));

vi.mock("@/components/auth/step-up-challenge-dialog", async (original) => {
  const actual =
    await original<
      typeof import("@/components/auth/step-up-challenge-dialog")
    >();
  return {
    StepUpChallengeDialog: (
      props: Parameters<typeof actual.StepUpChallengeDialog>[0],
    ): ReactNode => {
      if (dialogState.useRealDialog) {
        return <actual.StepUpChallengeDialog {...props} />;
      }
      dialogState.request = props.request;
      if (props.request !== null) dialogState.onPrompt?.();
      dialogState.onCancel = props.onCancel;
      dialogState.onVerified = props.onVerified;
      return null;
    },
  };
});

import { DevicesSessionsPanel } from "../devices-sessions-panel";

function makeSession(
  overrides: Partial<UserSessionListItem> & {
    readonly familyId: string;
  },
): UserSessionListItem {
  return {
    familyId: overrides.familyId,
    clientKind: overrides.clientKind ?? "desktop",
    displayLabel:
      overrides.displayLabel === undefined
        ? "MacBook Pro"
        : overrides.displayLabel,
    platform: overrides.platform === undefined ? "macOS" : overrides.platform,
    appVersion:
      overrides.appVersion === undefined ? "1.2.3" : overrides.appVersion,
    location:
      overrides.location === undefined ? "San Francisco" : overrides.location,
    createdAt: overrides.createdAt ?? "2026-07-01T00:00:00.000Z",
    lastSeenAt: overrides.lastSeenAt ?? "2026-07-08T12:00:00.000Z",
    revoked: overrides.revoked ?? false,
    revokedAt: overrides.revokedAt ?? null,
    revokedBy: overrides.revokedBy ?? null,
    current: overrides.current ?? false,
    setUpBy: overrides.setUpBy ?? null,
  };
}

/** Per-row sign-out (not "Sign out everywhere"). */
function sessionSignOutButton(): HTMLElement {
  return screen.getByRole("button", { name: /^Sign out$/ });
}

/** The shell's sign-in URL; the platform origin is taken from it. */
const SIGN_IN_URL = "https://platform.traycer.invalid/sign-in";

function withProviders(children: ReactNode): ReactNode {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const runnerHost = new MockRunnerHost({
    signInUrl: SIGN_IN_URL,
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  runnerHost.openExternalLink = openExternalLink;
  return (
    <RunnerHostProvider runnerHost={runnerHost}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </RunnerHostProvider>
  );
}

function render(children: ReactNode) {
  return renderUi(withProviders(children));
}

function renderWithSignOutDialog(): void {
  renderUi(
    withProviders(
      <>
        <DevicesSessionsPanel />
        <SignOutConfirmDialog />
      </>,
    ),
  );
}

function signIn(): void {
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: "user-1",
      userName: "Ada",
      email: "ada@example.com",
    },
    contextMetadata: { userId: "user-1", username: "ada" },
    shareableTeams: [],
    subscriptionStatus: null,
  });
}

function signOut(): void {
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
    shareableTeams: [],
    subscriptionStatus: null,
  });
}

async function waitForPrompt(): Promise<StepUpPromptRequest> {
  await waitFor(() => {
    expect(dialogState.request).not.toBeNull();
  });
  const request = dialogState.request;
  if (request === null) {
    throw new Error("expected an active step-up prompt");
  }
  return request;
}

describe("<DevicesSessionsPanel />", () => {
  beforeEach(() => {
    dialogState.request = null;
    dialogState.onCancel = null;
    dialogState.onVerified = null;
    dialogState.onPrompt = null;
    dialogState.useRealDialog = false;
    openExternalLink.mockReset();
    openExternalLink.mockResolvedValue(undefined);
    requestStepUpChallenge.mockReset();
    revokeMutateAsync.mockReset();
    revokeMutateAsync.mockRejectedValue(new StepUpRequiredError());
    revokeAllMutateAsync.mockReset();
    revokeAllMutateAsync.mockResolvedValue({
      ok: true,
      sandboxesStillRunning: [],
    });
    signOutMock.mockReset();
    signOutMock.mockResolvedValue(true);
    useSignOutConfirmStore.getState().setOpen(false);
    sessionsState.sessions = [
      makeSession({ familyId: "family-other", current: false }),
    ];
    sessionsState.data = "list";
    sessionsState.isError = false;
    refetchSessions.mockReset();
    openSettings.mockReset();
    signIn();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useSignOutConfirmStore.getState().setOpen(false);
    signOut();
  });

  it("uses Settings dates when a session is old enough to show absolute dates", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 25, 12));
    sessionsState.sessions = [
      makeSession({
        familyId: "family-other",
        createdAt: new Date(2025, 9, 25, 8, 35).toISOString(),
        lastSeenAt: new Date(2026, 7, 25, 8, 35).toISOString(),
      }),
    ];
    render(<DevicesSessionsPanel />);

    expect(
      screen.getByText("Created 25 Oct 2025 · Last seen 25 Aug 08:35"),
    ).toBeTruthy();
    expect(
      screen.getByText("MacBook Pro / macOS / App 1.2.3 / San Francisco"),
    ).toBeTruthy();
    expect(screen.getByText("Desktop").getAttribute("data-variant")).toBe(
      "outline",
    );
    expect(screen.getByText("Session")).toBeTruthy();
  });

  it("keeps the sessions heading and sign-out while omitting retired extension enumeration", () => {
    render(<DevicesSessionsPanel />);

    expect(
      screen.getByText(
        "Review where your account is signed in and remove access you no longer recognize.",
      ),
    ).toBeDefined();
    expect(
      screen.getByRole("heading", { name: "Signed-in sessions" }),
    ).toBeDefined();
    expect(
      screen.queryByText(
        /Browser, desktop, CLI, extension, host, and sandbox access/,
      ),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Sign out everywhere" }),
    ).toBeDefined();
  });

  it("titles the current row This session and leaves that phrase off the timeline", () => {
    sessionsState.sessions = [
      makeSession({ familyId: "family-current", current: true }),
    ];

    render(<DevicesSessionsPanel />);

    expect(screen.getByText("This session")).toBeDefined();
    const timeline = screen.getByText(/^Created /);
    expect(timeline.textContent).toMatch(/^Created .* · Last seen /);
    expect(timeline.textContent).not.toContain("This session");
    expect(screen.queryByText("This device")).toBeNull();
    expect(screen.queryByText("Session")).toBeNull();
  });

  it("badges a revoked row Signed out without prefixing the timeline", () => {
    sessionsState.sessions = [
      makeSession({
        familyId: "family-revoked",
        current: false,
        revoked: true,
        revokedAt: "2026-07-08T11:00:00.000Z",
      }),
    ];

    render(<DevicesSessionsPanel />);

    expect(screen.getByText("Session")).toBeDefined();
    const kind = screen.getByText("Desktop");
    expect(kind.getAttribute("data-slot")).toBe("badge");
    expect(kind.getAttribute("data-variant")).toBe("outline");
    const signedOut = screen.getByText("Signed out");
    expect(signedOut.getAttribute("data-slot")).toBe("badge");
    expect(signedOut.getAttribute("data-variant")).toBe("muted");
    const timeline = screen.getByText(/^Created /);
    expect(timeline.textContent).toMatch(/^Created .+ · Signed out /);
    expect(timeline.textContent).not.toContain("This session");
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("shows name, platform, app version, location, and the timeline without Details", () => {
    sessionsState.sessions = [
      makeSession({
        familyId: "family-current",
        current: true,
        displayLabel: "Office laptop",
        platform: "macOS",
        appVersion: "2.0.0",
        location: "Berlin",
      }),
      makeSession({
        familyId: "family-older",
        current: false,
        displayLabel: "Home desktop",
        platform: "Windows",
        appVersion: "1.4.0",
        location: "Austin",
      }),
    ];
    render(<DevicesSessionsPanel />);

    expect(screen.getByText("This session")).toBeDefined();
    expect(screen.getByText("Session")).toBeDefined();
    const currentFacts = screen.getByText(
      "Office laptop / macOS / App 2.0.0 / Berlin",
    );
    const olderFacts = screen.getByText(
      "Home desktop / Windows / App 1.4.0 / Austin",
    );
    expect(currentFacts.closest("details")).toBeNull();
    expect(olderFacts.closest("details")).toBeNull();
    const timelines = screen.getAllByText(/^Created /);
    expect(timelines).toHaveLength(2);
    for (const line of timelines) {
      expect(line.textContent).toMatch(/^Created .* · Last seen /);
      expect(line.textContent).not.toContain("This session");
      expect(line.closest("details")).toBeNull();
    }
    expect(screen.queryByText("Details")).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
    const kindBadges = screen.getAllByText("Desktop");
    expect(kindBadges).toHaveLength(2);
    for (const badge of kindBadges) {
      expect(badge.getAttribute("data-slot")).toBe("badge");
      expect(badge.getAttribute("data-variant")).toBe("outline");
    }
  });

  it("omits null or blank location without a stray separator", () => {
    sessionsState.sessions = [
      makeSession({
        familyId: "family-null-loc",
        displayLabel: "CLI session",
        platform: "linux",
        appVersion: null,
        location: null,
        clientKind: "cli",
      }),
      makeSession({
        familyId: "family-blank-loc",
        displayLabel: "Web session",
        platform: "Windows",
        appVersion: null,
        location: "   ",
        clientKind: "web",
      }),
    ];
    render(<DevicesSessionsPanel />);

    expect(screen.getByText("CLI session / linux")).toBeDefined();
    expect(screen.getByText("Web session / Windows")).toBeDefined();
    expect(screen.getByText("CLI").getAttribute("data-variant")).toBe(
      "outline",
    );
    expect(screen.getByText("Web").getAttribute("data-variant")).toBe(
      "outline",
    );
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByText(/ \/ $/)).toBeNull();
    expect(screen.queryByText(/\/\s*\//)).toBeNull();
    expect(screen.queryByText(/ · · /)).toBeNull();
    expect(screen.queryByText(/App /)).toBeNull();
    expect(screen.getAllByText(/^Created /)).toHaveLength(2);
  });

  it("names each known client kind on an outline badge, not the facts line", () => {
    sessionsState.sessions = [
      makeSession({
        familyId: "family-extension",
        clientKind: "extension",
        displayLabel: "Extension window",
      }),
      makeSession({
        familyId: "family-mobile",
        clientKind: "mobile",
        displayLabel: "Phone",
      }),
      makeSession({
        familyId: "family-host",
        clientKind: "host",
        displayLabel: "Build host",
      }),
      makeSession({
        familyId: "family-sandbox",
        clientKind: "sandbox",
        displayLabel: "Build box",
      }),
    ];
    render(<DevicesSessionsPanel />);

    expect(screen.queryByRole("img")).toBeNull();
    for (const [label, client] of [
      ["Extension window", "Retired IDE extension"],
      ["Phone", "Mobile app"],
      ["Build host", "Host"],
      ["Build box", "Sandbox"],
    ] as const) {
      const line = screen.getByText(
        `${label} / macOS / App 1.2.3 / San Francisco`,
      );
      expect(line.closest("details")).toBeNull();
      const badge = screen.getByText(client);
      expect(badge.getAttribute("data-slot")).toBe("badge");
      expect(badge.getAttribute("data-variant")).toBe("outline");
    }
    expect(screen.getAllByText(/^Created /)).toHaveLength(4);
  });

  it("says session details are unavailable when name, platform, and location are empty", () => {
    sessionsState.sessions = [
      makeSession({
        familyId: "family-empty",
        displayLabel: "   ",
        platform: null,
        location: "",
        appVersion: null,
      }),
    ];
    render(<DevicesSessionsPanel />);

    expect(screen.getByText("Session details unavailable")).toBeDefined();
    expect(screen.getByText("Desktop")).toBeDefined();
    expect(screen.getByText(/^Created /)).toBeDefined();
    expect(screen.queryByText("macOS")).toBeNull();
    expect(screen.queryByText("San Francisco")).toBeNull();
    expect(screen.queryByText(/App /)).toBeNull();
  });

  it("names an unrecognized client on a badge and leaves the icon decorative", () => {
    sessionsState.sessions = [
      makeSession({ familyId: "family-unknown", clientKind: "unknown" }),
      makeSession({
        familyId: "family-future",
        clientKind: "future-client",
      }),
    ];
    const { container } = render(<DevicesSessionsPanel />);

    expect(screen.queryByRole("img")).toBeNull();
    const badges = screen.getAllByText("Unknown client");
    expect(badges).toHaveLength(2);
    for (const badge of badges) {
      expect(badge.getAttribute("data-slot")).toBe("badge");
      expect(badge.getAttribute("data-variant")).toBe("outline");
    }
    expect(
      screen.getAllByText("MacBook Pro / macOS / App 1.2.3 / San Francisco"),
    ).toHaveLength(2);
    expect(container.querySelector("[role='img']")).toBeNull();
    expect(container.querySelector("[aria-label='Unknown client']")).toBeNull();
    expect(
      container.querySelectorAll("svg.lucide-circle-question-mark"),
    ).toHaveLength(2);
  });

  it("does not show an alert banner when the user cancels step-up during revoke", async () => {
    render(<DevicesSessionsPanel />);

    fireEvent.click(sessionSignOutButton());
    await waitForPrompt();

    act(() => {
      dialogState.onCancel?.();
    });

    await waitFor(() => {
      expect(dialogState.request).toBeNull();
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Verification canceled.")).toBeNull();
  });

  it("ends the waiting sign-out when Sessions is left under the confirm", async () => {
    const view = render(<DevicesSessionsPanel />);
    fireEvent.click(sessionSignOutButton());
    const request = await waitForPrompt();
    const reject = vi.spyOn(request, "reject");

    view.unmount();

    expect(reject).toHaveBeenCalledExactlyOnceWith(
      expect.any(StepUpCanceledError),
    );
    // The one send that asked for the confirm.
    expect(revokeMutateAsync).toHaveBeenCalledTimes(1);
  });

  it("shows an alert banner when a real revoke failure occurs", async () => {
    revokeMutateAsync.mockRejectedValueOnce(
      new Error("Couldn't reach Traycer to sign out this session."),
    );
    render(<DevicesSessionsPanel />);

    fireEvent.click(sessionSignOutButton());

    expect(await screen.findByRole("alert")).toBeDefined();
    expect(
      screen.getByText("Couldn't reach Traycer to sign out this session."),
    ).toBeDefined();
  });

  it.each(["current session", "all sessions"] as const)(
    "keeps a local sign-out retry after a successful %s revoke",
    async (scope) => {
      if (scope === "current session") {
        sessionsState.sessions = [
          makeSession({ familyId: "local-session", current: true }),
        ];
        revokeMutateAsync.mockImplementation(({ familyId }) =>
          Promise.resolve({
            familyId,
            revoked: true,
            stoppedSandbox: false,
          }),
        );
      }
      const firstAttempt = createDeferred<void>();
      const secondAttempt = createDeferred<void>();
      const promptReady = createDeferred<void>();
      dialogState.onPrompt = () => promptReady.resolve();
      signOutMock
        .mockImplementationOnce(() => {
          firstAttempt.resolve();
          return Promise.resolve(false);
        })
        .mockImplementationOnce(() => {
          secondAttempt.resolve();
          return Promise.resolve(true);
        });
      renderWithSignOutDialog();

      fireEvent.click(
        scope === "current session"
          ? sessionSignOutButton()
          : screen.getByRole("button", { name: "Sign out everywhere" }),
      );
      if (scope === "all sessions") {
        await act(async () => {
          await promptReady.promise;
        });
        act(() => {
          dialogState.onVerified?.({ expiresAtMs: Date.now() + 10_000 });
        });
      }

      await act(async () => {
        await firstAttempt.promise;
      });
      expect(signOutMock).toHaveBeenCalledTimes(1);
      expect(await screen.findByRole("alert")).toBeDefined();
      expect(screen.getByRole("alert").textContent).toBe(
        "Couldn't sign out. Please try again.",
      );

      const sharedDialog = screen.getByTestId("confirm-destructive-dialog");
      fireEvent.click(
        within(sharedDialog).getByRole("button", { name: "Sign out" }),
      );
      await act(async () => {
        await secondAttempt.promise;
      });
      expect(signOutMock).toHaveBeenCalledTimes(2);
      await waitFor(() => {
        expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
      });

      expect(revokeMutateAsync).toHaveBeenCalledTimes(
        scope === "current session" ? 1 : 0,
      );
      expect(revokeAllMutateAsync).toHaveBeenCalledTimes(
        scope === "all sessions" ? 1 : 0,
      );
    },
  );

  it("asks a saved-address account for the emailed code, not a browser sign-in", async () => {
    dialogState.useRealDialog = true;
    requestStepUpChallenge.mockResolvedValue({
      kind: "ok",
      response: { ok: true, expires_in: 600 },
    });
    render(<DevicesSessionsPanel />);

    fireEvent.click(sessionSignOutButton());

    expect(
      await screen.findByText("Check your email for the verification code."),
    ).toBeTruthy();
    expect(screen.getByLabelText("Email code")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign in again" })).toBeNull();
    expect(openExternalLink).not.toHaveBeenCalled();
  });

  it.each(["Sign out", "Sign out everywhere"])(
    "starts the confirm of %s for signing sessions out",
    async (control) => {
      dialogState.useRealDialog = true;
      requestStepUpChallenge.mockResolvedValue({
        kind: "ok",
        response: { ok: true, expires_in: 600 },
      });
      render(<DevicesSessionsPanel />);

      fireEvent.click(screen.getByRole("button", { name: control }));
      await screen.findByText("Check your email for the verification code.");

      expect(requestStepUpChallenge).toHaveBeenCalledExactlyOnceWith({
        kind: "session-sign-out",
      });
    },
  );

  it("asks for no second confirm to sign out another session", async () => {
    revokeMutateAsync.mockImplementation((input) =>
      input.useStepUpCredential
        ? Promise.resolve({
            familyId: input.familyId,
            revoked: true,
            stoppedSandbox: false,
          })
        : Promise.reject(new StepUpRequiredError()),
    );
    sessionsState.sessions = [
      makeSession({ familyId: "family-first" }),
      makeSession({ familyId: "family-second" }),
    ];
    render(<DevicesSessionsPanel />);
    const [first, second] = screen.getAllByRole("button", {
      name: "Sign out",
    });

    fireEvent.click(first);
    await waitForPrompt();
    act(() => {
      dialogState.onVerified?.({ expiresAtMs: Date.now() + 10_000 });
    });
    await waitFor(() => expect(second.hasAttribute("disabled")).toBe(false));
    fireEvent.click(second);
    await waitFor(() => expect(second.hasAttribute("disabled")).toBe(false));

    expect(dialogState.request).toBeNull();
    expect(
      revokeMutateAsync.mock.calls.map(([input]) => [
        input.familyId,
        input.useStepUpCredential,
      ]),
    ).toEqual([
      ["family-first", false],
      ["family-first", true],
      ["family-second", true],
    ]);
  });

  it.each([
    {
      dialog: "the code dialog",
      email: "ada@example.com",
      control: "Sign out everywhere",
      sandbox: true,
      data: "list",
      isError: false,
      says: true,
    },
    {
      dialog: "the sign-in-again dialog",
      email: "",
      control: "Sign out everywhere",
      sandbox: true,
      data: "list",
      isError: false,
      says: true,
    },
    {
      dialog: "the code dialog of one session's sign-out",
      email: "ada@example.com",
      control: "Sign out",
      sandbox: true,
      data: "list",
      isError: false,
      says: false,
    },
    {
      dialog: "the code dialog with no sandbox listed",
      email: "ada@example.com",
      control: "Sign out everywhere",
      sandbox: false,
      data: "list",
      isError: false,
      says: false,
    },
    {
      dialog: "the code dialog with no list read yet",
      email: "ada@example.com",
      control: "Sign out everywhere",
      sandbox: false,
      data: "none",
      isError: false,
      says: true,
    },
    {
      dialog: "the code dialog after a failed refresh of a list with none",
      email: "ada@example.com",
      control: "Sign out everywhere",
      sandbox: false,
      data: "list",
      isError: true,
      says: true,
    },
  ] as const)(
    "$dialog says whether sandboxes stop too: $says",
    async ({ email, control, sandbox, data, isError, says }) => {
      sessionsState.data = data;
      sessionsState.isError = isError;
      dialogState.useRealDialog = true;
      requestStepUpChallenge.mockResolvedValue({
        kind: "ok",
        response: { ok: true, expires_in: 600 },
      });
      useAuthStore.setState({
        profile: { userId: "user-1", userName: "Ada", email },
      });
      sessionsState.sessions = [
        makeSession({ familyId: "family-other" }),
        ...(sandbox
          ? [
              {
                ...makeSession({
                  familyId: "family-sandbox",
                  clientKind: "sandbox",
                  revoked: false,
                }),
                hostId: "host-sbx-1",
              },
            ]
          : []),
      ];
      render(<DevicesSessionsPanel />);

      fireEvent.click(screen.getAllByRole("button", { name: control })[0]);

      const dialog = await screen.findByRole("dialog");
      expect(
        within(dialog).queryByText(
          "This also stops your sandboxes and ends the work running on them.",
        ) !== null,
      ).toBe(says);
    },
  );

  describe("signing out a session that set up computers", () => {
    const LAPTOP = makeSession({
      familyId: "family-laptop",
      displayLabel: "Laptop",
    });

    function computer(
      name: string,
      setUpBy: string,
      revoked: boolean,
    ): UserSessionListItem {
      return makeSession({
        familyId: `family-${name}`,
        clientKind: "host",
        displayLabel: name,
        setUpBy,
        revoked,
      });
    }

    function signOutLaptop(): void {
      const row = screen
        .getByText("Laptop / macOS / App 1.2.3 / San Francisco")
        .closest("li");
      if (row === null) throw new Error("expected the laptop's row");
      fireEvent.click(within(row).getByRole("button", { name: "Sign out" }));
    }

    it.each([
      {
        title: "names the one computer still signed in",
        computers: [
          computer("Studio", "family-laptop", false),
          computer("Old box", "family-laptop", true),
          computer("Other box", "family-elsewhere", false),
        ],
        says: "This also signs out Studio, because this session set it up. You may need to sign in there again.",
      },
      {
        title: "names both computers",
        computers: [
          computer("Studio", "family-laptop", false),
          computer("Tower", "family-laptop", false),
        ],
        says: "This also signs out Studio and Tower, because this session set them up. You may need to sign in there again.",
      },
    ])("$title", ({ computers, says }) => {
      sessionsState.sessions = [LAPTOP, ...computers];
      render(<DevicesSessionsPanel />);

      signOutLaptop();

      const dialog = screen.getByRole("dialog", {
        name: "Sign out this session?",
      });
      expect(within(dialog).getByText(says)).toBeDefined();
      expect(revokeMutateAsync).not.toHaveBeenCalled();
    });

    it("says it in words when the server doesn't say which computers", () => {
      sessionsState.sessions = [{ ...LAPTOP, setUpBy: undefined }];
      render(<DevicesSessionsPanel />);

      signOutLaptop();

      expect(
        within(screen.getByRole("dialog")).getByText(
          "This also signs out any computer this session set up. You may need to sign in there again.",
        ),
      ).toBeDefined();
      expect(revokeMutateAsync).not.toHaveBeenCalled();
    });

    it.each([
      {
        title: "a session that set no computer up",
        sessions: [LAPTOP, computer("Studio", "family-elsewhere", false)],
      },
      {
        title: "a computer's own session, which sets none up",
        sessions: [
          { ...LAPTOP, clientKind: "host" as const, setUpBy: undefined },
        ],
      },
    ])("signs out without asking $title", async ({ sessions }) => {
      sessionsState.sessions = sessions;
      render(<DevicesSessionsPanel />);

      signOutLaptop();

      expect(screen.queryByText("Sign out this session?")).toBeNull();
      await waitForPrompt();
      expect(revokeMutateAsync).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ familyId: "family-laptop" }),
      );
    });

    function relist(
      rerender: (ui: ReactNode) => void,
      sessions: readonly UserSessionListItem[],
    ): void {
      sessionsState.sessions = sessions;
      rerender(withProviders(<DevicesSessionsPanel />));
    }

    it("follows the newest list under the open confirm", () => {
      sessionsState.sessions = [
        LAPTOP,
        computer("Studio", "family-laptop", false),
      ];
      const { rerender } = render(<DevicesSessionsPanel />);
      signOutLaptop();

      relist(rerender, [LAPTOP, computer("Tower", "family-laptop", false)]);

      expect(
        screen.getByRole("dialog", {
          description:
            "This also signs out Tower, because this session set it up. You may need to sign in there again.",
        }),
      ).toBeDefined();
    });

    it.each([
      { title: "gone from the newest list", newest: [] },
      {
        title: "signed out there",
        newest: [{ ...LAPTOP, revoked: true }],
      },
    ])(
      "closes the confirm for good once its session is $title",
      ({ newest }) => {
        const listed = [LAPTOP, computer("Studio", "family-laptop", false)];
        sessionsState.sessions = listed;
        const { rerender } = render(<DevicesSessionsPanel />);
        signOutLaptop();

        relist(rerender, newest);
        expect(screen.queryByRole("dialog")).toBeNull();
        relist(rerender, listed);

        expect(screen.queryByRole("dialog")).toBeNull();
        expect(revokeMutateAsync).not.toHaveBeenCalled();
      },
    );

    it("keeps the confirm when no computer is left for the session", () => {
      sessionsState.sessions = [
        LAPTOP,
        computer("Studio", "family-laptop", false),
      ];
      const { rerender } = render(<DevicesSessionsPanel />);
      signOutLaptop();

      relist(rerender, [LAPTOP]);

      expect(
        screen.getByRole("dialog", {
          name: "Sign out this session?",
          description: "Nothing else signs out with it.",
        }),
      ).toBeDefined();
    });

    it("opens no second confirm and sends nothing while a row's sign-out is under way", async () => {
      const sent = createDeferred<void>();
      revokeMutateAsync.mockImplementation(() => {
        sent.resolve();
        return new Promise(() => undefined);
      });
      sessionsState.sessions = [
        LAPTOP,
        computer("Studio", "family-laptop", false),
      ];
      render(<DevicesSessionsPanel />);
      signOutLaptop();
      fireEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Sign out",
        }),
      );
      await act(async () => {
        await sent.promise;
      });
      const row = screen
        .getByText("Laptop / macOS / App 1.2.3 / San Francisco")
        .closest("li");
      if (row === null) throw new Error("expected the laptop's row");
      const button = within(row).getByRole("button", { name: "Sign out" });
      expect(button.getAttribute("aria-disabled")).toBe("true");

      fireEvent.click(button);

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(revokeMutateAsync).toHaveBeenCalledTimes(1);
    });

    function unnamed(id: string): UserSessionListItem {
      return makeSession({
        familyId: `family-unnamed-${id}`,
        clientKind: "host",
        displayLabel: null,
        setUpBy: "family-laptop",
      });
    }

    it.each([
      {
        title: "counts the unnamed beside a named one",
        computers: [
          computer("Studio", "family-laptop", false),
          unnamed("a"),
          unnamed("b"),
        ],
        says: "This also signs out Studio and 2 other computers, because this session set them up. You may need to sign in there again.",
      },
      {
        title: "counts computers none of which has a name",
        computers: [unnamed("a"), unnamed("b")],
        says: "This also signs out 2 computers, because this session set them up. You may need to sign in there again.",
      },
      {
        title: "counts one computer with no name",
        computers: [unnamed("a")],
        says: "This also signs out 1 computer, because this session set it up. You may need to sign in there again.",
      },
    ])("$title", ({ computers, says }) => {
      sessionsState.sessions = [LAPTOP, ...computers];
      render(<DevicesSessionsPanel />);

      signOutLaptop();

      expect(screen.getByRole("dialog", { description: says })).toBeDefined();
    });

    it.each([
      {
        title: "tells two computers of one name apart by short ID",
        names: ["Studio", "Studio"],
        shown: ["Studio (aaaa)", "Studio (bbbb)"],
      },
      {
        title: "adds no ID to computers of different names",
        names: ["Studio", "Tower"],
        shown: ["Studio", "Tower"],
      },
    ])("$title, in the confirm and in their rows", ({ names, shown }) => {
      sessionsState.sessions = [
        LAPTOP,
        ...names.map((name, index) => ({
          ...computer(name, "family-laptop", false),
          familyId: `family-computer-${index}`,
          hostId: ["aaaa-1111", "bbbb-2222"][index],
        })),
      ];
      render(<DevicesSessionsPanel />);

      for (const label of shown) {
        expect(
          screen.getByText(`${label} / macOS / App 1.2.3 / San Francisco`),
        ).toBeDefined();
      }
      signOutLaptop();
      expect(
        screen.getByRole("dialog", {
          description: `This also signs out ${shown.join(" and ")}, because this session set them up. You may need to sign in there again.`,
        }),
      ).toBeDefined();
    });

    it("sends nothing on Cancel", () => {
      sessionsState.sessions = [
        LAPTOP,
        computer("Studio", "family-laptop", false),
      ];
      render(<DevicesSessionsPanel />);
      signOutLaptop();

      fireEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Cancel",
        }),
      );

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(revokeMutateAsync).not.toHaveBeenCalled();
    });

    it("goes on to sign the session out once confirmed", async () => {
      sessionsState.sessions = [
        LAPTOP,
        computer("Studio", "family-laptop", false),
      ];
      render(<DevicesSessionsPanel />);
      signOutLaptop();

      fireEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Sign out",
        }),
      );

      expect(screen.queryByText("Sign out this session?")).toBeNull();
      await waitForPrompt();
      expect(revokeMutateAsync).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ familyId: "family-laptop" }),
      );
    });
  });

  it.each([
    { clientKind: "host" as const, says: "Unnamed computer" },
    { clientKind: "sandbox" as const, says: "Unnamed sandbox" },
  ])(
    "calls a nameless $clientKind session's row $says",
    ({ clientKind, says }) => {
      sessionsState.sessions = [
        makeSession({
          familyId: "family-nameless",
          clientKind,
          displayLabel: null,
        }),
      ];
      render(<DevicesSessionsPanel />);

      expect(
        screen.getByText(`${says} / macOS / App 1.2.3 / San Francisco`),
      ).toBeDefined();
    },
  );

  function switchPerson(): void {
    act(() => {
      useAuthStore.setState({
        profile: {
          userId: "user-2",
          userName: "Grace",
          email: "grace@example.com",
        },
        contextMetadata: { userId: "user-2", username: "grace" },
      });
    });
  }

  it("closes a session's confirm when the signed-in person changes", () => {
    sessionsState.sessions = [
      makeSession({ familyId: "family-laptop" }),
      makeSession({
        familyId: "family-studio",
        clientKind: "host",
        displayLabel: "Studio",
        setUpBy: "family-laptop",
      }),
    ];
    render(<DevicesSessionsPanel />);
    fireEvent.click(screen.getAllByRole("button", { name: "Sign out" })[0]);
    expect(screen.getByRole("dialog")).toBeDefined();

    switchPerson();

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(revokeMutateAsync).not.toHaveBeenCalled();
  });

  it("ends a waiting step-up confirm as a cancel when the signed-in person changes", async () => {
    render(<DevicesSessionsPanel />);
    fireEvent.click(
      screen.getByRole("button", { name: "Sign out everywhere" }),
    );
    const request = await waitForPrompt();
    const reject = vi.spyOn(request, "reject");

    switchPerson();

    expect(reject).toHaveBeenCalledExactlyOnceWith(
      expect.any(StepUpCanceledError),
    );
    expect(dialogState.request).toBeNull();
    expect(revokeAllMutateAsync).not.toHaveBeenCalled();
  });

  it("shows a failed Sign out everywhere also when the list could not be read", async () => {
    sessionsState.data = "none";
    sessionsState.isError = true;
    revokeAllMutateAsync.mockRejectedValue(new Error("Try again later."));
    const promptReady = createDeferred<void>();
    dialogState.onPrompt = () => promptReady.resolve();
    render(<DevicesSessionsPanel />);

    fireEvent.click(
      screen.getByRole("button", { name: "Sign out everywhere" }),
    );
    await act(async () => {
      await promptReady.promise;
    });
    act(() => {
      dialogState.onVerified?.({ expiresAtMs: Date.now() + 10_000 });
    });

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Try again later.",
    );
    expect(screen.getByRole("status").textContent).toBe(
      "Couldn't read your sessions.Retry",
    );
  });

  it("opens Hosts from the line under the heading", () => {
    render(<DevicesSessionsPanel />);

    fireEvent.click(screen.getByRole("button", { name: "Hosts" }));

    expect(openSettings).toHaveBeenCalledExactlyOnceWith("host");
  });

  it.each([
    { title: "a failed read", data: "none", isError: true },
    { title: "a null answer", data: "null", isError: false },
  ] as const)(
    "says $title couldn't be read, with a Retry, and never that none are signed in",
    ({ data, isError }) => {
      sessionsState.data = data;
      sessionsState.isError = isError;
      render(<DevicesSessionsPanel />);

      expect(screen.getByRole("status").textContent).toBe(
        "Couldn't read your sessions.Retry",
      );
      expect(screen.queryByText("No signed-in sessions found.")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(refetchSessions).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps the list when a refresh fails, with a Retry", () => {
    sessionsState.isError = true;
    render(<DevicesSessionsPanel />);

    expect(screen.getByRole("status").textContent).toBe(
      "Couldn't refresh your sessions.Retry",
    );
    expect(
      screen.getByText("MacBook Pro / macOS / App 1.2.3 / San Francisco"),
    ).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetchSessions).toHaveBeenCalledTimes(1);
  });

  it("warns of sandboxes still running only once signed out", async () => {
    const warning = vi.spyOn(toast, "warning");
    onTestFinished(() => warning.mockRestore());
    const signingOut = createDeferred<boolean>();
    const signOutStarted = createDeferred<void>();
    signOutMock.mockImplementation(() => {
      signOutStarted.resolve();
      return signingOut.promise;
    });
    revokeAllMutateAsync.mockResolvedValue({
      ok: true,
      sandboxesStillRunning: ["build box"],
    });
    const promptReady = createDeferred<void>();
    dialogState.onPrompt = () => promptReady.resolve();
    renderWithSignOutDialog();

    fireEvent.click(
      screen.getByRole("button", { name: "Sign out everywhere" }),
    );
    await act(async () => {
      await promptReady.promise;
    });
    act(() => {
      dialogState.onVerified?.({ expiresAtMs: Date.now() + 10_000 });
    });
    await act(async () => {
      await signOutStarted.promise;
    });

    expect(warning).not.toHaveBeenCalled();
    await act(async () => {
      signingOut.resolve(true);
      await signingOut.promise;
    });
    await waitFor(() => expect(warning).toHaveBeenCalledTimes(1));
  });

  describe("with no saved address", () => {
    const WEB_SESSIONS = "https://platform.traycer.invalid/_/sessions";

    beforeEach(() => {
      dialogState.useRealDialog = true;
      useAuthStore.setState({
        profile: { userId: "user-1", userName: "Ada", email: "" },
      });
    });

    async function chooseSignInAgain(): Promise<void> {
      render(<DevicesSessionsPanel />);
      fireEvent.click(sessionSignOutButton());
      expect(await screen.findByText("Verify session sign-out")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));
    }

    it.each([
      {
        control: "per-session sign-out",
        title: "Verify session sign-out",
        click: () => fireEvent.click(sessionSignOutButton()),
      },
      {
        control: "Sign out everywhere",
        title: "Verify sign out everywhere",
        click: () =>
          fireEvent.click(
            screen.getByRole("button", { name: "Sign out everywhere" }),
          ),
      },
    ])(
      "$control sends the person to the web Sessions page to sign in again, with no code and no banner",
      async ({ title, click }) => {
        const opened = Promise.withResolvers<void>();
        openExternalLink.mockReturnValue(opened.promise);
        render(<DevicesSessionsPanel />);
        click();
        expect(await screen.findByText(title)).toBeTruthy();
        const revokesBefore = revokeMutateAsync.mock.calls.length;

        fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));

        await waitFor(() => {
          expect(openExternalLink).toHaveBeenCalledExactlyOnceWith(
            WEB_SESSIONS,
          );
        });
        await act(async () => {
          opened.resolve();
          await opened.promise;
        });
        expect(screen.queryByText(title)).toBeNull();
        expect(screen.queryByRole("alert")).toBeNull();
        expect(requestStepUpChallenge).not.toHaveBeenCalled();
        expect(revokeMutateAsync).toHaveBeenCalledTimes(revokesBefore);
        expect(revokeAllMutateAsync).not.toHaveBeenCalled();
        expect(signOutMock).not.toHaveBeenCalled();
      },
    );

    it("gives the address to open by hand when the browser could not be opened", async () => {
      openExternalLink.mockRejectedValue(new Error("no browser"));

      await chooseSignInAgain();

      expect((await screen.findByRole("alert")).textContent).toBe(
        `Open ${WEB_SESSIONS} in your browser to finish signing out.`,
      );
    });
  });
});

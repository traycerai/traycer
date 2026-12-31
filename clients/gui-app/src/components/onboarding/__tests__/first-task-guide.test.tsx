import { moveComputer } from "@/components/epic-canvas/__tests__/computer-move-fixture";
import { useState, type ReactNode } from "react";
import type { QueryClient } from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
  type RenderResult,
} from "@testing-library/react";
import { toast as sonnerToast } from "sonner";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  EnvironmentReviewEntryV12,
  EnvironmentStatusResponseV14,
} from "@traycer/protocol/host/environment-schemas";
import { reviewEntryFixture } from "@/components/settings/host-scope/__tests__/host-access-test-support";
import type { ThisComputer } from "@/components/settings/move/this-computer";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import {
  mountTeamPage,
  personalPoolSource,
  resetTeamPageHarness,
  setTeamEnvironmentCloudOverride,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  profile,
  provider,
} from "@/components/settings/panels/permissions/__tests__/judge-test-support";
import { setMobileApp, setPhoneLayoutOnly } from "@/lib/mobile-app";
import {
  ONBOARDING_REMINDER_TOAST_ID,
  MOVE_INVITATION_TOAST_ID,
  retireOnboardingReminder,
} from "@/lib/toast/onboarding-reminder-toast";
import { makeRegisteredHostItem } from "@/components/settings/move/one-plan/__tests__/one-plan-move-test-fixtures";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";
import {
  FirstTaskLandingGuide,
  MoveInvitationToastController,
} from "@/components/onboarding/first-task-guide";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { useFirstTaskGuideStore } from "@/stores/onboarding/first-task-guide-store";
import { useOnboardingTourOpenStore } from "@/stores/onboarding/onboarding-tour-open-store";
import { EpicSessionLifecycleBridge } from "@/providers/auth-lifecycle-bridge";
import { useAuthStore } from "@/stores/auth/auth-store";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { authQueryKeys } from "@/lib/query-keys/auth-query-keys";
import { providersListQueryKey } from "@/lib/query-keys/providers-query-keys";
import * as loaders from "@/components/whats-new/load-whats-new-page";
import { WhatsNewTour } from "@/components/whats-new/whats-new-tour";
import { useWhatsNewProgressStore } from "@/stores/onboarding/whats-new-progress-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import {
  clearModalApi,
  publishModalApi,
} from "@/lib/tab-navigation/__tests__/wide-app-window";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import {
  hostUpdateAttempt,
  parkedHostStatus,
} from "@/components/settings/panels/__tests__/host-overview-test-support";
import { Toaster } from "@/components/ui/sonner";

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-1",
}));

interface ToastButton {
  readonly label: string;
  readonly onClick: () => void;
}

/** The options this app passes `toast()`, as the double reads them back. */
interface ToastOptions {
  readonly id: string | undefined;
  readonly description: ReactNode | null | undefined;
  readonly duration: number;
  readonly action: ToastButton | undefined;
  readonly cancel: ToastButton | null | undefined;
  readonly onDismiss: (() => void) | undefined;
}

const toastState = vi.hoisted(() => {
  const renderedMessages = new Map<string, HTMLElement>();
  /** The options each toast was last shown under, by its unique publication id. */
  const byId = new Map<string, ToastOptions>();
  const toast = Object.assign(
    vi.fn((_message: ReactNode, options: ToastOptions) => {
      if (options.id !== undefined) {
        byId.set(options.id, options);
        renderedMessages.delete(options.id);
      }
    }),
    {
      dismiss: vi.fn((id: string) => {
        byId.delete(id);
      }),
      /** Resolve a stable Sonner prefix to the latest unique publication. */
      optionsFor: (prefix: string): ToastOptions | null =>
        [...byId.entries()]
          .filter(([id]) => id === prefix || id.startsWith(`${prefix}:`))
          .at(-1)?.[1] ?? null,
      invokeDismiss: (prefix: string): void => {
        const options = toastState.optionsFor(prefix);
        if (options?.id !== undefined) byId.delete(options.id);
        options?.onDismiss?.();
      },
      invokeActionFor: (prefix: string): void => {
        const container = toastState.renderMessage(prefix);
        fireEvent.click(
          within(container).getByRole("button", { name: "Move to Personal" }),
        );
      },
      invokeCancelFor: (prefix: string): void => {
        const container = toastState.renderMessage(prefix);
        fireEvent.click(
          within(container).getByRole("button", { name: "Later" }),
        );
      },
      renderMessage: (prefix: string): HTMLElement => {
        const id = toastState.optionsFor(prefix)?.id ?? prefix;
        const rendered = renderedMessages.get(id);
        if (rendered !== undefined) return rendered;
        const call = toast.mock.calls.find(([, options]) => options.id === id);
        const message = call?.[0];
        const container = render(message ?? null).container;
        renderedMessages.set(id, container);
        return container;
      },
      reset: () => {
        byId.clear();
        renderedMessages.clear();
      },
      useReal: false,
    },
  );
  return toast;
});

async function expectMoveInvitation(): Promise<ToastOptions> {
  await waitFor(() =>
    expect(toastState.optionsFor(MOVE_INVITATION_TOAST_ID)).not.toBeNull(),
  );
  const options = toastState.optionsFor(MOVE_INVITATION_TOAST_ID);
  if (options === null) throw new Error("Move invitation was not shown");
  expect(options.description).toBeNull();
  expect(options.cancel).toBeNull();
  expect(options.action).toBeUndefined();
  expect(
    toastState.renderMessage(MOVE_INVITATION_TOAST_ID).textContent,
  ).toContain("Move to Personal");
  return options;
}

// The host directory is the boundary: which computer this is. Its reads stay
// real, over a fake host. Personal's holds and the environment list are the
// app's own reads from authn on the person's sign-in, served by the fake authn
// the page harness mounts.
const thisComputer = vi.hoisted((): { current: ThisComputer } => ({
  current: { hostId: null, hostName: "this computer", client: null },
}));
vi.mock("@/components/settings/move/this-computer", () => ({
  useThisComputer: (): ThisComputer => thisComputer.current,
}));

/** The accounts of this computer's coding agents, as the host lists them. */
const agentIsSignedIn = vi.hoisted(() => ({
  current: true,
  unavailable: false,
}));
function providersAnswer() {
  if (agentIsSignedIn.unavailable) throw new Error("provider list unavailable");
  const own = profile("ambient", "ambient");
  const status = agentIsSignedIn.current ? "authenticated" : "unauthenticated";
  return {
    native: null,
    providers: [provider("codex", [{ ...own, auth: { ...own.auth, status } }])],
  };
}

vi.mock("sonner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("sonner")>();
  return {
    ...actual,
    get toast() {
      return toastState.useReal ? actual.toast : toastState;
    },
  };
});
vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: vi.fn(),
}));

function renderGuide(): RenderResult {
  return mountGuide().view;
}

function signInAs(userId: string, email: string): void {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: email, email },
    contextMetadata: { userId, username: email },
  });
}

async function advanceSonnerClock(milliseconds: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

const authnHolds = vi.hoisted(
  (): { current: readonly Record<string, unknown>[]; reads: number } => ({
    current: [],
    reads: 0,
  }),
);

function authnReviewEntry(
  entry: EnvironmentReviewEntryV12,
): Record<string, unknown> {
  if (entry.reason !== "executable_entry") {
    return {
      type: "needs_link",
      key: entry.key,
      harnessId: "harness-1",
      name: "Harness",
      hostId: null,
      hostName: "Old laptop",
    };
  }
  return {
    type: "held",
    heldId: entry.entryId,
    revision: 1,
    kind: entry.kind,
    key: entry.key,
    os: null,
    hostId: "old",
    sharingGeneration: null,
    hostName: "Old laptop",
    heldAt: entry.heldAt,
    op: "put",
    value:
      entry.kind === "mcp_server"
        ? {
            definition: { transport: "stdio", command: "run-server", args: [] },
          }
        : { value: "setting" },
    live: null,
  };
}

function mountAuthn(): TeamPageHarness {
  const harness = mountTeamPage(personalPoolSource(), {
    "environment.list": () => ({
      environments: [
        {
          environmentId: "env-personal",
          ownerKind: "user",
          ownerId: "user-1",
          roomId: "room-personal",
          label: "Personal",
          effectiveRole: "owner",
          kind: "personal",
          hostCount: 1,
          providerHandle: null,
        },
      ],
    }),
  });
  const cloud = harness.auth.environmentCloud();
  setTeamEnvironmentCloudOverride({
    ...cloud,
    transport: async (request) => {
      if (
        request.method === "GET" &&
        new URL(request.url).pathname.endsWith("/review")
      ) {
        authnHolds.reads += 1;
        return {
          status: 200,
          text: JSON.stringify({
            review: { hosts: [], needsYou: authnHolds.current },
          }),
        };
      }
      return cloud.transport(request);
    },
  });
  return harness;
}

function mountGuide(): {
  readonly view: RenderResult;
  readonly queryClient: QueryClient;
} {
  const harness = mountAuthn();
  const view = render(
    <harness.Wrapper>
      <MoveInvitationToastController />
      <FirstTaskLandingGuide
        enabled
        rootRef={{ current: null }}
        workspaceFolders={null}
      />
    </harness.Wrapper>,
  );
  return { view, queryClient: harness.queryClient };
}

function mountGuideWithLifecycleBridge(): {
  readonly view: RenderResult;
  readonly hideGuide: () => void;
  readonly showGuide: () => void;
} {
  let setGuideVisible: (visible: boolean) => void = () => undefined;
  function LifecycleGuide(): ReactNode {
    const [visible, setVisible] = useState(true);
    setGuideVisible = setVisible;
    return (
      <EpicSessionLifecycleBridge>
        <MoveInvitationToastController />
        {visible ? (
          <FirstTaskLandingGuide
            enabled
            rootRef={{ current: null }}
            workspaceFolders={null}
          />
        ) : null}
      </EpicSessionLifecycleBridge>
    );
  }

  const harness = mountAuthn();
  const view = render(
    <harness.Wrapper>
      <LifecycleGuide />
    </harness.Wrapper>,
  );
  return {
    view,
    hideGuide: () => setGuideVisible(false),
    showGuide: () => setGuideVisible(true),
  };
}

/** This computer, with a fake host answering `environment.status` with `status`. */
function computerWithStatus(status: EnvironmentStatusResponseV14): void {
  const { client } = buildEnvironmentClient({
    hostId: "old",
    handlers: {
      "providers.list": providersAnswer,
      "environment.status": () => status,
    },
  });
  recordNegotiatedHostManifest("old", {
    "environment.status": { major: 1, minor: 1 },
  });
  thisComputer.current = { hostId: "old", hostName: "Old laptop", client };
}

/**
 * This computer, whose `environment.status` answers `status` once and then
 * fails. `statusReads` counts the reads the host has been asked.
 */
function computerWhoseStatusFailsAfterOneRead(
  status: EnvironmentStatusResponseV14,
): { readonly statusReads: () => number } {
  let reads = 0;
  const { client } = buildEnvironmentClient({
    hostId: "old",
    handlers: {
      "providers.list": providersAnswer,
      "environment.status": () => {
        reads += 1;
        if (reads > 1) throw new Error("status read failed");
        return status;
      },
    },
  });
  recordNegotiatedHostManifest("old", {
    "environment.status": { major: 1, minor: 1 },
  });
  thisComputer.current = { hostId: "old", hostName: "Old laptop", client };
  return { statusReads: () => reads };
}

const NOT_MOVED_STATUS = environmentStatusFixture({
  planes: { records: "local", broker: "local", room: "local" },
  consent: null,
  pendingUploads: [],
});

describe("FirstTaskLandingGuide getting-started toast", () => {
  beforeEach(() => {
    publishModalApi();
    toastState.useReal = false;
    agentIsSignedIn.current = true;
    agentIsSignedIn.unavailable = false;
    toastState.mockClear();
    toastState.dismiss.mockClear();
    toastState.reset();
    useFirstTaskGuideStore.setState({
      status: "inactive",
      imports: new Map(),
      workspaceReviewed: false,
    });
    useOnboardingStore.setState({
      completedAt: Date.now(),
      setupReminderDismissed: false,
      moveInvitationAnswered: false,
      setupProgress: { agents: -1, appearance: -1, cookies: -1 },
    });
    signInAs("user-1", "person@example.test");
  });

  afterEach(() => {
    if (toastState.useReal) sonnerToast.dismiss();
    cleanup();
    if (vi.isFakeTimers()) vi.advanceTimersByTime(48);
    vi.useRealTimers();
    setMobileApp(false);
    setPhoneLayoutOnly(false);
    toastState.useReal = false;
    clearModalApi();
    retireOnboardingReminder();
    resetNegotiatedManifests();
    resetTeamPageHarness();
    authnHolds.current = [];
    authnHolds.reads = 0;
    thisComputer.current = {
      hostId: null,
      hostName: "this computer",
      client: null,
    };
    useOnePlanMoveStore.setState({
      request: null,
      keptLocalHostIds: new Set(),
      keptLocalByAccount: {},
    });
    toastState.reset();
    useOnboardingStore.getState().reset();
    useFirstTaskGuideStore.getState().prepare();
    useOnboardingTourOpenStore.getState().setOpen(false);
    // The launch default: a sign-out that names no account, so a name a
    // previous case's retirement left does not carry into this one.
    useAuthStore.setState({
      status: "signed-out",
      signedOutCause: "unclassified",
      namedRetirementAccountId: null,
      profile: null,
      contextMetadata: null,
    });
  });

  it("dismisses only when the toast is dismissed while mounted", () => {
    const view = renderGuide();

    expect(toastState).toHaveBeenCalledOnce();
    const [message, options] = toastState.mock.calls[0];
    expect(message).toBe("Getting started");
    expect(render(options.description).container.textContent).toBe(
      "Your setup steps are in Settings.",
    );
    expect(options.action?.label).toBe("Open");
    act(() => toastState.invokeDismiss(ONBOARDING_REMINDER_TOAST_ID));
    expect(useOnboardingStore.getState().setupReminderDismissed).toBe(true);
    expect(useOnboardingStore.getState().moveInvitationAnswered).toBe(false);

    void act(() =>
      useOnboardingStore.setState({ setupReminderDismissed: false }),
    );
    expect(toastState).toHaveBeenCalledTimes(2);
    toastState.dismiss.mockClear();
    view.unmount();
    expect(toastState.dismiss).toHaveBeenCalledWith(
      toastState.mock.calls[1][1].id,
    );
    expect(useOnboardingStore.getState().setupReminderDismissed).toBe(false);
  });

  it("shows the usual Start toast with a held command and does not read the review", async () => {
    let reviewReads = 0;
    const entry: EnvironmentReviewEntryV12 = {
      ...reviewEntryFixture({}),
      command: null,
      event: null,
      description: null,
      harness: null,
      value: null,
      reason: "executable_entry",
      kind: "mcp_server",
      key: "github",
    };
    authnHolds.current = [authnReviewEntry(entry)];
    const { client } = buildEnvironmentClient({
      hostId: "old",
      handlers: {
        "providers.list": providersAnswer,
        "environment.review": () => {
          reviewReads += 1;
          return {
            entries: [entry],
            shownAt: null,
            acknowledgedAt: null,
            evidence: { version: null, at: null },
          };
        },
        "environment.status": () => NOT_MOVED_STATUS,
      },
    });
    recordNegotiatedHostManifest("old", {
      "environment.review": { major: 1, minor: 2 },
      "environment.status": { major: 1, minor: 1 },
    });
    thisComputer.current = { hostId: "old", hostName: "Old laptop", client };
    const mounted = mountGuide();

    await expectMoveInvitation();

    expect(toastState).not.toHaveBeenCalledWith(
      "An earlier version shared this computer's settings",
      expect.anything(),
    );
    expect(
      toastState.mock.calls.some(
        ([, options]) => options.action?.label === "Review",
      ),
    ).toBe(false);
    await act(async () => {
      await mounted.queryClient.refetchQueries({}, { throwOnError: true });
      mounted.view.unmount();
    });
    expect(reviewReads).toBe(0);
    expect(authnHolds.reads).toBe(0);
  });

  it("offers to move this computer to Personal and opens its move sheet", async () => {
    computerWithStatus(
      environmentStatusFixture({
        planes: { records: "local", broker: "local", room: "local" },
        consent: null,
        pendingUploads: [],
      }),
    );
    renderGuide();

    const options = await expectMoveInvitation();
    expect(toastState.optionsFor(ONBOARDING_REMINDER_TOAST_ID)).toBeNull();
    expect(
      toastState.renderMessage(MOVE_INVITATION_TOAST_ID).textContent,
    ).toContain(
      "Computers in Personal share your settings. Your chats still run on the same computers.",
    );
    expect(options.duration).toBe(Infinity);

    act(() => toastState.invokeActionFor(MOVE_INVITATION_TOAST_ID));
    expect(useOnePlanMoveStore.getState().request).toEqual({
      hostId: "old",
      from: "local",
      to: { kind: "personal" },
      picked: null,
      opening: 1,
    });
    expect(useOnboardingStore.getState().moveInvitationAnswered).toBe(true);
    expect(useOnboardingStore.getState().setupReminderDismissed).toBe(true);
  });

  it("says where the move waits after Later", async () => {
    computerWithStatus(NOT_MOVED_STATUS);
    renderGuide();
    await expectMoveInvitation();
    act(() => toastState.invokeCancelFor(MOVE_INVITATION_TOAST_ID));
    expect(toastState).toHaveBeenLastCalledWith(
      "You can move it later in Settings › Getting started.",
      expect.anything(),
    );
  });

  it("invites an unbound computer even when there is nothing to move", async () => {
    computerWithStatus(NOT_MOVED_STATUS);
    renderGuide();

    await expectMoveInvitation();
    expect(toastState.optionsFor(ONBOARDING_REMINDER_TOAST_ID)).toBeNull();
  });

  it("asks for the sign-in before the move", async () => {
    agentIsSignedIn.current = false;
    computerWithStatus(NOT_MOVED_STATUS);
    const { queryClient } = mountGuide();

    await waitFor(() =>
      expect(
        toastState.optionsFor(ONBOARDING_REMINDER_TOAST_ID),
      ).not.toBeNull(),
    );
    expect(toastState.optionsFor(MOVE_INVITATION_TOAST_ID)).toBeNull();

    agentIsSignedIn.current = true;
    await act(() => queryClient.refetchQueries());
    await expectMoveInvitation();
  });

  it("does not invite a team-owned computer to move its settings", async () => {
    computerWithStatus(
      environmentStatusFixture({
        principal: { kind: "team", teamName: "Designers" },
        planes: { records: "local", broker: "local", room: "local" },
      }),
    );
    renderGuide();

    await waitFor(() =>
      expect(toastState).toHaveBeenCalledWith(
        "Getting started",
        expect.anything(),
      ),
    );
    expect(toastState.optionsFor(MOVE_INVITATION_TOAST_ID)).toBeNull();
  });

  it("invites an existing user whose setup reminder was already dismissed", async () => {
    computerWithStatus(NOT_MOVED_STATUS);
    useOnboardingStore.setState({ setupReminderDismissed: true });
    renderGuide();

    await waitFor(() =>
      expect(toastState.optionsFor(MOVE_INVITATION_TOAST_ID)).not.toBeNull(),
    );
  });

  it("does not invite a computer after the invitation has been answered", async () => {
    computerWithStatus(NOT_MOVED_STATUS);
    useOnboardingStore.setState({ moveInvitationAnswered: true });
    renderGuide();

    await waitFor(() =>
      expect(toastState).toHaveBeenCalledWith(
        "Getting started",
        expect.anything(),
      ),
    );
    expect(toastState.optionsFor(MOVE_INVITATION_TOAST_ID)).toBeNull();
  });

  it("does not invite an otherwise eligible computer in the installed mobile app", async () => {
    computerWithStatus(NOT_MOVED_STATUS);
    const harness = mountAuthn();
    const view = render(<MoveInvitationToastController />, {
      wrapper: harness.Wrapper,
    });
    await expectMoveInvitation();

    setMobileApp(true);
    view.rerender(<MoveInvitationToastController />);
    expect(toastState.optionsFor(MOVE_INVITATION_TOAST_ID)).toBeNull();
    expect(useOnboardingStore.getState().moveInvitationAnswered).toBe(false);
  });

  describe("on a phone on its side", () => {
    const stubShortLandscape = (shortLandscape: boolean): void => {
      vi.stubGlobal(
        "matchMedia",
        (
          query: string,
        ): Pick<
          MediaQueryList,
          "matches" | "addEventListener" | "removeEventListener"
        > => ({
          matches: query.includes("orientation: landscape") && shortLandscape,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }),
      );
    };
    beforeEach(() => {
      setPhoneLayoutOnly(true);
      setMobileApp(true);
    });

    afterEach(() => {
      setPhoneLayoutOnly(false);
      setMobileApp(false);
      vi.unstubAllGlobals();
    });

    it.each([
      { shortLandscape: true, duration: 8000 },
      { shortLandscape: false, duration: Infinity },
    ])(
      "gives the setup reminder a duration of $duration when short landscape is $shortLandscape",
      async ({ shortLandscape, duration }) => {
        stubShortLandscape(shortLandscape);
        renderGuide();

        await waitFor(() =>
          expect(toastState).toHaveBeenCalledWith(
            "Getting started",
            expect.objectContaining({ duration }),
          ),
        );
        expect(toastState.optionsFor(MOVE_INVITATION_TOAST_ID)).toBeNull();
        expect(useOnboardingStore.getState().moveInvitationAnswered).toBe(
          false,
        );
      },
    );
  });

  it("waits for the moving computer before offering Getting started", async () => {
    computerWithStatus(environmentStatusFixture({}));
    const finish = moveComputer("old", "user-1", "team");
    vi.useFakeTimers();
    try {
      const { queryClient } = mountGuide();
      await act(() => queryClient.refetchQueries());
      await advanceSonnerClock(8_001);
      expect(queryClient.isFetching()).toBe(0);
      expect(toastState).not.toHaveBeenCalledWith(
        "Getting started",
        expect.anything(),
      );
    } finally {
      vi.useRealTimers();
    }
    finish();
    await waitFor(() =>
      expect(toastState).toHaveBeenCalledWith(
        "Getting started",
        expect.anything(),
      ),
    );
  });

  it("keeps the setup reminder once this computer's settings are in Personal", async () => {
    computerWithStatus(environmentStatusFixture({}));
    renderGuide();

    await waitFor(() =>
      expect(toastState).toHaveBeenCalledWith(
        "Getting started",
        expect.anything(),
      ),
    );
    expect(toastState.optionsFor(MOVE_INVITATION_TOAST_ID)).toBeNull();
  });

  describe("the move toast", () => {
    function computerWhoseStatusChanges(
      answer: () => EnvironmentStatusResponseV14,
    ): void {
      const { client } = buildEnvironmentClient({
        hostId: "old",
        handlers: {
          "providers.list": providersAnswer,
          "environment.status": () => answer(),
        },
      });
      recordNegotiatedHostManifest("old", {
        "environment.status": { major: 1, minor: 1 },
      });
      thisComputer.current = { hostId: "old", hostName: "Old laptop", client };
    }

    it("contacts this computer when no handshake has advertised environment.status", async () => {
      const { client } = buildEnvironmentClient({
        hostId: "old",
        handlers: {
          "host.status": () => {
            recordNegotiatedHostManifest("old", {
              "environment.status": { major: 1, minor: 1 },
            });
            return parkedHostStatus(hostUpdateAttempt({}), false, 0);
          },
          "environment.status": () => NOT_MOVED_STATUS,
          "providers.list": providersAnswer,
        },
      });
      thisComputer.current = { hostId: "old", hostName: "Old laptop", client };
      const harness = mountAuthn();
      render(<MoveInvitationToastController />, { wrapper: harness.Wrapper });
      await expectMoveInvitation();
    });

    it("waits for the guide and modal API independently before publishing", async () => {
      computerWithStatus(NOT_MOVED_STATUS);
      useFirstTaskGuideStore.setState({ status: "active" });
      const harness = mountAuthn();
      render(<MoveInvitationToastController />, {
        wrapper: harness.Wrapper,
      });
      await waitFor(() =>
        expect(
          harness.queryClient.getQueryState(providersListQueryKey("old"))
            ?.status,
        ).toBe("success"),
      );
      expect(toastState.optionsFor(MOVE_INVITATION_TOAST_ID)).toBeNull();

      act(clearModalApi);
      act(() => useFirstTaskGuideStore.setState({ status: "inactive" }));
      expect(toastState.optionsFor(MOVE_INVITATION_TOAST_ID)).toBeNull();
      act(publishModalApi);
      await expectMoveInvitation();
    });

    function openWhatsNewFromMenu(): void {
      useWhatsNewStore.getState().close();
      useWhatsNewStore.getState().openAgain("user-1");
      onTestFinished(() => {
        useWhatsNewStore.setState(useWhatsNewStore.getInitialState());
        useWhatsNewProgressStore.setState(
          useWhatsNewProgressStore.getInitialState(),
        );
      });
    }

    async function answerWhileWhatsNewLoads(): Promise<void> {
      computerWithStatus(NOT_MOVED_STATUS);
      openWhatsNewFromMenu();
      const { queryClient } = mountGuide();
      await waitFor(() =>
        expect(
          queryClient.getQueryState(providersListQueryKey("old"))?.status,
        ).toBe("success"),
      );
      expect(useWhatsNewStore.getState().phase).toBe("over-app");
      expect(useOnboardingTourOpenStore.getState().open).toBe(false);
      expect(toastState.optionsFor(MOVE_INVITATION_TOAST_ID)).toBeNull();
    }

    it("holds a new invitation through loading and drawing What's New from the menu", async () => {
      await answerWhileWhatsNewLoads();
      act(() => {
        useOnboardingTourOpenStore.getState().setOpen(true);
        useWhatsNewStore.getState().setDrawn(true);
      });
      expect(toastState.optionsFor(MOVE_INVITATION_TOAST_ID)).toBeNull();
      act(() => {
        useWhatsNewStore.getState().close();
        useOnboardingTourOpenStore.getState().setOpen(false);
        useWhatsNewStore.getState().setDrawn(false);
      });
      await expectMoveInvitation();
    });

    it("releases a held invitation when the What's New page fails to load", async () => {
      await answerWhileWhatsNewLoads();
      const load = vi
        .spyOn(loaders, "loadWhatsNewPage")
        .mockRejectedValue(new Error("What's New page unavailable"));
      onTestFinished(() => load.mockRestore());
      render(<WhatsNewTour setsUp={false} />);
      await expectMoveInvitation();
      expect(useWhatsNewStore.getState().phase).toBe("closed");
      expect(useOnboardingTourOpenStore.getState().open).toBe(false);
    });

    it("keeps an invitation through a failed provider refresh until a confirmed sign-out", async () => {
      computerWithStatus(NOT_MOVED_STATUS);
      agentIsSignedIn.unavailable = true;
      const { Wrapper, queryClient } = mountAuthn();
      const view = render(<MoveInvitationToastController />, {
        wrapper: Wrapper,
      });
      const queryKey = providersListQueryKey("old");
      const refresh = async (status: "error" | "success") => {
        agentIsSignedIn.unavailable = status === "error";
        await act(async () => {
          await queryClient.refetchQueries({ queryKey, exact: true });
        });
        expect(queryClient.getQueryState(queryKey)?.status).toBe(status);
        // Observe this result before a subsequent refetch can replace it.
        view.rerender(<MoveInvitationToastController />);
      };
      await waitFor(() =>
        expect(queryClient.getQueryState(queryKey)?.status).toBe("error"),
      );
      expect(toastState.optionsFor(MOVE_INVITATION_TOAST_ID)).toBeNull();

      await refresh("success");
      const invitation = await expectMoveInvitation();
      await refresh("error");
      expect(toastState.optionsFor(MOVE_INVITATION_TOAST_ID)).toBe(invitation);
      await refresh("success");
      expect(toastState.optionsFor(MOVE_INVITATION_TOAST_ID)).toBe(invitation);

      agentIsSignedIn.current = false;
      await refresh("success");
      expect(toastState.optionsFor(MOVE_INVITATION_TOAST_ID)).toBeNull();
      expect(useOnboardingStore.getState().moveInvitationAnswered).toBe(false);
    });

    it("uses the account registry team verdict while this host is not ready", async () => {
      const harness = mountAuthn();
      computerWithStatus(NOT_MOVED_STATUS);
      const view = render(<MoveInvitationToastController />, {
        wrapper: harness.Wrapper,
      });
      const invitation = await expectMoveInvitation();
      thisComputer.current = { ...thisComputer.current, client: null };
      view.rerender(<MoveInvitationToastController />);
      expect(toastState.optionsFor(MOVE_INVITATION_TOAST_ID)).toBe(invitation);
      harness.queryClient.setQueryData(
        authQueryKeys.registeredHosts(harness.auth, "user-1"),
        {
          hosts: [
            makeRegisteredHostItem({
              hostId: "old",
              displayName: "Old laptop",
              owner: { kind: "team", id: "team-a", name: "Designers" },
              connectivity: "connectable",
            }),
          ],
        },
      );
      await waitFor(() =>
        expect(toastState.optionsFor(MOVE_INVITATION_TOAST_ID)).toBeNull(),
      );
      expect(useOnboardingStore.getState().moveInvitationAnswered).toBe(false);
      view.unmount();
    });

    it("withdraws the invitation when the move finishes", async () => {
      let answer = NOT_MOVED_STATUS;
      computerWhoseStatusChanges(() => answer);
      const { queryClient } = mountGuide();
      const invitation = await expectMoveInvitation();
      toastState.dismiss.mockClear();

      answer = environmentStatusFixture({});
      await act(async () => {
        await queryClient.refetchQueries();
      });

      await waitFor(() =>
        expect(toastState.dismiss).toHaveBeenCalledWith(invitation.id),
      );
      expect(toastState.optionsFor(MOVE_INVITATION_TOAST_ID)).toBeNull();
      expect(useOnboardingStore.getState().moveInvitationAnswered).toBe(false);
      expect(
        toastState.optionsFor(ONBOARDING_REMINDER_TOAST_ID),
      ).not.toBeNull();
    });

    it("records its dismissal when Later is pressed", async () => {
      computerWithStatus(NOT_MOVED_STATUS);
      mountGuide();
      await expectMoveInvitation();

      act(() => toastState.invokeCancelFor(MOVE_INVITATION_TOAST_ID));

      expect(useOnboardingStore.getState().setupReminderDismissed).toBe(true);
      expect(useOnboardingStore.getState().moveInvitationAnswered).toBe(true);
      expect(toastState.optionsFor(ONBOARDING_REMINDER_TOAST_ID)).toBeNull();
    });

    it.each(["tour", "guide"])(
      "keeps the same invitation through the %s without recording an answer",
      async (surface) => {
        computerWithStatus(NOT_MOVED_STATUS);
        toastState.useReal = true;
        render(<Toaster />);
        render(<MoveInvitationToastController />, {
          wrapper: mountAuthn().Wrapper,
        });
        const button = await screen.findByRole("button", {
          name: "Move to Personal",
        });
        const show = (open: boolean) => {
          if (surface === "tour") {
            if (open) openWhatsNewFromMenu();
            else useWhatsNewStore.getState().close();
            useOnboardingTourOpenStore.getState().setOpen(open);
          } else
            useFirstTaskGuideStore.setState({
              status: open ? "active" : "inactive",
            });
        };
        vi.useFakeTimers();
        act(() => show(true));
        await advanceSonnerClock(48);
        act(() => show(false));
        await advanceSonnerClock(250);
        expect(useOnboardingStore.getState().moveInvitationAnswered).toBe(
          false,
        );
        expect(screen.getByRole("button", { name: "Move to Personal" })).toBe(
          button,
        );
      },
    );

    it.each(["Move to Personal", "Getting started"])(
      "publishes %s while the previous card is exiting without answering it",
      async (label) => {
        if (label === "Move to Personal") computerWithStatus(NOT_MOVED_STATUS);
        toastState.useReal = true;
        render(<Toaster />);
        const first = renderGuide();
        const exiting = (await screen.findByText(label)).closest(
          "[data-sonner-toast]",
        );
        vi.useFakeTimers();
        first.unmount();
        // Sonner delivers programmatic dismissals across two animation frames.
        await advanceSonnerClock(48);
        expect(exiting?.getAttribute("data-removed")).toBe("true");
        renderGuide();
        await advanceSonnerClock(48);
        expect(exiting?.isConnected).toBe(true);
        await advanceSonnerClock(200);
        expect(useOnboardingStore.getState().moveInvitationAnswered).toBe(
          false,
        );
        expect(useOnboardingStore.getState().setupReminderDismissed).toBe(
          false,
        );
        expect(exiting?.isConnected).toBe(false);
        expect(screen.getByText(label)).toBeTruthy();
      },
    );

    it("withdraws an outstanding toast when another window answers", async () => {
      computerWithStatus(NOT_MOVED_STATUS);
      const sender = mountGuide();
      await expectMoveInvitation();

      const key = persistKey(STORE_KEYS.onboarding);
      const write = vi.spyOn(preferenceStorage, "setItem");
      act(() => toastState.invokeCancelFor(MOVE_INVITATION_TOAST_ID));
      const onboardingWrites = write.mock.calls.filter(
        ([writeKey]) => writeKey === key,
      );
      write.mockRestore();
      expect(onboardingWrites).toHaveLength(1);
      const newValue = onboardingWrites[0][1];
      expect(JSON.parse(newValue)).toMatchObject({
        state: { moveInvitationAnswered: true, setupReminderDismissed: true },
      });
      sender.view.unmount();

      useOnboardingStore.setState({
        moveInvitationAnswered: false,
        setupReminderDismissed: false,
      });
      toastState.reset();
      mountGuide();
      await expectMoveInvitation();
      window.localStorage.setItem(key, newValue);
      act(() => {
        window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
      });
      expect(toastState.optionsFor(MOVE_INVITATION_TOAST_ID)).toBeNull();
      expect(toastState.optionsFor(ONBOARDING_REMINDER_TOAST_ID)).toBeNull();
      expect(useOnboardingStore.getState().moveInvitationAnswered).toBe(true);
      expect(useOnboardingStore.getState().setupReminderDismissed).toBe(true);
      expect(toastState).not.toHaveBeenCalledWith(
        "Getting started",
        expect.anything(),
      );
    });

    it("keeps one invitation when the Start page is left and comes back", async () => {
      computerWithStatus(NOT_MOVED_STATUS);
      const { hideGuide, showGuide } = mountGuideWithLifecycleBridge();
      const invitation = await expectMoveInvitation();
      act(hideGuide);
      act(showGuide);
      expect(toastState.optionsFor(MOVE_INVITATION_TOAST_ID)).toBe(invitation);
      expect(toastState.optionsFor(ONBOARDING_REMINDER_TOAST_ID)).toBeNull();
    });

    it("stops the Start page nudging for good once the person answers it", async () => {
      // One dismissal covers the Start page, as it did when both wordings
      // shared one toast: Later is an answer to being nudged here, not only
      // to the move, so the reminder does not take the invitation's turn.
      let answer = NOT_MOVED_STATUS;
      computerWhoseStatusChanges(() => answer);
      const { queryClient } = mountGuide();
      await expectMoveInvitation();

      act(() => toastState.invokeCancelFor(MOVE_INVITATION_TOAST_ID));
      answer = environmentStatusFixture({});
      await act(async () => {
        await queryClient.refetchQueries();
      });

      expect(toastState).not.toHaveBeenCalledWith(
        "Getting started",
        expect.anything(),
      );
    });

    it("stays shown when a later read of the status fails", async () => {
      const host = computerWhoseStatusFailsAfterOneRead(NOT_MOVED_STATUS);
      const { queryClient } = mountGuide();
      await expectMoveInvitation();

      await act(async () => {
        await queryClient.refetchQueries();
      });
      await waitFor(() => expect(host.statusReads()).toBeGreaterThan(1));

      expect(toastState.dismiss).not.toHaveBeenCalled();
      expect(useOnboardingStore.getState().setupReminderDismissed).toBe(false);
    });

    it("is dismissed when the invitation controller unmounts", async () => {
      computerWithStatus(NOT_MOVED_STATUS);
      const view = renderGuide();
      const invitation = await expectMoveInvitation();

      view.unmount();

      expect(toastState.dismiss).toHaveBeenCalledWith(invitation.id);
    });

    it("records × after the Start guide unmounts while the controller stays mounted", async () => {
      computerWithStatus(NOT_MOVED_STATUS);
      const mounted = mountGuideWithLifecycleBridge();
      await expectMoveInvitation();
      act(mounted.hideGuide);

      act(() => toastState.invokeDismiss(MOVE_INVITATION_TOAST_ID));

      expect(useOnboardingStore.getState().setupReminderDismissed).toBe(true);
      expect(useOnboardingStore.getState().moveInvitationAnswered).toBe(true);
    });

    it("retires its only outstanding toast and invalidates the retained action on sign-out", async () => {
      computerWithStatus(NOT_MOVED_STATUS);
      signInAs("user-a", "alice@example.test");
      const { view, hideGuide } = mountGuideWithLifecycleBridge();

      const invitation = await expectMoveInvitation();
      const staleMessage = toastState.renderMessage(MOVE_INVITATION_TOAST_ID);
      act(() => hideGuide());
      expect(toastState.dismiss).not.toHaveBeenCalled();

      // A sign-out retires only the account it names; `setSignedOut` names
      // the profile's account.
      act(() => {
        useAuthStore.getState().setSignedOut();
      });
      await waitFor(() =>
        expect(toastState.dismiss).toHaveBeenCalledWith(invitation.id),
      );

      act(() => {
        fireEvent.click(
          within(staleMessage).getByRole("button", {
            name: "Move to Personal",
          }),
        );
      });
      expect(useOnePlanMoveStore.getState().request).toBeNull();
      expect(useOnboardingStore.getState().setupReminderDismissed).toBe(false);
      expect(useOnboardingStore.getState().moveInvitationAnswered).toBe(false);
      view.unmount();
    });

    it("lets the reminder show again for whoever signs in next", async () => {
      // The retire takes the invitation down without the person answering it,
      // so it also has to forget that one was outstanding. Left standing, the
      // next identity's Start page would hold its reminder back for ever,
      // waiting on an answer to a toast nobody can see.
      computerWithStatus(NOT_MOVED_STATUS);
      signInAs("user-a", "alice@example.test");
      const { view } = mountGuideWithLifecycleBridge();
      const invitation = await expectMoveInvitation();
      const staleMessage = toastState.renderMessage(MOVE_INVITATION_TOAST_ID);
      // A sign-out retires only the account it names; `setSignedOut` names
      // the profile's account.
      act(() => {
        useAuthStore.getState().setSignedOut();
      });
      await waitFor(() =>
        expect(toastState.dismiss).toHaveBeenCalledWith(invitation.id),
      );
      view.unmount();

      // Whoever signs in next is on a computer that has moved: no invitation
      // to make, so the reminder is the toast this Start page owes them.
      toastState.reset();
      toastState.mockClear();
      computerWithStatus(environmentStatusFixture({}));
      signInAs("user-b", "bob@example.test");
      mountGuide();

      await waitFor(() =>
        expect(toastState).toHaveBeenCalledWith(
          "Getting started",
          expect.anything(),
        ),
      );
      act(() => {
        fireEvent.click(
          within(staleMessage).getByRole("button", {
            name: "Move to Personal",
          }),
        );
      });
      expect(useOnePlanMoveStore.getState().request).toBeNull();
      expect(useOnboardingStore.getState().moveInvitationAnswered).toBe(false);
    });
  });
});
